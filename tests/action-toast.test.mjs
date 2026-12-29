/* UNRAIDPLUG-150 — every useAction call (Docker and VM controls) ends in one
 * snackbar that names the target and the outcome, auto-dismisses after 5s,
 * and vitals.js no longer uses window.alert.
 *
 * vitals.js is one IIFE, so the probe is appended before its final `})();`
 * to expose useAction / ToastBus. fetch and setTimeout are stubbed: the timer
 * calls are recorded so the 5s dismissal can be checked and fired by hand.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const FILE = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/js/vitals.js', import.meta.url);
const source = readFileSync(FILE, 'utf8');

function withProbe(text) {
  const end = text.lastIndexOf('})();');
  assert.ok(end >= 0, 'vitals.js must end with the IIFE close');
  return text.slice(0, end) + 'globalThis.__probe = { useAction, ToastBus };\n' + text.slice(end);
}

function load({ response, reject }) {
  const timers = [];
  const fetchCalls = [];
  const noop = () => {};
  const element = () => ({ getAttribute: () => null, textContent: '', addEventListener: noop, appendChild: noop, setAttribute: noop });
  const context = createContext({
    console,
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      createElement: element, addEventListener: noop, body: element() },
    window: { addEventListener: noop, location: { href: 'http://localhost/' }, confirm: () => true,
      matchMedia: () => ({ matches: false, addEventListener: noop }) },
    preact: { h: () => ({}), render: noop },
    preactHooks: { useState: (v) => [v, noop], useEffect: noop, useRef: (v) => ({ current: v }) },
    uPlot() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: noop, Date, Math, JSON, URLSearchParams, Intl,
    navigator: { userAgent: 'node' },
    fetch: (url, opts) => {
      fetchCalls.push({ url, body: opts && opts.body });
      if (reject) return Promise.reject(reject);
      return Promise.resolve({ json: () => Promise.resolve(response) });
    },
  });
  runInContext(withProbe(source), context);
  return { probe: context.__probe, timers, fetchCalls };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('success: a successful control action shows an ok snackbar with target and outcome', async () => {
  const { probe, timers, fetchCalls } = load({ response: { ok: true } });
  const { ToastBus, useAction } = probe;
  const emitted = [];
  ToastBus.subscribe((items) => emitted.push(items));
  const [, run] = useAction();
  run('docker_restart', 'nginx', {});
  await flush();

  assert.equal(fetchCalls.length, 1);
  assert.match(String(fetchCalls[0].url), /actions\.php/);
  const last = emitted.at(-1);
  assert.equal(last.length, 1);
  assert.equal(last[0].kind, 'ok');
  assert.equal(last[0].title, 'nginx: Restart succeeded');
  assert.equal(last[0].body, '');
  const timer = timers.find((t) => t.ms === 5000);
  assert.ok(timer, 'success snackbar must auto-dismiss after 5000 ms');
  timer.fn();
  assert.equal(emitted.at(-1).length, 0, 'auto-dismiss removes the snackbar');
});

test('success: VM actions use their own verb (Force off, Reboot)', async () => {
  const { probe } = load({ response: { ok: true } });
  const { ToastBus, useAction } = probe;
  const emitted = [];
  ToastBus.subscribe((items) => emitted.push(items));
  const [, run] = useAction();
  run('vm_force_stop', 'Win11', {});
  await flush();
  run('vm_restart', 'Win11', {});
  await flush();
  const titles = emitted.at(-1).map((t) => t.title);
  // JSON compare: arrays created inside the VM context fail deepStrictEqual across realms.
  assert.equal(JSON.stringify(titles), JSON.stringify(['Win11: Force off succeeded', 'Win11: Reboot succeeded']));
});

test('failure: a rejected JSON result shows an error snackbar with target, outcome and the server error', async () => {
  const { probe, timers } = load({ response: { ok: false, error: 'container busy' } });
  const { ToastBus, useAction } = probe;
  const emitted = [];
  ToastBus.subscribe((items) => emitted.push(items));
  const [, run] = useAction();
  run('docker_stop', 'plex', {});
  await flush();

  const toast = emitted.at(-1)[0];
  assert.equal(toast.kind, 'error');
  assert.equal(toast.title, 'plex: Stop failed');
  assert.equal(toast.body, 'container busy');
  assert.ok(timers.some((t) => t.ms === 5000), 'failure snackbar must auto-dismiss after 5000 ms');
});

test('failure: missing JSON body falls back to unknown error', async () => {
  const { probe } = load({ response: null });
  const { ToastBus, useAction } = probe;
  const emitted = [];
  ToastBus.subscribe((items) => emitted.push(items));
  const [, run] = useAction();
  run('vm_start', 'Win11', {});
  await flush();
  assert.equal(emitted.at(-1)[0].title, 'Win11: Start failed');
  assert.equal(emitted.at(-1)[0].body, 'unknown error');
});

test('failure: network error shows an error snackbar with the exception message', async () => {
  const { probe } = load({ reject: new Error('Failed to fetch') });
  const { ToastBus, useAction } = probe;
  const emitted = [];
  ToastBus.subscribe((items) => emitted.push(items));
  const [, run] = useAction();
  run('docker_start', 'sonarr', {});
  await flush();
  assert.equal(emitted.at(-1)[0].kind, 'error');
  assert.equal(emitted.at(-1)[0].title, 'sonarr: Start failed');
  assert.equal(emitted.at(-1)[0].body, 'Failed to fetch');
});

test('ToastBus default ttl is 5 seconds', () => {
  const { probe, timers } = load({ response: { ok: true } });
  probe.ToastBus.push({ kind: 'info', title: 'x' });
  assert.equal(timers.at(-1).ms, 5000);
});

test('vitals.js does not call window.alert', () => {
  assert.doesNotMatch(source, /\b(?:window\.)?alert\s*\(/, 'use ToastBus snackbars instead of alert()');
});

test('control: the probe detects an alert() reference, so the check above is not vacuous', () => {
  const planted = source.replace('var ToastBus', "window.alert('x'); var ToastBus");
  assert.match(planted, /\b(?:window\.)?alert\s*\(/);
});
