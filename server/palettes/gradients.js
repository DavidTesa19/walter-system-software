// Motivy › přechody. A palette may paint four of its colours (primary,
// accent, background, surface) as a gradient; the flat colour stays as the
// slot's base. Stored as data in `gradients` (user_palettes.gradients JSONB,
// or the palette object in the JSON store):
//   { primary: { type, angle, shape, x, y, stops: [{ color, position }] }, … }
// The browser builds the CSS (client/src/theme/gradients.ts). A palette is
// shown to colleagues, so only plain colours are let through here: nothing
// that could turn into url(…) or other CSS on somebody else's screen.

export const GRADIENT_SLOTS = ['primary', 'accent', 'background', 'surface'];
export const GRADIENT_TYPES = ['linear', 'radial', 'conic'];
export const MIN_STOPS = 2;
export const MAX_STOPS = 8;

// #rgb … #rrggbbaa, or hsl()/hsla()/rgb()/rgba() holding numbers only.
const COLOR = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:hsl|rgb)a?\(\s*[-0-9.,%\s/]*(?:deg)?[-0-9.,%\s/]*\))$/i;

export const isPlainColor = (value) => typeof value === 'string' && value.length <= 64 && COLOR.test(value.trim());

const number = (value, fallback) => {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
};
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const round1 = (value) => Math.round(value * 10) / 10;

/** One gradient, cleaned; null when it is not a usable gradient. */
export function sanitizeGradient(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.stops)) return null;
  const stops = raw.stops
    .filter((stop) => stop && typeof stop === 'object' && isPlainColor(stop.color))
    .map((stop, index) => ({ color: stop.color.trim(), position: round1(clamp(number(stop.position, 0), 0, 100)), index }))
    .sort((a, b) => a.position - b.position || a.index - b.index)
    .slice(0, MAX_STOPS)
    .map(({ color, position }) => ({ color, position }));
  if (stops.length < MIN_STOPS) return null;
  return {
    type: GRADIENT_TYPES.includes(raw.type) ? raw.type : 'linear',
    angle: ((Math.round(number(raw.angle, 135)) % 360) + 360) % 360,
    shape: raw.shape === 'ellipse' ? 'ellipse' : 'circle',
    x: round1(clamp(number(raw.x, 50), 0, 100)),
    y: round1(clamp(number(raw.y, 50), 0, 100)),
    stops,
  };
}

/**
 * The `gradients` part of a palette payload.
 *   undefined           → not sent: leave what is stored
 *   null / {} / nothing usable → { gradients: null } (no gradients)
 *   an object           → { gradients: { slot: gradient, … } }
 * A slot holding something that is not a gradient is an error, so a broken
 * request never silently wipes a gradient.
 */
export function readGradients(body) {
  if (!body || body.gradients === undefined) return { errors: [] };
  const raw = body.gradients;
  if (raw === null) return { gradients: null, errors: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['gradients'] };
  const gradients = {};
  const errors = [];
  for (const slot of GRADIENT_SLOTS) {
    if (raw[slot] === undefined || raw[slot] === null) continue;
    const gradient = sanitizeGradient(raw[slot]);
    if (gradient) gradients[slot] = gradient;
    else errors.push(`gradients.${slot}`);
  }
  if (errors.length) return { errors };
  return { gradients: Object.keys(gradients).length ? gradients : null, errors: [] };
}

/** Stored gradients (object, JSON text or nothing) as a clean object or null. */
export function parseGradients(value) {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const gradients = {};
  for (const slot of GRADIENT_SLOTS) {
    const gradient = sanitizeGradient(raw[slot]);
    if (gradient) gradients[slot] = gradient;
  }
  return Object.keys(gradients).length ? gradients : null;
}

/** A short text that is the same for two palettes with the same gradients:
 *  part of what a palette "looks like" (palettes/sharing.js). */
export function gradientsKey(value) {
  const gradients = parseGradients(value);
  if (!gradients) return '';
  return GRADIENT_SLOTS.filter((slot) => gradients[slot])
    .map((slot) => {
      const g = gradients[slot];
      const shape = g.type === 'radial' ? g.shape : g.angle;
      const centre = g.type === 'linear' ? '' : `@${g.x},${g.y}`;
      const stops = g.stops.map((stop) => `${stop.color.replace(/\s+/g, '').toLowerCase()}:${stop.position}`).join(',');
      return `${slot}=${g.type}/${shape}${centre}/${stops}`;
    })
    .join(';');
}
