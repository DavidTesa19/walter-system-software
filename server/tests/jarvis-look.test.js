import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LookError,
  buildPaletteProposal,
  canRecordPalette,
  findElements,
  lookOutcomes,
  lookState,
  modeFor,
  paletteInput,
  readUi,
  readability,
  resolveTarget,
  uiContextLines,
} from '../jarvis/look.js';
import { runTool } from '../jarvis/tools.js';
import { LOOK_TOOLS } from '../jarvis/lookTools.js';
import { buildContextBlock } from '../jarvis/routes.js';
import { applyChanges, buildCss, describeRules } from '../ui-styles/rules.js';
import { AGENT_FORBIDDEN_TABLES } from '../safety/tables.js';

const button = { selector: '.undo-redo-btn[title="Zpět"]', group: '.undo-redo-btn', count: 2, kind: 'button', label: 'Zpět', fg: 'rgb(17, 24, 39)', bg: '#ffffff', size: 13 };
const shown = {
  theme: 'light',
  screen: 'entities',
  colors: { primary: '#1d4ed8', surface: '#ffffff', text: '#111827' },
  screens: [
    { id: null, elements: [{ selector: '.sidebar-button[data-ui="tasks"]', kind: 'menu', label: 'Úkoly' }] },
    { id: 'entities', elements: [button, { selector: '.ag-cell[col-id="status"]', kind: 'column', label: 'Stav' }] },
  ],
};
const stored = {
  id: 4,
  name: 'Moje',
  mode: 'light',
  is_active: true,
  colors: JSON.stringify({
    primary: 'hsl(221, 83%, 45%)', accent: 'hsl(172, 66%, 30%)', background: 'hsl(210, 33%, 98%)', surface: 'hsl(0, 0%, 100%)',
    text: 'hsl(224, 33%, 16%)', muted: 'hsl(220, 12%, 40%)', border: 'hsl(214, 32%, 85%)',
  }),
  typography: { heading: "'Inter', sans-serif", subheading: "'Inter', sans-serif", body: "'Inter', sans-serif" },
  gradients: { primary: { type: 'linear', angle: 90, stops: [{ color: '#1d4ed8', position: 0 }, { color: '#4338ca', position: 100 }] } },
};
const dark = { primary: '#22c55e', accent: '#f59e0b', background: '#0b1410', surface: '#13201a', text: '#ecfdf5', muted: '#9fb8ab', border: '#274035' };
const propose = (input, options = {}) => buildPaletteProposal(paletteInput.parse(input), { rows: [stored], theme: 'light', ...options });

test('what the browser sends is read one element at a time', () => {
  const ui = readUi({ ...shown, screens: [...shown.screens, { id: 'nowhere', elements: [{ selector: '.a{}', kind: 'box', label: 'x' }, { selector: '.ok', kind: 'box', label: '<b>\nahoj' }] }], colors: { primary: 'url(x)' } });
  assert.equal(ui.elements.length, 4);
  assert.deepEqual(ui.colors, {});
  assert.equal(ui.elements.at(-1).screen, null);
  assert.ok(!/[<>\n]/.test(ui.elements.at(-1).label));
  for (const nothing of [null, undefined, 'x', 5, [], { screens: 'x', picked: 3 }]) {
    assert.deepEqual(readUi(nothing).elements, []);
    assert.equal(readUi(nothing).picked, null);
  }
});

test('the picked element is named in the context, with its target', () => {
  const ui = readUi({ ...shown, picked: { element: button, around: [{ selector: '.header-actions', kind: 'box', label: 'header actions' }] } });
  const lines = uiContextLines(ui);
  assert.match(lines[0], /světlý/);
  assert.match(lines[1], new RegExp(`tlačítko „Zpět“, target ${ui.picked.id}`));
  const block = buildContextBlock({ id: 1, username: 'a', role: 'admin' }, { view: 'x' }, [], [], [], lines);
  assert.ok(block.includes(ui.picked.id));
  assert.equal(resolveTarget(ui.picked.id, { ui, saved: [] }).selector, button.selector);
  assert.equal(resolveTarget(ui.picked.id, { ui, saved: [], all: true }).selector, '.undo-redo-btn');
});

test('an element is found by its words, in any case ending', () => {
  const ui = readUi(shown);
  const found = findElements(ui, { query: 'sloupec stavu', saved: [] });
  assert.deepEqual(Object.values(found.na_obrazovkach).flat().map((item) => item.prvek), ['sloupec tabulky „Stav“']);
  assert.ok(findElements(ui, { query: 'hlavička tabulky', saved: [] }).pojmenovane.some((item) => item.target === 'table.header'));
  assert.ok(findElements(ui, { query: 'qwertz', saved: [] }).rada);
  assert.throws(() => resolveTarget('e_00000000', { ui, saved: [] }), LookError);
});

test('light or dark: a bare colour holds where it was chosen', () => {
  assert.equal(modeFor(undefined, { color: '#123456' }, 'dark', 'text'), 'dark');
  assert.equal(modeFor(undefined, { color: 'primary' }, 'dark', 'text'), null);
  assert.equal(modeFor(undefined, { font_size: 15 }, 'dark', 'text'), null);
  assert.equal(modeFor(undefined, { background: '#16a34a', color: '#ffffff' }, 'dark', 'button'), null);
  assert.equal(modeFor(undefined, { background: '#16a34a', color: '#ffffff' }, 'dark', 'box'), 'dark');
  assert.equal(modeFor('both', { color: '#123456' }, 'dark', 'text'), null);
  assert.equal(modeFor('light', { font_size: 15 }, 'dark', 'text'), 'light');
});

