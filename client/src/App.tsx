import React, { Suspense, lazy, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  AuthProvider,
  canAccessGrowthSystem,
  canAccessProjectsSystem,
  canAccessStandardSystem,
  getDefaultViewForScope,
  isViewAllowedForRole,
  isViewAllowedForScope,
  useAuth,
} from './auth/AuthContext';
import { Menu } from 'lucide-react';
import { ThemeProvider } from './theme/ThemeContext';
import { UndoRedoProvider } from './utils/undoRedo';
import Login from './auth/Login';
import Sidebar from './components/Sidebar';
import Footer from './components/Footer';
import FloatingTools from './components/FloatingTools';
import { OPEN_HELP_EVENT } from './help/openHelp';
import SearchPalette, { OPEN_SEARCH_EVENT } from './components/SearchPalette';
import JarvisPanel from './jarvis/JarvisPanel';
import type { JarvisOpenAction } from './jarvis/jarvisApi';
import { trackEvent, trackSectionStart } from './utils/analytics';
import type { AppView } from './types/appView';
import type { GlobalSearchResult, GridSearchNavigationTarget, SearchTable } from './types/globalSearch';
import type { UserInterface } from './usersGrid/user.interface';
import type { FutureFunction } from './futureFunctions/futureFunction.interface';
import { apiGet } from './utils/api';
import { getStoredAppView, setStoredAppView } from './utils/navigationState';
import { screenOf } from './theme/screens';
import { rememberScreen } from './theme/uiInventory';
import { ActivityProvider } from './activity/ActivityContext';
import { SubjectNavigationProvider, type SubjectNavigationRequest } from './utils/subjectNavigation';
import './components/Sidebar.css';

// Screens load the first time they are opened, so the app starts with a far
// smaller download: ag-Grid, FullCalendar and the charts come with the
// screens that use them.
const PaletteManager = lazy(() => import('./theme/PaletteManager'));
const GeneralSectionView = lazy(() => import('./views/GeneralSectionView'));
const FutureFunctionsView = lazy(() => import('./views/FutureFunctionsView'));
const TeamChatView = lazy(() => import('./views/TeamChatView'));
const HelpView = lazy(() => import('./views/HelpView'));
const FullCalendarView = lazy(() => import('./views/FullCalendarView'));
const AnalyticsView = lazy(() => import('./views/AnalyticsView'));
const AdminUsersView = lazy(() => import('./views/AdminUsersView'));
const SafetyView = lazy(() => import('./views/SafetyView'));
const FinanceView = lazy(() => import('./views/FinanceView'));
const DataQualityView = lazy(() => import('./views/DataQualityView'));
const PipelineView = lazy(() => import('./views/PipelineView'));
const DocumentsOverviewView = lazy(() => import('./views/DocumentsOverviewView'));
const TasksView = lazy(() => import('./views/TasksView'));
const BugReportsView = lazy(() => import('./views/BugReportsView'));
const ProjectsSectionView = lazy(() => import('./views/ProjectsSectionView'));
const GrowthSectionView = lazy(() => import('./views/GrowthSectionView'));

type SearchField = keyof UserInterface;
type SearchStatus = 'accepted' | 'pending' | 'archived';

type SearchableRecord = {
  table: SearchTable;
  view: AppView;
  row: UserInterface;
};

type SearchableFutureFunction = {
  row: FutureFunction;
  archived: boolean;
};

const FUTURE_FUNCTION_FIELDS: Array<{ key: keyof FutureFunction; label: string }> = [
  { key: 'name', label: 'Název' },
  { key: 'info', label: 'Popis / Info' },
  { key: 'priority', label: 'Priorita' },
  { key: 'complexity', label: 'Složitost' },
  { key: 'phase', label: 'Fáze' },
  { key: 'status', label: 'Stav' }
];

const SEARCH_FIELDS: Array<{ key: SearchField; label: string }> = [
  { key: 'name', label: 'Jméno' },
  { key: 'company', label: 'Společnost' },
  { key: 'field', label: 'Obor / Specializace' },
  { key: 'location', label: 'Lokalita' },
  { key: 'mobile', label: 'Kontakt' },
  { key: 'email', label: 'E-mail' },
  { key: 'website', label: 'Web' },
  { key: 'address', label: 'Adresa' },
  { key: 'commission', label: 'Provize' },
  { key: 'info', label: 'Info / Popis' },
  { key: 'notes', label: 'Poznámky' },
  { key: 'assigned_to', label: 'Odpovědná osoba' },
  { key: 'next_step', label: 'Další krok' },
  { key: 'priority', label: 'Priorita' },
  { key: 'status', label: 'Stav' }
];

