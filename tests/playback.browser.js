// Serve this checkout on 127.0.0.1:18987, then run with Playwright CLI's
// run-code --filename=tests/playback.browser.js. All API calls are intercepted.
async (page) => {
  const origin = 'http://127.0.0.1:18987';
  const prefix = '/api/plugins/voice-hub/';
  const queueError = '\u6392\u961f\u4efb\u52a1\u8fc7\u591a\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5';
  const size = 441;
  const picked = 317;
  const text = Array.from({ length: size }, (_, i) => `[Narrator] Line ${i}`).join('\n');
  const settings = { cards: { 'card:default': { current: 'Default', sets: {
    Default: { Narrator: { provider: 'minimax', mode: 'cn', voice: 'fixture' } },
  } } } };
  const assert = (ok, message) => { if (!ok) throw Error(message); };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (fn, label) => {
    const deadline = Date.now() + 12000;
    while (!fn() && Date.now() < deadline) await sleep(25);
    assert(fn(), `Timed out: ${label}`);
  };
  const same = (actual, expected, label) => {
    assert(JSON.stringify(actual) === JSON.stringify(expected), label);
  };
  const pending = (job) => ['queued', 'running'].includes(job.status);
  const audio = (id, index) => `${prefix}jobs/${id}/audio/${index}`;
  const view = (job) => ({
    id: job.id, card: job.card, revision: job.revision,
    lines: job.segments.map((segment, index) => ({ index, status: segment ? job.status : 'idle' })),
  });
  let mock;
  const serve = (route) => {
    const request = route.request();
    const { origin: target, pathname: path } = new URL(request.url());
    if (target !== origin) return route.abort();
    if (path === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/style.css"><div id="extensions_settings2"></div>
      <div id="chat"><div class="mes" is_user="false" mesid="0"><div class="mes_block"></div></div></div>
      <script>
      window.played = [];
      window.confirmations = [];
      window.confirm = (message) => { confirmations.push(message); return true; };
      window.Audio = class extends EventTarget {
        dataset = {};
        load() {}
        pause() { clearTimeout(this.timer); }
        removeAttribute() { this.src = ''; }
        play() {
          played.push(this.src);
          this.timer = setTimeout(() => this.onended?.(), 0);
          return Promise.resolve();
        }
      };
      const listeners = new Map();
      window.emitMessage = (id) => listeners.get('received')?.(id);
      const chat = [
        { mes: ${JSON.stringify(text)} },
        { mes: '[Narrator] Later reply A' }, { mes: '[Narrator] Later reply B' }, { mes: '[Narrator] Later reply C' },
      ];
      window.SillyTavern = { getContext: () => ({
        chat, chatId: 'test-chat', eventTypes: { MESSAGE_RECEIVED: 'received' },
        eventSource: { on: (name, handler) => listeners.set(name, handler) },
        accountStorage: localStorage, getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
      }) };
      </script>
      <script type="module" src="/index.js"></script>` });
    if (!path.startsWith(prefix)) return route.continue();
    const endpoint = path.slice(prefix.length);
    if (endpoint === 'state') return route.fulfill({ json: {
      admin: false, embedded: true, profiles: { minimax: { mode: 'cn', configured: true } },
      settings: { ...settings, auto: mock.auto, progressive: true },
      cache: {}, recent: mock.jobs.slice().reverse().map(view),
    } });
    if (endpoint === 'jobs' && request.method() === 'POST') {
      const body = request.postDataJSON();
      mock.posts.push({ ...body, time: Date.now() });
      if (mock.posts.length === 1 && mock.reject === 'queue')
        return route.fulfill({ status: 400, json: { error: queueError } });
      if (mock.posts.length === 1 && mock.reject === 'transport') return route.abort('connectionreset');
      if (body.segments.length > 120) return route.fulfill({ status: 400, json: { error: 'Oversized batch' } });
      const job = { ...body, id: String(mock.jobs.length + 1), status: 'queued' };
      mock.jobs.push(job);
      mock.maxActive = Math.max(mock.maxActive, mock.jobs.filter(pending).length);
      return route.fulfill({ status: 202, json: view(job) });
    }
    const [, id, cancel] = /^jobs\/(\d+)(\/cancel)?$/.exec(endpoint) || [];
    if (id) {
      const job = mock.jobs.find((entry) => entry.id === id);
      if (!job) return route.fulfill({ status: 404 });
      if (cancel) {
        mock.cancelled.push(id);
        job.status = 'cancelled';
      } else if (pending(job)) {
        job.status = mock.hold && id === '1' ? 'running' : 'ready';
      }
      return route.fulfill({ json: view(job) });
    }
    return route.fulfill({ status: 404 });
  };

  await page.route('**/*', serve);
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.locator('#vh-panel');
  const single = panel.locator(`[data-act="single:${picked}"]`);
  const whole = panel.locator('[data-act="play"]');
  const open = async (options = {}, show = true) => {
    mock = { posts: [], jobs: [], cancelled: [], maxActive: 0, ...options };
    await page.goto(origin);
    const launch = page.locator('#chat .vh-launch');
    await launch.waitFor();
    if (show) await launch.click();
  };
  const played = () => page.evaluate(() => window.played);
  const waitPlayed = (count) => page.waitForFunction((n) => window.played.length >= n, count, { timeout: 15000 });
  const checkSingle = (post, index = picked) => {
    assert(post.revision.endsWith(`:${index}`), 'Single request lost its absolute line index');
    same(post.segments.map((segment) => segment?.text), [`Line ${index}`],
      'Single request did not contain exactly the chosen sentence');
  };

  try {
    await open();
    await single.click();
    await waitPlayed(1);
    checkSingle(mock.posts[0]);
    same(await played(), [audio('1', 0)], 'Single line used the wrong audio index');
    await single.click();
    await waitPlayed(2);
    assert(mock.posts.length === 1, 'Repeating a ready line submitted it again');

    await whole.click();
    await waitPlayed(size + 2);
    const rest = mock.jobs.slice(1);
    const expectedLines = Array.from({ length: size }, (_, i) => i).filter((i) => i !== picked);
    same(rest.flatMap((job) => job.segments.map((line) => line?.text)), expectedLines.map((i) => `Line ${i}`),
      'Whole playback did not submit the remaining sentences in order');
    assert(rest.length > 1 && mock.maxActive === 1, 'Whole playback did not use sequential batches');
    const wholeAudio = rest.flatMap((job) => job.segments.map((_, i) => audio(job.id, i)));
    wholeAudio.splice(picked, 0, audio('1', 0));
    same((await played()).slice(2), wholeAudio, 'Whole playback did not reuse and play all audio in order');

    await open({ hold: true });
    await whole.click();
    await waitFor(() => mock.jobs[0]?.status === 'running', 'held first whole-reply batch');
    await single.click();
    await sleep(800);
    mock.hold = false;
    await waitPlayed(1);
    await sleep(750);
    assert(mock.posts.length === 2, 'Single selection continued the old whole-reply schedule');
    checkSingle(mock.posts[1]);
    same(await played(), [audio('2', 0)], 'Switching to single selection played a different line');

    await open({ hold: true });
    await whole.click();
    await waitFor(() => mock.jobs[0]?.status === 'running', 'held batch containing the chosen line');
    const inside = Math.min(7, mock.jobs[0].segments.length - 1);
    await panel.locator(`[data-act="single:${inside}"]`).click();
    mock.hold = false;
    await waitPlayed(1);
    await sleep(750);
    assert(mock.posts.length === 1 && mock.cancelled.length === 0,
      'Selecting a line already in the active batch did not reuse that job');
    same(await played(), [audio('1', inside)], 'Selecting an active line played more than the chosen sentence');

    await open({ hold: true });
    await whole.click();
    await waitFor(() => mock.jobs[0]?.status === 'running', 'held batch to stop');
    await panel.locator('[data-act="stop"]').click();
    await waitFor(() => mock.jobs[0]?.status === 'cancelled', 'active batch cancellation');
    mock.hold = false;
    await sleep(750);
    same(mock.cancelled, ['1'], 'Stopping did not cancel exactly the active batch');
    assert(mock.posts.length === 1 && (await played()).length === 0,
      'Stopping the active batch started a queued continuation');

    await open({ reject: 'queue' });
    await single.click();
    await waitPlayed(1);
    assert(mock.posts.length === 2 && mock.jobs.length === 1, 'Queue rejection did not retry exactly once');
    checkSingle(mock.posts[0]);
    checkSingle(mock.posts[1]);
    assert(mock.posts[1].requestId === mock.posts[0].requestId, 'Queue retry changed the request ID');
    assert(mock.posts[1].time - mock.posts[0].time >= 150, 'Queue retry did not wait');
    same(await page.evaluate(() => window.confirmations), [], 'Queue rejection prompted for a billed retry');

    await open({ reject: 'queue' });
    await whole.click();
    await panel.locator('#vh-notice').filter({ hasText: '\u8bed\u97f3\u961f\u5217\u5fd9' }).waitFor();
    const narrowed = 2;
    assert(mock.posts[0].segments[narrowed]?.text === `Line ${narrowed}`, 'First batch did not contain the target line');
    await panel.locator(`[data-act="single:${narrowed}"]`).click();
    await waitPlayed(1);
    await sleep(1600);
    assert(mock.posts.length === 2 && mock.jobs.length === 1,
      'Selecting one line after a queue rejection restarted the old batch');
    checkSingle(mock.posts[1], narrowed);
    same(await played(), [audio('1', 0)], 'Narrowed queue submission played a different line');

    await open({ reject: 'transport' });
    await single.click();
    await waitFor(() => mock.posts.length === 1, 'failed transport attempt');
    await sleep(4200);
    assert(mock.posts.length === 1 && (await played()).length === 0, 'Transport error triggered an automatic retry');

    await open({ auto: true, hold: true }, false);
    await page.evaluate(() => window.emitMessage(0));
    await waitFor(() => mock.jobs[0]?.status === 'running', 'automatic first batch');
    await page.evaluate(() => [1, 2, 3].forEach((id) => window.emitMessage(id)));
    await sleep(950);
    assert(mock.posts.length === 1 && mock.maxActive === 1, 'Automatic generation stacked jobs');

    return 'PASS: single, cached, ordered whole-reply, interruption, active reuse, stop, queue admission and narrowing, transport and automatic playback';
  } finally {
    await page.goto('about:blank').catch(() => {});
    await page.unroute('**/*', serve);
  }
}
