import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';
import { colord, extend, type Colord } from 'colord';
import mixPlugin from 'colord/plugins/mix';
import a11yPlugin from 'colord/plugins/a11y';
import { useAuth } from '../auth/AuthContext';
import { ensureFonts } from './fontLoader';
import { gradientCss, inkForGradient, normalizeGradients, type PaletteGradients } from './gradients';
import { NO_UI_STYLES, applyUiStyles, uiStylesApi, type UiStyles } from './uiStylesApi';

extend([mixPlugin, a11yPlugin]);

export type Theme = 'light' | 'dark';

export interface PaletteColors {
  primary: string;
  accent: string;
  background: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
}

export interface PaletteTypography {
  heading: string;
  subheading: string;
  body: string;
}

export interface ColorPalette {
  id: number;
  name: string;
  mode: Theme;
  colors: PaletteColors;
  typography?: PaletteTypography;
  /** Colours painted as a gradient instead of flat (theme/gradients.ts). */
  gradients?: PaletteGradients | null;
  is_active: boolean;
  /** In the team's "Tým" tab on Motivy. */
  is_shared?: boolean;
  /** Hidden from colleagues (palettes are public by default). */
  is_private?: boolean;
  created_at?: string;
  updated_at?: string;
}

/** A colleague's public palette (GET /color-palettes/shared), read only. */
export interface SharedPalette {
  id: number;
  name: string;
  mode: Theme;
  colors: PaletteColors;
  typography?: PaletteTypography;
  gradients?: PaletteGradients | null;
  /** One of the team's palettes ("Tým"). */
  is_shared?: boolean;
  owner_id: number;
  owner_name: string;
  updated_at?: string | null;
}

export type PaletteInput = {
  name: string;
  mode: Theme;
  colors: PaletteColors;
  typography: PaletteTypography;
  /** null removes every gradient; left out, they stay as they are. */
  gradients?: PaletteGradients | null;
  is_active?: boolean;
  is_shared?: boolean;
  is_private?: boolean;
};

/** A palette tried on for a look: nothing is saved (Jarvis's palette cards). */
export interface PalettePreview {
  /** The card it comes from. */
  id: string;
  name: string;
  mode: Theme;
  colors: PaletteColors;
  typography?: PaletteTypography;
  gradients?: PaletteGradients | null;
}

interface ThemeContextType {
  /** The mode on screen: the user's own, or that of the palette being tried on. */
  theme: Theme;
  setTheme: (mode: Theme) => void;
  toggleTheme: () => void;
  palettes: ColorPalette[];
  activePalette: ColorPalette | null;
  isLoadingPalettes: boolean;
  error: string | null;
  refreshPalettes: () => Promise<void>;
  createPalette: (input: PaletteInput) => Promise<ColorPalette>;
  updatePalette: (id: number, input: Partial<Omit<PaletteInput, 'mode'>>) => Promise<ColorPalette>;
  deletePalette: (id: number) => Promise<void>;
  activatePalette: (id: number) => Promise<ColorPalette>;
  /** The palette being tried on. Any other choice of palette or mode ends it. */
  preview: PalettePreview | null;
  /** The user's own mode, whatever is being tried on. */
  savedTheme: Theme;
  previewPalette: (palette: PalettePreview | null) => void;
  /** The user's own changes to single elements (Úpravy prvků). */
  uiStyles: UiStyles;
  refreshUiStyles: () => Promise<void>;
  removeUiStyles: (ids: string[] | 'all') => Promise<void>;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const LOCAL_THEME_KEY = 'walter-theme';
const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3004';
export const THEME_SHORTCUT_LABEL = 'Shift+T';

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (target.isContentEditable) {
    return true;
  }

  const tagName = target.tagName.toLowerCase();
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') {
    return true;
  }

  return Boolean(target.closest('[contenteditable="true"]'));
};

const FALLBACK_COLORS: Record<Theme, PaletteColors> = {
  light: {
    primary: 'hsl(221, 83%, 55%)',
    accent: 'hsl(172, 66%, 45%)',
    background: 'hsl(210, 33%, 98%)',
    surface: 'hsl(0, 0%, 100%)',
    text: 'hsl(224, 33%, 16%)',
    muted: 'hsl(220, 12%, 46%)',
    border: 'hsl(214, 32%, 89%)'
  },
  dark: {
    primary: 'hsl(217, 86%, 65%)',
    accent: 'hsl(162, 87%, 60%)',
    background: 'hsl(222, 47%, 11%)',
    surface: 'hsl(218, 39%, 14%)',
    text: 'hsl(210, 40%, 96%)',
    muted: 'hsl(215, 20%, 65%)',
    border: 'hsl(220, 23%, 28%)'
  }
};

