import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createVoiceHub } from './runtime.mjs';
import { routes } from './endpoints.mjs';

process.umask(0o077);
const mock = process.env.VOICEHUB_MODE === 'mock';
if (!mock && process.env.VOICEHUB_MODE !== 'live') throw Error('Select mock or live explicitly');
const tokenPath = '/run/voicehub/token';
if (!existsSync(tokenPath)) writeFileSync(tokenPath, randomBytes(32).toString('hex'), { flag: 'wx' });
const token = readFileSync(tokenPath, 'utf8').trim();
if (token.length !== 64) throw Error('Invalid service secret');
const hub = createVoiceHub({
  directory: '/store',
  mock,
  endpoint: process.env.INDEX_ENDPOINT,
  allowedOrigins: (process.env.THIRD_PARTY_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  cacheMB: Number(process.env.CACHE_MB) || 512,
});

const server = createServer(async (req, res) => {
  const send = (status, value, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type });
    res.end(type === 'application/json' ? JSON.stringify(value) : value);
  };
  const url = req.url;
  if (url === '/health') return send(200, { ok: true });
  const account = req.headers['x-account'];
  if (!account || req.headers.authorization !== `Bearer ${token}`) return send(403, {});
  if (!routes[req.method]?.test(url)) return send(404, {});
  try {
    let size = 0;
    const chunks = [];
    for await (const part of req) {
      if ((size += part.length) > 6500000) break;
      chunks.push(part);
    }
    if (size > 6500000) return send(413, { error: '上传内容过大' });
    const result = await hub.dispatch({
      url,
      method: req.method,
      body: size ? JSON.parse(Buffer.concat(chunks)) : {},
      account,
      admin: req.headers['x-manager'] === '1',
    });
    return send(result.status, result.bytes || result.value, result.type);
  } catch {
    return send(400, { error: '请求格式不正确' });
  }
}).listen(9081);
process.once('SIGTERM', async () => {
  server.close();
  await hub.close();
  process.exit(0);
});
