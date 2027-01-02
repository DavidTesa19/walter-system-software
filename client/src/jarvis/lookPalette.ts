// A palette from one of Jarvis's cards, made ready for the app: tried on
// (ThemeContext's preview) or saved through the palette routes.

import { colord } from 'colord';
import { normalizeGradients, sameGradients } from '../theme/gradients';
import type { ColorPalette, PaletteColors, PaletteInput, PalettePreview } from '../theme/ThemeContext';
import type { JarvisPaletteCard, JarvisPaletteData } from './jarvisApi';

const COLOR_KEYS: Array<keyof PaletteColors> = ['primary', 'accent', 'background', 'surface', 'text', 'muted', 'border'];

// Saved palettes hold hsl(…), which the pickers in Motivy need; Jarvis writes #rrggbb.
const toHsl = (colors: PaletteColors): PaletteColors =>
  Object.fromEntries(COLOR_KEYS.map((key) => [key, colord(colors[key]).toHslString()])) as unknown as PaletteColors;

export const paletteInputOf = (palette: JarvisPaletteData): PaletteInput => ({
  name: palette.name,
  mode: palette.mode,
  colors: toHsl(palette.colors),
  typography: palette.typography,
  gradients: normalizeGradients(palette.gradients) ?? null,
});

export const previewOf = (card: JarvisPaletteCard): PalettePreview => ({ id: card.id, ...paletteInputOf(card.palette) });

const channels = (value: string) => {
  const { r, g, b } = colord(value).toRgb();
  return [r, g, b];
};

/** Whether a saved palette still looks the way the card made it (rounding to hsl aside). */
export const sameLook = (saved: Pick<ColorPalette, 'colors' | 'gradients'>, made: JarvisPaletteData): boolean =>
  COLOR_KEYS.every((key) => channels(saved.colors[key]).every((value, index) => Math.abs(value - channels(made.colors[key])[index]) <= 3)) &&
  sameGradients(saved.gradients ?? null, normalizeGradients(made.gradients) ?? null);