const FALLBACK_TYPOGRAPHY: Record<Theme, PaletteTypography> = {
  light: {
    heading: "'Inter', system-ui, sans-serif",
    subheading: "'Poppins', 'Segoe UI', sans-serif",
    body: "'Inter', system-ui, sans-serif"
  },
  dark: {
    heading: "'Inter', system-ui, sans-serif",
    subheading: "'Poppins', 'Segoe UI', sans-serif",
    body: "'Inter', system-ui, sans-serif"
  }
};

const SUCCESS_BASE = '#10b981';
const WARNING_BASE = '#f59e0b';
const DANGER_BASE = '#ef4444';

const clamp = (value: number, min = 0, max = 1) => Math.min(Math.max(value, min), max);

const ensureColord = (value: string, fallback: string): Colord => {
  const parsed = colord(value);
  if (parsed.isValid()) {
    return parsed;
  }
  const fallbackParsed = colord(fallback);
  return fallbackParsed.isValid() ? fallbackParsed : colord('#000000');
};

const cloneTypography = (typography: PaletteTypography): PaletteTypography => ({
  heading: typography.heading,
  subheading: typography.subheading,
  body: typography.body
});

// A palette as the server sent it, made ready to use: fonts filled in and
// the gradients checked (a stored one that is not a gradient is dropped).
const ensurePaletteTypography = (palette: ColorPalette): ColorPalette => ({
  ...palette,
  typography: cloneTypography(palette.typography ?? FALLBACK_TYPOGRAPHY[palette.mode]),
  gradients: normalizeGradients(palette.gradients) ?? null
});

const toHslString = (instance: Colord) => instance.toHslString();
const toRgbString = (instance: Colord) => instance.toRgbString();

const lighten = (color: string, amount: number, fallback: string) =>
  toHslString(ensureColord(color, fallback).lighten(clamp(amount)));

const darken = (color: string, amount: number, fallback: string) =>
  toHslString(ensureColord(color, fallback).darken(clamp(amount)));

const mixColors = (color: string, target: string, ratio: number, fallback: string) =>
  toHslString(ensureColord(color, fallback).mix(ensureColord(target, fallback), clamp(ratio)));

const alpha = (color: string, value: number, fallback: string) =>
  toRgbString(ensureColord(color, fallback).alpha(clamp(value)));

// WCAG AA for normal text.
const MIN_TEXT_CONTRAST = 4.5;
const DARK_INK = '#0f172a';
const LIGHT_INK = '#f8fafc';

/** The ink for a full fill: near-white on a dark fill, dark on a light one
    (isLight), which keeps white on saturated mid-tones such as a gold
    primary. Only when that ink is truly unreadable (under 3:1) and the other
    reads better does it switch. Picking the higher ratio outright put dark
    digits on gold count bubbles over a 4.16 vs 4.10 difference. */
const MIN_INK_CONTRAST = 3;
const readableOn = (ground: Colord) => {
  const preferred = ground.isLight() ? DARK_INK : LIGHT_INK;
  const other = preferred === DARK_INK ? LIGHT_INK : DARK_INK;
  return ground.contrast(preferred) < MIN_INK_CONTRAST && ground.contrast(other) > ground.contrast(preferred)
    ? other
    : preferred;
};

/** A colour used as text on a tint of itself (the active sidebar item on
    --color-primary-soft), nudged darker (light) or lighter (dark) until it
    reaches 4.5:1, so any palette stays legible. */
const readableTint = (color: Colord, ground: Colord, mode: Theme) => {
  let text = color;
  for (let step = 0; step < 25 && text.contrast(ground) < MIN_TEXT_CONTRAST; step++) {
    text = mode === 'dark' ? text.lighten(0.02) : text.darken(0.02);
  }
  return text.toHslString();
};

