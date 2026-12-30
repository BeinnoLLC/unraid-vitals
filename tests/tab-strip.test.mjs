/* unraid-vitals — narrow tab rail (UNRAIDPLUG-161).
 *
 * Below 900px the hero tab strip scrolls sideways with edge fades. Three
 * shipped defects broke that: scroll-snap pulled the strip to scrollLeft 8
 * against the hero padding (left fade lit at the start); nothing moved the
 * active tab into view on load, hash change or click; and the phone CSS hid
 * every tab label. These suites pin the fixes.
 *
 * Browser-only behaviour (real scrollLeft, real fades) is measured with
 * Playwright, not here. These tests run the shipped revealTab() against fake
 * geometry, and pin the wiring and CSS invariants in the tracked source.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const DIR = new URL('../src/usr/local/emhttp/plugins/unraid-vitals/', import.meta.url);
const src = readFileSync(new URL('js/vitals.js', DIR), 'utf8');
const css = readFileSync(new URL('css/vitals.css', DIR), 'utf8');

/** The shipped revealTab and its fade width, evaluated as-is. */
function shippedRevealTab() {
  const fn = src.match(/function revealTab\(strip, el\) \{[\s\S]*?\n\}/);
  const fade = src.match(/var TAB_FADE_PX = (\d+);/);
  assert.ok(fn, 'vitals.js no longer defines revealTab(strip, el)');
  assert.ok(fade, 'vitals.js no longer defines TAB_FADE_PX');
  return new Function(`var TAB_FADE_PX = ${fade[1]}; ${fn[0]}; return revealTab;`)();
}

/**
 * Fake strip + tab. Rects are viewport-relative, like getBoundingClientRect,
 * and the tab's x follows the strip's live scrollLeft, so a reveal is visible.
 * `at` is the tab's left offset inside the scrollable content.
 */
function fakeStrip(stripLeft, stripWidth, scrollLeft) {
  return {
    scrollLeft,
    getBoundingClientRect: () => ({ left: stripLeft, right: stripLeft + stripWidth }),
  };
}
function fakeTab(strip, at, width, stripLeft) {
  return {
    getBoundingClientRect: () => {
      const x = stripLeft + at - strip.scrollLeft;
      return { left: x, right: x + width };
    },
  };
}

test('a tab off the right edge is scrolled in, clear of the fade', () => {
  const reveal = shippedRevealTab();
  const strip = fakeStrip(0, 400, 0);
  const tab = fakeTab(strip, 500, 120, 0); // content 500..620
  reveal(strip, tab);
  assert.equal(tab.getBoundingClientRect().right, 400 - 34, 'right edge sits just inside the right fade');
});

test('a tab off the left edge is scrolled in, clear of the fade', () => {
  const reveal = shippedRevealTab();
  const strip = fakeStrip(0, 400, 300);
  const tab = fakeTab(strip, 100, 120, 0); // content 100..220, hidden left of 300
  reveal(strip, tab);
  assert.equal(tab.getBoundingClientRect().left, 34, 'left edge sits just inside the left fade');
});

test('a fully visible tab leaves the strip untouched', () => {
  const reveal = shippedRevealTab();
  const strip = fakeStrip(0, 400, 40);
  reveal(strip, fakeTab(strip, 150, 100, 0)); // viewport 110..210, inside 34..366
  assert.equal(strip.scrollLeft, 40);
});

test('a tab crossing into the fade zone is moved, not left half hidden', () => {
  const reveal = shippedRevealTab();
  const strip = fakeStrip(0, 400, 0);
  const tab = fakeTab(strip, 340, 60, 0); // viewport 340..400: right edge under the fade
  reveal(strip, tab);
  assert.ok(strip.scrollLeft > 0, 'strip scrolls right to clear the fade');
  assert.equal(tab.getBoundingClientRect().right, 366);
});

test('missing strip or tab is a no-op, not a throw', () => {
  const reveal = shippedRevealTab();
  assert.doesNotThrow(() => reveal(null, {}));
  assert.doesNotThrow(() => reveal(fakeStrip(0, 400, 0), null));
  assert.doesNotThrow(() => reveal(undefined, undefined));
});

