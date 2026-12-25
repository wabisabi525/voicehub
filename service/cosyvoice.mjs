import { randomUUID } from 'node:crypto';
import { cosyWorkspace } from './endpoints.mjs';

const regions = {
  cn: ['dashscope.aliyuncs.com', 'cn-beijing'],
  global: ['dashscope-intl.aliyuncs.com', 'ap-southeast-1'],
};
const audioLimit = 24 * 1024 ** 2;

export function cosyVoiceURL(profile) {
  if (!Object.hasOwn(regions, profile.mode)) throw Error('未设置受支持的 CosyVoice 接入方式');
  const [shared, zone] = regions[profile.mode];
  const workspace = cosyWorkspace(profile.workspace);
  const host = workspace ? `${workspace}.${zone}.maas.aliyuncs.com` : shared;
  return `wss://${host}/api-ws/v1/inference`;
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
