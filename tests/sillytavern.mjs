import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { wav } from './wav.mjs';

const base = 'http://127.0.0.1:8000';
const prefix = '/api/plugins/voice-hub';
function client() {
  const cookies = new Map();
  let csrf;
  return async (path, body, sendToken = true) => {
    const res = await fetch(base + path, {
      redirect: 'manual',
      method: body ? 'POST' : 'GET',
      headers: {
        cookie: [...cookies.values()].join('; '),
        ...(body && { 'content-type': 'application/json' }),
        ...(body && csrf && sendToken && { 'x-csrf-token': csrf }),
      },
      body: body && JSON.stringify(body),
    });
    for (const cookie of res.headers.getSetCookie()) cookies.set(cookie.split('=')[0], cookie.split(';')[0]);
    if (path === '/csrf-token') csrf = (await res.clone().json()).token;
    return res;
  };
}

const admin = client();
for (let i = 0; ; i++) {
  try {
    assert.equal((await admin('/csrf-token')).status, 200);
    break;
  } catch (error) {
    if (i >= 45) throw error;
    await setTimeout(1000);
  }
}
const unauth = await admin(`${prefix}/state`);
assert.equal(unauth.status, 403);
assert.equal(unauth.headers.has('www-authenticate'), false);
assert.equal((await admin('/api/users/login', { handle: 'default-user', password: '' })).status, 200);
assert.equal((await admin('/csrf-token')).status, 200);
const state = await (await admin(`${prefix}/state`)).json();
assert.ok(state.admin && state.embedded && !state.mock);
assert.equal(state.profiles.index.configured, true);

if (process.argv[2] === 'verify') {
  assert.ok(state.settings.smokeJob);
  const res = await admin(`${prefix}/jobs/${state.settings.smokeJob}/audio/0`);
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), wav());
  console.log('PASS: embedded plugin, cached WAV and settings survive Compose recreation');
} else {
  const login = client();
  const user = `vhtest-${randomUUID().slice(0, 8)}`;
  let created = false;
  const index = createServer(async (req, res) => {
    if (req.url === '/api/v1/voices' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: ['demo.wav'] }));
    } else if (req.url === '/v1/audio/speech' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.voice, 'demo.wav');
      res.setHeader('Content-Type', 'audio/wav');
      res.end(wav());
    } else res.writeHead(404).end();
  });
  await new Promise((resolve) => index.listen(18783, '127.0.0.1', resolve));
  try {
    assert.equal((await admin(`${prefix}/settings`, {}, false)).status, 403);
    const voiceQuery = { id: 'cosyvoice-v3.5-plus-bailian-fixture' };
    assert.equal((await admin(`${prefix}/voices/cosyvoice/query`, voiceQuery, false)).status, 403);
    const unconfigured = await admin(`${prefix}/voices/cosyvoice/query`, voiceQuery);
    assert.equal(unconfigured.status, 400);
    assert.match((await unconfigured.json()).error, /API Key/);
    assert.deepEqual(await (await admin(`${prefix}/voices/index`)).json(), [
      { id: 'demo.wav', name: 'demo.wav' },
    ]);
    assert.equal(
      (
        await admin(`${prefix}/providers`, {
          id: 'index',
          mode: 'third',
          protocol: 'native',
          model: 'custom',
          url: 'https://unlisted.example/api',
        })
      ).status,
      400,
    );
    const response = await admin(`${prefix}/jobs`, {
      requestId: randomUUID(),
      card: 'smoke',
      revision: 'one',
      segments: [{ provider: 'index', text: 'Test', speaker: 'Test', voice: 'demo.wav' }],
    });
    assert.equal(response.status, 202);
    const job = await response.json();
    const audioPath = `${prefix}/jobs/${job.id}/audio/0`;
    for (let i = 0; ; i++) {
      const res = await admin(audioPath);
      if (res.ok) {
        assert.equal(res.headers.get('content-type'), 'audio/wav');
        assert.deepEqual(Buffer.from(await res.arrayBuffer()), wav());
        break;
      }
      assert.ok(i < 40, 'synthesis timed out');
      await setTimeout(100);
    }
    assert.equal(
      (await admin('/api/users/create', { handle: user, name: 'Temporary VoiceHub Test' })).status,
      200,
    );
    created = true;
    await login('/csrf-token');
    assert.equal((await login('/api/users/login', { handle: user, password: '' })).status, 200);
    await login('/csrf-token');
    assert.equal((await login(`${prefix}/providers`, {})).status, 403);
    assert.equal((await login(audioPath)).status, 404);
    assert.equal((await admin(`${prefix}/settings`, { smokeJob: job.id })).status, 200);
    console.log('PASS: SillyTavern login, CSRF, provider permissions, voices and original IndexTTS WAV');
  } finally {
    if (created) await admin('/api/users/delete', { handle: user, purge: true });
    await new Promise((resolve) => index.close(resolve));
  }
}
