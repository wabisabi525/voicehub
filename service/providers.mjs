import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { originalEndpoint, thirdEndpoint } from './endpoints.mjs';
import { cosyVoiceSamples, listCosyVoiceVoices, queryCosyVoice, synthesiseCosyVoice } from './cosyvoice.mjs';
import { parseVoiceList, voiceListOptions } from './voice-list.mjs';

const mini = (region) => (region === 'cn' ? 'https://api.minimax.cn' : 'https://api.minimax.io');
const breeze = 'https://api.breeze.blue/v1';
const feelings = ['happy', 'angry', 'sad', 'afraid', 'disgusted', 'melancholic', 'surprised', 'calm'];
const failure = (message) => {
  throw new Error(message);
};

export function audio(bytes) {
  const b = Buffer.from(bytes);
  if (b.length > 44 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE')
    return { bytes: b, type: 'audio/wav' };
  if (b.length > 100 && (b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 255 && (b[1] & 224) === 224)))
    return { bytes: b, type: 'audio/mpeg' };
  failure('返回的音频为空或格式不受支持');
}

export function payload(line) {
  const { text, voice, lang, emotion: e, speed, model } = line;
  const dominant = e?.length && Math.max(...e) > 0 ? e.indexOf(Math.max(...e)) : -1;
  if (line.provider === 'minimax')
    return {
      model,
      text,
      stream: false,
      output_format: 'hex',
      voice_setting: {
        voice_id: voice,
        speed,
        vol: 1,
        pitch: 0,
        emotion: ['happy', 'angry', 'sad', 'fearful', 'disgusted', 'sad', 'surprised', 'calm'][dominant],
      },
      audio_setting: { format: 'mp3', sample_rate: 32000, bitrate: 128000, channel: 1 },
    };
  if (line.provider === 'breeze')
    return {
      text,
      model_id: model,
      language_code: lang.toLowerCase(),
      instructions: line.expression || feelings[dominant],
      voice_settings: { speed },
    };
  const alpha = line.indexOptions?.emoAlpha ?? 0.6;
  return {
    model,
    input: text,
    voice: /\.(wav|mp3|ogg|m4a|flac)$/i.test(voice) ? voice : voice + '.wav',
    response_format: 'wav',
    lang,
    speed,
    duration_factor: line.indexOptions?.durationFactor ?? 1,
    emo_alpha: alpha,
    use_random: line.indexOptions?.useRandom ?? false,
    ...(e?.length ? { emo_control_method: 2, emo_vec: e, emo_vector: e, emo_weight: alpha } : {}),
  };
}