test('revealTab never scrolls the page: no scrollIntoView anywhere in the app', () => {
  // scrollIntoView moves every scrollable ancestor, including the window.
  assert.equal(/\.scrollIntoView\s*\(/.test(src), false, 'call sites must use strip.scrollLeft, not scrollIntoView()');
  const fn = src.match(/function revealTab\(strip, el\) \{[\s\S]*?\n\}/)[0];
  assert.doesNotMatch(fn, /window\.scroll|scrollTo\(|scrollBy\(/, 'revealTab must touch only the strip');
});

test('every tab change reveals the tab first, then sets state (click, arrow keys, hash)', () => {
  // selectTab reveals BEFORE setTab: a strip scroll that lands after the tab
  // body swaps made scroll anchoring shift the page by 4-7px (measured).
  assert.match(src, /var selectTab = function \(id\) \{\s*revealTab\(/,
    'selectTab must reveal before it changes state');
  assert.match(src, /revealTab\([^;]*\);\s*setTab\(id\);\s*\};/,
    'selectTab must call setTab only after revealTab');
  assert.match(src, /onClick: function \(\) \{ selectTab\(t\.id\); \}/, 'tab click uses selectTab');
  assert.match(src, /selectTab\(TABS\[next\]\.id\);/, 'arrow keys use selectTab');
  assert.match(src, /var onHash = function \(\) \{ selectTab\(tabFromHash\(window\.location\.hash\)\); \};/,
    'hash change uses selectTab');
});

test('no tab change bypasses the reveal: setTab is only called inside selectTab', () => {
  const calls = [...src.matchAll(/setTab\(/g)];
  assert.equal(calls.length, 1, 'exactly one setTab( call, inside selectTab');
  const body = src.match(/var selectTab = function \(id\) \{[\s\S]*?\};/)[0];
  assert.match(body, /setTab\(id\);/);
});

test('the initial tab from the URL hash is revealed on mount', () => {
  assert.match(src, /revealTab\(wrap\.querySelector\('\.v-tabs'\), document\.getElementById\('v-tab-' \+ tab\)\);\s*\}, \[\]\);/,
    'a mount-only effect must reveal the hash-selected tab');
});

test('keyboard focus does not scroll the page', () => {
  assert.match(src, /el\.focus\(\{ preventScroll: true \}\)/,
    'focusing a tab on arrow-key move must not scroll the page');
});

test('the rail has no scroll-snap (it caused the scrollLeft 8 left-fade bug)', () => {
  assert.doesNotMatch(css, /scroll-snap-(type|align)/);
});

test('no rule hides tab labels, so every tab label stays visible', () => {
  assert.doesNotMatch(css, /\.vitals \.v-tab span\s*\{[^}]*display:\s*none/);
});

test('edge fades stay gated on real overflow and scroll position', () => {
  assert.match(css, /\.vitals \.v-tabs-wrap::after \{\s*content: ''; display: none;/,
    'fades are hidden by default');
  assert.match(css, /\.vitals \.v-tabs-wrap::before \{\s*content: ''; display: none;/);
  assert.match(css, /\.vitals \.v-tabs-wrap\.is-overflowing:not\(\.is-at-start\)::before \{ display: block; \}/);
  assert.match(css, /\.vitals \.v-tabs-wrap\.is-overflowing:not\(\.is-at-end\)::after \{ display: block; \}/);
});

test('the rail rules live in the max-width 1023px block (harmless above 900px: fades follow real overflow)', () => {
  const block = css.match(/@media \(max-width: 1023px\) \{[\s\S]*?\n\}\n/);
  assert.ok(block, 'tablet media block is missing');
  assert.match(block[0], /\.vitals \.v-tabs \{[\s\S]*?flex-wrap: nowrap/);
  assert.match(block[0], /\.vitals \.v-tabs-wrap\.is-overflowing:not\(\.is-at-start\)::before/);
});

test('a resize or rotation brings the active tab back into view, moving only the strip', () => {
  const reveal = shippedRevealTab();
  // The resize listener must reveal the .on tab on the strip itself.
  const handler = src.match(/var onResize = function \(\) \{([\s\S]*?)\n    \};/);
  assert.ok(handler, 'resize handler is missing');
  assert.match(handler[1], /revealTab\(strip, strip\.querySelector\('\.v-tab\.on'\)\)/,
    'resize must reveal the active tab');
  assert.doesNotMatch(handler[1], /scrollIntoView|window\.scrollTo|scrollBy/,
    'resize must never scroll the page');

  // Behaviour: after a rotation shrinks the strip, the active tab is clipped
  // at the right; the reveal the handler runs brings it back clear of the fade.
  const strip = fakeStrip(0, 300, 0);
  const active = fakeTab(strip, 420, 110, 0); // content 420..530 on a 300px strip
  reveal(strip, active);
  const r = active.getBoundingClientRect();
  assert.equal(r.right, 300 - 34, 'active tab sits just inside the right fade after resize');
  assert.ok(strip.scrollLeft > 0, 'only the strip scrolled');
});
