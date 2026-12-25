import { randomUUID } from 'node:crypto';
import { cosyVoiceModels, cosyWorkspace } from './endpoints.mjs';

const regions = {
  cn: ['dashscope.aliyuncs.com', 'cn-beijing'],
  global: ['dashscope-intl.aliyuncs.com', 'ap-southeast-1'],
};
const audioLimit = 24 * 1024 ** 2;

function cosyVoiceHost(profile) {
  if (!Object.hasOwn(regions, profile.mode)) throw Error('未设置受支持的 CosyVoice 接入方式');
  const [shared, zone] = regions[profile.mode];
  const workspace = cosyWorkspace(profile.workspace);
  return workspace ? `${workspace}.${zone}.maas.aliyuncs.com` : shared;
}

export function cosyVoiceURL(profile) {
  return `wss://${cosyVoiceHost(profile)}/api-ws/v1/inference`;
}

const enrollmentURL = (profile) => `https://${cosyVoiceHost(profile)}/api/v1/services/audio/tts/customization`;
const enrollment = (input) => ({ model: 'voice-enrollment', input });
const modelFromId = (id) => cosyVoiceModels.find((model) => id.startsWith(`${model}-`));
const businessCode = (code) => typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? ` ${code}` : '';
const voiceName = (row, id, model) => typeof row.voice_name === 'string' && row.voice_name.trim()
  ? row.voice_name.trim().slice(0, 200)
  : id.startsWith(`${model}-`) ? id.slice(model.length + 1) || id : id;
const enrollmentFailure = (message) => Object.assign(Error(message), { safe: true });

export async function listCosyVoiceVoices(profile, requestList) {
  const url = enrollmentURL(profile);
  const voices = new Map();
  const seen = new Set();
  const pageSize = 10;
  const signal = AbortSignal.timeout(15000);
  for (let page = 0; page < 100; page++) {
    const data = await requestList(url, enrollment({ action: 'list_voice', page_index: page, page_size: pageSize }), signal);
    if (data?.code || !Array.isArray(data?.output?.voice_list)) {
      throw enrollmentFailure(`百炼音色列表请求失败${businessCode(data?.code)}，请检查 API Key、地域和 Workspace ID`);
    }
    const rows = data.output.voice_list;
    let advanced = false;
    for (const row of rows) {
      const id = row?.voice_id;
      if (typeof id !== 'string' || !id.trim() || id.length > 200) continue;
      if (!seen.has(id)) {
        seen.add(id);
        advanced = true;
      }
      const model = row.target_model ?? modelFromId(id);
      if (!cosyVoiceModels.includes(model) || row.status !== 'OK' || voices.has(id)) continue;
      voices.set(id, { id, name: voiceName(row, id, model), model });
    }
    if (rows.length < pageSize || !advanced) break;
  }
  return [...voices.values()];
}

export async function queryCosyVoice(profile, id, request) {
  const data = await request(enrollmentURL(profile), enrollment({ action: 'query_voice', voice_id: id }), AbortSignal.timeout(15000));
  const row = data?.output;
  if (data?.code || !row || typeof row.status !== 'string')
    throw enrollmentFailure(`百炼未返回音色详情${businessCode(data?.code)}。请核对完整 ID、地域、API Key 和 Workspace ID。`);
  const model = row.target_model ?? modelFromId(id);
  if (!cosyVoiceModels.includes(model)) throw enrollmentFailure('此音色未绑定到 VoiceHub 支持的 CosyVoice 模型');
  const status = ['OK', 'DEPLOYING', 'UNDEPLOYED'].includes(row.status) ? row.status : 'UNKNOWN';
  return { id, model, status, name: voiceName(row, id, model) };
}

export function cosyVoiceSamples(profile) {
  if (profile.model === 'cosyvoice-v2')
    return profile.mode === 'cn' ? [{ id: 'longxiaochun_v2', name: '龙小春 (V2)' }] : [];
  if (!['cosyvoice-v3-flash', 'cosyvoice-v3-plus'].includes(profile.model)) return [];
  return [
    { id: 'longanyang', name: '龙安洋' },
    ...(profile.mode === 'cn' ? [{ id: 'longanhuan_v3', name: '龙安欢 (V3)' }] : []),
  ];
}

export function synthesiseCosyVoice(line, profile, {
  signal,
  openSocket = (url, options) => new WebSocket(url, options),
  timeout = 60000,
} = {}) {
  if (!profile.key) return Promise.reject(Error('请先配置 CosyVoice API Key'));
  const url = cosyVoiceURL(profile);
  const deadline = AbortSignal.timeout(timeout);
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const taskId = randomUUID();
  return new Promise((resolve, reject) => {
    abort.throwIfAborted();
    const socket = openSocket(url, { headers: { Authorization: `Bearer ${profile.key}` } });
    socket.binaryType = 'arraybuffer';
    let done = false;
    let started = false;
    let total = 0;
    const chunks = [];
    function settle(error) {
      if (done) return;
      done = true;
      abort.removeEventListener('abort', onAbort);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('message', onMessage);
      if (socket.readyState < 2) socket.close();
      if (error) reject(error);
      else resolve(Buffer.concat(chunks, total));
    }
    function onAbort() {
      settle(Error(deadline.aborted ? 'CosyVoice 响应超时' : 'CosyVoice 请求已停止'));
    }
    function send(action, payload) {
      socket.send(JSON.stringify({
        header: { action, task_id: taskId, streaming: 'duplex' },
        payload,
      }));
    }
    function onOpen() {
      try {
        send('run-task', {
          task_group: 'audio',
          task: 'tts',
          function: 'SpeechSynthesizer',
          model: line.model,
          parameters: {
            text_type: 'PlainText',
            voice: line.voice,
            format: 'mp3',
            sample_rate: 22050,
            rate: line.speed || 1,
            ...(line.model.startsWith('cosyvoice-v3.5-') && line.expression && { instruction: line.expression }),
          },
          input: {},
        });
      } catch {
        settle(Error('CosyVoice 连接已中断'));
      }
    }
    function onMessage({ data }) {
      try {
        if (typeof data !== 'string') {
          if (!started || !(data instanceof ArrayBuffer)) throw Error();
          if ((total += data.byteLength) > audioLimit) return settle(Error('返回的音频过大'));
          chunks.push(Buffer.from(data));
          return;
        }
        const { header } = JSON.parse(data);
        if (header?.task_id !== taskId) throw Error();
        switch (header.event) {
          case 'task-started':
            if (started) throw Error();
            started = true;
            send('continue-task', { input: { text: line.text } });
            send('finish-task', { input: {} });
            break;
          case 'task-finished':
            settle(started && total ? null : Error('合成未返回音频'));
            break;
          case 'task-failed': {
            const code = header.error_code;
            const detail = typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? ` ${code}` : '';
            settle(Error(`服务商业务错误${detail} · 检查模型、音色及权限`));
            break;
          }
        }
      } catch {
        settle(Error('CosyVoice 返回了异常数据'));
      }
    }
    abort.addEventListener('abort', onAbort, { once: true });
    socket.addEventListener('open', onOpen);
    socket.addEventListener('message', onMessage);
    socket.addEventListener('error', () => {
      settle(Error(started ? 'CosyVoice 连接已中断' : '请先检查 CosyVoice 的区域、Workspace ID、密钥与网络'));
    });
    socket.addEventListener('close', () => settle(Error('CosyVoice 连接提前关闭')));
  });
}
