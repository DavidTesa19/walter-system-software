// Jarvis and the look of the app: colour palettes and single elements.
//
// Palettes: Jarvis only proposes one. The browser puts it on at once as a
// try-out (nothing is saved), and the user's "Uložit" on the card saves it
// through the normal palette routes as the user. Jarvis itself cannot write
// palettes: the database refuses the AI agent there (AGENT_FORBIDDEN_TABLES,
// safety/tables.js), and it stays that way.
//
// Single elements (ui-styles/): the user's own small changes, made at once,
// with "Vrátit zpět" on the card, like an edit in the calendar. An undo never
// throws away a later change.

import crypto from 'node:crypto';
import { z } from 'zod/v4';
import { checkProposal } from '../palettes/aiPalette.js';
import { GRADIENT_SLOTS, isPlainColor, parseGradients, sanitizeGradient } from '../palettes/gradients.js';
import { SCREEN_IDS, UI_ELEMENTS, UI_SCREENS, elementById } from '../ui-styles/catalog.js';
import {
  ELEMENT_KINDS,
  UI_FONTS,
  describeProps,
  describeScope,
  elementIdFor,
  isSafeSelector,
  solidHex,
  textContrast,
} from '../ui-styles/rules.js';
import { normalizeText, truncate } from './catalog.js';

export class LookError extends Error {}

// ---------------------------------------------------------------------------
// What the browser shows (body.ui of a question)
// ---------------------------------------------------------------------------

const plainColor = z.string().max(64).refine(isPlainColor);
const uiElement = z.object({
  selector: z.string().max(400).refine(isSafeSelector),
  group: z.string().max(400).refine(isSafeSelector).optional(),
  count: z.number().int().min(1).max(100000).optional(),
  kind: z.enum(ELEMENT_KINDS),
  label: z.string().max(120),
  fg: plainColor.optional().catch(undefined),
  bg: plainColor.optional().catch(undefined),
  size: z.number().min(1).max(200).optional().catch(undefined),
});

