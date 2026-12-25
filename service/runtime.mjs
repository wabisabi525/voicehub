import { randomUUID, randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { writeFileSync, readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { providers } from './providers.mjs';
import { voiceListOptions } from './voice-list.mjs';
import {
  modes, protocols, thirdEndpoint, currentProfiles, miniMaxModels, cosyVoiceModels, cosyWorkspace,
} from './endpoints.mjs';

export function createVoiceHub({
  directory,
  mock = false,
  endpoint,
  allowedOrigins = [],
  cacheMB = 512,
  request,
  openSocket,
  fixtures,
  embedded = false,
}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (embedded && process.platform !== 'win32') chmodSync(directory, 0o700);
  const keyPath = join(directory, 'key');
  try {
    writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const master = readFileSync(keyPath);
  if (master.length !== 32) throw Error('Invalid VoiceHub store key');
  function seal(value) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', master, iv);
    return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
  }
  function unseal(b) {
    const c = createDecipheriv('aes-256-gcm', master, b.slice(0, 12));
    c.setAuthTag(b.slice(-16));
    return JSON.parse(Buffer.concat([c.update(b.slice(12, -16)), c.final()]).toString());
  }
  const provider = providers({ mock, endpoint, allowedOrigins, request, fixtures, openSocket });
  const db = new DatabaseSync(join(directory, (mock ? 'mock' : 'live') + '.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS records (account TEXT, name TEXT, value BLOB, PRIMARY KEY(account,name));
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, account TEXT, request TEXT, updated INTEGER, value BLOB, UNIQUE(account,request));
CREATE TABLE IF NOT EXISTS cache (account TEXT, hash TEXT, touched INTEGER, mime TEXT, data BLOB, PRIMARY KEY(account,hash));`);
  const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const read = (a, n, f) => {
    const r = db.prepare('SELECT value FROM records WHERE account=? AND name=?').get(a, n);
    return r ? unseal(r.value) : f;
  };
  const write = (a, n, v) => db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)').run(a, n, seal(v));
  const defaults = {
    minimax: { mode: 'cn', model: 'speech-2.8-turbo' },
    breeze: { mode: 'cloud', model: 'breeze-tts-2' },
    index: { mode: 'original', model: 'index-tts2' },
    cosyvoice: { mode: 'cn', model: cosyVoiceModels[0] },
  };
  if (embedded) {
    // Never send an existing key to a new operator-configured IndexTTS target.
    const oldEndpoint = read('', 'index-endpoint', null);
    if ((endpoint || null) !== oldEndpoint) {
      const saved = read('', 'profiles', null);
      if (saved?.index?.mode === 'original') {
        saved.index = { ...saved.index, key: '', version: (saved.index.version || 0) + 1 };
        write('', 'profiles', saved);
      }
      write('', 'index-endpoint', endpoint || null);
    }
  }
  const configs = () => currentProfiles(read('', 'profiles', null), defaults);
  const thirdReady = (id, url, protocol) => {
    try {
      return !!thirdEndpoint(url, id, protocol, allowedOrigins);
    } catch {
      return false;
    }
  };
  const publicConfigs = (admin) =>
    Object.fromEntries(
      Object.entries(configs()).map(([id, { key, url, workspace, voiceListURL, voiceListFormat, ...p }]) => [
        id,
        {
          ...p,
          ...(id === 'minimax' ? { modelOptions: miniMaxModels } : {}),
          ...(id === 'cosyvoice' ? { modelOptions: cosyVoiceModels } : {}),
          ...(admin && url ? { url } : {}),
          ...(admin && voiceListURL ? { voiceListURL, voiceListFormat } : {}),
          ...(admin && workspace ? { workspace } : {}),
          ...(embedded ? { keyPresent: !!key } : {}),
          configured:
            !p.migrationRequired &&
            (mock ||
              (p.mode === 'third'
                ? thirdReady(id, url, p.protocol)
                : p.mode === 'original'
                  ? !!endpoint
                  : !!key)),
        },
      ]),
    );
  const save = (j) =>
    db
      .prepare('INSERT OR REPLACE INTO jobs VALUES(?,?,?,?,?)')
      .run(j.id, j.account, j.request, Date.now(), seal(j));
  const load = (a, id) => {
    const r = db.prepare('SELECT value FROM jobs WHERE account=? AND id=?').get(a, id);
    return r && unseal(r.value);
  };
  const getAudio = (a, h) => db.prepare('SELECT mime,data FROM cache WHERE account=? AND hash=?').get(a, h);
  const unsafe = (message) => {
    throw Object.assign(Error(message), { safe: true });
  };
  const str = (s, max = 128) =>
    typeof s === 'string' && s.trim() && s.length <= max ? s.trim() : unsafe('字段为空或过长');
  const limit = cacheMB * 1024 ** 2;
  function prune() {
    db.prepare('DELETE FROM cache WHERE touched<?').run(Date.now() - 30 * 86400000);
    db.prepare('DELETE FROM jobs WHERE updated<?').run(Date.now() - 86400000);
    let total = 0;
    for (const row of db
      .prepare('SELECT rowid,length(data) AS size FROM cache ORDER BY touched DESC,rowid DESC')
      .all()) {
      if ((total += row.size) > limit) db.prepare('DELETE FROM cache WHERE rowid=?').run(row.rowid);
    }
  }
  prune();
  const timer = setInterval(prune, 3600000).unref();
  const inProgress = new Map(),
    waiting = [],
    locks = new Set(),
    running = new Set();
  let closing = false;
  function enqueue(j) {
    inProgress.set(j.id, j);
    for (const l of j.lines) if (l.status === 'queued') waiting.push({ j, l });
    pump();
  }
  function pump() {
    while (!closing && locks.size < 3) {
      const i = waiting.findIndex(({ l }) => !locks.has(l.hash));
      if (i < 0) return;
      const [{ j, l }] = waiting.splice(i, 1);
      locks.add(l.hash);
      const task = run(j, l)
        .catch(() => console.error('VoiceHub could not persist a synthesis job'))
        .finally(() => {
          running.delete(task);
          locks.delete(l.hash);
          if (!j.lines.some((x) => ['queued', 'running'].includes(x.status))) inProgress.delete(j.id);
          pump();
        });
      running.add(task);
    }
  }
  const controls = new Map();
  async function run(j, l) {
    if (j.cancelled || l.status !== 'queued') return;
    const a = j.account;
    const controller = new AbortController();
    controls.set(l.id, controller);
    try {
      if (getAudio(a, l.hash)) {
        db.prepare('UPDATE cache SET touched=? WHERE account=? AND hash=?').run(Date.now(), a, l.hash);
        l.cached = true;
        l.status = 'ready';
        return;
      }
      const p = configs()[l.provider];
      if (l.version !== (p.version || 0)) throw Error('配置已变化，请重新提交');
      l.status = 'running';
      save(j);
      const result = await provider.synth(l, p, { signal: controller.signal });
      if (!j.cancelled) {
        db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?,?,?)').run(
          a,
          l.hash,
          Date.now(),
          result.type,
          result.bytes,
        );
        l.status = 'ready';
        prune();
      }
    } catch (e) {
      const certain = /^(服务商|返回的音频|配置已|未设置|请先|音色 ID|合成未|非预期)/.test(e.message);
      l.status = j.cancelled ? 'cancelled' : certain ? 'failed' : 'unknown';
      l.error = certain ? e.message : '结果未知，可能已计费';
      for (const item of waiting)
        if (!j.cancelled && item.l.hash === l.hash) {
          item.l.status = l.status;
          item.l.error = l.error;
          save(item.j);
        }
    } finally {
      controls.delete(l.id);
      save(j);
    }
  }
  for (const r of db.prepare('SELECT value FROM jobs').all()) {
    const j = unseal(r.value);
    for (const l of j.lines)
      if (['running', 'queued'].includes(l.status)) {
        l.status = 'unknown';
        l.error = '服务已重启，未自动重发';
      }
    db.prepare('UPDATE jobs SET value=? WHERE id=?').run(seal(j), j.id);
  }
  function view(j) {
    return {
      id: j.id,
      revision: j.revision,
      card: j.card,
      lines: j.lines.map((l) => ({
        index: l.index,
        status:
          l.status === 'ready' &&
          !db.prepare('SELECT 1 FROM cache WHERE account=? AND hash=?').get(j.account, l.hash)
            ? 'idle'
            : l.status,
        provider: l.provider,
        cached: l.cached,
        error: l.error,
      })),
    };
  }
  function line(a, v, i, profiles) {
    const id = str(v.provider);
    if (!Object.hasOwn(profiles, id)) unsafe('未知服务商');
    const p = profiles[id],
      voice = str(v.voice, 200);
    if (p.migrationRequired) unsafe('旧接入方式已移除，请管理员重新保存 IndexTTS 连接，并重新绑定音色');
    if (!mock && !p.key && !['original', 'third'].includes(p.mode)) unsafe('请先配置密钥');
    if (!mock && p.mode === 'original' && !endpoint)
      unsafe(embedded ? '请在 VoiceHub 服务端配置 indexEndpoint' : '请设置 VH_INDEX_ENDPOINT');
    if (!mock && p.mode === 'third') {
      try {
        thirdEndpoint(p.url, id, p.protocol, allowedOrigins);
      } catch (e) {
        unsafe(e.message);
      }
    }
    const emotion = v.emotion;
    if (
      emotion != null &&
      (!Array.isArray(emotion) ||
        emotion.length !== 8 ||
        !emotion.every((n) => Number.isFinite(n) && n >= 0 && n <= 1.4))
    )
      unsafe('情绪格式有误');
    const model = v.model && p.mode !== 'third' ? str(v.model) : p.model;
    if (
      model !== p.model &&
      !(id === 'minimax' && miniMaxModels.includes(model)) &&
      !(id === 'cosyvoice' && cosyVoiceModels.includes(model)) &&
      !(id === 'breeze' && /^breeze-tts-2(-multilingual)?$/.test(model))
    )
      unsafe('模型不匹配');
    const bounded = (n, min, max, fallback) =>
      Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
    const spec = {
      provider: id,
      mode: p.mode,
      version: p.version || 0,
      model,
      voice,
      text: str(v.text, 1000),
      speaker: str(v.speaker),
      expression: String(v.expression || '').slice(0, 60),
      speed: Math.max(0.7, Math.min(1.2, Number(v.speed) || 1)),
      lang: str(v.lang || 'ZH', 2),
      emotion: emotion || null,
      ...(id === 'index' &&
        p.protocol !== 'openai' && {
          indexOptions: {
            durationFactor: bounded(v.indexOptions?.durationFactor, 0.5, 2, 1),
            emoAlpha: bounded(v.indexOptions?.emoAlpha, 0, 1, 0.6),
            useRandom: v.indexOptions?.useRandom === true,
          },
        }),
    };
    return {
      ...spec,
      id: randomUUID(),
      hash: hash([a, spec]),
      index: i,
      status: 'queued',
    };
  }
  const errorText = (e) =>
    e.safe || /^服务商 (HTTP|业务)/.test(e.message) ? e.message : '操作失败，请检查配置或连接';
  async function dispatch({ method, url, account: a, admin, body: b }) {
    const send = (value, code = 200) => ({ status: code, value });
    if (closing) return send({ error: 'VoiceHub 正在停止' }, 503);
    if (!a) return send({}, 403);
    if (url === '/providers' && method === 'POST' && !admin) return send({}, 403);
    try {
      const post = method === 'POST';
      if (post && (!b || Array.isArray(b) || typeof b !== 'object')) unsafe('请求格式不正确');
      const size = post ? Buffer.byteLength(JSON.stringify(b)) : 0;
      if (url === '/state' && !post) {
        const recent = db
          .prepare('SELECT value FROM jobs WHERE account=? ORDER BY updated DESC LIMIT 12')
          .all(a)
          .map((r) => view(unseal(r.value)));
        return send({
          admin,
          mock,
          thirdPartyVoiceList: true,
          cosyVoiceOfficialList: !mock,
          cosyVoiceOfficialQuery: !mock,
          ...(embedded ? { embedded: true } : {}),
          profiles: publicConfigs(admin),
          settings: read(a, 'settings', {}),
          recent,
          cache: db
            .prepare('SELECT count(*) AS count,sum(length(data)) AS bytes FROM cache WHERE account=?')
            .get(a),
        });
      }
      if (url === '/settings' && post) {
        if (size > 300000 || !b || Array.isArray(b) || typeof b !== 'object') unsafe('设置无效或过大');
        write(a, 'settings', b);
        return send({ ok: true });
      }
      if (url === '/providers' && post && admin) {
        if (mock && b.key) unsafe('模拟环境不保存密钥');
        const ps = configs(),
          id = str(b.id);
        if (!Object.hasOwn(modes, id) || !modes[id].includes(b.mode)) unsafe('不支持该模式');
        const prev = ps[id];
        let target = {};
        if (b.mode === 'third') {
          if (!protocols.includes(b.protocol) || (id === 'cosyvoice' && b.protocol !== 'openai'))
            unsafe('不支持该协议');
          try {
            target = {
              protocol: b.protocol,
              url: thirdEndpoint(b.url, id, b.protocol, mock ? null : allowedOrigins),
            };
            const keepList = !Object.hasOwn(b, 'voiceListURL') &&
              prev.mode === 'third' && prev.url === target.url && prev.protocol === target.protocol;
            Object.assign(target, voiceListOptions(
              keepList ? prev.voiceListURL : b.voiceListURL,
              keepList ? prev.voiceListFormat : b.voiceListFormat,
              target.url,
            ));
          } catch (e) {
            unsafe(e.message);
          }
        } else if (id === 'cosyvoice') {
          try {
            target.workspace = cosyWorkspace(b.workspace);
          } catch (e) {
            unsafe(e.message);
          }
        }
        const unchanged =
          prev.mode === b.mode && prev.url === target.url && prev.protocol === target.protocol &&
          (prev.workspace || '') === (target.workspace || '');
        const model = str(b.model);
        if (
          id === 'minimax' &&
          b.mode !== 'third' &&
          !miniMaxModels.includes(model) &&
          !(unchanged && prev.model === model)
        )
          unsafe('该模型不在 MiniMax 官方同步语音 API 的可选列表中');
        if (id === 'cosyvoice' && b.mode !== 'third' && !cosyVoiceModels.includes(model))
          unsafe('请选择受支持的 CosyVoice 官方模型');
        const key = b.clear ? '' : b.key ? str(b.key, 512) : unchanged ? prev.key : '';
        ps[id] = {
          ...target,
          mode: b.mode,
          key,
          version: (prev.version || 0) + 1,
          model,
        };
        write('', 'profiles', ps);
        return send(publicConfigs(true));
      }
      if (url === '/voices/cosyvoice/query' && post) {
        const p = configs().cosyvoice;
        if (mock || !['cn', 'global'].includes(p.mode) || !p.key)
          unsafe('请先保存阿里云百炼官方连接和 API Key');
        return send(await provider.queryCosyVoice(p, str(b.id, 200)));
      }
      if (url.startsWith('/voices/') && !post) {
        const id = url.split('/')[2],
          p = configs()[id];
        if (!Object.hasOwn(defaults, id)) unsafe('未知服务商');
        if (!mock && p.mode === 'third') {
          if (!p.voiceListURL) unsafe('请先保存第三方音色列表 URL，或手动填写音色 ID');
          if (!thirdReady(id, p.url, p.protocol)) unsafe('第三方 URL 无效或域名未获部署授权');
        }
        if (p.migrationRequired) unsafe('请管理员重新保存 IndexTTS 连接');
        if (!mock && !['original', 'third'].includes(p.mode) && !p.key) unsafe('请先设置 API Key');
        if (!mock && p.mode === 'original' && !endpoint)
          unsafe(embedded ? '请在 VoiceHub 服务端配置 indexEndpoint' : '请设置 VH_INDEX_ENDPOINT');
        return send(await provider.list(id, p));
      }
      if (url === '/cache/clear' && post) {
        db.prepare('DELETE FROM cache WHERE account=?').run(a);
        return send({ ok: true });
      }
      if (url === '/jobs' && post) {
        const request = str(b.requestId);
        const old = db.prepare('SELECT value FROM jobs WHERE account=? AND request=?').get(a, request);
        if (old) return send(view(unseal(old.value)));
        if (!Array.isArray(b.segments) || !b.segments.length || b.segments.length > 120 || size > 110000)
          unsafe('每次合成 1 至 120 句');
        if (inProgress.size >= 10 || [...inProgress.values()].filter((j) => j.account === a).length >= 3)
          unsafe('排队任务过多，请稍后重试');
        const ps = configs();
        const j = {
          account: a,
          id: randomUUID(),
          card: str(b.card, 256),
          revision: str(b.revision),
          request,
          lines: b.segments.map((v, i) => (v === null ? { status: 'idle', index: i } : line(a, v, i, ps))),
        };
        if (!j.lines.some((l) => l.status === 'queued')) unsafe('没有台词');
        save(j);
        enqueue(j);
        return send(view(j), 202);
      }
      const [, path, id, action, index] = url.split('/');
      const j = path === 'jobs' && load(a, id);
      if (!j) return send({ error: '任务不存在或已过期' }, 404);
      if (post && action === 'cancel') {
        const active = inProgress.get(id) || j;
        active.cancelled = true;
        for (const l of active.lines)
          if (['queued', 'running'].includes(l.status)) {
            l.status = 'cancelled';
            controls.get(l.id)?.abort();
          }
        save(active);
        return send(view(active));
      }
      if (!post && action === 'audio') {
        const l = j.lines[index],
          cached = l?.status === 'ready' && getAudio(a, l.hash);
        if (!cached) return send({ error: '音频不在缓存中' }, 404);
        return { status: 200, type: cached.mime, bytes: Buffer.from(cached.data) };
      }
      if (!post && !action) return send(view(j));
      return send({}, 404);
    } catch (e) {
      return send({ error: errorText(e) }, 400);
    }
  }
  return {
    dispatch,
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(timer);
      waiting.length = 0;
      for (const controller of controls.values()) controller.abort();
      await Promise.all(running);
      db.close();
    },
  };
}
