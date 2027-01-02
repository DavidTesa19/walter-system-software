// Úpravy prvků: one user's own look for single elements of the app, on top of
// the palette (a green "+ Přidat", a dark table header, bigger column names).
//
// A change is stored as data, never as CSS: which element, which properties,
// and where it holds (one screen or all, light or dark or both, normally or
// under the mouse). The CSS is built here from that data. Every value is
// checked against a short list of properties and a strict shape, and a
// selector from the browser may hold only tags, classes, ids, a few
// attributes and :nth-*: nothing that could close the rule, load a file
// (url()), or move, hide or cover parts of the app.

import crypto from 'node:crypto';
import { z } from 'zod/v4';
import { contrast } from '../palettes/aiPalette.js';
import { isPlainColor, sanitizeGradient } from '../palettes/gradients.js';
import { SCREEN_IDS, UI_SCREENS, elementById } from './catalog.js';

export const MAX_RULES = 150;

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

// Colours by their role in the palette: they follow the user's palette when it
// changes. `fill` is what a surface is painted with (a palette may use a
// gradient there), `color` the flat colour text and borders need.
const TOKENS = {
  primary: { label: 'primární barva palety', color: 'var(--color-primary)', fill: 'var(--fill-primary, var(--color-primary))' },
  accent: { label: 'akcent palety', color: 'var(--color-accent)', fill: 'var(--fill-accent, var(--color-accent))' },
  background: { label: 'pozadí palety', color: 'var(--color-background)' },
  surface: { label: 'povrch palety', color: 'var(--color-surface)', fill: 'var(--fill-surface, var(--color-surface))' },
  text: { label: 'barva textu palety', color: 'var(--color-text)' },
  muted: { label: 'doplňkový text palety', color: 'var(--color-text-muted)' },
  border: { label: 'rámeček palety', color: 'var(--color-border)' },
  success: { label: 'zelená aplikace', color: 'var(--color-success)' },
  warning: { label: 'oranžová aplikace', color: 'var(--color-warning)' },
  danger: { label: 'červená aplikace', color: 'var(--color-danger)' },
};
export const COLOR_TOKENS = Object.keys(TOKENS);

// The palette fonts (FONT_CHOICES), by family name.
export const UI_FONTS = {
  Inter: "'Inter', system-ui, sans-serif",
  Poppins: "'Poppins', 'Segoe UI', sans-serif",
  Manrope: "'Manrope', 'Segoe UI', system-ui, sans-serif",
  'Nunito Sans': "'Nunito Sans', 'Segoe UI', sans-serif",
  'Work Sans': "'Work Sans', 'Segoe UI', sans-serif",
  'Source Sans Pro': "'Source Sans Pro', 'Segoe UI', sans-serif",
  Montserrat: "'Montserrat', 'Segoe UI', sans-serif",
  Raleway: "'Raleway', 'Segoe UI', sans-serif",
};

const SHADOWS = {
  none: { css: 'none', label: 'bez stínu' },
  soft: { css: 'var(--color-shadow-sm)', label: 'jemný' },
  medium: { css: 'var(--color-shadow-md)', label: 'střední' },
  strong: { css: 'var(--color-shadow-lg)', label: 'výrazný' },
};

const colorValue = z
  .string()
  .trim()
  .max(64)
  .refine((value) => value in TOKENS || isPlainColor(value), { message: 'Barva je #rrggbb, rgb(), hsl(), nebo název barvy palety.' })
  .describe('#rrggbb, nebo barva palety: primary, accent, background, surface, text, muted, border, success, warning, danger.');

const gradientValue = z
  .object({
    type: z.enum(['linear', 'radial', 'conic']).optional(),
    angle: z.number().min(0).max(360).optional().describe('Směr ve stupních; 90 = zleva doprava, 180 = shora dolů.'),
    stops: z.array(z.object({ color: z.string().max(64), position: z.number().min(0).max(100) }).strict()).min(2).max(8),
  })
  .strict()
  .refine((value) => value.stops.every((stop) => isPlainColor(stop.color)), { message: 'Barvy přechodu piš jako #rrggbb.' });

