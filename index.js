import { demo, filters, parse, parseForPlayback, prompt, inlineMatches } from './parser.js';
import { createDirect } from './direct.js';
import { miniMaxModels } from './direct-providers.js';
import { discoverVoiceList } from './voice-list-discovery.js';
import { detectCosyVoiceModel, manualVoices, mergeVoiceLibrary, putManualVoice, voiceIdLimit, voiceNameLimit } from './voice-library.js';
import {
  bridgeQueueFull, createPlaybackJob, linePending, mergeBatch, remotePending,
  restorePlaybackJob, reusable, splitBatches, waitForAdmission,
} from './job-batches.js';
const context = () => window.SillyTavern.getContext();
const names = { minimax: 'MiniMax', breeze: 'Breeze', index: 'IndexTTS', cosyvoice: 'CosyVoice' };
const models = {
  minimax: miniMaxModels,
  breeze: ['breeze-tts-2', 'breeze-tts-2-multilingual'],
  index: ['index-tts2'],
  cosyvoice: ['cosyvoice-v3-flash'],
};
const freshId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
const modes = {
  minimax: { cn: '官方 · 国内站', global: '官方 · 国际站', third: '第三方服务' },
  breeze: { cloud: '官方云端', third: '第三方服务' },
  index: { original: '原版兼容 / 本地', third: '第三方服务' },
  cosyvoice: { cn: '阿里云百炼官方 · 北京', global: '阿里云百炼官方 · 新加坡', third: 'OpenAI 兼容 / 自建' },
};
const endpoints = {
  minimax: 'https://tts.example.test/v1/t2a_v2',
  breeze: 'https://tts.example.test/v1/text-to-speech/{voice_id}',
  index: 'https://tts.example.test/v1/audio/speech',
  cosyvoice: 'https://tts.example.test/v1/audio/speech',
};
const labels = {
  idle: '未提交',
  waiting: '等待下一批',
  queued: '等待',
  running: '合成中',
  ready: '就绪',
  failed: '失败',
  cancelled: '已停止',
  unknown: '结果未知',
};
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const options = (obj, value) =>
  Object.entries(obj)
    .map(([id, name]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(name)}</option>`)
    .join('');
const modelOptions = (id) => state.profiles[id]?.modelOptions ?? models[id];
const modelLabels = (id) => Object.fromEntries(modelOptions(id).map((model) => [model, model]));
const providerAvailable = (id) => Object.hasOwn(state.profiles, id) &&
  (id !== 'cosyvoice' || state.direct || Array.isArray(state.profiles[id].modelOptions));
const useModelSelect = (id) => id === 'minimax' || id === 'cosyvoice';
const supportsVoiceList = () => state.direct || state.thirdPartyVoiceList;
const liveCosyVoice = () => !!state.cosyVoiceOfficialList && !state.mock &&
  ['cn', 'global'].includes(state.profiles.cosyvoice?.mode);
const officialCosyProfile = (id) => id === 'cosyvoice' && ['cn', 'global'].includes(state.profiles[id]?.mode);
const savedVoices = (id) => manualVoices(prefs.manualVoices, id, state.profiles[id]?.mode);
const availableVoices = (id) => mergeVoiceLibrary(savedVoices(id), voices[id] || []);
function voiceControl(available, voice, manual = false) {
  if (!available.length || manual) return `<input aria-label="音色 ID 或文件名" data-field="voice"
    placeholder="音色 ID / 文件名" value="${esc(voice)}">${available.length ? button('voice-list', 'list', '返回音色列表') : ''}`;
  const labels = Object.fromEntries([[voice, voice], ...available.map((entry) => [entry.id, entry.name])]);
  delete labels[''];
  return `<select data-field="pick" aria-label="音色">${options({ '': '选择音色', ...labels }, voice)}
    <option value="" data-manual>手动输入 ID / 文件名…</option></select>`;
}
const defaultModel = (id) => id === 'minimax' ? 'speech-2.8-turbo' : models[id][0];
const icon = (key) => `<i class="fa-solid fa-${key}" aria-hidden="true"></i>`;
const button = (act, key, label, text = '') =>
  `<button type="button" data-act="${act}" title="${label}" aria-label="${label}">${icon(key)}${text ? ` ${text}` : ''}</button>`;
const base = '/api/plugins/voice-hub/';
const directPreferenceKey = 'voicehub-force-browser';
const providerPreferenceKey = 'voicehub-provider-tab';
const preferDirect = () => context().accountStorage.getItem(directPreferenceKey) === '1';
let direct = null;
let bridgeFound = false;
async function api(path, data) {
  if (!direct && !bridgeFound && path === 'state' && preferDirect()) direct = createDirect(context().accountStorage);
  if (direct) return direct.api(path, data);
  const r = await fetch(base + path, {
    cache: 'no-store',
    ...(data ? { method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify(data) } : {}),
  });
  if (path === 'state' && r.status === 404 && !bridgeFound) {
    direct ??= createDirect(context().accountStorage);
    return direct.api(path, data);
  }
  if (!r.ok) {
    const error = Error((await r.json().catch(() => ({}))).error || `VoiceHub HTTP ${r.status}`);
    if (path === 'jobs' && r.status === 400 && error.message === bridgeQueueFull) error.queueFull = true;
    throw error;
  }
  const value = await r.json();
  if (path === 'state') bridgeFound = true;
  return value;
}
const dialog = document.createElement('dialog');
dialog.id = 'vh-panel';
dialog.innerHTML = `<header><b>${icon('wave-square')} VoiceHub</b><small></small>${button('close', 'xmark', '关闭')}</header>
<nav>${Object.entries({ lines: '配音', roles: '角色', providers: '服务商', prefs: '设置' })
  .map(([k, v]) => `<button data-act="tab:${k}">${v}</button>`)
  .join('')}</nav>
<div id="vh-notice" role="status"></div><section></section><footer></footer>`;
const $ = (sel) => dialog.querySelector(sel);
const dock = document.createElement('div');
dock.id = 'vh-dock';
dock.hidden = true;
dock.innerHTML = `${button('expand', 'wave-square', '展开播放器')}<span></span>${button('prev', 'backward-step', '上一句')}${button('toggle', 'play', '播放或暂停')}${button('next', 'forward-step', '下一句')}${button('mute', 'volume-high', '静音或恢复')}${button('stop', 'stop', '停止')}`;
document.body.append(dialog, dock);
const audio = new Audio();
audio.preload = 'auto';
let blobURL;
function releaseBlob() {
  if (blobURL) URL.revokeObjectURL(blobURL);
  blobURL = undefined;
}
function setAudio(id, index) {
  if (!direct) {
    audio.src = base + `jobs/${id}/audio/${index}`;
    return true;
  }
  const blob = direct.audio(id, index);
  if (!blob) {
    notice('本页的音频缓存已失效，请重新生成');
    return false;
  }
  releaseBlob();
  blobURL = URL.createObjectURL(blob);
  audio.src = blobURL;
  return true;
}
let state,
  prefs,
  card,
  source = '',
  sourceIndex = null,
  tab = 'lines',
  provider = context().accountStorage.getItem(providerPreferenceKey) || 'minimax',
  lines = [],
  narrationFallback = false,
  job = null,
  selected = -1,
  epoch = 0,
  playing = false,
  rate = 1,
  voices = {},
  busy = false,
  dirty = false;
let preview = null;
let commands = Promise.resolve();
let openingAuto = false;
let savingLibrary = false;
let queryingVoice = false;
const voiceListFallback = new Set();
const pendingVoiceLists = new Map();
const getCard = () => {
  const c = context();
  return c.groupId ? `group_${c.groupId}` : c.characters?.[c.characterId]?.avatar || 'default';
};
const notice = (message) => {
  $('#vh-notice').textContent = message;
};
function report(e) {
  busy = false;
  notice(e.message);
  if (!dialog.open) window.toastr?.warning(e.message, 'VoiceHub');
}
const defaults = () => ({
  mode: 'gal',
  lang: '',
  prompt,
  filters,
  depth: 4,
  role: 'system',
  buffer: 2,
  volume: 1,
  durationFactor: 1,
  emoAlpha: 0.6,
  useRandom: false,
  inline: false,
  manualVoices: {},
  cards: {},
});
function initCard() {
  const key = 'card:' + card;
  prefs.cards[key] ??= {
    current: '默认',
    sets: {
      默认: state.mock
        ? {
            旁白: { provider: 'minimax', voice: 'narrator' },
            小夏: { provider: 'breeze', voice: 'summer' },
            林深: { provider: 'index', voice: 'lin' },
          }
        : {},
    },
  };
  return prefs.cards[key];
}
const map = () => {
  const s = initCard();
  return s.sets[s.current];
};
function roleModel(id, voice) {
  if (!voice || state.profiles[id]?.mode === 'third') return '';
  const model = availableVoices(id).find((entry) => entry.id === voice)?.model;
  return modelOptions(id)?.includes(model) ? model :
    officialCosyProfile(id) ? detectCosyVoiceModel(voice, modelOptions(id)) : '';
}
function resolve(line, scoped = false) {
  const { display: _display, ...segment } = line;
  let v = Object.hasOwn(map(), line.speaker) ? map()[line.speaker] : null;
  if (scoped && v?.provider !== provider) v = null;
  const id = v?.provider || provider;
  const profile = state.profiles[id];
  const valid = providerAvailable(id) && !profile.migrationRequired && (!v?.mode || v.mode === profile.mode);
  const voice = valid ? v?.voice || '' : '';
  return {
    ...segment,
    voice,
    provider: id,
    speed: v?.speed || 1,
    model: profile?.mode === 'third' ? '' : roleModel(id, voice) || v?.model || '',
    ...(id === 'index' && profile?.protocol !== 'openai' && {
      indexOptions: { durationFactor: prefs.durationFactor, emoAlpha: prefs.emoAlpha, useRandom: prefs.useRandom },
    }),
  };
}
async function refresh() {
  const next = await api('state');
  if (state?.profiles.cosyvoice?.version !== next.profiles.cosyvoice?.version) delete voices.cosyvoice;
  state = next;
  const preferred = context().accountStorage.getItem(providerPreferenceKey) || 'minimax';
  provider = providerAvailable(preferred) ? preferred : Object.keys(names).find(providerAvailable) || 'minimax';
  if (!dirty) {
    prefs = { ...defaults(), ...state.settings };
    audio.volume = Math.max(0, Math.min(1, Number(prefs.volume) || 0));
  }
}
async function save() {
  await api('settings', prefs);
  dirty = false;
  notice('已保存');
}
function currentRevision() {
  let h = 2166136261;
  for (const ch of JSON.stringify([context().chatId, sourceIndex, lines.map((line) => resolve(line)), state.profiles]))
    h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return String(h >>> 0);
}
function stopAudio() {
  epoch++;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  releaseBlob();
  audio.dataset.current = '';
  selected = -1;
  playing = false;
  dock.hidden = true;
}
function resetPlayer() {
  if (job) {
    clearPending(job);
    void detachActive(job).catch(() => {});
  }
  if (preview?.lines.some(remotePending)) void cancelRemote(preview.id).catch(() => {});
  stopAudio();
  busy = false;
  job = null;
  preview = null;
}
function readLines() {
  ({ lines, fallback: narrationFallback } = parseForPlayback(source, prefs));
  job = restorePlaybackJob(state.recent, card, currentRevision(), lines.length);
}
async function open(index = null, page = 'lines', show = true) {
  const turn = ++open.turn;
  const c = context(),
    text = index === null ? demo : c.chat[index]?.mes;
  if (!text) return;
  const target = getCard();
  if (show && !dialog.open) dialog.showModal();
  notice('');
  await refresh();
  if (turn !== open.turn || getCard() !== target) return false;
  const changed = target !== card || source !== text || index !== sourceIndex;
  if (changed) {
    resetPlayer();
    source = text;
    sourceIndex = index;
    card = target;
  }
  if (!job || job.revision !== currentRevision()) {
    if (job) resetPlayer();
    readLines();
  }
  tab = show && index === null && page === 'lines' && state.direct &&
    !Object.values(state.profiles).some((p) => p.configured) ? 'providers' : page;
  render();
  if (show && tab === 'roles') loadRoleVoices();
  if (job?.active && !job.batches.length) void driveJob(job).catch(report);
  return true;
}
open.turn = 0;
function render() {
  $('header small').textContent = state.mock ? '模拟 · 固定样音' : state.direct ? '浏览器直连' : state.embedded ? '酒馆服务端' : '独立服务';
  for (const el of dialog.querySelectorAll('nav button'))
    el.classList.toggle('active', el.dataset.act === `tab:${tab}`);
  const section = $('section');
  const store = initCard();
  const profile = `<div class="vh-row"><strong>${sourceIndex === null ? '示例对白' : `消息 #${sourceIndex}`}</strong>
    <select id="vh-set" aria-label="配音方案">${options(Object.fromEntries(Object.keys(store.sets).map((n) => [n, n])), store.current)}</select>
    ${button('add', 'plus', '新建配音方案')}${button('rename', 'pen', '重命名配音方案')}${button('remove', 'trash-can', '删除配音方案')}</div>`;
  if (tab === 'lines') {
    section.innerHTML =
      profile +
      `<div class="vh-row vh-actions">${button('play', 'play', '整条播放', '整条播放')}${button('prepare', 'cloud-arrow-down', '预生成', '预生成')}${button('tab:roles', 'sliders', '配置音色')}</div>
    ${narrationFallback ? '<small>普通文本 · 旁白</small>' : ''}
    <div id="vh-lines">${
      lines
        .map(
          (
            l,
            i,
          ) => `<div class="vh-line" data-i="${i}"><div><b>${esc(l.speaker)}</b><small>${names[resolve(l).provider]} · ${esc(resolve(l).voice || '未绑定')}</small><p>${esc(l.text)}</p><small class="vh-status"></small></div>
      ${button('single:' + i, 'play', '单句播放')}${button('retry:' + i, 'rotate-right', '重试本句')}</div>`,
        )
        .join('') || '<p>这条消息没有可朗读的文字。</p>'
    }</div>`;
  } else if (tab === 'roles') {
    const speakers = [...new Set(['旁白', ...lines.map((l) => l.speaker), ...Object.keys(map())])];
    const id = provider;
    const available = availableVoices(id);
    section.innerHTML =
      profile +
      `<div class="vh-row vh-actions"><strong>${names[id]}</strong>${button('list:' + id, 'arrows-rotate', '加载音色列表')}</div>` +
      speakers
        .map((s, i) => {
          const binding = resolve({ speaker: s }, true);
          const other = resolve({ speaker: s });
          const model = roleModel(id, binding.voice);
          return `<div class="vh-binding" data-speaker="${esc(s)}"><div class="vh-row"><strong>${esc(s)}</strong>${button('listen:' + i, 'volume-high', '试听音色')}</div>
      ${other.provider !== id && other.voice ? `<small>已绑定 ${esc(names[other.provider])}</small>` : ''}
      <div class="vh-role-voice">${voiceControl(available, binding.voice)}</div>
      ${id !== 'index' && state.profiles[id].mode !== 'third' ? `<label>模型<select data-field="model" ${model ? 'disabled' : ''}>${options({ '': '跟随服务商', ...modelLabels(id) }, binding.model)}</select></label>` : ''}
      <label>语速 <input data-field="speed" type="range" min=".7" max="1.2" step=".05" value="${esc(binding.speed)}"></label></div>`;
        })
        .join('') +
      `<div class="vh-row">${button('role', 'user-plus', '添加角色', '添加角色')}${id === 'index' ? button('import', 'file-import', '预览原版映射', '导入原版') : ''}</div>`;
  } else if (tab === 'providers') {
    const p = state.profiles[provider];
    section.innerHTML = `<div class="vh-row">${Object.keys(names)
      .map(
        (id) => `<button class="${provider === id ? 'active' : ''}" data-act="provider:${id}" ${providerAvailable(id) ? '' : 'disabled title="请更新 VoiceHub 酒馆服务端"'}>${names[id]}</button>`,
      )
      .join('')}</div>
      <fieldset ${!state.admin ? 'disabled' : ''}><label>接入方式<select id="vh-mode">${providerModes(provider, p.mode)}</select></label>
      ${
        state.admin
          ? `<div id="vh-third" ${p.mode === 'third' ? '' : 'hidden'}>
      <label>API 协议<select id="vh-protocol">${options(provider === 'cosyvoice' ? { openai: 'OpenAI 兼容' } : { native: names[provider] + ' 兼容', openai: 'OpenAI 兼容' }, p.protocol || 'native')}</select></label>
      <label>合成 URL<input id="vh-url" type="url" autocomplete="off" maxlength="800" placeholder="${p.protocol === 'openai' ? endpoints.index : endpoints[provider]}" value="${esc(p.url)}"></label>
      ${supportsVoiceList() ? manualVoiceListFields(provider, p) :
      '<p>更新 VoiceHub 酒馆服务端插件后可配置第三方音色列表。</p>'}</div>`
          : ''
      }
      ${state.direct && provider === 'index' ? `<div id="vh-original-url" ${p.mode === 'original' ? '' : 'hidden'}><label>IndexTTS 合成 URL<input id="vh-index-url" type="url" autocomplete="off" maxlength="800" placeholder="https://tts.example.test/v1/audio/speech" value="${esc(p.mode === 'original' ? p.url : '')}"></label></div>` : ''}
      ${state.admin && provider === 'cosyvoice' ? `<div id="vh-workspace-fields" ${p.mode === 'third' ? 'hidden' : ''}><label>Workspace ID（可选）<input id="vh-workspace" maxlength="63" autocomplete="off" value="${esc(p.workspace)}"></label></div>` : ''}
      ${providerModelFields(p)}
      <label>${state.direct ? 'API Key（仅本页）' : 'API Key'}<input type="password" autocomplete="new-password" id="vh-key" ${state.mock ? 'disabled' : ''} placeholder="${state.mock ? '模拟环境 · 无需密钥' : (p.keyPresent ?? p.configured) ? '已配置 · 留空不变' : '未配置'}"></label>
      ${state.admin && !state.mock && location.protocol === 'http:' && !globalThis.isSecureContext ? '<p>当前酒馆页面未加密。仅在可信内网配置密钥，公网请使用 HTTPS。</p>' : ''}
      <div class="vh-row">${button('connect', 'floppy-disk', '保存连接', '保存连接')}${state.mock ? '' : button('clear-key', 'key', '清除密钥')}</div></fieldset>
      ${state.direct && provider === 'breeze' && p.mode === 'cloud' ? '<p>Breeze 官方接口需要 VoiceHub 酒馆服务端插件，或改用支持 CORS 的第三方接口。</p>' : ''}
      ${provider === 'cosyvoice' && state.direct ? '<p>百炼新加坡官方需使用酒馆服务端；浏览器直连支持北京官方与兼容接口。</p>' : ''}
      ${provider === 'cosyvoice' && state.mock ? '<p>当前为模拟环境，不连接阿里云百炼。</p>' : ''}
      ${provider === 'cosyvoice' && !state.direct && !state.mock && !state.cosyVoiceOfficialList ? '<p>更新 VoiceHub 酒馆服务端插件后可拉取百炼复刻音色。</p>' : ''}
      ${state.embedded && provider === 'index' && p.mode === 'original' && !p.configured ? '<p>未配置原版 IndexTTS 合成 URL。</p>' : ''}
      <details id="vh-library" open><summary>我的音色 · <span id="vh-library-count">${savedVoices(provider).length}</span></summary>
      <form id="vh-library-form">
      <label>${provider === 'index' ? '音色 ID / 文件名' : '音色 ID'}<input name="voiceId" required maxlength="${voiceIdLimit}" autocomplete="off"></label>
      <label>名称（可选）<input name="voiceName" maxlength="${voiceNameLimit}" autocomplete="off"></label>
      ${officialCosyProfile(provider) ? `<label>模型<select name="voiceModel">${options({ '': '从 ID 识别 / 跟随连接', ...modelLabels(provider) }, '')}</select></label>` : ''}
      <div class="vh-row"><button type="submit">${icon('plus')} 保存音色</button>
      ${officialCosyProfile(provider) && state.cosyVoiceOfficialQuery ? button('query-voice', 'magnifying-glass', '向百炼查询并保存', '查询并保存') : ''}</div></form>
      <div id="vh-library-rows">${libraryRows(provider)}</div></details>
      <div class="vh-row">${button('list:' + provider, 'list', '获取音色', '获取音色')}<small id="vh-voice-count">${voices[provider]?.length ?? 0} 个音色</small></div>
      ${p.migrationRequired ? '<p>旧接入方式已移除，请重新保存连接并绑定音色。</p>' : ''}
      <div id="vh-voice-rows">${voiceRows(provider)}</div>`;
  } else {
    const checks = { inline: '聊天正文逐句播放按钮', inject: '注入角色与情绪提示词', auto: '自动预生成', progressive: '边生成边播放' };
    section.innerHTML = `<label>连接方式<select id="vh-connection">${options({ auto: '自动', browser: '浏览器直连' }, preferDirect() ? 'browser' : 'auto')}</select></label>
      <label>解析模式<select data-pref="mode">${options({ gal: 'GAL 对话', book: '听书' }, prefs.mode)}</select></label>
      <label>配音语言<select data-pref="lang">${options({ '': '原文', JA: '日语', EN: '英语', ES: '西班牙语', AR: '阿拉伯语' }, prefs.lang)}</select></label>
      ${Object.entries(checks)
        .map(
          ([k, n]) =>
            `<label><input type="checkbox" data-pref="${k}" ${prefs[k] ? 'checked' : ''}>${n}</label>`,
        )
        .join('')}
      <label>起播句数<input type="number" min="1" max="20" data-pref="buffer" value="${esc(prefs.buffer)}"></label>
      <label>播放音量<input type="range" min="0" max="1" step=".05" data-pref="volume" value="${esc(prefs.volume)}"></label>
      <details><summary>IndexTTS 原生推理</summary>
      <label>生成时长倍率<input type="number" min=".5" max="2" step=".05" data-pref="durationFactor" value="${esc(prefs.durationFactor)}"></label>
      <label>情感强度<input type="number" min="0" max="1" step=".05" data-pref="emoAlpha" value="${esc(prefs.emoAlpha)}"></label>
      <label><input type="checkbox" data-pref="useRandom" ${prefs.useRandom ? 'checked' : ''}>随机情绪参考</label></details>
      <details><summary>提示词与过滤规则</summary><textarea data-pref="prompt" rows="6">${esc(prefs.prompt)}</textarea>
      <label>注入角色<select data-pref="role">${options({ system: 'System', user: 'User', assistant: 'Assistant' }, prefs.role)}</select></label>
      <label>深度<input type="number" min="0" max="100" data-pref="depth" value="${esc(prefs.depth)}"></label>
      <label>正则过滤 JSON</label><textarea data-pref="filters" rows="5">${esc(JSON.stringify(prefs.filters, null, 2))}</textarea></details>
      <div class="vh-row"><span>${state.cache.count} 条缓存 · ${((state.cache.bytes || 0) / 1048576).toFixed(1)} MB</span>${button('clear', 'trash-can', '清除我的音频缓存')}</div>`;
  }
  $('footer').innerHTML =
    tab === 'lines'
      ? `<div class="vh-row">${button('prev', 'backward-step', '上一句')}${button('toggle', 'play', '播放或暂停')}${button('next', 'forward-step', '下一句')}${button('stop', 'stop', '停止任务')}
    <input type="range" id="vh-time" min="0" max="100" value="0" aria-label="句内进度"><select aria-label="播放倍速" id="vh-rate">${options({ 0.75: '0.75×', 1: '1×', 1.25: '1.25×', 1.5: '1.5×', 2: '2×' }, String(rate))}</select></div>`
      : tab === 'providers'
        ? ''
        : `<div class="vh-row">${button('save', 'floppy-disk', '保存设置', '保存设置')}</div>`;
  sync();
}
function providerModes(id, selected) {
  if (id !== 'cosyvoice' || !state.direct) return options(modes[id], selected);
  const { global, ...browserModes } = modes[id];
  return `${options(browserModes, selected)}<option value="global" disabled>${global}</option>`;
}

function manualVoiceListFields(id, p) {
  const auto = discoverVoiceList(id, p.protocol, p.url);
  const manual = p.voiceListURL &&
    (p.voiceListURL !== auto?.voiceListURL || p.voiceListFormat !== auto?.voiceListFormat);
  return `<details id="vh-voice-list-manual" ${manual || voiceListFallback.has(id) ? 'open' : ''}>
      <summary>手动配置音色列表</summary>
      <label>音色列表 URL<input id="vh-voice-list-url" type="url" autocomplete="off" maxlength="800" placeholder="https://tts.example.test/v1/voices" value="${esc(manual ? p.voiceListURL : '')}"></label>
      <label>音色列表协议<select id="vh-voice-list-format">${options({ get: 'GET · JSON', minimax: 'POST · MiniMax 兼容' }, manual ? p.voiceListFormat : 'get')}</select></label>
      </details>`;
}
const voiceRows = (id) => {
  const labels = new Map(savedVoices(id).map(({ id, name }) => [id, name]));
  return (voices[id] || []).map((v, i) =>
    `<div class="vh-line"><div><b>${esc(labels.get(v.id) || v.name)}</b><p>${esc(v.id)}</p>${v.model ? `<small>${esc(v.model)}</small>` : ''}</div>
    ${button('note-voice:' + i, 'pen', '备注音色')}</div>`).join('');
};
const libraryRows = (id) => savedVoices(id).map((v, i) =>
  `<div class="vh-line"><div><b>${esc(v.name)}</b>${v.name === v.id ? '' : `<p>${esc(v.id)}</p>`}${v.model ? `<small>${esc(v.model)}</small>` : ''}</div>
  ${button('edit-voice:' + i, 'pen', '编辑音色备注')}${button('forget-voice:' + i, 'trash-can', '移出我的音色')}</div>`).join('');

async function saveLibrary(id, next, message) {
  if (savingLibrary) return false;
  const mode = state.profiles[id].mode;
  const manualVoices = { ...prefs.manualVoices, [`${id}:${mode}`]: next };
  savingLibrary = true;
  try {
    await api('settings', { ...prefs, manualVoices });
    prefs.manualVoices = manualVoices;
    if (tab === 'providers' && provider === id && state.profiles[id].mode === mode) {
      $('#vh-library-count').textContent = String(next.length);
      $('#vh-library-rows').innerHTML = libraryRows(id);
      $('#vh-voice-rows').innerHTML = voiceRows(id);
      notice(message);
    } else if (tab === 'roles') render();
    return true;
  } finally {
    savingLibrary = false;
  }
}

async function queryOfficialVoice() {
  if (queryingVoice || savingLibrary || !officialCosyProfile(provider) || !state.cosyVoiceOfficialQuery) return;
  const owner = state.profiles.cosyvoice;
  const form = $('#vh-library-form');
  const fields = new FormData(form);
  const id = fields.get('voiceId').trim();
  const alias = fields.get('voiceName');
  if (!id) throw Error('请填写完整的百炼音色 ID');
  queryingVoice = true;
  notice('正在查询百炼音色…');
  try {
    let voice;
    try {
      voice = await api('voices/cosyvoice/query', { id });
    } catch (e) {
      if (form.isConnected && state.profiles.cosyvoice === owner) throw e;
      return;
    }
    if (!form.isConnected || state.profiles.cosyvoice !== owner) return;
    if (voice.status !== 'OK') throw Error({
      DEPLOYING: '百炼正在处理此音色（DEPLOYING），还不能合成',
      UNDEPLOYED: '百炼审核未通过（UNDEPLOYED），此音色不能合成',
      UNKNOWN: '百炼未确认此音色可用',
    }[voice.status] || '百炼未确认此音色可用');
    const entries = putManualVoice(savedVoices('cosyvoice'), voice.id, alias.trim() || voice.name.slice(0, voiceNameLimit), voice.model);
    if (await saveLibrary('cosyvoice', entries, `百炼确认可用，已保存 · ${voice.model}`)) form.reset();
  } finally {
    queryingVoice = false;
  }
}

function revealVoiceListFallback(id) {
  voiceListFallback.add(id);
  const manual = $('#vh-voice-list-manual');
  if (tab === 'providers' && provider === id && manual) manual.open = true;
}

function loadRoleVoices() {
  const profile = state.profiles[provider];
  if (profile?.configured && !voices[provider] && !(profile.mode === 'third' && !profile.voiceListURL))
    loadVoices(provider).catch(report);
}

async function loadVoices(id, afterSave = false) {
  const profile = state.profiles[id];
  const third = profile.mode === 'third' && !state.mock && supportsVoiceList();
  const officialCosy = id === 'cosyvoice' && liveCosyVoice();
  const showStatus = () => dialog.open && provider === id && (tab === 'roles' || tab === 'providers');
  const saved = afterSave ? '已保存连接。' : '';
  if (third && state.admin && !profile.voiceListURL) {
    revealVoiceListFallback(id);
    if (showStatus()) notice(`${saved}未识别音色列表接口，请手填列表 URL 或音色 ID。`);
    return;
  }
  if (pendingVoiceLists.get(id) === profile) return;
  pendingVoiceLists.set(id, profile);
  if (showStatus()) notice(`${saved}正在拉取音色…`);
  try {
    const rows = await api('voices/' + id);
    if (state.profiles[id] !== profile) return;
    voices[id] = rows;
    if (!rows.length && third) revealVoiceListFallback(id);
    if (showStatus()) {
      if (tab === 'roles') render();
      else {
        $('#vh-voice-count').textContent = `${rows.length} 个音色`;
        $('#vh-voice-rows').innerHTML = voiceRows(id);
      }
      const enrolled = officialCosy ? rows.filter((voice) => voice.model).length : 0;
      notice(officialCosy ? (enrolled ? `${saved}已拉取 ${enrolled} 个百炼复刻音色` :
        `${saved}未找到可用的百炼复刻音色。请核对地域、业务空间和审核状态，或按完整 ID 查询。`) :
        third && !rows.length ? `${saved}未获取到音色，请检查列表 URL 或手填音色 ID。` :
          id === 'cosyvoice' && !rows.length ? '当前模型无预置示例，请填入该模型对应的音色 ID' :
            `${saved}${names[id]} · ${rows.length} 个音色`);
    }
  } catch (error) {
    if (state.profiles[id] !== profile) return;
    if (officialCosy) {
      if (showStatus()) notice(`${saved}百炼音色拉取失败：${error.message}`);
      return;
    }
    if (!third) throw error;
    revealVoiceListFallback(id);
    if (showStatus()) notice(`${saved}拉取音色失败：${error.message}。请检查列表 URL 或手填音色 ID。`);
  } finally {
    if (pendingVoiceLists.get(id) === profile) pendingVoiceLists.delete(id);
  }
}
function providerModelFields(p) {
  if (!useModelSelect(provider)) {
    return `<label>模型 ID<input id="vh-model" list="vh-models" value="${esc(p.model)}"></label>
      <datalist id="vh-models">${models[provider].map((v) => `<option value="${v}"></option>`).join('')}</datalist>`;
  }
  const choices = modelOptions(provider);
  const official = p.mode !== 'third';
  const legacy = official && !choices.includes(p.model);
  const selected = official || choices.includes(p.model) ? p.model : defaultModel(provider);
  return `<div id="vh-official-model" ${official ? '' : 'hidden'}><label>模型 ID<select id="vh-model">
    ${options(modelLabels(provider), selected)}
    ${legacy ? `<option value="${esc(p.model)}" data-legacy selected>${esc(p.model)}（已保存）</option>` : ''}
    </select></label></div>
    <div id="vh-third-model" ${official ? 'hidden' : ''}><label>模型 ID<input id="vh-custom-model" value="${esc(p.model)}" maxlength="128"></label></div>`;
}
function sync() {
  for (const el of dialog.querySelectorAll('.vh-line[data-i]')) {
    const i = Number(el.dataset.i),
      l = job?.lines[i];
    el.classList.toggle('current', selected === i);
    el.querySelector('.vh-status').textContent = l
      ? (l.cached ? '缓存' : labels[l.status]) + (l.error ? ' · ' + l.error : '')
      : '';
  }
  for (const root of [dialog, dock]) {
    const b = root.querySelector('[data-act="toggle"]');
    if (b) b.innerHTML = icon(playing ? 'pause' : 'play');
  }
  dock.querySelector('span').textContent =
    selected >= 0 ? `${selected + 1}/${lines.length} ${lines[selected]?.speaker || ''}` : 'VoiceHub';
  dock.hidden = dialog.open || selected < 0;
  dock.querySelector('[data-act="mute"]').setAttribute('aria-pressed', String(audio.muted));
}
let startIndex = 0, endIndex = 0;
function tick() {
  if (!playing || selected < 0 || !job) return;
  const l = job.lines[selected];
  if (!l || selected > endIndex) {
    playing = false;
    selected = -1;
    sync();
    return;
  }
  if (l.status !== 'ready') {
    if (!linePending(l)) {
      playing = false;
      notice('本句未完成，可重试或跳至下一句');
      sync();
    }
    return;
  }
  if (startIndex !== endIndex && !prefs.progressive && job.active?.id === l.audioJob &&
      job.active.lines.some(remotePending)) return;
  if (
    prefs.progressive &&
    selected === 0 &&
    job.lines
      .slice(selected, Math.min(endIndex + 1, selected + prefs.buffer))
      .some(linePending)
  )
    return;
  const key = `${l.audioJob}/${l.audioIndex}`;
  if (audio.dataset.current === key) return;
  if (!setAudio(l.audioJob, l.audioIndex)) {
    job.lines[selected] = { status: 'idle' };
    playing = false;
    sync();
    return;
  }
  audio.dataset.current = key;
  audio.playbackRate = rate;
  dialog.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
  playAudio();
}
function playAudio() {
  const turn = epoch;
  audio.play().catch((e) => {
    if (turn !== epoch || e.name === 'AbortError') return;
    playing = false;
    sync();
    notice(e.name === 'NotAllowedError' ? '点播放继续' : '音频不可用，请重试本句');
  });
}
function jump(i, end = lines.length - 1) {
  if (!job || i < 0 || i >= lines.length) return;
  audio.pause();
  audio.dataset.current = '';
  selected = i;
  startIndex = i;
  endIndex = end;
  playing = true;
  sync();
  tick();
}
audio.onended = () => {
  if (playing) {
    audio.dataset.current = '';
    selected++;
    sync();
    tick();
    if (job?.batches.length) void driveJob(job).catch(report);
  }
};
audio.ontimeupdate = () => {
  if ($('#vh-time')) $('#vh-time').value = audio.duration ? (100 * audio.currentTime) / audio.duration : 0;
};
function clearPending(target, keepIndex = -1, status = 'idle') {
  target.batches.length = 0;
  const submitted = target.submitting;
  if (submitted && !(submitted.offset === keepIndex && submitted.segments.length === 1)) {
    submitted.controller.abort();
    target.submitting = null;
  }
  target.lines.forEach((line, i) => {
    if (line.status === 'waiting' && target.submitting?.offset !== i) target.lines[i] = { status };
  });
}
function orderedCommand(run) {
  const result = commands.then(run);
  commands = result.catch(() => {});
  return result;
}
const cancelRemote = (id) => orderedCommand(() => api(`jobs/${id}/cancel`, {}));
async function detachActive(target, explicitlyStop = false) {
  const batch = target.active;
  if (!batch) return;
  target.active = null;
  if (!(batch.owned || explicitlyStop) || !batch.lines.some(remotePending)) return;
  target.restored?.delete(batch.id);
  target.lines.forEach((line, i) => {
    if (line.audioJob === batch.id && remotePending(line)) target.lines[i] = { status: 'cancelled' };
  });
  return cancelRemote(batch.id);
}
function admit(payload, valid, received, signal) {
  // A late POST response belongs to its original intent, not the newly opened message.
  return waitForAdmission(() => orderedCommand(async () => {
    if (!valid()) return;
    const remote = await api('jobs', payload);
    if (valid()) received(remote);
    else if (remote.lines.some(remotePending)) {
      await api(`jobs/${remote.id}/cancel`, {}).catch(() => {});
    }
  }), { valid, signal, onWait: () => notice('语音队列忙，等待可用位置…') });
}
function nextRestored(target) {
  for (const batch of target.restored?.values() ?? []) {
    if (batch.lines.some((line, i) => {
      const index = batch.offset + i;
      return (target.focus < 0 || target.focus === index) &&
        remotePending(line) && target.lines[index]?.audioJob === batch.id;
    })) return batch;
  }
  return null;
}
async function driveJob(target) {
  if (target.driving) return;
  target.driving = true;
  const activeCard = card;
  try {
    while (job === target) {
      target.active ??= nextRestored(target);
      if (!target.active) {
        const batch = target.batches[0];
        if (!batch) return;
        // Do not fill the browser's small in-memory audio cache far ahead of playback.
        const ahead = prefs.progressive ? (selected === 0 ? Math.max(2, prefs.buffer - 1) : 2) : 0;
        if (state.direct && batch.plan.play && (selected < 0 || batch.offset > selected + ahead)) return;
        target.batches.shift();
        const { offset, segments } = batch;
        batch.controller = new AbortController();
        target.submitting = batch;
        const valid = () => job === target && target.submitting === batch;
        try {
          await admit({ segments, requestId: freshId(), revision: `${target.revision}:${offset}`, card: activeCard },
            valid, (created) => {
              target.active = { id: created.id, offset, lines: created.lines, owned: true, plan: batch.plan };
              mergeBatch(target, created, offset);
            }, batch.controller.signal);
        } catch (error) {
          if (!valid()) continue;
          clearPending(target);
          for (let i = 0; i < segments.length; i++) {
            target.lines[offset + i] = { status: error.queueFull ? 'idle' : 'unknown', error: error.message };
          }
          sync();
          tick();
          throw error;
        }
        if (!valid()) continue;
        target.submitting = null;
        notice('');
        sync();
        tick();
      }
      const batch = target.active;
      if (batch.lines.some(remotePending)) {
        await new Promise((r) => setTimeout(r, 600));
        if (job !== target) return;
        if (batch !== target.active) continue;
        let next;
        try {
          next = await api('jobs/' + batch.id);
        } catch {
          if (job === target && batch === target.active) {
            notice('连接中断，回到页面后再查询');
            return;
          }
          continue;
        }
        if (job !== target) return;
        if (batch !== target.active) continue;
        batch.lines = next.lines;
        mergeBatch(target, next, batch.offset, { onlyOwned: true });
      }
      if (!batch.lines.some(remotePending)) {
        if (target.batches.length && target.batches[0].plan === batch.plan &&
            batch.lines.some((line) => ['failed', 'unknown', 'cancelled'].includes(line.status))) clearPending(target);
        target.restored?.delete(batch.id);
        target.active = null;
      }
      sync();
      tick();
    }
  } finally {
    target.driving = false;
  }
}
async function submit(play, index = -1, force = false) {
  if (busy) return;
  if (!lines.length) throw Error('这条消息没有可朗读的文字');
  if (!Number.isInteger(index) || index < -1 || index >= lines.length) return;
  const single = index >= 0, offset = single ? index : 0;
  const end = single ? index : lines.length - 1;
  const revision = currentRevision();
  if (job?.revision !== revision) {
    if (job) resetPlayer();
    job = restorePlaybackJob(state.recent, card, revision, lines.length) ?? createPlaybackJob(revision, lines.length);
  }
  const target = job;
  target.focus = index;
  if (single) {
    const line = target.lines[index];
    // Leave an accepted batch alone if it is already supplying the selected line.
    clearPending(target, index);
    if (target.active && !(remotePending(line) && line.audioJob === target.active.id)) {
      void detachActive(target).catch(() => {});
    }
    sync();
  }
  if (state.direct) {
    for (let i = offset; i <= end; i++) {
      const line = target.lines[i];
      if (line.status === 'ready' && !direct.audio(line.audioJob, line.audioIndex)) target.lines[i] = { status: 'idle' };
    }
  }
  const group = target.lines.slice(offset, end + 1);
  if ((!force || group.some(linePending)) && group.every(reusable)) {
    if (play) jump(offset, end);
    await driveJob(target);
    return;
  }
  const existing = (line) => linePending(line) || (!force && line.status === 'ready');
  if (
    !state.mock &&
    (force || group.some((line) => line.status === 'unknown')) &&
    !confirm('重新提交可能再次计费，继续吗？')
  )
    return;
  const segments = group.map((line, i) => existing(line) ? null : resolve(lines[offset + i]));
  const missing = segments.find((v) => v && !v.voice);
  if (missing) {
    tab = 'roles';
    render();
    throw Error(`请先为「${missing.speaker}」绑定音色`);
  }
  if (state.direct) {
    const disconnected = segments.find((v) => v && !state.profiles[v.provider]?.configured);
    if (disconnected) {
      tab = 'providers';
      if (!dialog.open) dialog.showModal();
      render();
      throw Error(`请在服务商页选择并配置 ${names[disconnected.provider]}`);
    }
  }
  if (dirty) {
    busy = true;
    const turn = epoch;
    try {
      await save();
    } finally {
      if (turn === epoch) busy = false;
    }
    if (turn !== epoch || job !== target) return;
  }
  const plan = { play };
  for (const batch of splitBatches(segments, offset, state.direct, play)) {
    target.batches.push({ ...batch, plan });
    for (let i = batch.offset; i < batch.offset + batch.segments.length; i++) target.lines[i] = { status: 'waiting' };
  }
  notice('正在提交…');
  if (play) jump(offset, end);
  else sync();
  await driveJob(target);
}
async function action(code) {
  const [act, arg] = code.split(':');
  const i = Number(arg);
  notice('');
  if (act === 'close') return dialog.close();
  if (act === 'expand') {
    dialog.showModal();
    tab = 'lines';
    render();
    return;
  }
  if (act === 'stop') {
    if (!job) {
      resetPlayer();
      sync();
      return;
    }
    clearPending(job, -1, 'cancelled');
    const cancelled = detachActive(job, true);
    stopAudio();
    sync();
    await cancelled;
    return;
  }
  if (act === 'toggle') {
    if (selected < 0) return submit(true);
    playing = !playing;
    if (!playing) audio.pause();
    else if (audio.dataset.current) playAudio();
    else tick();
    sync();
    if (playing && job?.batches.length) void driveJob(job).catch(report);
    return;
  }
  if (act === 'mute') {
    audio.muted = !audio.muted;
    sync();
    return;
  }
  if (act === 'prev' || act === 'next') {
    const n = selected + (act === 'prev' ? -1 : 1);
    if (n < 0 || n >= lines.length) return;
    if (startIndex === endIndex || !reusable(job?.lines[n])) return submit(true, n);
    jump(n, endIndex);
    if (job?.batches.length) void driveJob(job).catch(report);
    return;
  }
  if (act === 'play' || act === 'prepare') return submit(act === 'play');
  if (act === 'single' || act === 'retry') return submit(true, i, act === 'retry');
  if (act === 'tab') {
    if (tab === 'prefs') {
      readOptions();
      resetPlayer();
      readLines();
    }
    tab = arg;
    render();
    if (tab === 'roles') loadRoleVoices();
    return;
  }
  if (act === 'provider') {
    if (tab !== 'providers' || !Object.hasOwn(names, arg) || !providerAvailable(arg)) return;
    provider = arg;
    context().accountStorage.setItem(providerPreferenceKey, provider);
    render();
    return;
  }
  if (act === 'list') {
    await loadVoices(arg);
    return;
  }
  if (act === 'query-voice') return queryOfficialVoice();
  if (act === 'note-voice' || act === 'edit-voice') {
    const entries = savedVoices(provider);
    const voice = (act === 'note-voice' ? voices[provider] : entries)?.[i];
    if (!voice) return;
    const previous = entries.find((entry) => entry.id === voice.id);
    const name = window.prompt('音色备注', previous?.name || '')?.trim();
    if (!name) return;
    await saveLibrary(provider, putManualVoice(entries, voice.id, name, voice.model || previous?.model), '已保存音色备注');
    return;
  }
  if (act === 'forget-voice') {
    const entries = savedVoices(provider);
    if (entries[i]) await saveLibrary(provider, entries.filter((_, j) => j !== i), '已移出我的音色');
    return;
  }
  if (act === 'connect' || act === 'clear-key') {
    if (act === 'clear-key' && !confirm('清除当前供应商密钥？')) return;
    const id = provider;
    const p = state.profiles[id],
      mode = $('#vh-mode').value;
    const key = $('#vh-key').value;
    const url = mode === 'third' ? $('#vh-url').value.trim() :
      state.direct && mode === 'original' ? $('#vh-index-url').value.trim() : undefined;
    const protocol = mode === 'third' ? $('#vh-protocol').value : undefined;
    const workspace = provider === 'cosyvoice' && mode !== 'third' ? $('#vh-workspace').value.trim() : '';
    if (
      !state.mock && (!state.direct || p.keyPresent) &&
      (mode !== p.mode || url !== p.url || protocol !== p.protocol || workspace !== (p.workspace || '')) &&
      !confirm('接入目标已变化，不会沿用原密钥。继续吗？')
    )
      return;
    const manualURL = mode === 'third' && supportsVoiceList() ? $('#vh-voice-list-url').value.trim() : '';
    const voiceList = mode === 'third' && supportsVoiceList()
      ? manualURL ? { voiceListURL: manualURL, voiceListFormat: $('#vh-voice-list-format').value }
        : discoverVoiceList(id, protocol, url) ?? { voiceListURL: '' }
      : {};
    state.profiles = await api('providers', {
      id,
      mode,
      url,
      protocol,
      ...voiceList,
      workspace,
      key,
      model: useModelSelect(provider) && mode === 'third' ? $('#vh-custom-model').value : $('#vh-model').value,
      clear: act === 'clear-key',
    });
    delete voices[id];
    voiceListFallback.delete(id);
    resetPlayer();
    render();
    if (act === 'connect' && ((mode === 'third' && supportsVoiceList() && !state.mock) ||
        (id === 'cosyvoice' && liveCosyVoice() && state.profiles[id].configured)))
      await loadVoices(id, true);
    else notice(state.mock ? '模拟配置已保存' : '已保存连接，尚未试听');
    return;
  }
  if (act === 'clear') {
    if (!confirm('清除本账号的生成缓存？配音配置会保留。')) return;
    await api('cache/clear', {});
    resetPlayer();
    await refresh();
    render();
    return;
  }
  if (act === 'listen') {
    if (busy) return;
    if (!state.mock && !confirm('试听会调用所选服务并可能计费，继续吗？')) return;
    const speaker = dialog.querySelectorAll('.vh-binding')[i].dataset.speaker;
    const seg = resolve({ speaker, text: '这是语音播放测试。', lang: 'ZH' }, true);
    if (!seg.voice) throw Error('请填写音色 ID');
    resetPlayer();
    const turn = epoch;
    busy = true;
    try {
      const valid = () => turn === epoch;
      await admit({ card, requestId: freshId(), revision: 'preview', segments: [seg] },
        valid, (result) => { preview = result; });
      if (!valid() || !preview) return;
      const testId = preview.id;
      while (turn === epoch && remotePending(preview.lines[0])) {
        await new Promise((r) => setTimeout(r, 500));
        if (turn !== epoch) return;
        const next = await api('jobs/' + testId);
        if (turn !== epoch) return;
        preview = next;
      }
      if (epoch !== turn) return;
      if (preview.lines[0].status !== 'ready') throw Error(preview.lines[0].error || '试听失败');
      if (setAudio(preview.id, 0)) playAudio();
    } catch (error) {
      if (turn === epoch) throw error;
    } finally {
      if (turn === epoch) {
        busy = false;
        preview = null;
      }
    }
    return;
  }
  const store = initCard();
  if (act === 'add') {
    const n = window.prompt('新配音方案名称')?.trim();
    if (!n || n in store.sets) return;
    store.sets[n] = structuredClone(map());
    store.current = n;
  } else if (act === 'rename') {
    const n = window.prompt('配音方案名称', store.current)?.trim();
    if (!n || n in store.sets) return;
    store.sets[n] = map();
    delete store.sets[store.current];
    store.current = n;
  } else if (act === 'remove') {
    if (Object.keys(store.sets).length === 1) throw Error('至少保留一套配音方案');
    if (!confirm('删除当前配音方案？')) return;
    delete store.sets[store.current];
    store.current = Object.keys(store.sets)[0];
  } else if (act === 'role') {
    const n = window.prompt('角色名')?.trim();
    if (!n || n in map()) return;
    map()[n] = { provider, voice: '' };
  } else if (act === 'import') {
    if (tab !== 'roles' || provider !== 'index') return;
    const c = context(),
      key = c.groupId ? `group_${c.groupId}` : c.characterId != null ? `char_${c.characterId}` : 'default';
    const old = c.extensionSettings['st-indextts2']?.voiceProfiles?.[key];
    const pairs = Object.entries(old?.configs?.[old.selected] || {}).filter(
      ([n, v]) => !(n in map()) && typeof v === 'string',
    );
    if (!pairs.length) throw Error('原版当前方案没有可新增的映射');
    if (
      !confirm(
        '仅新增以下 IndexTTS 文件名映射，不上传录音。云端音色需要重新绑定。\n' +
          pairs.map(([n, v]) => `${n} → ${v}`).join('\n'),
      )
    )
      return;
    for (const [n, v] of pairs) map()[n] = { provider: 'index', voice: v };
  } else if (act === 'save') {
    if (tab === 'prefs') readOptions();
    await save();
    audio.volume = prefs.volume;
    decorate();
    tab = 'lines';
  }
  if (act !== 'save') dirty = true;
  resetPlayer();
  readLines();
  render();
}
function readOptions() {
  const draft = { ...prefs };
  for (const el of dialog.querySelectorAll('[data-pref]')) {
    const k = el.dataset.pref;
    draft[k] =
      k === 'filters'
        ? JSON.parse(el.value)
        : el.type === 'checkbox'
          ? el.checked
          : el.type === 'number' || el.type === 'range'
            ? Math.min(+el.max, Math.max(+el.min, +el.value))
            : el.value;
  }
  parse(source, draft);
  prefs = draft;
  dirty = true;
}
function handle(e) {
  const b = e.target.closest('[data-act]');
  if (b?.dataset.act === 'voice-list') {
    const field = b.closest('.vh-role-voice');
    field.innerHTML = voiceControl(availableVoices(provider), field.querySelector('input').value.trim());
    field.querySelector('select')?.focus();
    return;
  }
  if (b) action(b.dataset.act).catch(report);
}
dialog.addEventListener('click', handle);
dock.addEventListener('click', handle);
dialog.addEventListener('submit', async (e) => {
  if (e.target.id !== 'vh-library-form') return;
  e.preventDefault();
  const form = e.target;
  if (savingLibrary) return;
  const id = provider;
  const fields = new FormData(form);
  const voice = fields.get('voiceId').trim();
  const model = officialCosyProfile(id) ? detectCosyVoiceModel(voice, modelOptions(id)) || fields.get('voiceModel') : '';
  try {
    const entries = putManualVoice(savedVoices(id), voice, fields.get('voiceName'), model);
    if (await saveLibrary(id, entries, '已保存到我的音色')) form.reset();
  } catch (error) {
    report(error);
  }
});
dialog.onclose = () => {
  if ($('#vh-key')) $('#vh-key').value = '';
  sync();
};
dialog.oninput = (e) => {
  const el = e.target;
  if (((el.id === 'vh-url' || el.id === 'vh-index-url') && state.direct) || el.id === 'vh-workspace')
    $('#vh-key').value = '';
  if (el.id === 'vh-time' && audio.duration) audio.currentTime = (audio.duration * el.value) / 100;
  if (el.id === 'vh-rate') {
    rate = +el.value;
    audio.playbackRate = rate;
  }
  if (el.dataset.field) {
    const row = el.closest('[data-speaker]'),
      speaker = row.dataset.speaker;
    if (Object.hasOwn(Object.prototype, speaker)) return;
    const id = provider;
    if (!providerAvailable(id)) return;
    if (el.dataset.field === 'pick' && el.selectedOptions[0]?.hasAttribute('data-manual')) {
      const field = el.closest('.vh-role-voice');
      field.innerHTML = voiceControl(availableVoices(id), resolve({ speaker }, true).voice, true);
      field.querySelector('input').focus();
      return;
    }
    const control = row.querySelector('[data-field="voice"], [data-field="pick"]');
    const voice = control.value.trim();
    if (!voice && map()[speaker]?.provider && map()[speaker].provider !== id) return;
    const detectedModel = roleModel(id, voice);
    const modelSelect = row.querySelector('[data-field="model"]');
    const manualModel = modelSelect?.disabled ? '' : modelSelect?.value || '';
    map()[speaker] = {
      provider: id,
      mode: state.profiles[id].mode,
      voice,
      speed: Number(row.querySelector('[data-field="speed"]').value),
      model: detectedModel || manualModel,
    };
    dirty = true;
    resetPlayer();
    if (el.dataset.field === 'pick') render();
    if (el.dataset.field === 'voice' && modelSelect) {
      modelSelect.disabled = !!detectedModel;
      modelSelect.value = detectedModel || manualModel;
    }
  }
};
dialog.onchange = async (e) => {
  const el = e.target;
  try {
    if (el.id === 'vh-connection') {
      const browser = el.value === 'browser';
      if (!confirm('切换连接方式会重新载入页面。服务端和浏览器配置分别保存。继续吗？')) {
        el.value = preferDirect() ? 'browser' : 'auto';
        return;
      }
      context().accountStorage.setItem(directPreferenceKey, browser ? '1' : '0');
      location.reload();
      return;
    }
    if (el.id === 'vh-set') {
      initCard().current = el.value;
      dirty = true;
      resetPlayer();
      render();
    }
    if (el.id === 'vh-mode') {
      $('#vh-key').value = '';
      $('#vh-third').hidden = el.value !== 'third';
      if ($('#vh-original-url')) $('#vh-original-url').hidden = el.value !== 'original';
      if ($('#vh-workspace-fields')) $('#vh-workspace-fields').hidden = el.value === 'third';
      if (useModelSelect(provider)) {
        const third = el.value === 'third';
        $('#vh-official-model').hidden = third;
        $('#vh-third-model').hidden = !third;
        const legacy = $('#vh-model [data-legacy]');
        if (legacy) {
          legacy.disabled = !third && el.value !== state.profiles[provider].mode;
          if (legacy.disabled && legacy.selected) $('#vh-model').value = defaultModel(provider);
        }
      }
    }
    if (el.id === 'vh-protocol') {
      $('#vh-key').value = '';
      $('#vh-url').placeholder = el.value === 'openai' ? endpoints.index : endpoints[provider];
    }
  } catch (err) {
    report(err);
  }
};
function decorate() {
  for (const m of document.querySelectorAll('#chat .mes[is_user="false"]')) {
    const container = m.querySelector('.mes_block');
    const id = Number(m.getAttribute('mesid'));
    const message = context().chat[id];
    if (!container || !message || message.is_system) continue;
    if (!container.querySelector('.vh-launch')) {
      const controls = document.createElement('div');
      controls.className = 'vh-message-actions';
      const openMessage = (page, play) =>
        open(id, page, !play).then((ok) => ok && play && submit(true)).catch(report);
      controls.innerHTML = button('open', 'wave-square', '配音列表', '配音') +
        button('play', 'play', '播放整楼层') + button('roles', 'sliders', '配音配置');
      controls.querySelector('[data-act="open"]').className = 'vh-launch';
      controls.onclick = (e) => {
        const act = e.target.closest('button')?.dataset.act;
        if (act) openMessage(act === 'roles' ? 'roles' : 'lines', act === 'play');
      };
      container.append(controls);
    }
    for (const old of m.querySelectorAll('.vh-inline')) old.remove();
    if (!prefs?.inline || prefs.mode === 'book') continue;
    const body = m.querySelector('.mes_text');
    if (!body || body.querySelector('iframe, pre, details')) continue;
    const blocks = [...body.querySelectorAll('p')].filter((p) => !p.querySelector('br, code, button'));
    try {
      for (const { block, index } of inlineMatches(message.mes, blocks.map((p) => p.textContent), prefs)) {
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'vh-inline';
        control.title = control.ariaLabel = '播放本句';
        control.innerHTML = icon('play');
        control.onclick = () => open(id, 'lines', false).then((ok) => ok && submit(true, index)).catch(report);
        blocks[block].append(control);
      }
    } catch {
      // A malformed user filter must not interfere with rendering chat.
    }
  }
}
function start() {
  const c = context(),
    events = c.eventTypes;
  const launch = document.createElement('button');
  launch.id = 'vh-open';
  launch.className = 'menu_button menu_button_icon wide100p';
  launch.innerHTML = icon('wave-square') + ' VoiceHub · 角色配音';
  launch.onclick = () => open().catch(report);
  document.querySelector('#extensions_settings2').prepend(launch);
  if (location.port === '18081' && location.hostname === '127.0.0.1') {
    const lab = launch.cloneNode(true);
    lab.id = 'vh-lab';
    lab.className = '';
    lab.onclick = launch.onclick;
    document.body.append(lab);
  }
  c.eventSource.on(events.CHAT_COMPLETION_PROMPT_READY, (data) => {
    if (!prefs?.inject || !Array.isArray(data.chat)) return;
    const dub = prefs.lang
      ? `\n每句下一行附上该句的 ${prefs.lang} 翻译，格式为 @VOICE-${prefs.lang}: 译文。`
      : '';
    data.chat.splice(Math.max(0, data.chat.length - prefs.depth), 0, {
      role: prefs.role,
      content: prefs.prompt + dub,
    });
  });
  for (const ev of [
    events.CHAT_CHANGED,
    events.MESSAGE_SWIPED,
    events.MESSAGE_EDITED,
    events.MESSAGE_DELETED,
  ].filter(Boolean)) {
    c.eventSource.on(ev, () => {
      open.turn++;
      resetPlayer();
      dialog.close();
      source = '';
      setTimeout(decorate, 50);
    });
  }
  c.eventSource.on(events.CHARACTER_MESSAGE_RENDERED, () => setTimeout(decorate, 0));
  const hasPendingWork = () => job && (job.active || job.submitting || job.driving || job.batches.length);
  c.eventSource.on(events.MESSAGE_RECEIVED, (id, type) => {
    const { chat, streamingProcessor: stream } = context(),
      entry = chat[id];
    if (
      !prefs?.auto ||
      type === 'first_message' ||
      entry?.is_user ||
      entry?.is_system ||
      !entry?.mes ||
      openingAuto ||
      hasPendingWork() ||
      document.hidden ||
      dialog.open ||
      playing ||
      busy ||
      dirty
    )
      return;
    if (stream && (!stream.isFinished || stream.isStopped || stream.abortController?.signal.aborted)) return;
    openingAuto = true;
    open(+id, 'lines', false)
      .then((ok) => ok && !document.hidden && !dialog.open && !hasPendingWork() &&
        !narrationFallback && lines.length && submit(false))
      .catch(report)
      .finally(() => { openingAuto = false; });
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && job) void driveJob(job).catch(report);
  });
  refresh().then(decorate).catch(report);
}
start();
