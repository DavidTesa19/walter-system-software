// What of the app is on the screen, for Jarvis: every button, tab, heading,
// column… with its words, colours and a selector that finds it again. Sent
// with a question (jarvis/JarvisPanel.tsx) and read there only when a request
// is about the look of something (server/jarvis/look.js). The element picker
// (ElementPicker.tsx) names what the user pointed at the same way.
//
// Selectors use the classes, `data-ui` names and labels the app itself writes,
// never ag-Grid's or React's generated ids, so a change still finds its
// element tomorrow. In lists of records only the whole kind is offered ("all
// buttons like this"): a row is a different record after every sort. The
// server accepts nothing but this simple shape (isSafeSelector, rules.js).

import { colord } from 'colord';
import { currentScreen } from './screens';

export type UiKind =
  | 'button' | 'link' | 'tab' | 'menu' | 'heading' | 'text' | 'input' | 'header' | 'column' | 'row' | 'chip' | 'box';

export interface UiElementInfo {
  selector: string;
  /** All elements of the same kind, when there are more of them. */
  group?: string;
  count?: number;
  kind: UiKind;
  label: string;
  fg?: string;
  bg?: string;
  size?: number;
}

export interface UiPicked {
  element: UiElementInfo;
  /** What it sits in, from the inside out. */
  around: UiElementInfo[];
}

export interface UiSnapshot {
  theme: 'light' | 'dark';
  screen: string | null;
  colors: Record<string, string>;
  /** id null: the menu, the top buttons and the footer, on every screen. */
  screens: Array<{ id: string | null; elements: UiElementInfo[] }>;
}

const KIND_TEXT: Record<UiKind, string> = {
  button: 'Tlačítko', link: 'Odkaz', tab: 'Záložka', menu: 'Položka menu', heading: 'Nadpis', text: 'Text',
  input: 'Pole', header: 'Název sloupce', column: 'Sloupec', row: 'Řádek', chip: 'Štítek', box: 'Plocha',
};

/** "Tlačítko „+ Přidat“" */
export const elementText = (info: Pick<UiElementInfo, 'kind' | 'label'>) =>
  info.label ? `${KIND_TEXT[info.kind]} „${info.label}“` : KIND_TEXT[info.kind];

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

// Classes that say how an element is doing now, not what it is.
const STATE_CLASS = /(^|-)(active|inactive|open|opened|closed|selected|current|disabled|expanded|collapsed|hover|focus|focused|loading|busy|dragging|visible|hidden|unread|unseen)$|^(is|has)-|^ag-(?!cell$|row$|header$|header-cell$|header-cell-text$|root-wrapper$)/;
const PLAIN_CLASS = /^[A-Za-z_][\w-]*$/;
// Names an element keeps: written by the app, the same for every user and day.
const KEY_ATTRIBUTES = ['data-ui', 'col-id', 'aria-label', 'title'];
const MAX_SELECTOR = 380;

// A record's own row in a table or a list.
const RECORD = '.ag-row, .phone-card, [role="row"], tbody tr, li, [class*="-row"], [class*="-item"], [class*="message"]';

const classesOf = (element: Element) => [...element.classList].filter((name) => PLAIN_CLASS.test(name) && !STATE_CLASS.test(name));
const baseOf = (element: Element) => classesOf(element).map((name) => `.${name}`).join('');
const keysOf = (element: Element) =>
  KEY_ATTRIBUTES.flatMap((name) => {
    const value = element.getAttribute(name);
    return value && value.length <= 80 && !/["\\<>{};\n]/.test(value) ? [`[${name}="${value}"]`] : [];
  });

const countOf = (selector: string) => {
  try {
    return document.querySelectorAll(selector).length;
  } catch {
    return 0;
  }
};

/** Inside a list of records, without a name of its own on the way up. */
const inRecords = (element: Element) => {
  for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
    if (node.hasAttribute('data-ui') || node.hasAttribute('col-id')) return false;
    if (!node.matches(RECORD) || !node.parentElement) continue;
    const own = classesOf(node)[0];
    const alike = [...node.parentElement.children].filter((other) => other.tagName === node?.tagName && (!own || other.classList.contains(own)));
    if (alike.length > 1 || node.matches('.ag-row, .phone-card, tbody tr')) return true;
  }
  return false;
};

