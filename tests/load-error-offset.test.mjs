/* unraid-vitals — the no-data error panel clears the sticky hero (UNRAIDPLUG-166).
 *
 * The sticky hero is pushed down to --v-hero-top when the page starts above
 * it, and then covers the first rows of the first-load error panel. The fix
 * reserves --v-hero-top above that panel only. Layout itself is checked in a
 * real browser (see the UNRAIDPLUG-166 PR); these tests pin the contract:
 *   - only the no-data panel carries v-load-error (data tabs are untouched);
 *   - the offset uses the same token as the sticky hero's top.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PLUGIN = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/', import.meta.url);
const js = readFileSync(new URL('js/vitals.js', PLUGIN), 'utf8');
const css = readFileSync(new URL('css/vitals.css', PLUGIN), 'utf8');

test('the no-data error panel is marked v-load-error', () => {
  assert.match(js, /h\('div', \{ class: 'v-panel v-load-error' \}, h\('div', \{ class: 'v-error', role: 'alert' \}/);
});

test('v-load-error is used only by the no-data panel', () => {
  assert.equal(js.split('v-load-error').length - 1, 1);
});

test('the error panel reserves the sticky hero offset, and only that', () => {
  assert.match(css, /\.vitals \.v-body > \.v-load-error \{ margin-top: var\(--v-hero-top\); \}/);
  assert.match(css, /\.vitals \.v-hero \{\s*position: sticky; top: var\(--v-hero-top\);/);
});
