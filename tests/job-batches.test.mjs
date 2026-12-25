import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirect } from '../direct.js';
import { bridgeQueueFull, mergeBatch, restorePlaybackJob, splitBatches, waitForAdmission } from '../job-batches.js';

test('batch limits preserve order and the original single-line index', () => {
  const lines = Array.from({ length: 441 }, (_, i) => ({ text: String(i) }));
  const direct = splitBatches(lines, 0, true);
  assert.deepEqual(direct.map((b) => [b.offset, b.segments.length]), [[0, 200], [200, 200], [400, 41]]);
  assert.deepEqual(direct.flatMap((b) => b.segments), lines);
  assert.deepEqual(splitBatches(lines, 0, false).map((b) => b.segments.length), [120, 120, 120, 81]);
  assert.deepEqual(splitBatches([lines[409]], 409, false), [{ offset: 409, segments: [lines[409]] }]);
});

test('legacy bridge splits by UTF-8 JSON size as well as by line count', () => {
  const lines = Array.from({ length: 165 }, (_, i) => ({ text: `${i} ${'界'.repeat(460)}` }));
  const batches = splitBatches(lines, 0, false);
  assert.ok(batches[0].segments.length < 120);
  for (const { segments } of batches) {
    assert.ok(Buffer.byteLength(JSON.stringify({ segments, card: '界'.repeat(256), requestId: 'a'.repeat(32), revision: '9999999:120' })) < 110000);
  }
  assert.deepEqual(batches.flatMap((b) => b.segments), lines);
});

test('sparse batches omit reused lines without shifting later audio indexes', () => {
  const a = { text: 'A' }, b = { text: 'B' }, c = { text: 'C' };
  assert.deepEqual(splitBatches([null, a, b, null, null, c, null], 305, false), [
    { offset: 306, segments: [a, b] },
    { offset: 310, segments: [c] },
  ]);
  const direct = splitBatches(Array(55).fill(a), 0, true, true);
  assert.deepEqual(direct.map((batch) => [batch.offset, batch.segments.length]), [[0, 24], [24, 24], [48, 7]]);
});

test('restored playback maps global lines to each batch audio index', () => {
  const recent = [
    { card: 'a', revision: '7:2', id: 'single', lines: [{ index: 0, status: 'ready' }] },
    { card: 'a', revision: '7:0', id: 'first', lines: [{ index: 0, status: 'ready' }, { index: 1, status: 'ready' }] },
    { card: 'b', revision: '7:0', id: 'wrong', lines: [{ index: 0, status: 'ready' }] },
  ];
  const restored = restorePlaybackJob(recent, 'a', '7', 4);
  assert.deepEqual(restored.lines.map((l) => [l.status, l.audioJob, l.audioIndex]), [
    ['ready', 'first', 0], ['ready', 'first', 1], ['ready', 'single', 0], ['idle', undefined, undefined],
  ]);
  const legacy = restorePlaybackJob([{ card: 'a', revision: '7', id: 'old',
    lines: [{ index: 0, status: 'queued' }] }], 'a', '7', 1);
  assert.equal(legacy.active.id, 'old');
});

test('restoring and polling legacy padded jobs preserves audio owned by other batches', () => {
  const padded = { card: 'a', revision: '7', id: 'padded',
    lines: [{ index: 0, status: 'idle' }, { index: 1, status: 'running' }, { index: 2, status: 'idle' }] };
  const cached = { card: 'a', revision: '7:0', id: 'older', lines: [{ index: 0, status: 'ready' }] };
  const single = { card: 'a', revision: '7:1', id: 'single', lines: [{ index: 0, status: 'ready' }] };
  const restored = restorePlaybackJob([single, padded, cached], 'a', '7', 3);
  assert.equal(restored.lines[0].audioJob, 'older');
  assert.equal(restored.active.id, 'padded');
  mergeBatch(restored, { ...padded, lines: padded.lines.map((line) => ({ ...line, status: 'ready' })) },
    0, { onlyOwned: true });
  assert.deepEqual(restored.lines.map((line) => line.audioJob), ['older', 'single', undefined]);
});

test('queue admission retries only explicit refusals, with bounded backoff', async () => {
  const full = Object.assign(Error(bridgeQueueFull), { queueFull: true });
  const delays = [];
  let attempts = 0;
  await assert.rejects(waitForAdmission(() => {
    attempts++;
    throw full;
  }, { sleep: (ms) => delays.push(ms) }), { message: bridgeQueueFull });
  assert.equal(attempts, 4);
  assert.deepEqual(delays, [1500, 3000, 6000]);
  await assert.rejects(waitForAdmission(() => {
    attempts++;
    throw Error('Network request failed');
  }, { sleep: () => assert.fail('Unexpected retry on ambiguous transport error') }), /Network request failed/);
  assert.equal(attempts, 5);
});

test('invalidating an admission wait prevents the old request from being retried', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const result = await waitForAdmission(() => {
    attempts++;
    throw Object.assign(Error(bridgeQueueFull), { queueFull: true });
  }, {
    signal: controller.signal,
    sleep: (_, signal) => {
      assert.equal(signal, controller.signal);
      controller.abort();
    },
  });
  assert.equal(result, undefined);
  assert.equal(attempts, 1);
});

test('direct synthesis accepts 200 segments but rejects 201', async () => {
  const direct = createDirect({ getItem: () => null, setItem() {} }, { pageProtocol: 'https:',
    adapters: { synth: async () => new Blob(['fixture']) } });
  await direct.api('providers', { id: 'minimax', mode: 'cn', model: 'speech-2.8-turbo', key: 'test-fixture' });
  const segment = { provider: 'minimax', voice: 'voice', text: 'Test audio.' };
  await assert.rejects(direct.api('jobs', { requestId: 'too-long', segments: Array(201).fill(segment) }), /200/);
  const job = await direct.api('jobs', { requestId: 'fits', segments: Array(200).fill(segment) });
  assert.equal(job.lines.length, 200);
  await direct.api(`jobs/${job.id}/cancel`, {});
});