const computeCssVariables = (
  colors: PaletteColors,
  mode: Theme,
  typography?: PaletteTypography,
  gradients?: PaletteGradients | null
): Record<string, string> => {
  const fallback = FALLBACK_COLORS[mode];
  const fonts = typography ?? FALLBACK_TYPOGRAPHY[mode];

  const primary = ensureColord(colors.primary, fallback.primary);
  const accent = ensureColord(colors.accent, fallback.accent);
  const background = ensureColord(colors.background, fallback.background);
  const surface = ensureColord(colors.surface, fallback.surface);
  const text = ensureColord(colors.text, fallback.text);
  const muted = ensureColord(colors.muted, fallback.muted);
  const border = ensureColord(colors.border, fallback.border);

  // A fill painted as a gradient carries a label too: its ink has to read on
  // every part of the gradient, not only on the flat base colour.
  const primaryContrast = gradients?.primary
    ? inkForGradient(gradients.primary, DARK_INK, LIGHT_INK, MIN_INK_CONTRAST)
    : readableOn(primary);
  const accentContrast = gradients?.accent
    ? inkForGradient(gradients.accent, DARK_INK, LIGHT_INK, MIN_INK_CONTRAST)
    : readableOn(accent);
  const inverseText = background.isLight() ? '#0b1120' : '#f8fafc';

  const surfaceAlt = mode === 'dark'
    ? lighten(surface.toHslString(), 0.06, fallback.surface)
    : darken(surface.toHslString(), 0.04, fallback.surface);

  const surfaceHover = mode === 'dark'
    ? lighten(surface.toHslString(), 0.12, fallback.surface)
    : darken(surface.toHslString(), 0.08, fallback.surface);

  const surfaceMuted = mode === 'dark'
    ? lighten(surface.toHslString(), 0.18, fallback.surface)
    : darken(surface.toHslString(), 0.12, fallback.surface);

  const borderStrong = mode === 'dark'
    ? lighten(border.toHslString(), 0.18, fallback.border)
    : darken(border.toHslString(), 0.18, fallback.border);

  const primaryHover = mode === 'dark'
    ? lighten(primary.toHslString(), 0.12, fallback.primary)
    : darken(primary.toHslString(), 0.12, fallback.primary);

  const primaryActive = mode === 'dark'
    ? lighten(primary.toHslString(), 0.24, fallback.primary)
    : darken(primary.toHslString(), 0.2, fallback.primary);

  // A soft colour is a tint near the page in both modes: 80% background in
  // dark (it was 30%, a mid blue under which the active sidebar item read at
  // 1.8:1), 85% in light.
  const primarySoft = mixColors(
    primary.toHslString(),
    background.toHslString(),
    mode === 'dark' ? 0.8 : 0.85,
    fallback.primary
  );
  const primaryText = readableTint(primary, colord(primarySoft), mode);

  const accentHover = mode === 'dark'
    ? lighten(accent.toHslString(), 0.1, fallback.accent)
    : darken(accent.toHslString(), 0.1, fallback.accent);

  const accentSoft = mixColors(
    accent.toHslString(),
    background.toHslString(),
    mode === 'dark' ? 0.8 : 0.82,
    fallback.accent
  );
  // Tags and picked options set accent-hover text on accent-soft: 3.1:1 in
  // light. Same nudge as the primary, from the hover shade (dark is 8.8:1
  // already and stays as it was).
  const accentText = readableTint(colord(accentHover), colord(accentSoft), mode);

  const success = ensureColord(SUCCESS_BASE, SUCCESS_BASE);
  const warning = ensureColord(WARNING_BASE, WARNING_BASE);
  const danger = ensureColord(DANGER_BASE, DANGER_BASE);

  const successTone = mode === 'dark' ? success.lighten(0.15) : success;
  const warningTone = mode === 'dark' ? warning.lighten(0.1) : warning;
  // Light mode takes a deeper red (hsl(0, 84%, 48%)): the base #ef4444 gave a
  // white label 3.6:1 and red text on white 3.8:1; this gives 4.6 and 4.8.
  const dangerTone = mode === 'dark' ? danger.lighten(0.1) : danger.darken(0.12);

  const successHover = mode === 'dark'
    ? success.lighten(0.25)
    : success.darken(0.05);
  const warningHover = mode === 'dark'
    ? warning.lighten(0.2)
    : warning.darken(0.05);
  const dangerHover = mode === 'dark'
    ? danger.lighten(0.2)
    : danger.darken(0.17);

  const successContrast = readableOn(successTone);
  const warningContrast = readableOn(warningTone);
  const dangerContrast = readableOn(dangerTone);

  const shadowBase = mode === 'dark' ? '#000000' : '#0f172a';
  const shadowSm = `0 2px 6px ${alpha(shadowBase, mode === 'dark' ? 0.55 : 0.08, shadowBase)}`;
  const shadowMd = `0 12px 30px ${alpha(shadowBase, mode === 'dark' ? 0.46 : 0.12, shadowBase)}`;
  const shadowLg = `0 20px 55px ${alpha(shadowBase, mode === 'dark' ? 0.5 : 0.16, shadowBase)}`;

  const gradientStart = mixColors(
    primary.toHslString(),
    accent.toHslString(),
    mode === 'dark' ? 0.35 : 0.2,
    fallback.primary
  );
  const gradientHoverStart = mixColors(
    primaryHover,
    accentHover,
    mode === 'dark' ? 0.35 : 0.25,
    fallback.primary
  );

  const focusRing = `0 0 0 3px ${alpha(primary.toHslString(), 0.35, fallback.primary)}`;

  // What a slot is *painted* with: its gradient, or the flat colour. The
  // --color-* tokens stay flat (borders, text and color-mix() need a colour);
  // --fill-* is for backgrounds only. The hover shade moves every stop the
  // way the flat colour's hover moves.
  const hoverShade = (amount: number) => (color: Colord) =>
    mode === 'dark' ? color.lighten(amount) : color.darken(amount);
  const fillPrimary = gradients?.primary ? gradientCss(gradients.primary) : primary.toHslString();
  const fillPrimaryHover = gradients?.primary ? gradientCss(gradients.primary, hoverShade(0.08)) : primaryHover;
  const fillAccent = gradients?.accent ? gradientCss(gradients.accent) : accent.toHslString();
  const fillAccentHover = gradients?.accent ? gradientCss(gradients.accent, hoverShade(0.07)) : accentHover;
  const fillBackground = gradients?.background ? gradientCss(gradients.background) : background.toHslString();
  const fillSurface = gradients?.surface ? gradientCss(gradients.surface) : surface.toHslString();

  return {
    '--fill-primary': fillPrimary,
    '--fill-primary-hover': fillPrimaryHover,
    '--fill-accent': fillAccent,
    '--fill-accent-hover': fillAccentHover,
    '--fill-background': fillBackground,
    '--fill-surface': fillSurface,
    // A screen's own root paints the page colour; under a page gradient it
    // must let the gradient (painted once, on .main-content) show through.
    '--page-bg': gradients?.background ? 'transparent' : background.toHslString(),
    '--color-primary': primary.toHslString(),
    '--color-primary-contrast': primaryContrast,
    '--color-primary-hover': primaryHover,
    '--color-primary-active': primaryActive,
    '--color-primary-soft': primarySoft,
    '--color-primary-text': primaryText,
    '--color-accent': accent.toHslString(),
    '--color-accent-contrast': accentContrast,
    '--color-accent-hover': accentHover,
    '--color-accent-soft': accentSoft,
    '--color-accent-text': accentText,
    '--color-background': background.toHslString(),
    '--color-surface': surface.toHslString(),
    '--color-surface-alt': surfaceAlt,
    '--color-surface-hover': surfaceHover,
    '--color-surface-muted': surfaceMuted,
    '--color-border': border.toHslString(),
    '--color-border-strong': borderStrong,
    '--color-text': text.toHslString(),
    '--color-text-muted': muted.toHslString(),
    '--color-text-inverse': inverseText,
    '--color-shadow-sm': shadowSm,
    '--color-shadow-md': shadowMd,
    '--color-shadow-lg': shadowLg,
    '--color-success': successTone.toHslString(),
    '--color-success-hover': successHover.toHslString(),
    '--color-success-contrast': successContrast,
    '--color-warning': warningTone.toHslString(),
    '--color-warning-hover': warningHover.toHslString(),
    '--color-warning-contrast': warningContrast,
    '--color-danger': dangerTone.toHslString(),
    '--color-danger-hover': dangerHover.toHslString(),
    '--color-danger-contrast': dangerContrast,
    // The app's own decorative gradient (primary into accent), unless the
    // palette brings its own for the primary colour.
    '--gradient-primary': gradients?.primary
      ? fillPrimary
      : `linear-gradient(135deg, ${gradientStart} 0%, ${accent.toHslString()} 100%)`,
    '--gradient-primary-hover': gradients?.primary
      ? fillPrimaryHover
      : `linear-gradient(135deg, ${gradientHoverStart} 0%, ${accentHover} 100%)`,
    '--gradient-surface': `linear-gradient(135deg, ${mixColors(
      surface.toHslString(),
      background.toHslString(),
      0.7,
      fallback.surface
    )} 0%, ${surface.toHslString()} 100%)`,
    '--focus-ring': focusRing,
    '--scrollbar-thumb': alpha(border.toHslString(), mode === 'dark' ? 0.6 : 0.9, fallback.border),
    '--scrollbar-track': alpha(background.toHslString(), mode === 'dark' ? 0.35 : 0.7, fallback.background),
    '--font-heading': fonts.heading,
    '--font-subheading': fonts.subheading,
    '--font-body': fonts.body
  };
};