const px = (min, max) => z.number().min(min).max(max);

/** What can be changed on an element. null takes the property back. */
export const styleProps = z
  .object({
    color: colorValue.nullable().optional().describe('Barva textu a ikony.'),
    background: z
      .union([z.literal('transparent'), colorValue, gradientValue])
      .nullable()
      .optional()
      .describe('Výplň: barva, transparent, nebo přechod.'),
    border_color: z.union([z.literal('transparent'), colorValue]).nullable().optional(),
    border_width: px(0, 8).nullable().optional().describe('px; prvek bez rámečku ho potřebuje, aby byl border_color vidět.'),
    border_style: z.enum(['solid', 'dashed', 'dotted']).nullable().optional(),
    radius: px(0, 999).nullable().optional().describe('Zaoblení rohů v px; 999 = pilulka.'),
    font: z.enum(Object.keys(UI_FONTS)).nullable().optional(),
    font_size: px(9, 40).nullable().optional().describe('px; běžný text má 13.'),
    font_weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).nullable().optional(),
    italic: z.boolean().nullable().optional(),
    underline: z.boolean().nullable().optional(),
    uppercase: z.boolean().nullable().optional(),
    letter_spacing: px(-1, 6).nullable().optional().describe('px'),
    shadow: z.enum(Object.keys(SHADOWS)).nullable().optional(),
    opacity: px(0.3, 1).nullable().optional(),
    padding_x: px(0, 48).nullable().optional().describe('Vnitřní okraj vlevo a vpravo v px.'),
    padding_y: px(0, 32).nullable().optional().describe('Vnitřní okraj nahoře a dole v px.'),
    height: px(20, 80).nullable().optional().describe('Výška v px (tlačítka, pole).'),
  })
  .strict();

const PROP_KEYS = Object.keys(styleProps.shape);

// ---------------------------------------------------------------------------
// Selectors from the browser
// ---------------------------------------------------------------------------

// tag.class#id[attr="value"]:nth-of-type(2), joined by a space or " > ".
const SIMPLE = String.raw`(?:\.[A-Za-z_][\w-]*|#[A-Za-z_][\w-]*|\[(?:data-ui|col-id|role|type|aria-label|title)="[^"\\<>{};]{1,80}"\]|:nth-(?:of-type|child)\([1-9]\d{0,2}\))`;
const COMPOUND = String.raw`(?:[a-z][a-z0-9-]{0,30}${SIMPLE}*|${SIMPLE}+)`;
const SELECTOR = new RegExp(String.raw`^${COMPOUND}(?:(?: | > )${COMPOUND})*$`, 'u');
// The whole page: a change there is a palette, not an element.
const TOO_WIDE = /^(?:html|body|#root|div|span|p|main|section|button|a|input|svg)$/;

export const isSafeSelector = (value) =>
  typeof value === 'string' && value.length <= 400 && SELECTOR.test(value) && !TOO_WIDE.test(value);

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export const ELEMENT_KINDS = ['button', 'link', 'tab', 'menu', 'heading', 'text', 'input', 'header', 'column', 'row', 'chip', 'box'];
const CLICKABLE = new Set(['button', 'link', 'tab', 'menu']);
// A whole area holds parts with colours of their own on purpose; everything
// else is one thing, and its inner spans take what is set on it.
const AREAS = new Set(['box', 'row']);

const shortHash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 8);

/** The id of an element found on the screen: the same selector always gets the
 *  same id, so it still means the same element in the next message. */
export const elementIdFor = (selector) => `e_${shortHash(selector)}`;

export const ruleIdFor = ({ target, screen, mode, state }) =>
  `r_${shortHash([target, screen ?? '*', mode ?? '*', state ?? 'normal'].join('|'))}`;

const ruleInput = z
  .object({
    target: z.string().min(1).max(60),
    label: z.string().trim().min(1).max(120),
    kind: z.enum(ELEMENT_KINDS),
    selector: z.string().max(400).nullable().optional(),
    screen: z.enum(SCREEN_IDS).nullable().optional(),
    mode: z.enum(['light', 'dark']).nullable().optional(),
    state: z.enum(['normal', 'hover']).optional(),
    props: styleProps,
  })
  .strict();

