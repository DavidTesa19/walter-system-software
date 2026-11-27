// "Zobrazit i v sekci X" / "Vytvořit i v sekci X" for a subject. Before a
// copy is made in section X, the server is asked whether X already holds the
// same subject (same IČO, e-mail, phone, or name with company). If it does,
// the user chooses: link the two existing rows (they start to sync, and what
// either lacks is filled from the other), or make a new copy after all.
// Without a match, or for a user who cannot open section X, it is the plain
// copy it always was.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Link2, Plus } from "lucide-react";
import { TAB_ICON } from "../ui/icons";
import {
  attachSectionLink,
  getSectionLinkCandidates,
  linkableNamespaceLabel,
  type LinkableEntityType,
  type LinkableNamespace,
  type SectionLinkAttachResult,
  type SectionLinkCandidate,
} from "./sectionLink";
import "./SectionLinkMatchDialog.css";

type Choice = { kind: "link"; id: number } | { kind: "new" } | { kind: "cancel" };

const REASON_LABELS: Record<SectionLinkCandidate["reasons"][number], string> = {
  ico: "stejné IČO",
  email: "stejný e-mail",
  phone: "stejný telefon",
  name: "stejné jméno",
  company: "stejná společnost",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Ke schválení",
  archived: "Archiv",
};

interface DialogProps {
  candidates: SectionLinkCandidate[];
  sourceLabel: string;
  targetLabel: string;
  onChoice: (choice: Choice) => void;
}

function SectionLinkMatchDialog({ candidates, sourceLabel, targetLabel, onChoice }: DialogProps) {
  const linkable = candidates.filter((candidate) => !candidate.blocked);
  const [selected, setSelected] = useState<number | null>(linkable[0]?.id ?? null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onChoice({ kind: "cancel" });
      }
    };
    // Capture: the profile panel behind also closes on Escape.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onChoice]);

  const one = candidates.length === 1;

  return (
    <div className="slm-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onChoice({ kind: "cancel" })}>
      <div className="slm-dialog" role="dialog" aria-modal="true" aria-labelledby="slm-title">
        <h3 id="slm-title">
          V sekci {targetLabel} už {one ? "podobný záznam je" : "podobné záznamy jsou"}
        </h3>
        <p className="slm-text">
          Vypadá to na stejný subjekt. Propojením se oba záznamy začnou synchronizovat (kontakty, společnost, obor,
          kraj). Co je vyplněné v sekci {sourceLabel}, platí; co tu chybí, doplní se z druhého záznamu.
        </p>

        <ul className="slm-list">
          {candidates.map((candidate) => {
            const disabled = Boolean(candidate.blocked);
            return (
              <li key={candidate.id}>
                <label className={`slm-option${selected === candidate.id ? " is-selected" : ""}${disabled ? " is-disabled" : ""}`}>
                  <input
                    type="radio"
                    name="slm-candidate"
                    checked={selected === candidate.id}
                    onChange={() => setSelected(candidate.id)}
                    disabled={disabled}
                  />
                  <span className="slm-option__body">
                    <span className="slm-option__title">
                      {candidate.code ? <span className="slm-code">{candidate.code}</span> : null}
                      <strong>{candidate.name || candidate.company || "Bez názvu"}</strong>
                      {candidate.status && STATUS_LABELS[candidate.status] ? (
                        <span className="slm-status">{STATUS_LABELS[candidate.status]}</span>
                      ) : null}
                    </span>
                    <span className="slm-option__meta">
                      {[candidate.name ? candidate.company : null, candidate.ico ? `IČO ${candidate.ico}` : null, candidate.email, candidate.phone]
                        .filter(Boolean)
                        .join(" · ") || "Bez dalších údajů"}
                    </span>
                    <span className="slm-option__why">
                      {candidate.blocked ?? `Shoda: ${candidate.reasons.map((reason) => REASON_LABELS[reason]).join(", ")}`}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>

        <div className="slm-actions">
          <button type="button" className="slm-btn slm-btn--ghost" onClick={() => onChoice({ kind: "cancel" })}>
            Zrušit
          </button>
          <button type="button" className="slm-btn" onClick={() => onChoice({ kind: "new" })}>
            <Plus {...TAB_ICON} />
            Vytvořit nový záznam
          </button>
          <button
            type="button"
            className="slm-btn slm-btn--primary"
            onClick={() => selected !== null && onChoice({ kind: "link", id: selected })}
            disabled={selected === null}
            autoFocus
          >
            <Link2 {...TAB_ICON} />
            Propojit
          </button>
        </div>
      </div>
    </div>
  );
}

// The dialog is opened from plain async code (a checkbox handler, the create
// flow), so it mounts itself and answers through a promise.
const chooseSectionLinkMatch = (
  candidates: SectionLinkCandidate[],
  sourceLabel: string,
  targetLabel: string
): Promise<Choice> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const finish = (choice: Choice) => {
      root.unmount();
      host.remove();
      resolve(choice);
    };
    root.render(
      <SectionLinkMatchDialog candidates={candidates} sourceLabel={sourceLabel} targetLabel={targetLabel} onChoice={finish} />
    );
  });

/**
 * Puts a subject into another section: linked with the matching row the user
 * picked there, or as a new copy. Returns null when the user backed out.
 */
export async function attachEntityToSection(
  type: LinkableEntityType,
  namespace: LinkableNamespace,
  id: number,
  targetNamespace: LinkableNamespace
): Promise<SectionLinkAttachResult | null> {
  const candidates = await getSectionLinkCandidates(type, namespace, id, targetNamespace);
  if (candidates.length === 0) {
    return attachSectionLink("entity", type, namespace, id, targetNamespace);
  }
  const choice = await chooseSectionLinkMatch(
    candidates,
    linkableNamespaceLabel(namespace),
    linkableNamespaceLabel(targetNamespace)
  );
  if (choice.kind === "cancel") return null;
  return attachSectionLink("entity", type, namespace, id, targetNamespace, choice.kind === "link" ? choice.id : undefined);
}