/** Every element of the same kind: its own classes, or its tag inside the nearest element that has some. */
const groupSelector = (element: Element): string | null => {
  const base = baseOf(element);
  if (base) return base;
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const parent = baseOf(node);
    if (parent) return `${parent} ${element.tagName.toLowerCase()}`;
  }
  return null;
};

/** A selector for this element alone, or null when nothing lasting tells it apart. */
const ownSelector = (element: Element, depth = 0): string | null => {
  const base = baseOf(element) || element.tagName.toLowerCase();
  const names = [base, ...keysOf(element).map((key) => `${base}${key}`)];
  const classed = names.filter((name) => name.includes('.') || name.includes('['));
  for (const name of classed) if (countOf(name) === 1) return name;
  let steps = 0;
  for (let node = element.parentElement; node && node !== document.body && steps < 12; node = node.parentElement, steps += 1) {
    const parent = baseOf(node);
    for (const outer of [...(parent ? [parent] : []), ...keysOf(node).filter((key) => key.startsWith('[data-ui')).map((key) => `${parent}${key}`)]) {
      for (const name of names) {
        const selector = `${outer} ${name}`;
        if (selector.length <= MAX_SELECTOR && countOf(selector) === 1) return selector;
      }
    }
  }
  const parent = element.parentElement;
  if (!parent || parent === document.body || depth > 4) return null;
  const outer = ownSelector(parent, depth + 1);
  if (!outer) return null;
  const position = [...parent.children].filter((other) => other.tagName === element.tagName).indexOf(element) + 1;
  const selector = `${outer} > ${base}:nth-of-type(${position})`;
  return selector.length <= MAX_SELECTOR && countOf(selector) === 1 ? selector : null;
};

// ---------------------------------------------------------------------------
// Kind, words, colours
// ---------------------------------------------------------------------------

// One record each: named by what they are, not by what is written in them.
const RECORDS: Record<string, string> = {
  '.phone-card': 'Karta v tabulce',
  '.task-row': 'Řádek úkolu',
  '.message-bubble': 'Zpráva v chatu',
  '.fc-event': 'Událost v kalendáři',
};
const recordName = (element: Element) => Object.entries(RECORDS).find(([selector]) => element.matches(selector))?.[1];

const kindOf = (element: Element): UiKind => {
  const tag = element.tagName.toLowerCase();
  const names = element.className.toString();
  if (element.matches('.ag-header-cell, th')) return 'header';
  if (element.matches('.ag-cell, td')) return 'column';
  if (element.matches('.ag-row, tr')) return 'row';
  if (recordName(element)) return 'box';
  if (element.matches('.sidebar-button, .sidebar-group-header, .sidebar-heading--toggle')) return 'menu';
  if (element.matches('.nav-tab, [role="tab"]')) return 'tab';
  if (tag === 'button' || element.getAttribute('role') === 'button') return 'button';
  if (tag === 'a') return /btn|button/.test(names) ? 'button' : 'link';
  if (['input', 'select', 'textarea'].includes(tag)) return 'input';
  if (/^h[1-6]$/.test(tag) || /(^|[\s_-])(title|heading)(\s|$)/.test(names)) return 'heading';
  if (/badge|chip|pill|(^|[\s_-])tag(\s|$)|status-cell/.test(names)) return 'chip';
  const blocks = element.querySelector('div, button, input, table, ul, section, h1, h2, h3, h4');
  return !blocks && element.textContent?.trim() ? 'text' : 'box';
};

const clean = (text: string | null | undefined, max = 60) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

// The words in an element without its counters and key hints (Klienti 3 → Klienti).
const wordsOf = (element: Element) => {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll('[class*="badge"], [class*="count"], [class*="indicator"], kbd, svg, style').forEach((node) => node.remove());
  return clean(copy.textContent);
};

const columnName = (id: string | null) => {
  const header = id ? document.querySelector(`.ag-header-cell[col-id="${CSS.escape(id)}"]`) : null;
  // A column of buttons has no name of its own: its button does.
  const button = id ? document.querySelector(`.ag-cell[col-id="${CSS.escape(id)}"] button[title]`) : null;
  return (
    clean(header?.querySelector('.ag-header-cell-text')?.textContent) ||
    (header ? wordsOf(header) : '') ||
    clean(header?.getAttribute('aria-label')) ||
    clean(button?.getAttribute('title')) ||
    clean(id)
  );
};

