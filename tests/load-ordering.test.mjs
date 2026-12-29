/* unraid-vitals — the shipped load() in vitals.js, driven end to end (UNRAIDPLUG-166).
 *
 * vitals.js is a browser IIFE. These tests evaluate the shipped source in a vm
 * with a small hook runtime, a manual clock and controllable fetch responses,
 * then call the real App() and read its rendered output. Nothing is copied:
 * a change to load(), the sequencer, the poll guard or the timeout is seen here.
 *
 * Covered: polls skipped while a slow request is in flight; a hung request
 * ends as a normal error and polling resumes; Retrying clears when the clicked
 * request finishes; out-of-order results; a poll around a forced refresh.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const FILE = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/js/vitals.js', import.meta.url);
const POLL_MS = 10000;        // default ui_refresh_seconds
const TIMEOUT_MS = 180000;    // REQUEST_TIMEOUT_MS in vitals.js

// Expose the real App() before the IIFE closes. Nothing else in the file changes.
function instrumented() {
  const text = readFileSync(FILE, 'utf8');
  const end = text.lastIndexOf('})();');
  assert.ok(end >= 0, 'vitals.js must end with the IIFE close');
  return text.slice(0, end) + 'globalThis.__vitalsApp = App;\n' + text.slice(end);
}

function makeHarness() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const requests = [];           // data/refresh requests, in issue order
  const noop = () => {};

  const clock = {
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: now + ms, fn, every: null }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval(id) { timers.delete(id); },
  };

  const document = {
    visibilityState: 'visible',
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    createElement: () => ({ style: {}, setAttribute: noop, addEventListener: noop }),
    body: { appendChild: noop },
  };

  const window = {
    addEventListener: noop,
    removeEventListener: noop,
    location: { href: 'http://localhost/', hash: '', pathname: '/', search: '' },
    history: { replaceState: noop },
    matchMedia: () => ({ matches: false, addEventListener: noop }),
  };

  const fetch = (url, opts = {}) => new Promise((resolve, reject) => {
    if (!/action=(data|refresh)/.test(url)) return; // other endpoints never answer here
    const req = { url, forced: /action=refresh/.test(url), resolve, reject, aborted: false };
    if (opts.signal) {
      opts.signal.addEventListener('abort', () => { req.aborted = true; reject({ name: 'AbortError', message: 'aborted' }); });
    }
    requests.push(req);
  });

  const ctx = createContext({
    console,
    document,
    window,
    preact: { h: (type, props, ...children) => ({ type, props: props || {}, children }), render: noop },
    preactHooks: null, // replaced below
    uPlot: function () {},
    localStorage: { getItem: () => null, setItem: noop },
    navigator: { userAgent: 'node' },
    AbortController,
    fetch,
    Date, Math, JSON, URLSearchParams, Intl, Object, Array, String, Number, Error, TypeError, Promise,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
  });

  // Hook runtime: state lives in slots keyed by call order, effects run after
  // each render when their deps change. Setters do not re-render by themselves;
  // the harness calls render() after every step, as a re-render would.
  const slots = [];
  let idx = 0;
  let effects = [];
  const same = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
  ctx.preactHooks = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { v: typeof init === 'function' ? init() : init };
      const s = slots[i];
      return [s.v, (nv) => { s.v = typeof nv === 'function' ? nv(s.v) : nv; }];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { v: { current: init } };
      return slots[i].v;
    },
    useMemo(fn) { idx++; return fn(); },
    useCallback(fn) { idx++; return fn; },
    useEffect(fn, deps) {
      const i = idx++;
      const prev = slots[i];
      if (!prev || same(deps, prev.deps)) {
        effects.push(() => {
          if (prev && prev.cleanup) prev.cleanup();
          slots[i] = { deps, cleanup: fn() };
        });
      } else {
        slots[i] = prev;
      }
    },
  };
  ctx.preactHooks.useLayoutEffect = ctx.preactHooks.useEffect;

  runInContext(instrumented(), ctx, { filename: 'vitals.js' });
  const App = runInContext('globalThis.__vitalsApp', ctx);
  assert.equal(typeof App, 'function', 'App() must be reachable from the shipped source');

  let tree = null;
  const render = () => {
    idx = 0;
    effects = [];
    tree = App();
    const pending = effects;
    effects = [];
    pending.forEach((run) => run());
    return tree;
  };

  // Advance the fake clock, firing timers in due order.
  const advance = (ms) => {
    const target = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      now = next.t.at;
      if (next.t.every) next.t.at += next.t.every; else timers.delete(next.id);
      next.t.fn();
    }
    now = target;
  };

  const flush = () => new Promise((r) => setImmediate(r));

  const reply = (req, status, body) => {
    const ok = status >= 200 && status < 300;
    req.resolve({ ok, status, text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)) });
  };
  const okBody = (tag) => ({ ok: true, data: { time: Math.floor(Date.now() / 1000), tag, system: { name: 'Tower', version: '7.2' } } });

  return {
    render, advance, flush, reply, okBody, requests,
    get now() { return now; },
  };
}

/* Walk the rendered tree. */
function walk(node, visit) {
  if (node == null || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const n of node) { const f = walk(n, visit); if (f) return f; } return null; }
  if (visit(node)) return node;
  return walk(node.children, visit) || walk(node.props && node.props.children, visit);
}
const findNode = (tree, pred) => walk(tree, pred);
const textOf = (node) => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
};
function state(tree) {
  const body = findNode(tree, (n) => n.props && 'aria-busy' in n.props);
  const dash = findNode(tree, (n) => n.props && 'd' in n.props && 'pts' in n.props);
  const refresh = findNode(tree, (n) => n.props && n.props['aria-label'] === 'Refresh now' || (n.props && n.props['aria-label'] === 'Refreshing…'));
  const panel = findNode(tree, (n) => n.props && n.props.class === 'v-panel v-load-error');
  const banner = findNode(tree, (n) => n.props && n.props.class === 'v-stale-banner' && /Refresh failed/.test(textOf(n)));
  const retryBtn = (node) => node && findNode(node, (n) => n.type === 'button' && /Retry/.test(textOf(n)));
  return {
    busy: body.props['aria-busy'] === 'true',
    tag: dash ? (dash.props.d && dash.props.d.tag) || null : null,
    panel: panel ? textOf(panel) : null,
    banner: banner ? textOf(banner) : null,
    retryLabel: retryBtn(panel) ? textOf(retryBtn(panel)) : (retryBtn(banner) ? textOf(retryBtn(banner)) : null),
    refreshDisabled: refresh.props.disabled === true,
    clickRetry: () => { const b = retryBtn(panel) || retryBtn(banner); assert.ok(b, 'a Retry button is shown'); b.props.onClick(); },
    clickRefresh: () => { assert.ok(refresh, 'header Refresh button rendered'); refresh.props.onClick(); },
  };
}

