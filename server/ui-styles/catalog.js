// Úpravy prvků: the parts of the app a person can name without pointing at
// them ("levé menu", "hlavička tabulky", "tlačítko Přidat"). Jarvis gets this
// list in its tool description, so most requests need no look-up first.
// Anything not here is found on the screen itself (the browser sends what it
// shows, client/src/theme/uiInventory.ts) or picked with the mouse.
//
// A saved change keeps the `id`, not the selector, so renaming a class only
// means editing it here. tests/ui-styles.test.js checks that every class
// below still exists in the client.
//
// kind: 'button' | 'link' | 'tab' | 'menu' are clickable: their text and icon
// colours also reach the label and icon inside, and a changed background gets
// its own hover shade (rules.js, buildCss).
// rest: colours go only to the items that are not open, so the open one stays
// recognisable (it has an entry of its own); sizes and fonts go to all.
// text: the texts inside that carry a colour or size of their own. What is set
// on the whole panel reaches them too ("menu bílým písmem").
// underBackground: what else a new background needs. A screen's root paints
// --page-bg over .main-content, so it has to let the new colour through.
// alsoBackground: where the same background is painted too ('' = the page
// itself, whose edge shows around the app).
// keepInside: what lies on it (cards, tables, the open tab) keeps its own look.
// grid: an ag-Grid table, which has colour variables of its own.
// clear: parts inside that paint over the panel and have to let its new
// background through.