const VIEW_LABELS: Record<AppView, string> = {
  active: 'Aktuální přehled',
  pending: 'Ke schválení',
  archived: 'Archiv',
  future: 'Budoucí funkce',
  palettes: 'Motivy',
  jarvis: 'Jarvis',
  calendar: 'Kalendář',
  teamchat: 'Týmový chat',
  analytics: 'Ostatní',
  finance: 'Finance',
  data_quality: 'Kvalita dat',
  pipeline: 'Analytika zakázek',
  documents: 'Dokumenty',
  admin_users: 'Správa uživatelů',
  safety: 'Bezpečnost a zálohy',
  tasks: 'Úkoly',
  bugs: 'Hlášení chyb',
  help: 'Nápověda',
  entities_active: 'Aktuální subjekty',
  entities_pending: 'Subjekty ke schválení',
  entities_archived: 'Archiv subjektů',
  projects_active: 'Projekty - Zakázky - Aktivní',
  projects_pending: 'Projekty - Zakázky - Ke schválení',
  projects_archived: 'Projekty - Zakázky - Archiv',
  projects_subjects_active: 'Projekty - Subjekty - Aktivní',
  projects_subjects_pending: 'Projekty - Subjekty - Ke schválení',
  projects_subjects_archived: 'Projekty - Subjekty - Archiv',
  growth_active: 'Growth Club - Zakázky - Aktivní',
  growth_pending: 'Growth Club - Zakázky - Ke schválení',
  growth_archived: 'Growth Club - Zakázky - Archiv',
  growth_subjects_active: 'Growth Club - Subjekty - Aktivní',
  growth_subjects_pending: 'Growth Club - Subjekty - Ke schválení',
  growth_subjects_archived: 'Growth Club - Subjekty - Archiv'
};

// The phone's top bar names a table screen like its page title on a computer
// ("Zakázky · Veřejné"): the status (Aktivní / Ke schválení / Archiv) is the
// tab right under it. VIEW_LABELS stays as it is for search results, bug
// reports and analytics.
const topbarTitle = (view: AppView): string => {
  const match = /^(?:(projects|growth)_)?(subjects_|entities_)?(?:active|pending|archived)$/.exec(view);
  if (!match) return VIEW_LABELS[view];
  const section = match[1] === 'projects' ? 'Neveřejné' : match[1] === 'growth' ? 'Growth Club' : 'Veřejné';
  return `${match[2] ? 'Subjekty' : 'Zakázky'} · ${section}`;
};

// Deliberately short: a search result pairs this with the view label
// ("Partneři › Aktuální subjekty"), so spelling out "Subjekty - Partneři" here
// would just repeat the half of the line that follows it.
const TABLE_LABELS: Record<SearchTable, string> = {
  clients: 'Klienti',
  partners: 'Partneři',
  tipers: 'Tipaři',
  partner_entities: 'Partneři',
  client_entities: 'Klienti',
  tiper_entities: 'Tipaři'
};

const STATUS_TO_STANDARD_VIEW: Record<SearchStatus, AppView> = {
  accepted: 'active',
  pending: 'pending',
  archived: 'archived'
};

const STATUS_TO_PROJECTS_VIEW: Record<SearchStatus, AppView> = {
  accepted: 'projects_active',
  pending: 'projects_pending',
  archived: 'projects_archived'
};

const STATUS_TO_ENTITIES_VIEW: Record<SearchStatus, AppView> = {
  accepted: 'entities_active',
  pending: 'entities_pending',
  archived: 'entities_archived'
};

const STATUS_TO_PROJECTS_SUBJECTS_VIEW: Record<SearchStatus, AppView> = {
  accepted: 'projects_subjects_active',
  pending: 'projects_subjects_active',
  archived: 'projects_subjects_archived'
};

const STATUS_TO_GROWTH_VIEW: Record<SearchStatus, AppView> = {
  accepted: 'growth_active',
  pending: 'growth_pending',
  archived: 'growth_archived'
};

const STATUS_TO_GROWTH_SUBJECTS_VIEW: Record<SearchStatus, AppView> = {
  accepted: 'growth_subjects_active',
  pending: 'growth_subjects_pending',
  archived: 'growth_subjects_archived'
};

const getGridViewFromAppView = (view: AppView): 'active' | 'pending' | 'archived' => {
  switch (view) {
    case 'pending':
    case 'projects_pending':
    case 'projects_subjects_pending':
    case 'entities_pending':
    case 'growth_pending':
    case 'growth_subjects_pending':
      return 'pending';
    case 'archived':
    case 'projects_archived':
    case 'projects_subjects_archived':
    case 'entities_archived':
    case 'growth_archived':
    case 'growth_subjects_archived':
      return 'archived';
    default:
      return 'active';
  }
};

