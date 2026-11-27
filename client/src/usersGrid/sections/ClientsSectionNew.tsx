import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgGridReact } from "ag-grid-react";
import type { ColDef, IRowNode } from "ag-grid-community";
import type { ClientEntity, ClientCommission, ClientGridRow } from "../types/entities";
import ProfileCellRenderer from "../cells/ProfileCellRenderer";
import AssignedUsersCellRenderer from "../cells/AssignedUsersCellRenderer";
import AssignedUsersEditor from "../cells/AssignedUsersEditor";
import EntityCommissionCreateModal, { type OtherSectionOption } from "../components/EntityCommissionCreateModal";
import EntityCommissionProfilePanel, {
  type EntityData,
  type CommissionData,
  type FieldGroup,
  type LinkedCommissionItem,
  type SectionLinkToggle
} from "../components/EntityCommissionProfilePanel";
import SubjectFieldPopover, { type FieldEditorAnchor } from "../components/SubjectFieldPopover";
import FieldCellRenderer from "../cells/FieldCellRenderer";
import SpecializationCellRenderer from "../cells/SpecializationCellRenderer";
import HierarchyCellRenderer from "../cells/HierarchyCellRenderer";
import StatusCellRenderer from "../cells/StatusCellRenderer";
import ApprovalStatusCellRenderer from "../cells/ApprovalStatusCellRenderer";
import { mapViewToStatus } from "../constants";
import { apiGet, apiPost, apiPut, apiDelete } from "../../utils/api";
import {
  attachSectionLink,
  detachSectionLink,
  getLinkableNamespace,
  getSectionLinkStatus,
  linkableNamespaceLabel,
  otherLinkableNamespaces,
  type LinkableNamespace
} from "../sectionLink";
import { attachEntityToSection } from "../sectionLinkMatch";
import { useDealLink } from "../useDealLink";
import { uploadDocuments } from "../../utils/uploadDocuments";
import type { SectionProps } from "./SectionTypes";
import useAutoRefresh from "../hooks/useAutoRefresh";
import useFieldOptions from "../hooks/useFieldOptions";
import useFieldSpecializationOptions from "../hooks/useFieldSpecializationOptions";
import useProfileDocuments from "../hooks/useProfileDocuments";
import useGridColumnLayout from "../hooks/useGridColumnLayout";
import { usePhoneColumns } from "../hooks/usePhoneColumns";
import { usePhoneCardGrid } from "../phone/usePhoneCardGrid";
import useGridRowFocus from "../hooks/useGridRowFocus";
import useProfileNotes from "../hooks/useProfileNotes";
import { ApproveRestoreCellRenderer, DeleteArchiveCellRenderer, ArchiveCellRenderer } from "../cells/RowActionCellRenderers";
import {
  formatAssignedUsernames,
  fromAssignmentDraftValue,
  toAssignmentDraftValue,
} from "../assignmentUtils";
import { APPROVAL_STATUS_COLOR_MAP, APPROVAL_STATUS_LABEL_MAP, compareApprovalStatuses } from "../utils/approvalStatus";
import { buildEntityPatch, buildRowMirror } from "../entitySync";
import { compareWorkflowStatuses, DEFAULT_WORKFLOW_STATUS, getNormalizedWorkflowStatus, WORKFLOW_STATUS_COLOR_MAP, WORKFLOW_STATUS_VALUES } from "../workflowStatus";
import useAssignableUsers from "../hooks/useAssignableUsers";
import { useActivity } from "../../activity/ActivityContext";
import { buildCommissionsRecordScope, buildSubjectsRecordScope, getActivitySystem } from "../../activity/activityKeys";
import { remapFieldActivity } from "../../activity/gridActivity";
import ActivityConfirmAllButton from "../../activity/ActivityConfirmAllButton";
import type { FieldActivityMap } from "../../activity/activityUtils";
import OptionSelectEditor from "../../futureFunctions/cells/OptionSelectEditor";
import StatusFilterHeader from "../cells/StatusFilterHeader";
import FieldFilterHeader from "../cells/FieldFilterHeader";
import { REGION_OPTIONS } from "../regions";
import { buildCompanyBranches } from "../hierarchy";
import TierCellRenderer from "../cells/TierCellRenderer";
import { compareTiers, TIER_COLOR_MAP, TIER_EDITOR_LABEL_MAP, TIER_EDITOR_VALUES, TIER_VALUES } from "../tiers";
import {
  makeEntityValueGetter,
  makeMultiValueFilterGetter,
  makeOborFilterGetter,
  makeOborValueGetter,
  makeSingleValueEditable,
  makeSpecializationValueGetter,
  multiValueComparator,
  multiValueFormatter,
  passesMultiValueFilter,
  multiValueColumn,
  resolveRowEntityValue,
  resolveRowObor,
  resolveRowSpecialization,
} from "../multiValue";
import {
  createSubjectInOtherTypes,
  SUBJECT_TYPE_AS_LABEL,
  SUBJECT_TYPE_LABEL,
  type SubjectType,
} from "../crossTypeCreate";
import { attachSubjectIdentity } from "../subjectLink";
import useSubjectRoles from "../useSubjectRoles";
import { checkIco, icoOrNull } from "../ico";
import { buildJarvisFocus, useReportJarvisFocus } from "../../jarvis/jarvisFocus";

// The other subject types a new client can also be created as.
const CLIENT_OTHER_TYPES: SubjectType[] = ["partner", "tiper"];

type ClientEntityApi = {
  id: number;
  entity_id: string;
  status: "pending" | "accepted" | "archived";
  assigned_to?: string | null;
  assigned_user_ids?: number[] | null;
  company_name?: string | null;
  field?: string | null;
  field_specialization?: string | null;
  company_structure?: string | null;
  tier?: string | null;
  ico?: string | null;
  location_geo?: string | null;
  region_structure?: string | null;
  service?: string | null;
  budget?: string | null;
  region?: string | null;
  location?: string | null;
  info?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  created_at?: string;
  updated_at?: string;
  created_by_user_id?: number | null;
  updated_by_user_id?: number | null;
  field_activity?: FieldActivityMap | null;
  link_id?: string | null;
};

type ClientCommissionApi = {
  id: number;
  commission_id: string;
  entity_id: number;
  status: "pending" | "accepted" | "archived";
  position?: string | null;
  budget?: string | null;
  state?: string | null;
  assigned_to?: string | null;
  assigned_user_ids?: number[] | null;
  field?: string | null;
  service_position?: string | null;
  location?: string | null;
  category?: string | null;
  deadline?: string | null;
  priority?: string | null;
  phone?: string | null;
  commission_value?: string | null;
  project_name?: string | null;
  notes?: string | null;
  entity_company_name?: string | null;
  entity_first_name?: string | null;
  entity_last_name?: string | null;
  entity_project_name?: string | null;
  entity_field?: string | null;
  entity_field_specialization?: string | null;
  entity_company_structure?: string | null;
  entity_tier?: string | null;
  entity_ico?: string | null;
  entity_location_geo?: string | null;
  entity_region_structure?: string | null;
  entity_service?: string | null;
  entity_budget?: string | null;
  entity_region?: string | null;
  entity_location?: string | null;
  entity_info?: string | null;
  entity_phone?: string | null;
  entity_email?: string | null;
  entity_website?: string | null;
  created_at?: string;
  updated_at?: string;
  created_by_user_id?: number | null;
  updated_by_user_id?: number | null;
  field_activity?: FieldActivityMap | null;
  link_id?: string | null;
  deal_id?: string | null;
};

// Server field-activity uses DB column names; map them to the grid's field names so
// per-cell dots line up with the right columns for entity (subject) fields.
const ENTITY_ACTIVITY_KEY_MAP: Record<string, string> = {
  first_name: "name",
  last_name: "name",
  company_name: "company",
  phone: "mobile",
};

// Static, so the grid does not see a new defaultColDef object on every render.
const GRID_DEFAULT_COL_DEF = { resizable: true, sortable: true };

const PROJECT_SUBJECT_STATUS_OPTIONS = ["accepted", "archived"];
const PROJECT_COMMISSION_STATUS_OPTIONS = ["accepted", "pending", "archived"];
const joinName = (...parts: Array<string | null | undefined>) => parts.filter((part): part is string => Boolean(part && part.trim())).join(" ").trim();

type ClientCreateDraft = {
  entity: {
    name: string;
    company: string;
    field: string;
    field_specialization: string;
    company_structure: string;
    region_structure: string;
    tier: string;
    ico: string;
    location_geo: string;
    service: string;
    budget: string;
    mobile: string;
    email: string;
    website: string;
    region: string;
    location: string;
    info: string;
    assigned_user_ids: string[];
  };
  commission: {
    position: string;
    service_position: string;
    assigned_user_ids: string[];
    budget: string;
    project_name: string;
    commission_value: string;
    priority: string;
    state: string;
    deadline: string;
    notes: string;
  };
};

// Lokalita is backed by Google Maps; the coordinates of a picked address are
// stored beside it in this entity column.
const LOCATION_PLACE_PICKER = { fieldKey: "location_geo" } as const;

const emptyToNull = (value: string) => {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const createDefaultClientDraft = (): ClientCreateDraft => ({
  entity: {
    name: "",
    company: "",
    field: "",
    field_specialization: "",
    company_structure: "",
    region_structure: "",
    tier: "",
    ico: "",
    location_geo: "",
    service: "",
    budget: "",
    mobile: "",
    email: "",
    website: "",
    region: "",
    location: "",
    info: "",
    assigned_user_ids: []
  },
  commission: {
    position: "",
    service_position: "",
    assigned_user_ids: [],
    budget: "",
    project_name: "",
    commission_value: "",
    priority: "",
    state: DEFAULT_WORKFLOW_STATUS,
    deadline: "",
    notes: ""
  }
});

const normalizeClientEntity = (entity: ClientEntityApi): ClientEntity => ({
  id: entity.id,
  entity_id: entity.entity_id,
  status: entity.status,
  assigned_to: entity.assigned_to ?? null,
  assigned_user_ids: entity.assigned_user_ids ?? [],
  name: joinName(entity.first_name, entity.last_name) || entity.company_name || entity.entity_id,
  company: entity.company_name ?? null,
  field: entity.field ?? null,
  field_specialization: entity.field_specialization ?? null,
  company_structure: entity.company_structure ?? null,
  tier: entity.tier ?? null,
  ico: entity.ico ?? null,
  location_geo: entity.location_geo ?? null,
  region_structure: entity.region_structure ?? null,
  service: entity.service ?? null,
  budget: entity.budget ?? null,
  region: entity.region ?? null,
  location: entity.location ?? null,
  address: null,
  mobile: entity.phone ?? null,
  email: entity.email ?? null,
  website: entity.website ?? null,
  info: entity.info ?? null,
  created_at: entity.created_at,
  updated_at: entity.updated_at,
  created_by_user_id: entity.created_by_user_id ?? null,
  updated_by_user_id: entity.updated_by_user_id ?? null,
  field_activity: entity.field_activity ?? null,
  link_id: entity.link_id ?? null
});

const normalizeClientCommission = (commission: ClientCommissionApi): ClientCommission => ({
  id: commission.id,
  commission_id: commission.commission_id,
  client_entity_id: Number(commission.entity_id),
  project_name: commission.project_name ?? null,
  status: commission.status,
  assigned_to: commission.assigned_to ?? null,
  assigned_user_ids: commission.assigned_user_ids ?? [],
  priority: commission.priority ?? null,
  notes: commission.notes ?? null,
  deadline: commission.deadline ?? null,
  state: commission.state ?? null,
  commission_value: commission.commission_value ?? null,
  position: commission.position ?? null,
  budget: commission.budget ?? null,
  service_position: commission.service_position ?? null,
  field: commission.field ?? null,
  location: commission.location ?? null,
  category: commission.category ?? null,
  phone: commission.phone ?? null,
  created_at: commission.created_at,
  updated_at: commission.updated_at,
  created_by_user_id: commission.created_by_user_id ?? null,
  updated_by_user_id: commission.updated_by_user_id ?? null,
  field_activity: commission.field_activity ?? null,
  link_id: commission.link_id ?? null,
  deal_id: commission.deal_id ?? null
});

const getCommissionEntityName = (commission: ClientCommissionApi) =>
  joinName(commission.entity_first_name, commission.entity_last_name) || commission.entity_company_name || commission.commission_id.split('-')[0] || '';

const mapClientEntityUpdates = (updates: Record<string, unknown>) => {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(updates)) {
    if (key === "name") mapped.first_name = value;
    else if (key === "company") mapped.company_name = value;
    else if (key === "mobile") mapped.phone = value;
    else if (key === "assigned_user_ids") mapped.assigned_user_ids = value;
    else if (key === "status") mapped.status = value;
    else if (["field", "field_specialization", "company_structure", "region_structure", "tier", "ico", "location_geo", "service", "budget", "region", "location", "email", "website", "info"].includes(key)) mapped[key] = value;
  }
  return mapped;
};

