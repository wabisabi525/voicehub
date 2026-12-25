import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { createDirect } from '../direct.js';
import { createDirectProviders } from '../direct-providers.js';
import { cosyVoiceSamples, cosyVoiceURL, listCosyVoiceVoices, queryCosyVoice, synthesiseCosyVoice } from '../service/cosyvoice.mjs';
import { createVoiceHub } from '../service/runtime.mjs';
import { wav } from './wav.mjs';

const key = 'cosyvoice-fixture';
const line = {
  provider: 'cosyvoice', model: 'cosyvoice-v3.5-plus', text: 'Hello', voice: 'voice-id',
  expression: 'Calm', speed: 1.1, speaker: 'Narrator',
};
const clonedId = `${line.model}-fixture-ab0123`;
const voiceRow = (voice_id, target_model = line.model, status = 'OK') => ({ voice_id, target_model, status });

class FixtureSocket extends EventTarget {
  readyState = 0;
  sent = [];
  constructor({ waves = [wav()], failure } = {}) {
    super();
    this.waves = waves;
    this.failure = failure;
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }
  emit(payload) {
    this.dispatchEvent(new MessageEvent('message', { data: payload }));
  }
  send(raw) {
    const item = JSON.parse(raw);
    this.sent.push(item);
    const { action, task_id } = item.header;
    const state = (event, extra) => this.emit(JSON.stringify({ header: { task_id, event, ...extra } }));
    if (action === 'run-task') queueMicrotask(() => state('task-started'));
    if (action === 'finish-task') queueMicrotask(() => {
      if (this.readyState !== 1) return;
      if (this.failure) return state('task-failed', { error_code: this.failure, error_message: key });
      for (const wave of this.waves) this.emit(Uint8Array.from(wave).buffer);
      state('task-finished');
    });
  }
  close() {
    this.readyState = 3;
  }
}

