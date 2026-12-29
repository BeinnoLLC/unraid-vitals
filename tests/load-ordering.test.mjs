/* unraid-vitals — data loads apply in request order (UNRAIDPLUG-166 review).
 *
 * load() can have two requests in flight (a background poll and a user
 * refresh). Before this fix, whichever response arrived last won:
 *   - an older failure after a newer success showed a false "Refresh failed"
 *     banner over good data;
 *   - an older success after a newer failure cleared the banner and put the
 *     older payload back on screen.
 * Each request now takes a number; a result is applied only when its number
 * is newer than the newest applied one. The newest started request need not
 * be the one that settles last.
 *
 * vitals.js is a browser IIFE, so loadSequencer() is pulled out of the tracked
 * source and run. The apply step below mirrors the settle() branch in load()
 * and is pinned to the source by the last test.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/js/vitals.js', import.meta.url);
const src = readFileSync(SRC, 'utf8');

function shippedLoadSequencer() {
  const m = src.match(/function loadSequencer\(\) \{[\s\S]*?\n\}\n/);
  assert.ok(m, 'vitals.js no longer defines loadSequencer()');
  return new Function(`${m[0]}; return loadSequencer;`)();
}

/* Banner model: the state load() keeps, driven by settle() outcomes. */
function screen() {
  const seq = shippedLoadSequencer()();
  const state = { payload: null, errored: false, loadErr: null, status: 'loading' };
  const starts = [];
  return {
    seq, state,
    start() { const id = seq.begin(); starts.push(id); return id; },
    settle(id, ok, payload, reason) {
      if (seq.settle(id, ok ? 'ok' : 'error')) {
        if (ok) { state.payload = payload; state.errored = false; state.loadErr = null; }
        else { state.errored = true; state.loadErr = reason; }
      }
      if (seq.idle()) state.status = seq.outcome;
    },
  };
}

test('older failure arriving after a newer success does not show the banner', () => {
  const s = screen();
  const a = s.start();            // poll, older
  const b = s.start();            // user refresh, newer
  s.settle(b, true, 'fresh', null);
  s.settle(a, false, null, 'HTTP 500: stale error');
  assert.equal(s.state.payload, 'fresh', 'newer data stays on screen');
  assert.equal(s.state.errored, false, 'no Refresh failed banner for a superseded failure');
  assert.equal(s.state.loadErr, null);
  assert.equal(s.state.status, 'ok');
});

test('older success arriving after a newer failure does not clear the banner or restore old data', () => {
  const s = screen();
  const a = s.start();            // poll, older
  const b = s.start();            // user refresh, newer
  s.settle(a, true, 'old', null); // older success lands first: applied (newest so far)
  s.settle(b, false, null, 'HTTP 503: collector busy');
  assert.equal(s.state.errored, true);
  assert.equal(s.state.loadErr, 'HTTP 503: collector busy');
  assert.equal(s.state.payload, 'old');
});

test('a late older success after a newer failure is dropped, banner stays', () => {
  const s = screen();
  const a = s.start();
  const b = s.start();
  s.settle(b, false, null, 'HTTP 503: collector busy');
  s.settle(a, true, 'old', null); // arrives last, older than the applied failure
  assert.equal(s.state.errored, true, 'banner must not be cleared by an older success');
  assert.equal(s.state.loadErr, 'HTTP 503: collector busy');
  assert.equal(s.state.payload, null, 'older payload must not be restored');
  assert.equal(s.state.status, 'error');
});

test('the newest started request need not be the last to settle', () => {
  const seq = shippedLoadSequencer()();
  const a = seq.begin();
  const b = seq.begin();
  assert.equal(seq.settle(a, 'ok'), true, 'an older result is applied while the newer one is still in flight');
  assert.equal(seq.idle(), false);
  assert.equal(seq.settle(b, 'error'), true, 'the newer result still applies after it');
  assert.equal(seq.outcome, 'error');
  assert.equal(seq.idle(), true);
});

test('status reflects the applied result once nothing is in flight', () => {
  const s = screen();
  const a = s.start();
  const b = s.start();
  s.settle(b, true, 'fresh', null);
  assert.equal(s.seq.idle(), false, 'poll a is still in flight');
  s.settle(a, false, null, 'late');
  assert.equal(s.seq.idle(), true);
  assert.equal(s.state.status, 'ok', 'a superseded failure does not set status to error');
});

test('load() gates every apply on the sequencer and mirrors this model', () => {
  const m = src.match(/var settle = function \(ok, reason, body\) \{[\s\S]*?\n    \};/);
  assert.ok(m, 'load() must define settle()');
  assert.match(m[0], /if \(seq\.settle\(id, ok \? 'ok' : 'error'\)\) \{/,
    'settle() must apply only when the sequencer accepts the result');
  assert.match(m[0], /if \(seq\.idle\(\)\) \{ setStatus\(seq\.outcome\); setRetrying\(false\); \}/,
    'status must follow the last applied outcome once idle');
});