const deriveClientEntityFromCommission = (commission: ClientCommissionApi): ClientEntity | null => {
  const entityId = Number(commission.entity_id);
  if (!Number.isFinite(entityId)) return null;

  return {
    id: entityId,
    entity_id: commission.commission_id.split('-')[0] || String(entityId),
    status: commission.status,
    name: joinName(commission.entity_first_name, commission.entity_last_name) || commission.entity_company_name || commission.commission_id.split('-')[0] || String(entityId),
    company: commission.entity_company_name ?? null,
    field: commission.entity_field ?? null,
    field_specialization: commission.entity_field_specialization ?? null,
    company_structure: commission.entity_company_structure ?? null,
    tier: commission.entity_tier ?? null,
    ico: commission.entity_ico ?? null,
    location_geo: commission.entity_location_geo ?? null,
    region_structure: commission.entity_region_structure ?? null,
    service: commission.entity_service ?? null,
    budget: commission.entity_budget ?? null,
    region: commission.entity_region ?? null,
    location: commission.entity_location ?? null,
    address: null,
    mobile: commission.entity_phone ?? null,
    email: commission.entity_email ?? null,
    website: commission.entity_website ?? null,
    info: commission.entity_info ?? null,
    assigned_to: null,
    assigned_user_ids: [],
    created_at: undefined,
    updated_at: undefined,
    created_by_user_id: null,
    updated_by_user_id: null,
    field_activity: null
  };
};

// A subject with several companies is shown as one row per company: the same
// record, the same id and the same profile, but each row carrying only that
// company's Obor and Zaměření (see hierarchy.ts). The cells, the column filters
// and the Obor filter panel all read through `row.branch`, so filtering by an
// obor keeps exactly the companies that have it.
//
// ag-grid identifies rows by id, which is no longer unique once a subject is
// split, so every row also carries a `rowKey`.
const expandCompanyRows = (rows: ClientGridRow[]): ClientGridRow[] =>
  rows.flatMap((row): ClientGridRow[] => {
    const branches = buildCompanyBranches(row.entity);
    if (branches.length === 0) return [{ ...row, rowKey: String(row.id), branch: undefined, branchIndex: undefined }];

    return branches.map((branch, index) => ({
      ...row,
      rowKey: `${row.id}#${index}`,
      branch,
      branchIndex: index,
      company: branch.company ?? "",
      field: branch.field ?? "",
      field_specialization: branch.field_specialization ?? "",
    }));
  });

// =============================================================================
// BUILD ENTITY DATA FOR PROFILE PANEL
// =============================================================================

const buildEntityData = (entity: ClientEntity | null, assignmentOptions: Array<string | { value: string; label: string; description?: string }>): EntityData | null => {
  if (!entity) return null;

  const groups: FieldGroup[] = [
    {
      title: "Základní údaje",
      color: "purple",
      fields: [
        { key: "name", label: "Jméno / Název", value: entity.name, type: "text" },
        {
          key: "company_structure",
          label: "Společnost / Obor činnosti",
          value: entity.company_structure ?? null,
          type: "hierarchy",
          hierarchyKind: "company",
          hierarchySource: entity,
          placeholder: "Název společnosti",
        },
        { key: "tier", label: "Úroveň", value: entity.tier, type: "select", options: [...TIER_VALUES] },
        { key: "ico", label: "IČO", value: entity.ico ?? null, type: "ico", placeholder: "8 číslic", hierarchySource: entity },
        { key: "service", label: "Požadovaná služba", value: entity.service, type: "text" },
        { key: "budget", label: "Rozpočet subjektu", value: entity.budget, type: "text" },
        { key: "assigned_user_ids", label: "Přiřazení uživatelé", value: toAssignmentDraftValue(entity.assigned_user_ids), type: "multi-select", options: assignmentOptions },
      ]
    },
    {
      title: "Kontaktní údaje",
      color: "green",
      fields: [
        { key: "mobile", label: "Telefon", value: entity.mobile, type: "multi-value", multiValueEditor: "text", placeholder: "Telefonní číslo" },
        { key: "email", label: "E-mail", value: entity.email, type: "multi-value", multiValueEditor: "text", placeholder: "E-mailová adresa" },
        { key: "website", label: "Webové stránky", value: entity.website, type: "multi-value", multiValueEditor: "text", placeholder: "Webová adresa" },
      ]
    },
    {
      title: "Informace o klientovi",
      color: "gray",
      fields: [
        {
          key: "region_structure",
          label: "Kraj / Lokalita",
          value: entity.region_structure ?? null,
          type: "hierarchy",
          hierarchyKind: "region",
          hierarchySource: entity,
          hierarchyParentOptions: REGION_OPTIONS,
        },
        { key: "info", label: "Popis / Poznámky", value: entity.info, type: "textarea", isMultiline: true },
      ]
    }
  ];

  return {
    id: entity.id,
    entity_id: entity.entity_id,
    createdAt: entity.created_at,
    updatedAt: entity.updated_at,
    groups
  };
};

// =============================================================================
// BUILD COMMISSION DATA FOR PROFILE PANEL
// =============================================================================

const buildCommissionData = (commission: ClientCommission | null, assignmentOptions: Array<string | { value: string; label: string; description?: string }>): CommissionData | null => {
  if (!commission) return null;

  const groups: FieldGroup[] = [
    {
      title: "Základní údaje zakázky",
      color: "purple",
      fields: [
        { key: "position", label: "Zakázka", value: commission.position, type: "text" },
        { key: "service_position", label: "Typ služby", value: commission.service_position, type: "text" },
        { key: "assigned_user_ids", label: "Přiřazení uživatelé", value: toAssignmentDraftValue(commission.assigned_user_ids), type: "multi-select", options: assignmentOptions },
      ]
    },
    {
      title: "Finanční údaje",
      color: "green",
      fields: [
        { key: "budget", label: "Rozpočet", value: commission.budget, type: "text" },
        { key: "commission_value", label: "Provize", value: commission.commission_value, type: "text" },
        { key: "priority", label: "Priorita", value: commission.priority, type: "select", options: ["Nízká", "Střední", "Vysoká", "Urgentní"] },
      ]
    },
    {
      title: "Časové údaje",
      color: "orange",
      fields: [
        { key: "state", label: "Stav", value: getNormalizedWorkflowStatus(commission.state), type: "select", options: [...WORKFLOW_STATUS_VALUES] },
        { key: "deadline", label: "Termín", value: commission.deadline, type: "date" },
        { key: "notes", label: "Poznámky", value: commission.notes, type: "textarea", isMultiline: true },
      ]
    }
  ];

  return {
    id: commission.id,
    commission_id: commission.commission_id,
    status: commission.status,
    createdAt: commission.created_at,
    updatedAt: commission.updated_at,
    groups
  };
};

const buildLinkedCommissionItems = (commissions: ClientCommission[], assignedUsers: Parameters<typeof formatAssignedUsernames>[1]): LinkedCommissionItem[] => commissions
  .map((commission) => ({
    id: commission.id,
    commission_id: commission.commission_id,
    status: commission.status,
    title: commission.position || 'Bez názvu zakázky',
    subtitle: [commission.service_position, formatAssignedUsernames(commission.assigned_user_ids, assignedUsers, commission.assigned_to)].filter(Boolean).join(' • ') || null
  }))
  .sort((left, right) => left.commission_id.localeCompare(right.commission_id));

const buildClientDraftEntityData = (draft: ClientCreateDraft, assignmentOptions: Array<string | { value: string; label: string; description?: string }>): EntityData => ({
  id: 0,
  entity_id: "Nový klient",
  groups: buildEntityData({
    id: 0,
    entity_id: "Nový klient",
    status: "accepted",
    name: draft.entity.name,
    company: draft.entity.company,
    field: draft.entity.field,
    field_specialization: draft.entity.field_specialization,
    company_structure: draft.entity.company_structure,
    region_structure: draft.entity.region_structure,
    tier: draft.entity.tier,
    ico: draft.entity.ico,
    location_geo: draft.entity.location_geo,
    service: draft.entity.service,
    budget: draft.entity.budget,
    region: draft.entity.region,
    location: draft.entity.location,
    address: null,
    mobile: draft.entity.mobile,
    email: draft.entity.email,
    website: draft.entity.website,
    info: draft.entity.info,
    assigned_to: null,
    assigned_user_ids: fromAssignmentDraftValue(draft.entity.assigned_user_ids),
    created_at: undefined,
    updated_at: undefined
  }, assignmentOptions)!.groups
});

const buildClientDraftCommissionData = (draft: ClientCreateDraft, status: ClientCommissionApi["status"], assignmentOptions: Array<string | { value: string; label: string; description?: string }>): CommissionData => ({
  id: 0,
  commission_id: "Nová zakázka",
  status,
  groups: buildCommissionData({
    id: 0,
    commission_id: "Nová zakázka",
    client_entity_id: 0,
    status,
    project_name: emptyToNull(draft.commission.project_name),
    assigned_to: null,
    assigned_user_ids: fromAssignmentDraftValue(draft.commission.assigned_user_ids),
    priority: draft.commission.priority,
    notes: draft.commission.notes,
    deadline: draft.commission.deadline,
    state: getNormalizedWorkflowStatus(draft.commission.state),
    commission_value: draft.commission.commission_value,
    position: draft.commission.position,
    budget: draft.commission.budget,
    service_position: draft.commission.service_position,
    field: null,
    location: null,
    category: null,
    phone: null,
    created_at: undefined,
    updated_at: undefined
  }, assignmentOptions)!.groups
});

// =============================================================================
// CLIENTS SECTION COMPONENT
// =============================================================================

