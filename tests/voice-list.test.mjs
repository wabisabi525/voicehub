import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirect } from '../direct.js';
import { createDirectProviders } from '../direct-providers.js';
import { createVoiceHub } from '../service/runtime.mjs';
import { parseVoiceList } from '../service/voice-list.mjs';

const origin = 'https://voices.example.test:8443';
const key = 'test-voice-list-key';
const urls = {
  index: origin + '/v1/audio/speech',
  minimax: origin + '/v1/t2a_v2',
  breeze: origin + '/v1/text-to-speech/{voice_id}',
  cosyvoice: origin + '/v1/audio/speech',
};
const profiles = Object.entries(urls).map(([id, url]) => ({
  id, url, mode: 'third', model: 'custom', protocol: id === 'cosyvoice' ? 'openai' : 'native',
  voiceListURL: origin + (id === 'minimax' ? '/v1/get_voice' : '/v1/voices'),
  voiceListFormat: id === 'minimax' ? 'minimax' : 'get',
  key: id === 'cosyvoice' ? '' : key,
}));
const result = [{ id: 'voice-1', name: 'Sample voice' }];

test('normalizes supported list shapes with unique bounded voice IDs', () => {
  const row = { voice_id: result[0].id, voice_name: result[0].name };
  for (const payload of [[row], { data: [row] }, { data: { voices: [row] } }, { voices: [row] },
    { system_voice: [row], voice_cloning: [row], voice_generation: [null, { id: 'x'.repeat(201) }] }]) {
    assert.deepEqual(parseVoiceList(payload), result);
  }
  assert.deepEqual(parseVoiceList(['a', { id: 'b', name: {} }]), [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }]);
  assert.deepEqual(parseVoiceList({ voices: [] }), []);
  assert.equal(parseVoiceList(Array.from({ length: 510 }, (_, i) => `voice-${i}`)).length, 500);
  assert.throws(() => parseVoiceList({ audio: 'not a list' }), /音色列表/);
});

const testRequest = (calls) => async (url, opts) => {
  const mini = url.endsWith('/get_voice');
  assert.equal(opts.method, mini ? 'POST' : 'GET');
  assert.equal(opts.redirect, 'error');
  assert.deepEqual(opts.body ? JSON.parse(opts.body) : undefined, mini ? { voice_type: 'all' } : undefined);
  calls.push({ url, headers: opts.headers });
  const row = { voice_id: result[0].id, name: result[0].name };
  return Response.json(mini ? { system_voice: [row] } : { voices: [row] });
};

const badURLs = [
  'https://another.example.test/v1/voices',
  'https://voices.example.test/v1/voices',
  'http://voices.example.test:8443/v1/voices',
  origin + '/v1/voices?secret=abc',
  origin + '/v1/{voice_id}',
];

function checkRequests(calls) {
  assert.deepEqual(calls.map(({ url }) => url), profiles.map(({ voiceListURL }) => voiceListURL));
  assert.equal(calls[0].headers.authorization, `Bearer ${key}`);
  assert.equal(calls[1].headers.authorization, `Bearer ${key}`);
  assert.equal(calls[2].headers['xi-api-key'], key);
  assert.equal(calls[2].headers.authorization, undefined);
  assert.equal(calls[3].headers.authorization, undefined);
}

test('browser direct lists voices for all four third-party profiles without saving credentials', async () => {
  const storage = new Map();
  const accountStorage = { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) };
  const calls = [];
  const direct = createDirect(accountStorage, {
    adapters: createDirectProviders({ request: testRequest(calls) }), pageProtocol: 'http:',
  });
  for (const voiceListURL of badURLs)
    await assert.rejects(direct.api('providers', { ...profiles[0], voiceListURL }), /同源/);
  for (const p of profiles) {
    const { [p.id]: saved } = await direct.api('providers', p);
    assert.equal(saved.voiceListURL, p.voiceListURL);
    assert.deepEqual(await direct.api(`voices/${p.id}`), result);
  }
  checkRequests(calls);
  assert.equal([...storage.values()].some((value) => value.includes(key)), false);
  const reloaded = createDirect(accountStorage, { pageProtocol: 'http:' });
  assert.equal((await reloaded.api('state')).profiles.breeze.voiceListFormat, 'get');
  await direct.api('providers', { ...profiles[0], voiceListURL: '' });
  await assert.rejects(direct.api('voices/index'), /请先保存/);
});

test('server lists approved third-party voices for logged-in accounts and rejects unapproved upstreams', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vh-voices-'));
  const calls = [];
  const options = { directory, request: testRequest(calls), embedded: true };
  let hub = createVoiceHub({ ...options, allowedOrigins: [origin, 'https://another.example.test'] });
  const dispatch = (url, body, admin = false) =>
    hub.dispatch({ url, method: body ? 'POST' : 'GET', body, account: admin ? 'owner' : 'member', admin });
  try {
    assert.equal((await dispatch('/state')).value.thirdPartyVoiceList, true);
    for (const voiceListURL of badURLs) {
      const response = await dispatch('/providers', { ...profiles[0], voiceListURL }, true);
      assert.equal(response.status, 400);
      assert.match(response.value.error, /同源/);
    }
    assert.equal((await dispatch('/providers', profiles[0])).status, 403);
    for (const p of profiles) {
      const saved = await dispatch('/providers', p, true);
      assert.equal(saved.status, 200, JSON.stringify(saved.value));
      assert.equal(saved.value[p.id].voiceListURL, p.voiceListURL);
      const listed = await dispatch(`/voices/${p.id}`);
      assert.equal(listed.status, 200, JSON.stringify(listed.value));
      assert.deepEqual(listed.value, result);
    }
    const member = (await dispatch('/state')).value.profiles.index;
    assert.equal(member.voiceListURL, undefined);
    assert.equal(member.key, undefined);
    checkRequests(calls);
    await hub.close();
    hub = createVoiceHub({ ...options, allowedOrigins: [] });
    assert.equal((await dispatch('/voices/index')).status, 400);
    assert.equal(calls.length, 4);
  } finally {
    await hub.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
