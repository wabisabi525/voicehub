export const directBatchLimit = 200;
export const bridgeQueueFull = '排队任务过多，请稍后重试';
const bridgeBatchLimit = 120;
const directPlaybackWindow = 24;
// Leave room for the request ID, card, revision and JSON envelope.
const bridgeSegmentBytes = 100000;
const encoder = new TextEncoder();

export function splitBatches(segments, offset, direct, play = false) {
  const batches = [];
  const limit = direct ? (play ? directPlaybackWindow : directBatchLimit) : bridgeBatchLimit;
  let start = 0, bytes = 2;
  const flush = (end) => {
    if (end > start) batches.push({ offset: offset + start, segments: segments.slice(start, end) });
    start = end;
    bytes = 2;
  };
  for (const [i, segment] of segments.entries()) {
    if (segment === null) {
      flush(i);
      start++;
      continue;
    }
    const size = direct ? 0 : encoder.encode(JSON.stringify(segment)).length + 1;
    if (i - start >= limit || bytes + size > bridgeSegmentBytes) flush(i);
    bytes += size;
  }
  flush(segments.length);
  return batches;
}

export const remotePending = (line) => line.status === 'queued' || line.status === 'running';
export const linePending = (line) => line.status === 'waiting' || remotePending(line);
export const reusable = (line) => line?.status === 'ready' || (line && linePending(line));

function retryDelay(ms, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (signal?.aborted) done();
    else signal?.addEventListener('abort', done, { once: true });
  });
}

export async function waitForAdmission(send, {
  valid, onWait, signal, sleep = retryDelay,
} = {}) {
  const delays = [1500, 3000, 6000];
  const pending = () => !signal?.aborted && (!valid || valid());
  for (let attempt = 0; pending(); attempt++) {
    try {
      return await send();
    } catch (error) {
      if (!pending()) return;
      if (!error.queueFull || attempt === delays.length) throw error;
      onWait?.();
      await sleep(delays[attempt], signal);
    }
  }
}

export function createPlaybackJob(revision, length) {
  return {
    revision, lines: Array.from({ length }, () => ({ status: 'idle' })),
    batches: [], active: null, submitting: null, focus: -1,
  };
}

export function mergeBatch(job, remote, offset, { skipIdle = false, onlyOwned = false } = {}) {
  remote.lines.forEach((line, i) => {
    const index = offset + i;
    if (index < job.lines.length && (!skipIdle || line.status !== 'idle') &&
        (!onlyOwned || job.lines[index].audioJob === remote.id)) {
      job.lines[index] = { ...line, audioJob: remote.id, audioIndex: line.index ?? i };
    }
  });
}

export function restorePlaybackJob(recent, card, revision, length) {
  const job = createPlaybackJob(revision, length);
  const restored = new Map();
  let found = false;
  for (const remote of [...recent].reverse()) {
    if (remote.card !== card || typeof remote.revision !== 'string') continue;
    const suffix = remote.revision.startsWith(revision + ':') && remote.revision.slice(revision.length + 1);
    const offset = remote.revision === revision ? 0 : /^\d+$/.test(suffix || '') ? Number(suffix) : -1;
    if (offset < 0 || offset + remote.lines.length > length ||
        (remote.revision === revision && remote.lines.length !== length)) continue;
    found = true;
    mergeBatch(job, remote, offset, { skipIdle: true });
    if (remote.lines.some(remotePending)) {
      job.active = { id: remote.id, offset, lines: remote.lines };
      restored.set(remote.id, job.active);
    }
  }
  if (restored.size) job.restored = restored;
  return found ? job : null;
}
