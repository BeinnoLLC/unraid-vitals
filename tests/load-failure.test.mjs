/* unraid-vitals — data-load failures explain themselves (UNRAIDPLUG-166).
 *
 * A failed load used to show only "Collection error — no data yet." with no
 * HTTP status or server message, and a failed refresh with data on screen was
 * silent until the sample aged past 3x INTERVAL. Now:
 *   - the empty-state panel shows the HTTP status and server/exception text;
 *   - a failed refresh with data on screen shows a "Refresh failed" banner
 *     with the reason and a Retry control, and the next success clears it.
 *
 * vitals.js is a browser IIFE, so these tests pull the shipped
 * loadFailureText() out of the tracked source and run it, then check the
 * panel and banner composition. Behaviour in a real browser is checked
 * separately (see the UNRAIDPLUG-166 PR).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/js/vitals.js', import.meta.url);
const src = readFileSync(SRC, 'utf8');

/** The shipped loadFailureText(status, body, err), extracted and run. */
function shippedLoadFailureText() {
  const m = src.match(/function loadFailureText\(status, body, err\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'vitals.js no longer defines loadFailureText(status, body, err)');
  return new Function(`${m[0]}; return loadFailureText;`)();
}

test('HTTP 500 with a server error shows the status and the server message', () => {
  const text = shippedLoadFailureText();
  const body = { ok: false, error: 'vitals.cfg unreadable' };
  assert.equal(text(500, body, null), 'HTTP 500: vitals.cfg unreadable.');
});

test('a non-2xx response without an error field still names the status', () => {
  const text = shippedLoadFailureText();
  assert.equal(text(503, { ok: false }, null), 'HTTP 503: request failed.');
});

test('a 200 response that reports ok:false names the status and the reason', () => {
  const text = shippedLoadFailureText();
  assert.equal(text(200, { ok: false, error: 'no snapshot yet' }, null), 'HTTP 200: no snapshot yet.');
});

test('a body that is not JSON is reported as invalid JSON with the status', () => {
  const text = shippedLoadFailureText();
  assert.equal(text(200, undefined, null), 'HTTP 200: the response was not valid JSON.');
  assert.equal(text(502, undefined, null), 'HTTP 502: the response was not valid JSON.');
});

test('a request that never got a response is a network error with no HTTP status', () => {
  const text = shippedLoadFailureText();
  assert.equal(text(0, undefined, new TypeError('Failed to fetch')),
    'Network error: Failed to fetch (no HTTP status).');
  assert.equal(text(0, undefined, {}), 'Network error: request failed (no HTTP status).');
});

test('a very long server message is cut so the panel stays readable', () => {
  const text = shippedLoadFailureText();
  const out = text(500, { ok: false, error: 'x'.repeat(1000) }, null);
  assert.ok(out.startsWith('HTTP 500: ' + 'x'.repeat(300) + '\u2026'), 'message must be cut at 300 chars');
  assert.ok(out.length < 320);
});

test('server text is returned as plain text, never interpreted as HTML', () => {
  const text = shippedLoadFailureText();
  const payload = '<img src=x onerror=alert(1)>';
  const out = text(500, { ok: false, error: payload }, null);
  assert.equal(out, 'HTTP 500: ' + payload + '.');
  assert.equal(typeof out, 'string');
});

test('the empty-state panel shows the failure reason next to the title', () => {
  assert.match(src, /h\('span', null, 'Collection error \u2014 no data yet\.'\),\s*h\('span', \{ class: 'v-load-msg' \}, loadErr \|\| 'Request failed\.'\)/,
    'the error panel must render the loadErr text beneath the Collection error line');
});

test('a failed refresh with data on screen shows a Refresh failed banner with Retry', () => {
  assert.match(src, /d && loadErr \? h\('div', \{ class: 'v-stale-banner', role: 'status' \},\s*'Refresh failed \u2014 showing the sample from ' \+ ts\(d\.time\) \+ '\. ',\s*h\('span', \{ class: 'v-banner-msg', tabindex: '0' \}, loadErr\),/,
    'banner must read: Refresh failed — showing the sample from HH:MM. then the reason in a scrollable span');
  assert.match(src, /retrying \? 'Retrying\u2026' : 'Retry'\)\) : null\),/,
    'banner must carry a Retry control labelled Retrying… only for a user click');
});

test('the banner Retry uses aria-disabled, not disabled, so keyboard focus stays', () => {
  const m = src.match(/h\('button', \{ type: 'button', class: 'v-stale-link', 'aria-disabled'[\s\S]*?'Retry'\)\) : null\),/);
  assert.ok(m, 'banner Retry button must carry aria-disabled');
  assert.doesNotMatch(m[0], /\bdisabled: /, 'banner Retry must not use the disabled attribute');
});

test('background polls never label the banner Retrying: only a click sets the flag', () => {
  assert.match(src, /load\(true, true\)/, 'the banner and refresh clicks must pass manual=true');
  assert.match(src, /if \(manual\) setRetrying\(true\);/);
  assert.match(src, /load\(false\);/, 'polls keep calling load(false) with no manual flag');
});

test('the failure banner does not replace the age-based stale banner', () => {
  assert.match(src, /d && stale \? h\('div', \{ class: 'v-stale-banner', role: 'status' \}/,
    'the age-based stale banner must stay gated on a stale sample');
});

test('a successful load clears the failure reason without a reload', () => {
  assert.match(src, /if \(seq\.settle\(id, ok \? 'ok' : 'error'\)\) \{\s*if \(ok\) \{ setPayload\(body\); setErrored\(false\); setLoadErr\(null\); \}/,
    'an applied success must clear errored and loadErr');
});

test('failure text is never written as HTML', () => {
  const start = src.indexOf('function loadFailureText');
  const end = src.indexOf('\n}\n', start);
  const block = src.slice(start, end);
  assert.doesNotMatch(block, /innerHTML|dangerouslySetInnerHTML|insertAdjacentHTML/);
  const loadStart = src.indexOf('var load = function (force)');
  const loadBlock = src.slice(loadStart, src.indexOf('var loadFindings', loadStart));
  assert.doesNotMatch(loadBlock, /innerHTML|dangerouslySetInnerHTML|insertAdjacentHTML/);
});

test('the first-load error panel Retry behaves like the banner: Retrying only after a click', () => {
  const m = src.match(/h\('div', \{ class: 'v-panel v-load-error' \}[\s\S]*?retrying \? 'Retrying\u2026' : 'Retry'\)\)\)/);
  assert.ok(m, 'first-load panel must render its Retry button from the retrying flag');
  assert.match(m[0], /if \(status !== 'busy'\) load\(true, true\);/, 'panel Retry must pass manual=true');
  assert.match(m[0], /'aria-disabled': status === 'busy'/, 'panel Retry must use aria-disabled');
  assert.doesNotMatch(m[0], /\bdisabled: /, 'panel Retry must not use the disabled attribute');
  assert.doesNotMatch(m[0], /status === 'busy' \? 'Retrying/, 'panel must not label Retrying from status alone');
});

test('the first-load panel message wraps long unbroken text (overflow-wrap: anywhere)', () => {
  const css = readFileSync(new URL('../src/usr/local/emhttp/plugins/unraid-vitals/css/vitals.css', import.meta.url), 'utf8');
  assert.match(css, /\.vitals \.v-error \.v-load-msg \{[^}]*overflow-wrap: anywhere;/,
    'the panel message must carry overflow-wrap: anywhere');
});
