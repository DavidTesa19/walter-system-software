import "ag-grid-community/styles/ag-theme-quartz.css";
import "../usersGrid/UsersGrid.css";
import "./FutureFunctionsGrid.css";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgGridReact } from "ag-grid-react";
import { AllCommunityModule, ModuleRegistry, type CellValueChangedEvent, type ColDef, type CellClickedEvent } from "ag-grid-community";
import { apiGet, apiPost, apiPut, apiDelete } from "../utils/api";
import { useAuth } from "../auth/AuthContext";
// Import undo/redo hook
import { useUndoRedo } from "../utils/undoRedo";
import InfoPopupEditor from "./cells/InfoPopupEditor";
import OptionSelectEditor from "./cells/OptionSelectEditor";
import FutureFunctionDetail from "./FutureFunctionDetail";
import FutureFunctionCreateModal from "./FutureFunctionCreateModal";
import { uploadDocuments } from "../utils/uploadDocuments";
import type { FutureFunction, FutureFunctionDraft } from "./futureFunction.interface";
import { stripActivityFields } from "./futureFunctionPayload";
import type { ICellRendererParams } from "ag-grid-community";
import { formatProfileDate } from "../usersGrid/utils/profileUtils";
import { getStoredFutureFunctionsView, setStoredFutureFunctionsView } from "../utils/navigationState";
import { useActivity } from "../activity/ActivityContext";
import { FUTURE_FUNCTIONS_RECORD_SCOPE } from "../activity/activityKeys";
import ActivityCellRenderer from "../activity/ActivityCellRenderer";
import ActivityConfirmAllButton from "../activity/ActivityConfirmAllButton";
import { Archive, ArchiveRestore, ListChecks, Maximize2, Plus, Redo2, Undo2, X } from "lucide-react";
import { BUTTON_ICON, TAB_ICON } from "../ui/icons";
import { usePhoneColumns } from "../usersGrid/hooks/usePhoneColumns";

ModuleRegistry.registerModules([AllCommunityModule]);

const cloneRecord = (r: any) => JSON.parse(JSON.stringify(r));

const PRIORITY_OPTIONS = ["Nízká", "Střední", "Vysoká"] as const;
const COMPLEXITY_OPTIONS = ["Jednoduchá", "Středně složitá", "Složitá"] as const;
const PHASE_OPTIONS = ["Urgentní", "Střednědobé", "Před spuštěním", "Po spuštění"] as const;

// All statuses
const ALL_STATUS_OPTIONS = ["Plánováno", "Aktuální", "Probíhá", "Ke kontrole", "Dokončeno", "Schváleno", "Neschváleno", "Odloženo", "Zrušeno"] as const;

const STATUS_COLOR_MAP: Record<string, string> = {
  "Plánováno": "#3b82f6",
  "Aktuální": "#22d3ee",
  "Probíhá": "#f59e0b",
  "Ke kontrole": "#a855f7",
  "Dokončeno": "#22c55e",
  "Schváleno": "#a3e635",
  "Neschváleno": "#ef4444",
  "Odloženo": "#6b7280",
  "Zrušeno": "#dc2626"
};

// Statuses that appear in active table
const ACTIVE_STATUSES = ["Plánováno", "Aktuální", "Probíhá", "Ke kontrole", "Dokončeno", "Schváleno", "Neschváleno"] as const;

// Statuses that auto-archive
const AUTO_ARCHIVE_STATUSES = ["Odloženo", "Zrušeno"] as const;

// Statuses that mark a function as completed
const COMPLETION_STATUSES = ["Dokončeno", "Schváleno"] as const;

// Sort order for the status column (lower = higher priority, shown first when ascending)
const ACTIVE_STATUS_ORDER: Record<string, number> = {
  "Schváleno": 0,
  "Neschváleno": 1,
  "Dokončeno": 2,
  "Ke kontrole": 3,
  "Probíhá": 4,
  "Aktuální": 5,
  "Plánováno": 6
};

const ARCHIVE_STATUS_ORDER: Record<string, number> = {
  "Schváleno": 0,
  "Dokončeno": 1,
  "Odloženo": 2,
  "Zrušeno": 3
};

const SUMMARY_ACTIVE_ORDER = ["Schváleno", "Neschváleno", "Dokončeno", "Ke kontrole", "Probíhá", "Aktuální", "Plánováno"];
const SUMMARY_ARCHIVE_ORDER = ["Schváleno", "Dokončeno", "Odloženo", "Zrušeno"];