test('slow responses longer than the poll interval: polls are skipped, status settles', async () => {
  const h = makeHarness();
  let t = h.render();
  assert.equal(h.requests.length, 1, 'mount issues one data load');
  h.advance(POLL_MS * 3);          // three poll ticks land while the first load is still out
  assert.equal(h.requests.length, 1, 'no poll is stacked behind a request in flight');
  h.advance(POLL_MS * 2);          // 50 s in: still slow
  h.reply(h.requests[0], 200, h.okBody('first'));
  await h.flush();
  t = h.render();
  let s = state(t);
  assert.equal(s.busy, false, 'status leaves busy once the response lands');
  assert.equal(s.tag, 'first');
  h.advance(POLL_MS);              // next poll is allowed now
  assert.equal(h.requests.length, 2, 'the next poll starts once nothing is in flight');
  h.reply(h.requests[1], 500, { ok: false, error: 'collector busy' });
  await h.flush();
  s = state(h.render());
  assert.equal(s.busy, false);
  assert.match(s.banner, /HTTP 500: collector busy\./, 'the failed poll shows the Refresh failed banner');
});

test('slow failures repeated across polls do not leave the status at busy', async () => {
  const h = makeHarness();
  h.render();
  for (let i = 0; i < 20; i++) {
    h.advance(POLL_MS);            // each tick is skipped while the previous one is out
    const req = h.requests[h.requests.length - 1];
    h.advance(POLL_MS * 2);        // response takes 30 s, longer than the interval
    h.reply(req, 503, { ok: false, error: 'busy' });
    await h.flush();
    h.render();
  }
  const s = state(h.render());
  assert.equal(s.busy, false, 'status is not stuck at busy after slow failures');
  assert.match(s.panel || '', /HTTP 503: busy\./, 'the first-load panel shows the failure');
});