const labelOf = (element: Element, kind: UiKind): string => {
  const record = recordName(element);
  if (record) return record;
  if (kind === 'column' || kind === 'header') {
    const id = element.getAttribute('col-id');
    if (id) return columnName(id);
  }
  if (kind === 'input') {
    const input = element as HTMLInputElement;
    return clean(element.getAttribute('aria-label')) || clean(input.labels?.[0]?.textContent) || clean(input.placeholder) || clean(input.name);
  }
  if (kind === 'box') {
    const heading = element.querySelector('h1, h2, h3, h4, [class*="title"], [class*="label"]');
    return clean(element.getAttribute('aria-label')) || clean(heading?.textContent) || clean(classesOf(element)[0]?.replace(/[-_]+/g, ' ')) || wordsOf(element);
  }
  const words = wordsOf(element);
  const named = clean(element.getAttribute('aria-label')) || clean(element.getAttribute('title'));
  // "−" says less than "Oddálit".
  return /\p{L}{2}/u.test(words) ? words : named || words;
};

/** A computed colour as #rrggbb, or null when it is (nearly) see-through. */
const solid = (value: string): string | null => {
  // color-mix() computes to color(srgb r g b / a), which colord does not read.
  const mixed = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?\)$/.exec(value);
  const color = mixed
    ? colord({ r: Number(mixed[1]) * 255, g: Number(mixed[2]) * 255, b: Number(mixed[3]) * 255, a: mixed[4] === undefined ? 1 : Number(mixed[4]) })
    : colord(value);
  return color.isValid() && color.alpha() > 0.5 ? color.alpha(1).toHex() : null;
};

/** The colour behind an element's text: its own fill, or what it sits on. */
const backgroundOf = (element: Element): string | undefined => {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    // A gradient has no one colour.
    if (style.backgroundImage.includes('gradient')) return undefined;
    const color = solid(style.backgroundColor);
    if (color) return color;
  }
  return undefined;
};

const isShown = (element: Element) => {
  const rect = element.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return false;
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
};

