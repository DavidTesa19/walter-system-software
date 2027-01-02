import { Building2, Lightbulb, UsersRound } from "lucide-react";
import { BUTTON_ICON, TAB_ICON } from "../ui/icons";
import { Plus, Redo2, Undo2 } from "lucide-react";
import PhoneViewToggle from "../usersGrid/phone/PhoneViewToggle";
import "ag-grid-community/styles/ag-theme-quartz.css";
import "../usersGrid/UsersGrid.css";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ModuleRegistry, AllCommunityModule } from "ag-grid-community";
import ActivityIndicator from "../activity/ActivityIndicator";
import { useActivity } from "../activity/ActivityContext";
import { buildSubjectsCollectionKey, getActivitySystem } from "../activity/activityKeys";
import { useAuth } from "../auth/AuthContext";
import type { GridView } from "../types/appView";
import type { GridSearchNavigationTarget } from "../types/globalSearch";
import PartnersSectionNew from "../usersGrid/sections/PartnersSectionNew";
import ClientsSectionNew from "../usersGrid/sections/ClientsSectionNew";
import TipersSectionNew from "../usersGrid/sections/TipersSectionNew";
import type { AddHandler } from "../usersGrid/sections/SectionTypes";
import { useUndoRedo } from "../utils/undoRedo";
import {
  ENTITIES_SYSTEM_TABLE_STORAGE_KEY,
  getStoredTableView,
  setStoredTableView,
  type SubjectTableType
} from "../utils/tableViewState";

ModuleRegistry.registerModules([AllCommunityModule]);

type TableType = SubjectTableType;

const NAV_CONFIG: Record<TableType, { label: string; icon: React.ReactNode; addLabel: string }> = {
  clients: { label: "Klienti", icon: <UsersRound {...TAB_ICON} />, addLabel: "Klienta" },
  partners: { label: "Partneři", icon: <Building2 {...TAB_ICON} />, addLabel: "Partnera" },
  tipers: { label: "Tipaři", icon: <Lightbulb {...TAB_ICON} />, addLabel: "Tipaře" }
};

const VIEW_MODE_CONFIG: Record<GridView, { label: string }> = {
  active: { label: "Aktivní" },
  pending: { label: "Ke schválení" },
  archived: { label: "Archiv" }
};

interface EntitiesSystemViewProps {
  viewMode: GridView;
  systemNamespace?: string;
  storageKey?: string;
  title?: string;
  searchTarget?: GridSearchNavigationTarget | null;
  sectionToggle?: React.ReactNode;
}

