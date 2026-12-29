/* unraid-vitals — stale-data banner shows the sample clock time (UNRAIDPLUG-165).
 *
 * The banner used to say only "Last sample 3h ago", which hides WHEN the last
 * good sample was taken. It now also prints the local clock time of that
 * sample, e.g. "Last sample at 14:05 (3h ago) — collector is not keeping up."
 *
 * vitals.js is a browser IIFE, so these tests pull the shipped ts() helper
 * out of the tracked source and run it, and check the banner's JSX-like
 * composition in App.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/js/vitals.js', import.meta.url);
const src = readFileSync(SRC, 'utf8');

/** The shipped ts(t): unix seconds -> local HH:MM. */
function shippedTs() {
  const m = src.match(/function ts\(t\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'vitals.js no longer defines ts(t)');
  return new Function(`${m[0]}; return ts;`)();
}

test('ts() renders the local clock time as HH:MM, zero-padded', () => {
  const ts = shippedTs();
  const t = Math.floor(new Date(2026, 11, 29, 4, 5, 9).getTime() / 1000);
  assert.equal(ts(t), '04:05');
  const t2 = Math.floor(new Date(2026, 11, 29, 23, 59, 0).getTime() / 1000);
  assert.equal(ts(t2), '23:59');
});

test('the stale banner shows the sample clock time next to the relative age', () => {
  assert.match(src, /'Last sample at ' \+ ts\(d\.time\) \+ ' \(' \+ ageLabel\(d\.time\) \+ '\) \u2014 collector is not keeping up\.'/,
    'banner must read: Last sample at HH:MM (Nh ago) — collector is not keeping up.');
});

test('the banner is still gated on a genuinely stale sample', () => {
  assert.match(src, /var stale = !!d && !!d\.time && intervalMin !== null && age\(d\.time\) > 3 \* intervalMin \* 60;/);
  assert.match(src, /d && stale \? h\('div', \{ class: 'v-stale-banner', role: 'status' \}/);
});
