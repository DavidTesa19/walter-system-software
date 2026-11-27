import { apiGet, apiPost } from "../utils/api";

export type LinkableNamespace = "public" | "growth" | "projects";
export type LinkableEntityType = "client" | "partner" | "tiper";
export type LinkableKind = "entity" | "commission";

const LINKABLE_NAMESPACES: LinkableNamespace[] = ["public", "growth", "projects"];

/**
 * Maps a section component's `systemNamespace` prop to the section-linking
 * namespace concept. Veřejné (undefined/base), Growth Club and Neveřejné can
 * all be linked together, in any combination.
 */
export const getLinkableNamespace = (systemNamespace?: string): LinkableNamespace | null => {
  if (systemNamespace === "growth") return "growth";
  if (systemNamespace === "projects") return "projects";
  if (!systemNamespace) return "public";
  return null;
};

export const otherLinkableNamespaces = (namespace: LinkableNamespace): LinkableNamespace[] =>
  LINKABLE_NAMESPACES.filter((ns) => ns !== namespace);

export const linkableNamespaceLabel = (namespace: LinkableNamespace): string => {
  if (namespace === "growth") return "Growth Club";
  if (namespace === "projects") return "Neveřejné";
  return "Veřejné";
};

export interface SectionLinkCounterpart {
  id: number;
}

export interface SectionLinkAttachResult {
  linkId: string;
  counterpart: SectionLinkCounterpart;
}

export interface SectionLinkStatus {
  linkId: string | null;
  linkedNamespaces: LinkableNamespace[];
}

/** A row of the target section that looks like the same subject. */
export interface SectionLinkCandidate {
  id: number;
  code: string | null;
  name: string | null;
  company: string | null;
  ico: string | null;
  email: string | null;
  phone: string | null;
  status: string | null;
  reasons: Array<"ico" | "email" | "phone" | "name" | "company">;
  /** Why it cannot be linked (it already mirrors another row), if so. */
  blocked: string | null;
}

/**
 * Copies the record into the target section and links the two. With
 * `targetId` (subjects only) it links with that existing row instead of
 * making a copy.
 */
export const attachSectionLink = (
  kind: LinkableKind,
  type: LinkableEntityType,
  namespace: LinkableNamespace,
  id: number,
  targetNamespace: LinkableNamespace,
  targetId?: number
): Promise<SectionLinkAttachResult> =>
  apiPost<SectionLinkAttachResult>("/api/section-link/attach", { kind, type, namespace, id, targetNamespace, targetId });

/** Likely matches in the target section; none when the user cannot open it. */
export const getSectionLinkCandidates = (
  type: LinkableEntityType,
  namespace: LinkableNamespace,
  id: number,
  targetNamespace: LinkableNamespace
): Promise<SectionLinkCandidate[]> =>
  apiGet<{ candidates: SectionLinkCandidate[] }>(
    `/api/section-link/candidates?type=${type}&namespace=${namespace}&id=${id}&targetNamespace=${targetNamespace}`
  )
    .then((result) => result.candidates ?? [])
    .catch(() => []);

export const detachSectionLink = (
  kind: LinkableKind,
  type: LinkableEntityType,
  namespace: LinkableNamespace,
  id: number,
  targetNamespace: LinkableNamespace
): Promise<{ ok: true }> =>
  apiPost<{ ok: true }>("/api/section-link/detach", { kind, type, namespace, id, targetNamespace });

export const getSectionLinkStatus = (
  kind: LinkableKind,
  type: LinkableEntityType,
  namespace: LinkableNamespace,
  id: number
): Promise<SectionLinkStatus> =>
  apiGet<SectionLinkStatus>(
    `/api/section-link/status?kind=${kind}&type=${type}&namespace=${namespace}&id=${id}`
  );