const MAX_ELEMENTS = 400;
const cleanLabel = (value) => String(value ?? '').replace(/[<>\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// Anything malformed is left out one by one: one odd element on a page must
// not cost the user the whole question.
const readElement = (raw, screen) => {
  const parsed = uiElement.safeParse(raw);
  if (!parsed.success) return null;
  return { ...parsed.data, id: elementIdFor(parsed.data.selector), label: cleanLabel(parsed.data.label) || 'bez popisku', screen };
};
const readScreen = (value) => (SCREEN_IDS.includes(value) ? value : null);

/** The browser's `ui` as the tools use it; always an object. */
export function readUi(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const colors = {};
  for (const [key, value] of Object.entries(source.colors && typeof source.colors === 'object' ? source.colors : {}).slice(0, 20)) {
    if (/^[a-z]{1,20}$/.test(key) && typeof value === 'string' && isPlainColor(value)) colors[key] = value;
  }
  const elements = [];
  for (const shown of Array.isArray(source.screens) ? source.screens.slice(0, 5) : []) {
    const screen = readScreen(shown?.id);
    for (const item of Array.isArray(shown?.elements) ? shown.elements : []) {
      if (elements.length >= MAX_ELEMENTS) break;
      const element = readElement(item, screen);
      if (element) elements.push(element);
    }
  }
  const screen = readScreen(source.screen);
  const picked = source.picked ? readElement(source.picked.element, screen) : null;
  const around = picked
    ? (Array.isArray(source.picked.around) ? source.picked.around : []).slice(0, 3).map((item) => readElement(item, screen)).filter(Boolean)
    : [];
  return { theme: source.theme === 'dark' ? 'dark' : 'light', screen, colors, elements, picked, around };
}

const KIND_LABELS = {
  button: 'tlačítko',
  link: 'odkaz',
  tab: 'záložka',
  menu: 'položka menu',
  heading: 'nadpis',
  text: 'text',
  input: 'pole',
  header: 'název sloupce',
  column: 'sloupec tabulky',
  row: 'řádek',
  chip: 'štítek',
  box: 'plocha',
};
const elementText = (element) => `${KIND_LABELS[element.kind]} „${element.label}“`;
const hexText = (value) => solidHex(value) ?? undefined;

/** The lines about the look for the <kontext> block. */
export function uiContextLines(ui) {
  const lines = [`Vzhled aplikace: ${ui.theme === 'dark' ? 'tmavý' : 'světlý'} režim`];
  if (ui.picked) {
    const colors = [ui.picked.fg && `text ${hexText(ui.picked.fg)}`, ui.picked.bg && `výplň ${hexText(ui.picked.bg)}`].filter(Boolean).join(', ');
    const around = ui.around.length ? `; kolem něj: ${ui.around.map((item) => `${elementText(item)} (${item.id})`).join(', ')}` : '';
    lines.push(`Vybraný prvek (uživatel na něj ukázal myší, „tohle“ myslí jeho): ${elementText(ui.picked)}, target ${ui.picked.id}${colors ? `, ${colors}` : ''}${around}`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Finding an element
// ---------------------------------------------------------------------------

// Czech endings: words match on their first letters ("tlačítka" / "tlačítko").
const stem = (word) => (word.length > 5 ? word.slice(0, Math.max(5, word.length - 2)) : word);
const scoreFor = (query) => {
  const words = normalizeText(query).split(/[^a-z0-9+]+/).filter((word) => word.length > 1).map(stem);
  return (text) => {
    const haystack = normalizeText(text);
    return words.filter((word) => haystack.includes(word)).length;
  };
};

const shownElement = (element) => ({
  target: element.id,
  prvek: elementText(element),
  ...(element.fg ? { text: hexText(element.fg) } : {}),
  ...(element.bg ? { vypln: hexText(element.bg) } : {}),
  ...(element.size ? { pismo: `${element.size} px` } : {}),
  ...(element.group && element.count > 1 ? { stejnych: element.count } : {}),
});

export const describeSaved = (rules) =>
  rules.map((rule) => ({
    id: rule.id,
    target: rule.target,
    prvek: rule.label,
    plati: [rule.mode ? null : 'světlý i tmavý režim', rule.where].filter(Boolean).join(' · '),
    zmeny: rule.changes.map((change) => `${change.label}: ${change.text}`).join(', '),
  }));

const MAX_FOUND = 40;

/** What the ui_elements tool answers. */
export function findElements(ui, { query, saved }) {
  const score = query ? scoreFor(query) : null;
  const ranked = (items, text) => {
    if (!score) return items;
    const scored = items.map((item) => ({ item, points: score(text(item)) })).filter(({ points }) => points > 0);
    const best = Math.max(0, ...scored.map(({ points }) => points));
    return scored.filter(({ points }) => points >= Math.max(1, best - 1)).sort((a, b) => b.points - a.points).map(({ item }) => item);
  };
  const found = ranked(ui.elements, (element) => `${KIND_LABELS[element.kind]} ${element.label} ${element.screen ? UI_SCREENS[element.screen] : ''}`);
  const byScreen = {};
  for (const element of found.slice(0, MAX_FOUND)) {
    const name = element.screen ? UI_SCREENS[element.screen] : 'Aplikace';
    (byScreen[name] ??= []).push(shownElement(element));
  }
  const named = score ? ranked(UI_ELEMENTS, (element) => `${KIND_LABELS[element.kind]} ${element.label}`).slice(0, 12) : [];
  return {
    rezim: ui.theme === 'dark' ? 'tmavý' : 'světlý',
    obrazovka: ui.screen ? UI_SCREENS[ui.screen] : null,
    barvy_palety: Object.fromEntries(Object.entries(ui.colors).map(([key, value]) => [key, hexText(value)])),
    na_obrazovkach: byScreen,
    ...(found.length > MAX_FOUND ? { dalsich: found.length - MAX_FOUND } : {}),
    ...(named.length ? { pojmenovane: named.map((element) => ({ target: element.id, prvek: element.label })) } : {}),
    ulozene_upravy: describeSaved(saved),
    ...(score && !found.length && !named.length
      ? { rada: 'Nic takového nevidím. Zkus jiné slovo, nebo ať uživatel prvek ukáže tlačítkem „Ukázat prvek“ vedle zprávy.' }
      : {}),
  };
}

const PLURALS = {
  button: 'Všechna tlačítka jako', link: 'Všechny odkazy jako', tab: 'Všechny záložky jako', menu: 'Všechny položky jako',
  heading: 'Všechny nadpisy jako', text: 'Všechny texty jako', input: 'Všechna pole jako', header: 'Všechny názvy sloupců jako',
  column: 'Všechny sloupce jako', row: 'Všechny řádky jako', chip: 'Všechny štítky jako', box: 'Všechny plochy jako',
};
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** A target id as { target, label, kind, selector, now? }; throws LookError. */
export function resolveTarget(target, { ui, saved, all = false }) {
  const named = elementById(target);
  if (named) return { target, label: named.label, kind: named.kind, selector: null };
  const shown = [ui.picked, ...ui.around, ...ui.elements].find((element) => element?.id === target);
  if (shown) {
    const now = { fg: shown.fg, bg: shown.bg };
    if (all && shown.group) {
      return { target: elementIdFor(shown.group), label: `${PLURALS[shown.kind]} „${shown.label}“`, kind: shown.kind, selector: shown.group, now };
    }
    return { target, label: capital(elementText(shown)), kind: shown.kind, selector: shown.selector, now };
  }
  const before = saved.find((rule) => rule.target === target);
  if (before) return { target, label: before.label, kind: before.kind, selector: before.selector };
  throw new LookError(`Prvek „${truncate(target, 60)}“ neznám. Použij target ze seznamu v popisu style_elements, z ui_elements, nebo vybraný prvek z kontextu.`);
}

const COLOR_PROPS = ['color', 'background', 'border_color'];
const isOwnColor = (value) => value && (typeof value === 'object' || value.startsWith?.('#') || value.includes?.('('));

/**
 * Light, dark or both (null). A colour given by its number is picked for what
 * the user sees now and may be unreadable in the other mode, so it holds only
 * there unless asked otherwise; palette colours, sizes and fonts hold in both.
 * A button (or tab, chip…) given both a fill and a text colour reads the same
 * on either background, so it holds in both too.
 */
export const modeFor = (requested, style, theme, kind) => {
  if (requested === 'both') return null;
  if (requested) return requested;
  if (style.color && style.background && style.background !== 'transparent' && !['box', 'row', 'column'].includes(kind)) return null;
  return COLOR_PROPS.some((key) => isOwnColor(style[key])) ? theme : null;
};

/** What to tell Jarvis about the text on a changed element, or null. */
export function readability(style, target, ui) {
  if (!style.color && !style.background) return null;
  const ratio = textContrast(style, { palette: ui.colors, now: target.now });
  if (ratio === null) {
    return style.background && style.background !== 'transparent' && !style.color
      ? 'Barvu textu jsi neměnil; jestli na nové výplni není čitelná, nastav i color.'
      : null;
  }
  const text = `kontrast textu ${ratio.toFixed(1)}:1`;
  if (ratio < 3) return `${text} – nečitelné, oprav barvu textu nebo výplně (potřeba aspoň 4.5:1), pokud to uživatel nechce výslovně takhle`;
  if (ratio < 4.5) return `${text} – hůř čitelné (doporučeno aspoň 4.5:1)`;
  return text;
}

/** The card an element change leaves in the conversation. */
export function styleCard({ title, before, after, reason }) {
  const rows = after.map(({ id, rule }) => {
    const previous = before.find((item) => item.id === id)?.rule ?? null;
    const shown = rule ?? previous;
    const gone = previous ? describeProps(previous.props).filter((item) => rule?.props[item.key] === undefined) : [];
    return {
      label: shown.label,
      where: describeScope(shown),
      changes: rule
        ? describeProps(rule.props).filter((item) => JSON.stringify(previous?.props[item.key]) !== JSON.stringify(rule.props[item.key]))
        : [],
      removed: gone.map((item) => item.label),
    };
  });
  return {
    id: crypto.randomUUID(),
    kind: 'style',
    title: truncate(title, 120),
    rows,
    before,
    after,
    ...(reason ? { reason: truncate(reason, 300) } : {}),
    createdAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Palettes
// ---------------------------------------------------------------------------

const COLOR_LABELS = {
  primary: 'Primární barva',
  accent: 'Akcent',
  background: 'Pozadí',
  surface: 'Povrch',
  text: 'Text',
  muted: 'Doplňkový text',
  border: 'Rámečky',
};
const COLOR_KEYS = Object.keys(COLOR_LABELS);
const FONT_LABELS = { heading: 'Nadpisy', subheading: 'Podnadpisy', body: 'Text' };
const FONT_KEYS = Object.keys(FONT_LABELS);
const familyOf = (stack) => String(stack ?? '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');
const parse = (value) => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};
const modeText = (mode) => (mode === 'dark' ? 'tmavý' : 'světlý');

// A stored palette with its colours as #rrggbb.
const readPalette = (row) => {
  const colors = parse(row.colors) ?? {};
  return {
    id: Number(row.id),
    name: row.name,
    mode: row.mode === 'dark' ? 'dark' : 'light',
    stored: colors,
    colors: Object.fromEntries(COLOR_KEYS.map((key) => [key, solidHex(colors[key]) ?? '#000000'])),
    typography: parse(row.typography) ?? {},
    gradients: parseGradients(row.gradients),
    isActive: Boolean(row.is_active),
  };
};

const paletteFacts = (palette) => ({
  nazev: palette.name,
  rezim: modeText(palette.mode),
  barvy: palette.colors,
  pisma: Object.fromEntries(FONT_KEYS.map((key) => [key, familyOf(palette.typography[key])])),
  ...(palette.gradients ? { prechody: palette.gradients } : {}),
});

/** What the palettes tool answers. */
export function describePalettes(rows, { theme, shared = null }) {
  return {
    rezim_ted: modeText(theme),
    moje_palety: rows.map(readPalette).map((palette) => ({ id: palette.id, ...paletteFacts(palette), pouziva_se: palette.isActive })),
    ...(shared
      ? { palety_kolegu: shared.slice(0, 30).map((row) => ({ ...paletteFacts(readPalette(row)), autor: row.owner_name, ...(row.is_shared ? { tymova: true } : {}) })) }
      : {}),
  };
}

const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Barva je #rrggbb.');
const fontName = z.enum(Object.keys(UI_FONTS));
const gradient = z
  .object({
    type: z.enum(['linear', 'radial', 'conic']).optional(),
    angle: z.number().min(0).max(360).optional(),
    stops: z.array(z.object({ color: hex, position: z.number().min(0).max(100) }).strict()).min(2).max(8),
  })
  .strict();

export const paletteInput = z
  .object({
    action: z.enum(['create', 'update', 'use']).describe('create = nová paleta, update = úprava uložené palety, use = přepnout na uloženou paletu beze změny.'),
    palette_id: z.number().int().positive().optional().describe('update a use: id z nástroje palettes.'),
    name: z.string().trim().min(1).max(40).optional().describe('create: krátký český název. update: jen když se má přejmenovat.'),
    mode: z.enum(['light', 'dark']).optional().describe('create: světlá nebo tmavá; když uživatel neřekne, vezmi režim z kontextu.'),
    colors: z
      .object(Object.fromEntries(COLOR_KEYS.map((key) => [key, hex.optional()])))
      .strict()
      .optional()
      .describe('create: všech 7 barev. update: jen ty, které se mění.'),
    fonts: z.object(Object.fromEntries(FONT_KEYS.map((key) => [key, fontName.optional()]))).strict().optional(),
    gradients: z
      .object(Object.fromEntries(GRADIENT_SLOTS.map((slot) => [slot, gradient.nullable().optional()])))
      .strict()
      .optional()
      .describe('Přechody místo plné barvy; null přechod zruší. Jen když o přechod uživatel stojí.'),
    accept_low_contrast: z.boolean().optional().describe('true jen když uživatel i přes upozornění chce hůř čitelné barvy.'),
    note: z.string().max(300).optional().describe('Jedna věta: z čeho barvy vycházejí nebo co se změnilo.'),
  })
  .strict();

/**
 * A palette proposal as a card. `rows`: the user's palettes as the API returns
 * them; `theme`: the mode on screen now. Throws LookError with what to fix.
 */
export function buildPaletteProposal(input, { rows, theme }) {
  const own = rows.map(readPalette);
  const card = { id: crypto.randomUUID(), kind: 'palette', action: input.action, createdAt: new Date().toISOString() };
  const note = input.note ? { note: truncate(input.note, 300) } : {};

  if (input.action === 'create') {
    const missing = COLOR_KEYS.filter((key) => !input.colors?.[key]);
    if (missing.length) throw new LookError(`Nová paleta potřebuje všech 7 barev; chybí: ${missing.join(', ')}.`);
    if (!input.name) throw new LookError('Dej paletě krátký název (name).');
    const mode = input.mode ?? theme;
    const fonts = own.find((palette) => palette.mode === mode && palette.isActive)?.typography ?? {};
    const typography = Object.fromEntries(FONT_KEYS.map((key) => [key, input.fonts?.[key] ? UI_FONTS[input.fonts[key]] : fonts[key] ?? UI_FONTS.Inter]));
    const problems = checkProposal({ colors: input.colors }, mode);
    if (problems.length && !input.accept_low_contrast) throw new LookError(`Oprav barvy a zavolej nástroj znovu:\n- ${problems.join('\n- ')}`);
    const gradients = Object.fromEntries(
      GRADIENT_SLOTS.flatMap((slot) => {
        const clean = sanitizeGradient(input.gradients?.[slot]);
        return clean ? [[slot, clean]] : [];
      })
    );
    return {
      ...card,
      title: input.name,
      palette: { name: input.name, mode, colors: input.colors, typography, gradients: Object.keys(gradients).length ? gradients : null },
      ...(problems.length ? { warnings: problems } : {}),
      ...note,
    };
  }

  const base = own.find((palette) => palette.id === input.palette_id);
  if (!base) throw new LookError('Tuto paletu uživatel nemá. Id zjisti nástrojem palettes.');
  const snapshot = { name: base.name, mode: base.mode, colors: base.stored, typography: base.typography, gradients: base.gradients };

  if (input.action === 'use') {
    if (base.isActive && base.mode === theme) throw new LookError('Tuto paletu už uživatel právě používá.');
    return { ...card, title: base.name, paletteId: base.id, palette: snapshot, ...note };
  }

  if (input.mode && input.mode !== base.mode) {
    throw new LookError('Režim uložené palety změnit nejde. Na tmavou nebo světlou verzi udělej novou paletu (create).');
  }
  const changed = COLOR_KEYS.filter((key) => input.colors?.[key] && input.colors[key].toLowerCase() !== base.colors[key]);
  const colors = Object.fromEntries(COLOR_KEYS.map((key) => [key, changed.includes(key) ? input.colors[key] : base.stored[key]]));
  const fonts = FONT_KEYS.filter((key) => input.fonts?.[key] && input.fonts[key] !== familyOf(base.typography[key]));
  const typography = { ...base.typography, ...Object.fromEntries(fonts.map((key) => [key, UI_FONTS[input.fonts[key]]])) };
  // A gradient would hide its slot's new flat colour, so it goes with the old
  // one, unless a gradient was asked for.
  const gradients = {};
  const gradientRows = [];
  for (const slot of GRADIENT_SLOTS) {
    const before = base.gradients?.[slot];
    const asked = input.gradients?.[slot];
    const clean = asked ? sanitizeGradient(asked) : null;
    const next = clean ?? (asked === null || changed.includes(slot) ? null : before ?? null);
    if (next) gradients[slot] = next;
    if (JSON.stringify(next ?? null) !== JSON.stringify(before ?? null)) {
      gradientRows.push({ label: `${COLOR_LABELS[slot]} – přechod`, fromText: before ? 'přechod' : 'bez přechodu', toText: next ? 'přechod' : 'bez přechodu' });
    }
  }
  const renamed = input.name && input.name !== base.name;
  const rowsOut = [
    ...(renamed ? [{ label: 'Název', fromText: base.name, toText: input.name }] : []),
    ...changed.map((key) => ({
      label: COLOR_LABELS[key],
      fromText: base.colors[key],
      toText: input.colors[key].toLowerCase(),
      fromSwatch: base.colors[key],
      toSwatch: input.colors[key].toLowerCase(),
    })),
    ...fonts.map((key) => ({ label: `Písmo – ${FONT_LABELS[key].toLowerCase()}`, fromText: familyOf(base.typography[key]), toText: input.fonts[key] })),
    ...gradientRows,
  ];
  if (!rowsOut.length) throw new LookError('Paleta už takhle vypadá, není co měnit.');
  const nextHex = { ...base.colors, ...Object.fromEntries(changed.map((key) => [key, input.colors[key]])) };
  // Only what this change would break: an older weak spot is the user's own.
  const old = new Set(checkProposal({ colors: base.colors }, base.mode).map((problem) => problem.split(' má kontrast')[0]));
  const problems = checkProposal({ colors: nextHex }, base.mode).filter((problem) => !old.has(problem.split(' má kontrast')[0]));
  if (problems.length && !input.accept_low_contrast) throw new LookError(`Oprav barvy a zavolej nástroj znovu:\n- ${problems.join('\n- ')}`);
  return {
    ...card,
    title: input.name ?? base.name,
    paletteId: base.id,
    palette: {
      name: input.name ?? base.name,
      mode: base.mode,
      colors,
      typography,
      gradients: Object.keys(gradients).length ? gradients : null,
    },
    base: { ...snapshot, isActive: base.isActive },
    changes: rowsOut,
    ...(problems.length ? { warnings: problems } : {}),
    ...note,
  };
}

// ---------------------------------------------------------------------------
// The cards afterwards
// ---------------------------------------------------------------------------

/** The newest decision on a card, or null while it stands as it was made. */
export const lookState = (cardId, transcript) => transcript.filter((item) => item.type === 'look_status' && item.id === cardId).at(-1)?.status ?? null;

// Which click may follow which state of a palette card. The saving itself
// happens in the browser, as the user; the server keeps what became of it.
const PALETTE_STEPS = { saved: [null, 'undone', 'discarded'], discarded: [null], undone: ['saved'] };
export const canRecordPalette = (status, state) => (PALETTE_STEPS[status] ?? []).includes(state);

const OUTCOME_TEXT = {
  saved: 'uživatel uložil a používá ji',
  discarded: 'uživatel zahodil, nic se neuložilo',
  undone: 'uživatel vrátil zpět',
  changed: 'vrácení neprovedeno, prvek se mezitím změnil',
  failed: 'vrácení se nepodařilo',
};

const cardText = (card) => (card.kind === 'palette' ? `Paleta „${card.title}“` : `Úprava vzhledu „${card.title}“`);

/** What became of the look cards since the last question, for <kontext>. */
export function lookOutcomes(transcript = []) {
  const lastQuestion = transcript.map((item) => item.type).lastIndexOf('question');
  const cards = transcript.filter((item) => item.type === 'look' && item.card).map((item) => item.card);
  const lines = [];
  transcript.forEach((item, index) => {
    if (item.type !== 'look_status' || index <= lastQuestion) return;
    const card = cards.find((entry) => entry.id === item.id);
    if (card) lines.push(`${cardText(card)}: ${OUTCOME_TEXT[item.status] ?? item.status}`);
  });
  const open = cards.filter((card) => card.kind === 'palette' && lookState(card.id, transcript) === null).at(-1);
  if (open) lines.push(`${cardText(open)}: zatím jen vyzkoušená, čeká na uložení`);
  return lines.slice(-8);
}
