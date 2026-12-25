const storageKey = 'st-text-generation-monitor-v1';
const labels = {
  start: '开始记录',
  generation: '开始生成',
  token: '收到流式文字',
  stopped: '生成停止事件',
  ended: '生成结束事件',
  received: '消息事件',
  hidden: '切到后台',
  visible: '回到前台',
  online: '浏览器上线',
  offline: '浏览器离线',
  pageshow: '页面恢复',
  pagehide: '页面离开',
  load: '扩展载入',
  mark: '手动标记',
};
function restore() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey));
    if (saved && Array.isArray(saved.rows))
      return {
        active: saved.active === true,
        rows: saved.rows
          .filter((r) => r && Number.isFinite(r.at) && Object.hasOwn(labels, r.type))
          .slice(-300),
      };
  } catch {
    /* An unavailable store does not prevent recording in memory. */
  }
  return { active: false, rows: [] };
}
const data = restore();
const dialog = document.createElement('dialog');
dialog.id = 'tgm-panel';
dialog.setAttribute('aria-labelledby', 'tgm-title');
dialog.innerHTML = `<header><h2 id="tgm-title"><i class="fa-solid fa-chart-line" aria-hidden="true"></i> 文字生成监控</h2>
  <button type="button" data-tgm="close" aria-label="关闭" title="关闭"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></header>
  <div class="tgm-tools">
    <label><input type="checkbox" id="tgm-active"> 记录事件</label>
    <button type="button" data-tgm="mark" aria-label="添加时间标记" title="添加时间标记"><i class="fa-solid fa-flag" aria-hidden="true"></i></button>
    <button type="button" data-tgm="download" aria-label="导出日志" title="导出日志"><i class="fa-solid fa-download" aria-hidden="true"></i></button>
    <button type="button" data-tgm="clear" aria-label="清空日志" title="清空日志"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
  </div>
  <div class="tgm-summary"><span id="tgm-status" role="status"></span><span>UTC</span></div>
  <ol id="tgm-rows"></ol><p id="tgm-empty">暂无记录</p>`;
document.body.append(dialog);
const $ = (selector) => dialog.querySelector(selector);
const time = (at) => new Date(at).toISOString().slice(11, 23);
function render() {
  $('#tgm-active').checked = data.active;
  $('#tgm-status').textContent = `${data.active ? '记录中' : '已关闭'} · ${data.rows.length} 条`;
  $('[data-tgm=mark]').disabled = !data.active;
  for (const action of ['download', 'clear']) $(`[data-tgm=${action}]`).disabled = !data.rows.length;
  $('#tgm-empty').hidden = !!data.rows.length;
  $('#tgm-rows').replaceChildren(
    ...data.rows
      .slice()
      .reverse()
      .map((row) => {
        const li = document.createElement('li');
        const clock = document.createElement('time');
        clock.dateTime = new Date(row.at).toISOString();
        clock.textContent = time(row.at);
        li.append(clock, document.createTextNode(labels[row.type]));
        if (Number.isFinite(row.away)) {
          const gap = document.createElement('small');
          gap.textContent = `${(row.away / 1000).toFixed(1)} 秒`;
          li.append(gap);
        }
        return li;
      }),
  );
}
function persist() {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(data));
  } catch {
    /* Continue in memory. */
  }
}
function record(type, at = Date.now()) {
  if (!data.active) return;
  const row = { type, at };
  const previous = data.rows.findLast((r) => r.type === 'hidden' || r.type === 'visible');
  if (type === 'visible' && previous?.type === 'hidden') row.away = Math.max(0, at - previous.at);
  data.rows.push(row);
  data.rows = data.rows.slice(-300);
  persist();
  if (dialog.open) render();
}
$('#tgm-active').addEventListener('change', (e) => {
  data.active = e.target.checked;
  if (data.active) record('start');
  else {
    persist();
    render();
  }
});
dialog.addEventListener('click', (e) => {
  const action = e.target.closest('[data-tgm]')?.dataset.tgm;
  if (action === 'close') dialog.close();
  if (action === 'clear') {
    data.rows = [];
    persist();
    render();
  }
  if (action === 'mark') record('mark');
  if (action === 'download') {
    const text = data.rows
      .map(
        (r) =>
          `${new Date(r.at).toISOString()}\t${labels[r.type]}${Number.isFinite(r.away) ? `\t${r.away} ms` : ''}`,
      )
      .join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'text-generation-monitor.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
});
const context = window.SillyTavern.getContext();
const events = context.eventTypes;
let lastToken = 0;
for (const [event, label] of Object.entries({
  GENERATION_STARTED: 'generation',
  GENERATION_STOPPED: 'stopped',
  GENERATION_ENDED: 'ended',
  MESSAGE_RECEIVED: 'received',
})) {
  if (!events[event]) continue;
  context.eventSource.on(events[event], () => {
    if (label === 'generation') lastToken = 0;
    record(label);
  });
}
if (events.STREAM_TOKEN_RECEIVED)
  context.eventSource.on(events.STREAM_TOKEN_RECEIVED, () => {
    const now = Date.now();
    if (now - lastToken < 1000) return;
    lastToken = now;
    record('token', now);
  });
document.addEventListener('visibilitychange', () => record(document.hidden ? 'hidden' : 'visible'));
for (const event of ['online', 'offline', 'pageshow', 'pagehide'])
  window.addEventListener(event, () => record(event));
const launch = document.createElement('button');
launch.type = 'button';
launch.id = 'tgm-open';
launch.className = 'menu_button menu_button_icon wide100p';
launch.innerHTML = '<i class="fa-solid fa-chart-line" aria-hidden="true"></i> 文字生成监控';
launch.addEventListener('click', () => {
  render();
  dialog.showModal();
});
document.querySelector('#extensions_settings2')?.prepend(launch);
record('load');
