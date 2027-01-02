import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCREEN_IDS, UI_ELEMENTS } from '../ui-styles/catalog.js';
import {
  MAX_RULES,
  applyChanges,
  buildCss,
  describeRules,
  elementIdFor,
  fontsOf,
  isSafeSelector,
  parseRules,
  restoreRules,
  textContrast,
} from '../ui-styles/rules.js';

const client = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const sources = (folder) =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? sources(file) : /\.(tsx|ts)$/.test(entry.name) ? [fs.readFileSync(file, 'utf8')] : [];
  });

const add = (style, more = {}) => ({ target: 'button.add', label: 'x', kind: 'button', props: style, ...more });
const change = (rules, set, remove) => applyChanges(rules, { set, remove });

test('every named element still has its class in the client', () => {
  const code = sources(client).join('\n');
  for (const element of UI_ELEMENTS) {
    for (const selector of [...element.selectors, ...(element.text ?? []), ...(element.clear ?? [])]) {
      for (const [, name] of selector.matchAll(/\.([\w-]+)/g)) {
        // The grid's and the calendar's own classes come from their libraries.
        if (/^(ag|fc)-/.test(name) || name === 'active') continue;
        const pieces = name.split('--');
        const found = code.includes(name) || (pieces.length > 1 && code.includes(`${pieces[0]}--$`));
        assert.ok(found, `${element.id}: .${name}`);
      }
    }
  }
});

test('every screen of the app has a name in the catalog', () => {
  const views = [...fs.readFileSync(path.join(client, 'types/appView.ts'), 'utf8').split('\n')[0].matchAll(/'([a-z_]+)'/g)].map(([, view]) => view);
  assert.ok(views.length > 20);
  for (const view of views) {
    const screen = ['active', 'pending', 'archived'].includes(view) ? 'commissions' : view.replace(/_(active|pending|archived)$/, '');
    assert.ok(SCREEN_IDS.includes(screen), view);
  }
});

test('a selector from the browser can only point at an element', () => {
  for (const selector of [
    '.add-user-btn',
    '.nav-tab[data-ui="role-client"]',
    '.ag-cell[col-id="status"]',
    '.field-row[data-ui="field-phone"] .field-label',
    '.fin-card > h3:nth-of-type(2)',
    'button[aria-label="Zpět (Ctrl+Z)"]',
  ]) assert.equal(isSafeSelector(selector), true, selector);
  for (const selector of [
    'body', 'html', '*', 'div', 'button', '',
    '.a, .b', '.a { color: red } .b', '.a}', '.a/**/', '.a::after', '.a:hover', '.a:has(.b)', '.a + .b',
    'a[href="x"]', '.a[title="x\\"]', '.a[title="</style>"]', '@import "x"', '.a\n.b', `.${'a'.repeat(500)}`, null, {},
  ]) assert.equal(isSafeSelector(selector), false, String(selector));
});

test('values are colours, sizes and choices, never CSS', () => {
  for (const style of [
    { background: 'url(https://example.com/x.png)' },
    { color: 'red; position: fixed' },
    { background: 'var(--x)' },
    { opacity: 0 },
    { font_size: 400 },
    { font: 'Comic Sans' },
    { display: 'none' },
    { background: { stops: [{ color: 'url(x)', position: 0 }, { color: '#fff', position: 100 }] } },
  ]) assert.throws(() => change([], [add(style)]), undefined, JSON.stringify(style));
});

test('an unknown element needs the selector its id was made from', () => {
  const selector = '.undo-redo-btn';
  const { rules } = change([], [{ target: elementIdFor(selector), label: 'Zpět', kind: 'button', selector, props: { color: '#112233' } }]);
  assert.equal(rules[0].selector, selector);
  assert.throws(() => change([], [{ target: elementIdFor(selector), label: 'x', kind: 'button', selector: '.other', props: { color: '#112233' } }]));
  assert.throws(() => change([], [{ target: 'nope', label: 'x', kind: 'button', props: { color: '#112233' } }]));
  // A named element keeps its own selectors, whatever is sent along.
  assert.equal(change([], [add({ color: '#112233' }, { selector: '.sidebar' })]).rules[0].selector, null);
});

test('changes to one element add up; null takes a property back', () => {
  const first = change([], [add({ background: '#16a34a', color: '#ffffff' })]);
  const second = change(first.rules, [add({ radius: 999, color: null })]);
  assert.equal(second.rules.length, 1);
  assert.deepEqual(second.rules[0].props, { background: '#16a34a', radius: 999 });
  const third = change(second.rules, [add({ background: null, radius: null })]);
  assert.equal(third.rules.length, 0);
  assert.equal(third.after[0].rule, null);
});

