// What the "?" panel and the Nápověda section say: every keyboard shortcut,
// and a short guide to each screen. One place, so a new shortcut or screen is
// added here once and shows in both.
//
// A new keyboard shortcut belongs in SHORTCUTS; a new screen gets its views
// listed in one of HELP_TOPICS (or a topic of its own).

import type { AppView } from "../types/appView";
import { THEME_SHORTCUT_LABEL } from "../theme/ThemeContext";

export interface Shortcut {
  /** Each entry is one key combination; several mean "or". */
  keys: string[];
  action: string;
  where?: string;
}

export const SHORTCUTS: Shortcut[] = [
  { keys: ["?"], action: "Nápověda k obrazovce, na které jste", where: "kdekoli mimo textové pole" },
  { keys: ["Ctrl K"], action: "Hledat odkudkoli: záznamy i obrazovky (Enter otevře, Shift+Enter otevře profil)", where: "na Macu ⌘K; také tlačítko Hledat… nahoře" },
  { keys: ["Alt+J"], action: "Otevřít nebo zavřít Jarvise" },
  {
    keys: ["Alt+M"],
    action: "Mluvit s Jarvisem: klepnutí začne poslouchat, druhé odešle; podržené klávesy = mluvte a puštěním odešlete",
  },
  { keys: ["Alt+N"], action: "Nová konverzace s Jarvisem", where: "obrazovka Jarvis nebo otevřený panel Jarvise" },
  { keys: ["Alt+T"], action: "Otevřít nebo složit okno Úkolů" },
  { keys: [THEME_SHORTCUT_LABEL], action: "Přepnout světlý / tmavý režim", where: "mimo textové pole" },
  { keys: ["Ctrl +", "Ctrl −"], action: "Přiblížit / oddálit celou aplikaci (50–200 %, pamatuje si poslední nastavení)", where: "na Macu ⌘" },
  { keys: ["Ctrl 0"], action: "Přiblížení zpět na 100 %" },
  { keys: ["Ctrl + kolečko"], action: "Plynulé přiblížení myší nebo gestem na touchpadu" },
  { keys: ["Dva prsty"], action: "Přiblížení v telefonu: roztáhnout nebo stáhnout prsty (posuvník je také v menu)", where: "telefon a tablet" },
  { keys: ["Ctrl+Z"], action: "Vrátit poslední změnu", where: "tabulky subjektů a zakázek, Budoucí funkce" },
  { keys: ["Ctrl+Y", "Ctrl+Shift+Z"], action: "Zopakovat vrácenou změnu", where: "tamtéž" },
  { keys: ["Esc"], action: "Zavřít okno, panel nebo dialog", where: "u Jarvise nejdřív zastaví nahrávání, čtení nebo odpověď" },
  { keys: ["Enter"], action: "Odeslat zprávu nebo uložit pole", where: "Shift+Enter = nový řádek" },
  { keys: ["Ctrl+V"], action: "Vložit obrázek ze schránky", where: "hlášení chyby, Budoucí funkce, přílohy pro Jarvise" },
  { keys: ["↑", "↓", "Enter"], action: "Procházet a otevřít výsledky hledání", where: "vyhledávání v levém menu" },
  { keys: ["↓", "↑"], action: "Posunout čas o čtvrt hodiny později / dřív (s kurzorem v hodinách o hodinu); Enter čas potvrdí", where: "pole Začátek a Konec u události v kalendáři" },
];

export interface HelpTopic {
  id: string;
  title: string;
  /** The screens this guide is about. */
  views: AppView[];
  summary: string;
  points: string[];
}

const SUBJECT_VIEWS: AppView[] = [
  "entities_active", "entities_pending", "entities_archived",
  "projects_subjects_active", "projects_subjects_pending", "projects_subjects_archived",
  "growth_subjects_active", "growth_subjects_pending", "growth_subjects_archived",
];

