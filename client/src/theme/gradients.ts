// Motivy › přechody (gradients). Four of a palette's colours can be painted
// as a gradient instead of one flat colour: primary and accent (buttons,
// badges, bars), background (the page) and surface (the menu, cards and
// dialogs). The flat colour stays as the slot's *base*: text, borders and
// every derived shade (hover, soft, contrast) are still computed from it, and
// it is what anything that cannot take a gradient is painted with.
//
// A gradient is stored as data (type, angle, centre, stops), never as CSS:
// the CSS is built here, and every colour goes through colord on the way, so
// a palette taken from a colleague can only ever paint colours.
// The server checks the same shape (server/palettes/gradients.js).

import { colord, extend, type Colord } from 'colord';
import mixPlugin from 'colord/plugins/mix';
import a11yPlugin from 'colord/plugins/a11y';

extend([mixPlugin, a11yPlugin]);

export type GradientType = 'linear' | 'radial' | 'conic';
export type GradientShape = 'circle' | 'ellipse';

export interface GradientStop {
  color: string;
  /** 0–100, along the gradient. */
  position: number;
}

export interface GradientSpec {
  type: GradientType;
  /** Linear: direction. Conic: where the sweep starts. Degrees, 0–359. */
  angle: number;
  /** Radial only. */
  shape: GradientShape;
  /** Centre of a radial or conic gradient, in % of the painted box. */
  x: number;
  y: number;
  stops: GradientStop[];
}

export const GRADIENT_SLOTS = ['primary', 'accent', 'background', 'surface'] as const;
export type GradientSlot = (typeof GRADIENT_SLOTS)[number];
export type PaletteGradients = Partial<Record<GradientSlot, GradientSpec>>;

export const MIN_STOPS = 2;
export const MAX_STOPS = 8;

export const isGradientSlot = (key: string): key is GradientSlot =>
  (GRADIENT_SLOTS as readonly string[]).includes(key);

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const round1 = (value: number) => Math.round(value * 10) / 10;
const finite = (value: unknown, fallback: number) => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : fallback;
};

/** 0–359, whatever is given (-90 → 270, 720 → 0). */
export const normalizeAngle = (value: number) => ((Math.round(value) % 360) + 360) % 360;

const sortStops = (stops: GradientStop[]) =>
  stops
    .map((stop, index) => ({ stop, index }))
    .sort((a, b) => a.stop.position - b.stop.position || a.index - b.index)
    .map(({ stop }) => stop);

/** A gradient as stored, made safe to use: null when it is not one. */
export const normalizeGradient = (raw: unknown): GradientSpec | null => {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const rawStops = Array.isArray(source.stops) ? source.stops : [];
  const stops: GradientStop[] = [];
  for (const item of rawStops) {
    if (!item || typeof item !== 'object') continue;
    const { color, position } = item as Record<string, unknown>;
    if (typeof color !== 'string') continue;
    const parsed = colord(color);
    if (!parsed.isValid()) continue;
    stops.push({ color: parsed.toHslString(), position: round1(clamp(finite(position, 0), 0, 100)) });
  }
  if (stops.length < MIN_STOPS) return null;
  return {
    type: source.type === 'radial' || source.type === 'conic' ? source.type : 'linear',
    angle: normalizeAngle(finite(source.angle, 135)),
    shape: source.shape === 'ellipse' ? 'ellipse' : 'circle',
    x: round1(clamp(finite(source.x, 50), 0, 100)),
    y: round1(clamp(finite(source.y, 50), 0, 100)),
    stops: sortStops(stops).slice(0, MAX_STOPS),
  };
};

