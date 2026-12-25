import { createDirectProviders, directURL, miniMaxModels } from './direct-providers.js';
import { voiceListOptions } from './service/voice-list.mjs';
import { cosyVoiceModels, cosyWorkspace } from './service/endpoints.mjs';
import { directBatchLimit } from './job-batches.js';

const storeKey = 'voicehub-direct-v1';
const defaults = {
  minimax: { mode: 'cn', model: 'speech-2.8-turbo' },
  breeze: { mode: 'cloud', model: 'breeze-tts-2' },
  index: { mode: 'original', model: 'index-tts2' },
  cosyvoice: { mode: 'third', model: 'CosyVoice3', protocol: 'openai' },
};
const modes = {
  minimax: ['cn', 'global', 'third'], breeze: ['cloud', 'third'],
  index: ['original', 'third'], cosyvoice: ['cn', 'third'],
};
const active = (job) => job.lines.some((line) => ['queued', 'running'].includes(line.status));
const cacheLimit = 32 * 1024 ** 2;

export function createDirect(accountStorage, { adapters = createDirectProviders(), pageProtocol = location.protocol } = {}) {
  let saved;
  try {
    saved = JSON.parse(accountStorage.getItem(storeKey) || '{}') || {};
  } catch {
    saved = {};
  }
  let settings = saved.settings || {};
  const profiles = structuredClone(defaults);
  for (const id of Object.keys(profiles)) {
    const p = saved.profiles?.[id];
    if (p && modes[id].includes(p.mode) &&
      (id !== 'cosyvoice' || (p.mode === 'third' ? p.protocol === 'openai' : cosyVoiceModels.includes(p.model)))) {
      const { mode, model, url, protocol, version, voiceListURL, voiceListFormat, workspace } = p;
      profiles[id] = { mode, model, url, protocol, version, voiceListURL, voiceListFormat, workspace };
    }
  }
  const keys = new Map();
  const jobs = new Map();
  const cache = new Map();
  let bytes = 0;
  const persist = () => accountStorage.setItem(storeKey, JSON.stringify({ profiles, settings }));
  const configured = (id, p) => p.mode === 'third' || p.mode === 'original' ? !!p.url : keys.has(id);
  const viewProfiles = () => Object.fromEntries(Object.entries(profiles).map(([id, p]) => [
    id,
    { ...p, configured: configured(id, p), keyPresent: keys.has(id), ...(id === 'minimax' ? { modelOptions: miniMaxModels } :
      id === 'cosyvoice' ? { modelOptions: cosyVoiceModels } : {}) },
  ]));
  const usesURL = (mode) => mode === 'third' || mode === 'original';
  const clean = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
  function profile(id) {
    if (!Object.hasOwn(profiles, id)) throw Error('未知服务商');
    const p = profiles[id];
    if (!configured(id, p)) throw Error(usesURL(p.mode) ? '请先保存服务商合成 URL' : '请先保存本次使用的 API Key');
    const copy = { ...p };
    if (usesURL(copy.mode)) copy.url = directURL(copy.url, id, copy.mode, copy.protocol, pageProtocol);
    return copy;
  }
  function put(hash, blob) {
    if (cache.has(hash)) bytes -= cache.get(hash).size;
    cache.delete(hash);
    cache.set(hash, blob);
    bytes += blob.size;
    while (bytes > cacheLimit || cache.size > 240) {
      const oldest = cache.keys().next().value;
      bytes -= cache.get(oldest).size;
      cache.delete(oldest);
    }
  }
  function view(job) {
    return { id: job.id, revision: job.revision, card: job.card, lines: job.lines.map((l) => ({
      index: l.index,
      status: l.status === 'ready' && !cache.has(l.hash) ? 'idle' : l.status,
      cached: l.cached, error: l.error, provider: l.provider,
    })) };
  }
  function cancel(job) {
    job.controller.abort();
    for (const l of job.lines) if (['queued', 'running'].includes(l.status)) l.status = 'cancelled';
  }
  function saveProvider(data) {
    const { id, mode } = data;
    if (!Object.hasOwn(modes, id) || !modes[id].includes(mode)) throw Error('不支持该接入模式');
    if (!clean(data.model, 128)) throw Error('请填写模型 ID');
    const model = data.model.trim();
    if (id === 'minimax' && mode !== 'third' && !miniMaxModels.includes(model)) throw Error('请选择官方 MiniMax 模型');
    if (id === 'cosyvoice' && mode === 'cn' && !cosyVoiceModels.includes(model)) throw Error('请选择官方 CosyVoice 模型');
    const protocol = mode === 'third' ? data.protocol : undefined;
    if (mode === 'third' && (!['native', 'openai'].includes(protocol) || (id === 'cosyvoice' && protocol !== 'openai')))
      throw Error('不支持该协议');
    const url = usesURL(mode) ? directURL(data.url, id, mode, protocol, pageProtocol) : undefined;
    const workspace = id === 'cosyvoice' && mode === 'cn' ? cosyWorkspace(data.workspace) : undefined;
    const voiceList = mode === 'third' ? voiceListOptions(data.voiceListURL, data.voiceListFormat, url) : {};
    const prev = profiles[id];
    const sameTarget = prev.mode === mode && prev.url === url && prev.protocol === protocol && prev.workspace === workspace;
    const entered = data.key?.trim();
    if (entered && !clean(entered, 512)) throw Error('API Key 过长');
    if (!sameTarget || data.clear) keys.delete(id);
    if (entered && !data.clear) keys.set(id, entered);
    for (const job of jobs.values()) if (active(job) && job.lines.some((l) => l.provider === id)) cancel(job);
    profiles[id] = { mode, model, url, protocol, workspace, ...voiceList, version: (prev.version || 0) + 1 };
    persist();
    return viewProfiles();
  }
  async function run(job, tasks) {
    // Sequential requests keep spending bounded and preserve the dialogue order.
    for (const { line, p, key, status } of tasks) {
      if (job.controller.signal.aborted) return;
      if (cache.has(status.hash)) {
        status.status = 'ready';
        status.cached = true;
        continue;
      }
      status.status = 'running';
      try {
        const blob = await adapters.synth(line, p, key, job.controller.signal);
        if (job.controller.signal.aborted) return;
        put(status.hash, blob);
        status.status = 'ready';
      } catch (error) {
        if (job.controller.signal.aborted) return;
        const message = typeof error.message === 'string' ? error.message : '浏览器请求失败';
        status.status = /^服务商 (HTTP|业务)|^音色 ID/.test(message) ? 'failed' : 'unknown';
        status.error = message;
        for (const pending of job.lines) if (pending.status === 'queued') pending.status = 'cancelled';
        return;
      }
    }
  }
  function submit(data) {
    for (const job of jobs.values()) if (job.request === data.requestId) return view(job);
    if (!Array.isArray(data.segments) || !data.segments.length || data.segments.length > directBatchLimit)
      throw Error(`每次合成 1 至 ${directBatchLimit} 句`);
    if ([...jobs.values()].some(active)) throw Error('请等待当前任务完成，或先停止');
    const tasks = [];
    const lines = data.segments.map((segment, index) => {
      if (!segment) return { status: 'idle', index };
      const id = segment.provider;
      const p = profile(id);
      if (!clean(segment.voice, 200) || !clean(segment.text, 1000)) throw Error('请检查台词与音色 ID');
      const model = p.mode === 'third' ? p.model : segment.model || p.model;
      const line = { ...segment, model };
      const status = { status: 'queued', index, provider: id, hash: JSON.stringify([p, line]) };
      tasks.push({ line, p, key: keys.get(id), status });
      return status;
    });
    if (!tasks.length) throw Error('没有台词');
    const job = { id: data.requestId, request: data.requestId, revision: data.revision, card: data.card,
      controller: new AbortController(), lines };
    while (jobs.size >= 12) jobs.delete(jobs.keys().next().value);
    jobs.set(job.id, job);
    void run(job, tasks);
    return view(job);
  }
  async function api(path, data) {
    if (path === 'state') return {
      admin: true, mock: false, direct: true, profiles: viewProfiles(), settings: structuredClone(settings),
      cosyVoiceOfficialList: true, cosyVoiceOfficialQuery: true,
      cache: { count: cache.size, bytes }, recent: [...jobs.values()].reverse().map(view),
    };
    if (path === 'settings') {
      settings = structuredClone(data);
      persist();
      return { ok: true };
    }
    if (path === 'providers') return saveProvider(data);
    if (path === 'cache/clear') {
      for (const j of jobs.values()) cancel(j);
      cache.clear();
      bytes = 0;
      return { ok: true };
    }
    if (path === 'voices/cosyvoice/query') {
      const p = profile('cosyvoice');
      if (p.mode !== 'cn' || !clean(data?.id, 200)) throw Error('请使用百炼北京官方连接并填写完整音色 ID');
      return adapters.queryCosyVoice(p, data.id.trim(), keys.get('cosyvoice'));
    }
    if (path.startsWith('voices/')) {
      const id = path.split('/')[1];
      return adapters.list(id, profile(id), keys.get(id));
    }
    if (path === 'jobs') return submit(data);
    const [prefix, id, action] = path.split('/');
    const job = prefix === 'jobs' && jobs.get(id);
    if (!job) throw Error('任务不存在或已过期');
    if (action === 'cancel') cancel(job);
    return view(job);
  }
  return { api, audio: (id, index) => cache.get(jobs.get(id)?.lines[index]?.hash) };
}
