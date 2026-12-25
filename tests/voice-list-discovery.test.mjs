import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverVoiceList } from '../voice-list-discovery.js';
import { voiceListOptions } from '../service/voice-list.mjs';

const base = 'https://third.example.test:8443/gateway/tts';

test('discovers one same-origin list endpoint for known synthesis paths', () => {
  const examples = [
    ['minimax', 'native', '/v1/t2a_v2', '/v1/get_voice', 'minimax'],
    ['breeze', 'native', '/v1/text-to-speech/{voice_id}', '/v1/voices', 'get'],
    ['breeze', 'native', '/v1/text-to-speech/%7Bvoice_id%7D', '/v1/voices', 'get'],
    ['index', 'native', '/v1/audio/speech', '/api/v1/voices', 'get'],
    ['cosyvoice', 'openai', '/v1/audio/speech/', '/v1/voices', 'get'],
    ['minimax', 'openai', '/v1/audio/speech', '/v1/voices', 'get'],
  ];
  for (const [provider, protocol, synth, list, format] of examples) {
    const found = discoverVoiceList(provider, protocol, base + synth);
    assert.deepEqual(found, { voiceListURL: base + list, voiceListFormat: format });
    assert.deepEqual(voiceListOptions(found.voiceListURL, found.voiceListFormat, base + synth), found);
  }
});

test('unrecognized and unsafe synthesis URLs do not produce a request target', () => {
  for (const url of [
    undefined,
    'not a url',
    `${base}/v2/speak`,
    `${base}/v1/voices`,
    `${base}/v1/audio/speech/more`,
    `${base}/v1/audio/speech?next=external`,
    `${base}/v1/audio/speech#anchor`,
    base.replace('https:', 'http:') + '/v1/audio/speech',
    'https://user:pass@third.example.test/v1/audio/speech',
  ]) assert.equal(discoverVoiceList('index', 'openai', url), null);
  assert.equal(discoverVoiceList('index', 'native', base + '/v1/t2a_v2'), null);
  assert.equal(discoverVoiceList('cosyvoice', 'native', base + '/v1/audio/speech'), null);
});