export const UI_ELEMENTS = [
  // The left menu
  { id: 'menu', label: 'Levé menu (celý panel)', kind: 'box', selectors: ['.sidebar'], text: ['.sidebar-button:not(.active)', '.sidebar-group-header', '.sidebar-heading', '.user-name', '.user-role', '.sidebar-brand-logo', '.sidebar-help-button'], clear: ['.sidebar-header', '.sidebar-footer'] },
  { id: 'menu.item', label: 'Položky levého menu', kind: 'menu', selectors: ['.sidebar-button'], rest: ':not(.active)' },
  { id: 'menu.item.active', label: 'Otevřená položka levého menu', kind: 'menu', selectors: ['.sidebar-button.active'] },
  { id: 'menu.group', label: 'Sekce v menu (Growth Club, Veřejné, Neveřejné)', kind: 'menu', selectors: ['.sidebar-group-header'] },
  { id: 'menu.heading', label: 'Nadpisy skupin v menu (Práce, Analýza…)', kind: 'text', selectors: ['.sidebar-heading'] },
  { id: 'menu.account', label: 'Účet dole v menu', kind: 'box', selectors: ['.sidebar-footer'], text: ['.user-name', '.user-role', '.sidebar-help-button'] },

  // The top right corner
  { id: 'top.buttons', label: 'Tlačítka vpravo nahoře (všechna)', kind: 'button', selectors: ['.floating-tool'] },
  { id: 'top.search', label: 'Tlačítko Hledat vpravo nahoře', kind: 'button', selectors: ['.floating-tool--search'] },
  { id: 'top.bug', label: 'Tlačítko hlášení chyby vpravo nahoře', kind: 'button', selectors: ['.floating-tool--bug'] },
  { id: 'top.tasks', label: 'Tlačítko Úkoly vpravo nahoře', kind: 'button', selectors: ['.floating-tool--tasks'] },

  // Every page
  { id: 'page', label: 'Pozadí stránky', kind: 'box', selectors: ['.main-content'], underBackground: '--page-bg: transparent;', alsoBackground: ['', 'body'], keepInside: true },
  { id: 'page.title', label: 'Nadpis stránky', kind: 'heading', selectors: ['.page-title', '.main-content:not(.main-content--jarvis) h1'] },
  { id: 'tabs', label: 'Lišta záložek nad tabulkami', kind: 'box', selectors: ['.navigation-tabs'], text: ['.nav-tab:not(.active)'], keepInside: true },
  { id: 'tabs.tab', label: 'Záložky nad tabulkami (Klienti, Partneři, Aktivní…)', kind: 'tab', selectors: ['.nav-tab'], rest: ':not(.active)' },
  { id: 'tabs.tab.active', label: 'Otevřená záložka nad tabulkami', kind: 'tab', selectors: ['.nav-tab.active'] },
  { id: 'button.add', label: 'Tlačítko „+ Přidat“ nad tabulkami', kind: 'button', selectors: ['.add-user-btn'] },
  {
    id: 'button.main',
    label: 'Všechna hlavní (plná barevná) tlačítka v aplikaci',
    kind: 'button',
    selectors: [
      '.add-user-btn',
      '.task-btn--primary',
      '.bug-btn--primary',
      '.admin-users-save:not(.admin-users-save--secondary)',
      '.dov-button--primary',
      '.slm-btn--primary',
      '.jws-btn--primary',
      '.ec-notes-submit',
      '.profile-notes__submit',
      '.ai-palette__submit',
      '.fc-addEvent-button',
      '.new-room-btn',
      '.team-chat-send',
    ],
  },

  // Tables
  { id: 'table', label: 'Tabulka: rámeček, rohy a podklad (výplň řádků je table.row)', kind: 'box', selectors: ['.ag-root-wrapper'], grid: true },
  { id: 'table.header', label: 'Hlavička tabulky', kind: 'box', selectors: ['.ag-header'], text: ['.ag-header-cell-text', '.ag-header-cell button', '.ag-header-cell .ag-react-container span'] },
  { id: 'table.header.text', label: 'Názvy sloupců v hlavičce tabulky', kind: 'text', selectors: ['.ag-header-cell-text', '.ag-header-cell .ag-react-container span'] },
  { id: 'table.row', label: 'Řádky tabulky', kind: 'row', selectors: ['.ag-row'], text: ['.ag-cell'] },
  { id: 'table.row.even', label: 'Každý druhý řádek tabulky', kind: 'row', selectors: ['.ag-row-even'], text: ['.ag-row-even .ag-cell'] },
  { id: 'table.cell', label: 'Buňky tabulky (text)', kind: 'text', selectors: ['.ag-cell'] },
  { id: 'table.profile', label: 'Tlačítko profilu na začátku řádku', kind: 'button', selectors: ['.profile-cell-btn'] },
  { id: 'table.approve', label: 'Tlačítko Schválit v řádku', kind: 'button', selectors: ['.inrow-approve-btn'] },
  { id: 'table.archive', label: 'Tlačítko Archivovat v řádku', kind: 'button', selectors: ['.inrow-archive-btn'] },
  { id: 'table.delete', label: 'Tlačítko Smazat v řádku', kind: 'button', selectors: ['.inrow-delete-btn'] },

  // The profile panel
  { id: 'profile', label: 'Profil subjektu (celý panel)', kind: 'box', selectors: ['.ec-profile-main'], text: ['.ec-column-title', '.field-group-title', '.field-label', '.field-value'] },
  { id: 'profile.header', label: 'Hlavička profilu', kind: 'box', selectors: ['.ec-profile-header'], text: ['.ec-profile-title', '.ec-profile-type'] },
  { id: 'profile.button', label: 'Tlačítka v hlavičce profilu', kind: 'button', selectors: ['.ec-header-action'] },
  { id: 'profile.group', label: 'Skupiny polí v profilu', kind: 'box', selectors: ['.field-group'], text: ['.field-group-title', '.field-label', '.field-value'] },
  { id: 'profile.group.title', label: 'Nadpisy skupin polí v profilu', kind: 'heading', selectors: ['.field-group-title'] },
  { id: 'profile.label', label: 'Popisky polí v profilu', kind: 'text', selectors: ['.field-label'] },
  { id: 'profile.value', label: 'Hodnoty polí v profilu', kind: 'text', selectors: ['.field-value'] },

  // Work screens
  { id: 'calendar.event', label: 'Události v kalendáři', kind: 'button', selectors: ['.fc-event'] },
  { id: 'calendar.today', label: 'Dnešní den v kalendáři', kind: 'box', selectors: ['.fc-day-today'] },
  { id: 'calendar.button', label: 'Tlačítka kalendáře (Měsíc, Týden, Dnes…)', kind: 'button', selectors: ['.fc-button'] },
  { id: 'tasks.row', label: 'Řádky úkolů', kind: 'box', selectors: ['.task-row'] },
  { id: 'tasks.window', label: 'Plovoucí okno Úkoly', kind: 'box', selectors: ['.tasks-widget'] },
  { id: 'chat.message', label: 'Zprávy v týmovém chatu', kind: 'box', selectors: ['.message-bubble'] },
  { id: 'search', label: 'Okno hledání (Ctrl+K)', kind: 'box', selectors: ['.search-palette'] },

  // Jarvis
  { id: 'jarvis.launcher', label: 'Tlačítko Jarvise v rohu', kind: 'button', selectors: ['.jarvis-launcher'] },
  { id: 'jarvis.panel', label: 'Panel Jarvise', kind: 'box', selectors: ['.jarvis-panel'] },
  { id: 'jarvis.question', label: 'Moje otázky v Jarvisovi', kind: 'box', selectors: ['.jarvis-question'] },
  { id: 'jarvis.answer', label: 'Odpovědi Jarvise', kind: 'text', selectors: ['.jarvis-answer'] },
  { id: 'jarvis.send', label: 'Tlačítko Odeslat v Jarvisovi', kind: 'button', selectors: ['.jarvis-send'] },

  // The footer and the phone
  { id: 'footer', label: 'Spodní lišta aplikace', kind: 'box', selectors: ['.app-footer'], text: ['.footer-link'] },
  { id: 'footer.link', label: 'Odkazy ve spodní liště', kind: 'link', selectors: ['.footer-link'] },
  { id: 'phone.topbar', label: 'Horní lišta v telefonu', kind: 'box', selectors: ['.mobile-topbar'] },
  { id: 'phone.card', label: 'Karty záznamů v telefonu', kind: 'box', selectors: ['.phone-card'] },
];

const BY_ID = new Map(UI_ELEMENTS.map((element) => [element.id, element]));
export const elementById = (id) => BY_ID.get(id) ?? null;

// The screens a change can be limited to. The ids are what the client puts in
// <html data-screen> (client/src/theme/screens.ts); the status tabs of one
// table (Aktivní / Ke schválení / Archiv) are one screen.
export const UI_SCREENS = {
  entities: 'Subjekty · Veřejné',
  commissions: 'Zakázky · Veřejné',
  projects_subjects: 'Subjekty · Neveřejné',
  projects: 'Zakázky · Neveřejné',
  growth_subjects: 'Subjekty · Growth Club',
  growth: 'Zakázky · Growth Club',
  jarvis: 'Jarvis',
  calendar: 'Kalendář',
  tasks: 'Úkoly',
  teamchat: 'Týmový chat',
  pipeline: 'Analytika zakázek',
  data_quality: 'Kvalita dat',
  finance: 'Finance',
  documents: 'Dokumenty',
  analytics: 'Ostatní',
  admin_users: 'Správa uživatelů',
  safety: 'Bezpečnost a zálohy',
  future: 'Budoucí funkce',
  bugs: 'Hlášení chyb',
  palettes: 'Motivy',
  help: 'Nápověda',
};
export const SCREEN_IDS = Object.keys(UI_SCREENS);
