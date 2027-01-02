// Jarvis's tools for the look of the app (look.js has the rules behind them).

import { z } from 'zod/v4';
import { SiteFetchError, describeSiteStyle, readSiteStyle } from '../palettes/siteColors.js';
import { normalizeWebsite } from '../palettes/aiPalette.js';
import { SCREEN_IDS, UI_ELEMENTS, UI_SCREENS } from '../ui-styles/catalog.js';
import { styleProps } from '../ui-styles/rules.js';
import {
  LookError,
  buildPaletteProposal,
  describePalettes,
  describeSaved,
  findElements,
  modeFor,
  paletteInput,
  readability,
  resolveTarget,
  styleCard,
} from './look.js';
import { truncate } from './catalog.js';

const LIMITS = { palette: 3, style: 6 };
const count = (ctx, kind) => {
  ctx.lookChanges = ctx.lookChanges ?? { palette: 0, style: 0 };
  ctx.lookChanges[kind] += 1;
  if (ctx.lookChanges[kind] > LIMITS[kind]) throw new LookError('V jedné odpovědi už to stačilo. Řekni uživateli, co je hotové, a zbytek nech na další zprávu.');
};

const savedRules = async (ctx) => (await ctx.api.request('GET', '/api/ui-styles')).rules;

const change = z
  .object({
    target: z.string().max(60).describe('Název ze seznamu v popisu nástroje, target z ui_elements, nebo vybraný prvek z kontextu.'),
    all_alike: z.boolean().optional().describe('true = všechny stejné prvky, ne jen tento jeden (např. všechna tlačítka toho druhu).'),
    style: styleProps.describe('Jen to, co se mění. null vlastnost vrátí na původní.'),
    screen: z.enum(['current', ...SCREEN_IDS]).optional().describe('Jen na jedné obrazovce; vynech = všude, kde prvek je.'),
    mode: z
      .enum(['light', 'dark', 'both'])
      .optional()
      .describe('Obvykle vynech: tlačítko s výplní i textem naráz a barvy palety platí v obou režimech, jiné barvy zadané číslem jen v tom, který má uživatel zapnutý. both, když to uživatel chce všude.'),
    state: z.enum(['normal', 'hover']).optional().describe('hover = vzhled při najetí myší. Ztmavení při najetí si výplň dělá sama.'),
  })
  .strict();