export class UiStyleError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const selectorsOf = (rule) => elementById(rule.target)?.selectors ?? (rule.selector ? [rule.selector] : []);

// ag-Grid lays its rows and cells out itself: a height or a vertical padding
// from outside puts rows over one another. Elsewhere a height is for controls
// only; on a panel it would fold the whole panel up.
const SIZED_KINDS = new Set(['button', 'link', 'tab', 'menu', 'input', 'chip']);
function checkSizes(rule) {
  const grid = selectorsOf(rule).some((selector) => /(^|[\s>])[^\s>]*\.ag-[^\s>]*$/.test(selector));
  if (grid && (rule.props.height || rule.props.padding_y)) {
    throw new UiStyleError('Výšku řádků a buněk tabulky měnit nejde, tabulka by se rozsypala. Jde změnit písmo, barvy, rámeček a okraje po stranách.');
  }
  if (rule.props.height && !SIZED_KINDS.has(rule.kind)) {
    throw new UiStyleError('Výška jde nastavit jen u tlačítek, záložek, štítků a polí.');
  }
}

const cleanProps = (props) => {
  const clean = {};
  for (const key of PROP_KEYS) {
    const value = props[key];
    if (value === undefined || value === null) continue;
    if (key === 'background' && typeof value === 'object') {
      const gradient = sanitizeGradient(value);
      if (gradient) clean[key] = gradient;
    } else clean[key] = value;
  }
  return clean;
};

/** One incoming change as a stored rule; throws UiStyleError when it is not one. */
export function readRule(raw) {
  const parsed = ruleInput.safeParse(raw);
  if (!parsed.success) throw new UiStyleError(parsed.error.issues[0]?.message ?? 'Neplatná úprava prvku.');
  const { target, label, screen = null, mode = null, state = 'normal', props } = parsed.data;
  const known = elementById(target);
  let selector = null;
  if (!known) {
    selector = parsed.data.selector ?? '';
    if (!isSafeSelector(selector) || elementIdFor(selector) !== target) throw new UiStyleError('Neznámý prvek.');
  }
  const rule = {
    id: ruleIdFor({ target, screen, mode, state }),
    target,
    label: known?.label ?? label,
    kind: known?.kind ?? parsed.data.kind,
    selector,
    screen,
    mode,
    state,
    props,
  };
  checkSizes(rule);
  return rule;
}

/** What is stored, made safe to use; entries that are not rules are dropped. */
export function parseRules(stored) {
  let list = stored;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const rules = [];
  for (const item of list.slice(0, MAX_RULES)) {
    try {
      const { id: _id, updatedAt, ...raw } = item ?? {};
      void _id;
      const rule = readRule(raw);
      const props = cleanProps(rule.props);
      if (Object.keys(props).length) rules.push({ ...rule, props, updatedAt: typeof updatedAt === 'string' ? updatedAt : null });
    } catch {
      // A catalog entry or a property that no longer exists.
    }
  }
  return rules;
}

/**
 * Applies changes to a list of rules. `set`: incoming rules, merged into the
 * one with the same id (a null property is taken back; a rule left with none
 * goes away). `remove`: rule ids, or 'all'. Returns the new list and, for the
 * undo, each touched rule before and after (null = there was none).
 */
