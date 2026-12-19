import React from "react";
import type { ICellRendererParams } from "ag-grid-community";
import { Archive, ArchiveRestore, Check, X } from "lucide-react";
import { TAB_ICON } from "../../ui/icons";

type ViewMode = "active" | "pending" | "archived";

type RowActionsContext = {
  viewMode: ViewMode;
  entityAccusative: string;
  entityOnlyAccusative?: string;
  onApprove?: (id: number) => void;
  onRestore?: (id: number) => void;
  onDelete?: (id: number) => void;
  onArchive?: (id: number) => void;
};

type GridContext = {
  rowActions?: RowActionsContext;
};

const getRowId = (params: ICellRendererParams<any, any>): number | null => {
  const id = params.data?.id;
  return typeof id === "number" ? id : null;
};

export const ApproveRestoreCellRenderer: React.FC<ICellRendererParams<any, any, GridContext>> = (params) => {
  const ctx = params.context?.rowActions;
  const id = getRowId(params);
  const label = params.data?.entityOnly ? ctx?.entityOnlyAccusative ?? ctx?.entityAccusative : ctx?.entityAccusative;

  if (!ctx || id === null || !label) {
    return null;
  }

  if (ctx.viewMode === "pending") {
    return (
      <button
        type="button"
        onClick={() => ctx.onApprove?.(id)}
        className="inrow-approve-btn"
        title={`Schválit ${label}`}
        aria-label={`Schválit ${label}`}
      >
        <Check size={16} strokeWidth={2.25} aria-hidden />
      </button>
    );
  }

  if (ctx.viewMode === "archived") {
    return (
      <button
        type="button"
        onClick={() => ctx.onRestore?.(id)}
        className="inrow-approve-btn"
        title={`Obnovit ${label}`}
        aria-label={`Obnovit ${label}`}
      >
        <ArchiveRestore {...TAB_ICON} />
      </button>
    );
  }

  return null;
};

export const DeleteArchiveCellRenderer: React.FC<ICellRendererParams<any, any, GridContext>> = (params) => {
  const ctx = params.context?.rowActions;
  const id = getRowId(params);
  const label = params.data?.entityOnly ? ctx?.entityOnlyAccusative ?? ctx?.entityAccusative : ctx?.entityAccusative;

  if (!ctx || id === null || !label) {
    return null;
  }

  const title =
    ctx.viewMode === "pending"
      ? `Zamítnout ${label}`
      : ctx.viewMode === "archived"
        ? `Trvale smazat ${label}`
        : `Smazat ${label}`;

  return (
    <button
      type="button"
      onClick={() => ctx.onDelete?.(id)}
      className="inrow-delete-btn"
      title={title}
      aria-label={title}
    >
      <X {...TAB_ICON} />
    </button>
  );
};

export const ArchiveCellRenderer: React.FC<ICellRendererParams<any, any, GridContext>> = (params) => {
  const ctx = params.context?.rowActions;
  const id = getRowId(params);
  const label = params.data?.entityOnly ? ctx?.entityOnlyAccusative ?? ctx?.entityAccusative : ctx?.entityAccusative;

  if (!ctx || id === null || !label || ctx.viewMode !== "active") {
    return null;
  }

  return (
    <button
      type="button"
      onClick={() => ctx.onArchive?.(id)}
      className="inrow-archive-btn"
      title={`Archivovat ${label}`}
      aria-label={`Archivovat ${label}`}
    >
      <Archive {...TAB_ICON} />
    </button>
  );
};