export function providers({ mock, endpoint, allowedOrigins = [], request = fetch, fixtures = '/fixtures', openSocket }) {
  async function call(url, key, body, kind = 'bearer', signal, voiceList = false, includeBusinessCode = false) {
    if (mock) failure('模拟环境禁止外连');
    const headers = { 'content-type': 'application/json' };
    if (key) {
      if (kind === 'breeze') headers['xi-api-key'] = key;
      else headers.authorization = 'Bearer ' + key;
    }
    const response = await request(url, {
      method: body ? 'POST' : 'GET',
      headers,
      redirect: 'error',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok && !includeBusinessCode)
      failure(
        '服务商 HTTP ' +
          response.status +
          ([401, 403].includes(response.status)
            ? ' · 检查区域、密钥与权限'
            : response.status === 429
              ? ' · 请求过多或余额不足'
              : ''),
      );
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      if ((size += chunk.length) > 24 * 1024 * 1024) failure('响应过大');
      chunks.push(chunk);
    }
    const buf = Buffer.concat(chunks);
    if (!voiceList && ((kind === 'breeze' && body) || kind === 'wav')) {
      const result = audio(buf);
      if (kind === 'wav' && result.type !== 'audio/wav') failure('接口未返回 WAV 音频');
      return result;
    }
    let data;
    try {
      data = JSON.parse(buf.toString());
    } catch (error) {
      if (response.ok) throw error;
    }
    if (!response.ok) return { code: data?.code || `HTTP-${response.status}` };
    if (data.base_resp?.status_code) failure('服务商业务错误 ' + Number(data.base_resp.status_code));
    return data;
  }
  const callEnrollment = (p, url, body, signal) => call(url, p.key, body, 'bearer', signal, true, true);
  function indexURL() {
    if (!endpoint) failure('未设置服务端 IndexTTS URL');
    return originalEndpoint(endpoint);
  }
  async function list(id, p) {
    if (mock)
      return [
        { id: 'narrator', name: '旁白' },
        { id: 'summer', name: '小夏' },
        { id: 'lin', name: '林深' },
      ];
    if (p.mode === 'third') {
      const synth = thirdEndpoint(p.url, id, p.protocol, allowedOrigins);
      const { voiceListURL, voiceListFormat } = voiceListOptions(p.voiceListURL, p.voiceListFormat, synth);
      const kind = id === 'breeze' && p.protocol === 'native' ? 'breeze' : 'bearer';
      return parseVoiceList(await call(voiceListURL, p.key,
        voiceListFormat === 'minimax' ? { voice_type: 'all' } : undefined, kind, undefined, true));
    }
    if (id === 'cosyvoice') {
      const enrolled = await listCosyVoiceVoices(p, (...args) => callEnrollment(p, ...args));
      const ids = new Set(enrolled.map(({ id }) => id));
      return [...enrolled, ...cosyVoiceSamples(p).filter(({ id }) => !ids.has(id))];
    }
    let rows;
    if (id === 'minimax') {
      const d = await call(mini(p.mode) + '/v1/get_voice', p.key, { voice_type: 'all' });
      rows = [d.system_voice, d.voice_cloning, d.voice_generation].flat().filter(Boolean);
    } else if (id === 'breeze') rows = (await call(breeze + '/voices', p.key, null, 'breeze')).voices;
    else {
      const d = await call(indexURL().replace('/v1/audio/speech', '/api/v1/voices'), p.key);
      rows = d.data || d;
    }
    if (!Array.isArray(rows)) failure('服务商未返回音色列表，请手动填写音色 ID');
    return rows
      .map((v) =>
        typeof v === 'string'
          ? { id: v, name: v }
          : { id: v?.voice_id || v?.id, name: v?.voice_name || v?.name || v?.voice_id || v?.id },
      )
      .filter((v) => typeof v.id === 'string' && v.id);
  }
  async function synth(line, p, { signal }) {
    if (line.provider === 'index' && !['original', 'third'].includes(p.mode))
      failure('未设置受支持的 IndexTTS 接入方式');
    if (mock) {
      const samples = JSON.parse(readFileSync(fixtures + '/samples.json', 'utf8'));
      const n = samples.indexOf(line.text);
      await wait([500, 300, 100][n] || 200, undefined, { signal });
      return audio(readFileSync(`${fixtures}/${n === -1 ? 3 : n}.wav`));
    }
    const body = payload(line);
    const custom =
      p.mode === 'third' ? thirdEndpoint(p.url, line.provider, p.protocol, allowedOrigins) : null;
    if (custom && p.protocol === 'openai') {
      const { model, text: input, voice, speed } = line;
      return call(custom, p.key, { model, input, voice, speed, response_format: 'wav' }, 'wav', signal);
    }
    if (line.provider === 'cosyvoice') {
      if (custom) failure('未设置受支持的 CosyVoice 协议');
      return audio(await synthesiseCosyVoice(line, p, { signal, openSocket }));
    }
    if (line.provider === 'minimax') {
      const d = await call(custom || mini(p.mode) + '/v1/t2a_v2', p.key, body, 'bearer', signal);
      if (!d.data?.audio || !/^(?:[\da-f]{2})+$/i.test(d.data.audio)) failure('合成未返回有效 Hex 音频');
      return audio(Buffer.from(d.data.audio, 'hex'));
    }
    if (line.provider === 'breeze') {
      if (!/^[\w-]+$/.test(line.voice)) failure('音色 ID 无效');
      const url = custom
        ? custom.replace('{voice_id}', encodeURIComponent(line.voice))
        : `${breeze}/text-to-speech/${line.voice}`;
      return call(`${url}?output_format=mp3`, p.key, body, 'breeze', signal);
    }
    return call(custom || indexURL(), p.key, body, 'wav', signal);
  }
  return { list, synth, queryCosyVoice: (p, id) => queryCosyVoice(p, id, (...args) => callEnrollment(p, ...args)) };
}