const EntitiesSystemView: React.FC<EntitiesSystemViewProps> = ({
  viewMode,
  systemNamespace,
  storageKey = ENTITIES_SYSTEM_TABLE_STORAGE_KEY,
  title,
  searchTarget,
  sectionToggle
}) => {
  const [activeTable, setActiveTable] = useState<TableType>(() => getStoredTableView(storageKey));
  const { getCollectionCount, markCollectionSeen } = useActivity();
  const { user } = useAuth();
  const isReadOnly = user?.role === 'viewer';
  const addHandlerRef = useRef<AddHandler | null>(null);
  const [isAddDisabled, setIsAddDisabled] = useState(false);
  const { canUndo, canRedo, isBusy, undo, redo } = useUndoRedo();

  const registerAddHandler = useCallback((handler: AddHandler) => {
    addHandlerRef.current = handler;
  }, []);

  const handleLoadingChange = useCallback((loading: boolean) => {
    setIsAddDisabled(loading);
  }, []);

  useEffect(() => {
    addHandlerRef.current = null;
    setIsAddDisabled(false);
  }, [activeTable, viewMode]);

  useEffect(() => {
    setStoredTableView(storageKey, activeTable);
  }, [activeTable, storageKey]);

  useEffect(() => {
    markCollectionSeen(buildSubjectsCollectionKey(getActivitySystem(systemNamespace), viewMode, activeTable));
  }, [activeTable, markCollectionSeen, systemNamespace, viewMode]);

  useEffect(() => {
    if (!searchTarget || searchTarget.viewMode !== viewMode) {
      return;
    }
    if (searchTarget.table === 'partner_entities') {
      setActiveTable('partners');
    } else if (searchTarget.table === 'client_entities') {
      setActiveTable('clients');
    } else if (searchTarget.table === 'tiper_entities') {
      setActiveTable('tipers');
    }
  }, [searchTarget, viewMode]);

  const handleAddClick = useCallback(() => {
    void addHandlerRef.current?.();
  }, []);

  const renderActiveSection = () => {
    if (activeTable === "clients") {
      return (
        <ClientsSectionNew
          viewMode={viewMode}
          isActive
          systemNamespace={systemNamespace}
          sectionKind="subjects"
          onRegisterAddHandler={registerAddHandler}
          onLoadingChange={handleLoadingChange}
          readOnly={isReadOnly}
          focusRecordId={
            searchTarget?.viewMode === viewMode && searchTarget.table === 'client_entities'
              ? searchTarget.recordId
              : null
          }
          focusRequestKey={
            searchTarget?.viewMode === viewMode && searchTarget.table === 'client_entities'
              ? searchTarget.requestKey
              : null
          }
          focusOpenProfile={
            searchTarget?.viewMode === viewMode && searchTarget.table === 'client_entities'
              ? searchTarget.openProfile === true
              : false
          }
        />
      );
    }

    if (activeTable === "partners") {
      return (
        <PartnersSectionNew
          viewMode={viewMode}
          isActive
          systemNamespace={systemNamespace}
          sectionKind="subjects"
          onRegisterAddHandler={registerAddHandler}
          onLoadingChange={handleLoadingChange}
          readOnly={isReadOnly}
          focusRecordId={
            searchTarget?.viewMode === viewMode && searchTarget.table === 'partner_entities'
              ? searchTarget.recordId
              : null
          }
          focusRequestKey={
            searchTarget?.viewMode === viewMode && searchTarget.table === 'partner_entities'
              ? searchTarget.requestKey
              : null
          }
          focusOpenProfile={
            searchTarget?.viewMode === viewMode && searchTarget.table === 'partner_entities'
              ? searchTarget.openProfile === true
              : false
          }
        />
      );
    }

    return (
      <TipersSectionNew
        viewMode={viewMode}
        isActive
        systemNamespace={systemNamespace}
        sectionKind="subjects"
        onRegisterAddHandler={registerAddHandler}
        onLoadingChange={handleLoadingChange}
        readOnly={isReadOnly}
        focusRecordId={
          searchTarget?.viewMode === viewMode && searchTarget.table === 'tiper_entities'
            ? searchTarget.recordId
            : null
        }
        focusRequestKey={
          searchTarget?.viewMode === viewMode && searchTarget.table === 'tiper_entities'
            ? searchTarget.requestKey
            : null
        }
        focusOpenProfile={
          searchTarget?.viewMode === viewMode && searchTarget.table === 'tiper_entities'
            ? searchTarget.openProfile === true
            : false
        }
      />
    );
  };

  const { addLabel } = NAV_CONFIG[activeTable];
  const resolvedTitle = title ?? `Subjekty & Zakázky - ${VIEW_MODE_CONFIG[viewMode].label}`;

  return (
    <div className="page-container">
      <div className="header-section">
        <h1 className="page-title">{resolvedTitle}</h1>
        <div className="header-tabs-group">
          {sectionToggle}
          <div className="navigation-tabs">
          {(
            Object.entries(NAV_CONFIG) as Array<
              [TableType, { label: string; icon: React.ReactNode; addLabel: string }]
            >
          ).map(([key, { label, icon }]) => (
            <button
              key={key}
              data-ui={`role-${key}`}
              onClick={() => setActiveTable(key)}
              className={`nav-tab ${activeTable === key ? "active" : ""}`}
            >
              <span className="nav-tab__content">
                <span className="nav-tab__label">{icon}{label}</span>
                <ActivityIndicator
                  count={getCollectionCount(buildSubjectsCollectionKey(getActivitySystem(systemNamespace), viewMode, key))}
                  muted={activeTable === key}
                  title="Nepřečtené změny"
                />
              </span>
            </button>
          ))}
          </div>
        </div>
        <div className="header-actions">
          <PhoneViewToggle />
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
          <button className="add-user-btn" onClick={handleAddClick} disabled={isAddDisabled || isReadOnly} style={isReadOnly ? { display: 'none' } : undefined}>
            <Plus {...BUTTON_ICON} />
            <span className="add-user-btn__label">Přidat {addLabel}</span>
          </button>
        </div>
      </div>

      <div className="table-section">{renderActiveSection()}</div>
    </div>
  );
};

export default EntitiesSystemView;
