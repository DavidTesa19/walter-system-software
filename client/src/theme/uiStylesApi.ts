// Úpravy prvků: the user's own look for single elements, on top of the palette
// (server/ui-styles/). The server keeps the changes as data and builds the
// style sheet; the browser only puts it on the page.

import { apiGet, apiPost } from '../utils/api';
import { ensureFonts } from './fontLoader';

/** One changed property, ready to show: "Výplň: #16a34a" with its colour dot. */
export interface UiStyleChange {
  key: string;
  label: string;
  text: string;
  swatch?: string;
}

/** A saved change. The server sends more (the raw values); the screens need this. */
export interface UiStyleRule {
  id: string;
  label: string;
  /** Where it holds ("Kalendář · tmavý režim"); empty = everywhere. */
  where: string;
  changes: UiStyleChange[];
  updatedAt: string | null;
}

export interface UiStyles {
  rules: UiStyleRule[];
  css: string;
  fonts: string[];
}

export const NO_UI_STYLES: UiStyles = { rules: [], css: '', fonts: [] };

export const uiStylesApi = {
  load: () => apiGet<UiStyles>('/api/ui-styles'),
  /** Takes saved changes back: their ids, or all of them. */
  remove: (ids: string[] | 'all') => apiPost<UiStyles>('/api/ui-styles/changes', { remove: ids }),
};

const STYLE_ID = 'walter-ui-styles';

/** Puts the user's changes on the page (an empty set takes them off). */
export function applyUiStyles({ css, fonts }: UiStyles) {
  let element = document.getElementById(STYLE_ID);
  if (!css) {
    element?.remove();
    return;
  }
  if (!element) {
    element = document.createElement('style');
    element.id = STYLE_ID;
    document.head.append(element);
  }
  element.textContent = css;
  ensureFonts(fonts);
}