test('official WebSocket routes, authentication, sequencing, rejection, cancellation', async () => {
  assert.equal(cosyVoiceURL({ mode: 'cn' }), 'wss://dashscope.aliyuncs.com/api-ws/v1/inference');
  assert.equal(cosyVoiceURL({ mode: 'global' }), 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference');
  assert.throws(() => cosyVoiceURL({ mode: 'global', workspace: 'alias.example' }), /Workspace ID/);
  let socket;
  const result = await synthesiseCosyVoice(line, { mode: 'global', workspace: 'llm-fixture', key }, {
    openSocket(url, options) {
      assert.equal(url, 'wss://llm-fixture.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference');
      assert.equal(options.headers.Authorization, `Bearer ${key}`);
      const bytes = wav();
      return (socket = new FixtureSocket({ waves: [bytes.subarray(0, 160), bytes.subarray(160)] }));
    },
  });
  assert.deepEqual(result, wav());
  assert.equal(socket.readyState, 3);
  assert.deepEqual(socket.sent.map(({ header }) => header.action), ['run-task', 'continue-task', 'finish-task']);
  assert.equal(new Set(socket.sent.map(({ header }) => header.task_id)).size, 1);
  assert.equal(socket.sent[0].payload.function, 'SpeechSynthesizer');
  assert.equal(socket.sent[0].payload.model, 'cosyvoice-v3.5-plus');
  assert.equal(socket.sent[0].payload.parameters.instruction, 'Calm');
  assert.equal(socket.sent[0].payload.parameters.rate, 1.1);
  assert.equal(socket.sent[1].payload.input.text, 'Hello');
  assert.equal(cosyVoiceSamples({ model: 'cosyvoice-v3.5-plus' }).length, 0);
  assert.equal(cosyVoiceSamples({ model: 'cosyvoice-v3-flash', mode: 'global' })[0].id, 'longanyang');
  await assert.rejects(synthesiseCosyVoice(line, { mode: 'cn', key }, {
    openSocket: () => new FixtureSocket({ failure: 'InvalidVoice' }),
  }), (err) => /InvalidVoice/.test(err.message) && !err.message.includes(key));
  await assert.rejects(synthesiseCosyVoice(line, { mode: 'cn', key }, {
    openSocket: () => new FixtureSocket({ waves: [] }),
  }), /未返回音频/);
  const controller = new AbortController();
  const aborting = synthesiseCosyVoice(line, { mode: 'cn', key }, {
    signal: controller.signal,
    openSocket: () => (socket = new FixtureSocket()),
  });
  controller.abort();
  await assert.rejects(aborting, /已停止/);
  assert.equal(socket.readyState, 3);
});

test('runtime saves CosyVoice separately and rotates credentials on workspace changes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vh-cosy-'));
  const calls = [];
  const listCalls = [];
  const hub = createVoiceHub({
    directory,
    embedded: true,
    openSocket: (url) => {
      calls.push(url);
      return new FixtureSocket();
    },
    request: async (url, options) => {
      assert.equal(url, 'https://llm-first.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/customization');
      assert.equal(options.headers.authorization, `Bearer ${key}`);
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      const body = JSON.parse(options.body);
      listCalls.push(body);
      if (body.input.action === 'query_voice') {
        if (body.input.voice_id !== clonedId) return Response.json({ code: 'VoiceNotFound', message: key }, { status: 404 });
        return Response.json({ output: { status: 'OK', target_model: line.model, resource_link: 'private' } });
      }
      return Response.json({ output: { voice_list: [
        voiceRow(clonedId),
        voiceRow('other-model', 'cosyvoice-v3.5-flash'),
        voiceRow('not-ready', line.model, 'UNDEPLOYED'),
      ] } });
    },
  });
  const req = (url, body, admin = true) => hub.dispatch({
    url, method: body ? 'POST' : 'GET', body, account: 'cosy-test', admin,
  });
  try {
    const { profiles: original, cosyVoiceOfficialList, cosyVoiceOfficialQuery } = (await req('/state')).value;
    assert.equal(cosyVoiceOfficialList, true);
    assert.equal(cosyVoiceOfficialQuery, true);
    assert.equal((await req('/voices/cosyvoice')).status, 400);
    assert.equal((await req('/voices/cosyvoice/query', { id: clonedId })).status, 400);
    const port = { id: 'cosyvoice', mode: 'cn', model: 'cosyvoice-v3.5-flash', key, workspace: 'llm-first' };
    assert.equal((await req('/providers', port, false)).status, 403);
    assert.equal((await req('/providers', { ...port, workspace: 'bad.example' })).status, 400);
    assert.equal((await req('/providers', { ...port, mode: 'third', protocol: 'native' })).status, 400);
    assert.equal((await req('/providers', port)).status, 200);
    const state = (await req('/state')).value.profiles;
    assert.equal(state.cosyvoice.keyPresent, true);
    assert.equal(state.cosyvoice.workspace, 'llm-first');
    assert.equal(JSON.stringify(state).includes(key), false);
    for (const id of ['breeze', 'minimax', 'index']) assert.deepEqual(state[id], original[id]);
    const list = await req('/voices/cosyvoice', undefined, false);
    assert.equal(list.status, 200);
    assert.deepEqual(list.value, [{ id: clonedId, name: 'fixture-ab0123', model: line.model },
      { id: 'other-model', name: 'other-model', model: port.model }]);
    assert.deepEqual(listCalls, [
      { model: 'voice-enrollment', input: { action: 'list_voice', page_index: 0, page_size: 10 } },
    ]);
    const query = await req('/voices/cosyvoice/query', { id: clonedId }, false);
    assert.equal(query.status, 200);
    assert.deepEqual(query.value, { id: clonedId, model: line.model, name: 'fixture-ab0123', status: 'OK' });
    assert.deepEqual(listCalls[1], { model: 'voice-enrollment', input: { action: 'query_voice', voice_id: clonedId } });
    const missing = await req('/voices/cosyvoice/query', { id: 'missing' }, false);
    assert.equal(missing.status, 400);
    assert.match(missing.value.error, /VoiceNotFound/);
    assert.ok(!missing.value.error.includes(key));
    const [voice] = list.value;
    const job = await req('/jobs', { requestId: 'cosy', card: 'test', revision: 'one',
      segments: [{ ...line, voice: voice.id, model: voice.model }] });
    assert.equal(job.status, 202);
    const path = `/jobs/${job.value.id}/audio/0`;
    for (let i = 0; i < 50; i++) {
      const res = await req(path);
      if (res.type) {
        assert.deepEqual(res.bytes, wav());
        break;
      }
      assert.ok(i < 49, 'CosyVoice audio missing');
      await setTimeout(10);
    }
    assert.match(calls[0], /llm-first\.cn-beijing/);
    const rotated = await req('/providers', { ...port, workspace: 'llm-second', key: undefined });
    assert.equal(rotated.value.cosyvoice.keyPresent, false);
    assert.equal((await req('/voices/cosyvoice')).status, 400);
    assert.equal(listCalls.length, 3);
  } finally {
    await hub.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('CosyVoice scans all supported models and filters duplicates, non-CosyVoice and unusable voices', async () => {
  const requests = [];
  const profile = { mode: 'cn', model: 'cosyvoice-v3-flash' };
  const result = await listCosyVoiceVoices(profile, async (url, body, signal) => {
    assert.equal(url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization');
    assert.ok(signal instanceof AbortSignal);
    const { page_index, page_size } = body.input;
    requests.push(page_index);
    return { output: { voice_list: page_index === 0
      ? Array.from({ length: page_size }, (_, i) => voiceRow(`other-${i}`, 'qwen-tts'))
      : [voiceRow(clonedId), voiceRow(clonedId), voiceRow('bad', line.model, 'FAILED'),
        { voice_id: `${line.model}-legacy`, status: 'OK' },
        voiceRow(`${line.model}-mismatch`, 'qwen-tts')] } };
  });
  assert.deepEqual(requests, [0, 1]);
  assert.deepEqual(result, [{ id: clonedId, name: 'fixture-ab0123', model: line.model },
    { id: `${line.model}-legacy`, name: 'legacy', model: line.model }]);
  assert.deepEqual(await listCosyVoiceVoices(profile, async () => ({ output: { voice_list: [] } })), []);
  await assert.rejects(listCosyVoiceVoices(profile, async () => ({ code: 'InvalidApiKey', message: key })),
    (error) => /InvalidApiKey/.test(error.message) && !error.message.includes(key));
});

test('CosyVoice detail reports processing status without returning private sample links', async () => {
  const profile = { mode: 'global' };
  const result = await queryCosyVoice(profile, 'cosyvoice-v3-flash-fixture', async (url) => {
    assert.match(url, /^https:\/\/dashscope-intl\.aliyuncs\.com\//);
    return { output: { target_model: 'cosyvoice-v3-flash', status: 'DEPLOYING', resource_link: 'private' } };
  });
  assert.equal(result.status, 'DEPLOYING');
  assert.equal(Object.hasOwn(result, 'resource_link'), false);
});

test('browser direct CosyVoice accepts a key on HTTP without persisting it or relaxing endpoint checks', async () => {
  let stored;
  const storage = { getItem: () => stored ?? null, setItem: (_name, value) => { stored = value; } };
  const adapters = createDirectProviders({
    request: async (url, opts) => {
      assert.equal(url, 'https://cosy.example/v1/audio/speech');
      assert.equal(opts.headers.authorization, `Bearer ${key}`);
      assert.deepEqual(JSON.parse(opts.body), {
        model: 'custom', input: 'Hello', voice: 'voice-id', speed: 1.1, response_format: 'wav',
      });
      return new Response(wav());
    },
  });
  const direct = createDirect(storage, { pageProtocol: 'http:', adapters });
  const third = { id: 'cosyvoice', mode: 'third', protocol: 'openai', model: 'custom', key,
    url: 'https://cosy.example/v1/audio/speech' };
  await assert.rejects(direct.api('providers', { ...third, mode: 'cn' }));
  await assert.rejects(direct.api('providers', { ...third, protocol: 'native' }));
  await assert.rejects(direct.api('providers', { ...third, url: third.url.replace('https:', 'http:') }), /HTTPS/);
  await assert.rejects(direct.api('providers', { ...third, key: 'x'.repeat(513) }), /API Key/);
  const state = await direct.api('providers', third);
  assert.equal(state.cosyvoice.configured, true);
  assert.equal(state.cosyvoice.keyPresent, true);
  assert.equal(JSON.stringify(state).includes(key), false);
  assert.equal(stored.includes(key), false);
  const reloaded = createDirect(storage, { pageProtocol: 'http:', adapters });
  assert.equal((await reloaded.api('state')).profiles.cosyvoice.keyPresent, false);
  await direct.api('jobs', { requestId: 'direct', card: 'test', revision: 'one', segments: [line] });
  for (let i = 0; i < 50; i++) {
    if (direct.audio('direct', 0)) break;
    assert.ok(i < 49, 'browser audio missing');
    await setTimeout(10);
  }
  assert.equal(direct.audio('direct', 0).type, 'audio/wav');
});

test('Git-only official Beijing mode lists, queries and decodes SSE audio without storing credentials', async () => {
  let stored;
  const storage = { getItem: () => stored ?? null, setItem: (_name, value) => { stored = value; } };
  const requests = [];
  const voice = { id: clonedId, name: 'fixture-ab0123', model: line.model };
  const direct = createDirect(storage, { pageProtocol: 'http:', adapters: createDirectProviders({
    request: async (raw, opts) => {
      const url = new URL(raw);
      const body = JSON.parse(opts.body);
      requests.push([url, body]);
      assert.equal(url.hostname, 'dashscope.aliyuncs.com');
      assert.equal(opts.headers.authorization, `Bearer ${key}`);
      assert.equal(opts.method, 'POST');
      assert.equal(opts.redirect, 'error');
      if (url.pathname.endsWith('/customization')) {
        return body.input.action === 'list_voice'
          ? Response.json({ output: { voice_list: [voiceRow(clonedId)] } })
          : Response.json({ output: { status: 'OK', target_model: line.model } });
      }
      assert.equal(url.pathname, '/api/v1/services/audio/tts/SpeechSynthesizer');
      assert.equal(opts.headers['x-dashscope-sse'], 'enable');
      assert.deepEqual(body, { model: line.model, input: {
        text: 'Hello', voice: clonedId, format: 'mp3', sample_rate: 22050, rate: 1.1, instruction: 'Calm',
      } });
      const audio = wav();
      const sse = [audio.subarray(0, 160), audio.subarray(160)].map((bytes) =>
        `event:result\r\ndata:${JSON.stringify({ output: { type: 'sentence-synthesis', audio: { data: bytes.toString('base64') } } })}\r\n\r\n`).join('');
      return new Response(`${sse}event:result\r\ndata:{"output":{"finish_reason":"stop"}}\r\n\r\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  }) });
  const profile = { id: 'cosyvoice', mode: 'cn', model: 'cosyvoice-v3-flash', key };
  assert.equal((await direct.api('state')).cosyVoiceOfficialQuery, true);
  await assert.rejects(direct.api('providers', { ...profile, workspace: 'host.example' }), /Workspace ID/);
  await assert.rejects(direct.api('providers', { ...profile, mode: 'global' }), /不支持/);
  await direct.api('providers', profile);
  assert.equal(stored.includes(key), false);
  assert.ok((await direct.api('voices/cosyvoice')).some((entry) => entry.id === voice.id && entry.model === voice.model));
  assert.deepEqual(await direct.api('voices/cosyvoice/query', { id: clonedId }), { ...voice, status: 'OK' });
  const job = await direct.api('jobs', { requestId: 'browser-cn', card: 'test', revision: 'one', segments: [{ ...line, voice: clonedId }] });
  for (let i = 0; i < 50; i++) {
    const blob = direct.audio(job.id, 0);
    if (blob) {
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), wav());
      break;
    }
    assert.ok(i < 49, 'CosyVoice SSE audio missing');
    await setTimeout(10);
  }
  assert.deepEqual(requests.slice(0, 2).map(([, body]) => body.input.action), ['list_voice', 'query_voice']);
  await direct.api('providers', { ...profile, key: undefined, workspace: 'llm-test' });
  assert.equal((await direct.api('state')).profiles.cosyvoice.keyPresent, false);
  const reloaded = await createDirect(storage, { pageProtocol: 'http:' }).api('state');
  assert.equal(reloaded.profiles.cosyvoice.workspace, 'llm-test');
  assert.equal(reloaded.profiles.cosyvoice.keyPresent, false);
});