const normalizeSearchText = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

// Normalize raw entity API response (first_name/last_name/company_name/phone) → UserInterface shape
const normalizeEntityRow = (raw: Record<string, unknown>): UserInterface => {
  const firstName = typeof raw.first_name === 'string' ? raw.first_name : '';
  const lastName = typeof raw.last_name === 'string' ? raw.last_name : '';
  const companyName = typeof raw.company_name === 'string' ? raw.company_name : '';
  const entityId = typeof raw.entity_id === 'string' ? raw.entity_id : '';
  const nameParts = [firstName, lastName].filter(Boolean).join(' ').trim();
  return {
    id: raw.id as number,
    name: nameParts || companyName || entityId,
    company: companyName,
    location: typeof raw.location === 'string' ? raw.location : '',
    mobile: typeof raw.phone === 'string' ? raw.phone : '',
    email: typeof raw.email === 'string' ? raw.email : '',
    website: typeof raw.website === 'string' ? raw.website : '',
    field: typeof raw.field === 'string' ? raw.field : '',
    info: typeof raw.info === 'string' ? raw.info : '',
    assigned_to: typeof raw.assigned_to === 'string' ? raw.assigned_to : '',
    status: typeof raw.status === 'string' ? raw.status : '',
  } as UserInterface;
};

// Normalize a raw commission API response → UserInterface shape. The public
// tables and the projects/growth namespaces all return the same commission
// shape, so the three systems share this normalizer.
const normalizeCommissionRow = (raw: Record<string, unknown>): UserInterface => {
  const firstName = typeof raw.entity_first_name === 'string' ? raw.entity_first_name : '';
  const lastName = typeof raw.entity_last_name === 'string' ? raw.entity_last_name : '';
  const companyName = typeof raw.entity_company_name === 'string' ? raw.entity_company_name : '';
  const commissionId = typeof raw.commission_id === 'string' ? raw.commission_id : '';
  const nameParts = [firstName, lastName].filter(Boolean).join(' ').trim();
  return {
    id: raw.id as number,
    commission_id: commissionId,
    name: nameParts || companyName || commissionId,
    company: companyName,
    location: (typeof raw.location === 'string' ? raw.location : '') || (typeof raw.entity_location === 'string' ? raw.entity_location : ''),
    mobile: typeof raw.phone === 'string' ? raw.phone : '',
    email: typeof raw.entity_email === 'string' ? raw.entity_email : '',
    website: typeof raw.entity_website === 'string' ? raw.entity_website : '',
    field: (typeof raw.field === 'string' ? raw.field : '') || (typeof raw.entity_field === 'string' ? raw.entity_field : ''),
    info: typeof raw.entity_info === 'string' ? raw.entity_info : '',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    assigned_to: typeof raw.assigned_to === 'string' ? raw.assigned_to : '',
    priority: typeof raw.priority === 'string' ? raw.priority : '',
    status: typeof raw.status === 'string' ? raw.status : '',
    commission: typeof raw.commission_value === 'string' ? raw.commission_value : '',
  } as UserInterface;
};

const getRowTitle = (row: UserInterface): string => {
  const name = row.name?.trim();
  const company = row.company?.trim();
  if (name && company) {
    return `${name} (${company})`;
  }
  if (name) {
    return name;
  }
  if (company) {
    return company;
  }
  return `Záznam #${row.id}`;
};

