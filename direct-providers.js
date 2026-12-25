import { parseVoiceList, voiceListOptions } from './service/voice-list.mjs';
import { cosyVoiceHost, cosyVoiceSamples, listCosyVoiceVoices, queryCosyVoice } from './service/cosyvoice.mjs';
import { cosyVoiceModels } from './service/endpoints.mjs';

export const miniMaxModels = Object.freeze([
  'speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo',
  'speech-02-hd', 'speech-02-turbo', 'speech-01-hd', 'speech-01-turbo',
]);
const mini = (mode) => mode === 'cn' ? 'https://api.minimax.cn' : 'https://api.minimax.io';
const breeze = 'https://api.breeze.blue/v1';
const maxBytes = 24 * 1024 ** 2;
const emotions = ['happy', 'angry', 'sad', 'fearful', 'disgusted', 'sad', 'surprised', 'calm'];
const codeLabel = (code) => typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? ` ${code}` : '';

function cosyVoiceAudio(sse) {
  const chunks = [];
  let ended = false;
  for (const event of sse.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
    if (!data) continue;
    const { code, output } = JSON.parse(data);
    if (code) throw Error(`服务商 业务错误${codeLabel(code)} · 检查模型、音色及权限`);
    if (output?.type === 'sentence-synthesis' && output.audio?.data) {
      chunks.push(Uint8Array.from(atob(output.audio.data), (c) => c.charCodeAt(0)));
    }
    if (output?.finish_reason === 'stop') {
      ended = true;
      break;
    }
  }
  if (!ended || !chunks.length) throw Error('百炼未返回完整音频');
  return new Blob(chunks);
}