export function applyChanges(rules, { set = [], remove = [] }, now = new Date().toISOString()) {
  const next = new Map(rules.map((rule) => [rule.id, rule]));
  const touched = new Set();
  for (const id of remove === 'all' ? [...next.keys()] : remove) {
    if (!next.has(id)) continue;
    touched.add(id);
    next.delete(id);
  }
  for (const raw of set) {
    const rule = readRule(raw);
    const merged = { ...(next.get(rule.id)?.props ?? {}) };
    for (const key of PROP_KEYS) {
      if (rule.props[key] === null) delete merged[key];
      else if (rule.props[key] !== undefined) merged[key] = rule.props[key];
    }
    const props = cleanProps(merged);
    touched.add(rule.id);
    // Last in the list: where two changes reach one element, the newest wins.
    next.delete(rule.id);
    if (Object.keys(props).length) next.set(rule.id, { ...rule, props, updatedAt: now });
  }
  if (next.size > MAX_RULES) throw new UiStyleError(`Úprav prvků může být nejvýš ${MAX_RULES}. Některé nejdřív zrušte v Motivech.`);
  const before = new Map(rules.map((rule) => [rule.id, rule]));
  return {
    rules: [...next.values()],
    before: [...touched].map((id) => ({ id, rule: before.get(id) ?? null })),
    after: [...touched].map((id) => ({ id, rule: next.get(id) ?? null })),
  };
}

const sameRule = (left, right) => {
  if (!left || !right) return !left && !right;
  const ordered = (props) => JSON.stringify(PROP_KEYS.map((key) => props?.[key] ?? null));
  return ordered(left.props) === ordered(right.props);
};

/**
 * An undo: puts the `before` rules back, only when every one of them still
 * looks the way the change left it (a later change is never thrown away).
 */
export function restoreRules(rules, { before, after }) {
  const current = new Map(rules.map((rule) => [rule.id, rule]));
  for (const { id, rule } of after) {
    if (!sameRule(current.get(id) ?? null, rule)) {
      throw new UiStyleError('Tento prvek se mezitím změnil znovu. Vraťte nejdřív novější úpravu.', 409);
    }
  }
  for (const { id, rule } of before) {
    if (rule) current.set(id, rule);
    else current.delete(id);
  }
  return parseRules([...current.values()]);
}

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------

const flat = (value) => TOKENS[value]?.color ?? value;
const fill = (value) => TOKENS[value]?.fill ?? flat(value);

const gradientText = (gradient) => {
  const stops = gradient.stops.map((stop) => `${stop.color} ${stop.position}%`).join(', ');
  if (gradient.type === 'radial') return `radial-gradient(${gradient.shape} at ${gradient.x}% ${gradient.y}%, ${stops})`;
  if (gradient.type === 'conic') return `conic-gradient(from ${gradient.angle}deg at ${gradient.x}% ${gradient.y}%, ${stops})`;
  return `linear-gradient(${gradient.angle}deg, ${stops})`;
};

const paint = (value) => (typeof value === 'object' ? gradientText(value) : fill(value));

function declarations(props) {
  const lines = [];
  const add = (name, value) => lines.push(`${name}: ${value} !important;`);
  if (props.color) add('color', flat(props.color));
  if (props.background) add('background', paint(props.background));
  if (props.border_width !== undefined) {
    add('border-width', `${props.border_width}px`);
    add('border-style', props.border_style ?? 'solid');
  } else if (props.border_style) add('border-style', props.border_style);
  if (props.border_color) add('border-color', flat(props.border_color));
  if (props.radius !== undefined) add('border-radius', `${props.radius}px`);
  if (props.font) add('font-family', UI_FONTS[props.font]);
  if (props.font_size) add('font-size', `${props.font_size}px`);
  if (props.font_weight) add('font-weight', String(props.font_weight));
  if (props.italic !== undefined) add('font-style', props.italic ? 'italic' : 'normal');
  if (props.underline !== undefined) add('text-decoration', props.underline ? 'underline' : 'none');
  if (props.uppercase !== undefined) add('text-transform', props.uppercase ? 'uppercase' : 'none');
  if (props.letter_spacing !== undefined) add('letter-spacing', `${props.letter_spacing}px`);
  if (props.shadow) add('box-shadow', SHADOWS[props.shadow].css);
  if (props.opacity !== undefined) add('opacity', String(props.opacity));
  if (props.padding_x !== undefined) {
    add('padding-left', `${props.padding_x}px`);
    add('padding-right', `${props.padding_x}px`);
  }
  if (props.padding_y !== undefined) {
    add('padding-top', `${props.padding_y}px`);
    add('padding-bottom', `${props.padding_y}px`);
  }
  if (props.height) {
    add('height', `${props.height}px`);
    add('min-height', `${props.height}px`);
  }
  return lines;
}