const applyPaletteToDocument = (mode: Theme, palette?: Pick<ColorPalette, 'colors' | 'typography' | 'gradients'> | null) => {
  const resolvedColors = palette?.colors ?? FALLBACK_COLORS[mode];
  const resolvedTypography = palette?.typography ?? FALLBACK_TYPOGRAPHY[mode];
  const variables = computeCssVariables(resolvedColors, mode, resolvedTypography, normalizeGradients(palette?.gradients));
  const root = document.documentElement;
  // The palette's fonts are files of our own, loaded once it uses them.
  ensureFonts([resolvedTypography.heading, resolvedTypography.subheading, resolvedTypography.body]);

  root.setAttribute('data-theme', mode);
  root.style.setProperty('color-scheme', mode);

  Object.entries(variables).forEach(([token, value]) => {
    root.style.setProperty(token, value);
  });
};

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const [savedTheme, setThemeState] = useState<Theme>(() => {
    const saved = localStorage.getItem(LOCAL_THEME_KEY) as Theme | null;
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [palettes, setPalettes] = useState<ColorPalette[]>([]);
  const [isLoadingPalettes, setIsLoadingPalettes] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PalettePreview | null>(null);
  const [uiStyles, setUiStyles] = useState<UiStyles>(NO_UI_STYLES);
  const theme = preview?.mode ?? savedTheme;

  const fetchPalettes = useCallback(async () => {
    if (!user?.token) return;
    
    setIsLoadingPalettes(true);
    try {
      setError(null);
      const response = await fetch(`${API_BASE}/color-palettes`, {
        headers: {
          'Authorization': `Bearer ${user.token}`
        }
      });
      if (!response.ok) {
        throw new Error(`Failed to load palettes: ${response.status}`);
      }
      const data: ColorPalette[] = await response.json();
      setPalettes(data.map(ensurePaletteTypography));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      setError(message);
    } finally {
      setIsLoadingPalettes(false);
    }
  }, [user?.token]);

  useEffect(() => {
    fetchPalettes();
  }, [fetchPalettes]);

  const refreshUiStyles = useCallback(async () => {
    setUiStyles(await uiStylesApi.load());
  }, []);

  const removeUiStyles = useCallback(async (ids: string[] | 'all') => {
    setUiStyles(await uiStylesApi.remove(ids));
  }, []);

  // Both belong to the person signed in.
  useEffect(() => {
    setPreview(null);
    setUiStyles(NO_UI_STYLES);
    if (!user?.token) return;
    refreshUiStyles().catch(() => {
      // The app works without them; the next load tries again.
    });
  }, [user?.token, refreshUiStyles]);

  useEffect(() => applyUiStyles(uiStyles), [uiStyles]);

  useEffect(() => {
    applyPaletteToDocument(theme);
  }, []);

  const getActivePalette = useCallback(
    (mode: Theme, list: ColorPalette[] = palettes) => {
      const active = list.find(palette => palette.mode === mode && palette.is_active);
      if (active) return active;
      return list.find(palette => palette.mode === mode) ?? null;
    },
    [palettes]
  );

  useEffect(() => {
    if (isLoadingPalettes) {
      return;
    }
    applyPaletteToDocument(theme, preview ?? getActivePalette(theme));
  }, [theme, preview, palettes, isLoadingPalettes, getActivePalette]);

  const setTheme = useCallback((mode: Theme) => {
    setPreview(null);
    setThemeState(mode);
    localStorage.setItem(LOCAL_THEME_KEY, mode);
    const palette = getActivePalette(mode);
    applyPaletteToDocument(mode, palette);
  }, [getActivePalette]);

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'light' ? 'dark' : 'light');
  }, [setTheme, theme]);

  useEffect(() => {
    const handleThemeShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) {
        return;
      }

      if (isEditableTarget(event.target)) {
        return;
      }

      if (event.key.toLowerCase() !== 't') {
        return;
      }

      if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }

      event.preventDefault();
      toggleTheme();
    };

    window.addEventListener('keydown', handleThemeShortcut);
    return () => window.removeEventListener('keydown', handleThemeShortcut);
  }, [toggleTheme]);

  const createPalette = useCallback(
    async (input: PaletteInput) => {
      if (!user?.token) throw new Error('Not authenticated');

      const response = await fetch(`${API_BASE}/color-palettes`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${user.token}`
        },
        body: JSON.stringify(input)
      });

      if (!response.ok) {
        throw new Error('Failed to create palette');
      }

      const created = ensurePaletteTypography(await response.json());
      await fetchPalettes();
      if (created.is_active) setPreview(null);

      if (created.mode === theme && created.is_active) {
        applyPaletteToDocument(theme, created);
      }

      return created;
    },
    [fetchPalettes, theme, user?.token]
  );

  const updatePalette = useCallback(
    async (id: number, input: Partial<Omit<PaletteInput, 'mode'>>) => {
      if (!user?.token) throw new Error('Not authenticated');

      const response = await fetch(`${API_BASE}/color-palettes/${id}`, {
        method: 'PUT',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${user.token}`
        },
        body: JSON.stringify(input)
      });

      if (!response.ok) {
        throw new Error('Failed to update palette');
      }

      const updated = ensurePaletteTypography(await response.json());
      await fetchPalettes();
      if (updated.is_active) setPreview(null);

      if (updated.mode === theme && updated.is_active) {
        applyPaletteToDocument(theme, updated);
      }

      return updated;
    },
    [fetchPalettes, theme, user?.token]
  );

  const deletePalette = useCallback(
    async (id: number) => {
      if (!user?.token) throw new Error('Not authenticated');

      const response = await fetch(`${API_BASE}/color-palettes/${id}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${user.token}`
        }
      });

      if (!response.ok) {
        throw new Error('Failed to delete palette');
      }

      await fetchPalettes();
      const palette = getActivePalette(theme);
      applyPaletteToDocument(theme, palette);
    },
    [fetchPalettes, getActivePalette, theme, user?.token]
  );

  const activatePalette = useCallback(
    async (id: number) => {
      if (!user?.token) throw new Error('Not authenticated');

      const response = await fetch(`${API_BASE}/color-palettes/${id}/activate`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${user.token}`
        }
      });

      if (!response.ok) {
        throw new Error('Failed to activate palette');
      }

      const activated = ensurePaletteTypography(await response.json());
      await fetchPalettes();
      setPreview(null);

      if (activated.mode === theme) {
        applyPaletteToDocument(theme, activated);
      }

      return activated;
    },
    [fetchPalettes, theme, user?.token]
  );

  const value = useMemo<ThemeContextType>(() => ({
    theme,
    setTheme,
    toggleTheme,
    palettes,
    activePalette: getActivePalette(theme),
    isLoadingPalettes,
    error,
    refreshPalettes: fetchPalettes,
    createPalette,
    updatePalette,
    deletePalette,
    activatePalette,
    preview,
    savedTheme,
    previewPalette: setPreview,
    uiStyles,
    refreshUiStyles,
    removeUiStyles
  }), [
    theme,
    setTheme,
    toggleTheme,
    palettes,
    isLoadingPalettes,
    error,
    fetchPalettes,
    createPalette,
    updatePalette,
    deletePalette,
    activatePalette,
    getActivePalette,
    preview,
    savedTheme,
    uiStyles,
    refreshUiStyles,
    removeUiStyles
  ]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
