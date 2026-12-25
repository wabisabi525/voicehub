import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { mount, readOptions } from '../service/index.mjs';
import { createVoiceHub } from '../service/runtime.mjs';
import { wav } from './wav.mjs';

test('embedded protocol matrix, authorization, persistence and endpoint rotation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'voicehub-'));
  const original = 'http://nas-index:7880/v1/audio/speech';
  const thirdOrigin = 'https://speech.example.test:8443';
  const secret = 'test-key-not-a-real-credential';
  const calls = [];
  const adapter = async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    calls.push({ url, headers: opts.headers, body: opts.body && JSON.parse(opts.body) });
    if (url.endsWith('/voices'))
      return Response.json({ voices: [{ voice_id: 'speaker', name: 'Breeze voice' }] });
    if (url.endsWith('/get_voice')) return Response.json({ system_voice: [{ voice_id: 'speaker' }] });
    if (url.endsWith('/t2a_v2')) return Response.json({ data: { audio: wav().toString('hex') } });
    return new Response(wav());
  };
  const configure = (options) => writeFileSync(join(dir, 'config.json'), JSON.stringify(options));
  let hub;
  try {
    for (const bad of [
      { indexEndpoint: 'http://user:pass@nas-index:7880/v1/audio/speech' },
      { indexEndpoint: `${original}?secret=test` },
      { thirdPartyOrigins: ['https://tts.example.test/a'] },
      { thirdPartyOrigins: ['http://tts.example.test'] },
    ]) {
      configure(bad);
      assert.throws(() => readOptions(dir), /VoiceHub/);
    }
    configure({ indexEndpoint: original, thirdPartyOrigins: [thirdOrigin], cacheMB: 16 });
    const options = readOptions(dir);
    hub = createVoiceHub({ ...options, request: adapter });
    const dispatch = (url, body, profile = { account: 'alice', admin: true }) =>
      hub.dispatch({ method: body ? 'POST' : 'GET', url, body, ...profile });
    const other = { account: 'bob', admin: false };
    assert.equal((await dispatch('/state', null, {})).status, 403);
    assert.equal((await dispatch('/providers', {}, other)).status, 403);
    assert.equal(
      (
        await dispatch('/providers', {
          id: 'index',
          mode: 'third',
          protocol: 'native',
          model: 'custom',
          url: 'https://unlisted.example/api',
        })
      ).status,
      400,
    );

    const models = { breeze: 'breeze-tts-2-multilingual', minimax: 'speech-2.8-hd', index: 'index-tts2' };
    const setProvider = async (id, mode, extra = {}) => {
      const res = await dispatch('/providers', { id, mode, model: models[id], key: secret, ...extra });
      assert.equal(res.status, 200, JSON.stringify(res.value));
      assert.equal(JSON.stringify(res.value).includes(secret), false);
    };
    const synthesize = async (id) => {
      const res = await dispatch('/jobs', {
        requestId: randomUUID(),
        card: 'fixture',
        revision: 'revision',
        segments: [{ provider: id, voice: 'speaker', speaker: 'Test', text: 'Test line', lang: 'JA' }],
      });
      assert.equal(res.status, 202, JSON.stringify(res.value));
      const path = `/jobs/${res.value.id}`;
      for (let i = 0; i < 50; i++) {
        const { value } = await dispatch(path);
        if (value.lines[0].status === 'ready') {
          const audio = await dispatch(`${path}/audio/0`);
          assert.deepEqual(audio.bytes, wav());
          assert.equal(audio.type, 'audio/wav');
          assert.equal((await dispatch(`${path}/audio/0`, null, other)).status, 404);
          return path;
        }
        assert.ok(['queued', 'running'].includes(value.lines[0].status), JSON.stringify(value));
        await setTimeout(10);
      }
      assert.fail('synthesis did not complete');
    };

    await setProvider('breeze', 'cloud');
    assert.equal((await dispatch('/voices/breeze')).value[0].id, 'speaker');
    const cached = await synthesize('breeze');
    assert.deepEqual(
      calls.slice(-2).map((x) => x.url),
      [
        'https://api.breeze.blue/v1/voices',
        'https://api.breeze.blue/v1/text-to-speech/speaker?output_format=mp3',
      ],
    );
    assert.equal(calls.at(-1).headers['xi-api-key'], secret);
    assert.equal(calls.at(-1).body.language_code, 'ja');
    for (const [region, domain] of [
      ['cn', 'api.minimax.cn'],
      ['global', 'api.minimax.io'],
    ]) {
      await setProvider('minimax', region);
      assert.equal((await dispatch('/voices/minimax')).value[0].id, 'speaker');
      await synthesize('minimax');
      assert.equal(calls.at(-1).url, `https://${domain}/v1/t2a_v2`);
      assert.equal(calls.at(-1).headers.authorization, `Bearer ${secret}`);
    }
    for (const id of Object.keys(models)) {
      for (const protocol of ['native', 'openai']) {
        const path =
          protocol === 'openai'
            ? '/v1/audio/speech'
            : { breeze: '/v1/text-to-speech/{voice_id}', minimax: '/v1/t2a_v2', index: '/v1/audio/speech' }[
                id
              ];
        await setProvider(id, 'third', { protocol, url: thirdOrigin + path });
        await synthesize(id);
        assert.equal(new URL(calls.at(-1).url).origin, thirdOrigin);
        if (protocol === 'openai') assert.equal(calls.at(-1).body.response_format, 'wav');
      }
    }
    await setProvider('index', 'original');
    await synthesize('index');
    assert.equal(calls.at(-1).url, original);
    assert.equal(calls.at(-1).body.voice, 'speaker.wav');
    assert.equal(calls.at(-1).headers.authorization, `Bearer ${secret}`);
    await hub.close();
    hub = createVoiceHub({
      ...options,
      allowedOrigins: [],
      endpoint: original.replace('nas-index', 'new-index'),
      request: adapter,
    });
    assert.equal((await dispatch(`${cached}/audio/0`)).type, 'audio/wav');
    const { value: state } = await dispatch('/state');
    assert.equal(state.embedded, true);
    assert.equal(state.profiles.index.keyPresent, false);
    assert.equal(state.profiles.breeze.configured, false);
    await synthesize('index');
    assert.match(calls.at(-1).url, /new-index/);
    assert.equal(calls.at(-1).headers.authorization, undefined);
  } finally {
    await hub?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only SillyTavern sessions can reach the embedded runtime', async () => {
  let route;
  mount(
    {
      use: (fn) => {
        route = fn;
      },
    },
    {
      dispatch: async (args) => {
        assert.equal(args.account, 'alice');
        assert.equal(args.admin, false);
        return { status: 200, value: {} };
      },
    },
  );
  const res = {
    code: null,
    set() {},
    status(code) {
      this.code = code;
      return this;
    },
    sendStatus(code) {
      this.code = code;
    },
    json() {},
  };
  const req = { path: '/state', method: 'GET', user: { profile: { handle: 'alice', admin: false } } };
  await route(req, res);
  assert.equal(res.code, 403);
  await route({ ...req, session: { handle: 'alice' }, path: '/proxy' }, res);
  assert.equal(res.code, 404);
  await route({ ...req, session: { handle: 'alice' }, headers: { 'x-manager': '1' } }, res);
  assert.equal(res.code, 200);
});