/** A palette's gradients as stored (object, JSON text or nothing). */
export const normalizeGradients = (raw: unknown): PaletteGradients | undefined => {
  let source = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return undefined;
    }
  }
  if (!source || typeof source !== 'object') return undefined;
  const result: PaletteGradients = {};
  for (const slot of GRADIENT_SLOTS) {
    const spec = normalizeGradient((source as Record<string, unknown>)[slot]);
    if (spec) result[slot] = spec;
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

/** The CSS for a gradient. `adjust` repaints every stop (the hover shade). */
export const gradientCss = (spec: GradientSpec, adjust?: (color: Colord) => Colord): string => {
  const stops = sortStops(spec.stops)
    .map((stop) => {
      const parsed = colord(stop.color);
      const color = parsed.isValid() ? (adjust ? adjust(parsed) : parsed) : colord('#000000');
      return `${color.toHslString()} ${round1(clamp(stop.position, 0, 100))}%`;
    })
    .join(', ');
  const at = `${round1(clamp(spec.x, 0, 100))}% ${round1(clamp(spec.y, 0, 100))}%`;
  if (spec.type === 'radial') return `radial-gradient(${spec.shape} at ${at}, ${stops})`;
  if (spec.type === 'conic') return `conic-gradient(from ${normalizeAngle(spec.angle)}deg at ${at}, ${stops})`;
  return `linear-gradient(${normalizeAngle(spec.angle)}deg, ${stops})`;
};

/** The stops laid out left to right, whatever the type: the editor's bar. */
export const stopsBarCss = (spec: GradientSpec): string => gradientCss({ ...spec, type: 'linear', angle: 90 });

/** The colour at a position (0–100) along the gradient. */
export const colorAt = (spec: GradientSpec, position: number): Colord => {
  const stops = sortStops(spec.stops);
  if (stops.length === 0) return colord('#000000');
  if (position <= stops[0].position) return colord(stops[0].color);
  for (let index = 1; index < stops.length; index++) {
    const previous = stops[index - 1];
    const next = stops[index];
    if (position <= next.position) {
      const span = next.position - previous.position;
      return span <= 0
        ? colord(next.color)
        : colord(previous.color).mix(colord(next.color), (position - previous.position) / span);
    }
  }
  return colord(stops[stops.length - 1].color);
};

/** One flat colour that stands for the gradient: its middle. */
export const gradientBase = (spec: GradientSpec): string => colorAt(spec, 50).toHslString();

/** The colours a label on the gradient has to be read against. */
export const gradientSamples = (spec: GradientSpec): Colord[] => {
  const stops = sortStops(spec.stops);
  const first = stops[0]?.position ?? 0;
  const last = stops[stops.length - 1]?.position ?? 100;
  const between = [0.25, 0.5, 0.75].map((share) => colorAt(spec, first + (last - first) * share));
  return [...stops.map((stop) => colord(stop.color)), ...between];
};

/** The lowest contrast of `ink` anywhere on the gradient. */
export const worstContrast = (spec: GradientSpec, ink: string): number =>
  Math.min(...gradientSamples(spec).map((color) => color.alpha(1).contrast(ink)));

/**
 * The ink for a label on the gradient. Like the flat colour's rule: the ink
 * that suits the gradient's middle, unless it is unreadable somewhere on it
 * (under `minimum`) and the other ink reads better there.
 */
export const inkForGradient = (spec: GradientSpec, darkInk: string, lightInk: string, minimum = 3): string => {
  const preferred = colorAt(spec, 50).isLight() ? darkInk : lightInk;
  const other = preferred === darkInk ? lightInk : darkInk;
  const worstPreferred = worstContrast(spec, preferred);
  return worstPreferred < minimum && worstContrast(spec, other) > worstPreferred ? other : preferred;
};

// ── Editing ────────────────────────────────────────────────────────────────

/** A two-colour gradient to start from. */
export const createGradient = (from: string, to: string, type: GradientType = 'linear'): GradientSpec => ({
  type,
  angle: 135,
  shape: 'circle',
  x: 50,
  y: 50,
  stops: [
    { color: colord(from).toHslString(), position: 0 },
    { color: colord(to).toHslString(), position: 100 },
  ],
});

/** Adds a stop at `position` in the colour the gradient has there. Returns
 *  the new gradient and the new stop's index, or null when it is full. */
export const addStop = (spec: GradientSpec, position: number): { spec: GradientSpec; index: number } | null => {
  if (spec.stops.length >= MAX_STOPS) return null;
  const at = round1(clamp(position, 0, 100));
  const stop: GradientStop = { color: colorAt(spec, at).toHslString(), position: at };
  const stops = sortStops([...spec.stops, stop]);
  return { spec: { ...spec, stops }, index: stops.indexOf(stop) };
};

export const removeStop = (spec: GradientSpec, index: number): GradientSpec =>
  spec.stops.length <= MIN_STOPS ? spec : { ...spec, stops: spec.stops.filter((_, at) => at !== index) };

/** Changes one stop and keeps the list in order; returns where it ended up. */
export const updateStop = (
  spec: GradientSpec,
  index: number,
  change: Partial<GradientStop>
): { spec: GradientSpec; index: number } => {
  const current = spec.stops[index];
  if (!current) return { spec, index };
  const next: GradientStop = {
    color: change.color ?? current.color,
    position: change.position === undefined ? current.position : round1(clamp(change.position, 0, 100)),
  };
  const stops = sortStops(spec.stops.map((stop, at) => (at === index ? next : stop)));
  return { spec: { ...spec, stops }, index: stops.indexOf(next) };
};

/** The same colours in the opposite order. */
export const reverseStops = (spec: GradientSpec): GradientSpec => ({
  ...spec,
  stops: sortStops(spec.stops.map((stop) => ({ color: stop.color, position: round1(100 - stop.position) }))),
});

/** The stops spread evenly from 0 to 100. */
export const distributeStops = (spec: GradientSpec): GradientSpec => {
  const stops = sortStops(spec.stops);
  return {
    ...spec,
    stops: stops.map((stop, index) => ({
      color: stop.color,
      position: round1((index / Math.max(1, stops.length - 1)) * 100),
    })),
  };
};

const stopKey = (stop: GradientStop) => `${colord(stop.color).toHex()}@${round1(stop.position)}`;

export const sameGradient = (a?: GradientSpec | null, b?: GradientSpec | null): boolean => {
  if (!a || !b) return !a && !b;
  if (a.type !== b.type || a.stops.length !== b.stops.length) return false;
  if (a.type !== 'radial' && normalizeAngle(a.angle) !== normalizeAngle(b.angle)) return false;
  if (a.type === 'radial' && a.shape !== b.shape) return false;
  if (a.type !== 'linear' && (round1(a.x) !== round1(b.x) || round1(a.y) !== round1(b.y))) return false;
  const left = sortStops(a.stops);
  const right = sortStops(b.stops);
  return left.every((stop, index) => stopKey(stop) === stopKey(right[index]));
};

export const sameGradients = (a?: PaletteGradients | null, b?: PaletteGradients | null): boolean =>
  GRADIENT_SLOTS.every((slot) => sameGradient(a?.[slot], b?.[slot]));

// ── Ready-made gradients ───────────────────────────────────────────────────

export interface GradientPreset {
  name: string;
  spec: GradientSpec;
}

interface PresetColors {
  primary: string;
  accent: string;
  background: string;
  surface: string;
}

const preset = (
  name: string,
  colors: string[],
  options: Partial<Omit<GradientSpec, 'stops'>> & { positions?: number[] } = {}
): GradientPreset => {
  const { positions, ...rest } = options;
  return {
    name,
    spec: {
      type: 'linear',
      angle: 135,
      shape: 'circle',
      x: 50,
      y: 50,
      ...rest,
      stops: colors.map((color, index) => ({
        color: colord(color).toHslString(),
        position: positions?.[index] ?? round1((index / Math.max(1, colors.length - 1)) * 100),
      })),
    },
  };
};

/** Starting points for a slot: first the ones built from the palette's own
 *  colours, then a few classics (fills only; a page stays calm). */
export const gradientPresets = (slot: GradientSlot, colors: PresetColors, dark: boolean): GradientPreset[] => {
  const primary = colord(colors.primary);
  const accent = colord(colors.accent);
  if (slot === 'primary' || slot === 'accent') {
    const own = slot === 'primary' ? primary : accent;
    const other = slot === 'primary' ? accent : primary;
    const ownName = slot === 'primary' ? 'Primární' : 'Akcent';
    const otherName = slot === 'primary' ? 'akcent' : 'primární';
    return [
      preset(`${ownName} → ${otherName}`, [own.toHex(), other.toHex()]),
      preset('Světlejší → tmavší', [own.lighten(0.1).toHex(), own.darken(0.12).toHex()], { angle: 180 }),
      preset('Tři tóny', [own.lighten(0.12).toHex(), own.toHex(), own.mix(other, 0.6).toHex()], { angle: 120 }),
      preset('Záře', [own.lighten(0.16).toHex(), own.toHex(), own.darken(0.1).toHex()], {
        type: 'radial',
        x: 30,
        y: 20,
        shape: 'circle',
      }),
      preset('Kužel', [own.toHex(), other.toHex(), own.toHex()], { type: 'conic', angle: 0 }),
      preset('Západ slunce', ['#f97316', '#ec4899', '#8b5cf6']),
      preset('Oceán', ['#06b6d4', '#3b82f6', '#6366f1']),
      preset('Polární záře', ['#34d399', '#22d3ee', '#818cf8']),
      preset('Zlato', ['#fbbf24', '#f59e0b', '#b45309'], { angle: 160 }),
      preset('Grafit', ['#64748b', '#334155', '#0f172a'], { angle: 160 }),
    ];
  }
  const ground = colord(slot === 'background' ? colors.background : colors.surface);
  const tint = (color: Colord, share: number) => ground.mix(color, share).toHex();
  const strong = dark ? 0.22 : 0.14;
  const soft = dark ? 0.12 : 0.07;
  return [
    preset('Jemný', [tint(primary, soft), ground.toHex()], { angle: 180 }),
    preset('Dvě barvy', [tint(primary, strong), ground.toHex(), tint(accent, strong)], { angle: 135 }),
    preset('Světlo shora', [tint(primary, strong), ground.toHex()], {
      type: 'radial',
      shape: 'ellipse',
      x: 50,
      y: 0,
      positions: [0, 70],
    }),
    preset('Z rohu', [tint(accent, strong), ground.toHex()], {
      type: 'radial',
      shape: 'circle',
      x: 0,
      y: 0,
      positions: [0, 65],
    }),
    preset('Úhlopříčka', [ground.toHex(), tint(primary, strong)], { angle: 135 }),
    preset('Duha v pozadí', [tint(primary, soft), tint(accent, soft), tint(primary, soft)], { type: 'conic', angle: 200 }),
  ];
};

/** After the colours changed (an AI adjustment): a gradient stays with a
 *  colour that was left as it was, and goes when its base colour changed. */
export const keepUnchangedGradients = (
  before: Record<GradientSlot, string>,
  gradients: PaletteGradients | null | undefined,
  after: Record<GradientSlot, string>
): PaletteGradients => {
  const kept: PaletteGradients = {};
  for (const slot of GRADIENT_SLOTS) {
    const spec = gradients?.[slot];
    if (spec && colord(before[slot]).toHex() === colord(after[slot]).toHex()) kept[slot] = spec;
  }
  return kept;
};

/** The gradients to send when saving: null when there are none. */
export const gradientsPayload = (gradients?: PaletteGradients | null): PaletteGradients | null => {
  const clean = normalizeGradients(gradients);
  return clean ?? null;
};
