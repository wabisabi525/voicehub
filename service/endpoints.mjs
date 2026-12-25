export const modes = {
  minimax: ['cn', 'global', 'third'],
  breeze: ['cloud', 'third'],
  index: ['original', 'third'],
};
export const protocols = ['native', 'openai'];

export function currentProfiles(saved, defaults) {
  if (!saved || modes.index.includes(saved.index?.mode)) return saved || defaults;
  // Removed modes must not forward their credentials or voice selections to another endpoint.
  return {
    ...saved,
    index: { ...defaults.index, version: (saved.index?.version || 0) + 1, migrationRequired: true },
  };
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