const COMMISSION_VIEWS: AppView[] = [
  "active", "pending", "archived",
  "projects_active", "projects_pending", "projects_archived",
  "growth_active", "growth_pending", "growth_archived",
];

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: "subjects",
    title: "Subjekty",
    views: SUBJECT_VIEWS,
    summary:
      "Klienti, partneři a tipaři jedné sekce (Veřejné, Neveřejné, Growth Club). Každý řádek je jeden subjekt; kdo má víc společností, má řádek za každou.",
    points: [
      "Záložky nahoře přepínají Aktivní / Ke schválení / Archiv a Klienti / Partneři / Tipaři.",
      "Ikona profilu v levém sloupci otevře profil: všechny údaje, poznámky, dokumenty a zakázky subjektu.",
      "Většinu hodnot upravíte přímo v buňce. Společnost / Obor a Kraj / Lokalita se upravují v profilu, protože jsou do sebe vnořené.",
      "Pod IČO profil ukáže, co o firmě říká rejstřík ARES; „Doplnit z ARES“ zapíše společnost a sídlo.",
      "Filtry jsou v záhlaví sloupců. Tečka u řádku a číslo v menu znamenají změnu od kolegy, kterou jste ještě neviděli; „Potvrdit vše“ v menu je označí jako přečtené.",
      "Stejný subjekt může být klientem i partnerem nebo v jiné sekci: profil ukáže všechny jeho role pohromadě.",
      "„Zobrazit i v sekci…“ v profilu dá subjekt i do další sekce a údaje se pak mezi sekcemi synchronizují. Je-li tam už stejný subjekt (IČO, e-mail, telefon nebo jméno), nabídne se propojení s ním místo nové kopie; chybějící údaje se doplní z druhého záznamu.",
    ],
  },
  {
    id: "commissions",
    title: "Zakázky",
    views: COMMISSION_VIEWS,
    summary:
      "Zakázky jedné sekce: každá patří k jednomu subjektu a má stav, prioritu, termín a přiřazené lidi.",
    points: [
      "Nová zakázka čeká na záložce Ke schválení, hotové a zrušené jsou v Archivu.",
      "V profilu zakázky je „Propojení zakázky“: ke klientovi připojíte partnera a případně tipaře, z kterékoli sekce.",
      "Zakázky přiřazené vám hlídá Jarvis: ty po termínu nebo s termínem do 3 dnů ukáže ve zvonečku a počet na svém tlačítku.",
      "Filtry v záhlaví sloupců, tečky u změn a Ctrl+Z / Ctrl+Y fungují stejně jako u subjektů.",
    ],
  },
  {
    id: "calendar",
    title: "Kalendář",
    views: ["calendar"],
    summary: "Vaše vlastní události (kolegové je nevidí). Na telefonu se otevře Program: události týdne den po dni.",
    points: [
      "Událost přidáte tlačítkem „+ Nová událost“, kliknutím (na telefonu klepnutím) do dne nebo času, v týdenním a denním pohledu i tažením přes čas. Kliknutím na událost ji upravíte.",
      "Pohled (měsíc, týden, den, program, rok) přepnete vpravo nahoře; datum události změníte ve formuláři.",
      "Čas začátku a konce napíšete přímo do pole: „13:30“, „1330“, „13.30“ i jen „9“. Můžete ho také vybrat ze seznamu pod polem (u konce ukazuje i délku události) nebo na ciferníku pod ikonou hodin.",
      "Když změníte začátek, konec se posune s ním a událost zůstane stejně dlouhá.",
      "Jarvis umí události přidat, posunout i smazat („Připomeň mi zítra v 9 zavolat Novákovi“); smazání vždy potvrzujete vy.",
    ],
  },
  {
    id: "tasks",
    title: "Úkoly",
    views: ["tasks"],
    summary: "Jednoduchý seznam úkolů: váš osobní a společný týmový.",
    points: [
      "Úkol je K udělání, Později nebo Hotovo. Úkol „Později“ s datem se v ten den sám vrátí do K udělání.",
      "Okno úkolů otevřete odkudkoli tlačítkem vpravo nahoře nebo Alt+T.",
      "Osobní seznam vidí i kolegové, upravit ho můžete jen vy (a admin).",
    ],
  },
  {
    id: "teamchat",
    title: "Týmový chat",
    views: ["teamchat"],
    summary: "Místnosti pro celý tým.",
    points: [
      "Napište @Jarvis a otázku: Jarvis odpoví do místnosti všem. Vidí přitom jen veřejnou sekci a nic nemění.",
      "Enter odešle zprávu, Shift+Enter udělá nový řádek.",
    ],
  },
  {
    id: "pipeline",
    title: "Analytika zakázek",
    views: ["pipeline"],
    summary: "Jak si stojí obchod: zakázky podle stavu, po měsících a ty největší rozjednané.",
    points: [
      "Nahoře otevřené zakázky (a kolik je po termínu), provize v jednání, úspěšnost a získaná provize za 12 měsíců.",
      "Graf podle stavu přepnete mezi počtem a provizí; graf po měsících mezi novými a získanými zakázkami.",
      "Zakázka propojená s klientem, partnerem i tipařem se počítá jednou. Částka je provize, jinak rozpočet.",
    ],
  },
  {
    id: "data_quality",
    title: "Kvalita dat",
    views: ["data_quality"],
    summary: "Co je v datech potřeba opravit.",
    points: [
      "Možné duplicity (stejné IČO, telefon, e-mail nebo název firmy), neplatné IČO, chybějící jméno či kontakt a řádky s výchozími hodnotami.",
      "Zakázky po termínu, bez přiřazení nebo aktivní bez termínu, a schválení čekající déle než 14 dní.",
      "Tlačítko u každé položky otevře daný záznam.",
    ],
  },
  {
    id: "finance",
    title: "Finance",
    views: ["finance"],
    summary: "Všechno, co aplikace stojí, a odkud to číslo je.",
    points: [
      "Napojeno = číslo přímo od poskytovatele, Pevná cena = potvrzeno z faktury, Nepotvrzeno = odhad.",
      "Historie ukazuje platby měsíc po měsíci od září 2025, v korunách podle kurzu ČNB toho dne.",
      "Hosting: co která služba na Railway stojí v tomto období, odhad účtu proti minulému, co je v databázi a kde jsou zálohy.",
      "Záložka Jarvis: rozbor nákladů na otázky (model, čas, tokeny, cena po částech, kdy a proč), kdo se ptá nejvíc a hodnocení 👍/👎. Totéž je v Jarvis › Analýza.",
    ],
  },
  {
    id: "documents",
    title: "Dokumenty",
    views: ["documents"],
    summary: "Všechny nahrané soubory: komu patří, kolik zabírají a co jejich uložení stojí.",
    points: [
      "Nahoře počet souborů, kolik místa zabírají, co uložení stojí měsíčně, duplicity a smazané soubory držené pro obnovu.",
      "Pruhy podle typu, sekce a subjektu i dlaždice Duplicity filtrují tabulku; hledání najde název souboru, složku i subjekt.",
      "Kliknutím na záhlaví sloupce řadíte. U souboru jde otevřít profil subjektu, soubor stáhnout nebo smazat (smazaný se rok drží pro obnovu).",
      "Dlaždice Bez subjektu ukáže soubory smazaných subjektů po bývalých subjektech: vybrané přesunete k subjektu (i k novému v archivu) nebo smažete. „Vybrat jen kopie“ vybere ty, jejichž soubory jsou celé uložené jinde.",
      "Vývoj v čase: velikost úložiště, přírůstek a náklady po měsících; najetím na sloupec uvidíte podrobnosti.",
    ],
  },
  {
    id: "analytics",
    title: "Ostatní",
    views: ["analytics"],
    summary: "Jak se aplikace používá.",
    points: [
      "Návštěvy sekcí a čas v nich, aktivita jednotlivých uživatelů a přihlášení.",
      "Kliknutí na veřejný formulář.",
    ],
  },
  {
    id: "future",
    title: "Budoucí funkce",
    views: ["future"],
    summary: "Nápady a plánované funkce aplikace a jejich stav.",
    points: [
      "Detail funkce má poznámky a přílohy; obrázek vložíte Ctrl+V.",
      "Odložené a zrušené funkce se samy přesunou do archivu.",
    ],
  },
  {
    id: "bugs",
    title: "Hlášení chyb",
    views: ["bugs"],
    summary: "Nahlášené chyby a jejich řešení.",
    points: [
      "Chybu nahlásíte odkudkoli vlaječkou vpravo nahoře; datum, obrazovka a autor se vyplní samy.",
      "Snímek obrazovky vložíte Ctrl+V, přetažením nebo tlačítkem pro snímek.",
      "Popis můžete nadiktovat: tlačítko Diktovat u pole Popis, druhým kliknutím nahrávání ukončíte a text se doplní. Je-li název prázdný, vezme se z první věty.",
      "Odeslané hlášení jde opravit tlačítkem Upravit v jeho detailu (název, popis, závažnost, přidat a odebrat snímky): autor své, admini a manažeři každé.",
      "Hlášení třídí admini a manažeři.",
    ],
  },
  {
    // Not "jarvis": that is JARVIS_TOPIC (the assistant itself), shown beside
    // this one; the same id gave Nápověda two "Jarvis" links to one place.
    id: "jarvis-screen",
    title: "Obrazovka Jarvis",
    views: ["jarvis"],
    summary: "Jarvis na celé obrazovce. Velín: Jarvis a konverzace uprostřed, vpravo panel Přehled s tím, co je potřeba teď.",
    points: [
      "Přehled má tři záložky: Teď (další událost v kalendáři, co je po termínu nebo na dnes a návrhy čekající na potvrzení), Úkoly a Jarvis (model, hlas, paměť, šablony, služby). Tlačítkem Přehled vpravo nahoře ho skryjete; zařízení si to pamatuje.",
      "Záložka Konverzace: všechny konverzace s hledáním, připnutím (špendlík), přejmenováním a smazáním. Nová konverzace: Alt+N.",
      "Méně používané části (Co Jarvis umí, Upozornění, Nastavení, Analýza) jsou v nabídce Více. Na telefonu a v úzkém okně přepínáte Konverzace a Přehled.",
      "Schopnosti: co Jarvis umí, po oblastech, s ukázkovými otázkami – kliknutím se otázka vloží do pole.",
      "Šablony: otázky, které kladete často, uložené pod krátkým názvem. Sdílenou šablonu uvidí celý tým.",
      "Paměť: co si o vás Jarvis pamatuje napříč konverzacemi (řekněte „pamatuj si…“). Poznámky upravíte, smažete nebo paměť vypnete.",
      "Hromadné změny: „všem těmto zakázkám nastav…“ – Jarvis připraví jednu kartu až pro 50 záznamů a vy ji potvrdíte najednou.",
      "E-maily: koncept od Jarvise odešlete z karty tlačítkem Odeslat (s potvrzením, kopie vám); odpovědi přijdou do vaší schránky.",
      "Nastavení: model (Auto vybírá sám podle otázky), hlas, čtení nahlas a klávesové zkratky.",
      "Konverzaci stáhnete jako Markdown tlačítkem Exportovat v záhlaví.",
      "Analýza (jen admini): každá otázka s modelem, časem, tokeny a cenou po částech – kde, kdy a proč Jarvis stojí nejvíc.",
      "Plovoucí tlačítko Jarvise vpravo dole funguje dál na všech ostatních obrazovkách (Alt+J); rozpracovaná konverzace je tatáž.",
    ],
  },
  {
    id: "palettes",
    title: "Motivy",
    views: ["palettes"],
    summary: "Barvy a písma aplikace, zvlášť pro světlý a tmavý režim.",
    points: [
      `Mezi světlým a tmavým režimem přepnete ${THEME_SHORTCUT_LABEL} nebo tlačítkem v menu.`,
      "Části: Moje palety, Týmové palety (výběr těch nejlepších pro všechny) a Palety kolegů, po jednotlivých lidech.",
      "Vaše palety kolegové vidí automaticky; zámkem u palety ji skryjete. Ikonou týmu ji dáte mezi Týmové palety.",
      "Použít nebo Uložit k sobě vytvoří vaši vlastní kopii: pozdější změny kolegy se vás netýkají.",
      "Přechody: u Primární barvy, Akcentu, Pozadí a Povrchu přepněte v úpravě palety (tužka) z Plné barvy na Přechod. Lineární, kruhový nebo kuželový, až 8 barev: tažením na liště je posunete, kliknutím do lišty přidáte, barvu vyberete nebo napíšete (#2563eb).",
      "Přechodem se malují tlačítka, odznaky, pozadí stránky, menu a karty; text, rámečky a tabulky zůstávají v základní (plné) barvě.",
      "V úpravě palety je i Upravit pomocí AI (jednou větou, co změnit) a Kdo ji vidí: jen já, kolegové, nebo tým.",
      "Paletu vám připraví i Jarvis („vytvoř tmavou paletu do zelena“): hned ji vidíte na celé aplikaci a uložíte ji tlačítkem na kartě.",
      "Úpravy prvků: vlastní vzhled jednotlivých tlačítek a textů, který jste si řekli Jarvisovi. Každou úpravu tu zrušíte košem, všechny najednou tlačítkem Zrušit všechny.",
    ],
  },
  {
    id: "admin_users",
    title: "Správa uživatelů",
    views: ["admin_users"],
    summary: "Účty, role a sekce, do kterých kdo vidí.",
    points: [
      "Role: Admin (vše), Manager, Salesman a Viewer (jen čtení).",
      "Přístup do sekcí: vše, jen Veřejné, jen Neveřejné nebo jen Growth Club.",
    ],
  },
  {
    id: "safety",
    title: "Bezpečnost a zálohy",
    views: ["safety"],
    summary: "Kdo co kdy změnil, a zálohy, ze kterých jde data obnovit.",
    points: ["Každá změna v databázi se zapisuje i s autorem, včetně změn od Jarvise."],
  },
  {
    id: "help",
    title: "Nápověda",
    views: ["help"],
    summary: "Tato stránka: klávesové zkratky a průvodce všemi obrazovkami.",
    points: ["Nápovědu k obrazovce, na které právě jste, otevřete odkudkoli klávesou ? nebo tlačítkem ? v menu vedle vašeho účtu."],
  },
];

export const JARVIS_TOPIC: HelpTopic = {
  id: "jarvis",
  title: "Jarvis",
  views: [],
  summary: "AI asistent, který zná data aplikace. Otevřete ho tlačítkem vpravo dole nebo Alt+J.",
  points: [
    "Najde subjekty a zakázky (i s překlepem), otevře záznam, shrne poznámky a dokumenty.",
    "Změny jen navrhuje: zápis proběhne, až kliknete na Potvrdit.",
    "Umí kalendář, připomínky, ranní přehled, koncept e-mailu, dokument ve Wordu, PDF nebo Excelu a hledání na webu.",
    "Mluvit s ním můžete Alt+M nebo tlačítkem mikrofonu; odpověď vám přečte nahlas.",
    "Ví, který záznam máte otevřený: stačí napsat „tenhle klient“.",
    "Mění i vzhled aplikace: celou paletu (na zkoušku, uložíte ji na kartě) i jednotlivé prvky („tlačítko Přidat zelené“, „větší písmo v menu“). Tlačítkem Ukázat prvek u pole pro zprávu kliknete přímo na to, co chcete změnit.",
  ],
};

export const topicForView = (view: AppView): HelpTopic | undefined =>
  HELP_TOPICS.find((topic) => topic.views.includes(view));
