import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { routes, originalEndpoint } from './endpoints.mjs';
import { createVoiceHub } from './runtime.mjs';

export const info = {
  id: 'voice-hub',
  name: 'VoiceHub',
  description: 'Authenticated speech synthesis in SillyTavern',
};

export function readOptions(directory) {
  let data;
  try {
    data = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('Invalid VoiceHub config.json');
    data = {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid VoiceHub config.json');
  const { thirdPartyOrigins = [], indexEndpoint = '', cacheMB = 512 } = data;
  if (!Array.isArray(thirdPartyOrigins) || thirdPartyOrigins.length > 32)
    throw Error('Invalid VoiceHub thirdPartyOrigins');
  const allowedOrigins = thirdPartyOrigins.map((origin) => {
    const url = typeof origin === 'string' && URL.parse(origin);
    if (!url || url.protocol !== 'https:' || (url.origin !== origin && `${url.origin}/` !== origin))
      throw Error('VoiceHub thirdPartyOrigins must be HTTPS origins');
    return url.origin;
  });
  if (!Number.isInteger(cacheMB) || cacheMB < 16 || cacheMB > 2048)
    throw Error('VoiceHub cacheMB must be an integer between 16 and 2048');
  const endpoint = indexEndpoint === '' ? undefined : originalEndpoint(indexEndpoint);
  return { directory, allowedOrigins, endpoint, cacheMB, embedded: true };
}

export function mount(router, hub) {
  router.use(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const profile = req.user?.profile;
    if (!profile?.handle || req.session?.handle !== profile.handle) return res.sendStatus(403);
    if (!routes[req.method]?.test(req.path)) return res.sendStatus(404);
    const result = await hub.dispatch({
      method: req.method,
      url: req.path,
      account: encodeURIComponent(profile.handle),
      admin: profile.admin === true,
      body: req.body,
    });
    res.status(result.status);
    return result.type ? res.type(result.type).send(result.bytes) : res.json(result.value);
  });
}

let hub;
export function init(router) {
  if (typeof globalThis.DATA_ROOT !== 'string' || !globalThis.DATA_ROOT)
    throw Error('SillyTavern data root not found');
  hub = createVoiceHub(readOptions(join(globalThis.DATA_ROOT, '_voicehub')));
  mount(router, hub);
}

export async function exit() {
  await hub?.close();
  hub = undefined;
}
