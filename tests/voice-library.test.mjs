import assert from 'node:assert/strict';
import test from 'node:test';
import { detectCosyVoiceModel, manualVoices, mergeVoiceLibrary, putManualVoice } from '../voice-library.js';

test('manual voices are stored by provider and connection mode', () => {
  const entry = [{ id: 'reference voice.wav', name: 'My voice' }];
  const library = { 'index:original': entry };
  assert.deepEqual(manualVoices(library, 'index', 'original'), entry);
  assert.deepEqual(manualVoices(library, 'index', 'third'), []);
  assert.deepEqual(manualVoices(library, 'breeze', 'original'), []);
  assert.deepEqual(manualVoices({ 'minimax:cn': [null, { id: false }] }, 'minimax', 'cn'), []);
});

test('manual aliases update in place by exact ID, without trimming internal spaces or allowing unbounded lists', () => {
  const first = putManualVoice([], ' reference voice.wav ', ' ');
  assert.deepEqual(first, [{ id: 'reference voice.wav', name: 'reference voice.wav' }]);
  const updated = putManualVoice(first, 'reference voice.wav', ' Narrator ');
  assert.deepEqual(updated, [{ id: 'reference voice.wav', name: 'Narrator' }]);
  assert.throws(() => putManualVoice(first, '', 'Name'));
  assert.throws(() => putManualVoice(first, 'x'.repeat(201), 'Name'));
  const full = Array.from({ length: 50 }, (_, i) => ({ id: String(i) }));
  assert.throws(() => putManualVoice(full, 'new', 'Name'));
  assert.equal(putManualVoice(full, '0', 'New name').length, 50);
});

test('Bailian IDs keep the full ID, infer a known model, and merge aliases without dropping remote metadata', () => {
  const model = 'cosyvoice-v3.5-plus';
  const id = `${model}-bailian-fixture`;
  const models = ['cosyvoice-v3.5-flash', 'cosyvoice-v3-flash', model];
  assert.equal(detectCosyVoiceModel(id, models), model);
  assert.equal(detectCosyVoiceModel(`${model}x-bailian-fixture`, models), '');
  const saved = putManualVoice([], id, 'My clone', detectCosyVoiceModel(id, models));
  const separate = { id: 'cloud', name: 'Cloud voice' };
  const remote = [{ id, name: 'Remote alias', model }, separate];
  assert.deepEqual(mergeVoiceLibrary(saved, []), [{ id, name: 'My clone', model }]);
  assert.deepEqual(mergeVoiceLibrary(saved, remote), [{ id, name: 'My clone', model }, separate]);
  assert.deepEqual(mergeVoiceLibrary([{ id, name: 'Local alias' }], remote),
    [{ id, name: 'Local alias', model }, separate]);
});
