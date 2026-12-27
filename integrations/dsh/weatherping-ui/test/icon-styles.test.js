import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };
import {
  DEFAULT_ICON_STYLE, ICON_STYLES, ICON_STYLE_KEY, resolveIconStyle, storedIconStyle,
} from '../lib/ui-utils.js';
import { scaleMotion } from '../scripts/icon-motion.mjs';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('assets/manifest.json', root), 'utf8'));
const ICON_LIMIT_BYTES = 256 * 1024;

/** What both consumers need: one self-contained SVG document that decodes as an image or inline. */
function assertSelfContainedSvg(svg, label) {
  assert.ok(svg.startsWith('<svg '), `${label} starts with <svg>`);
  assert.ok(svg.trimEnd().endsWith('</svg>'), `${label} ends with </svg>`);
  assert.match(svg, /viewBox="0 0 \d+ \d+"/, `${label} has a viewBox`);
  for (const forbidden of [/<script\b/i, /\son[a-z]+=/i, /<image\b/i, /<foreignObject\b/i, /<text\b/i]) {
    assert.doesNotMatch(svg, forbidden, `${label} has no ${forbidden}`);
  }
  const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, `${label} ids are unique`);
  for (const reference of svg.matchAll(/url\(#([^)]+)\)/g)) {
    assert.ok(ids.includes(reference[1]), `${label} resolves url(#${reference[1]})`);
  }
  const external = [...svg.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]).filter((value) => !value.startsWith('#'));
  assert.deepEqual(external, [], `${label} has no external references`);
  assert.ok(Buffer.byteLength(svg) <= ICON_LIMIT_BYTES, `${label} stays within the DSH icon limit`);
}

test('glyph icon style covers every orb state with a self-contained SVG', async () => {
  assert.equal(manifest.iconStyles.default, DEFAULT_ICON_STYLE);
  const orbStates = manifest.orbStates.map(({ state }) => state).sort();
  assert.deepEqual(manifest.iconStyles.glyph.states.map(({ state }) => state).sort(), orbStates);
  for (const { state, asset } of manifest.iconStyles.glyph.states) {
    const svg = await readFile(new URL(`assets/${asset}`, root), 'utf8');
    assertSelfContainedSvg(svg, `glyph ${state}`);
    assert.match(svg, /class="wpg-icon /, `glyph ${state} carries the kit root class`);
  }
});

test('every bundle icon is a self-contained SVG within the DSH icon limit', async () => {
  for (const bundle of ['weatherping', 'weatherping-mcp', 'weatherping-notifier', 'weatherping-ui']) {
    assertSelfContainedSvg(await readFile(new URL(`../${bundle}/icon.svg`, root), 'utf8'), `${bundle} icon`);
  }
});

test('glyph keyframe durations follow the orb motion budget without touching delays', () => {
  const scaled = scaleMotion([
    '.a { animation: wpg-cd-spin 28s linear infinite; }',
    '.b { animation: wpg-cn-twinkle 4.0s ease-in-out 1.2s infinite; }',
    '.c { animation: wpg-fg-a 8s ease-in-out .8s infinite; }',
  ].join(' '));
  assert.match(scaled, /animation: wpg-cd-spin calc\(28s \* var\(--wp-speed, 1\)\) linear infinite;/);
  assert.match(scaled, /animation: wpg-cn-twinkle calc\(4\.0s \* var\(--wp-speed, 1\)\) ease-in-out 1\.2s infinite;/);
  assert.match(scaled, /animation: wpg-fg-a calc\(8s \* var\(--wp-speed, 1\)\) ease-in-out \.8s infinite;/);
});

test('scaling the glyph set changes durations only and keeps each reduced-motion guard', async () => {
  const declaration = /\banimation:\s*[\w-]+\s+(\d*\.?\d+s)\b/g;
  for (const { state, asset } of manifest.iconStyles.glyph.states) {
    const source = await readFile(new URL(`assets/${asset}`, root), 'utf8');
    const scaled = scaleMotion(source);
    const durations = [...source.matchAll(declaration)].map((match) => match[1]);
    assert.ok(durations.length > 0, `glyph ${state} declares keyframe durations`);
    for (const duration of durations) {
      assert.ok(scaled.includes(`calc(${duration} * var(--wp-speed, 1))`), `glyph ${state} scales ${duration}`);
    }
    const unscale = (svg) => svg.replace(/calc\((\d*\.?\d+s) \* var\(--wp-speed, 1\)\)/g, '$1');
    assert.equal(unscale(scaled), source, `glyph ${state} differs in durations only`);
    assert.match(scaled, /prefers-reduced-motion: reduce/, `glyph ${state} keeps its reduced-motion guard`);
  }
});

test('only known icon styles are kept and the orb set stays the default', () => {
  assert.equal(DEFAULT_ICON_STYLE, 'orb');
  assert.deepEqual(ICON_STYLES, ['orb', 'glyph']);
  assert.equal(resolveIconStyle('orb'), 'orb');
  assert.equal(resolveIconStyle('glyph'), 'glyph');
  for (const value of [undefined, null, '', 'GLYPH', 'tile', 42]) assert.equal(resolveIconStyle(value), 'orb');
  assert.equal(storedIconStyle(), 'orb');
});

test('the remembered style is read back and unavailable storage falls back to the default', () => {
  const previous = globalThis.localStorage;
  try {
    globalThis.localStorage = { getItem: (key) => (key === ICON_STYLE_KEY ? 'glyph' : null) };
    assert.equal(storedIconStyle(), 'glyph');
    globalThis.localStorage = { getItem: () => { throw new Error('storage denied'); } };
    assert.equal(storedIconStyle(), 'orb');
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test('both locales name the icon style switch', () => {
  for (const [locale, ui] of [['zh', zh.ui], ['en', en.ui]]) {
    for (const key of ['iconStyle', 'iconStyleOrb', 'iconStyleGlyph']) assert.ok(ui[key], `${locale}.ui.${key}`);
  }
});
