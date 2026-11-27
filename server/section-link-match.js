// Linking a subject to a row that ALREADY exists in another section.
//
// "Zobrazit i v sekci X" used to know one way only: copy the subject into X.
// When the same subject had been entered in X separately (by hand, or by
// Jarvis, which creates one section per card), ticking the box made a third
// row and the two existing ones never synced. These helpers find the likely
// match in the target section and decide what the linked rows hold afterwards.
// Pure: both servers call them with rows they have already read.

import { coreFieldsFor } from './section-linking.js';

/** A user's access scope against a section-linking namespace. */
export const scopeAllowsNamespace = (scope, namespace) =>
  scope === 'all' ||
  (scope === 'standard' && namespace === 'public') ||
  (scope === 'projects' && namespace === 'projects') ||
  (scope === 'growth' && namespace === 'growth');

const text = (value) => (value === null || value === undefined ? '' : String(value).trim());

/** Lower case, no accents, single spaces. */
export const plain = (value) =>
  text(value)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// Values the app fills in for "nothing yet": never a reason to match.
const PLACEHOLDER_COMPANIES = new Set(['nova spolecnost']);
const PLACEHOLDER_NAMES = new Set(['novy klient', 'novy partner', 'novy tipar']);

const LEGAL_FORM = /[,\s]+(spol\.? s ?r\.? ?o\.?|s\.? ?r\.? ?o\.?|a\.? ?s\.?|k\.? ?s\.?|v\.? ?o\.? ?s\.?|z\.? ?s\.?|o\.? ?p\.? ?s\.?|s\.? ?p\.?|se|ltd\.?|gmbh|inc\.?|llc)$/;

/** "GLJ Partners s.r.o." and "GLJ partners, s. r. o." are the same company. */
export const companyKey = (value) => {
  // The company column may hold several values as a JSON array string.
  let name = text(value);
  if (name.startsWith('[')) {
    try {
      const list = JSON.parse(name);
      if (Array.isArray(list)) name = text(list[0]);
    } catch {
      /* a company that merely starts with a bracket */
    }
  }
  const key = plain(name).replace(LEGAL_FORM, '').replace(/[.,]+$/, '').trim();
  return PLACEHOLDER_COMPANIES.has(key) ? '' : key;
};

export const nameKey = (row) => {
  const key = plain(`${text(row?.first_name)} ${text(row?.last_name)}`);
  return PLACEHOLDER_NAMES.has(key) ? '' : key;
};

/** IČO as 8 digits; '' when it is not one (or is all zeros). */
export const icoKey = (value) => {
  const digits = text(value).replace(/\D/g, '');
  if (!digits || digits.length > 8 || /^0+$/.test(digits)) return '';
  return digits.padStart(8, '0');
};

/** A phone's last nine digits; '' for short numbers and the 000 000 000 placeholder. */
export const phoneKey = (value) => {
  const digits = text(value).replace(/\D/g, '');
  if (digits.length < 9) return '';
  const tail = digits.slice(-9);
  return /^(\d)\1{8}$/.test(tail) ? '' : tail;
};

export const emailKey = (value) => {
  const email = plain(value);
  return email.includes('@') ? email : '';
};

/**
 * Why two rows look like the same subject: any of 'ico', 'email', 'phone',
 * 'name' (the same person, and the companies do not contradict each other)
 * and 'company' (the same company where at most one row names a person).
 */
export function matchReasons(a, b) {
  const reasons = [];
  if (icoKey(a?.ico) && icoKey(a.ico) === icoKey(b?.ico)) reasons.push('ico');
  if (emailKey(a?.email) && emailKey(a.email) === emailKey(b?.email)) reasons.push('email');
  if (phoneKey(a?.phone) && phoneKey(a.phone) === phoneKey(b?.phone)) reasons.push('phone');
  const [nameA, nameB] = [nameKey(a), nameKey(b)];
  const [companyA, companyB] = [companyKey(a?.company_name), companyKey(b?.company_name)];
  if (nameA && nameA === nameB && (!companyA || !companyB || companyA === companyB)) reasons.push('name');
  if (companyA && companyA === companyB && (!nameA || !nameB)) reasons.push('company');
  return reasons;
}

/**
 * The rows of the target section that look like `source`, best first.
 * Rows already in the source's link group are left out.
 */
export function findLinkCandidates(source, rows) {
  const candidates = [];
  for (const row of rows ?? []) {
    if (!row) continue;
    if (source?.link_id && row.link_id === source.link_id) continue;
    const reasons = matchReasons(source, row);
    if (reasons.length) candidates.push({ row, reasons });
  }
  return candidates.sort((a, b) => b.reasons.length - a.reasons.length || Number(a.row.id) - Number(b.row.id));
}

/** What the picker shows about a candidate (no more than the lists show). */
export const toCandidate = ({ row, reasons }, blocked = null) => ({
  id: row.id,
  code: row.entity_id ?? null,
  name: `${text(row.first_name)} ${text(row.last_name)}`.trim() || null,
  company: text(row.company_name) || null,
  ico: text(row.ico) || null,
  email: text(row.email) || null,
  phone: text(row.phone) || null,
  status: row.status ?? null,
  reasons,
  // Set when this row cannot be linked (it already mirrors another row).
  blocked,
});

const filled = (value) => text(value) !== '';

// Fields that only make sense together: taken from one row as a unit, or the
// tree and its flat mirrors would disagree.
const OBOR_UNIT = ['company_name', 'company_structure', 'field', 'field_specialization'];
const PLACE_UNIT = ['region', 'location', 'region_structure', 'location_geo'];

const oborScore = (row) => (filled(row?.field) ? 2 : 0) + (companyKey(row?.company_name) ? 1 : 0);
const placeScore = (row) => (filled(row?.region) ? 1 : 0) + (filled(row?.location) ? 1 : 0);

/**
 * The core values two rows share once they are linked. The row the user
 * started from (`source`) wins wherever it has something; what it lacks comes
 * from the other row, so linking never loses a filled-in value. Company with
 * Obor, and Kraj with Lokalita, are each taken whole from the row that has
 * more of it (the source on a tie).
 */
export function mergeLinkedCore(type, source, target) {
  const fields = coreFieldsFor('entity', type);
  const merged = {};
  const oborFrom = oborScore(target) > oborScore(source) ? target : source;
  const placeFrom = placeScore(target) > placeScore(source) ? target : source;
  for (const field of fields) {
    let value;
    if (OBOR_UNIT.includes(field)) value = oborFrom?.[field];
    else if (PLACE_UNIT.includes(field)) value = placeFrom?.[field];
    else value = filled(source?.[field]) ? source[field] : target?.[field];
    merged[field] = value === undefined ? null : value;
  }
  return merged;
}

const canon = (value) =>
  value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value).trim();

/** Only the merged values that differ from what the row holds now (an empty
 *  text and nothing at all count as the same). */
export function changedCore(row, merged) {
  const changes = {};
  for (const [field, value] of Object.entries(merged)) {
    if (canon(row?.[field]) !== canon(value)) changes[field] = value;
  }
  return changes;
}

export const namespaceLabel = (namespace) =>
  namespace === 'growth' ? 'Growth Club' : namespace === 'projects' ? 'Neveřejné' : 'Veřejné';

/**
 * May two link groups become one? Each is the list of namespaces its rows
 * live in. A group holds at most one row per section, so they must not share
 * a section. Returns the shared namespace, or null when they can be joined.
 */
export const groupConflict = (sourceNamespaces, targetNamespaces) =>
  sourceNamespaces.find((namespace) => targetNamespaces.includes(namespace)) ?? null;