test('unreadable text is reported', () => {
  const ui = readUi(shown);
  const target = resolveTarget(ui.elements[1].id, { ui, saved: [] });
  assert.match(readability({ color: '#f3f4f6' }, target, ui), /nečitelné/);
  assert.match(readability({ color: '#111827' }, target, ui), /kontrast textu/);
  assert.equal(readability({ font_size: 15 }, target, ui), null);
});

test('a new palette needs all seven colours, a name and readable text', () => {
  assert.throws(() => propose({ action: 'create', name: 'Les', mode: 'dark', colors: { primary: '#22c55e' } }), /chybí/);
  assert.throws(() => propose({ action: 'create', mode: 'dark', colors: dark }), /název/);
  assert.throws(() => propose({ action: 'create', name: 'Les', mode: 'dark', colors: { ...dark, text: '#333333' } }), /kontrast/);
  const forced = propose({ action: 'create', name: 'Les', mode: 'dark', colors: { ...dark, text: '#333333' }, accept_low_contrast: true });
  assert.ok(forced.warnings.length);
  const card = propose({ action: 'create', name: 'Les', mode: 'dark', colors: dark, fonts: { heading: 'Poppins' } });
  assert.equal(card.palette.mode, 'dark');
  assert.match(card.palette.typography.heading, /Poppins/);
  assert.match(card.palette.typography.body, /Inter/);
  assert.equal(card.palette.gradients, null);
});

test('an adjustment changes only what was asked and keeps the original for the undo', () => {
  const card = propose({ action: 'update', palette_id: 4, colors: { accent: '#0f766e' } });
  assert.deepEqual(card.changes.map((row) => row.label), ['Akcent']);
  const before = JSON.parse(stored.colors);
  assert.equal(card.palette.colors.primary, before.primary);
  assert.equal(card.palette.colors.accent, '#0f766e');
  assert.deepEqual(card.base.colors, before);
  assert.ok(card.palette.gradients.primary);
  assert.throws(() => propose({ action: 'update', palette_id: 99, colors: { accent: '#0f766e' } }), LookError);
  assert.throws(() => propose({ action: 'update', palette_id: 4, colors: {} }), /není co/);
  assert.throws(() => propose({ action: 'use', palette_id: 4 }), /už/);
});

test('a new flat colour takes its old gradient off', () => {
  const card = propose({ action: 'update', palette_id: 4, colors: { primary: '#14532d' } });
  assert.equal(card.palette.gradients, null);
  assert.ok(card.changes.some((row) => /přechod/.test(row.label)));
});

test('the steps of a palette card', () => {
  assert.ok(canRecordPalette('saved', null));
  assert.ok(canRecordPalette('undone', 'saved'));
  assert.ok(canRecordPalette('saved', 'undone'));
  assert.ok(!canRecordPalette('undone', null));
  assert.ok(!canRecordPalette('saved', 'saved'));
  assert.ok(!canRecordPalette('undo', null));
});

test('what became of the cards reaches the next question', () => {
  const card = propose({ action: 'create', name: 'Les', mode: 'dark', colors: dark });
  const transcript = [{ type: 'question', text: 'x' }, { type: 'look', card }];
  assert.match(lookOutcomes(transcript)[0], /čeká na uložení/);
  const saved = [...transcript, { type: 'look_status', id: card.id, status: 'saved' }];
  assert.equal(lookState(card.id, saved), 'saved');
  assert.match(lookOutcomes(saved)[0], /uložil/);
  assert.deepEqual(lookOutcomes([...saved, { type: 'question', text: 'y' }]), []);
});

test('style_elements changes through the API and leaves a card', async () => {
  let rules = [];
  const sent = [];
  const api = {
    request: async (method, path, body) => {
      if (method === 'GET') return { rules: describeRules(rules) };
      sent.push(path);
      const result = applyChanges(rules, body);
      rules = result.rules;
      return { rules: describeRules(rules), css: buildCss(rules), before: result.before, after: result.after };
    },
  };
  const cards = [];
  const ctx = { api, ui: readUi(shown), emitLook: (card) => cards.push(card), emitTheme: () => {} };
  const good = await runTool('style_elements', { title: 'Zelené', changes: [{ target: 'button.add', style: { background: '#15803d', color: '#ffffff' } }] }, ctx);
  assert.ok(!good.isError, good.content);
  assert.match(good.content, /světlý i tmavý režim/);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].rows[0].where, '');
  assert.equal(rules.length, 1);
  const again = await runTool('style_elements', { title: 'Zelené', changes: [{ target: 'button.add', style: { background: '#15803d', color: '#ffffff' } }] }, ctx);
  assert.ok(again.isError);
  assert.equal(cards.length, 1);
  const bad = await runTool('style_elements', { title: 'x', changes: [{ target: 'button.add', style: { background: 'url(x)' } }] }, ctx);
  assert.ok(bad.isError);
  assert.deepEqual(new Set(sent), new Set(['/api/ui-styles/changes']));
});

test('no look tool works in the team chat, and the palette guard stays', async () => {
  for (const tool of LOOK_TOOLS) {
    const answer = await runTool(tool.name, {}, { teamChat: true });
    assert.ok(answer.isError, tool.name);
    assert.match(answer.content, /chat/, tool.name);
  }
  const forbidden = [...AGENT_FORBIDDEN_TABLES];
  assert.ok(forbidden.includes('user_palettes') && forbidden.includes('color_palettes'));
});
