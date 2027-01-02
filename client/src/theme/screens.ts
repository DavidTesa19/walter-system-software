// The name of the open screen for the style sheet: <html data-screen="…">.
// A user's own change to one element can hold on a single screen (Úpravy
// prvků, server/ui-styles/). The ids are UI_SCREENS in
// server/ui-styles/catalog.js; the status tabs of one table are one screen.

import type { AppView } from '../types/appView';

/** 'entities_pending' → 'entities', 'active' (Zakázky · Veřejné) → 'commissions'. */
export const screenOf = (view: AppView): string =>
  ['active', 'pending', 'archived'].includes(view) ? 'commissions' : view.replace(/_(active|pending|archived)$/, '');

/** The screen on show now, as set by App. */
export const currentScreen = (): string | null => document.documentElement.dataset.screen ?? null;
