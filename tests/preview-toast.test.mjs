/* Content previews (knowledge-base entry, timeline event) stay until the user
 * closes them; repeated previews of the same kind replace each other instead of
 * stacking. Action snackbars from useAction keep their 5 s auto-dismiss.
 *
 * vitals.js is one IIFE; the probe is appended before its final `})();` to
 * expose ToastBus, useAction and the preview helpers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const FILE = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/js/vitals.js', import.meta.url);
const source = readFileSync(FILE, 'utf8');

function load() {
  const timers = [];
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
    fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true }) }),
  });
  const end = source.lastIndexOf('})();');
  assert.ok(end >= 0, 'vitals.js must end with the IIFE close');
  const probed = source.slice(0, end) +
    'globalThis.__probe = { ToastBus, useAction, showDocToast, showEventToast };\n' + source.slice(end);
  runInContext(probed, context);
  return { probe: context.__probe, timers };
}

function watch(ToastBus) {
  const seen = [];
  ToastBus.subscribe((items) => seen.push(items));
  return seen;
}

test('doc preview has no auto-dismiss timer and stays until closed', () => {
  const { probe, timers } = load();
  const seen = watch(probe.ToastBus);
  probe.showDocToast({ title: 'Runbook', content: 'Step one' });
  assert.equal(seen.at(-1).length, 1);
  assert.equal(seen.at(-1)[0].ttl, 0);
  assert.equal(timers.filter((t) => t.ms === 5000).length, 0, 'preview must not arm a 5 s timer');
  assert.equal(timers.length, 0, 'ttl 0 arms no timer at all');
  probe.ToastBus.dismiss(seen.at(-1)[0]);
  assert.equal(seen.at(-1).length, 0, 'the close button removes the preview');
});

test('repeated doc previews replace the previous one instead of stacking', () => {
  const { probe } = load();
  const seen = watch(probe.ToastBus);
  for (let i = 0; i < 25; i++) probe.showDocToast({ title: 'Entry ' + i, content: 'body ' + i });
  const items = seen.at(-1);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Entry 24');
});

test('event previews replace each other and do not evict doc previews', () => {
  const { probe } = load();
  const seen = watch(probe.ToastBus);
  probe.showDocToast({ title: 'Runbook', content: 'x' });
  for (let i = 0; i < 10; i++) probe.showEventToast({ label: 'Event ' + i, t: 1700000000 + i });
  const items = seen.at(-1);
  assert.equal(items.length, 2, 'one doc preview plus one event preview');
  assert.deepEqual(Array.from(items, (x) => x.key).sort(), ['preview:doc', 'preview:event']);
  assert.equal(items.find((x) => x.key === 'preview:event').title, 'Event 9');
});

test('keyless toasts (action results) still stack and keep the 5 s dismiss', () => {
  const { probe, timers } = load();
  const seen = watch(probe.ToastBus);
  probe.ToastBus.push({ kind: 'ok', title: 'a: Start succeeded' });
  probe.ToastBus.push({ kind: 'ok', title: 'a: Start succeeded' });
  assert.equal(seen.at(-1).length, 2, 'unkeyed snackbars are not replaced');
  assert.equal(timers.filter((t) => t.ms === 5000).length, 2, 'each arms the 5 s dismiss');
});

test('a replaced preview cannot be revived by its old reference', () => {
  const { probe } = load();
  const seen = watch(probe.ToastBus);
  probe.showDocToast({ title: 'First', content: 'x' });
  const first = seen.at(-1)[0];
  probe.showDocToast({ title: 'Second', content: 'y' });
  probe.ToastBus.dismiss(first);
  assert.equal(seen.at(-1).length, 1);
  assert.equal(seen.at(-1)[0].title, 'Second');
});