const AppContent: React.FC = () => {
  const { isAuthenticated, user } = useAuth();
  const [viewMode, setViewMode] = useState<AppView>(() => getStoredAppView('active'));
  const [gridSearchTarget, setGridSearchTarget] = useState<GridSearchNavigationTarget | null>(null);
  const [jarvisOpen, setJarvisOpen] = useState(false);
  // The Jarvis screen: the same panel (one conversation, one voice) drawn into
  // this element instead of sliding in from the right.
  const [jarvisPageHost, setJarvisPageHost] = useState<HTMLDivElement | null>(null);
  const onJarvisPageRef = useRef(false);
  // Phones: the sidebar is a drawer behind the top bar's menu button.
  const [menuOpen, setMenuOpen] = useState(false);
  const openJarvis = useCallback(() => {
    if (!onJarvisPageRef.current) setJarvisOpen(true);
  }, []);
  const closeJarvis = useCallback(() => setJarvisOpen(false), []);

  // Alt+J opens and closes Jarvis from anywhere in the app (on the Jarvis
  // screen it is already open).
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyJ') {
        event.preventDefault();
        if (!onJarvisPageRef.current) setJarvisOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isAuthenticated]);
  const searchIndexCacheRef = useRef<{ records: SearchableRecord[]; futureFunctions: SearchableFutureFunction[]; fetchedAt: number } | null>(null);
  const accessScope = user?.accessScope;
  const isAdmin = user?.role === 'admin';
  const isViewAllowed = useCallback((view: AppView) => {
    if (!isViewAllowedForRole(user?.role, view)) {
      return false;
    }
    return isViewAllowedForScope(accessScope, view);
  }, [accessScope, user?.role]);

  // The view that is actually rendered. `viewMode` can name a section this
  // user may not open — it is left over from the previous user, or restored
  // from storage — and the effect below only corrects it after a render. Had
  // that render used `viewMode`, the section would mount and fire requests the
  // server answers with 403, so a disallowed view is swapped out right here.
  const effectiveView = isViewAllowed(viewMode) ? viewMode : getDefaultViewForScope(accessScope);
  onJarvisPageRef.current = effectiveView === 'jarvis';

  // The style sheet can tell the screens apart (a change to one element may
  // hold on one screen only), and Jarvis can find what this one showed.
  const lastViewRef = useRef<AppView | null>(null);
  useLayoutEffect(() => {
    document.documentElement.dataset.screen = screenOf(effectiveView);
    if (effectiveView === 'jarvis') return undefined;
    lastViewRef.current = effectiveView;
    const timer = window.setTimeout(rememberScreen, 2500);
    return () => window.clearTimeout(timer);
  }, [effectiveView]);

  // Opening the Jarvis screen takes the floating panel's conversation with it.
  useEffect(() => {
    if (effectiveView === 'jarvis') setJarvisOpen(false);
  }, [effectiveView]);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    setStoredAppView(effectiveView);
  }, [isAuthenticated, effectiveView]);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    if (isViewAllowed(viewMode)) {
      return;
    }

    setGridSearchTarget(null);
    setViewMode(getDefaultViewForScope(accessScope));
  }, [accessScope, isAuthenticated, isViewAllowed, viewMode]);

  useEffect(() => {
    searchIndexCacheRef.current = null;
  }, [accessScope]);

  // Track section visits and time spent
  useEffect(() => {
    if (isAuthenticated) {
      trackEvent('section_visit', { section: effectiveView });
      trackSectionStart(effectiveView);
    }
  }, [effectiveView, isAuthenticated]);

  const handleViewChange = useCallback((view: AppView) => {
    // A search target is a one-shot "jump to this row" instruction. Navigating
    // by hand afterwards has to drop it, or it keeps forcing the grid back to
    // the table the search landed on and overriding the user's own choice.
    setGridSearchTarget(null);
    setViewMode(view);
  }, []);

  const buildSearchIndex = useCallback(async (): Promise<{ records: SearchableRecord[]; futureFunctions: SearchableFutureFunction[] }> => {
    const statuses: SearchStatus[] = ['accepted', 'pending', 'archived'];
    const searchSources: Array<{
      table: SearchTable;
      endpoint: (status: SearchStatus) => string;
      view: (status: SearchStatus) => AppView;
      normalize?: (row: Record<string, unknown>) => UserInterface;
    }> = [];

    if (canAccessStandardSystem(accessScope)) {
      searchSources.push(
        // The commission endpoints, not the legacy /clients|/partners|/tipers
        // tables: a search result carries the id of the row it should scroll
        // to, and these grids are built from commissions.
        { table: 'clients', endpoint: (status) => `/api/client-commissions?status=${status}`, view: (status) => STATUS_TO_STANDARD_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'partners', endpoint: (status) => `/api/partner-commissions?status=${status}`, view: (status) => STATUS_TO_STANDARD_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'tipers', endpoint: (status) => `/api/tiper-commissions?status=${status}`, view: (status) => STATUS_TO_STANDARD_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'partner_entities', endpoint: (status) => `/api/partner-entities?status=${status}`, view: (status) => STATUS_TO_ENTITIES_VIEW[status], normalize: normalizeEntityRow },
        { table: 'client_entities', endpoint: (status) => `/api/client-entities?status=${status}`, view: (status) => STATUS_TO_ENTITIES_VIEW[status], normalize: normalizeEntityRow },
        { table: 'tiper_entities', endpoint: (status) => `/api/tiper-entities?status=${status}`, view: (status) => STATUS_TO_ENTITIES_VIEW[status], normalize: normalizeEntityRow }
      );
    }

    if (canAccessProjectsSystem(accessScope)) {
      searchSources.push(
        { table: 'clients', endpoint: (status) => `/api/projects/client-commissions?status=${status}`, view: (status) => STATUS_TO_PROJECTS_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'partners', endpoint: (status) => `/api/projects/partner-commissions?status=${status}`, view: (status) => STATUS_TO_PROJECTS_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'tipers', endpoint: (status) => `/api/projects/tiper-commissions?status=${status}`, view: (status) => STATUS_TO_PROJECTS_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'partner_entities', endpoint: (status) => `/api/projects/partner-entities?status=${status}`, view: (status) => STATUS_TO_PROJECTS_SUBJECTS_VIEW[status], normalize: normalizeEntityRow },
        { table: 'client_entities', endpoint: (status) => `/api/projects/client-entities?status=${status}`, view: (status) => STATUS_TO_PROJECTS_SUBJECTS_VIEW[status], normalize: normalizeEntityRow },
        { table: 'tiper_entities', endpoint: (status) => `/api/projects/tiper-entities?status=${status}`, view: (status) => STATUS_TO_PROJECTS_SUBJECTS_VIEW[status], normalize: normalizeEntityRow }
      );
    }

    if (canAccessGrowthSystem(accessScope)) {
      searchSources.push(
        { table: 'clients', endpoint: (status) => `/api/growth/client-commissions?status=${status}`, view: (status) => STATUS_TO_GROWTH_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'partners', endpoint: (status) => `/api/growth/partner-commissions?status=${status}`, view: (status) => STATUS_TO_GROWTH_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'tipers', endpoint: (status) => `/api/growth/tiper-commissions?status=${status}`, view: (status) => STATUS_TO_GROWTH_VIEW[status], normalize: normalizeCommissionRow },
        { table: 'partner_entities', endpoint: (status) => `/api/growth/partner-entities?status=${status}`, view: (status) => STATUS_TO_GROWTH_SUBJECTS_VIEW[status], normalize: normalizeEntityRow },
        { table: 'client_entities', endpoint: (status) => `/api/growth/client-entities?status=${status}`, view: (status) => STATUS_TO_GROWTH_SUBJECTS_VIEW[status], normalize: normalizeEntityRow },
        { table: 'tiper_entities', endpoint: (status) => `/api/growth/tiper-entities?status=${status}`, view: (status) => STATUS_TO_GROWTH_SUBJECTS_VIEW[status], normalize: normalizeEntityRow }
      );
    }

    const requests = searchSources.flatMap((source) =>
      statuses.map(async (status) => {
        const data = await apiGet<Record<string, unknown>[]>(source.endpoint(status));
        const rows = Array.isArray(data) ? data : [];
        return rows.map((row) => ({
          table: source.table,
          view: source.view(status),
          row: source.normalize ? source.normalize(row) : (row as unknown as UserInterface)
        }));
      })
    );

    const [settled, ffResult] = await Promise.all([
      Promise.allSettled(requests),
      apiGet<FutureFunction[]>('/future-functions').catch(() => [] as FutureFunction[])
    ]);

    const records = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    const ffRows = Array.isArray(ffResult) ? ffResult : [];
    const futureFunctions: SearchableFutureFunction[] = ffRows.map((row) => ({
      row,
      archived: row.archived
    }));

    return { records, futureFunctions };
  }, [accessScope]);

  const runGlobalSearch = useCallback(async (query: string): Promise<GlobalSearchResult[]> => {
    const normalizedQuery = normalizeSearchText(query);
    if (!normalizedQuery) {
      return [];
    }

    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      return [];
    }

    const cacheIsFresh =
      searchIndexCacheRef.current && Date.now() - searchIndexCacheRef.current.fetchedAt < 45_000;

    if (!cacheIsFresh) {
      const { records, futureFunctions } = await buildSearchIndex();
      searchIndexCacheRef.current = { records, futureFunctions, fetchedAt: Date.now() };
    }

    const records = searchIndexCacheRef.current?.records ?? [];
    const futureFunctions = searchIndexCacheRef.current?.futureFunctions ?? [];
    const results: GlobalSearchResult[] = [];

    (Object.entries(VIEW_LABELS) as Array<[AppView, string]>).forEach(([view, label]) => {
      if (!isViewAllowed(view)) {
        return;
      }

      const target = normalizeSearchText(`${label} ${view}`);
      if (tokens.every((token) => target.includes(token))) {
        results.push({
          id: `view-${view}`,
          title: label,
          locationLabel: 'Navigace',
          view
        });
      }
    });

    records.forEach(({ table, view, row }) => {
      if (typeof row.id !== 'number') {
        return;
      }

      const fields = SEARCH_FIELDS.map(({ key, label }) => {
        const value = row[key];
        const asText = Array.isArray(value)
          ? value.join(', ')
          : value == null
            ? ''
            : String(value);
        return { key, label, normalized: normalizeSearchText(asText) };
      }).filter((field) => field.normalized);

      const aggregate = fields.map((field) => field.normalized).join(' ');
      if (!tokens.every((token) => aggregate.includes(token))) {
        return;
      }

      // One result per record, not one per field it matched on. A query like
      // "tom" hits a subject's name, company and e-mail, and three near
      // identical entries pointing at the same row filled the whole dropdown.
      //
      // Name and company are left out: the title is built from exactly those
      // two, so listing them says nothing the user cannot already read, and the
      // dropdown is narrow enough that they push the useful labels off the end.
      const matchedFields = fields
        .filter((field) => field.key !== 'name' && field.key !== 'company')
        .filter((field) => tokens.some((token) => field.normalized.includes(token)))
        .map((field) => field.label);

      results.push({
        id: `${table}-${view}-${row.id}`,
        title: getRowTitle(row),
        locationLabel: `${TABLE_LABELS[table]} › ${VIEW_LABELS[view]}`,
        matchedFields,
        view,
        table,
        recordId: row.id
      });
    });

    // Search future functions
    futureFunctions.forEach(({ row, archived }) => {
      if (typeof row.id !== 'number') {
        return;
      }

      const searchableParts = FUTURE_FUNCTION_FIELDS.map(({ key }) => {
        const value = row[key];
        return value == null ? '' : String(value);
      }).filter(Boolean);

      const aggregate = normalizeSearchText(searchableParts.join(' '));
      if (!tokens.every((token) => aggregate.includes(token))) {
        return;
      }

      const matchedFields = FUTURE_FUNCTION_FIELDS.map(({ key, label }) => {
        const fieldValue = row[key];
        return { label, normalized: normalizeSearchText(fieldValue == null ? '' : String(fieldValue)) };
      })
        .filter((field) => field.normalized && tokens.some((token) => field.normalized.includes(token)))
        .map((field) => field.label);

      const archiveLabel = archived ? ' (archiv)' : '';

      results.push({
        id: `ff-${row.id}`,
        title: row.name || `Funkce #${row.id}`,
        locationLabel: `Budoucí funkce${archiveLabel}`,
        matchedFields,
        view: 'future',
        futureFunctionId: row.id
      });
    });

    return results.slice(0, 120);
  }, [accessScope, buildSearchIndex, isViewAllowed]);

  const handleSearchNavigate = useCallback((result: GlobalSearchResult, options?: { openProfile?: boolean }) => {
    setViewMode(result.view);

    if (result.table && typeof result.recordId === 'number') {
      setGridSearchTarget({
        table: result.table,
        recordId: result.recordId,
        requestKey: `${Date.now()}-${result.id}`,
        viewMode: getGridViewFromAppView(result.view),
        openProfile: options?.openProfile === true
      });
      return;
    }

    setGridSearchTarget(null);
  }, []);

  /**
   * Jump to a commission that belongs to another of a subject's roles.
   *
   * The profile panel lists everything a subject takes part in — as Klient, as
   * Partner and as Tipař — but each of those is a record of its own, in its own
   * section, and only the section that owns a record can edit it. Picking a
   * foreign row therefore switches to that section and reopens the profile
   * there, on the right subject and the right zakázka, reusing the same
   * scroll-and-open machinery the global search drives.
   */
  const handleSubjectNavigate = useCallback((request: SubjectNavigationRequest) => {
    const status: SearchStatus = request.status === 'pending' || request.status === 'archived'
      ? request.status
      : 'accepted';
    const viewByNamespace = request.namespace === 'growth'
      ? STATUS_TO_GROWTH_VIEW
      : request.namespace === 'projects'
        ? STATUS_TO_PROJECTS_VIEW
        : STATUS_TO_STANDARD_VIEW;
    const view = viewByNamespace[status];
    if (!isViewAllowed(view)) {
      alert('Na tuto sekci nemáte přístup.');
      return;
    }

    const table: SearchTable = request.type === 'client'
      ? 'clients'
      : request.type === 'partner' ? 'partners' : 'tipers';

    setViewMode(view);
    setGridSearchTarget({
      table,
      recordId: request.commissionInternalId,
      requestKey: `${Date.now()}-subject-${request.namespace}-${request.type}-${request.commissionInternalId}`,
      viewMode: getGridViewFromAppView(view),
      openProfile: true,
      openCommissionId: request.commissionInternalId
    });
  }, [isViewAllowed]);

  // Jarvis's "Otevřít" buttons: the same jump the global search makes, to a
  // subject's or commission's row, with its profile panel opened.
  const handleJarvisOpenRecord = useCallback((action: JarvisOpenAction) => {
    const status: SearchStatus = action.status === 'pending' || action.status === 'archived' ? action.status : 'accepted';
    const isSubject = action.kind === 'subject';
    const viewBySection = action.section === 'growth'
      ? (isSubject ? STATUS_TO_GROWTH_SUBJECTS_VIEW : STATUS_TO_GROWTH_VIEW)
      : action.section === 'projects'
        ? (isSubject ? STATUS_TO_PROJECTS_SUBJECTS_VIEW : STATUS_TO_PROJECTS_VIEW)
        : (isSubject ? STATUS_TO_ENTITIES_VIEW : STATUS_TO_STANDARD_VIEW);
    const view = viewBySection[status];
    if (!isViewAllowed(view)) {
      alert('Na tuto sekci nemáte přístup.');
      return;
    }
    const table: SearchTable = isSubject ? `${action.role}_entities` : `${action.role}s`;
    setViewMode(view);
    setGridSearchTarget({
      table,
      recordId: action.id,
      requestKey: `${Date.now()}-jarvis-${action.section}-${action.kind}-${action.id}`,
      viewMode: getGridViewFromAppView(view),
      openProfile: true,
      openCommissionId: isSubject ? null : action.id,
    });
  }, [isViewAllowed]);

  // Picking a screen or a search result closes the phone drawer.
  const navigateFromMenu = useCallback((view: AppView) => {
    setMenuOpen(false);
    handleViewChange(view);
  }, [handleViewChange]);
  const searchFromMenu = useCallback((result: GlobalSearchResult, options?: { openProfile?: boolean }) => {
    setMenuOpen(false);
    handleSearchNavigate(result, options);
  }, [handleSearchNavigate]);

  // Search from anywhere: Ctrl/⌘+K and the top bar's search button.
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => {
      setMenuOpen(false);
      setSearchOpen(true);
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setMenuOpen(false);
        setSearchOpen((value) => !value);
      }
    };
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(OPEN_SEARCH_EVENT, onOpen);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  const searchScreens = useMemo(
    () =>
      (Object.entries(VIEW_LABELS) as Array<[AppView, string]>)
        .filter(([view]) => isViewAllowed(view))
        .map(([view, label]) => ({ view, label })),
    [isViewAllowed]
  );

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    // Help opened from the drawer (the "?" by the account): the drawer gets
    // out of its way.
    const onHelp = () => setMenuOpen(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_HELP_EVENT, onHelp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_HELP_EVENT, onHelp);
    };
  }, [menuOpen]);

  if (!isAuthenticated) {
    return <Login />;
  }

  const isFullscreenView = effectiveView === 'jarvis' || effectiveView === 'teamchat' || effectiveView === 'calendar';
  const isTableScrollView = [
    'active',
    'pending',
    'archived',
    'future',
    'entities_active',
    'entities_pending',
    'entities_archived',
    'projects_active',
    'projects_pending',
    'projects_archived',
    'projects_subjects_active',
    'projects_subjects_pending',
    'projects_subjects_archived',
    'growth_active',
    'growth_pending',
    'growth_archived',
    'growth_subjects_active',
    'growth_subjects_pending',
    'growth_subjects_archived'
  ].includes(effectiveView);
  const mainContentClassName = [
    'main-content',
    isFullscreenView ? 'main-content--fullscreen' : '',
    isTableScrollView ? 'main-content--table-scroll' : '',
    // The Jarvis screen paints its stage under the floating buttons' band too.
    effectiveView === 'jarvis' ? 'main-content--jarvis' : ''
  ].filter(Boolean).join(' ');

  return (
    <ActivityProvider userId={user?.id} username={user?.username} accessScope={accessScope} isAdmin={isAdmin} activeView={effectiveView}>
      <SubjectNavigationProvider value={handleSubjectNavigate}>
      <div style={{ display: 'flex' }}>
        {/* Phones only (Sidebar.css): the menu button and the screen's name. */}
        <header className="mobile-topbar">
          <button
            type="button"
            className="mobile-topbar-menu"
            aria-label="Otevřít menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          >
            <Menu size={22} strokeWidth={2} aria-hidden />
          </button>
          <span className="mobile-topbar-title">{topbarTitle(effectiveView)}</span>
        </header>
        {menuOpen && <div className="mobile-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />}
        <Sidebar
          activeView={effectiveView}
          onViewChange={navigateFromMenu}
          onGlobalSearch={runGlobalSearch}
          onSearchNavigate={searchFromMenu}
          mobileOpen={menuOpen}
        />
        <div className={mainContentClassName}>
          <Suspense fallback={<div className="view-loading" aria-busy="true">Načítám…</div>}>
          {(() => {
            switch (effectiveView) {
              case 'active':
              case 'pending':
              case 'archived':
                return <GeneralSectionView kind="commissions" activeView={effectiveView} onViewChange={handleViewChange} searchTarget={gridSearchTarget} />;
              case 'future':
                return <FutureFunctionsView />;
              case 'palettes':
                return <PaletteManager />;
              case 'jarvis':
                // JarvisPanel (below) draws the whole screen into this element.
                return <div className="jarvis-page-host" ref={setJarvisPageHost} />;
              case 'teamchat':
                return <TeamChatView />;
              case 'calendar':
                return <FullCalendarView />;
              case 'analytics':
                  return <AnalyticsView />;
              case 'finance':
                return <FinanceView />;
              case 'data_quality':
                return <DataQualityView onOpenRecord={handleJarvisOpenRecord} />;
              case 'pipeline':
                return <PipelineView onOpenRecord={handleJarvisOpenRecord} />;
              case 'documents':
                return <DocumentsOverviewView onOpenRecord={handleJarvisOpenRecord} onOpenView={handleViewChange} />;
              case 'admin_users':
                return <AdminUsersView />;
              case 'safety':
                return <SafetyView />;
              case 'tasks':
                return <TasksView />;
              case 'bugs':
                return <BugReportsView />;
              case 'help':
                return <HelpView />;
              case 'entities_active':
              case 'entities_pending':
              case 'entities_archived':
                return <GeneralSectionView kind="subjects" activeView={effectiveView} onViewChange={handleViewChange} searchTarget={gridSearchTarget} />;
              case 'projects_active':
              case 'projects_pending':
              case 'projects_archived':
                return <ProjectsSectionView kind="commissions" activeView={effectiveView} onViewChange={handleViewChange} searchTarget={gridSearchTarget} />;
              case 'projects_subjects_active':
              case 'projects_subjects_pending':
              case 'projects_subjects_archived':
                return <ProjectsSectionView kind="subjects" activeView={effectiveView} onViewChange={handleViewChange} searchTarget={gridSearchTarget} />;
              case 'growth_active':
              case 'growth_pending':
              case 'growth_archived':
                return <GrowthSectionView kind="commissions" activeView={effectiveView} onViewChange={handleViewChange} searchTarget={gridSearchTarget} />;
              case 'growth_subjects_active':
              case 'growth_subjects_pending':
              case 'growth_subjects_archived':
                return <GrowthSectionView kind="subjects" activeView={effectiveView} onViewChange={handleViewChange} searchTarget={gridSearchTarget} />;
              default:
                return null;
            }
          })()}
          </Suspense>
        </div>
        {!isFullscreenView && <Footer />}
        <FloatingTools viewId={effectiveView} viewLabel={VIEW_LABELS[effectiveView]} onNavigate={handleViewChange} />
        <SearchPalette
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          screens={searchScreens}
          onSearch={runGlobalSearch}
          onOpenRecord={handleSearchNavigate}
          onOpenScreen={handleViewChange}
        />
        <JarvisPanel
          open={jarvisOpen}
          onOpen={openJarvis}
          onClose={closeJarvis}
          viewLabel={VIEW_LABELS[effectiveView]}
          launcherPlacement={effectiveView === 'teamchat' ? 'composer' : isFullscreenView ? 'corner' : 'footer'}
          onOpenRecord={handleJarvisOpenRecord}
          pageHost={effectiveView === 'jarvis' ? jarvisPageHost : null}
          onOpenPage={isViewAllowed('jarvis') ? () => handleViewChange('jarvis') : undefined}
          onLeavePage={() => handleViewChange(lastViewRef.current ?? getDefaultViewForScope(accessScope))}
          onOpenView={handleViewChange}
        />
      </div>
      </SubjectNavigationProvider>
    </ActivityProvider>
  );
};

const App: React.FC = () => {
  return (
    <AuthProvider>
      <ThemeProvider>
        <UndoRedoProvider>
          <AppContent />
        </UndoRedoProvider>
      </ThemeProvider>
    </AuthProvider>
  );
};

export default App;