// What an area holds (small print, fields, cards, lines) takes its colours from
// the palette's variables. Given a text colour and a fill, the area gets its own
// set of them, all mixed from those two, so nothing inside turns unreadable: no
// dark text on a dark card, no light field under light text.
function areaVariables({ color, background }, grid) {
  if (!color) return [];
  const text = flat(color);
  const surface = typeof background === 'object' ? background.stops[0].color : background && background !== 'transparent' ? flat(background) : null;
  // A variable set from itself would mean nothing.
  if (/--(color|fill)-(text|surface|background|border)/.test(`${text} ${surface}`)) return [];
  const mix = (share) => `color-mix(in srgb, ${text} ${share}%, ${surface ?? 'transparent'})`;
  const values = { '--color-text': text, '--color-text-muted': mix(72), '--color-muted': mix(72) };
  if (surface) {
    for (const name of ['--color-surface', '--fill-surface', '--color-background', '--fill-background']) values[name] = surface;
    Object.assign(values, {
      '--color-surface-alt': mix(5),
      '--color-surface-muted': mix(7),
      '--color-surface-hover': mix(10),
      '--color-border': mix(20),
      '--color-border-strong': mix(34),
      '--color-primary-soft': `color-mix(in srgb, var(--color-primary) 24%, ${surface})`,
      '--color-primary-text': `color-mix(in srgb, var(--color-primary) 45%, ${text})`,
      '--color-accent-soft': `color-mix(in srgb, var(--color-accent) 24%, ${surface})`,
      '--color-accent-text': `color-mix(in srgb, var(--color-accent) 45%, ${text})`,
    });
    if (grid) {
      Object.assign(values, {
        '--ag-background-color': surface,
        '--ag-odd-row-background-color': surface,
        '--ag-foreground-color': text,
        '--ag-header-background-color': mix(6),
        '--ag-header-foreground-color': mix(72),
        '--ag-border-color': mix(20),
        '--ag-row-border-color': mix(14),
        '--ag-row-hover-color': mix(10),
      });
    }
  }
  return Object.entries(values).map(([name, value]) => `${name}: ${value} !important;`);
}

// ag-Grid paints a row under the mouse with a layer of its own over the row.
const rowHover = ({ background, color }, isHover) => {
  if (typeof background === 'object' || background === 'transparent') return 'transparent';
  return isHover ? flat(background) : `color-mix(in srgb, ${flat(background)} 90%, ${color ? flat(color) : 'var(--color-text)'})`;
};

// The label and icon inside a clickable element follow it, except small
// bubbles with a fill of their own (counts, badges, dots).
const INNER = ':is(span, strong, b, em, svg, .ag-header-cell-label):not([class*="badge"], [class*="count"], [class*="dot"], [class*="kbd"])';
const INHERITED = { color: 'color', font: 'font-family', font_size: 'font-size', font_weight: 'font-weight' };

// :root three times outweighs the app's own rules that use !important too.
const scopeOf = (rule) =>
  `:root:root:root${rule.mode ? `[data-theme="${rule.mode}"]` : ''}${rule.screen ? `[data-screen="${rule.screen}"]` : ''}`;

const PAINT = new Set(['color', 'background', 'border_color', 'border_width', 'border_style', 'shadow', 'opacity']);
const pick = (props, wanted) => Object.fromEntries(Object.entries(props).filter(([key]) => wanted(key)));

const add = (list, scope, selectors, lines) => {
  if (lines.length) list.push(`${selectors.map((selector) => `${scope} ${selector}`).join(',\n')} {\n  ${lines.join('\n  ')}\n}`);
};

