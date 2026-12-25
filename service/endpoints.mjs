export const modes = {
  minimax: ['cn', 'global', 'third'],
  breeze: ['cloud', 'third'],
  index: ['original', 'third'],
  cosyvoice: ['cn', 'global', 'third'],
};
export const protocols = ['native', 'openai'];
export const routes = Object.freeze({
  GET: /^\/(state|voices\/(index|breeze|minimax|cosyvoice)|jobs\/[a-f0-9-]+(\/audio\/\d+)?)$/,
  POST: /^\/(providers|settings|voices\/cosyvoice\/query|jobs|jobs\/[a-f0-9-]+\/cancel|cache\/clear)$/,
});
export const miniMaxModels = Object.freeze([
  'speech-2.8-hd',
  'speech-2.8-turbo',
  'speech-2.6-hd',
  'speech-2.6-turbo',
  'speech-02-hd',
  'speech-02-turbo',
  'speech-01-hd',
  'speech-01-turbo',
]);

export const cosyVoiceModels = Object.freeze([
  'cosyvoice-v3-flash',
  'cosyvoice-v3-plus',
  'cosyvoice-v3.5-flash',
  'cosyvoice-v3.5-plus',
  'cosyvoice-v2',
]);

export function cosyWorkspace(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value.trim()))
    throw Error('Workspace ID 无效，请填写工作空间 ID，不要填写 URL');
  return value.trim();
}

export function currentProfiles(saved, defaults) {
  const profiles = Object.fromEntries(
    Object.entries(defaults).map(([id, profile]) => [id, saved?.[id] ?? profile]),
  );
  if (!saved?.index || modes.index.includes(saved.index.mode)) return profiles;
  // Removed modes must not forward their credentials or voice selections to another endpoint.
  return {
    ...profiles,
    index: { ...defaults.index, version: (saved.index?.version || 0) + 1, migrationRequired: true },
  };
}

export function originalEndpoint(value) {
  const url = typeof value === 'string' && value.length <= 800 && URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !url.pathname.endsWith('/v1/audio/speech'))
    throw Error('VoiceHub indexEndpoint must be a complete /v1/audio/speech URL');
  return url.href;
}

export function thirdEndpoint(value, id, protocol, allowed = []) {
  const error = () => {
    throw new Error('第三方 URL 无效或域名未获部署授权');
  };
  if (typeof value !== 'string' || value.length > 800) error();
  const hasVoice = id === 'breeze' && protocol === 'native';
  const marker = '{voice_id}';
  const sentinel = 'VOICEHUB_VOICE_ID';
  if (value.includes(sentinel)) error();
  const raw = value.trim();
  if (hasVoice ? raw.split(marker).length !== 2 : raw.includes(marker)) error();
  let u;
  try {
    u = new URL(raw.replace(marker, sentinel));
  } catch {
    error();
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname === '/')
    error();
  if (hasVoice && !u.pathname.split('/').includes(sentinel)) error();
  if (allowed !== null && !allowed.includes(u.origin)) error();
  return u.href.replace(sentinel, marker);
}