const ClientsSectionNew: React.FC<SectionProps> = ({
  viewMode,
  isActive,
  systemNamespace,
  sectionKind,
  onRegisterAddHandler,
  onLoadingChange,
  readOnly = false,
  focusRecordId,
  focusRequestKey,
  focusOpenProfile,
  focusOpenCommissionId
}) => {
  const { users: assignableUsers, options: assignmentOptions } = useAssignableUsers();
  const { markItemSeen, markItemsSeen, getItemActivity } = useActivity();
  // State for entities and commissions
  const [entities, setEntities] = useState<ClientEntity[]>([]);
  const [commissions, setCommissions] = useState<ClientCommission[]>([]);
  const [gridData, setGridData] = useState<ClientGridRow[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [includeCommission, setIncludeCommission] = useState(false);
  const [linkTargetNamespaces, setLinkTargetNamespaces] = useState<LinkableNamespace[]>([]);
  // Other subject types to also create the record as ("Vytvořit i jako ...").
  const [createAlsoTypes, setCreateAlsoTypes] = useState<SubjectType[]>([]);
  const [createFiles, setCreateFiles] = useState<File[]>([]);
  const [createDraft, setCreateDraft] = useState<ClientCreateDraft>(createDefaultClientDraft);
  
  // Selected entity/commission for profile panel
  const [selectedEntityId, setSelectedEntityId] = useState<number | null>(null);
  const [selectedCommissionId, setSelectedCommissionId] = useState<number | null>(null);

  // `commissionId` is set when the panel is opened AT a commission — jumping in
  // from another of the subject's roles, where that zakázka is the whole point
  // of the jump — rather than at whatever the row happens to lead with.
  const openProfile = useCallback((row: ClientGridRow, commissionId?: number | null) => {
    const entityId = row.entity?.id ?? row.client_entity_id ?? null;
    if (entityId !== null) setSelectedEntityId(entityId);
    setSelectedCommissionId(commissionId ?? (viewMode === "active" ? null : row.primaryCommissionId ?? (row.entityOnly ? null : row.id)));
  }, [viewMode]);

  const closeProfile = useCallback(() => {
    setSelectedEntityId(null);
    setSelectedCommissionId(null);
  }, []);

  // Obor / Zaměření editor opened from a grid cell. Owned here rather than by
  // the cell renderer so it survives the rowData replacement each save triggers.
  const [fieldEditor, setFieldEditor] = useState<{ entityId: number; anchor: FieldEditorAnchor; kind: "company" | "region" } | null>(null);

  const gridRef = useRef<AgGridReact<ClientGridRow>>(null);
  const {
    containerRef: gridWrapperRef,
    onGridReady: handleGridReady,
    onGridColumnsChanged: handleGridColumnsChanged
  } = useGridColumnLayout(gridRef);
  // Scrolls to and marks the row a sidebar search result pointed at.
  const { rowClassRules, dismissRow } = useGridRowFocus(gridRef, {
    focusRecordId,
    focusRequestKey,
    isActive,
    // Set when the search result was opened with its profile button rather
    // than by clicking the result itself: land on the row, then open its panel.
    onFocusRow: focusOpenProfile ? (row: ClientGridRow) => openProfile(row, focusOpenCommissionId ?? null) : undefined
  });

  // The profile-cell button stops propagation (see ProfileCellRenderer),
  // so a grid-level cell-click handler never sees this click — it has to be
  // dismissed here, on the actual user gesture, not in `openProfile` itself
  // (which also runs from search's own onFocusRow above, where dismissing
  // would clear the highlight the same instant it was set).
  const openProfileFromClick = useCallback((row: ClientGridRow) => {
    dismissRow(row.id);
    openProfile(row);
  }, [dismissRow, openProfile]);

  // Workflow state checkbox filter — use a ref so column defs stay stable when filter changes
  const activeStateFiltersRef = useRef<Set<string>>(new Set(WORKFLOW_STATUS_VALUES));

  const handleStateFilterChange = useCallback((newSet: Set<string>) => {
    activeStateFiltersRef.current = new Set(newSet);
    gridRef.current?.api?.onFilterChanged();
  }, []);

  // Field (Obor) checkbox filter — null means "show all"
  const activeFieldFiltersRef = useRef<Set<string> | null>(null);

  const handleFieldFilterChange = useCallback((newSet: Set<string> | null) => {
    activeFieldFiltersRef.current = newSet === null ? null : new Set(newSet);
    gridRef.current?.api?.onFilterChanged();
  }, []);

  // Region (Kraj) checkbox filter — null means "show all"
  const activeRegionFiltersRef = useRef<Set<string> | null>(null);

  const handleRegionFilterChange = useCallback((newSet: Set<string> | null) => {
    activeRegionFiltersRef.current = newSet === null ? null : new Set(newSet);
    gridRef.current?.api?.onFilterChanged();
  }, []);

  // Get status from viewMode
  const status = useMemo(() => mapViewToStatus(viewMode), [viewMode]);
  const resourceKey = systemNamespace === "growth" ? "growth-clients" : systemNamespace ? "project-clients" : "clients";
  const {
    fieldOptionsArray,
    fieldOptions: fieldOptionChoices,
    groupedFieldOptions: groupedFieldOptionChoices,
    createFieldOption,
    deleteFieldOption,
  } = useFieldOptions(systemNamespace);
  const {
    getOptionsForField: getSpecializationOptions,
    createSpecializationOption,
    deleteSpecializationOption,
  } = useFieldSpecializationOptions(systemNamespace);
  const projectStatusOptions = useMemo(
    () =>
      systemNamespace === "projects"
        ? [...(sectionKind === "subjects" ? PROJECT_SUBJECT_STATUS_OPTIONS : PROJECT_COMMISSION_STATUS_OPTIONS)]
        : null,
    [sectionKind, systemNamespace]
  );
  const activitySystem = useMemo(() => getActivitySystem(systemNamespace), [systemNamespace]);
  const subjectActivityScope = useMemo(() => buildSubjectsRecordScope(activitySystem, "clients"), [activitySystem]);
  const commissionActivityScope = useMemo(() => buildCommissionsRecordScope(activitySystem, "clients"), [activitySystem]);
  const entityApiBase = systemNamespace ? `/api/${systemNamespace}/client-entities` : "/api/client-entities";
  const commissionApiBase = systemNamespace ? `/api/${systemNamespace}/client-commissions` : "/api/client-commissions";
  const linkableNamespace = useMemo(() => getLinkableNamespace(systemNamespace), [systemNamespace]);

  // Document and notes managers
  const documentManager = useProfileDocuments(resourceKey, selectedEntityId);
  const notesManager = useProfileNotes(resourceKey, selectedEntityId);

  // ==========================================================================
  // DATA FETCHING
  // ==========================================================================

  // `silent` is used by the automatic background refresh: it must not flash the
  // grid's loading overlay, and a transient failure must leave the data that is
  // already on screen alone instead of blanking the table.
  const fetchData = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    if (!silent) setIsLoading(true);
    try {
      // Subjects are fetched unfiltered on purpose. A commission and its subject
      // can sit in different approval states, and a row whose subject was
      // filtered out used to fall back to a stub rebuilt from the commission —
      // a row the profile panel and the Obor/Zaměření editor could not open at
      // all, and whose Zaměření cell was always blank. The view's own rows are
      // still status-filtered below; only the lookup pool is complete.
      const [entitiesData, commissionsData] = await Promise.all([
        apiGet<ClientEntityApi[]>(entityApiBase),
        apiGet<ClientCommissionApi[]>(`${commissionApiBase}?status=${status}`)
      ]);

      const allEntities = (Array.isArray(entitiesData) ? entitiesData : []).map(normalizeClientEntity);
      const entitiesList = allEntities.filter((entity) => entity.status === status);
      const commissionsList = (Array.isArray(commissionsData) ? commissionsData : []).map(normalizeClientCommission);

      setEntities(allEntities);
      setCommissions(commissionsList);

      if (sectionKind === "subjects") {
        const commissionsByEntity = new Map<number, ClientCommission[]>();
        for (const commission of commissionsList) {
          const current = commissionsByEntity.get(commission.client_entity_id) || [];
          current.push(commission);
          commissionsByEntity.set(commission.client_entity_id, current);
        }

        const rows: ClientGridRow[] = entitiesList.map((entity) => {
          const entityCommissions = commissionsByEntity.get(entity.id) || [];
          const primaryCommission = entityCommissions[0] || null;

          return {
            id: entity.id,
            commission_id: primaryCommission?.commission_id || `${entity.entity_id}-000`,
            client_entity_id: entity.id,
            status: entity.status,
            // Subject-first, matching the profile panel's "Přiřazení uživatelé"
            // for this subject. The primary commission's assignment is only a
            // fallback for subjects that never had one of their own.
            assigned_to: entity.assigned_to ?? primaryCommission?.assigned_to ?? null,
            assigned_user_ids: entity.assigned_user_ids?.length
              ? entity.assigned_user_ids
              : (primaryCommission?.assigned_user_ids ?? []),
            priority: primaryCommission?.priority ?? null,
            notes: primaryCommission?.notes ?? null,
            deadline: primaryCommission?.deadline ?? null,
            state: getNormalizedWorkflowStatus(primaryCommission?.state),
            project_name: primaryCommission?.project_name ?? null,
            commission_value: primaryCommission?.commission_value ?? null,
            position: primaryCommission?.position ?? null,
            budget: primaryCommission?.budget ?? null,
            service_position: primaryCommission?.service_position ?? null,
            field: entity.field || primaryCommission?.field || '',
            tier: entity.tier || '',
            ico: entity.ico || '',
            region: entity.region || '',
            location: entity.location || primaryCommission?.location || '',
            category: primaryCommission?.category ?? null,
            phone: entity.mobile ?? primaryCommission?.phone ?? null,
            created_at: entity.created_at,
            updated_at: entity.updated_at,
            subjectRow: true,
            entity_id: entity.entity_id,
            name: entity.name || '',
            company: entity.company || '',
            mobile: entity.mobile || '',
            email: entity.email || '',
            commission_count: entityCommissions.length,
            primaryCommissionId: primaryCommission?.id ?? null,
            activity_scope: subjectActivityScope,
            activity_item_id: entity.id,
            activity_latest_at: entity.updated_at ?? entity.created_at,
            activity_created_at: entity.created_at,
            activity_updated_by_user_id: entity.updated_by_user_id ?? null,
            activity_created_by_user_id: entity.created_by_user_id ?? null,
            activity_field_activity: {
              ...(primaryCommission?.field_activity ?? {}),
              ...remapFieldActivity(entity.field_activity, ENTITY_ACTIVITY_KEY_MAP),
            } as FieldActivityMap,
            entity
          };
        });

        rows.sort((left, right) => left.entity_id.localeCompare(right.entity_id));
        setGridData(expandCompanyRows(rows));
        return;
      }

      // Build grid data - each row is a commission with entity info
      // A lookup, not allEntities.find() per row: that was rows × subjects.
      const entityById = new Map(allEntities.map((item) => [item.id, item] as const));
      const entityIdsWithCommission = new Set<number>(commissionsList.map((commission) => commission.client_entity_id));

      const commissionRows: ClientGridRow[] = commissionsList.map((commission, index) => {
        const rawCommission = (Array.isArray(commissionsData) ? commissionsData : [])[index];
        const entity = entityById.get(commission.client_entity_id) || deriveClientEntityFromCommission(rawCommission);
        return {
          ...commission,
          entityOnly: false,
          entity_id: entity?.entity_id || commission.commission_id.split('-')[0] || '',
          name: entity?.name || getCommissionEntityName(rawCommission),
          company: entity?.company || rawCommission?.entity_company_name || '',
          field: entity?.field || rawCommission?.entity_field || commission.field || '',
          tier: entity?.tier || rawCommission?.entity_tier || '',
          ico: entity?.ico || rawCommission?.entity_ico || '',
          region: entity?.region || rawCommission?.entity_region || '',
          location: entity?.location || rawCommission?.entity_location || commission.location || '',
          mobile: entity?.mobile || rawCommission?.entity_phone || commission.phone || '',
          email: entity?.email || rawCommission?.entity_email || '',
          activity_scope: commissionActivityScope,
          activity_item_id: commission.id,
          activity_latest_at: commission.updated_at ?? commission.created_at,
          activity_created_at: commission.created_at,
          activity_updated_by_user_id: commission.updated_by_user_id ?? null,
          activity_created_by_user_id: commission.created_by_user_id ?? null,
          activity_field_activity: {
            ...remapFieldActivity(entity?.field_activity, ENTITY_ACTIVITY_KEY_MAP),
            ...(commission.field_activity ?? {}),
          } as FieldActivityMap,
          entity: entity || null
        };
      });

      // Include entity-only rows only in non-active views (preserves the pending/archived
      // approval workflow where entities without commissions still need to be visible).
      const entityOnlyRows: ClientGridRow[] = status !== "accepted"
        ? entitiesList
            .filter((entity) => !entityIdsWithCommission.has(entity.id))
            .map((entity) => ({
              id: -entity.id,
              commission_id: `${entity.entity_id}-000`,
              client_entity_id: entity.id,
              status: entity.status,
              assigned_to: null,
              assigned_user_ids: entity.assigned_user_ids ?? [],
              priority: null,
              notes: null,
              deadline: null,
              state: null,
              commission_value: null,
              project_name: null,
              position: null,
              budget: null,
              service_position: null,
              field: entity.field || '',
              tier: entity.tier || '',
              ico: entity.ico || '',
              region: entity.region || '',
              location: entity.location || '',
              category: null,
              phone: entity.mobile || null,
              created_at: entity.created_at,
              updated_at: entity.updated_at,
              entityOnly: true,
              entity_id: entity.entity_id,
              name: entity.name || '',
              company: entity.company || '',
              mobile: entity.mobile || '',
              email: entity.email || '',
              commission_count: 0,
              primaryCommissionId: null,
              activity_scope: subjectActivityScope,
              activity_item_id: entity.id,
              activity_latest_at: entity.updated_at ?? entity.created_at,
              activity_created_at: entity.created_at,
              activity_updated_by_user_id: entity.updated_by_user_id ?? null,
              activity_created_by_user_id: entity.created_by_user_id ?? null,
              activity_field_activity: remapFieldActivity(entity.field_activity, ENTITY_ACTIVITY_KEY_MAP),
              entity: entity || null
            }))
        : [];

      const rows = [...commissionRows, ...entityOnlyRows];

      rows.sort((left, right) => left.commission_id.localeCompare(right.commission_id));

      setGridData(expandCompanyRows(rows));
    } catch (error) {
      console.error("Error fetching client data:", error);
      if (!silent) {
        setEntities([]);
        setCommissions([]);
        setGridData([]);
      }
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [commissionActivityScope, commissionApiBase, entityApiBase, sectionKind, status, subjectActivityScope]);

  const handleCreateFieldOption = useCallback((value: string) => createFieldOption(value), [createFieldOption]);

  const handleDeleteFieldOption = useCallback(async (optionId: number) => {
    await deleteFieldOption(optionId);
    await fetchData();
  }, [deleteFieldOption, fetchData]);

  // Deleting a specialization option clears it server-side from every subject
  // that had it selected, so the grid must refetch to pick up those changes.
  const handleDeleteSpecializationOption = useCallback(async (optionId: number) => {
    await deleteSpecializationOption(optionId);
    await fetchData();
  }, [deleteSpecializationOption, fetchData]);

  // "Zaměření" (specialization) picker shared by the profile panel and the
  // create modal. Options are scoped per obor value; the chosen values persist
  // in the entity's field_specialization column.
  const specializationPicker = useMemo(() => ({
    fieldKey: "field_specialization",
    getOptions: getSpecializationOptions,
    onCreateOption: readOnly ? undefined : createSpecializationOption,
    onDeleteOption: readOnly ? undefined : handleDeleteSpecializationOption,
  }), [getSpecializationOptions, createSpecializationOption, handleDeleteSpecializationOption, readOnly]);

  // ==========================================================================
  // PROFILE PANEL LOGIC
  // ==========================================================================

  const selectedEntity = useMemo(() => {
    if (selectedEntityId === null) return null;
    return entities.find(e => e.id === selectedEntityId) || null;
  }, [entities, selectedEntityId]);

  const selectedCommission = useMemo(() => {
    if (selectedCommissionId === null) return null;
    return commissions.find(c => c.id === selectedCommissionId) || null;
  }, [commissions, selectedCommissionId]);

  // Lets Jarvis know which record "tenhle" means.
  useReportJarvisFocus(buildJarvisFocus(systemNamespace, 'client', selectedEntity, selectedCommission), isActive);

  const linkedCommissions = useMemo(() => {
    if (selectedEntityId === null) return [];
    return buildLinkedCommissionItems(
      commissions.filter((commission) => commission.client_entity_id === selectedEntityId),
      assignableUsers
    );
  }, [assignableUsers, commissions, selectedEntityId]);

  const entityData = useMemo(() => buildEntityData(selectedEntity, assignmentOptions), [assignmentOptions, selectedEntity]);

  // Subject behind the grid-cell Obor / Zaměření editor, read from live state so
  // the popover shows saved values immediately (and closes if the row is gone).
  const fieldEditorEntity = useMemo(() => {
    if (!fieldEditor) return null;
    return entities.find((entity) => entity.id === fieldEditor.entityId) ?? null;
  }, [entities, fieldEditor]);
  const commissionData = useMemo(() => buildCommissionData(selectedCommission, assignmentOptions), [assignmentOptions, selectedCommission]);
  const draftEntityData = useMemo(() => buildClientDraftEntityData(createDraft, assignmentOptions), [assignmentOptions, createDraft]);
  const draftCommissionData = useMemo(() => buildClientDraftCommissionData(createDraft, status, assignmentOptions), [assignmentOptions, createDraft, status]);

  useEffect(() => {
    if (!selectedEntity) {
      return;
    }

    markItemSeen(subjectActivityScope, selectedEntity.id, selectedEntity.updated_at ?? selectedEntity.created_at ?? null);
  }, [markItemSeen, selectedEntity, subjectActivityScope]);

  useEffect(() => {
    if (!selectedCommission) {
      return;
    }

    markItemSeen(commissionActivityScope, selectedCommission.id, selectedCommission.updated_at ?? selectedCommission.created_at ?? null);
  }, [commissionActivityScope, markItemSeen, selectedCommission]);


  const openCreateModal = useCallback((draft?: ClientCreateDraft) => {
    setCreateDraft(draft ?? createDefaultClientDraft());
    setIncludeCommission(Boolean(draft));
    setLinkTargetNamespaces([]);
    setCreateAlsoTypes([]);
    setCreateFiles([]);
    setCreateModalOpen(true);
  }, []);

  const closeCreateModal = useCallback(() => {
    if (isCreating) return;
    setCreateModalOpen(false);
    setIncludeCommission(false);
    setLinkTargetNamespaces([]);
    setCreateAlsoTypes([]);
    setCreateFiles([]);
    setCreateDraft(createDefaultClientDraft());
  }, [isCreating]);

  const toggleCreateAlsoType = useCallback((type: SubjectType, checked: boolean) => {
    setCreateAlsoTypes((prev) => (
      checked ? [...prev, type] : prev.filter((existing) => existing !== type)
    ));
  }, []);

  const toggleLinkTargetNamespace = useCallback((namespace: LinkableNamespace, checked: boolean) => {
    setLinkTargetNamespaces((prev) => (
      checked ? [...prev, namespace] : prev.filter((ns) => ns !== namespace)
    ));
  }, []);

  const uploadCreateDocuments = useCallback(async (entityId: number) => {
    if (!createFiles.length) {
      return;
    }

    try {
      await uploadDocuments(`/${resourceKey}/${entityId}/documents`, createFiles);
    } catch (error) {
      console.error("Error uploading client create documents:", error);
      alert("Záznam byl vytvořen, ale nepodařilo se nahrát některé dokumenty.");
    }
  }, [createFiles, resourceKey]);

  const handleDraftEntityChange = useCallback((key: string, value: string | string[]) => {
    setCreateDraft((current) => ({ ...current, entity: { ...current.entity, [key]: value } }));
  }, []);

  const handleDraftCommissionChange = useCallback((key: string, value: string | string[]) => {
    setCreateDraft((current) => ({ ...current, commission: { ...current.commission, [key]: value } }));
  }, []);

  // ==========================================================================
  // UPDATE HANDLERS
  // ==========================================================================

  // Apply a subject edit to the local state right away, so the grid cell and
  // the profile panel both repaint the moment the value changes instead of only
  // after the save round-trip and refetch land — and so the table can never
  // show a different value than the profile for the same subject. The refetch
  // still reconciles with whatever the server actually stored.
  const applySubjectFieldPatch = useCallback((entityId: number, updates: Record<string, unknown>) => {
    const patch = buildEntityPatch(updates);
    if (Object.keys(patch).length === 0) return;

    const mirror = buildRowMirror(patch, { mirrorAssignment: sectionKind === "subjects" });

    setEntities((prev) => prev.map((entity) => (entity.id === entityId ? { ...entity, ...patch } as ClientEntity : entity)));
    setGridData((prev) => {
      const next: typeof prev = [];
      const rebuilt = new Set<number>();

      for (const row of prev) {
        if (!row.entity || row.entity.id !== entityId) {
          next.push(row);
          continue;
        }

        // The subject's per-company rows all share one record id; the first of
        // them stands in for the record and is re-split from the patched
        // subject, so a company added or removed by this edit shows up at once.
        if (rebuilt.has(row.id)) continue;
        rebuilt.add(row.id);

        next.push(...expandCompanyRows([
          { ...row, ...mirror, entity: { ...row.entity, ...patch } as ClientEntity },
        ]));
      }

      return next;
    });
  }, [sectionKind]);

  // A grid cell can only hand ag-Grid the address string, so the Lokalita cell
  // editor drops the picked place here and onCellValueChanged saves the
  // coordinates in the same request as the address.

  const handleUpdateEntity = useCallback(async (entityId: number, updates: Record<string, unknown>) => {
    try {
      const mappedUpdates = mapClientEntityUpdates(updates);
      if (Object.keys(mappedUpdates).length === 0) return;
      applySubjectFieldPatch(entityId, updates);
      await apiPut(`${entityApiBase}/${entityId}`, mappedUpdates);
      fetchData();
    } catch (error) {
      console.error("Error updating client entity:", error);
      // Drop the optimistic patch — the stored value is the authoritative one.
      fetchData();
      throw error;
    }
  }, [applySubjectFieldPatch, entityApiBase, fetchData]);

  // Opens the Obor / Zaměření editor for the clicked grid cell's subject.
  const handleOpenFieldEditor = useCallback((data: ClientGridRow | undefined, anchor: FieldEditorAnchor) => {
    const entityId = data?.entity?.id ?? data?.client_entity_id ?? null;
    if (entityId == null) return;
    setFieldEditor({ entityId, anchor, kind: "company" });
  }, []);

  const handleOpenRegionEditor = useCallback((data: ClientGridRow | undefined, anchor: FieldEditorAnchor) => {
    const entityId = data?.entity?.id ?? data?.client_entity_id ?? null;
    if (entityId == null) return;
    setFieldEditor({ entityId, anchor, kind: "region" });
  }, []);

  const handleUpdateCommission = useCallback(async (commissionId: number, updates: Record<string, unknown>) => {
    try {
      await apiPut(`${commissionApiBase}/${commissionId}`, updates);
      fetchData();
    } catch (error) {
      console.error("Error updating client commission:", error);
      throw error;
    }
  }, [commissionApiBase, fetchData]);

  // Subjects without a commission yet have no id to PUT against — create the
  // first commission with the edited field instead of silently dropping it.
  const createCommissionForRow = useCallback(async (row: ClientGridRow, updates: Record<string, unknown>) => {
    const entityId = row.client_entity_id ?? row.entity?.id ?? null;
    if (entityId == null) return;
    try {
      const response = await apiPost<{ id: number }>(commissionApiBase, {
        entity_id: entityId,
        status,
        position: null,
        budget: null,
        commission_value: null,
        assigned_user_ids: [],
        ...updates
      });
      await fetchData();
      return response;
    } catch (error) {
      console.error("Error creating client commission:", error);
      throw error;
    }
  }, [commissionApiBase, fetchData, status]);

  const [sectionLinkBusyKey, setSectionLinkBusyKey] = useState<string | null>(null);
  const [entityLinkedNamespaces, setEntityLinkedNamespaces] = useState<LinkableNamespace[]>([]);
  const [commissionLinkedNamespaces, setCommissionLinkedNamespaces] = useState<LinkableNamespace[]>([]);

  useEffect(() => {
    if (!linkableNamespace || !selectedEntity) {
      setEntityLinkedNamespaces([]);
      return;
    }
    let cancelled = false;
    getSectionLinkStatus("entity", "client", linkableNamespace, selectedEntity.id)
      .then((result) => {
        if (!cancelled) setEntityLinkedNamespaces(result.linkedNamespaces);
      })
      .catch((error) => {
        console.error("Error fetching client section-link status:", error);
        if (!cancelled) setEntityLinkedNamespaces([]);
      });
    return () => {
      cancelled = true;
    };
  }, [linkableNamespace, selectedEntity?.id, selectedEntity?.link_id]);

  useEffect(() => {
    if (!linkableNamespace || !selectedCommission) {
      setCommissionLinkedNamespaces([]);
      return;
    }
    let cancelled = false;
    getSectionLinkStatus("commission", "client", linkableNamespace, selectedCommission.id)
      .then((result) => {
        if (!cancelled) setCommissionLinkedNamespaces(result.linkedNamespaces);
      })
      .catch((error) => {
        console.error("Error fetching client commission section-link status:", error);
        if (!cancelled) setCommissionLinkedNamespaces([]);
      });
    return () => {
      cancelled = true;
    };
  }, [linkableNamespace, selectedCommission?.id, selectedCommission?.link_id]);

  const handleToggleEntitySectionLink = useCallback(async (targetNamespace: LinkableNamespace, checked: boolean) => {
    if (!selectedEntity || !linkableNamespace) return;
    const busyKey = `entity:${targetNamespace}`;
    setSectionLinkBusyKey(busyKey);
    try {
      if (checked) {
        // Offers the matching row of that section, if there is one; null: the user backed out.
        if (!(await attachEntityToSection("client", linkableNamespace, selectedEntity.id, targetNamespace))) return;
      } else {
        await detachSectionLink("entity", "client", linkableNamespace, selectedEntity.id, targetNamespace);
      }
      const result = await getSectionLinkStatus("entity", "client", linkableNamespace, selectedEntity.id);
      setEntityLinkedNamespaces(result.linkedNamespaces);
      await fetchData();
    } catch (error) {
      console.error("Error toggling client section link:", error);
      alert("Změnu propojení se nepodařilo provést.");
    } finally {
      setSectionLinkBusyKey(null);
    }
  }, [selectedEntity, linkableNamespace, fetchData]);

  const handleToggleCommissionSectionLink = useCallback(async (targetNamespace: LinkableNamespace, checked: boolean) => {
    if (!selectedCommission || !linkableNamespace) return;
    const busyKey = `commission:${targetNamespace}`;
    setSectionLinkBusyKey(busyKey);
    try {
      if (checked) {
        await attachSectionLink("commission", "client", linkableNamespace, selectedCommission.id, targetNamespace);
      } else {
        await detachSectionLink("commission", "client", linkableNamespace, selectedCommission.id, targetNamespace);
      }
      const result = await getSectionLinkStatus("commission", "client", linkableNamespace, selectedCommission.id);
      setCommissionLinkedNamespaces(result.linkedNamespaces);
      await fetchData();
    } catch (error) {
      console.error("Error toggling client commission section link:", error);
      alert("Změnu propojení se nepodařilo provést.");
    } finally {
      setSectionLinkBusyKey(null);
    }
  }, [selectedCommission, linkableNamespace, fetchData]);

  const entitySectionLinkToggles = useMemo<SectionLinkToggle[]>(() => {
    if (!linkableNamespace || !selectedEntity) return [];
    return otherLinkableNamespaces(linkableNamespace).map((ns) => ({
      key: ns,
      label: `Zobrazit i v sekci ${linkableNamespaceLabel(ns)}`,
      checked: entityLinkedNamespaces.includes(ns),
      busy: sectionLinkBusyKey === `entity:${ns}`,
      onChange: (checked: boolean) => handleToggleEntitySectionLink(ns, checked),
    }));
  }, [linkableNamespace, selectedEntity, entityLinkedNamespaces, sectionLinkBusyKey, handleToggleEntitySectionLink]);

  const dealLink = useDealLink({
    ownType: "client",
    linkableNamespace,
    selectedCommissionId: selectedCommission?.id ?? null,
    selectedCommissionDealId: selectedCommission?.deal_id ?? null,
    onChanged: fetchData,
  });

  // Every commission the subject takes part in, in all three roles — the panel
  // can only edit this section's own record, so the other roles' rows link out
  // to the section that owns them.
  const subjectRoles = useSubjectRoles({
    ownType: "client",
    linkableNamespace,
    selectedEntityId,
    status,
    linkedCommissions,
    selectedCommissionId,
    onSelectCommission: setSelectedCommissionId,
    untitledLabel: "Bez názvu zakázky",
    formatAssigned: (assignedUserIds, fallback) => formatAssignedUsernames(assignedUserIds, assignableUsers, fallback) ?? "",
    readOnly,
    onChanged: fetchData,
  });

  const commissionSectionLinkToggles = useMemo<SectionLinkToggle[]>(() => {
    if (!linkableNamespace || !selectedCommission) return [];
    return otherLinkableNamespaces(linkableNamespace).map((ns) => ({
      key: ns,
      label: `Zobrazit i v sekci ${linkableNamespaceLabel(ns)}`,
      checked: commissionLinkedNamespaces.includes(ns),
      busy: sectionLinkBusyKey === `commission:${ns}`,
      onChange: (checked: boolean) => handleToggleCommissionSectionLink(ns, checked),
    }));
  }, [linkableNamespace, selectedCommission, commissionLinkedNamespaces, sectionLinkBusyKey, handleToggleCommissionSectionLink]);

  const createSectionLinkOptions = useMemo<OtherSectionOption[]>(() => {
    if (!linkableNamespace) return [];
    return otherLinkableNamespaces(linkableNamespace).map((ns) => ({
      key: ns,
      label: `Vytvořit i v sekci ${linkableNamespaceLabel(ns)}`,
      checked: linkTargetNamespaces.includes(ns),
      onChange: (checked: boolean) => toggleLinkTargetNamespace(ns, checked),
    }));
  }, [linkableNamespace, linkTargetNamespaces, toggleLinkTargetNamespace]);

  // "Vytvořit i jako Partnera / Tipaře" — also create this subject as the other
  // two types at the same time.
  const createOtherTypeOptions = useMemo<OtherSectionOption[]>(() => (
    CLIENT_OTHER_TYPES.map((type) => ({
      key: `type:${type}`,
      label: `Vytvořit i jako ${SUBJECT_TYPE_AS_LABEL[type]}`,
      checked: createAlsoTypes.includes(type),
      onChange: (checked: boolean) => toggleCreateAlsoType(type, checked),
    }))
  ), [createAlsoTypes, toggleCreateAlsoType]);

  const createOtherOptions = useMemo<OtherSectionOption[]>(
    () => [...createSectionLinkOptions, ...createOtherTypeOptions],
    [createSectionLinkOptions, createOtherTypeOptions]
  );

  // Profile-panel equivalent of "Vytvořit i jako Partnera / Tipaře" — same two
  // options as the create modal, available after the subject already exists.
  // Profile-panel equivalent of "Vytvořit i jako ..." — the same checkboxes the
  // create modal offers, driven by the subject's role tables: ticked once the
  // subject has a record in that role, and ticking one creates it (linked, so
  // its zakázky show up in this very panel).
  const entityTypeCopyToggles = useMemo<SectionLinkToggle[]>(() => {
    if (!selectedEntity) return [];
    return CLIENT_OTHER_TYPES.map((type) => {
      const table = subjectRoles?.tables.find((entry) => entry.role === type);
      return {
        key: `type:${type}`,
        label: `Vytvořit i jako ${SUBJECT_TYPE_AS_LABEL[type]}`,
        checked: (table?.identities.length ?? 0) > 0,
        busy: table?.busy ?? false,
        // `onCreate` is only offered while the role is still empty, so a ticked
        // box cannot spawn a second record for the same role.
        onChange: (checked: boolean) => {
          if (checked) table?.onCreate?.();
        },
      };
    });
  }, [selectedEntity, subjectRoles]);

  const entityProfileToggles = useMemo<SectionLinkToggle[]>(
    () => [...entitySectionLinkToggles, ...entityTypeCopyToggles],
    [entitySectionLinkToggles, entityTypeCopyToggles]
  );

  const updateProjectClusterStatus = useCallback(async (row: ClientGridRow, nextStatus: string) => {
    const entityId = row.entity?.id ?? row.client_entity_id ?? null;
    if (entityId === null) {
      return;
    }

    const linkedCommissions = commissions.filter((commission) => commission.client_entity_id === entityId);
    const entityRequest = nextStatus === "accepted"
      ? apiPost(`${entityApiBase}/${entityId}/restore`)
      : nextStatus === "archived"
        ? apiPost(`${entityApiBase}/${entityId}/archive`)
        : apiPut(`${entityApiBase}/${entityId}`, { status: nextStatus });

    await entityRequest;
    await Promise.all(
      linkedCommissions.map((commission) =>
        nextStatus === "accepted"
          ? apiPost(`${commissionApiBase}/${commission.id}/restore`)
          : nextStatus === "archived"
            ? apiPost(`${commissionApiBase}/${commission.id}/archive`)
            : apiPut(`${commissionApiBase}/${commission.id}`, { status: nextStatus })
      )
    );

    if (selectedEntityId === entityId) {
      closeProfile();
    }

    await fetchData();
  }, [closeProfile, commissionApiBase, commissions, entityApiBase, fetchData, selectedEntityId]);

  const updateProjectClusterWorkflowState = useCallback(async (row: ClientGridRow, nextState: string) => {
    const entityId = row.entity?.id ?? row.client_entity_id ?? null;
    if (entityId === null) {
      return;
    }

    const linkedCommissions = commissions.filter((commission) => commission.client_entity_id === entityId);
    if (linkedCommissions.length === 0) {
      return;
    }

    const normalizedState = getNormalizedWorkflowStatus(nextState);
    await Promise.all(
      linkedCommissions.map((commission) =>
        apiPut(`${commissionApiBase}/${commission.id}`, { state: normalizedState })
      )
    );

    await fetchData();
  }, [commissionApiBase, commissions, fetchData]);

  // ==========================================================================
  // ROW ACTIONS
  // ==========================================================================

  const handleApprove = useCallback(async (id: number) => {
    try {
      const row = gridData.find((item) => item.id === id);
      if (!row) return;
      if (row.entityOnly && row.entity) await apiPost(`${entityApiBase}/${row.entity.id}/approve`);
      else await apiPost(`${commissionApiBase}/${id}/approve`);
      fetchData();
    } catch (error) {
      console.error("Error approving commission:", error);
      alert("Chyba při schvalování zakázky");
    }
  }, [commissionApiBase, entityApiBase, fetchData, gridData]);

  const handleRestore = useCallback(async (id: number) => {
    try {
      const row = gridData.find((item) => item.id === id);
      if (!row) return;
      if (systemNamespace === "projects" && row.entity) {
        await updateProjectClusterStatus(row, "accepted");
        return;
      }
      if (row.entityOnly && row.entity) await apiPost(`${entityApiBase}/${row.entity.id}/restore`);
      else await apiPost(`${commissionApiBase}/${id}/restore`);
      fetchData();
    } catch (error) {
      console.error("Error restoring commission:", error);
      alert("Chyba při obnovování zakázky");
    }
  }, [commissionApiBase, entityApiBase, fetchData, gridData, systemNamespace, updateProjectClusterStatus]);

  const archiveOrDeleteSingleCommission = useCallback(async (commissionId: number) => {
    const commission = commissions.find(c => c.id === commissionId);
    if (!commission) return;

    const isArchived = commission.status === "archived";
    const isPending = commission.status === "pending";
    const label = commission.position || commission.commission_id || `#${commission.id}`;

    let confirmMessage: string;
    if (isArchived) {
      confirmMessage = `Opravdu chcete TRVALE SMAZAT tuto zakázku z databáze?\n\nZakázka: ${label}\n\nTato akce je NEzvratná!`;
    } else if (isPending) {
      confirmMessage = `Opravdu chcete zamítnout tuto zakázku?\n\nZakázka: ${label}`;
    } else {
      confirmMessage = `Opravdu chcete přesunout tuto zakázku do archivu?\n\nZakázka: ${label}`;
    }

    if (!confirm(confirmMessage)) return;

    try {
      if (isArchived || isPending) {
        await apiDelete(`${commissionApiBase}/${commissionId}`);
      } else {
        await apiPost(`${commissionApiBase}/${commissionId}/archive`);
      }
      fetchData();
    } catch (error) {
      console.error("Error archiving commission:", error);
      alert("Chyba při provádění akce");
    }
  }, [commissionApiBase, commissions, fetchData]);

  const handleDelete = useCallback(async (id: number, options: { commissionOnly?: boolean } = {}) => {
    // Profile-panel "Odebrat zakázku" path: archive only the selected commission,
    // never the whole subject cluster.
    if (options.commissionOnly) {
      await archiveOrDeleteSingleCommission(id);
      return;
    }

    if (viewMode === "active") {
      const commission = commissions.find(c => c.id === id);
      // Prefer direct id match (works for both subject rows and commission rows in the grid).
      // Fall back to entity-based lookup for legacy callers passing a commission id.
      const row = gridData.find(r => r.id === id) ?? (commission ? gridData.find(r => r.entity?.id === commission.client_entity_id && r.subjectRow) : null);
      const entityId = row?.entity?.id ?? null;
      if (!row || entityId === null) return;

      // Commission row in active grid: delete only that commission.
      if (!row.subjectRow && !row.entityOnly) {
        const label = commission?.position || commission?.commission_id || `#${id}`;
        if (!confirm(`Opravdu chcete TRVALE SMAZAT tuto zakázku z databáze?\n\nZakázka: ${label}\n\nTato akce je NEzvratná!`)) return;
        try {
          await apiDelete(`${commissionApiBase}/${id}`);
          fetchData();
        } catch (error) {
          console.error("Error deleting commission:", error);
          alert("Chyba při mazání zakázky");
        }
        return;
      }

      const linkedCount = row.commission_count ?? 0;
      const label = row.name || row.company || row.entity_id;
      const confirmMessage = linkedCount > 0
        ? `Opravdu chcete TRVALE SMAZAT tohoto klienta a všech ${linkedCount} navázaných zakázek?\n\nKlient: ${label}\nID: ${row.entity_id}\n\nTato akce je NEzvratná!`
        : `Opravdu chcete TRVALE SMAZAT tohoto klienta?\n\nKlient: ${label}\nID: ${row.entity_id}\n\nTato akce je NEzvratná!`;

      if (!confirm(confirmMessage)) return;

      try {
        await apiDelete(`${entityApiBase}/${entityId}`);
        if (selectedEntityId === entityId) {
          closeProfile();
        }
        fetchData();
      } catch (error) {
        console.error("Error deleting client entity:", error);
        alert("Chyba při mazání klienta");
      }
      return;
    }

    const commission = commissions.find(c => c.id === id);
    const row = gridData.find(r => r.id === id);
    // Subject row or entity-only row in non-active view: entity-level operation.
    if (row?.entity && (row.subjectRow || row.entityOnly)) {
      const isArchivedEntity = row.status === "archived";
      const linkedCount = row.commission_count ?? 0;
      const subjectLabel = row.name || row.company || row.entity_id;
      let confirmMessage: string;
      if (isArchivedEntity) {
        confirmMessage = linkedCount > 0
          ? `Opravdu chcete TRVALE SMAZAT tohoto klienta a všech ${linkedCount} navázaných zakázek?\n\nKlient: ${subjectLabel}\nID: ${row.entity_id}\n\nTato akce je NEzvratná!`
          : `Opravdu chcete TRVALE SMAZAT tohoto klienta z databáze?\n\nKlient: ${subjectLabel}\nID: ${row.entity_id}\n\nTato akce je NEzvratná!`;
      } else {
        confirmMessage = linkedCount > 0
          ? `Opravdu chcete zamítnout tohoto klienta a všech ${linkedCount} navázaných zakázek?\n\nKlient: ${subjectLabel}\nID: ${row.entity_id}`
          : `Opravdu chcete zamítnout tohoto klienta?\n\nKlient: ${subjectLabel}\nID: ${row.entity_id}`;
      }

      if (!confirm(confirmMessage)) return;

      try {
        await apiDelete(`${entityApiBase}/${row.entity.id}`);
        if (selectedEntityId === row.entity.id) {
          closeProfile();
        }
        fetchData();
      } catch (error) {
        console.error("Error deleting client entity:", error);
        alert("Chyba při provádění akce");
      }
      return;
    }
    const isArchived = commission?.status === "archived";
    const isPending = commission?.status === "pending";

    let confirmMessage = "";
    if (isArchived) {
      confirmMessage = `Opravdu chcete TRVALE SMAZAT tuto zakázku z databáze?\n\nZakázka: ${commission?.position || "N/A"}\nKlient: ${row?.name || row?.company || "N/A"}\n\nTato akce je NEzvratná!`;
    } else if (isPending) {
      confirmMessage = `Opravdu chcete zamítnout tuto zakázku?\n\nZakázka: ${commission?.position || "N/A"}\nKlient: ${row?.name || row?.company || "N/A"}`;
    } else {
      confirmMessage = `Opravdu chcete přesunout tuto zakázku do archivu?\n\nZakázka: ${commission?.position || "N/A"}\nKlient: ${row?.name || row?.company || "N/A"}`;
    }

    if (!confirm(confirmMessage)) return;

    try {
      if (isArchived || isPending) {
        await apiDelete(`${commissionApiBase}/${id}`);
      } else {
        await apiPost(`${commissionApiBase}/${id}/archive`);
      }
      fetchData();
    } catch (error) {
      console.error("Error performing action:", error);
      alert("Chyba při provádění akce");
    }
  }, [archiveOrDeleteSingleCommission, closeProfile, commissionApiBase, commissions, entityApiBase, fetchData, gridData, selectedEntityId, viewMode]);

  const handleArchive = useCallback(async (id: number) => {
    const commission = commissions.find(c => c.id === id);
    const row = gridData.find(r => r.id === id) ?? (commission ? gridData.find(r => r.entity?.id === commission.client_entity_id && r.subjectRow) : null);
    const entityId = row?.entity?.id ?? null;
    if (!row || entityId === null) return;

    // Commission row: archive only that commission.
    if (!row.subjectRow && !row.entityOnly) {
      const label = commission?.position || commission?.commission_id || `#${id}`;
      if (!confirm(`Opravdu chcete přesunout tuto zakázku do archivu?\n\nZakázka: ${label}`)) return;
      try {
        await apiPost(`${commissionApiBase}/${id}/archive`);
        fetchData();
      } catch (error) {
        console.error("Error archiving commission:", error);
        alert("Chyba při archivaci zakázky");
      }
      return;
    }

    const linkedCount = row.commission_count ?? 0;
    const label = row.name || row.company || row.entity_id;
    const confirmMessage = linkedCount > 0
      ? `Opravdu chcete přesunout tohoto klienta a všech ${linkedCount} navázaných zakázek do archivu?\n\nKlient: ${label}\nID: ${row.entity_id}`
      : `Opravdu chcete přesunout tohoto klienta do archivu?\n\nKlient: ${label}\nID: ${row.entity_id}`;

    if (!confirm(confirmMessage)) return;

    try {
      await updateProjectClusterStatus(row, "archived");
    } catch (error) {
      console.error("Error archiving client entity:", error);
      alert("Chyba při archivaci klienta");
    }
  }, [commissionApiBase, commissions, fetchData, gridData, updateProjectClusterStatus]);

  // Binds the "Vytvořit i jako ..." copies to the subject they were copied from,
  // so all three roles' zakázky show up in one profile panel. A failure here
  // leaves the copies standing as independent records rather than rolling back.
  const linkCreatedSubjects = useCallback(async (
    entityInternalId: number | null,
    created: Array<{ type: SubjectType; entityInternalId: number }>
  ) => {
    if (!linkableNamespace || entityInternalId === null || created.length === 0) return;
    for (const copy of created) {
      try {
        await attachSubjectIdentity(
          { namespace: linkableNamespace, type: "client", entityId: entityInternalId, status },
          copy.type,
          linkableNamespace,
          copy.entityInternalId
        );
      } catch (error) {
        console.error(`Error linking created ${copy.type} to the subject:`, error);
      }
    }
  }, [linkableNamespace, status]);

  const handleCreateWithCommission = useCallback(async () => {
    setIsCreating(true);
    try {
      const entityPayload = {
        status,
        first_name: emptyToNull(createDraft.entity.name),
        company_name: emptyToNull(createDraft.entity.company),
        field: emptyToNull(createDraft.entity.field),
        field_specialization: emptyToNull(createDraft.entity.field_specialization),
        company_structure: emptyToNull(createDraft.entity.company_structure),
        region_structure: emptyToNull(createDraft.entity.region_structure),
        service: emptyToNull(createDraft.entity.service),
        budget: emptyToNull(createDraft.entity.budget),
        phone: emptyToNull(createDraft.entity.mobile),
        email: emptyToNull(createDraft.entity.email),
        website: emptyToNull(createDraft.entity.website),
        tier: emptyToNull(createDraft.entity.tier),
        ico: icoOrNull(createDraft.entity.ico),
        location_geo: emptyToNull(createDraft.entity.location_geo),
        region: emptyToNull(createDraft.entity.region),
        location: emptyToNull(createDraft.entity.location),
        info: emptyToNull(createDraft.entity.info),
        assigned_user_ids: fromAssignmentDraftValue(createDraft.entity.assigned_user_ids)
      };
      const commissionPayload = {
        position: emptyToNull(createDraft.commission.position),
        service_position: emptyToNull(createDraft.commission.service_position),
        assigned_user_ids: fromAssignmentDraftValue(createDraft.commission.assigned_user_ids),
        budget: emptyToNull(createDraft.commission.budget),
        commission_value: emptyToNull(createDraft.commission.commission_value),
        priority: emptyToNull(createDraft.commission.priority),
        state: emptyToNull(createDraft.commission.state),
        deadline: emptyToNull(createDraft.commission.deadline),
        notes: emptyToNull(createDraft.commission.notes),
        status
      };

      const response = await apiPost<{ entity: ClientEntity; commission: ClientCommission }>(`${entityApiBase}/with-commission`, {
        entity: entityPayload,
        commission: commissionPayload
      });

      if (response?.entity?.id) {
        await uploadCreateDocuments(response.entity.id);
      }

      if (linkTargetNamespaces.length > 0 && linkableNamespace && response?.entity?.id) {
        for (const targetNamespace of linkTargetNamespaces) {
          try {
            if (!(await attachEntityToSection("client", linkableNamespace, response.entity.id, targetNamespace))) continue;
            if (response.commission?.id) {
              await attachSectionLink("commission", "client", linkableNamespace, response.commission.id, targetNamespace);
            }
          } catch (linkError) {
            console.error("Error linking client to other section:", linkError);
            alert(`Klient byl vytvořen, ale propojení do sekce ${linkableNamespaceLabel(targetNamespace)} se nezdařilo.`);
          }
        }
      }

      if (createAlsoTypes.length > 0) {
        const crossType = await createSubjectInOtherTypes({ targets: createAlsoTypes, systemNamespace, entityPayload, commissionPayload });
        if (crossType.failed.length > 0) {
          alert(`Klient byl vytvořen, ale nepodařilo se vytvořit jako: ${crossType.failed.map((type) => SUBJECT_TYPE_LABEL[type]).join(", ")}.`);
        }
        // The copies are the SAME subject in another role, so bind them to the
        // primary record — that is what puts their zakázky in its profile panel.
        await linkCreatedSubjects(response?.entity?.id ?? null, crossType.created);
      }

      setCreateModalOpen(false);
      setIncludeCommission(false);
      setLinkTargetNamespaces([]);
      setCreateAlsoTypes([]);
      setCreateFiles([]);
      setCreateDraft(createDefaultClientDraft());
      await fetchData();

      if (response?.entity && response?.commission) {
        setSelectedEntityId(response.entity.id);
        setSelectedCommissionId(response.commission.id);
      }
    } catch (error) {
      console.error("Error adding client:", error);
      alert("Chyba při vytváření klienta");
    } finally {
      setIsCreating(false);
    }
  }, [createAlsoTypes, createDraft, linkCreatedSubjects, fetchData, linkTargetNamespaces, linkableNamespace, status, systemNamespace, uploadCreateDocuments]);

  const handleCreateEntityOnly = useCallback(async () => {
    setIsCreating(true);
    try {
      const entityPayload = {
        status,
        first_name: emptyToNull(createDraft.entity.name),
        company_name: emptyToNull(createDraft.entity.company),
        field: emptyToNull(createDraft.entity.field),
        field_specialization: emptyToNull(createDraft.entity.field_specialization),
        company_structure: emptyToNull(createDraft.entity.company_structure),
        region_structure: emptyToNull(createDraft.entity.region_structure),
        service: emptyToNull(createDraft.entity.service),
        budget: emptyToNull(createDraft.entity.budget),
        phone: emptyToNull(createDraft.entity.mobile),
        email: emptyToNull(createDraft.entity.email),
        website: emptyToNull(createDraft.entity.website),
        tier: emptyToNull(createDraft.entity.tier),
        ico: icoOrNull(createDraft.entity.ico),
        location_geo: emptyToNull(createDraft.entity.location_geo),
        region: emptyToNull(createDraft.entity.region),
        location: emptyToNull(createDraft.entity.location),
        info: emptyToNull(createDraft.entity.info),
        assigned_user_ids: fromAssignmentDraftValue(createDraft.entity.assigned_user_ids)
      };

      const entity = await apiPost<ClientEntityApi>(entityApiBase, entityPayload);

      if (entity?.id) {
        await uploadCreateDocuments(entity.id);
      }

      if (linkTargetNamespaces.length > 0 && linkableNamespace && entity?.id) {
        for (const targetNamespace of linkTargetNamespaces) {
          try {
            if (!(await attachEntityToSection("client", linkableNamespace, entity.id, targetNamespace))) continue;
          } catch (linkError) {
            console.error("Error linking client to other section:", linkError);
            alert(`Klient byl vytvořen, ale propojení do sekce ${linkableNamespaceLabel(targetNamespace)} se nezdařilo.`);
          }
        }
      }

      if (createAlsoTypes.length > 0) {
        const crossType = await createSubjectInOtherTypes({ targets: createAlsoTypes, systemNamespace, entityPayload });
        if (crossType.failed.length > 0) {
          alert(`Klient byl vytvořen, ale nepodařilo se vytvořit jako: ${crossType.failed.map((type) => SUBJECT_TYPE_LABEL[type]).join(", ")}.`);
        }
        // The copies are the SAME subject in another role, so bind them to the
        // primary record — that is what puts their zakázky in its profile panel.
        await linkCreatedSubjects(entity?.id ?? null, crossType.created);
      }

      setCreateModalOpen(false);
      setIncludeCommission(false);
      setLinkTargetNamespaces([]);
      setCreateAlsoTypes([]);
      setCreateFiles([]);
      setCreateDraft(createDefaultClientDraft());
      await fetchData();

      if (entity?.id) {
        setSelectedEntityId(entity.id);
        setSelectedCommissionId(null);
      }
    } catch (error) {
      console.error('Error creating client entity:', error);
      alert('Chyba při vytváření klienta');
    } finally {
      setIsCreating(false);
    }
  }, [createAlsoTypes, createDraft, linkCreatedSubjects, entityApiBase, fetchData, linkTargetNamespaces, linkableNamespace, status, systemNamespace, uploadCreateDocuments]);

  const handleCreate = useCallback(async () => {
    // An IČO that cannot exist is not saved; say why instead.
    const icoCheck = checkIco(createDraft.entity.ico);
    if (!icoCheck.ok) {
      alert(icoCheck.error);
      return;
    }
    if (includeCommission) {
      await handleCreateWithCommission();
      return;
    }
    await handleCreateEntityOnly();
  }, [createDraft.entity.ico, handleCreateEntityOnly, handleCreateWithCommission, includeCommission]);

  const handleDuplicateEntityCommission = useCallback(() => {
    if (!selectedEntity || !selectedCommission) return;
    closeProfile();
    openCreateModal({
      entity: {
        name: selectedEntity.name ?? "",
        company: selectedEntity.company ?? "",
        field: selectedEntity.field ?? "",
        field_specialization: selectedEntity.field_specialization ?? "",
        company_structure: selectedEntity.company_structure ?? "",
        region_structure: selectedEntity.region_structure ?? "",
        service: selectedEntity.service ?? "",
        budget: selectedEntity.budget ?? "",
        mobile: selectedEntity.mobile ?? "",
        email: selectedEntity.email ?? "",
        website: selectedEntity.website ?? "",
        tier: selectedEntity.tier ?? "",
        ico: selectedEntity.ico ?? "",
        location_geo: selectedEntity.location_geo ?? "",
        region: selectedEntity.region ?? "",
        location: selectedEntity.location ?? "",
        info: selectedEntity.info ?? "",
        assigned_user_ids: toAssignmentDraftValue(selectedEntity.assigned_user_ids)
      },
      commission: {
        position: selectedCommission.position ?? "",
        service_position: selectedCommission.service_position ?? "",
        assigned_user_ids: toAssignmentDraftValue(selectedCommission.assigned_user_ids),
        budget: selectedCommission.budget ?? "",
        project_name: selectedCommission.project_name ?? "",
        commission_value: selectedCommission.commission_value ?? "",
        priority: selectedCommission.priority ?? "",
        state: selectedCommission.state ?? "",
        deadline: selectedCommission.deadline ?? "",
        notes: selectedCommission.notes ?? ""
      }
    });
  }, [closeProfile, openCreateModal, selectedCommission, selectedEntity]);

  const handleDuplicateCommission = useCallback(async () => {
    if (!selectedEntity || !selectedCommission) return;

    try {
      const response = await apiPost<{ id: number }>(commissionApiBase, {
        entity_id: selectedEntity.id,
        position: selectedCommission.position,
        service_position: selectedCommission.service_position,
        assigned_user_ids: selectedCommission.assigned_user_ids ?? [],
        budget: selectedCommission.budget,
        commission_value: selectedCommission.commission_value,
        priority: selectedCommission.priority,
        state: selectedCommission.state,
        deadline: selectedCommission.deadline,
        notes: selectedCommission.notes,
        status: selectedCommission.status
      });

      await fetchData();

      if (response?.id) {
        setSelectedEntityId(selectedEntity.id);
        setSelectedCommissionId(response.id);
      }
    } catch (error) {
      console.error("Error duplicating client commission:", error);
      alert("Chyba při duplikaci zakázky");
    }
  }, [commissionApiBase, fetchData, selectedCommission, selectedEntity]);

  const handleCreateFirstCommission = useCallback(async () => {
    if (!selectedEntity) return;

    try {
        const response = await apiPost<{ id: number }>(commissionApiBase, {
        entity_id: selectedEntity.id,
        status,
        position: null,
        budget: null,
        commission_value: null,
        assigned_user_ids: []
      });

      await fetchData();

      if (response?.id) {
        setSelectedCommissionId(response.id);
      }
    } catch (error) {
      console.error('Error creating first client commission:', error);
      alert('Chyba při vytváření první zakázky');
    }
  }, [commissionApiBase, fetchData, selectedEntity, status]);

  // ==========================================================================
  // GRID CONTEXT
  // ==========================================================================

  const gridContext = useMemo(() => ({
    openProfile: openProfileFromClick,
    rowActions: {
      viewMode,
      entityAccusative: viewMode === "active" ? "klienta" : "zakázku",
      entityOnlyAccusative: "klienta",
      onApprove: handleApprove,
      onRestore: handleRestore,
      onDelete: handleDelete,
      onArchive: handleArchive
    }
  }), [openProfileFromClick, viewMode, handleApprove, handleRestore, handleDelete, handleArchive]);

  const onStatusCellClicked = useCallback((params: any) => {
    const field = params.colDef?.field as string | undefined;
    const isApprovalStatusCell = field === "status" && Boolean(projectStatusOptions?.length);
    const isWorkflowStatusCell = field === "state";

    if (!isApprovalStatusCell && !isWorkflowStatusCell) {
      return;
    }

    const rowIndex = params.node?.rowIndex;
    const colId = params.column?.getId?.() ?? params.column?.getColId?.();
    if (rowIndex == null || colId == null) {
      return;
    }

    const isAlreadyEditing = params.api.getEditingCells().some((cell: any) => {
      const cellColId = cell.column?.getId?.() ?? cell.column?.getColId?.();
      return cell.rowIndex === rowIndex && cellColId === colId;
    });

    if (!isAlreadyEditing) {
      params.api.startEditingCell({ rowIndex, colKey: colId });
    }
  }, [projectStatusOptions]);

  // ==========================================================================
  // CELL VALUE CHANGED
  // ==========================================================================

  const onCellValueChanged = useCallback(async (params: any) => {
    try {
      const row = params.data as ClientGridRow;
      const field = params.colDef.field as string | undefined;
      const newValue = params.newValue;

      if (!field) return;

      if (field === "status" && typeof newValue === "string" && projectStatusOptions?.includes(newValue)) {
        // A subject row stands for the subject and all its zakázky, so approving
        // or archiving it moves the whole cluster — the same thing the row's
        // archive/restore buttons do.
        if (sectionKind === "subjects") {
          if (row.entity) await updateProjectClusterStatus(row, newValue);
          return;
        }

        if (row.entityOnly) {
          if (row.entity) await handleUpdateEntity(row.entity.id, { status: newValue });
          return;
        }

        await handleUpdateCommission(row.id, { status: newValue });
        return;
      }

      // Přiřazení: the subject grids show (and edit) the subject's own assigned
      // users, the zakázky grids the commission's — matching which record the
      // profile panel shows the same field on.
      if (field === "assigned_user_ids") {
        const assignedUserIds = fromAssignmentDraftValue(newValue);

        if (sectionKind === "subjects" || row.entityOnly) {
          if (row.entity) await handleUpdateEntity(row.entity.id, { assigned_user_ids: assignedUserIds });
          return;
        }

        await handleUpdateCommission(row.id, { assigned_user_ids: assignedUserIds });
        return;
      }

      if (field === "state" && typeof newValue === "string") {
        const normalizedState = getNormalizedWorkflowStatus(newValue);

        if (systemNamespace === "projects" && viewMode === "active" && row.entity) {
          await updateProjectClusterWorkflowState(row, normalizedState);
          return;
        }

        if (!row.entityOnly) {
          const targetCommissionId = sectionKind === "subjects" && viewMode === "active"
            ? (row.primaryCommissionId ?? null)
            : row.id;

          if (targetCommissionId !== null) {
            await handleUpdateCommission(targetCommissionId, { state: normalizedState });
          } else {
            await createCommissionForRow(row, { state: normalizedState });
          }
          return;
        }

        return;
      }


      // Kraj is an entity-only attribute — always route to the subject, never a commission.
      if (field === "region") {
        if (row.entity) await handleUpdateEntity(row.entity.id, { region: newValue });
        return;
      }

      // IČO: only a valid number is saved (spaces dropped, leading zeros added).
      if (field === "ico") {
        const icoCheck = checkIco(typeof newValue === "string" ? newValue : "");
        if (!icoCheck.ok) {
          alert(icoCheck.error);
          fetchData();
          return;
        }
        if (row.entity) await handleUpdateEntity(row.entity.id, { ico: icoCheck.value });
        return;
      }

      const entityFields = ['name', 'company', 'field', 'field_specialization', 'tier', 'location', 'mobile', 'email'];

      if (entityFields.includes(field) && row.entity) {
        await handleUpdateEntity(row.entity.id, { [field]: newValue });
      } else if (!row.entityOnly) {
        const targetCommissionId = sectionKind === "subjects" && viewMode === "active"
          ? (row.primaryCommissionId ?? null)
          : row.id;

        if (targetCommissionId !== null) {
          await handleUpdateCommission(targetCommissionId, { [field]: newValue });
        } else {
          await createCommissionForRow(row, { [field]: newValue });
        }
      }
    } catch (error) {
      console.error("Error updating:", error);
      alert("Chyba při aktualizaci");
      fetchData();
    }
  }, [createCommissionForRow, fetchData, handleUpdateCommission, handleUpdateEntity, projectStatusOptions, sectionKind, systemNamespace, updateProjectClusterStatus, updateProjectClusterWorkflowState, viewMode]);

  // ==========================================================================
  // ADD NEW CLIENT + COMMISSION
  // ==========================================================================

  const handleAdd = useCallback(async () => {
    openCreateModal();
  }, [openCreateModal]);

  // ==========================================================================
  // EFFECTS
  // ==========================================================================

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const refreshSilently = useCallback(() => {
    void fetchData({ silent: true });
  }, [fetchData]);

  // Keep the table in step with the server on its own: a change made in the
  // profile panel, in another section, another tab or by another user shows up
  // without anyone reloading the page or re-saving the record. Held off while
  // something is mid-edit so nothing is replaced under the user.
  useAutoRefresh(refreshSilently, {
    enabled: isActive,
    canRefresh: () => !createModalOpen
      && !isCreating
      && (gridRef.current?.api?.getEditingCells?.().length ?? 0) === 0,
  });

  useEffect(() => {
    if (isActive) {
      onRegisterAddHandler(handleAdd);
      onLoadingChange(isLoading);
    }
    return () => {
      if (isActive) {
        onLoadingChange(false);
      }
    };
  }, [handleAdd, isActive, isLoading, onLoadingChange, onRegisterAddHandler]);

  useEffect(() => {
    if (selectedEntityId !== null) {
      const exists = entities.some(e => e.id === selectedEntityId);
      if (!exists) {
        closeProfile();
      }
    }
  }, [closeProfile, entities, selectedEntityId]);

  useEffect(() => {
    if (selectedCommissionId !== null && !commissions.some(c => c.id === selectedCommissionId)) {
      setSelectedCommissionId(null);
    }
  }, [commissions, selectedCommissionId]);

  useEffect(() => {
    if (fieldEditor && !fieldEditorEntity) {
      setFieldEditor(null);
    }
  }, [fieldEditor, fieldEditorEntity]);

  // ==========================================================================
  // COLUMN DEFINITIONS
  // ==========================================================================

  const columnDefs = useMemo<ColDef<ClientGridRow>[]>(() => {
    const cols: ColDef<ClientGridRow>[] = [];
    const showApprovalStatusColumn = systemNamespace === "projects";
    // Editable straight from the table, not only from the profile panel.
    const approvalStatusEditable = Boolean(projectStatusOptions?.length) && !readOnly;
    const approvalStatusCol: ColDef<ClientGridRow> = {
      field: "status",
      headerName: "Schválení",
      filter: true,
      editable: approvalStatusEditable,
      flex: 1,
      minWidth: 130,
      comparator: (left, right) => compareApprovalStatuses(left, right),
      cellRenderer: ApprovalStatusCellRenderer,
      ...(approvalStatusEditable
        ? {
            cellEditor: OptionSelectEditor,
            cellEditorPopup: true,
            cellEditorParams: {
              values: projectStatusOptions,
              labelMap: APPROVAL_STATUS_LABEL_MAP,
              colorMap: APPROVAL_STATUS_COLOR_MAP,
            },
            onCellClicked: onStatusCellClicked,
          }
        : {}),
    };
    const assignedUsersColumn: ColDef<ClientGridRow> = {
      field: "assigned_user_ids",
      headerName: "Přiřazení",
      editable: !readOnly,
      sortable: false,
      filter: true,
      minWidth: 128,
      maxWidth: 148,
      cellRenderer: AssignedUsersCellRenderer,
      cellRendererParams: {
        users: assignableUsers,
        maxVisible: 3
      },
      cellEditor: AssignedUsersEditor,
      cellEditorPopup: true,
      cellEditorParams: { users: assignableUsers },
      filterValueGetter: (params) => formatAssignedUsernames(params.data?.assigned_user_ids, assignableUsers, params.data?.assigned_to) ?? "",
      tooltipValueGetter: (params) => formatAssignedUsernames(params.data?.assigned_user_ids, assignableUsers, params.data?.assigned_to) ?? ""
    };
    // Úroveň — a subject-level grade, so it always writes to the entity.
    // IČO — the subject's company number; checked before it is saved.
    const icoColumn: ColDef<ClientGridRow> = {
      field: "ico",
      headerName: "IČO",
      filter: true,
      editable: true,
      flex: 0.7,
      minWidth: 100,
      valueGetter: makeEntityValueGetter("ico"),
    };
    const tierColumn: ColDef<ClientGridRow> = {
      field: "tier",
      headerName: "Úroveň",
      filter: true,
      editable: true,
      flex: 0.8,
      minWidth: 110,
      valueGetter: makeEntityValueGetter("tier"),
      comparator: (left, right) => compareTiers(left as string, right as string),
      cellRenderer: TierCellRenderer,
      cellEditor: OptionSelectEditor,
      cellEditorPopup: true,
      cellEditorParams: { values: TIER_EDITOR_VALUES, colorMap: TIER_COLOR_MAP, labelMap: TIER_EDITOR_LABEL_MAP },
    };
    const workflowStateColumn: ColDef<ClientGridRow> = {
      field: "state",
      headerName: "Stav",
      filter: true,
      editable: (params) => viewMode === "active" || !params.data?.entityOnly,
      flex: 1,
      minWidth: 160,
      comparator: (left, right) => compareWorkflowStatuses(left, right),
      cellRenderer: StatusCellRenderer,
      cellEditor: OptionSelectEditor,
      cellEditorPopup: true,
      cellEditorParams: { values: [...WORKFLOW_STATUS_VALUES], colorMap: WORKFLOW_STATUS_COLOR_MAP },
      onCellClicked: onStatusCellClicked,
      headerComponent: StatusFilterHeader,
      headerComponentParams: {
        filterRef: activeStateFiltersRef,
        onFilterChange: handleStateFilterChange,
      },
    };

    if (viewMode === "pending" || viewMode === "archived") {
      cols.push({
        headerName: "",
        colId: "approve",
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
        menuTabs: [],
        cellClass: "action-cell",
        headerClass: "action-cell",
        cellRenderer: ApproveRestoreCellRenderer
      });
    }

    cols.push({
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
      menuTabs: [],
      cellClass: "action-cell",
      headerClass: "action-cell",
      cellRenderer: DeleteArchiveCellRenderer
    });

    if (viewMode === "active") {
      cols.push({
        headerName: "",
        colId: "archive",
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
        menuTabs: [],
        cellClass: "action-cell",
        headerClass: "action-cell",
        cellRenderer: ArchiveCellRenderer
      });
    }

    cols.push({
      headerName: "",
      colId: "profile",
      pinned: "left",
      width: 44,
      minWidth: 44,
      maxWidth: 44,
      suppressMovable: true,
      lockPosition: true,
      sortable: false,
      filter: false,
      resizable: false,
      cellClass: "profile-cell",
      headerClass: "profile-cell",
      cellRenderer: ProfileCellRenderer,
      editable: false,
      menuTabs: []
    });

    cols.push({
      headerName: "ID",
      colId: "display_id",
      valueGetter: (params) => {
        const row = params.data as ClientGridRow;
        if (sectionKind === "subjects" || row.entityOnly) return row.entity_id;
        return row.commission_id;
      },
      flex: 0.7,
      minWidth: 90,
      editable: false
    });

    cols.push({
      field: "project_name",
      headerName: "Projekt",
      filter: true,
      editable: (params) => !params.data?.entityOnly,
      flex: 1,
      minWidth: 120
    });

    // Entity info columns
    cols.push(
      {
        field: "name",
        headerName: "Jméno / Název",
        filter: true,
        editable: true,
        flex: 1.5,
        minWidth: 140
      },
      {
        field: "company",
        headerName: "Společnost",
        filter: true,
        editable: makeSingleValueEditable("company"),
        valueGetter: makeEntityValueGetter("company"),
        valueFormatter: multiValueFormatter,
        filterValueGetter: makeMultiValueFilterGetter("company"),
        comparator: multiValueComparator,
        flex: 1.5,
        minWidth: 140
      },
      icoColumn,
      tierColumn,
      workflowStateColumn,
      {
        field: "field",
        headerName: "Obor",
        filter: true,
        editable: false,
        valueGetter: makeOborValueGetter("field"),
        filterValueGetter: makeOborFilterGetter("field"),
        comparator: multiValueComparator,
        flex: 1,
        minWidth: 100,
        cellRenderer: FieldCellRenderer,
        cellRendererParams: {
          fieldOptions: fieldOptionChoices,
          groupedFieldOptions: groupedFieldOptionChoices,
          onOpenEditor: readOnly ? undefined : handleOpenFieldEditor,
          placeholder: "Vyberte obor činnosti",
          disabled: readOnly,
        },
        headerComponent: FieldFilterHeader,
        headerComponentParams: {
          filterRef: activeFieldFiltersRef,
          onFilterChange: handleFieldFilterChange,
          fieldOptions: fieldOptionsArray,
        },
      },
      {
        field: "field_specialization",
        headerName: "Zaměření",
        filter: true,
        editable: false,
        valueGetter: makeSpecializationValueGetter(resolveRowSpecialization, "field"),
        flex: 1,
        minWidth: 120,
        cellRenderer: SpecializationCellRenderer,
        cellRendererParams: {
          oborKey: "field",
          onOpenEditor: readOnly ? undefined : handleOpenFieldEditor,
          disabled: readOnly,
        },
      },
      {
        field: "region",
        headerName: "Kraj",
        filter: true,
        editable: false,
        valueGetter: makeEntityValueGetter("region"),
        valueFormatter: multiValueFormatter,
        filterValueGetter: makeMultiValueFilterGetter("region"),
        comparator: multiValueComparator,
        flex: 1,
        minWidth: 130,
        cellRenderer: HierarchyCellRenderer,
        cellRendererParams: {
          onOpenEditor: readOnly ? undefined : handleOpenRegionEditor,
          placeholder: "Vyberte kraj",
          disabled: readOnly,
        },
        headerComponent: FieldFilterHeader,
        headerComponentParams: {
          filterRef: activeRegionFiltersRef,
          onFilterChange: handleRegionFilterChange,
          fieldOptions: REGION_OPTIONS,
          filterButtonTitle: "Filtrovat kraje",
          filterPanelLabel: "Filtrovat kraj",
        },
      },
      {
        field: "location",
        headerName: "Lokalita",
        filter: true,
        editable: false,
        valueGetter: makeEntityValueGetter("location"),
        valueFormatter: multiValueFormatter,
        filterValueGetter: makeMultiValueFilterGetter("location"),
        comparator: multiValueComparator,
        flex: 1,
        minWidth: 100,
        cellRenderer: HierarchyCellRenderer,
        cellRendererParams: {
          onOpenEditor: readOnly ? undefined : handleOpenRegionEditor,
          placeholder: "Zadejte adresu",
          disabled: readOnly,
        },
      },
      assignedUsersColumn
    );

    if (viewMode === "active") {
      cols.push(
        ...(showApprovalStatusColumn
          ? [approvalStatusCol]
          : []),
        {
          field: "mobile",
          headerName: "Telefon",
          filter: true,
          ...multiValueColumn("mobile"),
          flex: 1,
          minWidth: 120
        },
        {
          field: "email",
          headerName: "E-mail",
          filter: true,
          ...multiValueColumn("email"),
          flex: 1.2,
          minWidth: 170
        },
        {
          field: "commission_count",
          headerName: "Počet zakázek",
          filter: true,
          editable: false,
          flex: 0.9,
          minWidth: 120
        }
      );
    } else {
      cols.push(
        {
          field: "position",
          headerName: "Zakázka",
          filter: true,
          editable: (params) => !params.data?.entityOnly,
          flex: 1.5,
          minWidth: 140
        },
        {
          field: "budget",
          headerName: "Rozpočet",
          filter: true,
          editable: (params) => !params.data?.entityOnly,
          flex: 1,
          minWidth: 100
        },
        {
          field: "service_position",
          headerName: "Typ služby",
          filter: true,
          editable: (params) => !params.data?.entityOnly,
          flex: 1,
          minWidth: 100,
          cellEditor: 'agTextCellEditor'
        },
        ...(showApprovalStatusColumn
          ? [approvalStatusCol]
          : []),
        {
          field: "priority",
          headerName: "Priorita",
          filter: true,
          editable: (params) => !params.data?.entityOnly,
          flex: 0.8,
          minWidth: 80,
          cellEditor: 'agSelectCellEditor',
          cellEditorParams: {
            values: ["Nízká", "Střední", "Vysoká", "Urgentní"]
          }
        },
        {
          field: "created_at",
          headerName: "Datum přidání",
          filter: true,
          editable: false,
          flex: 0.95,
          minWidth: 130,
          valueFormatter: (params) => {
            const v = params.value;
            if (!v) return "";
            const d = new Date(v);
            return isNaN(d.getTime()) ? v : d.toLocaleDateString("cs-CZ");
          }
        }
      );
    }

    return cols;
  }, [assignableUsers, fieldOptionChoices, fieldOptionsArray, groupedFieldOptionChoices, handleFieldFilterChange, handleOpenFieldEditor, handleOpenRegionEditor, handleRegionFilterChange, handleStateFilterChange, onStatusCellClicked, projectStatusOptions, readOnly, systemNamespace, viewMode]);
  const gridColumnDefs = usePhoneColumns(columnDefs);
  // On a phone, rows can be cards (phone/usePhoneCardGrid.ts).
  const phoneCards = usePhoneCardGrid();

  const isExternalFilterPresent = useCallback(() => {
    return activeStateFiltersRef.current.size < WORKFLOW_STATUS_VALUES.length ||
      activeFieldFiltersRef.current !== null ||
      activeRegionFiltersRef.current !== null;
  }, []);

  const doesExternalFilterPass = useCallback((node: IRowNode<ClientGridRow>) => {
    const stateSet = activeStateFiltersRef.current;
    if (stateSet.size === 0) return false;
    if (stateSet.size < WORKFLOW_STATUS_VALUES.length) {
      const state = getNormalizedWorkflowStatus(node.data?.state);
      if (!stateSet.has(state)) return false;
    }
    const fieldSet = activeFieldFiltersRef.current;
    if (fieldSet !== null) {
      if (fieldSet.size === 0) return false;
      if (!passesMultiValueFilter(resolveRowObor(node.data), fieldSet)) return false;
    }
    const regionSet = activeRegionFiltersRef.current;
    if (regionSet !== null) {
      if (regionSet.size === 0) return false;
      if (!passesMultiValueFilter(resolveRowEntityValue(node.data, "region"), regionSet)) return false;
    }
    return true;
  }, []);

  // Only a table with nothing in it shrinks to its content (the compact "no
  // rows" box). Anything with rows fills the page down to the footer, so the
  // window always shows as many rows as fit and scrolls through the rest —
  // hugging the content at up to 8 rows left most of the page empty and made
  // the table jump between two sizes as rows were added.
  const useContentHeightLayout = gridData.length === 0;

  // Repaint the row activity dots whenever seen/actor state changes, so they
  // clear as soon as a row (or everything) is confirmed.
  useEffect(() => {
    gridRef.current?.api?.refreshCells({ force: true });
  }, [getItemActivity]);

  // One entry per record, not per per-company row.
  const activityRows = gridData.filter((row) => (row.branchIndex ?? 0) === 0);

  const unseenActivityCount = activityRows.reduce((count, row) => {
    if (!row.activity_scope || row.activity_item_id === null || row.activity_item_id === undefined) {
      return count;
    }
    const state = getItemActivity(
      row.activity_scope,
      row.activity_item_id,
      row.activity_latest_at ?? null,
      row.activity_created_at ?? null,
      row.activity_updated_by_user_id ?? null,
      row.activity_created_by_user_id ?? null,
    );
    return state === "none" ? count : count + 1;
  }, 0);

  const handleConfirmAllActivity = useCallback(() => {
    const entries = activityRows
      .filter((row) => row.activity_scope && row.activity_item_id !== null && row.activity_item_id !== undefined)
      .map((row) => ({
        scope: row.activity_scope as string,
        itemId: row.activity_item_id as string | number,
        seenAt: row.activity_latest_at ?? null,
      }));
    markItemsSeen(entries);
    gridRef.current?.api?.refreshCells({ force: true });
  }, [activityRows, markItemsSeen]);

  // ==========================================================================
  // RENDER
  // ==========================================================================

  return (
    <>
      {unseenActivityCount > 0 && (
        <div className="grid-activity-toolbar">
          <ActivityConfirmAllButton count={unseenActivityCount} onConfirm={handleConfirmAllActivity} />
        </div>
      )}
      <div className={`grid-container${useContentHeightLayout ? ' grid-container--content-height' : ''}`}>
        <div
          ref={gridWrapperRef}
          className={`grid-wrapper ag-theme-quartz${useContentHeightLayout ? ' grid-wrapper--content-height' : ''}`}
        >
          <AgGridReact<ClientGridRow>
            key={phoneCards.gridKey}
            ref={gridRef}
            rowData={gridData}
            getRowId={(params) => params.data.rowKey ?? String(params.data.id)}
            columnDefs={gridColumnDefs}
            rowClassRules={rowClassRules}
            onGridReady={handleGridReady}
            onGridColumnsChanged={handleGridColumnsChanged}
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
            domLayout={useContentHeightLayout ? 'autoHeight' : 'normal'}
            singleClickEdit={true}
            onCellValueChanged={onCellValueChanged}
            // A search-result highlight stays on a row until the user acts on
            // it; an ordinary cell click is that acknowledgement. The profile
            // button has its own dismissal (see openProfileFromClick) since it
            // stops propagation and never reaches this handler.
            onCellClicked={(params: any) => {
              if (params.data) dismissRow(params.data.id);
            }}
            onCellEditingStarted={readOnly ? (params) => params.api.stopEditing(true) : undefined}
            defaultColDef={GRID_DEFAULT_COL_DEF}
            suppressRowClickSelection={true}
            loading={isLoading}
            context={gridContext}
            {...phoneCards.props}
            isExternalFilterPresent={isExternalFilterPresent}
            doesExternalFilterPass={doesExternalFilterPass}
          />
        </div>
      </div>

      {fieldEditor && fieldEditorEntity ? (
        <SubjectFieldPopover
          anchor={fieldEditor.anchor}
          title={fieldEditor.kind === "region" ? "Kraj / Lokalita" : "Společnost / Obor činnosti"}
          field={
            fieldEditor.kind === "region"
              ? {
                  key: "region_structure",
                  label: "Kraj / Lokalita",
                  value: fieldEditorEntity.region_structure ?? null,
                  type: "hierarchy",
                  hierarchyKind: "region",
                  hierarchySource: fieldEditorEntity,
                  hierarchyParentOptions: REGION_OPTIONS,
                }
              : {
                  key: "company_structure",
                  label: "Společnost / Obor činnosti",
                  value: fieldEditorEntity.company_structure ?? null,
                  type: "hierarchy",
                  hierarchyKind: "company",
                  hierarchySource: fieldEditorEntity,
                  placeholder: "Název společnosti",
                }
          }
          fieldPicker={{
            fieldOptions: fieldOptionChoices,
            groupedFieldOptions: groupedFieldOptionChoices,
            onCreateFieldOption: handleCreateFieldOption,
            onDeleteFieldOption: handleDeleteFieldOption,
          }}
          specializationPicker={specializationPicker}
          onSave={(keyOrUpdates, value) => {
            void handleUpdateEntity(
              fieldEditorEntity.id,
              typeof keyOrUpdates === "string" ? { [keyOrUpdates]: value ?? null } : keyOrUpdates
            );
          }}
          onClose={() => setFieldEditor(null)}
        />
      ) : null}

      <EntityCommissionProfilePanel
        open={selectedEntityId !== null}
        entityType="client"
        entityLabel="Klient"
        entity={entityData}
        commission={commissionData}
        linkedCommissions={linkedCommissions}
        selectedCommissionId={selectedCommissionId}
        onSelectCommission={setSelectedCommissionId}
        onDuplicateEntityCommission={handleDuplicateEntityCommission}
        onDuplicateCommission={handleDuplicateCommission}
        onCreateCommission={selectedEntity ? handleCreateFirstCommission : undefined}
        onRemoveCommission={selectedCommission ? () => void handleDelete(selectedCommission.id, { commissionOnly: true }) : undefined}
        entitySectionLinks={entityProfileToggles}
        commissionSectionLinks={commissionSectionLinkToggles}
        dealLink={dealLink}
        subjectRoles={subjectRoles}
        fieldPicker={{
          fieldOptions: fieldOptionChoices,
          groupedFieldOptions: groupedFieldOptionChoices,
          onCreateFieldOption: handleCreateFieldOption,
          onDeleteFieldOption: handleDeleteFieldOption,
        }}
        specializationPicker={specializationPicker}
        placePicker={LOCATION_PLACE_PICKER}
        onClose={closeProfile}
        onUpdateEntity={handleUpdateEntity}
        onUpdateCommission={handleUpdateCommission}
        documents={documentManager.documents}
        visibleDocuments={documentManager.visibleDocuments}
        documentsLoading={documentManager.isLoading}
        documentsUploading={documentManager.isUploading}
        documentDownloadBaseUrl={documentManager.downloadBaseUrl}
        onUploadDocument={documentManager.uploadDocument}
        onUploadDocuments={documentManager.uploadDocuments}
        onUploadFolderTree={documentManager.uploadFolderTree}
        onExtractZipDocument={documentManager.extractZipDocument}
        onCreateFolder={documentManager.createFolder}
        onRenameDocument={documentManager.renameDocument}
        onUpdateDocumentColor={documentManager.updateDocumentColor}
        onDeleteDocument={documentManager.deleteDocument}
        onArchiveDocument={documentManager.archiveDocument}
        onUnarchiveDocument={documentManager.unarchiveDocument}
        onMoveDocument={documentManager.moveDocument}
        currentDocumentFolderId={documentManager.currentFolderId}
        documentBreadcrumbs={documentManager.breadcrumbs}
        documentFolderOptions={documentManager.folderOptions}
        onOpenDocumentFolder={documentManager.openFolder}
        onGoToDocumentFolder={documentManager.goToFolder}
        onGoBackDocumentFolder={documentManager.goBack}
        canMoveDocumentTo={documentManager.canMoveDocumentTo}
        getDocumentPath={documentManager.getDocumentPath}
        getFolderItemCount={documentManager.getFolderItemCount}
        archivedDocuments={documentManager.archivedDocuments}
        notes={notesManager.notes}
        notesLoading={notesManager.isLoading}
        notesCreating={notesManager.isCreating}
        onAddNote={notesManager.createNote}
        onUpdateNote={notesManager.updateNote}
        onDeleteNote={notesManager.deleteNote}
      />

      <EntityCommissionCreateModal
        open={createModalOpen}
        title="Nový klient a zakázka"
        entityTitle="Klient"
        commissionTitle="Zakázka"
        entityGroups={draftEntityData.groups}
        commissionGroups={draftCommissionData.groups}
        entityValues={createDraft.entity}
        commissionValues={createDraft.commission}
        isSubmitting={isCreating}
        submitLabel={includeCommission ? "Vytvořit klienta a zakázku" : "Vytvořit klienta"}
        includeCommission={includeCommission}
        includeCommissionLabel="Přidat rovnou i zakázku"
        otherSectionOptions={createOtherOptions}
        fieldPicker={{
          fieldOptions: fieldOptionChoices,
          groupedFieldOptions: groupedFieldOptionChoices,
          onCreateFieldOption: handleCreateFieldOption,
          onDeleteFieldOption: handleDeleteFieldOption,
        }}
        specializationPicker={specializationPicker}
        placePicker={LOCATION_PLACE_PICKER}
        onClose={closeCreateModal}
        onEntityChange={handleDraftEntityChange}
        onCommissionChange={handleDraftCommissionChange}
        onIncludeCommissionChange={setIncludeCommission}
        files={createFiles}
        onFilesChange={setCreateFiles}
        onSubmit={handleCreate}
      />
    </>
  );
};

export default ClientsSectionNew;