/** The style sheet for a user's rules. */
export function buildCss(rules) {
  const ids = new Set(rules.map((rule) => rule.id));
  // In this order: what an element looks like, the automatic shades under the
  // mouse, and the hover looks the user set.
  const normal = [];
  const shades = [];
  const hover = [];
  for (const rule of rules) {
    const element = elementById(rule.target);
    const selectors = selectorsOf(rule);
    if (!selectors.length) continue;
    const scope = scopeOf(rule);
    const isHover = rule.state === 'hover';
    // A table row is up to three elements side by side (the pinned columns);
    // ag-Grid marks all of them when the mouse is over one.
    const isGridRow = rule.kind === 'row' && selectors.every((selector) => /\.ag-row[\w-]*(\[[^\]]*\])*$/.test(selector));
    const over = isGridRow ? '.ag-row-hover' : ':hover';
    const state = isHover ? over : '';
    const write = (list, tail, lines) => add(list, scope, selectors.map((selector) => `${selector}${tail}`), lines);
    const parts = element?.rest
      ? [
          { tail: element.rest, props: pick(rule.props, (key) => PAINT.has(key)) },
          { tail: '', props: pick(rule.props, (key) => !PAINT.has(key)) },
        ]
      : [{ tail: '', props: rule.props }];
    for (const { tail, props } of parts) {
      const list = isHover ? hover : normal;
      write(list, `${tail}${state}`, [
        ...declarations(props),
        ...(props.background && element?.underBackground ? [element.underBackground] : []),
        ...(AREAS.has(rule.kind) && !element?.keepInside ? areaVariables(props, element?.grid) : []),
        ...(isGridRow && props.background ? [`--ag-row-hover-color: ${rowHover(props, isHover)} !important;`] : []),
      ]);
      if (props.background && element?.alsoBackground) add(list, scope, element.alsoBackground, declarations({ background: props.background }));
      if (props.background && element?.clear) add(list, scope, element.clear, ['background: transparent !important;']);
      const inherited = Object.entries(INHERITED).filter(([key]) => props[key] !== undefined);
      const inherit = inherited.map(([, name]) => `${name}: inherit !important;`);
      if (element?.text && inherited.length) {
        // Not through the panel's own class: a later change to one of these
        // texts has to weigh the same to win.
        const inside = isHover ? element.text.map((selector) => `${selectors[0]}${over} ${selector}`) : element.text;
        add(list, scope, inside, declarations(pick(props, (key) => key in INHERITED)));
        add(list, scope, inside.map((selector) => `${selector} ${INNER}`), inherit);
      }
      if (!AREAS.has(rule.kind)) write(list, `${tail}${state} ${INNER}`, inherit);
      if (!CLICKABLE.has(rule.kind)) continue;
      // A new background would stay the same under the mouse; it gets a
      // shade, unless the user set one.
      const background = isHover ? null : props.background;
      if (!background || ids.has(ruleIdFor({ ...rule, state: 'hover' }))) continue;
      write(shades, `${tail}:hover`, [
        typeof background === 'object'
          ? 'filter: brightness(0.95) !important;'
          : background === 'transparent'
            ? 'background: color-mix(in srgb, var(--color-text) 8%, transparent) !important;'
            : `background: color-mix(in srgb, ${flat(background)} 88%, var(--color-text)) !important;`,
      ]);
    }
  }
  return [...normal, ...shades, ...hover].join('\n');
}

/** The fonts the rules use, for the browser to load. */
export const fontsOf = (rules) => [...new Set(rules.flatMap((rule) => (rule.props.font ? [UI_FONTS[rule.props.font]] : [])))];

// ---------------------------------------------------------------------------
// In words (cards, Motivy, Jarvis)
// ---------------------------------------------------------------------------

const PROP_LABELS = {
  color: 'Text',
  background: 'Výplň',
  border_color: 'Rámeček',
  border_width: 'Tloušťka rámečku',
  border_style: 'Styl rámečku',
  radius: 'Zaoblení',
  font: 'Písmo',
  font_size: 'Velikost písma',
  font_weight: 'Tučnost',
  italic: 'Kurzíva',
  underline: 'Podtržení',
  uppercase: 'Velká písmena',
  letter_spacing: 'Mezery mezi písmeny',
  shadow: 'Stín',
  opacity: 'Průhlednost',
  padding_x: 'Okraj vlevo a vpravo',
  padding_y: 'Okraj nahoře a dole',
  height: 'Výška',
};
const BORDER_STYLES = { solid: 'plný', dashed: 'čárkovaný', dotted: 'tečkovaný' };
const COLOR_PROPS = new Set(['color', 'background', 'border_color']);

