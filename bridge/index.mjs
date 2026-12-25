import { readFileSync } from 'node:fs';

export const info = {
  id: 'voice-hub',
  name: 'VoiceHub',
  description: 'Authenticated speech jobs for SillyTavern',
};
const paths = {
  GET: /^\/(state|voices\/(index|breeze|minimax|cosyvoice)|jobs\/[a-f0-9-]+(\/audio\/\d+)?)$/,
  POST: /^\/(providers|settings|voices\/cosyvoice\/query|jobs|jobs\/[a-f0-9-]+\/cancel|cache\/clear)$/,
};
export async function init(router) {
  const token = readFileSync('/run/voicehub/token', 'utf8').trim();
  router.use(async (req, res) => {
    const profile = req.user?.profile;
    if (!profile?.handle) return res.sendStatus(401);
    if (!paths[req.method]?.test(req.path)) return res.sendStatus(404);
    if (req.path === '/providers' && !profile.admin) return res.sendStatus(403);
    try {
      const result = await fetch('http://voicehub:9081' + req.path, {
        method: req.method,
        redirect: 'error',
        signal: AbortSignal.timeout(32000),
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-account': encodeURIComponent(profile.handle),
          'x-manager': profile.admin ? '1' : '0',
        },
        body: req.method === 'POST' ? JSON.stringify(req.body) : undefined,
      });
      res
        .set('Cache-Control', 'private, no-store')
        .status(result.status)
        .type(result.headers.get('content-type') || 'application/json')
        .send(Buffer.from(await result.arrayBuffer()));
    } catch {
      res.status(503).json({ error: 'VoiceHub 服务暂时不可用' });
    }
  });
}
