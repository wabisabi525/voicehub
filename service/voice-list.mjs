export function voiceListOptions(value, format, synthesisURL) {
  if (value == null || value === '') return {};
  let url, origin;
  if (typeof value === 'string' && value.length <= 800) {
    try {
      url = new URL(value);
      origin = new URL(synthesisURL).origin;
    } catch {}
  }
  if (!url || url.protocol !== 'https:' || url.origin !== origin || url.username || url.password ||
      url.search || url.hash || /[{}]|%7[bd]/i.test(url.pathname) || url.pathname === '/')
    throw Error('音色列表 URL 须与合成 URL 同源，并使用不含凭据、查询参数或占位符的 HTTPS 地址');
  if (format != null && format !== 'get' && format !== 'minimax')
    throw Error('不支持该音色列表协议');
  return { voiceListURL: url.href, voiceListFormat: format ?? 'get' };
}

export function parseVoiceList(value) {
  const rows = [value, value?.voices, value?.data, value?.data?.voices].find(Array.isArray);
  const groups = [value?.system_voice, value?.voice_cloning, value?.voice_generation].filter(Array.isArray);
  if (!rows && !groups.length)
    throw Object.assign(Error('服务商未返回可识别的音色列表，请检查列表接口或手动填写音色 ID'), { safe: true });
  const voices = new Map();
  for (const group of rows ? [rows] : groups) {
    for (const row of group) {
      const id = typeof row === 'string' ? row : row?.voice_id ?? row?.id;
      if (typeof id !== 'string' || !id.trim() || id.length > 200 || voices.has(id)) continue;
      const name = row?.voice_name ?? row?.name;
      voices.set(id, { id, name: typeof name === 'string' && name.trim() ? name.slice(0, 200) : id });
      if (voices.size === 500) return [...voices.values()];
    }
  }
  return [...voices.values()];
}