/** An element as Jarvis is told about it, or null when it cannot be told apart. */
export function describeElement(element: Element): UiElementInfo | null {
  const kind = kindOf(element);
  const column = kind === 'column' ? element.getAttribute('col-id') : null;
  const group = column && !/["\\]/.test(column) ? `.ag-cell[col-id="${column}"]` : groupSelector(element);
  const records = column !== null || inRecords(element);
  const own = records ? null : ownSelector(element);
  const selector = own ?? group;
  if (!selector || selector.length > MAX_SELECTOR) return null;
  const count = group && group !== selector ? countOf(group) : 1;
  const style = getComputedStyle(element);
  const size = Number.parseFloat(style.fontSize);
  return {
    selector,
    ...(group && count > 1 ? { group, count } : {}),
    kind,
    label: labelOf(element, kind),
    fg: solid(style.color) ?? undefined,
    bg: backgroundOf(element),
    ...(Number.isFinite(size) ? { size: Math.round(size * 10) / 10 } : {}),
  };
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

const CANDIDATES = [
  'button', 'a[href]', '[role="button"]', '[role="tab"]', 'input:not([type="hidden"])', 'select', 'textarea',
  'h1', 'h2', 'h3', 'h4', 'th', 'label', 'legend', '.ag-header-cell[col-id]',
  '[class*="badge"]', '[class*="chip"]', '[class*="tile"]', '[class*="card"]', '[class*="summary"]', '[class*="eyebrow"]', '[class*="subtitle"]',
].join(', ');
// On every screen alike.
const FRAME = '.sidebar, .app-footer, .mobile-topbar, .floating-tools';
const JARVIS = '.jarvis-panel, .jarvis-launcher, .jarvis-page-host, .ui-picker';
const PER_SCREEN = 90;
const MAX_CHARS = 60_000;

const collect = (elements: Iterable<Element>, limit = PER_SCREEN): UiElementInfo[] => {
  const found = new Map<string, UiElementInfo>();
  for (const element of elements) {
    if (found.size >= limit) break;
    if (!isShown(element)) continue;
    const info = describeElement(element);
    if (!info?.label || found.has(info.selector)) continue;
    found.set(info.selector, info);
    // A column's values under its name.
    const column = element.matches('.ag-header-cell') ? element.getAttribute('col-id') : null;
    const cell = column ? document.querySelector(`.ag-cell[col-id="${CSS.escape(column)}"]`) : null;
    const values = cell ? describeElement(cell) : null;
    if (values && !found.has(values.selector)) found.set(values.selector, values);
  }
  return [...found.values()];
};

const PALETTE_COLORS = ['primary', 'accent', 'background', 'surface', 'text', 'muted', 'border'];
const paletteColors = () => {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(
    PALETTE_COLORS.flatMap((key) => {
      const color = solid(style.getPropertyValue(`--color-${key === 'muted' ? 'text-muted' : key}`).trim());
      return color ? [[key, color]] : [];
    })
  );
};

const elementsOf = (screen: string | null) =>
  [...document.querySelectorAll(CANDIDATES)].filter(
    (element) => !element.closest(FRAME) && (screen === 'jarvis' || !element.closest(JARVIS)) && !element.closest('.ui-picker')
  );

// The last screens the user was on: on the Jarvis screen they ask about those.
const KEEP_SCREENS = 3;
const remembered = new Map<string, UiElementInfo[]>();

/** Keeps what the open screen shows; called a moment after it opens and before a question. */
export function rememberScreen() {
  const screen = currentScreen();
  if (!screen) return;
  const elements = collect(elementsOf(screen));
  if (!elements.length) return;
  remembered.delete(screen);
  remembered.set(screen, elements);
  for (const oldest of [...remembered.keys()].slice(0, Math.max(0, remembered.size - KEEP_SCREENS))) remembered.delete(oldest);
}

/** Everything Jarvis may need to find an element, small enough to send along. */
export function snapshotUi(): UiSnapshot {
  rememberScreen();
  const frame = collect([...document.querySelectorAll(FRAME)].flatMap((root) => [...root.querySelectorAll(CANDIDATES)]), 60);
  const screens: UiSnapshot['screens'] = [
    { id: null, elements: frame },
    ...[...remembered.entries()].reverse().map(([id, elements]) => ({ id, elements })),
  ];
  while (screens.length > 2 && JSON.stringify(screens).length > MAX_CHARS) screens.pop();
  return {
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    screen: currentScreen(),
    colors: paletteColors(),
    screens,
  };
}

// ---------------------------------------------------------------------------
// Pointing at an element
// ---------------------------------------------------------------------------

const CLICKABLE = 'button, a[href], [role="button"], [role="tab"], input, select, textarea';
const areaOf = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return rect.width * rect.height;
};

/** What a point on the screen can mean, from the smallest thing to the largest. */
export function pickableAt(x: number, y: number): Element[] {
  const hit = document.elementFromPoint(x, y);
  if (!hit || hit.closest('.ui-picker')) return [];
  const cell = hit.closest('.ag-cell');
  const control = hit.closest(CLICKABLE);
  const start =
    control && (!cell || cell.contains(control)) ? control
      : hit.closest('.ag-header-cell') ??
        (cell ? (hit.closest('[class*="badge"], [class*="chip"], [class*="pill"]') ?? cell) : hit);
  const chain: Element[] = [];
  for (let node: Element | null = start; node && node !== document.body && node.id !== 'root'; node = node.parentElement) {
    if (node instanceof SVGElement) continue;
    const previous = chain[chain.length - 1];
    // A wrapper of the same size is the same thing to the eye.
    if (previous && areaOf(node) < areaOf(previous) * 1.08) continue;
    if (previous && !classesOf(node).length) continue;
    chain.push(node);
    if (chain.length >= 8) break;
  }
  return chain;
}

/** A picked element with what it sits in. */
export function describePick(chain: Element[], level = 0): UiPicked | null {
  const element = chain[level] ? describeElement(chain[level]) : null;
  if (!element) return null;
  const around = chain
    .slice(level + 1)
    .flatMap((node) => describeElement(node) ?? [])
    .filter((info, index, all) => info.selector !== element.selector && all.findIndex((other) => other.selector === info.selector) === index)
    .slice(0, 3);
  return { element, around };
}
