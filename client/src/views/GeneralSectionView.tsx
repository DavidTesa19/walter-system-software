import { Archive, Crown, Hourglass, ListChecks } from "lucide-react";
import { TAB_ICON } from "../ui/icons";
import React, { useCallback } from "react";
import EntitiesSystemView from "../entitiesSystem/EntitiesSystemView";
import UsersGrid from "../usersGrid/UsersGrid";
import type { AppView, GridView } from "../types/appView";
import type { GridSearchNavigationTarget } from "../types/globalSearch";
import { getGrowthViewFor } from "./sectionToggle";
import { useAuth, canAccessStandardSystem, canAccessGrowthSystem } from "../auth/AuthContext";
import ActivityIndicator from "../activity/ActivityIndicator";
import { useActivity } from "../activity/ActivityContext";
import { ACTIVITY_TABLES, buildCommissionsCollectionKey, buildSubjectsCollectionKey } from "../activity/activityKeys";
import "./GeneralSectionView.css";

type GeneralSectionKind = "subjects" | "commissions";

interface GeneralSectionViewProps {
  kind: GeneralSectionKind;
  activeView: AppView;
  onViewChange: (view: AppView) => void;
  searchTarget?: GridSearchNavigationTarget | null;
}

const ROUTES: Record<GeneralSectionKind, Record<GridView, AppView>> = {
  subjects: {
    active: "entities_active",
    pending: "entities_pending",
    archived: "entities_archived",
  },
  commissions: {
    active: "active",
    pending: "pending",
    archived: "archived",
  },
};

const getGridViewFromRoute = (kind: GeneralSectionKind, activeView: AppView): GridView => {
  if (kind === "subjects") {
    if (activeView === "entities_pending") return "pending";
    if (activeView === "entities_archived") return "archived";
    return "active";
  }

  if (activeView === "pending") return "pending";
  if (activeView === "archived") return "archived";
  return "active";
};

const MODE_TABS: Array<{ key: GridView; label: string; icon: React.ReactNode }> = [
  { key: "active", label: "Aktivní", icon: <ListChecks {...TAB_ICON} /> },
  { key: "pending", label: "Ke schválení", icon: <Hourglass {...TAB_ICON} /> },
  { key: "archived", label: "Archiv", icon: <Archive {...TAB_ICON} /> },
];

const GeneralSectionView: React.FC<GeneralSectionViewProps> = ({
  kind,
  activeView,
  onViewChange,
  searchTarget,
}) => {
  const { user } = useAuth();
  const { getCollectionCount } = useActivity();
  const currentGridView = getGridViewFromRoute(kind, activeView);
  const canToggleSection = canAccessStandardSystem(user?.accessScope) && canAccessGrowthSystem(user?.accessScope);

  // Unseen count for a whole mode tab (Aktivní / Ke schválení / Archiv), summed
  // across Klienti/Partneři/Tipaři — otherwise a change sitting in "Ke
  // schválení" or "Archiv" is invisible until the user happens to click over.
  const getModeCount = useCallback(
    (view: GridView) =>
      ACTIVITY_TABLES.reduce(
        (sum, table) =>
          sum +
          getCollectionCount(
            kind === "subjects"
              ? buildSubjectsCollectionKey("standard", view, table)
              : buildCommissionsCollectionKey("standard", view, table)
          ),
        0
      ),
    [getCollectionCount, kind]
  );

  const handleSelect = useCallback(
    (view: GridView) => {
      onViewChange(ROUTES[kind][view]);
    },
    [kind, onViewChange]
  );

  const handleSwitchToGrowth = useCallback(() => {
    onViewChange(getGrowthViewFor(kind, currentGridView));
  }, [kind, currentGridView, onViewChange]);

  const sectionToggle = canToggleSection ? (
    <button
      type="button"
      className="section-toggle-btn"
      onClick={handleSwitchToGrowth}
      title="Přepnout na Growth Club, se stejným výběrem tabulky a filtru"
      aria-label="Přepnout na Growth Club"
    >
      <Crown {...TAB_ICON} />
    </button>
  ) : null;

  return (
    <div className="general-section-view">
      <div className="general-section-view__mode-bar">
        <div className="navigation-tabs general-section-view__mode-tabs">
          {MODE_TABS.map(({ key, label, icon }) => (
            <button
              key={key}
              type="button"
              data-ui={`status-${key}`}
              className={`nav-tab${currentGridView === key ? " active" : ""}`}
              onClick={() => handleSelect(key)}
            >
              <span className="nav-tab__content">
                <span className="nav-tab__label">{icon}{label}</span>
                <ActivityIndicator count={getModeCount(key)} muted={currentGridView === key} title="Nepřečtené změny" />
              </span>
            </button>
          ))}
        </div>
      </div>

      {kind === "subjects" ? (
        <EntitiesSystemView title="Subjekty · Veřejné" viewMode={currentGridView} searchTarget={searchTarget} sectionToggle={sectionToggle} />
      ) : (
        <UsersGrid title="Zakázky · Veřejné" viewMode={currentGridView} searchTarget={searchTarget} sectionToggle={sectionToggle} />
      )}
    </div>
  );
};

export default GeneralSectionView;