test('light, dark, one screen and hover are separate rules', () => {
  const { rules } = change([], [
    add({ color: '#111111' }, { mode: 'light' }),
    add({ color: '#eeeeee' }, { mode: 'dark' }),
    add({ color: '#123456' }, { screen: 'calendar' }),
    add({ color: '#654321' }, { state: 'hover' }),
  ]);
  assert.equal(rules.length, 4);
  const css = buildCss(rules);
  assert.match(css, /\[data-theme="light"\] \.add-user-btn \{\n {2}color: #111111 !important;/);
  assert.match(css, /\[data-theme="dark"\] \.add-user-btn \{/);
  assert.match(css, /\[data-screen="calendar"\] \.add-user-btn \{/);
  assert.match(css, /\.add-user-btn:hover \{\n {2}color: #654321/);
  assert.deepEqual(describeRules(rules).map((rule) => rule.where), ['světlý režim', 'tmavý režim', 'jen Kalendář', 'při najetí myší']);
});

test('the style sheet: gradients, palette colours, icons inside, a shade under the mouse', () => {
  const { rules } = change([], [add({
    background: { type: 'linear', angle: 90, stops: [{ color: '#16a34a', position: 0 }, { color: '#22d3ee', position: 100 }] },
    color: 'surface',
    font: 'Poppins',
  })]);
  const css = buildCss(rules);
  assert.match(css, /background: linear-gradient\(90deg, #16a34a 0%, #22d3ee 100%\) !important;/);
  assert.match(css, /color: var\(--color-surface\) !important;/);
  assert.match(css, /\.add-user-btn :is\(span, strong, b, em, svg, \.ag-header-cell-label\)/);
  assert.match(css, /\.add-user-btn:hover/);
  assert.equal(fontsOf(rules).length, 1);
  assert.ok(!css.includes('<'));
});

test('colours of the menu items leave the open one alone, sizes do not', () => {
  const { rules } = change([], [{ target: 'menu.item', label: 'x', kind: 'menu', props: { color: '#ff0000', font_size: 15 } }]);
  const css = buildCss(rules);
  assert.match(css, /\.sidebar-button:not\(\.active\) \{\n {2}color: #ff0000/);
  assert.match(css, /\.sidebar-button \{\n {2}font-size: 15px/);
});

test('a text colour on a whole panel reaches the texts inside, a later change to one of them wins', () => {
  const panel = change([], [{ target: 'menu', label: 'x', kind: 'box', props: { background: '#111827', color: '#ffffff' } }]);
  const css = buildCss(change(panel.rules, [{ target: 'menu.heading', label: 'x', kind: 'text', props: { color: '#fbbf24' } }]).rules);
  const heading = css.split('\n}').filter((block) => /\.sidebar-heading( \{|,)/.test(block) && /\n {2}color: #/.test(block));
  assert.equal(heading.length, 2);
  assert.match(heading.at(-1), /#fbbf24/);
  assert.ok(!/\.sidebar-button[^{]*\{[^}]*background/.test(css));
});

test('a column heading hands its colour to the text inside, an area does not', () => {
  const selector = '.ag-header-cell[col-id="name"]';
  const element = { target: elementIdFor(selector), selector, label: 'x', props: { color: '#c62828', font_weight: 700 } };
  assert.match(buildCss(change([], [{ ...element, kind: 'header' }]).rules), /\[col-id="name"\] :is\(span[^{]*\{\n {2}color: inherit !important;\n {2}font-weight: inherit !important;/);
  assert.ok(!buildCss(change([], [{ ...element, kind: 'box' }]).rules).includes('inherit'));
});

test('what lies in an area follows its text colour and fill', () => {
  const css = (target, props) => buildCss(change([], [{ target, label: 'x', kind: 'box', props }]).rules);
  const dark = css('phone.card', { background: '#1e3a8a', color: '#ffffff' });
  for (const line of ['--color-text: #ffffff', '--color-surface: #1e3a8a', '--fill-surface: #1e3a8a', '--color-border: color-mix(in srgb, #ffffff 20%, #1e3a8a)']) assert.ok(dark.includes(`${line} !important;`), line);
  assert.match(dark, /--color-text-muted: color-mix\(in srgb, #ffffff 72%, #1e3a8a\)/);
  assert.ok(!dark.includes('--ag-'));
  assert.ok(css('table', { background: '#1e3a8a', color: '#ffffff' }).includes('--ag-background-color: #1e3a8a'));
  // Only a fill: the texts keep the palette's colour.
  assert.ok(!css('phone.card', { background: '#1e3a8a' }).includes('--color-text:'));
  // Cards and tables on the page are not the page.
  assert.ok(!css('page', { background: '#1e3a8a', color: '#ffffff' }).includes('--color-'));
  // Never a variable defined by itself.
  assert.ok(!css('phone.card', { background: 'surface', color: 'muted' }).includes('--color-text:'));
});

test('a table row under the mouse: every part of it, through the grid\'s own layer', () => {
  const row = (target, style, more) => buildCss(change([], [{ target, label: 'x', kind: 'row', props: style, ...more }]).rules);
  const over = row('table.row', { background: '#fff9c4' }, { state: 'hover' });
  assert.match(over, /\.ag-row\.ag-row-hover \{[^}]*--ag-row-hover-color: #fff9c4 !important;/);
  assert.ok(!over.includes(':hover'));
  // A dark row stays dark under the mouse.
  assert.match(row('table.row.even', { background: '#1e293b', color: '#ffffff' }), /--ag-row-hover-color: color-mix\(in srgb, #1e293b 90%, #ffffff\)/);
});

test('the page background goes under the app too', () => {
  const css = buildCss(change([], [{ target: 'page', label: 'x', kind: 'box', props: { background: '#fef3c7', color: '#111111' } }]).rules);
  assert.match(css, /:root:root:root ,\n:root:root:root body \{\n {2}background: #fef3c7 !important;\n\}/);
});

test('the newest change wins: it comes last', () => {
  const one = change([], [add({ color: '#111111' }), { target: 'button.main', label: 'x', kind: 'button', props: { color: '#222222' } }]);
  const two = change(one.rules, [add({ color: '#333333' })]);
  assert.equal(two.rules.at(-1).target, 'button.add');
});

test('a table keeps its row height', () => {
  assert.throws(() => change([], [{ target: 'table.row', label: 'x', kind: 'row', props: { height: 60 } }]), /tabulk/);
  const selector = '.ag-cell[col-id="status"]';
  assert.throws(() => change([], [{ target: elementIdFor(selector), label: 'x', kind: 'column', selector, props: { padding_y: 20 } }]), /tabulk/);
  assert.throws(() => change([], [{ target: 'menu', label: 'x', kind: 'box', props: { height: 40 } }]));
});

test('an undo puts the element back, never over a later change', () => {
  const first = change([], [add({ background: '#16a34a' })]);
  const second = change(first.rules, [add({ background: '#dc2626' })]);
  assert.deepEqual(restoreRules(second.rules, second)[0].props, { background: '#16a34a' });
  assert.throws(() => restoreRules(second.rules, first), (error) => error.status === 409);
  const removed = change(second.rules, [], 'all');
  assert.equal(removed.rules.length, 0);
  assert.deepEqual(restoreRules(removed.rules, removed)[0].props, { background: '#dc2626' });
});

test('an undo from the browser is checked like any other change', () => {
  const made = change([], [add({ background: '#16a34a' })]);
  const before = [{ id: made.rules[0].id, rule: { ...made.rules[0], props: { background: 'url(x)' } } }];
  assert.deepEqual(restoreRules(made.rules, { before, after: made.after }), []);
});

test('what is stored is read safely, and there is a limit', () => {
  const [rule] = change([], [add({ color: '#123456' })]).rules;
  assert.equal(parseRules(JSON.stringify([rule, { ...rule, target: 'gone.element' }, 'x', null])).length, 1);
  assert.deepEqual(parseRules('not json'), []);
  assert.deepEqual(parseRules({}), []);
  const many = Array.from({ length: MAX_RULES + 1 }, (_, index) => {
    const selector = `.made-up-${index}`;
    return { target: elementIdFor(selector), label: 'x', kind: 'text', selector, props: { italic: true } };
  });
  assert.throws(() => change([], many), new RegExp(String(MAX_RULES)));
});

test('contrast is measured with the palette colours and what the element had', () => {
  const now = { fg: '#111111', bg: '#ffffff' };
  const palette = { primary: '#1d4ed8', surface: '#ffffff' };
  assert.ok(textContrast({ color: '#eeeeee' }, { palette, now }) < 1.3);
  assert.ok(textContrast({ background: 'primary', color: 'surface' }, { palette, now }) > 6);
  assert.equal(textContrast({ background: '#123456' }, { palette, now: undefined }), null);
});
