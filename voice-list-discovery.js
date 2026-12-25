const nativeRoutes = {
  minimax: [/\/v1\/t2a_v2$/, '/v1/get_voice', 'minimax'],
  breeze: [/\/v1\/text-to-speech\/(?:\{voice_id\}|%7Bvoice_id%7D)$/i, '/v1/voices', 'get'],
  index: [/\/v1\/audio\/speech$/, '/api/v1/voices', 'get'],
};
const compatibleRoute = [/\/v1\/audio\/speech$/, '/v1/voices', 'get'];

export function discoverVoiceList(provider, protocol, synthesisURL) {
  let url;
  try {
    url = new URL(synthesisURL);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  const route = protocol === 'openai' ? compatibleRoute :
    protocol === 'native' && Object.hasOwn(nativeRoutes, provider) ? nativeRoutes[provider] : null;
  if (!route) return null;
  const [suffix, replacement, voiceListFormat] = route;
  const path = url.pathname.replace(/\/$/, '');
  if (!suffix.test(path)) return null;
  url.pathname = path.replace(suffix, replacement);
  return { voiceListURL: url.href, voiceListFormat };
}
