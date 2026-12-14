// Lifecycle tests for poll/changed/visibility handling with mocked browser APIs.
const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../web/monitor.js'), 'utf8').replace(/^import .*;$/gm, '');

function makeEl(tag) {
  return {
    tag,
    style: { setProperty(k, v) { this[k] = v; } },
    children: [], hidden: false, title: '', textContent: '',
    parentElement: null, isConnected: true,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) force = !this._set.has(c);
        if (force) this._set.add(c); else this._set.delete(c);
        return force;
      },
      contains(c) { return this._set.has(c); },
    },
    append(...nodes) { for (const n of nodes) { this.children.push(n); n.parentElement = this; } },
    addEventListener(type, fn) { (this._handlers ??= {})[type] = fn; },
    setAttribute() {}, setPointerCapture() {}, releasePointerCapture() {},
    getBoundingClientRect() { return { x: 0, y: 0 }; },
  };
}

const document_ = {
  hidden: false,
  head: makeEl('head'),
  body: makeEl('body'),
  createElement: (tag) => makeEl(tag),
  getElementById: () => null,
  addEventListener(type, fn) { (this._handlers ??= {})[type] = fn; },
};

let fetched = [];
const api = {
  fetchApi(url, opts) {
    const entry = { url, opts };
    fetched.push(entry);
    return new Promise((resolve, reject) => {
      entry.resolve = resolve; entry.reject = reject;
      if (opts && opts.signal) {
        opts.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }
    });
  },
};

const settingsStore = new Map();
const settingCalls = [];
const app = {
  registerExtension(ext) { app._extension = ext; },
  ui: {
    settings: {
      addSetting(s) { settingCalls.push(s); settingsStore.set(s.id, s.defaultValue); },
      getSettingValue(id, fallback) { return settingsStore.has(id) ? settingsStore.get(id) : fallback; },
      setSettingValue(id, value) { settingsStore.set(id, value); },
    },
  },
};

let timers = [];
let timerId = 0;
let now = 0;
const context = vm.createContext({
  app, api, document: document_, console,
  performance: { now: () => now },
  setTimeout: (fn, delay) => { const id = ++timerId; timers.push({ id, fn, at: now + (delay || 0) }); return id; },
  clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
  setInterval: (fn) => { const id = ++timerId; timers.push({ id, fn, at: Infinity }); return id; },
  clearInterval: (id) => { timers = timers.filter((t) => t.id !== id); },
  AbortController,
  localStorage: { getItem: () => null, setItem() {} },
  window: { addEventListener() {} },
  innerWidth: 1280, innerHeight: 800,
  location: { reload() {} },
});

const read = (expr) => vm.runInContext(expr, context);
vm.runInContext(source, context);
app._extension.setup();
timers = []; // drop the poll scheduled by the initial changed(); tests drive polls manually

const gpuData = [{ index: 0, name: 'NVIDIA GeForce RTX 3090', utilization: 33, temperature: 61, percent: 40, used: 8, total: 24 }];

async function doPoll() {
  read('nextDue=0;'); // bypass the cadence guard so the test controls every fetch
  return vm.runInContext('poll()', context);
}

(async () => {
  now = 1000; // keep fake-clock timestamps positive (lastSuccess/lastAttempt guards)
  // 1. Successful poll renders every enabled card and clears the error state.
  let p = doPoll();
  fetched[0].resolve({ ok: true, json: async () => ({
    cpu: 42, ram: { percent: 50, used: 32, total: 64 },
    gpus: gpuData, gpu_available: true, errors: {}, disk: null, mounts: ['/'],
  }) });
  await p;
  assert.equal(read("cards.get('cpu').value.textContent"), '42%');
  assert.equal(read("cards.get('ram').value.textContent"), '50%');
  assert.equal(read("cards.get('gpu:0').value.textContent"), '33%');
  assert.equal(read("cards.get('vram:0').value.textContent"), '40%');
  assert.equal(read("cards.get('temp:0').value.textContent"), '61\u00b0C');
  assert.equal(read('root.title'), 'Live hardware readings');
  assert.ok(read('lastSuccess') > 0);
  assert.ok(fetched[0].url.includes('interval=1'));

  // 2. Per-GPU setting toggle hides/shows just that GPU's card.
  const gpuSetting = settingCalls.find((s) => s.id === 'MagikRessourcesMonitor.GPU0');
  assert.ok(gpuSetting, 'per-GPU setting was registered');
  gpuSetting.onChange(false);
  assert.equal(read("cards.get('gpu:0').node.hidden"), true);
  assert.equal(read("cards.get('vram:0').node.hidden"), false);
  gpuSetting.onChange(true);
  assert.equal(read("cards.get('gpu:0').node.hidden"), false);

  // 3. Failed poll invalidates every card and reports the disconnect.
  p = doPoll();
  fetched[1].resolve({ ok: false, json: async () => ({ error: 'Hardware sampling failed' }) });
  await p;
  assert.equal(read("cards.get('cpu').value.textContent"), '\u2014');
  assert.ok(read("cards.get('cpu').node.classList.contains('unavailable')"));
  assert.equal(read('root.title'), 'Disconnected \u00b7 Hardware sampling failed');

  // 4. A removed/unmounted disk clears the Mount setting instead of blocking everything.
  read("values.Disk=true; values.Mount='/gone';");
  p = doPoll();
  assert.ok(fetched[2].url.includes('disk=%2Fgone'));
  fetched[2].resolve({ ok: false, json: async () => ({ error: 'disk must be one of the available mount points' }) });
  await p;
  assert.equal(read("values.Mount"), '');
  assert.equal(settingsStore.get('MagikRessourcesMonitor.Mount'), '');

  // 5. Pausing (Interval=0) stops fetching and invalidates; changed() re-syncs the panel.
  read('values.Interval=0; changed();');
  const countBeforePause = fetched.length;
  await doPoll();
  assert.equal(fetched.length, countBeforePause, 'paused monitor must not fetch');
  assert.equal(read("cards.get('cpu').value.textContent"), '\u2014');
  assert.equal(read("cards.get('cpu').node.title"), 'Monitoring paused');
  read('values.Interval=1;');

  // 6. A hidden tab aborts any in-flight request; becoming visible reschedules polling.
  p = doPoll();
  assert.equal(fetched.length, countBeforePause + 1, 'one request in flight');
  const inflight = fetched[fetched.length - 1];
  document_.hidden = true;
  document_._handlers['visibilitychange']();
  assert.ok(inflight.opts.signal.aborted, 'hiding the tab aborts the in-flight request');
  await p; // catch path runs while hidden; no title change expected
  document_.hidden = false;
  document_._handlers['visibilitychange']();
  assert.equal(read('nextDue'), 0);
  assert.ok(timers.length > 0, 'becoming visible reschedules a poll');

  // 7. While hidden, poll() is a no-op even if invoked directly.
  document_.hidden = true;
  await doPoll();
  assert.equal(fetched.length, countBeforePause + 1, 'hidden tab must not fetch');
  document_.hidden = false;

  console.log('Frontend lifecycle checks passed: render, per-GPU toggles, failure invalidation, unmount recovery, pause, visibility abort/reschedule.');
})().catch((err) => { console.error(err); process.exit(1); });