export function directURL(raw, id, mode, protocol, pageProtocol) {
  const template = id === 'breeze' && mode === 'third' && protocol === 'native';
  const marker = '{voice_id}';
  const token = 'VOICEHUB_VOICE_ID';
  raw = String(raw || '').trim();
  if (!raw || raw.length > 800 || raw.includes(token) || (template ? raw.split(marker).length !== 2 : raw.includes(marker)))
    throw Error(template ? '合成 URL 必须包含一个 {voice_id} 路径段' : '请填写有效的合成 URL');
  let url;
  try {
    url = new URL(raw.replace(marker, token));
  } catch {
    throw Error('请填写有效的合成 URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const local = id === 'index' && mode === 'original' && loopback;
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local && pageProtocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || url.pathname === '/' ||
      (template && !url.pathname.split('/').includes(token)) ||
      (mode === 'original' && !url.pathname.endsWith('/v1/audio/speech')))
    throw Error('请使用无凭据、查询参数和片段的 HTTPS 合成 URL；原版 IndexTTS 须以 /v1/audio/speech 结尾');
  return url.href.replace(token, marker);
}

export function createDirectProviders({ request = fetch } = {}) {
  async function call(url, key, body, kind, signal, voiceList = false) {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (key) headers[kind === 'breeze' ? 'xi-api-key' : 'authorization'] = kind === 'breeze' ? key : `Bearer ${key}`;
    if (kind === 'bailian-sse') headers['x-dashscope-sse'] = 'enable';
    const timeout = AbortSignal.timeout(60000);
    let response;
    try {
      response = await request(url, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers, credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      if (signal?.aborted) throw Error('请求已停止');
      throw Error(timeout.aborted ? '服务商响应超时，结果未知' : '浏览器连接失败：请检查网络、HTTPS 和服务商 CORS 设置');
    }
    if (!response.ok && kind !== 'bailian-json')
      throw Error(`服务商 HTTP ${response.status}${[401, 403].includes(response.status) ? ' · 检查密钥、区域及权限' : ''}`);
    const chunks = [];
    let size = 0;
    const reader = response.body?.getReader();
    if (!reader) throw Error('服务商未返回内容');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > maxBytes) {
        await reader.cancel();
        throw Error('服务商响应过大');
      }
      chunks.push(value);
    }
    const blob = new Blob(chunks);
    if (kind === 'bailian-sse' && response.headers.get('content-type')?.includes('text/event-stream')) {
      return audioBlob(cosyVoiceAudio(await blob.text()));
    }
    if (!voiceList && (kind === 'breeze' || kind === 'wav')) return audioBlob(blob, kind === 'wav');
    let data;
    try {
      data = JSON.parse(await blob.text());
    } catch {
      if (!response.ok && kind === 'bailian-json') return { code: `HTTP-${response.status}` };
      throw Error('服务商未返回有效 JSON');
    }
    if (!response.ok) return { code: data?.code || `HTTP-${response.status}` };
    if (kind === 'bailian-sse') throw Error(data?.code ? `服务商 业务错误${codeLabel(data.code)}` : '百炼未返回流式音频');
    if (data?.base_resp?.status_code) throw Error(`服务商业务错误 ${Number(data.base_resp.status_code)}`);
    return data;
  }

  async function audioBlob(blob, wavOnly = false) {
    const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const signature = String.fromCharCode(...bytes);
    const wav = blob.size > 44 && signature.startsWith('RIFF') && signature.slice(8) === 'WAVE';
    const mp3 = blob.size > 100 && (signature.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224));
    if (!wav && (wavOnly || !mp3)) throw Error(wavOnly ? '接口未返回有效 WAV' : '接口未返回有效音频');
    return new Blob([blob], { type: wav ? 'audio/wav' : 'audio/mpeg' });
  }

  const enrollment = (key) => (url, body, signal) => call(url, key, body, 'bailian-json', signal, true);

  async function list(id, p, key) {
    if (p.mode === 'third') {
      const { voiceListURL, voiceListFormat } = voiceListOptions(p.voiceListURL, p.voiceListFormat, p.url);
      if (!voiceListURL) throw Error('请先保存第三方音色列表 URL，或手动填写音色 ID');
      const kind = id === 'breeze' && p.protocol === 'native' ? 'breeze' : 'json';
      return parseVoiceList(await call(voiceListURL, key,
        voiceListFormat === 'minimax' ? { voice_type: 'all' } : undefined, kind, undefined, true));
    }
    if (id === 'cosyvoice') {
      const enrolled = await listCosyVoiceVoices(p, enrollment(key));
      const ids = new Set(enrolled.map(({ id }) => id));
      return [...enrolled, ...cosyVoiceSamples(p).filter(({ id }) => !ids.has(id))];
    }
    let rows;
    if (id === 'minimax') {
      const data = await call(mini(p.mode) + '/v1/get_voice', key, { voice_type: 'all' }, 'json', undefined, true);
      rows = [data?.system_voice, data?.voice_cloning, data?.voice_generation].flat().filter(Boolean);
    } else if (id === 'breeze') {
      rows = (await call(`${breeze}/voices`, key, null, 'breeze', undefined, true))?.voices;
    } else {
      const url = p.url.replace(/\/v1\/audio\/speech$/, '/api/v1/voices');
      const data = await call(url, key, null, 'json', undefined, true);
      rows = data?.data || data;
    }
    if (!Array.isArray(rows)) throw Error('未返回音色列表，请手动填写音色 ID');
    return rows.map((row) => typeof row === 'string' ? { id: row, name: row } : {
      id: row?.voice_id || row?.id, name: row?.voice_name || row?.name || row?.voice_id || row?.id,
    }).filter(({ id }) => typeof id === 'string' && id);
  }

  async function synth(line, p, key, signal) {
    const { provider, text, voice, model, speed, lang = 'ZH', emotion } = line;
    const custom = p.mode === 'third' ? p.url : '';
    const dominant = emotion?.length && Math.max(...emotion) > 0 ? emotion.indexOf(Math.max(...emotion)) : -1;
    if (custom && p.protocol === 'openai') {
      return call(custom, key, { model, input: text, voice, speed, response_format: 'wav' }, 'wav', signal);
    }
    if (provider === 'cosyvoice') {
      if (p.mode !== 'cn' || !cosyVoiceModels.includes(model)) throw Error('请选择受支持的百炼北京模型');
      const url = `https://${cosyVoiceHost(p)}/api/v1/services/audio/tts/SpeechSynthesizer`;
      return call(url, key, {
        model,
        input: { text, voice, format: 'mp3', sample_rate: 22050,
          rate: speed || 1, ...(model.startsWith('cosyvoice-v3.5-') && line.expression && { instruction: line.expression }) },
      }, 'bailian-sse', signal);
    }
    if (provider === 'minimax') {
      const data = await call(custom || mini(p.mode) + '/v1/t2a_v2', key, {
        model, text, stream: false, output_format: 'hex',
        voice_setting: { voice_id: voice, speed, vol: 1, pitch: 0, emotion: emotions[dominant] },
        audio_setting: { format: 'mp3', sample_rate: 32000, bitrate: 128000, channel: 1 },
      }, 'json', signal);
      const hex = data?.data?.audio;
      if (!hex || hex.length % 2 || /[^\da-f]/i.test(hex)) throw Error('服务商未返回有效 Hex 音频');
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return audioBlob(new Blob([bytes]));
    }
    if (provider === 'breeze') {
      if (!/^[\w-]+$/.test(voice)) throw Error('音色 ID 无效');
      const url = custom ? custom.replace('{voice_id}', encodeURIComponent(voice)) : `${breeze}/text-to-speech/${voice}`;
      return call(`${url}?output_format=mp3`, key, {
        text, model_id: model, language_code: lang.toLowerCase(),
        instructions: line.expression || emotions[dominant], voice_settings: { speed },
      }, 'breeze', signal);
    }
    const { durationFactor = 1, emoAlpha = 0.6, useRandom = false } = line.indexOptions || {};
    return call(p.url, key, {
      model, input: text, voice: /\.(wav|mp3|ogg|m4a|flac)$/i.test(voice) ? voice : `${voice}.wav`,
      response_format: 'wav', lang, speed, duration_factor: durationFactor, emo_alpha: emoAlpha, use_random: useRandom,
      ...(emotion?.length ? { emo_control_method: 2, emo_vec: emotion, emo_vector: emotion, emo_weight: emoAlpha } : {}),
    }, 'wav', signal);
  }
  return { list, synth, queryCosyVoice: (p, id, key) => queryCosyVoice(p, id, enrollment(key)) };
}