test('a hung request ends as a normal error and polling resumes', async () => {
  const h = makeHarness();
  h.render();
  h.advance(TIMEOUT_MS - 1);
  assert.equal(state(h.render()).busy, true, 'still in flight just before the timeout');
  h.advance(1);                    // timeout fires; the poll tick at the same instant is allowed again
  await h.flush();
  let s = state(h.render());
  assert.match(s.panel || '', /Network error: no response after 180 s \(no HTTP status\)\./, 'shown as a normal error');
  assert.equal(h.requests[0].aborted, true, 'the hung fetch is aborted');
  assert.equal(h.requests.length, 2, 'polling resumes right after the timeout');
  h.reply(h.requests[1], 200, h.okBody('recovered'));
  await h.flush();
  s = state(h.render());
  assert.equal(s.busy, false, 'status is not stuck at busy after recovery');
  assert.equal(s.panel, null, 'a later success clears the error panel');
  assert.equal(s.tag, 'recovered');
});

test('a late answer from a request that already timed out is ignored', async () => {
  const h = makeHarness();
  h.render();
  h.advance(TIMEOUT_MS);
  await h.flush();
  h.reply(h.requests[0], 200, h.okBody('too-late'));
  await h.flush();
  const s = state(h.render());
  assert.equal(s.tag, null, 'the timed-out response is not applied');
  assert.match(s.panel || '', /no response after 180 s/);
});

test('Retrying shows only while the clicked request is in flight, then clears', async () => {
  const h = makeHarness();
  h.render();
  h.reply(h.requests[0], 200, h.okBody('first'));
  await h.flush();
  h.render();
  h.advance(POLL_MS);                              // poll fails -> banner with Retry
  h.reply(h.requests[1], 503, { ok: false, error: 'collector busy' });
  await h.flush();
  let s = state(h.render());
  assert.equal(s.retryLabel, 'Retry');
  s.clickRetry();                                  // user click on the banner
  await h.flush();
  s = state(h.render());
  assert.equal(s.retryLabel, 'Retrying…', 'Retrying shows while the click is in flight');
  h.reply(h.requests[2], 200, h.okBody('second'));
  await h.flush();
  s = state(h.render());
  assert.equal(s.retryLabel, null, 'the banner goes away once the clicked request succeeds');
  assert.equal(s.tag, 'second');
  assert.equal(s.busy, false);
});

test('a click during the initial load overlaps it; the older result cannot undo the newer one', async () => {
  const h = makeHarness();
  h.render();                                      // initial data load (id 1), in flight
  state(h.render()).clickRefresh();                // forced refresh (id 2) overlaps it
  await h.flush();
  assert.equal(h.requests[1].forced, true);
  h.reply(h.requests[1], 503, { ok: false, error: 'collector busy' });
  await h.flush();
  let s = state(h.render());
  assert.match(s.panel || '', /HTTP 503: collector busy\./, 'the forced failure is shown');
  assert.equal(s.retryLabel, 'Retry', 'Retrying clears when the clicked request finishes');
  assert.equal(s.busy, true, 'the initial load is still in flight');
  h.reply(h.requests[0], 200, h.okBody('initial'));  // older success lands last
  await h.flush();
  s = state(h.render());
  assert.match(s.panel || '', /HTTP 503: collector busy\./, 'the newer forced failure is not dropped');
  assert.equal(s.tag, null, 'the older payload is not restored');
  assert.equal(s.busy, false);
});

test('polls around a forced refresh: none starts while it is out, and a late poll cannot overwrite it', async () => {
  const h = makeHarness();
  h.render();
  h.reply(h.requests[0], 200, h.okBody('old'));
  await h.flush();
  h.render();
  state(h.render()).clickRefresh();                // forced refresh (id 2)
  await h.flush();
  assert.equal(h.requests[1].forced, true);
  h.advance(POLL_MS * 3);
  assert.equal(h.requests.length, 2, 'no poll starts while the forced refresh is in flight');
  h.reply(h.requests[1], 200, h.okBody('fresh'));
  await h.flush();
  assert.equal(state(h.render()).tag, 'fresh');
  h.advance(POLL_MS);
  assert.equal(h.requests.length, 3, 'polling resumes after the forced refresh');
});

test('a forced refresh that hangs ends as a normal error and polling resumes', async () => {
  const h = makeHarness();
  h.render();
  h.reply(h.requests[0], 200, h.okBody('old'));
  await h.flush();
  h.render();
  state(h.render()).clickRefresh();
  await h.flush();
  assert.equal(h.requests[1].forced, true);
  h.advance(TIMEOUT_MS);
  await h.flush();
  const s = state(h.render());
  assert.match(s.banner || '', /no response after 180 s/, 'the hung forced refresh shows the banner');
  assert.equal(s.busy, false);
  assert.equal(s.tag, 'old', 'the last good sample stays on screen');
  h.advance(POLL_MS);
  assert.equal(h.requests.length, 3, 'polling resumes after a hung forced refresh');
});