export const LOOK_TOOLS = [
  {
    name: 'palettes',
    description:
      'Barevné palety (motivy) uživatele: id, název, světlý/tmavý režim, 7 barev, písma, přechody a která se používá. ' +
      'Zavolej před úpravou nebo přepnutím palety a když potřebuješ znát současné barvy.',
    input: z.object({ colleagues: z.boolean().optional().describe('true = přidej i palety kolegů a týmové.') }).strict(),
    label: () => 'Prohlížím palety',
    async run(input, ctx) {
      const [rows, shared] = await Promise.all([
        ctx.api.request('GET', '/color-palettes'),
        input.colleagues ? ctx.api.request('GET', '/color-palettes/shared') : null,
      ]);
      return describePalettes(rows, { theme: ctx.ui.theme, shared });
    },
  },
  {
    name: 'site_colors',
    description:
      'Přečte skutečné barvy a písma webu z jeho stylů (barva značky, nejpoužívanější barvy, písma). Použij, když má paleta ' +
      'vycházet z webu firmy („paletu podle našeho webu“). Jen adresa, kterou dal uživatel nebo která je v datech.',
    input: z.object({ url: z.string().min(3).max(300) }).strict(),
    label: (input) => `Čtu barvy webu ${truncate(input.url.replace(/^https?:\/\//, ''), 40)}`,
    async run(input, ctx) {
      const url = normalizeWebsite(input.url.trim());
      if (!url) throw new LookError('Tohle není platná webová adresa.');
      try {
        return { styl_webu: describeSiteStyle(await readSiteStyle(url, { signal: ctx.signal })) };
      } catch (error) {
        if (!(error instanceof SiteFetchError)) throw error;
        throw new LookError(`Styly webu se nepodařilo přečíst (${error.message}). Zeptej se uživatele na barvy nebo na logo v příloze.`);
      }
    },
  },
  {
    name: 'propose_palette',
    description:
      'Barevná paleta celé aplikace: nová, úprava uložené, nebo přepnutí na jinou. Uživatel ji hned uvidí na sobě jako zkoušku, ' +
      'ale NEULOŽÍ se: uloží ji až on tlačítkem na kartě. Barvy: primary = tlačítka a aktivní prvky, accent = druhé zvýraznění, ' +
      'background = pozadí stránky, surface = karty, tabulky a menu, text, muted = vedlejší text, border = čáry. ' +
      'Světlá paleta má světlé pozadí a tmavý text, tmavá naopak. Kontrast: text na background i surface aspoň 7:1, muted na surface ' +
      '4.5:1, primary na surface 3:1; background a surface blízko sebe, ale rozlišitelné. Je-li přiložené logo, vyjdi z jeho barev. ' +
      'Na jednu konkrétní věc (tlačítko, hlavička) je style_elements, ne paleta.',
    input: paletteInput,
    label: (input) => (input.action === 'use' ? 'Přepínám paletu' : input.action === 'update' ? 'Upravuji paletu' : `Připravuji paletu „${truncate(input.name ?? '', 40)}“`),
    async run(input, ctx) {
      count(ctx, 'palette');
      const rows = await ctx.api.request('GET', '/color-palettes');
      const card = buildPaletteProposal(input, { rows, theme: ctx.ui.theme });
      ctx.emitLook(card);
      return {
        paleta: card.title,
        rezim: card.palette.mode === 'dark' ? 'tmavý' : 'světlý',
        ...(card.changes ? { zmeny: card.changes.map((row) => `${row.label}: ${row.fromText} → ${row.toText}`) } : {}),
        ...(card.warnings ? { upozorneni: card.warnings } : {}),
        stav: 'Uživatel ji teď vidí na celé aplikaci na zkoušku. Není uložená: uloží ji tlačítkem Uložit na kartě, nebo zahodí.',
      };
    },
  },
  {
    name: 'theme_mode',
    description: 'Přepne aplikaci do světlého nebo tmavého režimu („zapni tmavý režim“). Provede se hned.',
    input: z.object({ mode: z.enum(['light', 'dark']) }).strict(),
    label: (input) => (input.mode === 'dark' ? 'Zapínám tmavý režim' : 'Zapínám světlý režim'),
    async run(input, ctx) {
      const already = ctx.ui.theme === input.mode;
      ctx.ui.theme = input.mode;
      if (!already) ctx.emitTheme(input.mode);
      return { rezim: input.mode === 'dark' ? 'tmavý' : 'světlý', stav: already ? 'Tento režim už byl zapnutý.' : 'Přepnuto.' };
    },
  },
  {
    name: 'ui_elements',
    description:
      'Najde prvky aplikace, jejichž vzhled jde změnit: tlačítka, záložky, nadpisy, sloupce, štítky na obrazovkách, které měl ' +
      'uživatel teď nebo naposledy otevřené, s jejich barvami, a už uložené úpravy. Zavolej, když prvek není v seznamu u ' +
      'style_elements (např. konkrétní tlačítko podle nápisu), nebo když chceš vědět, co už je upravené.',
    input: z.object({ query: z.string().trim().max(80).optional().describe('Nápis nebo druh prvku, např. „tlačítko Obnovit“, „sloupec Stav“.') }).strict(),
    label: (input) => (input.query ? `Hledám prvek „${truncate(input.query, 40)}“` : 'Prohlížím prvky obrazovky'),
    async run(input, ctx) {
      return findElements(ctx.ui, { query: input.query, saved: await savedRules(ctx) });
    },
  },
  {
    name: 'style_elements',
    description:
      'Změní vzhled jednotlivých prvků aplikace (jen u tohoto uživatele): barvu textu a ikony, výplň včetně přechodu, rámeček, ' +
      'zaoblení, písmo, velikost, tučnost, stín, průhlednost, okraje. Provede se hned a zůstane i příště; karta má Vrátit zpět. ' +
      'Vše, co k sobě patří, pošli jedním voláním. U celých ploch (menu, hlavička tabulky, profil) platí text a písmo pro texty uvnitř. Když měníš výplň, zadej i čitelnou barvu textu. Skrýt nebo přesunout prvek nejde. ' +
      'Prvky, které znáš bez hledání (target = název):\n' +
      UI_ELEMENTS.map((element) => `${element.id} = ${element.label}`).join('\n') +
      '\nOstatní najdi přes ui_elements. Obrazovky: ' +
      SCREEN_IDS.map((id) => `${id} = ${UI_SCREENS[id]}`).join(', ') +
      '.',
    input: z
      .object({
        title: z.string().trim().min(1).max(80).describe('Krátce česky, co se změnilo: „Zelené tlačítko Přidat“.'),
        changes: z.array(change).max(12).optional(),
        remove: z
          .union([z.literal('all'), z.array(z.string().max(20)).max(50)])
          .optional()
          .describe('Zrušit uložené úpravy: jejich id z ui_elements, nebo all = všechny.'),
        reason: z.string().max(300).optional(),
      })
      .strict(),
    label: (input) => `Měním vzhled: ${truncate(input.title ?? '', 50)}`,
    async run(input, ctx) {
      if (!input.changes?.length && !input.remove?.length) throw new LookError('Není co změnit: pošli changes nebo remove.');
      count(ctx, 'style');
      const saved = await savedRules(ctx);
      const notes = [];
      const set = (input.changes ?? []).map((item) => {
        const element = resolveTarget(item.target, { ui: ctx.ui, saved, all: item.all_alike === true });
        const screen = item.screen === 'current' ? ctx.ui.screen : item.screen ?? null;
        const mode = modeFor(item.mode, item.style, ctx.ui.theme, element.kind);
        const note = readability(item.style, element, ctx.ui);
        if (note) notes.push(`${element.label}: ${note}`);
        if (mode && mode !== ctx.ui.theme) notes.push(`${element.label}: platí jen v ${mode === 'dark' ? 'tmavém' : 'světlém'} režimu, uživatel má teď zapnutý druhý`);
        const { target, label, kind, selector } = element;
        return { target, label, kind, selector, screen, mode, state: item.state ?? 'normal', props: item.style };
      });
      let result;
      try {
        result = await ctx.api.request('POST', '/api/ui-styles/changes', { set, remove: input.remove ?? [] });
      } catch (error) {
        if (error?.status === 400) throw new LookError(error.message);
        throw error;
      }
      const card = styleCard({ title: input.title, before: result.before, after: result.after, reason: input.reason });
      if (!card.rows.some((row) => row.changes.length || row.removed.length)) throw new LookError('Tak už to vypadá, není co měnit.');
      ctx.emitLook(card);
      const touched = new Set(result.after.filter((item) => item.rule).map((item) => item.id));
      return {
        zmeneno: describeSaved(result.rules.filter((rule) => touched.has(rule.id))),
        ...(result.after.some((item) => !item.rule) ? { zruseno: result.before.filter((item) => !touched.has(item.id) && item.rule).map((item) => item.rule.label) } : {}),
        ...(notes.length ? { poznamky: notes } : {}),
        stav: 'Hotovo, uživatel to už vidí. Může to vrátit tlačítkem Vrátit zpět na kartě; všechny úpravy jsou v Motivech.',
      };
    },
  },
];