const describeValue = (key, value) => {
  if (value && typeof value === 'object') return `přechod (${value.stops.map((stop) => stop.color).join(' → ')})`;
  if (value === 'transparent') return 'průhledná';
  if (COLOR_PROPS.has(key)) return TOKENS[value]?.label ?? value;
  if (key === 'border_style') return BORDER_STYLES[value];
  if (key === 'shadow') return SHADOWS[value].label;
  if (key === 'opacity') return `${Math.round(value * 100)} %`;
  if (typeof value === 'boolean') return value ? 'ano' : 'ne';
  if (key === 'font' || key === 'font_weight') return String(value);
  return `${String(value).replace('.', ',')} px`;
};

/** A swatch for the card: a colour or gradient to paint it with. */
const swatchOf = (key, value) => (COLOR_PROPS.has(key) && value !== 'transparent' ? paint(value) : undefined);

/** A rule's properties as rows: { key, label, text, swatch? }. */
export const describeProps = (props) =>
  PROP_KEYS.filter((key) => props?.[key] !== undefined && props[key] !== null).map((key) => {
    const swatch = swatchOf(key, props[key]);
    return { key, label: PROP_LABELS[key], text: describeValue(key, props[key]), ...(swatch ? { swatch } : {}) };
  });

/** Where a rule holds: "jen Kalendář · tmavý režim · při najetí myší". */
export const describeScope = (rule) =>
  [
    rule.screen ? `jen ${UI_SCREENS[rule.screen]}` : null,
    rule.mode === 'dark' ? 'tmavý režim' : rule.mode === 'light' ? 'světlý režim' : null,
    rule.state === 'hover' ? 'při najetí myší' : null,
  ]
    .filter(Boolean)
    .join(' · ');

/** Rules as the API returns them: with the texts the screens show. */
export const describeRules = (rules) =>
  rules.map((rule) => ({ ...rule, where: describeScope(rule), changes: describeProps(rule.props) }));

// ---------------------------------------------------------------------------
// Contrast
// ---------------------------------------------------------------------------

const clamp255 = (value) => Math.min(255, Math.max(0, Math.round(value)));
const hexOf = (channels) => `#${channels.map((value) => clamp255(value).toString(16).padStart(2, '0')).join('')}`;

/** A plain colour as #rrggbb (its alpha ignored), or null. */
export function solidHex(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!isPlainColor(text)) return null;
  if (text.startsWith('#')) {
    const digits = text.slice(1);
    const full = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits;
    return `#${full.slice(0, 6)}`;
  }
  const numbers = text.slice(text.indexOf('(') + 1).match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
  if (numbers.length < 3) return null;
  if (text.startsWith('rgb')) return hexOf(numbers.slice(0, 3));
  const [hue, saturation, lightness] = [((numbers[0] % 360) + 360) % 360, numbers[1] / 100, numbers[2] / 100];
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset) => {
    const k = (offset + hue / 30) % 12;
    return 255 * (lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return hexOf([channel(0), channel(8), channel(4)]);
}

/**
 * How well an element's text reads once changed (the worst stop of a
 * gradient), or null when a colour is not known. `palette` holds the
 * current palette's colours for the named ones, `now` what the browser
 * measured on the element ({ fg, bg }).
 */
export function textContrast(props, { palette = {}, now = {} } = {}) {
  const resolve = (value) => solidHex(value in TOKENS ? palette[value] : value);
  const ink = props.color ? resolve(props.color) : solidHex(now.fg);
  const ground = props.background && props.background !== 'transparent' ? props.background : now.bg;
  if (!ink || !ground) return null;
  const grounds = (typeof ground === 'object' ? ground.stops.map((stop) => stop.color) : [ground]).map(resolve);
  if (grounds.some((value) => !value)) return null;
  return Math.min(...grounds.map((value) => contrast(ink, value)));
}
