export const directBatchLimit = 200;
const bridgeBatchLimit = 120;
// Leave room for the request ID, card, revision and JSON envelope.
const bridgeSegmentBytes = 100000;
const encoder = new TextEncoder();

export function splitBatches(segments, offset, direct) {
  const batches = [];
  let start = 0, bytes = 2;
  for (const [i, segment] of segments.entries()) {
    const size = direct ? 0 : encoder.encode(JSON.stringify(segment)).length + 1;
    if (i > start && (i - start >= (direct ? directBatchLimit : bridgeBatchLimit) || bytes + size > bridgeSegmentBytes)) {
      batches.push({ offset: offset + start, segments: segments.slice(start, i) });
      start = i;
      bytes = 2;
    }
    bytes += size;
  }
  if (start < segments.length) batches.push({ offset: offset + start, segments: segments.slice(start) });
  return batches;
}

export const remotePending = (line) => line.status === 'queued' || line.status === 'running';
export const linePending = (line) => line.status === 'waiting' || remotePending(line);

export function createPlaybackJob(revision, length) {
  return { revision, lines: Array.from({ length }, () => ({ status: 'idle' })), batches: [], active: null };
}

export function mergeBatch(job, remote, offset) {
  remote.lines.forEach((line, i) => {
    if (offset + i < job.lines.length) {
      job.lines[offset + i] = { ...line, audioJob: remote.id, audioIndex: line.index ?? i };
    }
  });
}

export function restorePlaybackJob(recent, card, revision, length) {
  const job = createPlaybackJob(revision, length);
  let found = false;
  for (const remote of [...recent].reverse()) {
    if (remote.card !== card || typeof remote.revision !== 'string') continue;
    const suffix = remote.revision.startsWith(revision + ':') && remote.revision.slice(revision.length + 1);
    const offset = remote.revision === revision ? 0 : /^\d+$/.test(suffix || '') ? Number(suffix) : -1;
    if (offset < 0 || offset + remote.lines.length > length ||
        (remote.revision === revision && remote.lines.length !== length)) continue;
    found = true;
    mergeBatch(job, remote, offset);
    if (remote.lines.some(remotePending)) job.active = { id: remote.id, offset, lines: remote.lines };
  }
  return found ? job : null;
}
