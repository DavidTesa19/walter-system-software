import test from 'node:test';
import assert from 'node:assert/strict';
import { gradientsKey, isPlainColor, parseGradients, readGradients, sanitizeGradient } from '../palettes/gradients.js';
import { lookKey, toSharedPalette } from '../palettes/sharing.js';

const stops = [
  { color: 'hsl(221, 83%, 55%)', position: 0 },
  { color: '#22D3EE', position: 100 },
];

test('only plain colours pass', () => {
  for (const color of ['#fff', '#12abEF', '#12abef80', 'hsl(221, 83%, 55%)', 'hsla(221, 83%, 55%, 0.5)', 'rgb(1 2 3 / 50%)', 'hsl(120deg 50% 50%)']) {
    assert.equal(isPlainColor(color), true, color);
  }
  for (const color of ['url(https://example.com/x.png)', 'red; background: url(x)', 'var(--color-primary)', 'hsl(calc(1))', '#12', 'linear-gradient(red, blue)', '', null, 12, 'expression(alert(1))']) {
    assert.equal(isPlainColor(color), false, String(color));
  }
});

test('a gradient is cleaned: type, angle, centre and ordered stops', () => {
  const gradient = sanitizeGradient({
    type: 'conic',
    angle: -90,
    shape: 'blob',
    x: 140,
    y: '25',
    stops: [{ color: '#000', position: 80 }, { color: '#fff', position: -5 }, { color: 'url(x)', position: 50 }],
    extra: 'dropped',
  });
  assert.deepEqual(gradient, {
    type: 'conic',
    angle: 270,
    shape: 'circle',
    x: 100,
    y: 25,
    stops: [{ color: '#fff', position: 0 }, { color: '#000', position: 80 }],
  });
});

test('fewer than two usable stops is not a gradient', () => {
  assert.equal(sanitizeGradient({ type: 'linear', stops: [{ color: '#fff', position: 0 }] }), null);
  assert.equal(sanitizeGradient({ type: 'linear', stops: [{ color: 'url(a)', position: 0 }, { color: 'url(b)', position: 100 }] }), null);
  assert.equal(sanitizeGradient(null), null);
  assert.equal(sanitizeGradient('linear-gradient(red, blue)'), null);
});

test('at most eight stops are kept', () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ color: '#abcdef', position: index * 8 }));
  assert.equal(sanitizeGradient({ stops: many }).stops.length, 8);
});

test('a payload without gradients leaves the stored ones alone', () => {
  assert.deepEqual(readGradients({ name: 'x' }), { errors: [] });
  assert.equal('gradients' in readGradients({ name: 'x' }), false);
});

test('null or an empty object removes the gradients', () => {
  assert.deepEqual(readGradients({ gradients: null }), { gradients: null, errors: [] });
  assert.deepEqual(readGradients({ gradients: {} }), { gradients: null, errors: [] });
});

test('unknown slots are ignored and a broken slot is an error', () => {
  const ok = readGradients({ gradients: { primary: { type: 'linear', angle: 90, stops }, text: { stops } } });
  assert.deepEqual(Object.keys(ok.gradients), ['primary']);
  assert.deepEqual(ok.errors, []);

  const bad = readGradients({ gradients: { primary: { type: 'linear', stops }, surface: { stops: [] } } });
  assert.deepEqual(bad.errors, ['gradients.surface']);
  assert.equal(bad.gradients, undefined);
  assert.deepEqual(readGradients({ gradients: 'linear-gradient(red, blue)' }).errors, ['gradients']);
});

test('stored gradients parse from JSON text and from an object', () => {
  const stored = { background: { type: 'radial', shape: 'ellipse', x: 50, y: 0, stops } };
  assert.deepEqual(parseGradients(JSON.stringify(stored)), parseGradients(stored));
  assert.equal(parseGradients(stored).background.shape, 'ellipse');
  assert.equal(parseGradients('not json'), null);
  assert.equal(parseGradients(null), null);
  assert.equal(parseGradients({}), null);
});

test('the same gradients give the same key; a different one does not', () => {
  const a = { primary: { type: 'linear', angle: 90, stops } };
  const spaced = { primary: { type: 'linear', angle: 450, stops: [{ color: 'hsl(221,83%,55%)', position: 0 }, { color: '#22d3ee', position: 100 }] } };
  assert.equal(gradientsKey(a), gradientsKey(spaced));
  assert.notEqual(gradientsKey(a), gradientsKey({ primary: { type: 'linear', angle: 91, stops } }));
  assert.notEqual(gradientsKey(a), gradientsKey({ accent: { type: 'linear', angle: 90, stops } }));
  assert.equal(gradientsKey(null), '');
});

test('a gradient is part of what a palette looks like, and is shared with it', () => {
  const colors = { primary: '#111', accent: '#222', background: '#333', surface: '#444', text: '#555', muted: '#666', border: '#777' };
  const flat = { id: 1, name: 'A', mode: 'light', colors };
  const withGradient = { ...flat, gradients: { primary: { type: 'linear', angle: 90, stops } } };
  assert.notEqual(lookKey(flat), lookKey(withGradient));
  assert.equal(lookKey(flat), lookKey({ ...flat, gradients: null }));
  assert.equal(lookKey(withGradient), lookKey({ ...withGradient, gradients: JSON.stringify(withGradient.gradients) }));

  const shared = toSharedPalette(withGradient, { id: 7, username: 'eva' });
  assert.equal(shared.gradients.primary.stops.length, 2);
  assert.equal(toSharedPalette(flat, { id: 7, username: 'eva' }).gradients, null);
});