const createInitialDraft = (mode: "active" | "archive"): FutureFunctionDraft => ({
  name: "",
  priority: PRIORITY_OPTIONS[1],
  complexity: COMPLEXITY_OPTIONS[1],
  phase: PHASE_OPTIONS[1],
  info: "",
  status: mode === "archive" ? "Odloženo" : "Plánováno",
  archived: mode === "archive"
});

const formatAddedDate = (value: string | null | undefined) => formatProfileDate(value) ?? "";

const FutureFunctionsGrid: React.FC = () => {
  const [futureFunctions, setFutureFunctions] = useState<FutureFunction[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isArchiveView, setIsArchiveView] = useState(() => getStoredFutureFunctionsView("active") === "archive");
  const [selectedFunction, setSelectedFunction] = useState<FutureFunction | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createFiles, setCreateFiles] = useState<File[]>([]);
  const [createDraft, setCreateDraft] = useState<FutureFunctionDraft>(createInitialDraft("active"));
  const activeWrapperRef = useRef<HTMLDivElement | null>(null);
  const { pushAction, signal, canUndo, canRedo, isBusy, undo, redo } = useUndoRedo();
  const { user } = useAuth();
  const isReadOnly = user?.role === 'salesman' || user?.role === 'viewer';
  const editSnapshotRef = useRef<Record<number, any>>({});
  const gridApiRef = useRef<any>(null);

  const { markItemsSeen, getItemActivity } = useActivity();

  // Refetch when other views mutate the same resource
  useEffect(() => {
    if (signal?.resource === "future-functions") {
      void fetchFutureFunctions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signal]);

  const defaultColDef = useMemo<ColDef<FutureFunction>>(
    () => ({
      editable: !isReadOnly,
      resizable: true,
      sortable: true,
      filter: true,
      flex: 1
    }),
    [isReadOnly]
  );

  const getRowId = useCallback((params: { data: FutureFunction }) => String(params.data.id), []);

  const fetchFutureFunctions = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await apiGet<FutureFunction[]>(`/future-functions`);
      setFutureFunctions(Array.isArray(data) ? data : []);
    } catch (error) {
      console.error("Error fetching future functions:", error);
      alert("Nepodařilo se načíst plán funkcí");
      setFutureFunctions([]);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchFutureFunctions();
  }, [fetchFutureFunctions]);

  useEffect(() => {
    setStoredFutureFunctionsView(isArchiveView ? "archive" : "active");
  }, [isArchiveView]);

  // Split data into active and archived
  const activeFunctions = useMemo(
    () => futureFunctions.filter((f) => !f.archived),
    [futureFunctions]
  );

  const archivedFunctions = useMemo(
    () => futureFunctions.filter((f) => f.archived),
    [futureFunctions]
  );

  const openCreateModal = useCallback((mode: "active" | "archive") => {
    setCreateDraft(createInitialDraft(mode));
    setCreateFiles([]);
    setCreateModalOpen(true);
  }, []);

  const closeCreateModal = useCallback(() => {
    if (isLoading) {
      return;
    }

    setCreateFiles([]);
    setCreateModalOpen(false);
  }, [isLoading]);

  const uploadCreateDocuments = useCallback(async (functionId: number) => {
    if (!createFiles.length) {
      return;
    }

    try {
      await uploadDocuments(`/future-functions/${functionId}/documents`, createFiles);
    } catch (error) {
      console.error("Error uploading future function documents:", error);
      alert("Funkce byla vytvořena, ale nepodařilo se nahrát některé dokumenty.");
    }
  }, [createFiles]);

  const handleCreateFunction = useCallback(
    async (draft: FutureFunctionDraft) => {
      const newFunction: Omit<FutureFunction, "id"> = {
        ...draft,
        completedAt: (COMPLETION_STATUSES as readonly string[]).includes(draft.status)
          ? new Date().toISOString().split("T")[0]
          : null
      };

      try {
        setIsLoading(true);
        const created = await apiPost<FutureFunction>(`/future-functions`, newFunction);
        if (created?.id) {
          await uploadCreateDocuments(created.id);
        }
        await fetchFutureFunctions();
        if (created?.id) {
          pushAction({
            label: "Přidání funkce",
            resource: "future-functions",
            undo: async () => { await apiDelete(`/future-functions/${created.id}`); },
            redo: async () => { await apiPost(`/future-functions`, { ...newFunction, id: created.id }); }
          });
          setSelectedFunction(created);
        }
        setCreateFiles([]);
        setCreateModalOpen(false);
      } catch (error) {
        console.error("Error adding future function:", error);
        alert("Nepodařilo se přidat funkci");
      } finally {
        setIsLoading(false);
      }
    },
    [fetchFutureFunctions, pushAction, uploadCreateDocuments]
  );

  const handleDeleteFunction = useCallback(
    async (func: FutureFunction) => {
      const name = func?.name ? `"${func.name}"` : "tuto funkci";

      if (!confirm(`Opravdu chcete smazat ${name}?`)) {
        return;
      }

      const snapshot = cloneRecord(stripActivityFields(func));
      try {
        setIsLoading(true);
        await apiDelete(`/future-functions/${func.id}`);
        await fetchFutureFunctions();
        pushAction({
          label: `Smazání funkce #${func.id}`,
          resource: "future-functions",
          undo: async () => { await apiPost(`/future-functions`, snapshot); },
          redo: async () => { await apiDelete(`/future-functions/${func.id}`); }
        });
      } catch (error) {
        console.error("Error deleting future function:", error);
        alert("Nepodařilo se smazat funkci");
      } finally {
        setIsLoading(false);
      }
    },
    [fetchFutureFunctions, pushAction]
  );

  const handleArchiveFunction = useCallback(
    async (func: FutureFunction) => {
      const cleanFunc = stripActivityFields(func);
      const snapshot = cloneRecord(cleanFunc);
      try {
        setIsLoading(true);
        await apiPut(`/future-functions/${func.id}`, { ...cleanFunc, archived: true });
        await fetchFutureFunctions();
        pushAction({
          label: `Archivace funkce #${func.id}`,
          resource: "future-functions",
          undo: async () => { await apiPut(`/future-functions/${func.id}`, snapshot); },
          redo: async () => { await apiPut(`/future-functions/${func.id}`, { ...cleanFunc, archived: true }); }
        });
      } catch (error) {
        console.error("Error archiving future function:", error);
        alert("Chyba při archivaci funkce");
      } finally {
        setIsLoading(false);
      }
    },
    [fetchFutureFunctions, pushAction]
  );

  const handleRestoreFunction = useCallback(
    async (func: FutureFunction) => {
      if (!func) return;
      const cleanFunc = stripActivityFields(func);
      const snapshot = cloneRecord(cleanFunc);

      try {
        setIsLoading(true);
        const newStatus = (AUTO_ARCHIVE_STATUSES as readonly string[]).includes(func.status)
          ? "Plánováno"
          : func.status;
        await apiPut(`/future-functions/${func.id}`, { ...cleanFunc, archived: false, status: newStatus });
        await fetchFutureFunctions();
        pushAction({
          label: `Obnovení funkce #${func.id}`,
          resource: "future-functions",
          undo: async () => { await apiPut(`/future-functions/${func.id}`, snapshot); },
          redo: async () => { await apiPut(`/future-functions/${func.id}`, { ...cleanFunc, archived: false, status: newStatus }); }
        });
      } catch (error) {
        console.error("Error restoring future function:", error);
        alert("Chyba při obnovení funkce");
      } finally {
        setIsLoading(false);
      }
    },
    [fetchFutureFunctions, pushAction]
  );

  const onCellValueChanged = useCallback(
    async (params: CellValueChangedEvent<FutureFunction>) => {
      if (!params.data?.id) {
        return;
      }

      const data = stripActivityFields(params.data);

      // Auto-archive when status changes to Odloženo or Zrušeno
      if (params.column.getColId() === "status") {
        if ((AUTO_ARCHIVE_STATUSES as readonly string[]).includes(data.status)) {
          data.archived = true;
        }
        // Auto-restore when status changes to an active status (except Dokončeno/Schváleno which stay where they are)
        if ((ACTIVE_STATUSES as readonly string[]).includes(data.status) && data.status !== "Dokončeno" && data.status !== "Schváleno") {
          data.archived = false;
        }
        // Set completedAt when status becomes a completion status
        if ((COMPLETION_STATUSES as readonly string[]).includes(data.status)) {
          data.completedAt = new Date().toISOString().split("T")[0];
        }
      }

      try {
        await apiPut(`/future-functions/${data.id}`, data);
        await fetchFutureFunctions();
        const snap = editSnapshotRef.current[data.id];
        if (snap) {
          const after = cloneRecord(data);
          pushAction({
            label: `Úprava funkce #${data.id}`,
            resource: "future-functions",
            undo: async () => { await apiPut(`/future-functions/${data.id}`, snap); },
            redo: async () => { await apiPut(`/future-functions/${data.id}`, after); }
          });
          delete editSnapshotRef.current[data.id];
        }
      } catch (error) {
        console.error("Error updating future function:", error);
        alert("Chyba při ukládání změn");
        await fetchFutureFunctions();
      }
    },
    [fetchFutureFunctions, pushAction]
  );

  // The row's first cell: the button that opens the detail, with the change
  // dot as a badge on its corner, as the subject tables' profile button. The
  // dot's own column sat empty on almost every row.
  const DetailCellRenderer = useCallback((params: ICellRendererParams<FutureFunction>) => {
    const data = params.data;
    if (!data) return null;
    return (
      <span className="profile-cell-inner">
        <button
          className="profile-cell-btn"
          type="button"
          onClick={() => setSelectedFunction(data)}
          title="Otevřít detail"
          aria-label="Otevřít detail"
        >
          <Maximize2 size={15} strokeWidth={2} aria-hidden />
        </button>
        <span className="profile-cell-dot">
          <ActivityCellRenderer {...(params as unknown as ICellRendererParams)} />
        </span>
      </span>
    );
  }, []);

  // Delete button cell renderer for the pinned column
  const DeleteCellRenderer = useCallback((params: ICellRendererParams<FutureFunction>) => {
    const data = params.data;
    if (!data) return null;
    return (
      <button
        type="button"
        onClick={() => handleDeleteFunction(data)}
        className="inrow-delete-btn"
        title="Smazat funkci"
        aria-label="Smazat funkci"
      >
        <X size={15} strokeWidth={2} aria-hidden />
      </button>
    );
  }, [handleDeleteFunction]);

  // Archive button cell renderer — only shown for Dokončeno items in active table
  const ArchiveCellRenderer = useCallback((params: ICellRendererParams<FutureFunction>) => {
    const data = params.data;
    if (!data || (data.status !== "Dokončeno" && data.status !== "Schváleno") || data.archived) return null;
    return (
      <button
        type="button"
        onClick={() => handleArchiveFunction(data)}
        className="inrow-archive-btn"
        title="Archivovat funkci"
        aria-label="Archivovat funkci"
      >
        <Archive size={15} strokeWidth={2} aria-hidden />
      </button>
    );
  }, [handleArchiveFunction]);

  // Restore button cell renderer — shown in archive table
  const RestoreCellRenderer = useCallback((params: ICellRendererParams<FutureFunction>) => {
    const data = params.data;
    if (!data) return null;
    return (
      <button
        type="button"
        onClick={() => handleRestoreFunction(data)}
        className="inrow-approve-btn"
        title="Obnovit funkci (přesunout zpět do aktivní tabulky)"
        aria-label="Obnovit funkci"
      >
        <ArchiveRestore size={15} strokeWidth={2} aria-hidden />
      </button>
    );
  }, [handleRestoreFunction]);

  // Status cell renderer with color coding
  const StatusCellRenderer = useCallback((params: ICellRendererParams<FutureFunction>) => {
    const status = params.value as string;
    if (!status) return null;

    const color = STATUS_COLOR_MAP[status] ?? "#888";

    return (
      <span style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        fontWeight: 500
      }}>
        <span style={{
          width: "8px",
          height: "8px",
          borderRadius: "50%",
          backgroundColor: color,
          flexShrink: 0
        }} />
        {status}
      </span>
    );
  }, []);

  const onCellClickedHandler = useCallback((params: CellClickedEvent<FutureFunction>) => {
    const rowIndex = params.node?.rowIndex;
    const colId = params.column?.getId();

    if (rowIndex == null || colId == null) {
      return;
    }

    const isAlreadyEditing = params.api.getEditingCells().some((cell) => {
      const cellColId = cell.column?.getId();
      return cell.rowIndex === rowIndex && cellColId === colId;
    });

    if (!isAlreadyEditing) {
      params.api.startEditingCell({ rowIndex, colKey: colId });
    }
  }, []);

  const activeColumnDefs = useMemo<ColDef<FutureFunction>[]>(
    () => ([
      {
        headerName: "",
        colId: "delete",
        pinned: "left",
        width: 36,
        minWidth: 36,
        maxWidth: 36,
        suppressMovable: true,
        lockPosition: true,
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        cellClass: "action-cell",
        headerClass: "action-cell",
        cellRenderer: DeleteCellRenderer
      },
      {
        headerName: "",
        colId: "detail",
        pinned: "left",
        width: 44,
        minWidth: 44,
        maxWidth: 44,
        suppressMovable: true,
        lockPosition: true,
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        menuTabs: [],
        cellClass: "profile-cell",
        headerClass: "profile-cell",
        cellRenderer: DetailCellRenderer
      },
      {
        field: "id",
        headerName: "ID",
        editable: false,
        width: 90,
        minWidth: 80
      },
      {
        field: "name",
        headerName: "Název funkce",
        filter: true,
        flex: 2.5,
        minWidth: 250
      },
      {
        field: "info",
        headerName: "Info",
        filter: true,
        flex: 2,
        minWidth: 220,
        tooltipField: "info",
        cellClass: "info-cell-truncate",
        cellEditor: InfoPopupEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          maxLength: 1000,
          rows: 8,
          cols: 60
        },
        suppressKeyboardEvent: (params) => {
          if (params.editing && params.event.key === 'Enter') {
            return true;
          }
          return false;
        },
        onCellClicked: onCellClickedHandler
      },
      {
        field: "status",
        headerName: "Stav",
        filter: true,
        flex: 1,
        minWidth: 160,
        sort: "asc",
        sortIndex: 0,
        cellRenderer: StatusCellRenderer,
        cellEditor: OptionSelectEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          values: [...ALL_STATUS_OPTIONS]
        },
        comparator: (a: string, b: string) => (ACTIVE_STATUS_ORDER[a] ?? 99) - (ACTIVE_STATUS_ORDER[b] ?? 99),
        onCellClicked: onCellClickedHandler
      },
      {
        field: "created_at",
        headerName: "Datum přidání",
        editable: false,
        filter: true,
        width: 145,
        minWidth: 130,
        valueFormatter: (params: { value: string | null | undefined }) => formatAddedDate(params.value)
      },
      {
        field: "completedAt",
        headerName: "Datum dokončení",
        editable: false,
        filter: true,
        width: 145,
        minWidth: 135,
        valueFormatter: (params: { value: string | null | undefined }) => formatAddedDate(params.value)
      },
      {
        field: "priority",
        headerName: "Priorita",
        filter: true,
        flex: 1,
        minWidth: 140,
        cellEditor: OptionSelectEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          values: [...PRIORITY_OPTIONS]
        },
        onCellClicked: onCellClickedHandler
      },
      {
        field: "complexity",
        headerName: "Komplexita",
        filter: true,
        flex: 1,
        minWidth: 150,
        cellEditor: OptionSelectEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          values: [...COMPLEXITY_OPTIONS]
        },
        onCellClicked: onCellClickedHandler
      },
      {
        field: "phase",
        headerName: "Časový plán",
        filter: true,
        flex: 1,
        minWidth: 150,
        cellEditor: OptionSelectEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          values: [...PHASE_OPTIONS]
        },
        onCellClicked: onCellClickedHandler
      },
      {
        headerName: "",
        colId: "archive",
        pinned: "right",
        width: 36,
        minWidth: 36,
        maxWidth: 36,
        suppressMovable: true,
        lockPosition: true,
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        cellClass: "action-cell",
        headerClass: "action-cell",
        cellRenderer: ArchiveCellRenderer
      }
    ] as ColDef<FutureFunction>[]).filter(col => !isReadOnly || (col.colId !== 'delete' && col.colId !== 'archive')),
    [DeleteCellRenderer, ArchiveCellRenderer, DetailCellRenderer, StatusCellRenderer, onCellClickedHandler, isReadOnly]
  );

  const archiveColumnDefs = useMemo<ColDef<FutureFunction>[]>(
    () => ([
      {
        headerName: "",
        colId: "delete",
        pinned: "left",
        width: 36,
        minWidth: 36,
        maxWidth: 36,
        suppressMovable: true,
        lockPosition: true,
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        cellClass: "action-cell",
        headerClass: "action-cell",
        cellRenderer: DeleteCellRenderer
      },
      {
        headerName: "",
        colId: "detail",
        pinned: "left",
        width: 44,
        minWidth: 44,
        maxWidth: 44,
        suppressMovable: true,
        lockPosition: true,
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        menuTabs: [],
        cellClass: "profile-cell",
        headerClass: "profile-cell",
        cellRenderer: DetailCellRenderer
      },
      {
        headerName: "",
        colId: "restore",
        pinned: "left",
        width: 36,
        minWidth: 36,
        maxWidth: 36,
        suppressMovable: true,
        lockPosition: true,
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        cellClass: "action-cell",
        headerClass: "action-cell",
        cellRenderer: RestoreCellRenderer
      },
      {
        field: "id",
        headerName: "ID",
        editable: false,
        width: 90,
        minWidth: 80
      },
      {
        field: "name",
        headerName: "Název funkce",
        editable: false,
        filter: true,
        flex: 2.5,
        minWidth: 250
      },
      {
        field: "info",
        headerName: "Info",
        filter: true,
        flex: 2,
        minWidth: 220,
        tooltipField: "info",
        cellClass: "info-cell-truncate",
        cellEditor: InfoPopupEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          maxLength: 1000,
          rows: 8,
          cols: 60
        },
        suppressKeyboardEvent: (params) => {
          if (params.editing && params.event.key === 'Enter') {
            return true;
          }
          return false;
        },
        onCellClicked: onCellClickedHandler
      },
      {
        field: "status",
        headerName: "Stav",
        filter: true,
        flex: 1,
        minWidth: 190,
        width: 210,
        sort: "asc",
        sortIndex: 0,
        cellRenderer: StatusCellRenderer,
        cellEditor: OptionSelectEditor,
        cellEditorPopup: true,
        cellEditorParams: {
          values: [...ALL_STATUS_OPTIONS]
        },
        comparator: (a: string, b: string) => (ARCHIVE_STATUS_ORDER[a] ?? 99) - (ARCHIVE_STATUS_ORDER[b] ?? 99),
        onCellClicked: onCellClickedHandler
      },
      {
        field: "created_at",
        headerName: "Datum přidání",
        editable: false,
        filter: true,
        width: 145,
        minWidth: 130,
        valueFormatter: (params: { value: string | null | undefined }) => formatAddedDate(params.value)
      },
      {
        field: "completedAt",
        headerName: "Datum dokončení",
        editable: false,
        filter: true,
        width: 145,
        minWidth: 135,
        valueFormatter: (params: { value: string | null | undefined }) => formatAddedDate(params.value)
      },
      {
        field: "priority",
        headerName: "Priorita",
        editable: false,
        filter: true,
        flex: 1,
        minWidth: 140
      },
      {
        field: "complexity",
        headerName: "Komplexita",
        editable: false,
        filter: true,
        flex: 1,
        minWidth: 150
      },
      {
        field: "phase",
        headerName: "Časový plán",
        editable: false,
        filter: true,
        flex: 1,
        minWidth: 150
      }
    ] as ColDef<FutureFunction>[]).filter(col => !isReadOnly || (col.colId !== 'delete' && col.colId !== 'restore')),
    [DeleteCellRenderer, RestoreCellRenderer, DetailCellRenderer, StatusCellRenderer, onCellClickedHandler, isReadOnly]
  );

  const onArchiveCellValueChanged = useCallback(
    async (params: CellValueChangedEvent<FutureFunction>) => {
      if (!params.data?.id) {
        return;
      }

      const data = stripActivityFields(params.data);

      // If status changed to an active-only status, un-archive automatically
      if (params.column.getColId() === "status") {
        if ((ACTIVE_STATUSES as readonly string[]).includes(data.status) && data.status !== "Dokončeno" && data.status !== "Schváleno") {
          data.archived = false;
        }
        // Set completedAt when status becomes a completion status
        if ((COMPLETION_STATUSES as readonly string[]).includes(data.status)) {
          data.completedAt = new Date().toISOString().split("T")[0];
        }
      }

      try {
        await apiPut(`/future-functions/${data.id}`, data);
        await fetchFutureFunctions();
        const snap = editSnapshotRef.current[data.id];
        if (snap) {
          const after = cloneRecord(data);
          pushAction({
            label: `Úprava archivované funkce #${data.id}`,
            resource: "future-functions",
            undo: async () => { await apiPut(`/future-functions/${data.id}`, snap); },
            redo: async () => { await apiPut(`/future-functions/${data.id}`, after); }
          });
          delete editSnapshotRef.current[data.id];
        }
      } catch (error) {
        console.error("Error updating future function:", error);
        alert("Chyba při ukládání změn");
        await fetchFutureFunctions();
      }
    },
    [fetchFutureFunctions, pushAction]
  );

  const withActivity = useCallback(
    (rows: FutureFunction[]): FutureFunction[] =>
      rows.map((row) => ({
        ...row,
        activity_scope: FUTURE_FUNCTIONS_RECORD_SCOPE,
        activity_item_id: row.id,
        activity_latest_at: row.updated_at ?? row.created_at,
        activity_created_at: row.created_at,
        activity_updated_by_user_id: row.updated_by_user_id ?? null,
        activity_created_by_user_id: row.created_by_user_id ?? null,
        activity_field_activity: row.field_activity ?? null,
      })),
    []
  );

  const currentRowData = useMemo(
    () => withActivity(isArchiveView ? archivedFunctions : activeFunctions),
    [withActivity, isArchiveView, archivedFunctions, activeFunctions]
  );
  // Delete, archive and restore go to the right end of the row, as in the
  // subject tables (pinned right on a computer, the scrolled end on a phone).
  const currentColumnDefs = usePhoneColumns(isArchiveView ? archiveColumnDefs : activeColumnDefs);
  const currentOnCellValueChanged = isArchiveView ? onArchiveCellValueChanged : onCellValueChanged;

  // Repaint the row activity dots whenever seen/actor state changes.
  useEffect(() => {
    gridApiRef.current?.refreshCells({ force: true });
  }, [getItemActivity]);

  const unseenActivityCount = currentRowData.reduce((count, row) => {
    const state = getItemActivity(
      row.activity_scope as string,
      row.activity_item_id as number,
      row.activity_latest_at ?? null,
      row.activity_created_at ?? null,
      row.activity_updated_by_user_id ?? null,
      row.activity_created_by_user_id ?? null,
    );
    return state === "none" ? count : count + 1;
  }, 0);

  const handleConfirmAllActivity = useCallback(() => {
    markItemsSeen(
      currentRowData.map((row) => ({
        scope: FUTURE_FUNCTIONS_RECORD_SCOPE,
        itemId: row.id,
        seenAt: row.activity_latest_at ?? null,
      }))
    );
    gridApiRef.current?.refreshCells({ force: true });
  }, [currentRowData, markItemsSeen]);

  // Status counts for summary strip
  const statusSummary = useMemo(() => {
    const countByStatus = (rows: FutureFunction[]) => {
      const counts: Record<string, number> = {};
      for (const row of rows) {
        const key = row.status || "(bez stavu)";
        counts[key] = (counts[key] ?? 0) + 1;
      }
      return counts;
    };

    const toEntries = (counts: Record<string, number>, order: string[]) =>
      order
        .filter((s) => (counts[s] ?? 0) > 0)
        .map((s) => ({ status: s, count: counts[s]! }));

    return {
      activeTotal: activeFunctions.length,
      archivedTotal: archivedFunctions.length,
      activeEntries: toEntries(countByStatus(activeFunctions), SUMMARY_ACTIVE_ORDER),
      archivedEntries: toEntries(countByStatus(archivedFunctions), SUMMARY_ARCHIVE_ORDER)
    };
  }, [activeFunctions, archivedFunctions]);

  return (
    <div className="page-container future-functions-page">
      {/* Aktivní / Archiv on the top line, beside the floating buttons, like
          the status tabs of the subject tables. On a phone the "+" joins them
          and the title row below is left out. */}
      <div className="ff-mode-bar">
        <div className="navigation-tabs">
          <button
            type="button"
            data-ui="status-active"
            className={`nav-tab${!isArchiveView ? " active" : ""}`}
            onClick={() => setIsArchiveView(false)}
          >
            <span className="nav-tab__content">
              <span className="nav-tab__label"><ListChecks {...TAB_ICON} />Aktivní</span>
            </span>
          </button>
          <button
            type="button"
            data-ui="status-archived"
            className={`nav-tab${isArchiveView ? " active" : ""}`}
            onClick={() => setIsArchiveView(true)}
          >
            <span className="nav-tab__content">
              <span className="nav-tab__label"><Archive {...TAB_ICON} />Archiv</span>
            </span>
          </button>
        </div>
        {!isReadOnly && (
          <button
            type="button"
            className="add-user-btn ff-mode-bar__add"
            onClick={() => openCreateModal(isArchiveView ? "archive" : "active")}
            disabled={isLoading}
            title="Přidat funkci"
            aria-label="Přidat funkci"
          >
            <Plus {...BUTTON_ICON} />
          </button>
        )}
      </div>
      <div className="header-section">
        <h1 className="page-title">Plán budoucích funkcí</h1>
        <div className="header-actions">
          <button
            className="undo-redo-btn"
            onClick={undo}
            disabled={!canUndo || isBusy}
            title="Zpět (Ctrl+Z)"
          >
            <Undo2 {...BUTTON_ICON} />
          </button>
          <button
            className="undo-redo-btn"
            onClick={redo}
            disabled={!canRedo || isBusy}
            title="Znovu (Ctrl+Y)"
          >
            <Redo2 {...BUTTON_ICON} />
          </button>
          {!isReadOnly && (
            <button
              className="add-user-btn"
              onClick={() => openCreateModal(isArchiveView ? "archive" : "active")}
              disabled={isLoading}
            >
              <Plus {...BUTTON_ICON} />
              <span className="add-user-btn__label">Přidat funkci</span>
            </button>
          )}
        </div>
      </div>

      {/* Status summary: on a phone only the open tab's line, scrolling
          sideways (FutureFunctionsGrid.css). */}
      <div className="future-functions-summary">
        {[
          { key: "active", label: "Aktivní", total: statusSummary.activeTotal, entries: statusSummary.activeEntries },
          { key: "archive", label: "Archiv", total: statusSummary.archivedTotal, entries: statusSummary.archivedEntries }
        ].map(({ key, label, total, entries }) => (
          <div
            key={key}
            className={`ff-summary-row${(key === "archive") === isArchiveView ? " is-current" : ""}`}
          >
            <span className="ff-summary-label">
              {label} ({total})
            </span>
            {entries.map(({ status, count }) => (
              <span key={status} className="ff-summary-chip">
                <span className="ff-summary-dot" style={{ backgroundColor: STATUS_COLOR_MAP[status] ?? "#888" }} />
                {status}: {count}
              </span>
            ))}
          </div>
        ))}
      </div>

      {unseenActivityCount > 0 && (
        <div className="grid-activity-toolbar">
          <ActivityConfirmAllButton count={unseenActivityCount} onConfirm={handleConfirmAllActivity} />
        </div>
      )}

      <div className="table-section future-functions-table-section">
        <div className="grid-container future-functions-grid-container">
          <div ref={activeWrapperRef} className="grid-wrapper ff-grid-wrapper ag-theme-quartz">
            <AgGridReact<FutureFunction>
              rowData={currentRowData}
              columnDefs={currentColumnDefs}
              defaultColDef={defaultColDef}
              onGridReady={(e) => { gridApiRef.current = e.api; }}
              getRowId={getRowId}
              popupParent={typeof document !== "undefined" ? document.body : undefined}
              postProcessPopup={(params) => {
                const el = params.ePopup as HTMLElement;
                if (!el) return;
                const rect = el.getBoundingClientRect();
                const overflow = rect.bottom - window.innerHeight;
                if (overflow > 0) {
                  el.style.top = `${parseFloat(el.style.top || "0") - overflow - 8}px`;
                }
              }}
              suppressScrollOnNewData={true}
              suppressRowClickSelection={true}
              onCellEditingStarted={(e: any) => {
                if (e.data?.id != null) {
                  editSnapshotRef.current[e.data.id] = cloneRecord(stripActivityFields(e.data));
                }
              }}
              onCellValueChanged={currentOnCellValueChanged}
              loading={isLoading}
              animateRows
            />
          </div>
        </div>
      </div>

      {/* Detail Modal */}
      <FutureFunctionCreateModal
        open={createModalOpen}
        initialValues={createDraft}
        files={createFiles}
        priorityOptions={PRIORITY_OPTIONS}
        complexityOptions={COMPLEXITY_OPTIONS}
        phaseOptions={PHASE_OPTIONS}
        statusOptions={ALL_STATUS_OPTIONS}
        isSubmitting={isLoading}
        onClose={closeCreateModal}
        onFilesChange={setCreateFiles}
        onSubmit={handleCreateFunction}
      />

      {selectedFunction && (
        <FutureFunctionDetail
          func={selectedFunction}
          onClose={() => setSelectedFunction(null)}
          onUpdate={fetchFutureFunctions}
          readOnly={isReadOnly}
        />
      )}
    </div>
  );
};

export default FutureFunctionsGrid;
