import express from "express";
import cors from "cors";
import compression from "compression";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import OpenAI from "openai";
import axios from "axios";
import * as cheerio from "cheerio";
import multer from "multer";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import AdmZip from "adm-zip";
import db, { initDatabase } from "./db.js";
import {
  normalizeNotificationEmail,
} from "./submission-notifications.js";
import { notifyAdmins, notifyPublicSubmission } from "./email.js";
import {
  getFieldOptionCatalogScope,
  hasDuplicateFieldOptionValue,
  hasFixedFieldOptionValue,
  normalizeFieldOptionScope,
  normalizeFieldOptionValue,
} from "./field-options.js";
import {
  otherNamespaces,
  isLinkableNamespace,
  resolveTable,
  pickCoreFields,
  isValidSectionLinkRequest,
} from "./section-linking.js";
import { companyStructureWithoutFields } from "./subject-structure.js";
import {
  DEAL_TYPES,
  DEAL_NAMESPACES,
  dealNamespaceLabel,
  isDealType,
  entityDisplayName,
  isValidDealRequest,
  MIN_DEAL_MEMBERS,
  resolveDealTarget,
} from "./deal-linking.js";
import {
  MIN_SUBJECT_IDENTITIES,
  pickSubjectSharedFields,
  SUBJECT_NAMESPACES,
  SUBJECT_ROLES,
  isSubjectRole,
  isValidSubjectRequest,
  subjectCommissionSummary,
  subjectIdentityKey,
  subjectNamespaceLabel,
} from "./subject-identity.js";
import { cascadesArchiveToSubject } from "./archive-cascade.js";
import { reenterRequestContext, requestContextMiddleware } from "./safety/context.js";
import { registerSafetyRoutes } from "./safety/routes.js";
import { JARVIS_MENTION, registerJarvisRoutes } from "./jarvis/routes.js";
import { createLoginGuard, lockedMessage } from "./login-guard.js";
import { activityListFields } from "./list-fields.js";
import { registerAresRoutes } from "./ares.js";
import { registerPaletteAiRoutes } from "./palettes/aiPalette.js";
import { registerUiStyleRoutes } from "./ui-styles/routes.js";
import { readVisibility, sharedPalettesFromDb, sharedPalettesFromUsers } from "./palettes/sharing.js";
import { readGradients } from "./palettes/gradients.js";
import {
  changedCore,
  findLinkCandidates,
  groupConflict,
  mergeLinkedCore,
  namespaceLabel,
  scopeAllowsNamespace,
  toCandidate,
} from "./section-link-match.js";
import { registerFinanceRoutes } from "./finance/routes.js";
import { registerDocumentOverviewRoutes } from "./documents/overview.js";
import { registerTaskRoutes } from "./tasks/routes.js";
import { dataChangeMiddleware } from "./tasks/events.js";
import { registerBugReportRoutes } from "./bugs/routes.js";
import { openAiUsageTokens, recordAiUsage, recordBraveQuota } from "./finance/usage.js";

dotenv.config();

const openai = process.env.OPENAI_API_KEY 
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 3004;

// JWT Secret - MUST be set in production
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET && process.env.NODE_ENV === 'production') {
  console.error('FATAL: JWT_SECRET environment variable is required in production');
  process.exit(1);
}
const EFFECTIVE_JWT_SECRET = JWT_SECRET || 'walter-dev-secret-local-only';
const VALID_ACCESS_SCOPES = new Set(['all', 'standard', 'projects', 'growth']);

const normalizeAccessScope = (value) => {
  if (VALID_ACCESS_SCOPES.has(value)) {
    return value;
  }

  return 'all';
};

const toAuthUser = (user) => ({
  id: user.id,
  username: user.username,
  role: user.role,
  accessScope: normalizeAccessScope(user.accessScope ?? user.access_scope),
});

const serializeManagedUser = (user) => ({
  ...toAuthUser(user),
  notificationEmail: user.notificationEmail ?? user.notification_email ?? null,
  createdAt: user.createdAt ?? user.created_at ?? null,
  updatedAt: user.updatedAt ?? user.updated_at ?? null,
  createdByUserId: user.createdByUserId ?? user.created_by_user_id ?? null,
  updatedByUserId: user.updatedByUserId ?? user.updated_by_user_id ?? null,
});

const getRequestActorUserId = (req) => {
  const parsed = Number(req?.user?.id);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const createAuditedJsonRecord = (data, actorUserId, explicitCreatedAt) => {
  const now = new Date().toISOString();
  const normalizedActorUserId = getRequestActorUserId({ user: { id: actorUserId } });
  return {
    ...data,
    created_at: typeof explicitCreatedAt === 'string' && explicitCreatedAt ? explicitCreatedAt : now,
    updated_at: now,
    ...(normalizedActorUserId ? {
      created_by_user_id: normalizedActorUserId,
      updated_by_user_id: normalizedActorUserId,
    } : {}),
  };
};

const updateAuditedJsonRecord = (existing, updates, actorUserId) => {
  const normalizedActorUserId = getRequestActorUserId({ user: { id: actorUserId } });
  return {
    ...existing,
    ...updates,
    created_at: existing?.created_at ?? new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...(normalizedActorUserId ? {
      created_by_user_id: existing?.created_by_user_id ?? normalizedActorUserId,
      updated_by_user_id: normalizedActorUserId,
    } : {}),
  };
};

const normalizeAssignedUserIds = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0))];
};

const applyAssignmentPayload = async (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }

  if (!Object.prototype.hasOwnProperty.call(payload, 'assigned_user_ids')) {
    return payload;
  }

  const assignedUserIds = normalizeAssignedUserIds(payload.assigned_user_ids);
  if (assignedUserIds.length === 0) {
    return {
      ...payload,
      assigned_user_ids: [],
      assigned_to: null,
    };
  }

  const result = await db.query(
    'SELECT id, username FROM users WHERE id = ANY($1::int[]) ORDER BY username',
    [assignedUserIds]
  );
  const usernames = result.rows.map((row) => row.username).filter(Boolean);

  return {
    ...payload,
    assigned_user_ids: result.rows.map((row) => row.id),
    assigned_to: usernames.length > 0 ? usernames.join(', ') : null,
  };
};

// Middleware to authenticate token
const authenticateToken = (req, res, next) => {
  if (req.method === 'OPTIONS') {
    return next();
  }

  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.status(401).json({ error: 'Authentication required' });

  jwt.verify(token, EFFECTIVE_JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
};

// Middleware to require specific roles
const requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') {
      return next();
    }

    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
};

const requireAccessScope = (...allowedScopes) => {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') {
      return next();
    }

    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const accessScope = normalizeAccessScope(req.user.accessScope ?? req.user.access_scope);
    if (!allowedScopes.includes(accessScope)) {
      return res.status(403).json({ error: 'Insufficient scope permissions' });
    }

    next();
  };
};

// Optional auth - attaches user if token present, but doesn't require it
const rejectViewerWrites = (req, res, next) => {
  if (req.method === 'OPTIONS' || req.method === 'GET') {
    return next();
  }
  if (req.user && req.user.role === 'viewer') {
    return res.status(403).json({ error: 'Viewer accounts cannot modify data' });
  }
  next();
};

// Optional auth - attaches user if token present, but doesn't require it
const optionalAuth = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (token) {
    jwt.verify(token, EFFECTIVE_JWT_SECRET, (err, user) => {
      if (!err) {
        req.user = user;
      }
      next();
    });
  } else {
    next();
  }
};

// Access is checked against the catalog the scope belongs to, not the scope
// itself: Veřejné and Growth Club share one catalog, so a Growth-only user has
// to be able to manage it as well.
const canAccessFieldOptionScope = (user, scope) => {
  const catalogScope = getFieldOptionCatalogScope(scope);
  if (!catalogScope || !user) {
    return false;
  }

  const accessScope = normalizeAccessScope(user.accessScope ?? user.access_scope);
  if (accessScope === 'all') {
    return true;
  }

  const userCatalogScope = getFieldOptionCatalogScope(accessScope === 'projects' ? 'project' : accessScope);
  return userCatalogScope === catalogScope;
};

const requireFieldOptionScopeAccess = (req, res, scope, { write = false } = {}) => {
  const normalizedScope = normalizeFieldOptionScope(scope);
  if (!normalizedScope) {
    res.status(400).json({ error: 'Invalid field option scope' });
    return null;
  }

  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return null;
  }

  if (write && req.user.role === 'viewer') {
    res.status(403).json({ error: 'Viewer accounts cannot modify data' });
    return null;
  }

  if (!canAccessFieldOptionScope(req.user, normalizedScope)) {
    res.status(403).json({ error: 'Insufficient scope permissions' });
    return null;
  }

  return normalizedScope;
};

[
  /^\/partners(?=\/|$)/,
  /^\/clients(?=\/|$)/,
  /^\/tipers(?=\/|$)/,
  /^\/api\/partner-(entities|commissions)(?=\/|$)/,
  /^\/api\/client-(entities|commissions)(?=\/|$)/,
  /^\/api\/tiper-(entities|commissions)(?=\/|$)/,
].forEach((pathPattern) => {
  app.use(pathPattern, authenticateToken, requireAccessScope('all', 'standard'), rejectViewerWrites);
});

app.use(/^\/api\/projects(?=\/|$)/, authenticateToken, requireAccessScope('all', 'projects'), rejectViewerWrites);
app.use(/^\/api\/growth(?=\/|$)/, authenticateToken, requireAccessScope('all', 'growth'), rejectViewerWrites);

// The Neveřejné and Growth Club subjects' own routes (documents, folders,
// notes) follow the same scope rule as their sections' API.
app.use(/^\/project-(clients|partners|tipers)(?=\/|$)/, authenticateToken, requireAccessScope('all', 'projects'), rejectViewerWrites);
app.use(/^\/growth-(clients|partners|tipers)(?=\/|$)/, authenticateToken, requireAccessScope('all', 'growth'), rejectViewerWrites);

// A document belongs to one subject: opening, changing or sharing it by its id
// needs the same section access as the subject itself (Budoucí funkce: anyone),
// and a viewer may open it but not change it. The public viewing link
// (/documents/public/:token) is not matched.
const documentScopes = (entityType = "") => {
  if (entityType === "future-functions") return null;
  if (entityType.startsWith("project-")) return ["all", "projects"];
  if (entityType.startsWith("growth-")) return ["all", "growth"];
  return ["all", "standard"];
};
app.use(/^\/documents\/\d+(?=\/|$)/, authenticateToken, rejectViewerWrites, async (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  try {
    const id = Number(/^\/documents\/(\d+)/.exec(req.originalUrl)?.[1]);
    const doc = db.isPostgres() ? await db.getDocumentById(id) : findDocumentInStore(readDb(), id);
    const allowed = doc ? documentScopes(doc.entityType ?? doc.entity_type) : null;
    if (allowed && !allowed.includes(normalizeAccessScope(req.user.accessScope ?? req.user.access_scope))) {
      return res.status(403).json({ error: "Insufficient scope permissions" });
    }
    next();
  } catch (error) {
    next(error);
  }
});

// A note hangs off a subject just like a document, so editing or deleting it by
// its id follows the same rule. DELETE /notes/:id has no author check, so
// without this any signed-in user could delete any note in any section.
app.use(/^\/notes\/\d+(?=\/|$)/, authenticateToken, rejectViewerWrites, async (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  try {
    const id = Number(/^\/notes\/(\d+)/.exec(req.originalUrl)?.[1]);
    const note = db.isPostgres() ? await db.getNoteById(id) : (readDb().notes || []).find((item) => item.id === id);
    const allowed = note ? documentScopes(note.entityType ?? note.entity_type) : null;
    if (allowed && !allowed.includes(normalizeAccessScope(req.user.accessScope ?? req.user.access_scope))) {
      return res.status(403).json({ error: "Insufficient scope permissions" });
    }
    next();
  } catch (error) {
    next(error);
  }
});

// File-based storage (development mode)
const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "db.json");
const SEED_FILE = process.env.SEED_FILE || path.resolve(process.cwd(), "db.json");

const FUTURE_FUNCTION_DEFAULTS = {
  name: "Nová funkce",
  priority: "Medium",
  complexity: "Moderate",
  phase: "Medium Term",
  info: "",
  status: "Planned",
  archived: false,
  completedAt: null
};

// The only writable columns on future_functions. Rows handed to the client carry
// display-only extras — the activity_* fields the grid attaches for the change
// dots — and both the grid and the detail panel round-trip the whole row back on
// save. Without this filter those extras become `SET "activity_scope" = $1` on a
// table that has no such column, and the whole write fails with a 500.
const FUTURE_FUNCTION_FIELDS = Object.keys(FUTURE_FUNCTION_DEFAULTS);

const pickFutureFunctionFields = (body) => {
  const source = body !== null && typeof body === "object" && !Array.isArray(body) ? body : {};
  const picked = {};
  for (const field of FUTURE_FUNCTION_FIELDS) {
    if (source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
};

// Valid record statuses for partners, clients, tipers
const VALID_RECORD_STATUSES = ["accepted", "pending", "archived"];

const PALETTE_COLOR_KEYS = [
  "primary",
  "accent",
  "background",
  "surface",
  "text",
  "muted",
  "border"
];

const PALETTE_TYPOGRAPHY_KEYS = [
  "heading",
  "subheading",
  "body"
];

const DEFAULT_TYPOGRAPHY = {
  heading: "'Inter', system-ui, sans-serif",
  subheading: "'Poppins', 'Segoe UI', sans-serif",
  body: "'Inter', system-ui, sans-serif"
};

const DEFAULT_PALETTES = [
  {
    id: 1,
    name: "Walter Light",
    mode: "light",
    colors: {
      primary: "hsl(221, 83%, 55%)",
      accent: "hsl(172, 66%, 45%)",
      background: "hsl(210, 33%, 98%)",
      surface: "hsl(0, 0%, 100%)",
      text: "hsl(224, 33%, 16%)",
      muted: "hsl(220, 12%, 46%)",
      border: "hsl(214, 32%, 89%)"
    },
    typography: { ...DEFAULT_TYPOGRAPHY },
    is_active: true
  },
  {
    id: 2,
    name: "Walter Dark",
    mode: "dark",
    colors: {
      primary: "hsl(217, 86%, 65%)",
      accent: "hsl(162, 87%, 60%)",
      background: "hsl(222, 47%, 11%)",
      surface: "hsl(218, 39%, 14%)",
      text: "hsl(210, 40%, 96%)",
      muted: "hsl(215, 20%, 65%)",
      border: "hsl(220, 23%, 28%)"
    },
    typography: { ...DEFAULT_TYPOGRAPHY },
    is_active: true
  }
];

const DOCUMENT_ENTITY_TYPES = new Set([
  "clients",
  "partners",
  "tipers",
  "future-functions",
  "project-clients",
  "project-partners",
  "project-tipers",
  "growth-clients",
  "growth-partners",
  "growth-tipers"
]);

// Map URL entity names to JSON store keys / Postgres table names
const ENTITY_STORE_KEY = {
  "future-functions": "futureFunctions"
};
const ENTITY_TABLE_NAME = {
  "future-functions": "future_functions"
};
const ENTITY_PARENT_TABLES = {
  partners: ["partners", "partner_entities", "partner_commissions"],
  clients: ["clients", "client_entities", "client_commissions"],
  tipers: ["tipers", "tiper_entities", "tiper_commissions"],
  "future-functions": ["future_functions"],
  "project-partners": ["project_partner_entities", "project_partner_commissions"],
  "project-clients": ["project_client_entities", "project_client_commissions"],
  "project-tipers": ["project_tiper_entities", "project_tiper_commissions"],
  "growth-partners": ["growth_partner_entities", "growth_partner_commissions"],
  "growth-clients": ["growth_client_entities", "growth_client_commissions"],
  "growth-tipers": ["growth_tiper_entities", "growth_tiper_commissions"]
};
const ENTITY_PARENT_STORE_KEYS = {
  partners: ["partners", "partner_entities", "partner_commissions"],
  clients: ["clients", "client_entities", "client_commissions"],
  tipers: ["tipers", "tiper_entities", "tiper_commissions"],
  "future-functions": ["futureFunctions"],
  "project-partners": ["project_partner_entities", "project_partner_commissions"],
  "project-clients": ["project_client_entities", "project_client_commissions"],
  "project-tipers": ["project_tiper_entities", "project_tiper_commissions"],
  "growth-partners": ["growth_partner_entities", "growth_partner_commissions"],
  "growth-clients": ["growth_client_entities", "growth_client_commissions"],
  "growth-tipers": ["growth_tiper_entities", "growth_tiper_commissions"]
};
const getStoreKey = (entity) => ENTITY_STORE_KEY[entity] || entity;
const getTableName = (entity) => ENTITY_TABLE_NAME[entity] || entity;
const getParentTables = (entity) => ENTITY_PARENT_TABLES[entity] || [getTableName(entity)];
const getParentStoreKeys = (entity) => ENTITY_PARENT_STORE_KEYS[entity] || [getStoreKey(entity)];
const MAX_DOCUMENT_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_SIZE_BYTES }
});

// Busboy hands multer an uploaded file's name as latin1 while browsers send
// UTF-8, so "Smlouva č. 2.pdf" arrived garbled. Re-decode a name that is all
// latin1, unless that breaks it (names typed into forms are already fine).
const uploadedFilename = (raw) => {
  const name = String(raw ?? "");
  if (/[^\u0000-\u00ff]/.test(name)) return name;
  const decoded = Buffer.from(name, "latin1").toString("utf8");
  return decoded.includes("\uFFFD") ? name : decoded;
};

const sanitizeFilename = (value) => {
  if (typeof value !== "string" || !value.trim()) {
    return "document";
  }
  // Prevent directory traversal and trim length
  const safe = path.basename(value).replace(/[\r\n]/g, "").trim();
  return safe.length > 180 ? safe.slice(-180) : safe;
};

const DIRECTORY_MIME_TYPE = "inode/directory";

const getDocumentItemKind = (doc) => doc?.itemKind ?? doc?.item_kind ?? ((doc?.mimeType ?? doc?.mime_type) === DIRECTORY_MIME_TYPE ? "folder" : "file");

const normalizeDocumentParentId = (value) => {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseDocumentParentId = (value) => {
  if (value === null || value === undefined || value === "") {
    return { parentId: null };
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return { error: "Invalid parent folder id" };
  }

  return { parentId: parsed };
};

const DOCUMENT_LABEL_COLORS = new Set(["red", "yellow", "green", "blue", "purple", "orange", "grey", "black"]);

const parseDocumentLabelColor = (value) => {
  if (value === null || value === undefined || value === "") {
    return { labelColor: null };
  }

  let entries;
  if (Array.isArray(value)) {
    entries = value;
  } else if (typeof value === "string") {
    entries = value.split(",");
  } else {
    return { error: "Invalid document label color" };
  }

  const normalized = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      return { error: "Invalid document label color" };
    }
    const trimmed = entry.trim().toLowerCase();
    if (!trimmed) {
      continue;
    }
    if (!DOCUMENT_LABEL_COLORS.has(trimmed)) {
      return { error: "Invalid document label color" };
    }
    if (!normalized.includes(trimmed)) {
      normalized.push(trimmed);
    }
  }

  if (normalized.length === 0) {
    return { labelColor: null };
  }

  return { labelColor: normalized.join(",") };
};

const isFolderDocument = (doc) => getDocumentItemKind(doc) === "folder";

const stripDocumentData = (doc) => {
  if (!doc) {
    return null;
  }

  return {
    id: doc.id,
    entityType: doc.entityType ?? doc.entity_type,
    entityId: doc.entityId ?? doc.entity_id,
    itemKind: getDocumentItemKind(doc),
    parentId: normalizeDocumentParentId(doc.parentId ?? doc.parent_id),
    filename: doc.filename,
    mimeType: doc.mimeType ?? doc.mime_type,
    sizeBytes: Number(doc.sizeBytes ?? doc.size_bytes ?? 0),
    createdAt: doc.createdAt ?? doc.created_at,
    updatedAt: doc.updatedAt ?? doc.updated_at ?? null,
    archivedAt: doc.archivedAt ?? doc.archived_at ?? null,
    labelColor: doc.labelColor ?? doc.label_color ?? null,
    noteId: doc.noteId ?? doc.note_id ?? null
  };
};

const ensureDocumentsCollection = (store) => {
  if (!Array.isArray(store.documents)) {
    store.documents = [];
  }
};

const nextDocumentId = (store) => {
  ensureDocumentsCollection(store);
  return store.documents.reduce((max, doc) => Math.max(max, Number(doc.id) || 0), 0) + 1;
};

const findDocumentInStore = (store, id) => {
  ensureDocumentsCollection(store);
  return store.documents.find((doc) => Number(doc.id) === id) ?? null;
};

const findDocumentChildrenInStore = (store, parentId) => {
  ensureDocumentsCollection(store);
  const normalizedParentId = normalizeDocumentParentId(parentId);
  return store.documents.filter((doc) => normalizeDocumentParentId(doc.parentId) === normalizedParentId);
};

const collectDocumentDescendantIds = (store, rootId) => {
  const pending = [Number(rootId)];
  const visited = new Set();

  while (pending.length > 0) {
    const currentId = pending.pop();
    if (!currentId || visited.has(currentId)) {
      continue;
    }

    visited.add(currentId);
    const children = findDocumentChildrenInStore(store, currentId);
    for (const child of children) {
      pending.push(Number(child.id));
    }
  }

  return visited;
};

const removeDocumentFromStore = (store, id) => {
  ensureDocumentsCollection(store);
  const root = findDocumentInStore(store, id);
  if (!root) {
    return null;
  }

  const idsToRemove = collectDocumentDescendantIds(store, id);
  store.documents = store.documents.filter((doc) => !idsToRemove.has(Number(doc.id)));
  return root;
};

const isDocumentDescendantInStore = (store, ancestorId, descendantId) => {
  return collectDocumentDescendantIds(store, ancestorId).has(Number(descendantId));
};

const validateDocumentParentInStore = (store, entity, entityId, parentId, movingDocumentId = null) => {
  if (parentId === null) {
    return { ok: true, parent: null };
  }

  const parent = findDocumentInStore(store, parentId);
  if (!parent) {
    return { ok: false, status: 404, message: "Parent folder not found" };
  }

  if (parent.entityType !== entity || Number(parent.entityId) !== Number(entityId)) {
    return { ok: false, status: 400, message: "Parent folder belongs to a different record" };
  }

  if (!isFolderDocument(parent)) {
    return { ok: false, status: 400, message: "Parent item must be a folder" };
  }

  if (movingDocumentId && (Number(parent.id) === Number(movingDocumentId) || isDocumentDescendantInStore(store, movingDocumentId, parent.id))) {
    return { ok: false, status: 400, message: "Cannot move a folder into itself or one of its descendants" };
  }

  return { ok: true, parent };
};

const isDocumentEntity = (value = "") => DOCUMENT_ENTITY_TYPES.has(value);

const DEFAULT_CHAT_MODEL = "gpt-4o-mini";
const DEFAULT_PROVIDER = "openai";
const SUPPORTED_PROVIDERS = {
  openai: "openai",
  claude: "claude"
};

const parseChatRequest = body => {
  const payload = typeof body === "object" && body !== null ? body : {};
  const messages = Array.isArray(payload.messages) ? payload.messages : null;
  const model = typeof payload.model === "string" && payload.model ? payload.model : DEFAULT_CHAT_MODEL;
  const provider = typeof payload.provider === "string" && payload.provider in SUPPORTED_PROVIDERS
    ? payload.provider
    : DEFAULT_PROVIDER;
  const responseStyle = typeof payload.responseStyle === "string" ? payload.responseStyle : "concise";
  const useWebSearch = Boolean(payload.useWebSearch);
  const maxTokens = typeof payload.maxTokens === "number" && payload.maxTokens > 0 ? payload.maxTokens : 8000;
  return { messages, model, provider, responseStyle, useWebSearch, maxTokens };
};

const buildStyleInstruction = responseStyle => (
  responseStyle === "concise"
    ? "Keep answers concise and helpful. Be brief but accurate."
    : "Provide detailed, comprehensive answers. Explain concepts thoroughly with examples when relevant."
);

const buildSystemMessage = ({ model, provider, responseStyle, useWebSearch }) => {
  const currentDate = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric"
  });

  const providerLabel = provider === SUPPORTED_PROVIDERS.claude ? "Claude (Anthropic)" : "OpenAI";

  const intro = `You are the Walter System in-app assistant. Today's date is ${currentDate}. You are accessed via the ${providerLabel} API using the model name: ${model}. ` +
    `If a user asks what model you are, state the exact model string "${model}" and that you are provided by ${providerLabel}. Avoid speculating about other products (like ChatGPT web). `;
  const webSearchInstruction = useWebSearch
    ? "You have access to web search that fetches FULL webpage content. ALWAYS use web search for: current events, recent sports stats, weather, news, today's information, dates, or anything time-sensitive. Don't rely on your training data for current information - search the web! "
    : "";

  return {
    role: "system",
    content: intro + webSearchInstruction + buildStyleInstruction(responseStyle)
  };
};

const shouldUseResponsesApi = model => {
  const normalized = model.toLowerCase();
  return normalized.includes("gpt-5-pro") || normalized.includes("gpt-6-pro");
};

const isRestrictedModelName = model => (
  model.startsWith("o1") ||
  model.startsWith("o3") ||
  model.toLowerCase().includes("gpt-5")
);

const buildStandardChatParams = ({ model, messagesWithSystem, useWebSearch, maxTokens = 8000 }) => {
  const params = { model, messages: messagesWithSystem };

  if (useWebSearch) {
    params.tools = [webSearchTool];
    params.tool_choice = "auto";
  }

  const restricted = isRestrictedModelName(model);

  if (restricted) {
    params.max_completion_tokens = Math.min(maxTokens, 4000);
    delete params.tools;
    delete params.tool_choice;
  } else {
    params.temperature = 0.7;
    params.max_tokens = maxTokens;
  }

  return { params, restricted };
};

const buildFollowUpParams = ({ model, messages, maxTokens = 8000 }) => {
  const params = { model, messages };
  if (isRestrictedModelName(model)) {
    params.max_completion_tokens = Math.min(maxTokens, 4000);
  } else {
    params.temperature = 0.7;
    params.max_tokens = maxTokens;
  }
  return params;
};

const executeWebSearchToolCall = async toolCall => {
  try {
    const args = JSON.parse(toolCall.function.arguments);
    const searchResults = await searchWeb(args.query, args.max_results || 3);
    const resultsText = searchResults.map((result, index) => {
      let text = `${index + 1}. ${result.title}\n   URL: ${result.url}\n   Description: ${result.description}`;
      if (result.content) {
        text += `\n   Content: ${result.content}`;
      }
      return text;
    }).join('\n\n');

    return {
      role: "tool",
      tool_call_id: toolCall.id,
      content: `Search results for "${args.query}":\n\n${resultsText}`
    };
  } catch (error) {
    console.error("Web search error:", error);
    return {
      role: "tool",
      tool_call_id: toolCall.id,
      content: `Error performing web search: ${error.message}`
    };
  }
};

const processToolCalls = async ({ assistantMessage, baseConversation, model, maxTokens = 8000 }) => {
  if (!assistantMessage?.tool_calls || assistantMessage.tool_calls.length === 0) {
    return null;
  }

  const conversation = [...baseConversation, assistantMessage];

  for (const toolCall of assistantMessage.tool_calls) {
    if (toolCall.function?.name === "web_search") {
      const toolMessage = await executeWebSearchToolCall(toolCall);
      conversation.push(toolMessage);
    }
  }

  const followUpParams = buildFollowUpParams({ model, messages: conversation, maxTokens });
  if (!openai) {
    throw new Error("OpenAI client not initialized. Please set OPENAI_API_KEY environment variable.");
  }
  const completion = await openai.chat.completions.create(followUpParams);
  return {
    completion,
    responseMessage: completion.choices?.[0]?.message?.content ?? ""
  };
};

const ensureNonEmptyResponse = (responseMessage, model, completion) => {
  if (responseMessage && responseMessage.trim().length > 0) {
    return responseMessage;
  }
  console.error("Empty response received from API. Model:", model, "Completion:", completion);
  return "I apologize, but I received an empty response. Please try again or rephrase your question.";
};

const runResponsesApiFlow = async ({ model, messagesWithSystem }) => {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      input: messagesWithSystem
    })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData?.error?.message || `Responses API error: ${response.status}`);
  }

  const data = await response.json();

  let responseMessage = null;

  if (typeof data.response === "string") {
    responseMessage = data.response;
  }

  if (!responseMessage && data.data?.text) {
    responseMessage = data.data.text;
  }

  if (!responseMessage && Array.isArray(data.output)) {
    for (const item of data.output) {
      if (item.type === "message") {
        if (Array.isArray(item.content)) {
          const textParts = item.content
            .filter(chunk => chunk?.type === "text" && chunk?.text)
            .map(chunk => chunk.text)
            .join("");
          if (textParts) {
            responseMessage = textParts;
            break;
          }
        } else if (typeof item.content === "string") {
          responseMessage = item.content;
          break;
        }
      }

      if (!responseMessage && item.text) {
        responseMessage = item.text;
        break;
      }
    }
  }

  if (!responseMessage && data.choices?.[0]?.message?.content) {
    responseMessage = data.choices[0].message.content;
  }

  if (!responseMessage && data.content) {
    responseMessage = data.content;
  }

  if (!responseMessage) {
    console.error("Could not extract response from Responses API. Full data structure keys:", Object.keys(data));
    responseMessage = `[Debug] Unable to parse response. Received: ${JSON.stringify(data).substring(0, 200)}...`;
  }

  if (typeof responseMessage !== "string") {
    responseMessage = JSON.stringify(responseMessage);
  }

  const completion = {
    choices: [{ message: { content: responseMessage } }],
    usage: data.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  };

  return { completion, responseMessage, model };
};

const runStandardChatFlow = async ({ model, messagesWithSystem, useWebSearch, maxTokens = 8000 }) => {
  const { params, restricted } = buildStandardChatParams({ model, messagesWithSystem, useWebSearch, maxTokens });
  if (!openai) {
    throw new Error("OpenAI client not initialized. Please set OPENAI_API_KEY environment variable.");
  }
  const completion = await openai.chat.completions.create(params);

  const assistantMessage = completion.choices?.[0]?.message ?? {};
  let responseMessage = assistantMessage.content ?? "";

  if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
    const toolCallResult = await processToolCalls({
      assistantMessage,
      baseConversation: messagesWithSystem,
      model,
      maxTokens
    });

    if (toolCallResult) {
      return toolCallResult;
    }
  }

  return { completion, responseMessage, restricted, model: completion.model || model };
};

const CLAUDE_DEFAULT_MODEL = "claude-sonnet-4-5";
const CLAUDE_MODEL_FALLBACKS = {
  "claude-sonnet-4-5": [
    "claude-sonnet-4-5",
    "claude-3-5-sonnet-20241022",
    "claude-3-haiku-20240307"
  ]
};

const normalizeClaudeMessages = messages => {
  if (!Array.isArray(messages)) return [];

  return messages
    .map(msg => {
      if (msg.role === "assistant" || msg.role === "user") {
        return {
          role: msg.role,
          content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "")
        };
      }
      return null;
    })
    .filter(Boolean);
};

const ensureUserFirstMessage = claudeMessages => {
  if (claudeMessages.length === 0) {
    throw new Error("Claude requires at least one user message");
  }

  if (claudeMessages[0].role !== "user") {
    throw new Error("Claude messages must start with a user role");
  }
};

const callClaudeRequest = async ({ model, systemPrompt, chatMessages, maxTokens = 8000, useWebSearch = false }) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error("Claude API key not configured (ANTHROPIC_API_KEY)");
  }

  const mappedModel = model || CLAUDE_DEFAULT_MODEL;
  console.log("Claude API call with maxTokens:", maxTokens, "model:", mappedModel);
  const claudeMessages = normalizeClaudeMessages(chatMessages);
  ensureUserFirstMessage(claudeMessages);

  const requestBody = {
    model: mappedModel,
    max_tokens: maxTokens,
    system: typeof systemPrompt === "string" ? systemPrompt : undefined,
    messages: claudeMessages
  };

  // Add web search tool if enabled
  if (useWebSearch && process.env.BRAVE_SEARCH_API_KEY) {
    requestBody.tools = [{
      name: "web_search",
      description: "Search the web for current information, news, facts, or any real-time data. Returns full webpage content.",
      input_schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query to look up on the web"
          }
        },
        required: ["query"]
      }
    }];
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json"
    },
    body: JSON.stringify(requestBody)
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const message = errorData?.error?.message || `Claude API error: ${response.status}`;
    const err = new Error(message);
    const type = errorData?.error?.type;
    const text = typeof message === "string" ? message.toLowerCase() : "";
    err.isClaudeModelFallbackError = type === "model_not_found" || text.includes("model");
    err.details = errorData;
    err.status = response.status;
    throw err;
  }

  const data = await response.json();

  let text = "";
  let toolUse = null;

  if (Array.isArray(data.content)) {
    for (const block of data.content) {
      if (block.type === "text" && typeof block.text === "string") {
        text += block.text;
      }
      if (block.type === "tool_use") {
        toolUse = block;
      }
    }
  }

  // If Claude wants to use a tool, execute it and make a follow-up request
  if (toolUse && useWebSearch) {
    console.log("Claude requested tool use:", toolUse.name, "with input:", toolUse.input);
    
    let toolResult = "";
    if (toolUse.name === "web_search" && toolUse.input?.query) {
      try {
        const searchResults = await searchWeb(toolUse.input.query);
        toolResult = JSON.stringify(searchResults, null, 2);
      } catch (error) {
        toolResult = `Error performing web search: ${error.message}`;
      }
    }

    // Make follow-up request with tool result
    const followUpMessages = [
      ...claudeMessages,
      {
        role: "assistant",
        content: data.content
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: toolResult
          }
        ]
      }
    ];

    const followUpResponse = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: mappedModel,
        max_tokens: maxTokens,
        system: typeof systemPrompt === "string" ? systemPrompt : undefined,
        messages: followUpMessages,
        tools: requestBody.tools
      })
    });

    if (!followUpResponse.ok) {
      const errorData = await followUpResponse.json().catch(() => ({}));
      throw new Error(errorData?.error?.message || `Claude follow-up API error: ${followUpResponse.status}`);
    }

    const followUpData = await followUpResponse.json();
    text = "";
    if (Array.isArray(followUpData.content)) {
      for (const block of followUpData.content) {
        if (block.type === "text" && typeof block.text === "string") {
          text += block.text;
        }
      }
    }

    const usage = data.usage || { input_tokens: 0, output_tokens: 0 };
    const followUpUsage = followUpData.usage || { input_tokens: 0, output_tokens: 0 };
    return {
      completion: {
        choices: [{ message: { content: text } }],
        usage: {
          prompt_tokens: (usage.input_tokens || 0) + (followUpUsage.input_tokens || 0),
          completion_tokens: (usage.output_tokens || 0) + (followUpUsage.output_tokens || 0),
          total_tokens: (usage.input_tokens || 0) + (usage.output_tokens || 0) + (followUpUsage.input_tokens || 0) + (followUpUsage.output_tokens || 0)
        }
      },
      responseMessage: text,
      model: mappedModel
    };
  }

  const usage = data.usage || { input_tokens: 0, output_tokens: 0 };

  return {
    completion: {
      choices: [{ message: { content: text } }],
      usage: {
        prompt_tokens: usage.input_tokens || 0,
        completion_tokens: usage.output_tokens || 0,
        total_tokens: (usage.input_tokens || 0) + (usage.output_tokens || 0)
      }
    },
    responseMessage: text,
    model: mappedModel
  };
};

const callClaude = async ({ model, ...rest }) => {
  const attempts = CLAUDE_MODEL_FALLBACKS[model] || [model];
  let lastError = null;

  for (const attempt of attempts) {
    try {
      return await callClaudeRequest({ ...rest, model: attempt });
    } catch (error) {
      lastError = error;
      if (!error?.isClaudeModelFallbackError) {
        throw error;
      }
      console.warn(`Claude model "${attempt}" failed (${error.message}). Trying fallback if available...`);
    }
  }

  throw lastError ?? new Error("Claude request failed");
};

async function fetchWebpageContent(url, maxLength = 3000) {
  try {
    const response = await axios.get(url, {
      timeout: 5000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
      }
    });

    const $ = cheerio.load(response.data);
    $("script, style, nav, footer, header, iframe, noscript").remove();

    let content = "";
    const selectors = ["article", "main", ".content", "#content", ".post-content", ".entry-content", "body"];

    for (const selector of selectors) {
      const element = $(selector);
      if (element.length > 0) {
        content = element.text();
        break;
      }
    }

    if (!content) {
      content = $("body").text();
    }

    content = content
      .replaceAll(/\s+/g, " ")
      .replaceAll(/\n+/g, "\n")
      .trim();

    if (content.length > maxLength) {
      content = content.substring(0, maxLength) + "...";
    }

    return content;
  } catch (error) {
    console.error(`Failed to fetch ${url}:`, error.message);
    return null;
  }
}

async function searchWeb(query, maxResults = 3, fetchContent = true) {
  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY;

  if (!braveApiKey || braveApiKey === "your_brave_search_api_key_here") {
    throw new Error("Brave Search API key not configured. Get one at https://brave.com/search/api/");
  }

  try {
    const response = await axios.get("https://api.search.brave.com/res/v1/web/search", {
      params: {
        q: query,
        count: maxResults
      },
      headers: {
        Accept: "application/json",
        "Accept-Encoding": "gzip",
        "X-Subscription-Token": braveApiKey
      }
    });

    recordAiUsage({ provider: "brave", feature: "web_search", units: 1 });
    recordBraveQuota(response.headers);

    const results = response.data.web?.results || [];
    const enrichedResults = [];
    for (const result of results) {
      const enrichedResult = {
        title: result.title,
        url: result.url,
        description: result.description,
        snippet: result.extra_snippets?.join(" ") || result.description
      };

      if (fetchContent) {
        const content = await fetchWebpageContent(result.url);
        if (content) {
          enrichedResult.content = content;
        }
      }

      enrichedResults.push(enrichedResult);
    }

    return enrichedResults;
  } catch (error) {
    console.error("Brave Search error:", error.response?.data || error.message);
    throw new Error(`Web search failed: ${error.message}`);
  }
}

const webSearchTool = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the web and fetch actual webpage content for CURRENT, UP-TO-DATE information. This tool fetches full webpage content. YOU MUST USE THIS for: current sports statistics/scores, weather forecasts, today's news, recent events, current season data, or ANY time-sensitive information. Your training data is outdated - always search for current information!",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The search query to find information on the web"
        },
        max_results: {
          type: "number",
          description: "Maximum number of search results to return (default: 5)",
          default: 5
        }
      },
      required: ["query"]
    }
  }
};

// Initialize database
if (db.isPostgres()) {
  await initDatabase();
} else {
  // Ensure data directory exists for file-based storage
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {
    console.warn("Could not create data directory:", e.message);
  }

  // Seed data file on first run if missing
  if (!fs.existsSync(DATA_FILE)) {
    try {
      if (fs.existsSync(SEED_FILE)) {
        fs.copyFileSync(SEED_FILE, DATA_FILE);
        console.log("Seeded data from:", SEED_FILE);
      } else {
        const defaultData = { 
          partners: [], 
          clients: [], 
          tipers: [], 
          partner_entities: [],
          partner_commissions: [],
          client_entities: [],
          client_commissions: [],
          tiper_entities: [],
          tiper_commissions: [],
          project_partner_entities: [],
          project_partner_commissions: [],
          project_client_entities: [],
          project_client_commissions: [],
          project_tiper_entities: [],
          project_tiper_commissions: [],
          users: [], 
          employees: [], 
          futureFunctions: [],
          documents: [],
          notes: [],
          color_palettes: cloneDefaultPalettes()
        };
        fs.writeFileSync(DATA_FILE, JSON.stringify(defaultData, null, 2));
        console.log("Created empty data file");
      }
    } catch (e) {
      console.error("Failed to initialize data file:", e);
    }
  }
}

// CORS configuration - Allow multiple origins
const allowedOrigins = [
  'https://front-end-production-0ece.up.railway.app',
  'https://public-form-page-production.up.railway.app',
  process.env.ALLOWED_ORIGIN
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, Postman)
      if (!origin) return callback(null, true);
      
      // Check if origin is in allowed list
      if (allowedOrigins.indexOf(origin) !== -1) {
        callback(null, true);
      } else {
        callback(null, true); // Allow all origins for now
      }
    },
    credentials: false,
    // The app and the API are on different hosts, so every request with a
    // token is preceded by an OPTIONS preflight: one extra round trip each.
    // The browser may reuse the answer for 2 hours (Chrome's maximum).
    maxAge: 7200,
  })
);
// Compress responses (JSON, text), never a stream: Server-Sent Events (Jarvis,
// AI Asistent) must reach the browser as they are written, and the compressor
// would hold them back until its buffer fills.
app.use(compression({
  filter: (req, res) => !String(res.getHeader("Content-Type") ?? "").includes("text/event-stream") && compression.filter(req, res),
}));
// ?fields=activity on a subject/zakázka list: only the change-bubble fields
// (list-fields.js). The route and its section guard run as usual.
app.use(activityListFields);
// Security headers on every response. The API serves no pages, so no CSP;
// nothing frames its responses (document previews use blob URLs, Office and
// Google viewers fetch the file themselves). HSTS only over HTTPS (Railway).
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  if (req.headers["x-forwarded-proto"] === "https") res.setHeader("Strict-Transport-Security", "max-age=15552000");
  next();
});
app.use(express.json());
// Open apps hear at once that data changed and refresh their tables
// (tasks/events.js; the message names only the area, never the data).
app.use(dataChangeMiddleware);

// Remembers who is making each request, so the database change log can record
// who made every change (see safety/context.js).
app.use(requestContextMiddleware);

// Change log, trash, backups and the AI agent switches — admin only.
registerSafetyRoutes(app, {
  authenticateToken,
  requireRole,
  pool: db.isPostgres() ? db.getPool() : null,
  notifyAdmins: async ({ subject, text }) => {
    const { rows } = await db.query("SELECT role, notification_email FROM users WHERE role = 'admin'");
    return notifyAdmins({ subject, text, users: rows });
  },
});

// Jarvis, the AI agent. It reads (and later writes) through this server's own
// API as the signed-in user, with a short-lived token marked as the AI agent so
// the change log and the agent brakes recognise its requests.
// The IČO field checks numbers against the ARES business register.
registerAresRoutes(app, { authenticateToken });
registerPaletteAiRoutes(app, { authenticateToken });
// The user's own look of single elements (Motivy, Jarvis).
registerUiStyleRoutes(app, { authenticateToken, pool: db.isPostgres() ? db.getPool() : null, dataDir: DATA_DIR });

const jarvisRooms = registerJarvisRoutes(app, {
  authenticateToken,
  pool: db.isPostgres() ? db.getPool() : null,
  dataDir: DATA_DIR,
  port: PORT,
  signAgentToken: (user) => jwt.sign({ ...toAuthUser(user), actorType: 'ai_agent' }, EFFECTIVE_JWT_SECRET, { expiresIn: '15m' }),
});

// Analýza › Finance: the cost list, the AI usage log and the providers' bills —
// admin only. Registered here so the usage log is ready before any AI call.
registerFinanceRoutes(app, {
  authenticateToken,
  requireRole,
  pool: db.isPostgres() ? db.getPool() : null,
  dataDir: DATA_DIR,
});

// Analýza › Dokumenty: every uploaded file, its size and storage cost — admin only.
registerDocumentOverviewRoutes(app, {
  authenticateToken,
  requireRole,
  pool: db.isPostgres() ? db.getPool() : null,
  readStore: () => readDb(),
  writeStore: (store) => writeDb(store),
});

// Úkoly (personal and team to-do lists) and Hlášení chyb (bug reports with
// screenshots) — every signed-in user.
registerTaskRoutes(app, { authenticateToken, pool: db.isPostgres() ? db.getPool() : null, dataDir: DATA_DIR });
registerBugReportRoutes(app, { authenticateToken, pool: db.isPostgres() ? db.getPool() : null, dataDir: DATA_DIR });

// File-based database functions (development mode)
function readDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const obj = JSON.parse(raw || "{}");
    if (!obj.partners) obj.partners = [];
    if (!obj.clients) obj.clients = [];
    if (!obj.tipers) obj.tipers = [];
    if (!Array.isArray(obj.partner_entities)) obj.partner_entities = [];
    if (!Array.isArray(obj.partner_commissions)) obj.partner_commissions = [];
    if (!Array.isArray(obj.client_entities)) obj.client_entities = [];
    if (!Array.isArray(obj.client_commissions)) obj.client_commissions = [];
    if (!Array.isArray(obj.tiper_entities)) obj.tiper_entities = [];
    if (!Array.isArray(obj.tiper_commissions)) obj.tiper_commissions = [];
    if (!Array.isArray(obj.project_partner_entities)) obj.project_partner_entities = [];
    if (!Array.isArray(obj.project_partner_commissions)) obj.project_partner_commissions = [];
    if (!Array.isArray(obj.project_client_entities)) obj.project_client_entities = [];
    if (!Array.isArray(obj.project_client_commissions)) obj.project_client_commissions = [];
    if (!Array.isArray(obj.project_tiper_entities)) obj.project_tiper_entities = [];
    if (!Array.isArray(obj.project_tiper_commissions)) obj.project_tiper_commissions = [];
    if (!obj.users) obj.users = [];
    if (!obj.employees) obj.employees = [];
    if (!obj.futureFunctions) obj.futureFunctions = [];
    if (!Array.isArray(obj.documents)) obj.documents = [];
    if (!Array.isArray(obj.notes)) obj.notes = [];
    if (!Array.isArray(obj.conversations)) obj.conversations = [];
    if (!Array.isArray(obj.color_palettes)) obj.color_palettes = cloneDefaultPalettes();
    ensureFilePalettes(obj);
    return obj;
  } catch (e) {
    console.error("Error reading DB:", e);
    return { 
      partners: [], 
      clients: [], 
      tipers: [], 
      partner_entities: [],
      partner_commissions: [],
      client_entities: [],
      client_commissions: [],
      tiper_entities: [],
      tiper_commissions: [],
      project_partner_entities: [],
      project_partner_commissions: [],
      project_client_entities: [],
      project_client_commissions: [],
      project_tiper_entities: [],
      project_tiper_commissions: [],
      users: [], 
      employees: [], 
      futureFunctions: [],
      documents: [],
      notes: [],
      color_palettes: cloneDefaultPalettes()
    };
  }
}

function writeDb(dbData) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(dbData, null, 2), "utf8");
    return true;
  } catch (e) {
    console.error("Error writing DB:", e);
    return false;
  }
}

function cloneDefaultPalettes() {
  return DEFAULT_PALETTES.map(palette => ({
    ...palette,
    colors: { ...palette.colors },
    typography: { ...palette.typography }
  }));
}

function ensureFilePalettes(store) {
  if (!Array.isArray(store.color_palettes)) {
    store.color_palettes = cloneDefaultPalettes();
  }

  const palettes = store.color_palettes;
  let maxId = palettes.reduce((max, palette) => {
    const numericId = Number(palette.id) || 0;
    palette.id = numericId;
    return numericId > max ? numericId : max;
  }, 0);

  const seenIds = new Set();
  palettes.forEach(palette => {
    if (!palette.id || seenIds.has(palette.id)) {
      maxId += 1;
      palette.id = maxId;
    }
    seenIds.add(palette.id);

    palette.mode = palette.mode === 'dark' ? 'dark' : 'light';
    palette.is_active = Boolean(palette.is_active);

    if (!palette.colors || typeof palette.colors !== 'object') {
      palette.colors = {};
    }

    const fallback = DEFAULT_PALETTES.find(p => p.mode === palette.mode) ?? DEFAULT_PALETTES[0];
    for (const key of PALETTE_COLOR_KEYS) {
      const value = palette.colors[key];
      if (typeof value !== 'string' || !value.trim()) {
        palette.colors[key] = fallback.colors[key];
      } else {
        palette.colors[key] = value.trim();
      }
    }

    if (!palette.typography || typeof palette.typography !== 'object') {
      palette.typography = {};
    }

    for (const key of PALETTE_TYPOGRAPHY_KEYS) {
      const value = palette.typography[key];
      if (typeof value !== 'string' || !value.trim()) {
        palette.typography[key] = fallback.typography?.[key] ?? DEFAULT_TYPOGRAPHY[key];
      } else {
        palette.typography[key] = value.trim();
      }
    }
  });

  const modes = ['light', 'dark'];
  for (const mode of modes) {
    const modePalettes = palettes.filter(p => p.mode === mode);
    if (modePalettes.length === 0) {
      const fallback = cloneDefaultPalettes().find(p => p.mode === mode);
      if (fallback) {
        maxId += 1;
        fallback.id = maxId;
        palettes.push(fallback);
      }
      continue;
    }

    const activePalettes = modePalettes.filter(p => p.is_active);
    if (activePalettes.length === 0) {
      modePalettes[0].is_active = true;
    } else if (activePalettes.length > 1) {
      activePalettes.forEach((palette, index) => {
        palette.is_active = index === 0;
      });
    }
  }

  palettes.sort((a, b) => {
    const modeCompare = a.mode.localeCompare(b.mode);
    if (modeCompare !== 0) return modeCompare;
    return a.id - b.id;
  });
}

function getNextPaletteId(palettes) {
  return palettes.reduce((max, palette) => {
    const id = Number(palette.id) || 0;
    return id > max ? id : max;
  }, 0) + 1;
}

function sanitizePalettePayload(body, { partial = false, allowMode = true } = {}) {
  const errors = [];
  const payload = {};

  if (!partial || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      errors.push('name');
    } else {
      payload.name = body.name.trim();
    }
  }

  if (allowMode && (!partial || body.mode !== undefined)) {
    if (body.mode !== 'light' && body.mode !== 'dark') {
      errors.push('mode');
    } else {
      payload.mode = body.mode;
    }
  }

  if (!partial || body.colors !== undefined) {
    if (typeof body.colors !== 'object' || body.colors === null) {
      errors.push('colors');
    } else {
      const colors = {};
      for (const key of PALETTE_COLOR_KEYS) {
        const value = body.colors[key];
        if (typeof value !== 'string' || !value.trim()) {
          errors.push(`colors.${key}`);
        } else {
          colors[key] = value.trim();
        }
      }
      if (Object.keys(colors).length === PALETTE_COLOR_KEYS.length) {
        payload.colors = colors;
      }
    }
  }

  if (!partial || body.typography !== undefined) {
    if (typeof body.typography !== 'object' || body.typography === null) {
      errors.push('typography');
    } else {
      const typography = {};
      for (const key of PALETTE_TYPOGRAPHY_KEYS) {
        const value = body.typography[key];
        if (typeof value !== 'string' || !value.trim()) {
          errors.push(`typography.${key}`);
        } else {
          typography[key] = value.trim();
        }
      }
      if (Object.keys(typography).length === PALETTE_TYPOGRAPHY_KEYS.length) {
        payload.typography = typography;
      }
    }
  }

  if (body.is_active !== undefined) {
    payload.is_active = Boolean(body.is_active);
  }

  Object.assign(payload, readVisibility(body));

  // Gradients (palettes/gradients.js): only when sent; null removes them.
  const gradients = readGradients(body);
  errors.push(...gradients.errors);
  if (gradients.gradients !== undefined) payload.gradients = gradients.gradients;

  return { payload, errors };
}

function setActivePaletteInStore(store, id) {
  const palette = store.color_palettes.find(p => p.id === id);
  if (!palette) {
    return null;
  }

  store.color_palettes.forEach(item => {
    if (item.mode === palette.mode) {
      item.is_active = item.id === palette.id;
    }
  });

  return palette;
}

function removePaletteFromStore(store, id) {
  const idx = store.color_palettes.findIndex(p => p.id === id);
  if (idx === -1) return null;
  const [removed] = store.color_palettes.splice(idx, 1);
  ensureFilePalettes(store);
  return removed;
}

// ============================================
// AI CHATBOT ENDPOINTS
// ============================================

app.post("/api/chat", authenticateToken, async (req, res) => {
  try {
    const { messages, model, provider, responseStyle, useWebSearch, maxTokens } = parseChatRequest(req.body);
    console.log("Received maxTokens:", maxTokens, "for model:", model, "provider:", provider);

    if (!messages) {
      return res.status(400).json({ error: "Messages array is required" });
    }

    if (provider === SUPPORTED_PROVIDERS.openai && !process.env.OPENAI_API_KEY) {
      return res.status(500).json({ error: "OpenAI API key not configured" });
    }

    if (provider === SUPPORTED_PROVIDERS.claude && !process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: "Claude API key not configured" });
    }

    const systemMessage = buildSystemMessage({ model, provider, responseStyle, useWebSearch });
    const messagesWithSystem = [systemMessage, ...messages];
    const claudeSystemPrompt = typeof systemMessage.content === "string" ? systemMessage.content : undefined;

    let flowResult;
    if (provider === SUPPORTED_PROVIDERS.claude) {
      flowResult = await callClaude({
        model,
        systemPrompt: claudeSystemPrompt,
        chatMessages: messages,
        maxTokens,
        useWebSearch
      });
    } else {
      flowResult = shouldUseResponsesApi(model)
        ? await runResponsesApiFlow({ model, messagesWithSystem, maxTokens })
        : await runStandardChatFlow({ model, messagesWithSystem, useWebSearch, maxTokens });
    }

    const message = ensureNonEmptyResponse(flowResult.responseMessage, model, flowResult.completion);
    const resolvedModel = flowResult.model ?? model;
    recordAiUsage({
      provider: provider === SUPPORTED_PROVIDERS.claude ? "anthropic" : "openai",
      model: resolvedModel,
      feature: "chat",
      userId: req.user?.id,
      ...openAiUsageTokens(flowResult.completion?.usage),
    });

    res.json({
      message,
      model: resolvedModel,
      usage: flowResult.completion.usage
    });
  } catch (error) {
    const status = error.status || error.code || 500;
    const errPayload = {
      error: "Failed to get AI response",
      message: error.message,
      type: error?.error?.type || error?.name,
      code: error?.error?.code || undefined,
      details:
        error?.error?.message ||
        error?.response?.data?.error?.message ||
        error?.response?.data ||
        undefined
    };
    console.error("Chat API Error:", JSON.stringify(errPayload, null, 2));
    res.status(Number.isInteger(status) ? status : 500).json(errPayload);
  }
});

app.post("/api/chat/stream", authenticateToken, async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    const { messages, model = "gpt-4o-mini", responseStyle = "concise", useWebSearch = false, maxTokens = 8000 } = req.body ?? {};
    console.log("Received maxTokens:", maxTokens, "for model:", model, "useWebSearch:", useWebSearch);

    if (!messages || !Array.isArray(messages)) {
      res.write(`data: ${JSON.stringify({ error: "Messages array is required" })}\n\n`);
      res.end();
      return;
    }

    if (!process.env.OPENAI_API_KEY) {
      res.write(`data: ${JSON.stringify({ error: "OpenAI API key not configured" })}\n\n`);
      res.end();
      return;
    }

    const styleInstruction = responseStyle === "concise"
      ? "Keep answers concise and helpful. Be brief but accurate."
      : "Provide detailed, comprehensive answers. Explain concepts thoroughly with examples when relevant.";

    const currentDate = new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });

    const systemMessage = {
      role: "system",
      content:
        `You are the Walter System in-app assistant. Today's date is ${currentDate}. You are accessed via the OpenAI API using the model name: ${model}. ` +
        `If a user asks what model you are, state the exact model string "${model}". Avoid speculating about other products (like ChatGPT web). ` +
        (useWebSearch
          ? "You have access to web search that fetches FULL webpage content. ALWAYS use web search for: current events, recent sports stats, weather, news, today's information, dates, or anything time-sensitive. Don't rely on your training data for current information - search the web! "
          : "") +
        styleInstruction
    };

    const messagesWithSystem = Array.isArray(messages)
      ? [systemMessage, ...messages]
      : [systemMessage];

    const apiParams = {
      model,
      messages: messagesWithSystem,
      stream: true,
      stream_options: { include_usage: true }
    };

    if (useWebSearch) {
      apiParams.tools = [webSearchTool];
      apiParams.tool_choice = "auto";
    }

    const isRestrictedModel = model.startsWith('o1') ||
      model.startsWith('o3') ||
      model.toLowerCase().includes('gpt-5');

    if (isRestrictedModel) {
      apiParams.max_completion_tokens = Math.min(maxTokens, 4000);
      delete apiParams.tools;
      delete apiParams.tool_choice;
    } else {
      apiParams.temperature = 0.7;
      apiParams.max_tokens = maxTokens;
    }

    if (!openai) {
      res.write(`data: ${JSON.stringify({ error: "OpenAI client not initialized. Please set OPENAI_API_KEY environment variable." })}\n\n`);
      res.end();
      return;
    }

    const stream = await openai.chat.completions.create(apiParams);

    let fullContent = "";
    let totalTokens = { prompt: 0, completion: 0, total: 0 };
    let toolCalls = [];
    // OpenAI sends the token counts in one extra chunk after the last content
    // (stream_options.include_usage); they are only logged, not shown.
    const streamUsage = { input: 0, cacheRead: 0, output: 0 };
    const addStreamUsage = (usage) => {
      if (!usage) return;
      const tokens = openAiUsageTokens(usage);
      streamUsage.input += tokens.input;
      streamUsage.cacheRead += tokens.cacheRead;
      streamUsage.output += tokens.output;
    };

    for await (const chunk of stream) {
      addStreamUsage(chunk.usage);
      const delta = chunk.choices[0]?.delta;
      const content = delta?.content || "";
      if (content) {
        fullContent += content;
        res.write(`data: ${JSON.stringify({ type: 'content', content })}\n\n`);
      }

      if (delta?.tool_calls) {
        for (const toolCallDelta of delta.tool_calls) {
          if (toolCallDelta.index !== undefined) {
            if (!toolCalls[toolCallDelta.index]) {
              toolCalls[toolCallDelta.index] = {
                id: toolCallDelta.id || '',
                type: 'function',
                function: {
                  name: toolCallDelta.function?.name || '',
                  arguments: toolCallDelta.function?.arguments || ''
                }
              };
            } else if (toolCallDelta.function?.arguments) {
              toolCalls[toolCallDelta.index].function.arguments += toolCallDelta.function.arguments;
            }
          }
        }
      }

      if (chunk.choices[0]?.finish_reason) {
        const finishReason = chunk.choices[0].finish_reason;

        if (finishReason === 'tool_calls' && toolCalls.length > 0) {
          res.write(`data: ${JSON.stringify({ type: 'function_call', message: 'Searching the web...' })}\n\n`);

          messagesWithSystem.push({
            role: 'assistant',
            content: null,
            tool_calls: toolCalls
          });

          for (const toolCall of toolCalls) {
            if (toolCall.function.name === 'web_search') {
              try {
                const args = JSON.parse(toolCall.function.arguments);
                const searchResults = await searchWeb(args.query, args.max_results || 3);
                const resultsText = searchResults.map((r, i) => {
                  let resultText = `${i + 1}. ${r.title}\n   URL: ${r.url}\n   Description: ${r.description}`;
                  if (r.content) {
                    resultText += `\n   Content: ${r.content}`;
                  }
                  return resultText;
                }).join('\n\n');

                messagesWithSystem.push({
                  role: "tool",
                  tool_call_id: toolCall.id,
                  content: `Search results for "${args.query}":\n\n${resultsText}`
                });
              } catch (error) {
                console.error("Web search error:", error);
                messagesWithSystem.push({
                  role: "tool",
                  tool_call_id: toolCall.id,
                  content: `Error performing web search: ${error.message}`
                });
              }
            }
          }

          const followUpParams = {
            model,
            messages: messagesWithSystem,
            stream: true,
            stream_options: { include_usage: true }
          };

          if (!isRestrictedModel) {
            followUpParams.temperature = 0.7;
            followUpParams.max_tokens = maxTokens || 8000;
          } else {
            followUpParams.max_completion_tokens = maxTokens || 4000;
          }

          if (!openai) {
            res.write(`data: ${JSON.stringify({ error: "OpenAI client not initialized" })}\n\n`);
            res.end();
            return;
          }

          const followUpStream = await openai.chat.completions.create(followUpParams);

          fullContent = '';

          for await (const followUpChunk of followUpStream) {
            addStreamUsage(followUpChunk.usage);
            const followUpContent = followUpChunk.choices[0]?.delta?.content || '';
            if (followUpContent) {
              fullContent += followUpContent;
              res.write(`data: ${JSON.stringify({ type: 'content', content: followUpContent })}\n\n`);
            }

            if (followUpChunk.choices[0]?.finish_reason) {
              if (followUpChunk.usage) {
                totalTokens = {
                  prompt: followUpChunk.usage.prompt_tokens || 0,
                  completion: followUpChunk.usage.completion_tokens || 0,
                  total: followUpChunk.usage.total_tokens || 0
                };
              }
              res.write(`data: ${JSON.stringify({
                type: 'done',
                model,
                usage: totalTokens,
                finish_reason: followUpChunk.choices[0].finish_reason
              })}\n\n`);
            }
          }
        } else {
          if (chunk.usage) {
            totalTokens = {
              prompt: chunk.usage.prompt_tokens || 0,
              completion: chunk.usage.completion_tokens || 0,
              total: chunk.usage.total_tokens || 0
            };
          }
          res.write(`data: ${JSON.stringify({
            type: 'done',
            model,
            usage: totalTokens,
            finish_reason: finishReason
          })}\n\n`);
        }
      }
    }

    recordAiUsage({ provider: "openai", model, feature: "chat", userId: req.user?.id, ...streamUsage });
    res.end();
  } catch (error) {
    console.error("Streaming error:", error);
    res.write(`data: ${JSON.stringify({
      type: 'error',
      error: error.message || 'Streaming failed'
    })}\n\n`);
    res.end();
  }
});

// ============================================
// CHAT CONVERSATION MANAGEMENT
// ============================================

app.get("/api/conversations", authenticateToken, async (_req, res) => {
  try {
    if (db.isPostgres()) {
      const conversations = await db.getConversations();
      return res.json(conversations);
    }
    const store = readDb();
    res.json(store.conversations || []);
  } catch (error) {
    console.error("Error fetching conversations:", error);
    res.status(500).json({ error: "Failed to fetch conversations" });
  }
});

app.get("/api/conversations/:id", authenticateToken, async (req, res) => {
  try {
    if (db.isPostgres()) {
      const conversation = await db.getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ error: "Conversation not found" });
      return res.json(conversation);
    }
    const store = readDb();
    const conversation = store.conversations?.find(c => c.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: "Conversation not found" });
    res.json(conversation);
  } catch (error) {
    console.error("Error fetching conversation:", error);
    res.status(500).json({ error: "Failed to fetch conversation" });
  }
});

app.post("/api/conversations", authenticateToken, async (req, res) => {
  try {
    const conversation = {
      id: `conv_${Date.now()}`,
      title: req.body.title || "New Conversation",
      messages: req.body.messages || [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (db.isPostgres()) {
      const created = await db.createConversation(conversation);
      return res.json(created);
    }

    const store = readDb();
    if (!Array.isArray(store.conversations)) store.conversations = [];
    store.conversations.unshift(conversation);
    if (!writeDb(store)) return res.status(500).json({ error: "Failed to save" });
    res.json(conversation);
  } catch (error) {
    console.error("Error creating conversation:", error);
    res.status(500).json({ error: "Failed to create conversation" });
  }
});

app.put("/api/conversations/:id", authenticateToken, async (req, res) => {
  try {
    if (db.isPostgres()) {
      const updated = await db.updateConversation(req.params.id, req.body);
      if (!updated) return res.status(404).json({ error: "Conversation not found" });
      return res.json(updated);
    }

    const store = readDb();
    if (!Array.isArray(store.conversations)) store.conversations = [];
    const index = store.conversations.findIndex(c => c.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Conversation not found" });
    store.conversations[index] = { ...store.conversations[index], ...req.body, updatedAt: new Date().toISOString() };
    if (!writeDb(store)) return res.status(500).json({ error: "Failed to save" });
    res.json(store.conversations[index]);
  } catch (error) {
    console.error("Error updating conversation:", error);
    res.status(500).json({ error: "Failed to update conversation" });
  }
});

app.delete("/api/conversations/:id", authenticateToken, async (req, res) => {
  try {
    if (db.isPostgres()) {
      const deleted = await db.deleteConversation(req.params.id);
      if (!deleted) return res.status(404).json({ error: "Conversation not found" });
      return res.status(204).end();
    }

    const store = readDb();
    if (!Array.isArray(store.conversations)) store.conversations = [];
    const index = store.conversations.findIndex(c => c.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Conversation not found" });
    store.conversations.splice(index, 1);
    if (!writeDb(store)) return res.status(500).json({ error: "Failed to delete" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting conversation:", error);
    res.status(500).json({ error: "Failed to delete conversation" });
  }
});

app.get("/field-options", authenticateToken, async (req, res) => {
  try {
    const scope = requireFieldOptionScopeAccess(req, res, req.query.scope, { write: false });
    if (!scope) {
      return;
    }

    const options = await db.getFieldOptions(scope);
    res.json(options ?? []);
  } catch (error) {
    console.error('Error fetching field options:', error);
    res.status(500).json({ error: 'Failed to fetch field options' });
  }
});

app.post("/field-options", authenticateToken, async (req, res) => {
  try {
    const scope = requireFieldOptionScopeAccess(req, res, req.body?.scope, { write: true });
    if (!scope) {
      return;
    }

    const value = normalizeFieldOptionValue(req.body?.value ?? req.body?.name);
    if (!value) {
      return res.status(400).json({ error: 'Field option value is required' });
    }

    const existingOptions = await db.getFieldOptions(scope);
    if (hasFixedFieldOptionValue(scope, value) || hasDuplicateFieldOptionValue(existingOptions ?? [], value)) {
      return res.status(409).json({ error: 'Field option already exists' });
    }

    const created = await db.createFieldOption(scope, value);
    res.status(201).json(created);
  } catch (error) {
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'Field option already exists' });
    }

    console.error('Error creating field option:', error);
    res.status(500).json({ error: 'Failed to create field option' });
  }
});

app.delete("/field-options/:id", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid field option id' });
    }

    const check = await db.query(
      `SELECT id, scope, value, created_at, updated_at
         FROM field_options
        WHERE id = $1`,
      [id]
    );

    const fieldOption = check.rows[0];
    if (!fieldOption) {
      return res.status(404).json({ error: 'Field option not found' });
    }

    const scope = requireFieldOptionScopeAccess(req, res, fieldOption.scope, { write: true });
    if (!scope) {
      return;
    }

    const deleted = await db.deleteFieldOption(id);
    if (!deleted) {
      return res.status(404).json({ error: 'Field option not found' });
    }

    res.json(deleted);
  } catch (error) {
    console.error('Error deleting field option:', error);
    res.status(500).json({ error: 'Failed to delete field option' });
  }
});

// Specialization ("Zaměření") option routes — options scoped per obor value.
app.get("/field-specialization-options", authenticateToken, async (req, res) => {
  try {
    const scope = requireFieldOptionScopeAccess(req, res, req.query.scope, { write: false });
    if (!scope) {
      return;
    }

    const options = await db.getFieldSpecializationOptions(scope);
    res.json(options ?? []);
  } catch (error) {
    console.error('Error fetching specialization options:', error);
    res.status(500).json({ error: 'Failed to fetch specialization options' });
  }
});

app.post("/field-specialization-options", authenticateToken, async (req, res) => {
  try {
    const scope = requireFieldOptionScopeAccess(req, res, req.body?.scope, { write: true });
    if (!scope) {
      return;
    }

    const fieldValue = normalizeFieldOptionValue(req.body?.field ?? req.body?.field_value);
    const value = normalizeFieldOptionValue(req.body?.value ?? req.body?.name);
    if (!fieldValue) {
      return res.status(400).json({ error: 'Obor value is required' });
    }
    if (!value) {
      return res.status(400).json({ error: 'Specialization value is required' });
    }

    const existing = await db.getFieldSpecializationOptions(scope);
    const normalizedField = fieldValue.toLocaleLowerCase('cs');
    const normalizedValue = value.toLocaleLowerCase('cs');
    const duplicate = (existing ?? []).some((entry) =>
      String(entry.field_value ?? '').toLocaleLowerCase('cs') === normalizedField &&
      String(entry.value ?? '').toLocaleLowerCase('cs') === normalizedValue
    );
    if (duplicate) {
      return res.status(409).json({ error: 'Specialization option already exists' });
    }

    const created = await db.createFieldSpecializationOption(scope, fieldValue, value);
    res.status(201).json(created);
  } catch (error) {
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'Specialization option already exists' });
    }

    console.error('Error creating specialization option:', error);
    res.status(500).json({ error: 'Failed to create specialization option' });
  }
});

app.delete("/field-specialization-options/:id", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid specialization option id' });
    }

    const check = await db.query(
      `SELECT id, scope, field_value, value FROM field_specialization_options WHERE id = $1`,
      [id]
    );

    const option = check.rows[0];
    if (!option) {
      return res.status(404).json({ error: 'Specialization option not found' });
    }

    const scope = requireFieldOptionScopeAccess(req, res, option.scope, { write: true });
    if (!scope) {
      return;
    }

    const deleted = await db.deleteFieldSpecializationOption(id);
    if (!deleted) {
      return res.status(404).json({ error: 'Specialization option not found' });
    }

    res.json(deleted);
  } catch (error) {
    console.error('Error deleting specialization option:', error);
    res.status(500).json({ error: 'Failed to delete specialization option' });
  }
});

// Color palette routes
app.get("/color-palettes", authenticateToken, async (req, res) => {
  try {
    const mode = req.query.mode;
    if (mode && mode !== "light" && mode !== "dark") {
      return res.status(400).json({ error: "Invalid mode" });
    }

    const userId = req.user.id;

    if (db.isPostgres()) {
      // Fetch user-specific palettes from Postgres
      const result = await db.query(
        'SELECT * FROM user_palettes WHERE user_id = $1',
        [userId]
      );
      let palettes = result.rows;

      // If no palettes, copy from shared color_palettes table or use defaults
      if (palettes.length === 0) {
        // Try to get palettes from the shared color_palettes table first
        const sharedResult = await db.query('SELECT * FROM color_palettes ORDER BY id');
        const sharedPalettes = sharedResult.rows;
        
        const sourcePalettes = sharedPalettes.length > 0 
          ? sharedPalettes.map(p => ({
              name: p.name,
              mode: p.mode,
              colors: typeof p.colors === 'string' ? JSON.parse(p.colors) : p.colors,
              typography: typeof p.typography === 'string' ? JSON.parse(p.typography) : (p.typography || DEFAULT_TYPOGRAPHY),
              is_active: p.is_active
            }))
          : DEFAULT_PALETTES;
        
        for (const p of sourcePalettes) {
          await db.query(
            `INSERT INTO user_palettes (user_id, name, mode, colors, typography, is_active)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [userId, p.name, p.mode, JSON.stringify(p.colors), JSON.stringify(p.typography), p.is_active]
          );
        }
        
        const newResult = await db.query('SELECT * FROM user_palettes WHERE user_id = $1', [userId]);
        palettes = newResult.rows;
      }

      const filtered = mode ? palettes.filter(p => p.mode === mode) : palettes;
      return res.json(filtered);
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    if (!user.palettes) {
      user.palettes = DEFAULT_PALETTES.map(p => ({ ...p }));
      writeDb(dbData);
    }

    const palettes = mode
      ? user.palettes.filter(p => p.mode === mode)
      : user.palettes;
    res.json(palettes);
  } catch (error) {
    console.error("Error fetching color palettes:", error);
    res.status(500).json({ error: "Failed to fetch color palettes" });
  }
});

// Other users' public palettes (Motivy › Tým and one tab per colleague), read only.
app.get("/color-palettes/shared", authenticateToken, async (req, res) => {
  try {
    if (db.isPostgres()) {
      return res.json(await sharedPalettesFromDb((sql, params) => db.query(sql, params), req.user.id, DEFAULT_PALETTES));
    }
    const dbData = readDb();
    res.json(sharedPalettesFromUsers(dbData.users, req.user.id, [...DEFAULT_PALETTES, ...(dbData.color_palettes ?? [])]));
  } catch (error) {
    console.error("Error fetching shared color palettes:", error);
    res.status(500).json({ error: "Failed to fetch shared color palettes" });
  }
});

app.get("/color-palettes/active", authenticateToken, async (req, res) => {
  try {
    const mode = req.query.mode;
    if (mode && mode !== "light" && mode !== "dark") {
      return res.status(400).json({ error: "Invalid mode" });
    }

    const userId = req.user.id;

    if (db.isPostgres()) {
      // Ensure palettes exist
      const check = await db.query('SELECT 1 FROM user_palettes WHERE user_id = $1', [userId]);
      if (check.rows.length === 0) {
        // Try to get palettes from the shared color_palettes table first
        const sharedResult = await db.query('SELECT * FROM color_palettes ORDER BY id');
        const sharedPalettes = sharedResult.rows;
        
        const sourcePalettes = sharedPalettes.length > 0 
          ? sharedPalettes.map(p => ({
              name: p.name,
              mode: p.mode,
              colors: typeof p.colors === 'string' ? JSON.parse(p.colors) : p.colors,
              typography: typeof p.typography === 'string' ? JSON.parse(p.typography) : (p.typography || DEFAULT_TYPOGRAPHY),
              is_active: p.is_active,
              user_id: userId
            }))
          : DEFAULT_PALETTES.map(p => ({ ...p, user_id: userId }));
        
        for (const p of sourcePalettes) {
          await db.query(
            `INSERT INTO user_palettes (user_id, name, mode, colors, typography, is_active)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [p.user_id, p.name, p.mode, JSON.stringify(p.colors), JSON.stringify(p.typography), p.is_active]
          );
        }
      }

      if (mode) {
        const result = await db.query(
          'SELECT * FROM user_palettes WHERE user_id = $1 AND mode = $2 AND is_active = true',
          [userId, mode]
        );
        const palette = result.rows[0];
        if (!palette) return res.status(404).json({ error: "Active palette not found" });
        return res.json(palette);
      }
      
      const result = await db.query(
        'SELECT * FROM user_palettes WHERE user_id = $1 AND is_active = true',
        [userId]
      );
      const palettes = result.rows;
      
      const response = {
        light: palettes.find(p => p.mode === "light") || null,
        dark: palettes.find(p => p.mode === "dark") || null
      };
      return res.json(response);
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    if (!user.palettes) {
      user.palettes = DEFAULT_PALETTES.map(p => ({ ...p }));
      writeDb(dbData);
    }

    if (mode) {
      const palette = user.palettes.find(p => p.mode === mode && p.is_active);
      if (!palette) return res.status(404).json({ error: "Active palette not found" });
      return res.json(palette);
    }

    const response = {
      light: user.palettes.find(p => p.mode === "light" && p.is_active) || null,
      dark: user.palettes.find(p => p.mode === "dark" && p.is_active) || null
    };
    res.json(response);
  } catch (error) {
    console.error("Error fetching active color palettes:", error);
    res.status(500).json({ error: "Failed to fetch active color palettes" });
  }
});

app.post("/color-palettes", authenticateToken, async (req, res) => {
  try {
    const { payload, errors } = sanitizePalettePayload(req.body, { partial: false, allowMode: true });
    if (errors.length) {
      return res.status(400).json({ error: "Invalid payload", details: errors });
    }

    const userId = req.user.id;

    if (db.isPostgres()) {
      // Deactivate other palettes of same mode for this user
      if (payload.is_active) {
        await db.query(
          'UPDATE user_palettes SET is_active = false WHERE user_id = $1 AND mode = $2',
          [userId, payload.mode]
        );
      }

      const result = await db.query(
        `INSERT INTO user_palettes (user_id, name, mode, colors, typography, is_active, is_shared, is_private, gradients)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [userId, payload.name, payload.mode, JSON.stringify(payload.colors), JSON.stringify(payload.typography), Boolean(payload.is_active), Boolean(payload.is_shared), Boolean(payload.is_private), payload.gradients ? JSON.stringify(payload.gradients) : null]
      );
      
      return res.status(201).json(result.rows[0]);
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    if (!user.palettes) {
      user.palettes = DEFAULT_PALETTES.map(p => ({ ...p }));
    }

    const newId = getNextPaletteId(user.palettes);
    const newPalette = {
      id: newId,
      ...payload
    };

    if (newPalette.is_active) {
      user.palettes.forEach(palette => {
        if (palette.mode === newPalette.mode) {
          palette.is_active = false;
        }
      });
    }

    user.palettes.push(newPalette);
    // ensureFilePalettes(dbData); // No longer needed for global palettes

    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist palette" });
    }

    const stored = user.palettes.find(p => p.id === newId) || newPalette;
    res.status(201).json(stored);
  } catch (error) {
    console.error("Error creating color palette:", error);
    res.status(500).json({ error: "Failed to create color palette" });
  }
});

app.put("/color-palettes/:id", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (Number.isNaN(id)) {
      return res.status(400).json({ error: "Invalid id" });
    }

    const { payload, errors } = sanitizePalettePayload(req.body, { partial: true, allowMode: false });
    if (errors.length) {
      return res.status(400).json({ error: "Invalid payload", details: errors });
    }

    const userId = req.user.id;

    if (db.isPostgres()) {
      // Verify ownership
      const check = await db.query('SELECT * FROM user_palettes WHERE id = $1 AND user_id = $2', [id, userId]);
      if (check.rows.length === 0) {
        return res.status(404).json({ error: "Palette not found" });
      }
      const current = check.rows[0];

      if (payload.is_active) {
        await db.query(
          'UPDATE user_palettes SET is_active = false WHERE user_id = $1 AND mode = $2',
          [userId, current.mode]
        );
      }

      // Build dynamic update query
      const updates = [];
      const values = [];
      let idx = 1;

      if (payload.name) { updates.push(`name = $${idx++}`); values.push(payload.name); }
      if (payload.colors) { updates.push(`colors = $${idx++}`); values.push(JSON.stringify(payload.colors)); }
      if (payload.typography) { updates.push(`typography = $${idx++}`); values.push(JSON.stringify(payload.typography)); }
      if (payload.gradients !== undefined) { updates.push(`gradients = $${idx++}`); values.push(payload.gradients ? JSON.stringify(payload.gradients) : null); }
      if (payload.is_active !== undefined) { updates.push(`is_active = $${idx++}`); values.push(payload.is_active); }
      if (payload.is_shared !== undefined) { updates.push(`is_shared = $${idx++}`); values.push(payload.is_shared); }
      if (payload.is_private !== undefined) { updates.push(`is_private = $${idx++}`); values.push(payload.is_private); }
      
      updates.push(`updated_at = CURRENT_TIMESTAMP`);
      values.push(id);
      values.push(userId);

      const result = await db.query(
        `UPDATE user_palettes SET ${updates.join(', ')} WHERE id = $${idx++} AND user_id = $${idx++} RETURNING *`,
        values
      );

      return res.json(result.rows[0]);
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (!user.palettes) user.palettes = DEFAULT_PALETTES.map(p => ({ ...p }));

    const palette = user.palettes.find(p => p.id === id);
    if (!palette) {
      return res.status(404).json({ error: "Palette not found" });
    }

    if (payload.name) palette.name = payload.name;
    if (payload.colors) palette.colors = payload.colors;
    if (payload.typography) palette.typography = payload.typography;
    if (payload.gradients !== undefined) palette.gradients = payload.gradients;
    if (payload.is_shared !== undefined) palette.is_shared = payload.is_shared;
    if (payload.is_private !== undefined) palette.is_private = payload.is_private;
    if (payload.is_active !== undefined) {
      palette.is_active = payload.is_active;
      if (payload.is_active) {
        user.palettes.forEach(item => {
          if (item.mode === palette.mode && item.id !== palette.id) {
            item.is_active = false;
          }
        });
      }
    }

    // ensureFilePalettes(dbData); // No longer needed

    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist palette" });
    }

    res.json(palette);
  } catch (error) {
    console.error("Error updating color palette:", error);
    res.status(500).json({ error: "Failed to update color palette" });
  }
});

app.post("/color-palettes/:id/activate", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = req.user.id;
    if (Number.isNaN(id)) {
      return res.status(400).json({ error: "Invalid id" });
    }

    if (db.isPostgres()) {
      const activated = await db.activateColorPalette(id, userId);
      if (!activated) return res.status(404).json({ error: "Palette not found" });
      return res.json(activated);
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (!user.palettes) user.palettes = DEFAULT_PALETTES.map(p => ({ ...p }));

    const activated = setActivePaletteInStore(user.palettes, id);
    if (!activated) {
      return res.status(404).json({ error: "Palette not found" });
    }

    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist palette" });
    }

    res.json(activated);
  } catch (error) {
    console.error("Error activating color palette:", error);
    res.status(500).json({ error: "Failed to activate color palette" });
  }
});

app.delete("/color-palettes/:id", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = req.user.id;
    if (Number.isNaN(id)) {
      return res.status(400).json({ error: "Invalid id" });
    }

    if (db.isPostgres()) {
      const deleted = await db.deleteColorPalette(id, userId);
      if (!deleted) return res.status(404).json({ error: "Palette not found" });
      return res.status(204).end();
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (!user.palettes) user.palettes = DEFAULT_PALETTES.map(p => ({ ...p }));

    const removed = removePaletteFromStore(user.palettes, id);
    if (!removed) {
      return res.status(404).json({ error: "Palette not found" });
    }

    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist palette" });
    }

    res.json(removed);
  } catch (error) {
    console.error("Error deleting color palette:", error);
    res.status(500).json({ error: "Failed to delete color palette" });
  }
});

const respondUnsupportedEntity = (res) => res.status(400).json({ error: "Documents are only available for clients, partners, tipers, future-functions, and Projects records" });

const ensureParentRecord = async (entity, entityId) => {
  if (!isDocumentEntity(entity)) {
    return { ok: false, status: 400, message: "Unsupported entity" };
  }

  if (db.isPostgres()) {
    for (const tableName of getParentTables(entity)) {
      const record = await db.getById(tableName, entityId);
      if (record) {
        return { ok: true };
      }
    }
    return { ok: false, status: 404, message: "Parent record not found" };
  }

  const store = readDb();
  const exists = getParentStoreKeys(entity).some((storeKey) => {
    const collection = Array.isArray(store[storeKey]) ? store[storeKey] : [];
    return collection.some((item) => Number(item.id) === entityId);
  });
  return exists ? { ok: true, store } : { ok: false, status: 404, message: "Parent record not found" };
};

app.get("/:entity/:id/documents", authenticateToken, async (req, res) => {
  const entity = req.params.entity;
  const entityId = Number(req.params.id);

  if (!isDocumentEntity(entity)) {
    return respondUnsupportedEntity(res);
  }

  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }

  try {
    if (db.isPostgres()) {
      const includeArchived = req.query.includeArchived === 'true';
      const docs = await db.getDocuments(entity, entityId, { includeArchived });
      return res.json(docs ?? []);
    }

    const store = readDb();
    ensureDocumentsCollection(store);
    const includeArchived = req.query.includeArchived === 'true';
    const docs = store.documents
      .filter((doc) => doc.entityType === entity && Number(doc.entityId) === entityId)
      .filter((doc) => includeArchived || !doc.archivedAt)
      .sort((left, right) => {
        const leftKind = getDocumentItemKind(left);
        const rightKind = getDocumentItemKind(right);
        if (leftKind !== rightKind) {
          return leftKind === "folder" ? -1 : 1;
        }

        return String(left.filename || "").localeCompare(String(right.filename || ""), 'cs', { sensitivity: 'base' });
      })
      .map((doc) => stripDocumentData(doc));
    return res.json(docs);
  } catch (error) {
    console.error(`Error fetching ${entity} documents:`, error);
    res.status(500).json({ error: "Failed to fetch documents" });
  }
});

app.post("/:entity/:id/documents", authenticateToken, upload.single("file"), reenterRequestContext, async (req, res) => {
  const entity = req.params.entity;
  const entityId = Number(req.params.id);

  if (!isDocumentEntity(entity)) {
    return respondUnsupportedEntity(res);
  }

  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }

  if (!req.file) {
    return res.status(400).json({ error: "Soubor nebyl odeslán" });
  }

  try {
    const { ok, status, message, store } = await ensureParentRecord(entity, entityId);
    if (!ok) {
      return res.status(status).json({ error: message });
    }

    const { parentId, error: parentError } = parseDocumentParentId(req.body.parentId);
    if (parentError) {
      return res.status(400).json({ error: parentError });
    }

    const filename = sanitizeFilename(uploadedFilename(req.file.originalname));
    const mimeType = req.file.mimetype || "application/octet-stream";
    const sizeBytes = req.file.size;

    if (db.isPostgres()) {
      const noteId = req.body.noteId ? Number(req.body.noteId) : null;
      if (parentId !== null) {
        const parent = await db.getDocumentById(parentId);
        if (!parent) {
          return res.status(404).json({ error: "Parent folder not found" });
        }
        if (parent.entityType !== entity || Number(parent.entityId) !== entityId) {
          return res.status(400).json({ error: "Parent folder belongs to a different record" });
        }
        if (parent.itemKind !== 'folder') {
          return res.status(400).json({ error: "Parent item must be a folder" });
        }
      }

      const created = await db.createDocument(entity, entityId, {
        filename,
        mimeType,
        sizeBytes,
        buffer: req.file.buffer,
        noteId,
        parentId
      });
      return res.status(201).json(created);
    }

    const parentValidation = validateDocumentParentInStore(store, entity, entityId, parentId);
    if (!parentValidation.ok) {
      return res.status(parentValidation.status).json({ error: parentValidation.message });
    }

    const entry = {
      id: nextDocumentId(store),
      entityType: entity,
      entityId,
      itemKind: "file",
      parentId,
      filename,
      mimeType,
      sizeBytes,
      createdAt: new Date().toISOString(),
      data: req.file.buffer.toString("base64"),
      noteId: req.body.noteId ? Number(req.body.noteId) : null
    };
    ensureDocumentsCollection(store);
    store.documents.push(entry);
    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document" });
    }
    return res.status(201).json(stripDocumentData(entry));
  } catch (error) {
    console.error(`Error uploading document for ${entity}:`, error);
    res.status(500).json({ error: "Failed to upload document" });
  }
});

app.post("/:entity/:id/document-folders", authenticateToken, async (req, res) => {
  const entity = req.params.entity;
  const entityId = Number(req.params.id);

  if (!isDocumentEntity(entity)) {
    return respondUnsupportedEntity(res);
  }

  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }

  const folderName = sanitizeFilename(req.body?.name);
  const { parentId, error: parentError } = parseDocumentParentId(req.body?.parentId);
  if (parentError) {
    return res.status(400).json({ error: parentError });
  }

  try {
    const { ok, status, message, store } = await ensureParentRecord(entity, entityId);
    if (!ok) {
      return res.status(status).json({ error: message });
    }

    if (db.isPostgres()) {
      if (parentId !== null) {
        const parent = await db.getDocumentById(parentId);
        if (!parent) {
          return res.status(404).json({ error: "Parent folder not found" });
        }
        if (parent.entityType !== entity || Number(parent.entityId) !== entityId) {
          return res.status(400).json({ error: "Parent folder belongs to a different record" });
        }
        if (parent.itemKind !== 'folder') {
          return res.status(400).json({ error: "Parent item must be a folder" });
        }
      }

      const created = await db.createDocumentFolder(entity, entityId, { name: folderName, parentId });
      return res.status(201).json(created);
    }

    const parentValidation = validateDocumentParentInStore(store, entity, entityId, parentId);
    if (!parentValidation.ok) {
      return res.status(parentValidation.status).json({ error: parentValidation.message });
    }

    const entry = {
      id: nextDocumentId(store),
      entityType: entity,
      entityId,
      itemKind: "folder",
      parentId,
      filename: folderName,
      mimeType: DIRECTORY_MIME_TYPE,
      sizeBytes: 0,
      createdAt: new Date().toISOString(),
      data: "",
      noteId: null,
      archivedAt: null
    };
    ensureDocumentsCollection(store);
    store.documents.push(entry);
    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist folder" });
    }
    return res.status(201).json(stripDocumentData(entry));
  } catch (error) {
    console.error(`Error creating document folder for ${entity}:`, error);
    res.status(500).json({ error: "Failed to create folder" });
  }
});

app.patch("/documents/:documentId", authenticateToken, async (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    if (db.isPostgres()) {
      const doc = await db.getDocumentById(documentId);
      if (!doc) {
        return res.status(404).json({ error: "Document not found" });
      }

      const updates = {};

      if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'parentId')) {
        const { parentId, error: parentError } = parseDocumentParentId(req.body.parentId);
        if (parentError) {
          return res.status(400).json({ error: parentError });
        }

        if (parentId !== null) {
          const parent = await db.getDocumentById(parentId);
          if (!parent) {
            return res.status(404).json({ error: "Parent folder not found" });
          }
          if (parent.entityType !== doc.entityType || Number(parent.entityId) !== Number(doc.entityId)) {
            return res.status(400).json({ error: "Parent folder belongs to a different record" });
          }
          if (parent.itemKind !== 'folder') {
            return res.status(400).json({ error: "Parent item must be a folder" });
          }
          if (parent.id === doc.id || await db.isDocumentDescendant(doc.id, parent.id)) {
            return res.status(400).json({ error: "Cannot move a folder into itself or one of its descendants" });
          }
        }

        updates.parentId = parentId;
      }

      if (typeof req.body?.filename === 'string' && req.body.filename.trim()) {
        updates.filename = sanitizeFilename(req.body.filename);
      }

      if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'labelColor')) {
        const { labelColor, error: labelColorError } = parseDocumentLabelColor(req.body.labelColor);
        if (labelColorError) {
          return res.status(400).json({ error: labelColorError });
        }
        updates.labelColor = labelColor;
      }

      const updated = await db.updateDocumentItem(documentId, updates);
      return res.json(updated);
    }

    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'parentId')) {
      const { parentId, error: parentError } = parseDocumentParentId(req.body.parentId);
      if (parentError) {
        return res.status(400).json({ error: parentError });
      }

      const parentValidation = validateDocumentParentInStore(store, doc.entityType, doc.entityId, parentId, documentId);
      if (!parentValidation.ok) {
        return res.status(parentValidation.status).json({ error: parentValidation.message });
      }

      doc.parentId = parentId;
    }

    if (typeof req.body?.filename === 'string' && req.body.filename.trim()) {
      doc.filename = sanitizeFilename(req.body.filename);
    }

    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'labelColor')) {
      const { labelColor, error: labelColorError } = parseDocumentLabelColor(req.body.labelColor);
      if (labelColorError) {
        return res.status(400).json({ error: labelColorError });
      }
      doc.labelColor = labelColor;
    }

    doc.updatedAt = new Date().toISOString();

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document update" });
    }

    return res.json(stripDocumentData(doc));
  } catch (error) {
    console.error("Error updating document:", error);
    res.status(500).json({ error: "Failed to update document" });
  }
});

app.delete("/documents/:documentId", authenticateToken, async (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    if (db.isPostgres()) {
      const deleted = await db.deleteDocument(documentId);
      if (!deleted) {
        return res.status(404).json({ error: "Document not found" });
      }
      return res.json(deleted);
    }

    const store = readDb();
    const removed = removeDocumentFromStore(store, documentId);
    if (!removed) {
      return res.status(404).json({ error: "Document not found" });
    }
    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document removal" });
    }
    return res.json(stripDocumentData(removed));
  } catch (error) {
    console.error("Error deleting document:", error);
    res.status(500).json({ error: "Failed to delete document" });
  }
});

app.post("/documents/:documentId/archive", authenticateToken, async (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    if (db.isPostgres()) {
      const archived = await db.archiveDocument(documentId);
      if (!archived) {
        return res.status(404).json({ error: "Document not found" });
      }
      return res.json(archived);
    }

    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    if (doc.archivedAt) {
      return res.json(stripDocumentData(doc));
    }

    doc.archivedAt = new Date().toISOString();

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document archive" });
    }

    return res.json(stripDocumentData(doc));
  } catch (error) {
    console.error("Error archiving document:", error);
    res.status(500).json({ error: "Failed to archive document" });
  }
});

app.post("/documents/:documentId/unarchive", authenticateToken, async (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    if (db.isPostgres()) {
      const unarchived = await db.unarchiveDocument(documentId);
      if (!unarchived) {
        return res.status(404).json({ error: "Document not found" });
      }
      return res.json(unarchived);
    }

    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    if (!doc.archivedAt) {
      return res.json(stripDocumentData(doc));
    }

    doc.archivedAt = null;

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document unarchive" });
    }

    return res.json(stripDocumentData(doc));
  } catch (error) {
    console.error("Error unarchiving document:", error);
    res.status(500).json({ error: "Failed to unarchive document" });
  }
});

const stripZipExtension = (filename) => {
  if (typeof filename !== "string") {
    return "Archive";
  }
  const trimmed = filename.replace(/\.zip$/i, "").trim();
  return trimmed.length > 0 ? trimmed : "Archive";
};

const sanitizePathSegment = (segment) => sanitizeFilename(segment).replace(/[\\/]/g, "_");

const splitZipEntryPath = (entryName) => {
  if (typeof entryName !== "string") {
    return [];
  }
  return entryName
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== "." && part !== "..")
    .map((part) => sanitizePathSegment(part));
};

const guessMimeTypeFromName = (filename) => {
  const lower = String(filename || "").toLowerCase();
  const map = {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    txt: "text/plain",
    csv: "text/csv",
    json: "application/json",
    xml: "application/xml",
    html: "text/html",
    htm: "text/html",
    md: "text/markdown",
    zip: "application/zip",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    mov: "video/quicktime"
  };
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  return map[ext] || "application/octet-stream";
};

app.post("/documents/:documentId/extract", authenticateToken, async (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    let zipBuffer = null;
    let parentEntity = null;
    let parentEntityId = null;
    let parentFolderId = null;
    let baseFilename = "Archive";

    if (db.isPostgres()) {
      const doc = await db.getDocumentById(documentId, { includeData: true });
      if (!doc) {
        return res.status(404).json({ error: "Document not found" });
      }
      if (doc.itemKind === "folder") {
        return res.status(400).json({ error: "Cannot extract a folder" });
      }
      if (!/\.zip$/i.test(doc.filename || "")) {
        return res.status(400).json({ error: "Only .zip files can be extracted" });
      }
      zipBuffer = Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data);
      parentEntity = doc.entityType;
      parentEntityId = Number(doc.entityId);
      parentFolderId = doc.parentId ?? null;
      baseFilename = doc.filename;
    } else {
      const store = readDb();
      const doc = findDocumentInStore(store, documentId);
      if (!doc) {
        return res.status(404).json({ error: "Document not found" });
      }
      if (isFolderDocument(doc)) {
        return res.status(400).json({ error: "Cannot extract a folder" });
      }
      if (!/\.zip$/i.test(doc.filename || "")) {
        return res.status(400).json({ error: "Only .zip files can be extracted" });
      }
      zipBuffer = Buffer.from(doc.data || "", "base64");
      parentEntity = doc.entityType;
      parentEntityId = Number(doc.entityId);
      parentFolderId = doc.parentId ?? null;
      baseFilename = doc.filename;
    }

    let zip;
    try {
      zip = new AdmZip(zipBuffer);
    } catch (zipError) {
      console.error("Invalid ZIP file:", zipError);
      return res.status(400).json({ error: "Soubor není platný ZIP archiv" });
    }

    const entries = zip.getEntries();
    if (!entries.length) {
      return res.status(400).json({ error: "ZIP archiv je prázdný" });
    }

    // Reject extracts whose total uncompressed size exceeds the per-file limit (zip-bomb guard).
    let totalUncompressed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory) {
        totalUncompressed += Number(entry.header.size || 0);
      }
      if (totalUncompressed > MAX_DOCUMENT_SIZE_BYTES * 4) {
        return res.status(413).json({ error: `Obsah archivu přesahuje povolený limit ${Math.round(MAX_DOCUMENT_SIZE_BYTES * 4 / (1024 * 1024))} MB.` });
      }
    }

    const baseFolderName = stripZipExtension(baseFilename);

    const ensureFolder = async (parentId, name) => {
      if (db.isPostgres()) {
        const created = await db.createDocumentFolder(parentEntity, parentEntityId, {
          name: sanitizePathSegment(name),
          parentId
        });
        return Number(created.id);
      }

      const store = readDb();
      ensureDocumentsCollection(store);
      const entry = {
        id: nextDocumentId(store),
        entityType: parentEntity,
        entityId: parentEntityId,
        itemKind: "folder",
        parentId,
        filename: sanitizePathSegment(name),
        mimeType: DIRECTORY_MIME_TYPE,
        sizeBytes: 0,
        createdAt: new Date().toISOString(),
        data: "",
        noteId: null,
        archivedAt: null
      };
      store.documents.push(entry);
      if (!writeDb(store)) {
        throw new Error("Failed to persist extracted folder");
      }
      return Number(entry.id);
    };

    const writeFile = async (parentId, name, buffer) => {
      const filename = sanitizePathSegment(name);
      const mimeType = guessMimeTypeFromName(filename);
      if (db.isPostgres()) {
        await db.createDocument(parentEntity, parentEntityId, {
          filename,
          mimeType,
          sizeBytes: buffer.length,
          buffer,
          noteId: null,
          parentId
        });
        return;
      }

      const store = readDb();
      ensureDocumentsCollection(store);
      const entry = {
        id: nextDocumentId(store),
        entityType: parentEntity,
        entityId: parentEntityId,
        itemKind: "file",
        parentId,
        filename,
        mimeType,
        sizeBytes: buffer.length,
        createdAt: new Date().toISOString(),
        data: buffer.toString("base64"),
        noteId: null
      };
      store.documents.push(entry);
      if (!writeDb(store)) {
        throw new Error("Failed to persist extracted file");
      }
    };

    // Build the wrapper folder for the extraction
    const rootExtractFolderId = await ensureFolder(parentFolderId, baseFolderName);

    // Track folders we have created by their relative path inside the archive
    const folderIdByPath = new Map();
    folderIdByPath.set("", rootExtractFolderId);

    const ensurePathFolders = async (segments) => {
      let currentParentId = rootExtractFolderId;
      let currentPath = "";
      for (const segment of segments) {
        currentPath = currentPath ? `${currentPath}/${segment}` : segment;
        if (folderIdByPath.has(currentPath)) {
          currentParentId = folderIdByPath.get(currentPath);
          continue;
        }
        const newId = await ensureFolder(currentParentId, segment);
        folderIdByPath.set(currentPath, newId);
        currentParentId = newId;
      }
      return currentParentId;
    };

    for (const entry of entries) {
      const segments = splitZipEntryPath(entry.entryName);
      if (!segments.length) {
        continue;
      }

      if (entry.isDirectory) {
        await ensurePathFolders(segments);
        continue;
      }

      const fileSegment = segments[segments.length - 1];
      const folderSegments = segments.slice(0, -1);
      const targetParentId = folderSegments.length > 0
        ? await ensurePathFolders(folderSegments)
        : rootExtractFolderId;

      const fileBuffer = entry.getData();
      if (fileBuffer.length > MAX_DOCUMENT_SIZE_BYTES) {
        // Skip overly large extracted file but continue with the rest
        console.warn(`Skipping ${entry.entryName}: exceeds max size`);
        continue;
      }
      await writeFile(targetParentId, fileSegment, fileBuffer);
    }

    return res.status(201).json({ ok: true, folderId: rootExtractFolderId });
  } catch (error) {
    console.error("Error extracting ZIP document:", error);
    res.status(500).json({ error: "Failed to extract archive" });
  }
});

app.get("/documents/:documentId/download", authenticateToken, async (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    if (db.isPostgres()) {
      const doc = await db.getDocumentById(documentId, { includeData: true });
      if (!doc || !doc.data) {
        return res.status(404).json({ error: "Document not found" });
      }
      if (doc.itemKind === 'folder') {
        return res.status(400).json({ error: "Folders cannot be downloaded" });
      }
      const buffer = Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data);
      res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
      res.setHeader("Content-Length", buffer.length);
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(doc.filename)}"`);
      return res.send(buffer);
    }

    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }
    if (isFolderDocument(doc)) {
      return res.status(400).json({ error: "Folders cannot be downloaded" });
    }
    const buffer = Buffer.from(doc.data || "", "base64");
    res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
    res.setHeader("Content-Length", buffer.length);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(doc.filename)}"`);
    return res.send(buffer);
  } catch (error) {
    console.error("Error downloading document:", error);
    res.status(500).json({ error: "Failed to download document" });
  }
});

// --- Public Document Viewing (for Office Online Viewer) ---
const publicDocumentTokens = new Map(); // token -> { documentId, expiresAt }

// Clean up expired tokens periodically
setInterval(() => {
  const now = Date.now();
  for (const [token, info] of publicDocumentTokens.entries()) {
    if (info.expiresAt < now) {
      publicDocumentTokens.delete(token);
    }
  }
}, 60 * 60 * 1000);

app.get("/documents/:documentId/public-token", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  const assignToken = () => {
    const token = crypto.randomBytes(32).toString('hex');
    publicDocumentTokens.set(token, {
      documentId,
      expiresAt: Date.now() + 60 * 60 * 1000
    });

    res.json({ token });
  };

  if (db.isPostgres()) {
    db.getDocumentById(documentId)
      .then((doc) => {
        if (!doc) {
          res.status(404).json({ error: "Document not found" });
          return;
        }
        if (doc.itemKind === 'folder') {
          res.status(400).json({ error: "Folders cannot be viewed" });
          return;
        }
        assignToken();
      })
      .catch((error) => {
        console.error("Error preparing public token:", error);
        res.status(500).json({ error: "Failed to prepare document token" });
      });
    return;
  }

  try {
    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }
    if (isFolderDocument(doc)) {
      return res.status(400).json({ error: "Folders cannot be viewed" });
    }
  } catch (error) {
    console.error("Error preparing public token:", error);
    return res.status(500).json({ error: "Failed to prepare document token" });
  }

  assignToken();
});

app.get("/documents/public/:token", async (req, res) => {
  const token = req.params.token;
  const info = publicDocumentTokens.get(token);

  if (!info || info.expiresAt < Date.now()) {
    return res.status(403).send("Invalid or expired token");
  }

  try {
    if (db.isPostgres()) {
      const doc = await db.getDocumentById(info.documentId, { includeData: true });
      if (!doc || !doc.data) {
        return res.status(404).send("Document not found");
      }
      if (doc.itemKind === 'folder') {
        return res.status(400).send("Folders cannot be viewed");
      }
      const buffer = Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data);
      res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
      res.setHeader("Content-Length", buffer.length);
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(doc.filename)}"`);
      return res.send(buffer);
    }

    const store = readDb();
    const doc = findDocumentInStore(store, info.documentId);
    if (!doc) {
      return res.status(404).send("Document not found");
    }

    if (isFolderDocument(doc)) {
      return res.status(400).send("Folders cannot be viewed");
    }

    const buffer = Buffer.from(doc.data || "", "base64");
    res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
    res.setHeader("Content-Length", buffer.length);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(doc.filename)}"`);
    return res.send(buffer);
  } catch (error) {
    console.error("Error serving public document:", error);
    res.status(500).send("Failed to serve document");
  }
});

// --- Notes Endpoints ---

app.get("/:entity/:id/notes", authenticateToken, async (req, res) => {
  const { entity, id } = req.params;
  const entityId = Number(id);

  if (!DOCUMENT_ENTITY_TYPES.has(entity)) {
    return res.status(400).json({ error: "Invalid entity type" });
  }
  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }

  try {
    if (db.isPostgres()) {
      const notes = await db.getNotes(entity, entityId);
      return res.json(notes);
    }

    const store = readDb();
    const notes = (store.notes || [])
      .filter((n) => n.entityType === entity && n.entityId === entityId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Attach documents linked to each note
    const docs = store.documents || [];
    const notesWithAttachments = notes.map((note) => {
      const noteAttachments = docs
        .filter((d) => d.noteId === note.id)
        .map((d) => stripDocumentData(d));
      return { ...note, attachments: noteAttachments };
    });

    return res.json(notesWithAttachments);
  } catch (error) {
    console.error("Error fetching notes:", error);
    res.status(500).json({ error: "Failed to fetch notes" });
  }
});

app.post("/:entity/:id/notes", authenticateToken, async (req, res) => {
  const { entity, id } = req.params;
  const entityId = Number(id);
  const { content } = req.body;

  if (!DOCUMENT_ENTITY_TYPES.has(entity)) {
    return res.status(400).json({ error: "Invalid entity type" });
  }
  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }
  if (!content || typeof content !== "string" || !content.trim()) {
    return res.status(400).json({ error: "Content is required" });
  }

  try {
    const author = req.user?.username || "Admin";

    if (db.isPostgres()) {
      const newNote = await db.createNote(entity, entityId, { content, author });
      return res.status(201).json(newNote);
    }

    const store = readDb();
    const newNote = {
      id: Date.now(),
      entityType: entity,
      entityId: entityId,
      content: content.trim(),
      author,
      createdAt: new Date().toISOString(),
      updatedAt: null,
      attachments: []
    };

    if (!store.notes) {
      store.notes = [];
    }
    store.notes.push(newNote);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to save note" });
    }

    return res.status(201).json(newNote);
  } catch (error) {
    console.error("Error creating note:", error);
    res.status(500).json({ error: "Failed to create note" });
  }
});

app.put("/notes/:noteId", authenticateToken, async (req, res) => {
  const noteId = Number(req.params.noteId);
  const { content } = req.body ?? {};
  const currentUsername = req.user?.username || "Admin";

  if (Number.isNaN(noteId)) {
    return res.status(400).json({ error: "Invalid note id" });
  }
  if (!content || typeof content !== "string" || !content.trim()) {
    return res.status(400).json({ error: "Content is required" });
  }

  try {
    if (db.isPostgres()) {
      const existingNote = await db.getNoteById(noteId);
      if (!existingNote) {
        return res.status(404).json({ error: "Note not found" });
      }
      if (existingNote.author !== currentUsername) {
        return res.status(403).json({ error: "You can only edit your own notes" });
      }

      const updatedNote = await db.updateNote(noteId, { content: content.trim() });
      if (!updatedNote) {
        return res.status(404).json({ error: "Note not found" });
      }
      return res.json(updatedNote);
    }

    const store = readDb();
    if (!store.notes) {
      return res.status(404).json({ error: "Note not found" });
    }

    const idx = store.notes.findIndex((note) => note.id === noteId);
    if (idx === -1) {
      return res.status(404).json({ error: "Note not found" });
    }

    if (store.notes[idx]?.author !== currentUsername) {
      return res.status(403).json({ error: "You can only edit your own notes" });
    }

    const updatedNote = {
      ...store.notes[idx],
      content: content.trim(),
      updatedAt: new Date().toISOString()
    };

    store.notes[idx] = updatedNote;

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to update note" });
    }

    const docs = store.documents || [];
    const noteAttachments = docs
      .filter((document) => document.noteId === noteId)
      .map((document) => stripDocumentData(document));

    return res.json({ ...updatedNote, attachments: noteAttachments });
  } catch (error) {
    console.error("Error updating note:", error);
    res.status(500).json({ error: "Failed to update note" });
  }
});

app.delete("/notes/:noteId", authenticateToken, async (req, res) => {
  const noteId = Number(req.params.noteId);
  if (Number.isNaN(noteId)) {
    return res.status(400).json({ error: "Invalid note id" });
  }

  try {
    if (db.isPostgres()) {
      const result = await db.deleteNote(noteId);
      if (!result) {
        return res.status(404).json({ error: "Note not found" });
      }
      return res.json({ id: noteId });
    }

    const store = readDb();
    if (!store.notes) {
      return res.status(404).json({ error: "Note not found" });
    }

    const idx = store.notes.findIndex((n) => n.id === noteId);
    if (idx === -1) {
      return res.status(404).json({ error: "Note not found" });
    }

    const removed = store.notes.splice(idx, 1)[0];

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to delete note" });
    }

    return res.json(removed);
  } catch (error) {
    console.error("Error deleting note:", error);
    res.status(500).json({ error: "Failed to delete note" });
  }
});

// AUTH ROUTES
// Debug endpoint - only available in development
app.get("/debug-env", (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(404).json({ error: "Not found" });
  }
  res.json({
    hasDatabaseUrl: !!process.env.DATABASE_URL,
    isPostgres: db.isPostgres(),
    nodeEnv: process.env.NODE_ENV
  });
});

const loginGuard = createLoginGuard();

app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body;
  const lockedMs = loginGuard.lockedFor(username);
  if (lockedMs) {
    res.setHeader("Retry-After", String(Math.ceil(lockedMs / 1000)));
    return res.status(429).json({ error: lockedMessage(lockedMs) });
  }

  try {
    const result = await db.query('SELECT * FROM users WHERE username = $1', [username]);
    const user = result.rows[0];

    if (!user) {
      await loginGuard.recordFailure(username);
      return res.status(401).json({ error: "Invalid credentials" });
    }

    // Compare hashed password
    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      await loginGuard.recordFailure(username);
      return res.status(401).json({ error: "Invalid credentials" });
    }
    loginGuard.recordSuccess(username);

    // Generate Token
    const token = jwt.sign(
      toAuthUser(user),
      EFFECTIVE_JWT_SECRET,
      { expiresIn: "8h" }
    );

    res.json({
      token,
      user: toAuthUser(user)
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Internal server error", details: error.message });
  }
});

// Verify token and return user info
app.get("/auth/me", authenticateToken, (req, res) => {
  res.json(toAuthUser(req.user));
});

// Register - protected, only admins can create new users
app.post("/auth/register", authenticateToken, requireRole('admin'), async (req, res) => {
  const { username, password, role, accessScope, notificationEmail } = req.body;
  
  try {
    if (db.isPostgres()) {
      const check = await db.query('SELECT id FROM users WHERE username = $1', [username]);
      if (check.rows.length > 0) {
        return res.status(400).json({ error: "User already exists" });
      }

      const salt = await bcrypt.genSalt(10);
      const password_hash = await bcrypt.hash(password, salt);

      const result = await db.query(
        'INSERT INTO users (username, password_hash, role, access_scope, notification_email, created_by_user_id, updated_by_user_id) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id',
        [username, password_hash, role || 'employee', normalizeAccessScope(accessScope), normalizeNotificationEmail(notificationEmail), getRequestActorUserId(req) ?? null]
      );

      return res.status(201).json({ message: "User created", userId: result.rows[0].id });
    }

    // Fallback to JSON file
    const dbData = readDb();
    if (!dbData.users) dbData.users = [];
    
    if (dbData.users.find(u => u.username === username)) {
      return res.status(400).json({ error: "User already exists" });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const maxId = dbData.users.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0);
    const newUser = {
      id: maxId + 1,
      username,
      password_hash,
      role: role || 'employee',
      accessScope: normalizeAccessScope(accessScope),
      notification_email: normalizeNotificationEmail(notificationEmail),
      ...createAuditedJsonRecord({}, getRequestActorUserId(req))
    };

    dbData.users.push(newUser);
    writeDb(dbData);

    res.status(201).json({ message: "User created", userId: newUser.id });
  } catch (error) {
    console.error("Register error:", error);
    res.status(500).json({ error: "Internal server error", details: error.message });
  }
});

// CRUD for users
app.get("/users", authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    if (db.isPostgres()) {
      const users = await db.getAll('users');
      return res.json(users.map(serializeManagedUser));
    }

    const dbData = readDb();
    res.json((dbData.users || []).map(serializeManagedUser));
  } catch (error) {
    console.error("Error fetching users:", error);
    res.status(500).json({ error: "Failed to fetch users" });
  }
});

app.get("/users/:id", authenticateToken, requireRole('admin'), async (req, res) => {
  const userId = req.params.id;

  try {
    if (db.isPostgres()) {
      const result = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
      const user = result.rows[0];
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      return res.json(serializeManagedUser(user));
    }

    const dbData = readDb();
    const user = dbData.users?.find(u => u.id === userId);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    res.json(serializeManagedUser(user));
  } catch (error) {
    console.error("Error fetching user:", error);
    res.status(500).json({ error: "Failed to fetch user" });
  }
});

app.post("/users", authenticateToken, requireRole('admin'), async (req, res) => {
  const { username, password, role, accessScope, notificationEmail } = req.body;

  try {
    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    if (db.isPostgres()) {
      const result = await db.query(
        'INSERT INTO users (username, password_hash, role, access_scope, notification_email, created_by_user_id, updated_by_user_id) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *',
        [username, password_hash, role || 'employee', normalizeAccessScope(accessScope), normalizeNotificationEmail(notificationEmail), getRequestActorUserId(req) ?? null]
      );
      return res.status(201).json(serializeManagedUser(result.rows[0]));
    }

    const dbData = readDb();
    const newId = dbData.users.reduce((max, user) => Math.max(max, Number(user.id)), 0) + 1;
    const newUser = {
      id: newId,
      username,
      password_hash,
      role: role || 'employee',
      accessScope: normalizeAccessScope(accessScope),
      notification_email: normalizeNotificationEmail(notificationEmail),
      ...createAuditedJsonRecord({}, getRequestActorUserId(req))
    };
    dbData.users.push(newUser);
    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist user" });
    }
    res.status(201).json(serializeManagedUser(newUser));
  } catch (error) {
    console.error("Error creating user:", error);
    res.status(500).json({ error: "Failed to create user" });
  }
});

app.put("/users/:id", authenticateToken, requireRole('admin'), async (req, res) => {
  const userId = req.params.id;
  const { username, password, role, accessScope, notificationEmail } = req.body;

  try {
    // Prevent changing an admin user's role or access scope.
    // Only block when the incoming value would actually CHANGE the existing value.
    const dbCheck = db.isPostgres()
      ? (await db.query('SELECT role, access_scope FROM users WHERE id = $1', [userId])).rows[0]
      : readDb().users.find(u => String(u.id) === String(userId));
    const existingRole = dbCheck?.role;
    if (existingRole === 'admin' && (role !== undefined || accessScope !== undefined)) {
      const currentScope = normalizeAccessScope(dbCheck?.access_scope ?? dbCheck?.accessScope);
      const roleChanging = role !== undefined && role !== existingRole;
      const scopeChanging = accessScope !== undefined && normalizeAccessScope(accessScope) !== currentScope;
      if (roleChanging || scopeChanging) {
        return res.status(403).json({ error: 'Cannot change role or access scope of an admin user' });
      }
    }

    if (db.isPostgres()) {
      const updates = [];
      const params = [];

      if (username !== undefined) {
        updates.push('username = $' + (params.length + 1));
        params.push(username);
      }

      if (password !== undefined) {
        const salt = await bcrypt.genSalt(10);
        const password_hash = await bcrypt.hash(password, salt);
        updates.push('password_hash = $' + (params.length + 1));
        params.push(password_hash);
      }

      if (role !== undefined) {
        updates.push('role = $' + (params.length + 1));
        params.push(role);
      }

      if (accessScope !== undefined) {
        updates.push('access_scope = $' + (params.length + 1));
        params.push(normalizeAccessScope(accessScope));
      }

      if (notificationEmail !== undefined) {
        updates.push('notification_email = $' + (params.length + 1));
        params.push(normalizeNotificationEmail(notificationEmail));
      }

      if (updates.length === 0) {
        return res.status(400).json({ error: "No valid fields to update" });
      }

      const result = await db.query(
        'UPDATE users SET ' + updates.join(', ') + ', updated_at = CURRENT_TIMESTAMP, updated_by_user_id = $' + (params.length + 1) + ' WHERE id = $' + (params.length + 2) + ' RETURNING *',
        [...params, getRequestActorUserId(req) ?? null, userId]
      );

      const user = result.rows[0];
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      return res.json(serializeManagedUser(user));
    }

    const dbData = readDb();
    const user = dbData.users.find(u => u.id === userId);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (username !== undefined) user.username = username;
    if (password !== undefined) {
      const salt = await bcrypt.genSalt(10);
      user.password_hash = await bcrypt.hash(password, salt);
    }
    if (role !== undefined) user.role = role;
    if (accessScope !== undefined) user.accessScope = normalizeAccessScope(accessScope);
    if (notificationEmail !== undefined) user.notification_email = normalizeNotificationEmail(notificationEmail);
    Object.assign(user, updateAuditedJsonRecord(user, {}, getRequestActorUserId(req)));

    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist user" });
    }
    res.json(serializeManagedUser(user));
  } catch (error) {
    console.error("Error updating user:", error);
    res.status(500).json({ error: "Failed to update user" });
  }
});

app.patch("/users/:id", authenticateToken, requireRole('admin'), async (req, res) => {
  const userId = req.params.id;
  const { username, password, role, accessScope, notificationEmail } = req.body;

  try {
    // Prevent changing an admin user's role or access scope.
    // Only block when the incoming value would actually CHANGE the existing value —
    // resubmitting the same role/scope (e.g. from a UI that always sends them) is fine.
    if (role !== undefined || accessScope !== undefined) {
      const dbCheck = db.isPostgres()
        ? (await db.query('SELECT role, access_scope FROM users WHERE id = $1', [userId])).rows[0]
        : readDb().users.find(u => String(u.id) === String(userId));
      if (dbCheck?.role === 'admin') {
        const currentScope = normalizeAccessScope(dbCheck?.access_scope ?? dbCheck?.accessScope);
        const roleChanging = role !== undefined && role !== dbCheck.role;
        const scopeChanging = accessScope !== undefined && normalizeAccessScope(accessScope) !== currentScope;
        if (roleChanging || scopeChanging) {
          return res.status(403).json({ error: 'Cannot change role or access scope of an admin user' });
        }
      }
    }

    const updates = [];
    const params = [];

    if (username !== undefined) {
      updates.push('username = $' + (params.length + 1));
      params.push(username);
    }

    if (password !== undefined) {
      const salt = await bcrypt.genSalt(10);
      const password_hash = await bcrypt.hash(password, salt);
      updates.push('password_hash = $' + (params.length + 1));
      params.push(password_hash);
    }

    if (role !== undefined) {
      updates.push('role = $' + (params.length + 1));
      params.push(role);
    }

    if (accessScope !== undefined) {
      updates.push('access_scope = $' + (params.length + 1));
      params.push(normalizeAccessScope(accessScope));
    }

    if (notificationEmail !== undefined) {
      updates.push('notification_email = $' + (params.length + 1));
      params.push(normalizeNotificationEmail(notificationEmail));
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    if (db.isPostgres()) {
      const result = await db.query(
        'UPDATE users SET ' + updates.join(', ') + ', updated_at = CURRENT_TIMESTAMP, updated_by_user_id = $' + (params.length + 1) + ' WHERE id = $' + (params.length + 2) + ' RETURNING *',
        [...params, getRequestActorUserId(req) ?? null, userId]
      );

      const updatedUser = result.rows[0];
      if (!updatedUser) {
        return res.status(404).json({ error: 'User not found' });
      }

      return res.json(serializeManagedUser(updatedUser));
    }

    const dbData = readDb();
    const existingUser = dbData.users.find(u => String(u.id) === String(userId));
    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (username !== undefined) existingUser.username = username;
    if (password !== undefined) {
      const salt = await bcrypt.genSalt(10);
      existingUser.password_hash = await bcrypt.hash(password, salt);
    }
    if (role !== undefined) existingUser.role = role;
    if (accessScope !== undefined) existingUser.accessScope = normalizeAccessScope(accessScope);
    if (notificationEmail !== undefined) existingUser.notification_email = normalizeNotificationEmail(notificationEmail);
    Object.assign(existingUser, updateAuditedJsonRecord(existingUser, {}, getRequestActorUserId(req)));

    if (!writeDb(dbData)) {
      return res.status(500).json({ error: 'Failed to persist user' });
    }

    return res.json(serializeManagedUser(existingUser));
  } catch (error) {
    console.error('Error patching user:', error);
    res.status(500).json({ error: 'Failed to update user' });
  }
});

app.delete("/users/:id", authenticateToken, requireRole('admin'), async (req, res) => {
  const userId = req.params.id;

  try {
    if (db.isPostgres()) {
      const result = await db.query('DELETE FROM users WHERE id = $1 RETURNING *', [userId]);
      const user = result.rows[0];
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      return res.json(serializeManagedUser(user));
    }

    const dbData = readDb();
    const idx = dbData.users.findIndex(u => u.id === userId);
    if (idx === -1) {
      return res.status(404).json({ error: "User not found" });
    }
    const [deleted] = dbData.users.splice(idx, 1);
    if (!writeDb(dbData)) {
      return res.status(500).json({ error: "Failed to persist user removal" });
    }
    res.json(serializeManagedUser(deleted));
  } catch (error) {
    console.error("Error deleting user:", error);
    res.status(500).json({ error: "Failed to delete user" });
  }
});

// Generic CRUD route handler factory - all routes require authentication
function createCrudRoutes(tableName) {
  // GET all (with optional status filter) - requires auth
  app.get(`/${tableName}`, authenticateToken, async (req, res) => {
    try {
      const status = req.query.status;
      
      if (db.isPostgres()) {
        const filters = status ? { status } : {};
        const records = await db.getAll(tableName, filters);
        res.json(records);
      } else {
        const dbData = readDb();
        let records = dbData[tableName] || [];
        if (status) {
          records = records.filter(r => r.status === status);
        }
        res.json(records);
      }
    } catch (error) {
      console.error(`Error fetching ${tableName}:`, error);
      res.status(500).json({ error: "Failed to fetch records" });
    }
  });

  // GET by ID - requires auth
  app.get(`/${tableName}/:id`, authenticateToken, async (req, res) => {
    try {
      const id = Number(req.params.id);
      
      if (db.isPostgres()) {
        const record = await db.getById(tableName, id);
        if (!record) return res.status(404).json({ error: "Not found" });
        res.json(record);
      } else {
        const dbData = readDb();
        const record = dbData[tableName]?.find(r => r.id === id);
        if (!record) return res.status(404).json({ error: "Not found" });
        res.json(record);
      }
    } catch (error) {
      console.error(`Error fetching ${tableName} by id:`, error);
      res.status(500).json({ error: "Failed to fetch record" });
    }
  });

  // POST (create) - defaults to pending status, requires auth
  app.post(`/${tableName}`, authenticateToken, async (req, res) => {
    try {
      const data = req.body || {};
      // Default status is 'pending' if not specified
      if (!data.status) {
        data.status = 'pending';
      }
      
      if (db.isPostgres()) {
        const newRecord = await db.create(tableName, data, getRequestActorUserId(req));
        res.status(201).json(newRecord);
      } else {
        const dbData = readDb();
        const maxId = dbData[tableName].reduce((m, r) => (r.id > m ? r.id : m), 0);
        const newRecord = createAuditedJsonRecord({ id: maxId + 1, ...data }, getRequestActorUserId(req), data.created_at);
        dbData[tableName].push(newRecord);
        if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to persist" });
        res.status(201).json(newRecord);
      }
    } catch (error) {
      console.error(`Error creating ${tableName}:`, error);
      res.status(500).json({ error: "Failed to create record" });
    }
  });

  // PUT (update) - requires auth
  app.put(`/${tableName}/:id`, authenticateToken, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const data = req.body || {};
      
      // Validate status if provided
      if (data.status && !VALID_RECORD_STATUSES.includes(data.status)) {
        return res.status(400).json({ error: `Invalid status '${data.status}'. Must be one of: ${VALID_RECORD_STATUSES.join(', ')}` });
      }
      
      if (db.isPostgres()) {
        const updated = await db.update(tableName, id, data, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        res.json(updated);
      } else {
        const dbData = readDb();
        const idx = dbData[tableName].findIndex(r => r.id === id);
        if (idx === -1) return res.status(404).json({ error: "Not found" });
        dbData[tableName][idx] = updateAuditedJsonRecord(dbData[tableName][idx], { ...data, id }, getRequestActorUserId(req));
        if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to persist" });
        res.json(dbData[tableName][idx]);
      }
    } catch (error) {
      console.error(`Error updating ${tableName}:`, error);
      res.status(500).json({ error: "Failed to update record" });
    }
  });

  // DELETE - requires auth
  app.delete(`/${tableName}/:id`, authenticateToken, async (req, res) => {
    try {
      const id = Number(req.params.id);
      
      if (db.isPostgres()) {
        const deleted = await db.delete(tableName, id);
        if (!deleted) return res.status(404).json({ error: "Not found" });
        res.json(deleted);
      } else {
        const dbData = readDb();
        const idx = dbData[tableName].findIndex(r => r.id === id);
        if (idx === -1) return res.status(404).json({ error: "Not found" });
        const [deleted] = dbData[tableName].splice(idx, 1);
        if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to persist" });
        res.json(deleted);
      }
    } catch (error) {
      console.error(`Error deleting ${tableName}:`, error);
      res.status(500).json({ error: "Failed to delete record" });
    }
  });

  // APPROVE - Change status from pending to accepted - requires auth
  app.post(`/${tableName}/:id/approve`, authenticateToken, async (req, res) => {
    try {
      const id = Number(req.params.id);
      
      if (db.isPostgres()) {
        const approved = await db.approve(tableName, id, getRequestActorUserId(req));
        if (!approved) return res.status(404).json({ error: "Not found" });
        res.json(approved);
      } else {
        const dbData = readDb();
        const idx = dbData[tableName].findIndex(r => r.id === id);
        if (idx === -1) return res.status(404).json({ error: "Not found" });
        dbData[tableName][idx] = updateAuditedJsonRecord(dbData[tableName][idx], { status: 'accepted' }, getRequestActorUserId(req));
        if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to persist" });
        res.json(dbData[tableName][idx]);
      }
    } catch (error) {
      console.error(`Error approving ${tableName}:`, error);
      res.status(500).json({ error: "Failed to approve record" });
    }
  });

  // ARCHIVE - Change status to archived (mark for removal) - requires auth
  app.post(`/${tableName}/:id/archive`, authenticateToken, async (req, res) => {
    try {
      const id = Number(req.params.id);

      if (db.isPostgres()) {
        const archived = await db.archive(tableName, id, getRequestActorUserId(req));
        if (!archived) return res.status(404).json({ error: "Not found" });
        res.json(archived);
      } else {
        const dbData = readDb();
        const idx = dbData[tableName].findIndex(r => r.id === id);
        if (idx === -1) return res.status(404).json({ error: "Not found" });
        dbData[tableName][idx] = updateAuditedJsonRecord(dbData[tableName][idx], { status: 'archived' }, getRequestActorUserId(req));
        if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to persist" });
        res.json(dbData[tableName][idx]);
      }
    } catch (error) {
      console.error(`Error archiving ${tableName}:`, error);
      res.status(500).json({ error: "Failed to archive record" });
    }
  });

  // RESTORE - Change status from archived back to accepted - requires auth
  app.post(`/${tableName}/:id/restore`, authenticateToken, async (req, res) => {
    try {
      const id = Number(req.params.id);

      if (db.isPostgres()) {
        const restored = await db.restore(tableName, id, getRequestActorUserId(req));
        if (!restored) return res.status(404).json({ error: "Not found" });
        res.json(restored);
      } else {
        const dbData = readDb();
        const idx = dbData[tableName].findIndex(r => r.id === id);
        if (idx === -1) return res.status(404).json({ error: "Not found" });
        dbData[tableName][idx] = updateAuditedJsonRecord(dbData[tableName][idx], { status: 'accepted' }, getRequestActorUserId(req));
        if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to persist" });
        res.json(dbData[tableName][idx]);
      }
    } catch (error) {
      console.error(`Error restoring ${tableName}:`, error);
      res.status(500).json({ error: "Failed to restore record" });
    }
  });
}

function createFutureFunctionsRoutes() {
  const tableName = 'future_functions';

  app.get('/future-functions', authenticateToken, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;

      if (db.isPostgres()) {
        const filters = status ? { status } : {};
        const records = await db.getAll(tableName, filters);
        return res.json(records);
      }

      const store = readDb();
      let records = store.futureFunctions ?? [];
      if (status) {
        records = records.filter((record) => record.status === status);
      }
      res.json(records);
    } catch (error) {
      console.error('Error fetching future functions:', error);
      res.status(500).json({ error: 'Failed to fetch future functions' });
    }
  });

  app.post('/future-functions', authenticateToken, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const payload = { ...FUTURE_FUNCTION_DEFAULTS, ...pickFutureFunctionFields(req.body) };

      if (db.isPostgres()) {
        const created = await db.create(tableName, payload, getRequestActorUserId(req));
        return res.status(201).json(created);
      }

      const store = readDb();
      const futureFunctions = Array.isArray(store.futureFunctions) ? store.futureFunctions : [];
      const now = new Date().toISOString();
      const maxId = futureFunctions.reduce((max, item) => (item.id > max ? item.id : max), 0);
      const entry = createAuditedJsonRecord(
        { id: maxId + 1, ...payload },
        getRequestActorUserId(req),
        typeof req.body?.created_at === 'string' && req.body.created_at ? req.body.created_at : now
      );
      store.futureFunctions = futureFunctions;
      store.futureFunctions.push(entry);
      if (!writeDb(store)) {
        return res.status(500).json({ error: 'Failed to persist' });
      }
      res.status(201).json(entry);
    } catch (error) {
      console.error('Error creating future function:', error);
      res.status(500).json({ error: 'Failed to create future function' });
    }
  });

  app.put('/future-functions/:id', authenticateToken, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const payload = { ...FUTURE_FUNCTION_DEFAULTS, ...pickFutureFunctionFields(req.body) };

      if (db.isPostgres()) {
        const updated = await db.update(tableName, id, payload, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        return res.json(updated);
      }

      const store = readDb();
      const idx = store.futureFunctions.findIndex((record) => record.id === id);
      if (idx === -1) {
        return res.status(404).json({ error: 'Not found' });
      }
      store.futureFunctions[idx] = updateAuditedJsonRecord(store.futureFunctions[idx], { ...payload, id }, getRequestActorUserId(req));
      if (!writeDb(store)) {
        return res.status(500).json({ error: 'Failed to persist' });
      }
      res.json(store.futureFunctions[idx]);
    } catch (error) {
      console.error('Error updating future function:', error);
      res.status(500).json({ error: 'Failed to update future function' });
    }
  });

  app.patch('/future-functions/:id', authenticateToken, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const patch = pickFutureFunctionFields(req.body);

      if (Object.keys(patch).length === 0) {
        const current = db.isPostgres()
          ? await db.getById(tableName, id)
          : (readDb().futureFunctions ?? []).find((record) => record.id === id);
        if (!current) {
          return res.status(404).json({ error: 'Not found' });
        }
        return res.json(current);
      }

      if (db.isPostgres()) {
        const updated = await db.update(tableName, id, patch, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        return res.json(updated);
      }

      const store = readDb();
      const idx = store.futureFunctions.findIndex((record) => record.id === id);
      if (idx === -1) {
        return res.status(404).json({ error: 'Not found' });
      }
      store.futureFunctions[idx] = updateAuditedJsonRecord(store.futureFunctions[idx], { ...patch, id }, getRequestActorUserId(req));
      if (!writeDb(store)) {
        return res.status(500).json({ error: 'Failed to persist' });
      }
      res.json(store.futureFunctions[idx]);
    } catch (error) {
      console.error('Error patching future function:', error);
      res.status(500).json({ error: 'Failed to patch future function' });
    }
  });

  app.delete('/future-functions/:id', authenticateToken, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const id = Number(req.params.id);

      if (db.isPostgres()) {
        const deleted = await db.delete(tableName, id);
        if (!deleted) {
          return res.status(404).json({ error: 'Not found' });
        }
        return res.status(204).end();
      }

      const store = readDb();
      const before = store.futureFunctions.length;
      store.futureFunctions = store.futureFunctions.filter((record) => record.id !== id);
      if (before === store.futureFunctions.length) {
        return res.status(404).json({ error: 'Not found' });
      }
      if (!writeDb(store)) {
        return res.status(500).json({ error: 'Failed to persist' });
      }
      res.status(204).end();
    } catch (error) {
      console.error('Error deleting future function:', error);
      res.status(500).json({ error: 'Failed to delete future function' });
    }
  });
}

// Health check
app.get("/health", (_req, res) => {
  res.json({ 
    ok: true, 
    database: db.isPostgres() ? 'postgresql' : 'json-file',
    environment: process.env.NODE_ENV || 'development'
  });
});

// Create CRUD routes for all tables

// ============================================
// ENTITY & COMMISSION ENDPOINTS (DUAL MODE)
// ============================================

const resolvePublicSubmissionType = (rawType) => {
  const normalized = String(rawType || '').toLowerCase();
  if (normalized === 'partner' || normalized === 'partners') return 'partner';
  if (normalized === 'client' || normalized === 'clients') return 'client';
  if (normalized === 'tiper' || normalized === 'tipers') return 'tiper';
  return null;
};

const hasCommissionPayload = (commission) => {
  if (!commission || typeof commission !== 'object') return false;
  return Object.values(commission).some((value) => {
    if (value === null || value === undefined || value === false) return false;
    return String(value).trim() !== '';
  });
};

const getPublicSubmissionCommissions = (body) => {
  const arrayPayload = Array.isArray(body?.commissions) ? body.commissions : [];
  if (arrayPayload.length) {
    return arrayPayload.filter(hasCommissionPayload);
  }

  return hasCommissionPayload(body?.commission) ? [body.commission] : [];
};

const createEntityCommissionRoutes = (entityTypes) => {
  for (const type of entityTypes) {
    const Type = type.charAt(0).toUpperCase() + type.slice(1);
    const entitiesPath = `/api/${type}-entities`;
    const commissionsPath = `/api/${type}-commissions`;

    // --- ${Type.toUpperCase()} ENTITIES ---

    app.get(entitiesPath, authenticateToken, async (req, res) => {
      try {
        const getEntities = db[`get${Type}Entities`].bind(db);
        const records = await getEntities(req.query);
        res.json(records);
      } catch (error) {
        console.error(`Error fetching ${type} entities:`, error);
        res.status(500).json({ error: `Failed to fetch ${type} entities` });
      }
    });

    app.get(`${entitiesPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const getEntityById = db[`get${Type}EntityById`].bind(db);
        const entity = await getEntityById(id);
        if (!entity) return res.status(404).json({ error: "Not found" });
        res.json(entity);
      } catch (error) {
        console.error(`Error fetching ${type} entity:`, error);
        res.status(500).json({ error: `Failed to fetch ${type} entity` });
      }
    });

    app.put(`${entitiesPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateEntity = db[`update${Type}Entity`].bind(db);
        const payload = await applyAssignmentPayload(req.body || {});
        const updated = await updateEntity(id, payload, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        await propagateLinkedFieldSync('entity', type, 'public', updated, payload);
        await propagateSubjectFieldSync(type, 'public', updated, payload);
        res.json(updated);
      } catch (error) {
        console.error(`Error updating ${type} entity:`, error);
        res.status(500).json({ error: `Failed to update ${type} entity` });
      }
    });

    app.post(entitiesPath, authenticateToken, async (req, res) => {
      try {
        const createEntity = db[`create${Type}Entity`].bind(db);
        const payload = await applyAssignmentPayload(req.body || {});
        const entity = await createEntity(payload, getRequestActorUserId(req));
        res.status(201).json(entity);
      } catch (error) {
        console.error(`Error creating ${type} entity:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/approve`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateEntity = db[`update${Type}Entity`].bind(db);
        const updated = await updateEntity(id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: 'Not found' });
        res.json(updated);
      } catch (error) {
        console.error(`Error approving ${type} entity:`, error);
        res.status(500).json({ error: `Failed to approve ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/archive`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateEntity = db[`update${Type}Entity`].bind(db);
        const updated = await updateEntity(id, { status: 'archived' }, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: 'Not found' });
        res.json(updated);
      } catch (error) {
        console.error(`Error archiving ${type} entity:`, error);
        res.status(500).json({ error: `Failed to archive ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/restore`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateEntity = db[`update${Type}Entity`].bind(db);
        const updated = await updateEntity(id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: 'Not found' });
        res.json(updated);
      } catch (error) {
        console.error(`Error restoring ${type} entity:`, error);
        res.status(500).json({ error: `Failed to restore ${type} entity` });
      }
    });

    app.delete(`${entitiesPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const deleteEntity = db[`delete${Type}Entity`].bind(db);
        const deleted = await deleteEntity(id);
        if (!deleted) return res.status(404).json({ error: "Not found" });
        res.status(204).end();
      } catch (error) {
        console.error(`Error deleting ${type} entity:`, error);
        res.status(500).json({ error: `Failed to delete ${type} entity` });
      }
    });

    // Create entity with commission
    app.post(`${entitiesPath}/with-commission`, authenticateToken, async (req, res) => {
      try {
        const { entity, commission } = req.body;
        if (!entity) {
          return res.status(400).json({ error: "entity data is required" });
        }
        const createWithCommission = db[`create${Type}WithCommission`].bind(db);
        const normalizedEntity = await applyAssignmentPayload(entity);
        const normalizedCommission = await applyAssignmentPayload(commission || {});
        const result = await createWithCommission(normalizedEntity, normalizedCommission, getRequestActorUserId(req));
        res.status(201).json(result);
      } catch (error) {
        console.error(`Error creating ${type} with commission:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${type} with commission` });
      }
    });

    // --- ${Type.toUpperCase()} COMMISSIONS ---

    app.get(commissionsPath, authenticateToken, async (req, res) => {
      try {
        const getCommissions = db[`get${Type}Commissions`].bind(db);
        const records = await getCommissions(req.query);
        res.json(records);
      } catch (error) {
        console.error(`Error fetching ${type} commissions:`, error);
        res.status(500).json({ error: `Failed to fetch ${type} commissions` });
      }
    });

    app.get(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const getCommissionById = db[`get${Type}CommissionById`].bind(db);
        const commission = await getCommissionById(id);
        if (!commission) return res.status(404).json({ error: "Not found" });
        res.json(commission);
      } catch (error) {
        console.error(`Error fetching ${type} commission:`, error);
        res.status(500).json({ error: `Failed to fetch ${type} commission` });
      }
    });

    app.post(commissionsPath, authenticateToken, async (req, res) => {
      try {
        const createCommission = db[`create${Type}Commission`].bind(db);

        if (req.body?.entity_data) {
          const createWithCommission = db[`create${Type}WithCommission`].bind(db);
          const normalizedEntity = await applyAssignmentPayload(req.body.entity_data);
          const normalizedCommission = await applyAssignmentPayload(req.body.commission_data || {});
          const result = await createWithCommission(normalizedEntity, normalizedCommission, getRequestActorUserId(req));
          return res.status(201).json(result.commission);
        }

        if (req.body?.entity_id) {
          const payload = await applyAssignmentPayload(req.body);
          const newCommission = await createCommission(req.body.entity_id, payload, getRequestActorUserId(req));
          return res.status(201).json(newCommission);
        }

        return res.status(400).json({ error: "Either entity_data or entity_id is required" });
      } catch (error) {
        console.error(`Error creating ${type} commission:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${type} commission` });
      }
    });

    app.put(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateCommission = db[`update${Type}Commission`].bind(db);
        const payload = await applyAssignmentPayload(req.body || {});
        const updated = await updateCommission(id, payload, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        await propagateLinkedFieldSync('commission', type, 'public', updated, payload);
        await propagateDealFieldSync('public', type, updated, payload);
        res.json(updated);
      } catch (error) {
        console.error(`Error updating ${type} commission:`, error);
        res.status(500).json({ error: `Failed to update ${type} commission` });
      }
    });

    app.patch(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateCommission = db[`update${Type}Commission`].bind(db);
        const payload = await applyAssignmentPayload(req.body || {});
        const updated = await updateCommission(id, payload, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        await propagateLinkedFieldSync('commission', type, 'public', updated, payload);
        await propagateDealFieldSync('public', type, updated, payload);
        res.json(updated);
      } catch (error) {
        console.error(`Error patching ${type} commission:`, error);
        res.status(500).json({ error: `Failed to update ${type} commission` });
      }
    });

    app.delete(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const deleteCommission = db[`delete${Type}Commission`].bind(db);
        const success = await deleteCommission(id);
        if (!success) return res.status(404).json({ error: "Not found" });
        res.status(204).end();
      } catch (error) {
        console.error(`Error deleting ${type} commission:`, error);
        res.status(500).json({ error: `Failed to delete ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/approve`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateCommission = db[`update${Type}Commission`].bind(db);
        const updated = await updateCommission(id, { status: "accepted" }, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        if (updated.entity_id) {
          const updateEntity = db[`update${Type}Entity`].bind(db);
          await updateEntity(updated.entity_id, { status: 'accepted' }, getRequestActorUserId(req));
        }
        res.json(updated);
      } catch (error) {
        console.error(`Error approving ${type} commission:`, error);
        res.status(500).json({ error: `Failed to approve ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/archive`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateCommission = db[`update${Type}Commission`].bind(db);
        const updated = await updateCommission(id, { status: "archived" }, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        // Nothing left to work on for this subject — archive it alongside its
        // last commission instead of leaving it in the active table. Partners
        // opt out of this and are archived by hand; see archive-cascade.js.
        if (cascadesArchiveToSubject(type) && updated.entity_id && (await db.hasActiveCommissions(`${type}_commissions`, updated.entity_id)) === false) {
          const updateEntity = db[`update${Type}Entity`].bind(db);
          await updateEntity(updated.entity_id, { status: 'archived' }, getRequestActorUserId(req));
        }
        res.json(updated);
      } catch (error) {
        console.error(`Error archiving ${type} commission:`, error);
        res.status(500).json({ error: `Failed to archive ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/restore`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updateCommission = db[`update${Type}Commission`].bind(db);
        const updated = await updateCommission(id, { status: "accepted" }, getRequestActorUserId(req));
        if (!updated) return res.status(404).json({ error: "Not found" });
        if (updated.entity_id) {
          const updateEntity = db[`update${Type}Entity`].bind(db);
          await updateEntity(updated.entity_id, { status: 'accepted' }, getRequestActorUserId(req));
        }
        res.json(updated);
      } catch (error) {
        console.error(`Error restoring ${type} commission:`, error);
        res.status(500).json({ error: `Failed to restore ${type} commission` });
      }
    });
  }
};

createEntityCommissionRoutes(['partner', 'client', 'tiper']);

const PROJECT_ROUTE_CONFIG = {
  partner: {
    entityTable: 'project_partner_entities',
    commissionTable: 'project_partner_commissions',
    counterKey: 'project_partner',
    commissionKey: 'project_partner',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  client: {
    entityTable: 'project_client_entities',
    commissionTable: 'project_client_commissions',
    counterKey: 'project_client',
    commissionKey: 'project_client',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'service', 'location', 'region', 'info', 'category', 'budget', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'project_name', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  tiper: {
    entityTable: 'project_tiper_entities',
    commissionTable: 'project_tiper_commissions',
    counterKey: 'project_tiper',
    commissionKey: 'project_tiper',
    entityDefaults: {},
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'linked_entity_type', 'linked_commission_id', 'commission_value', 'is_tipped', 'notes']
  }
};

const GROWTH_ROUTE_CONFIG = {
  partner: {
    entityTable: 'growth_partner_entities',
    commissionTable: 'growth_partner_commissions',
    counterKey: 'growth_partner',
    commissionKey: 'growth_partner',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  client: {
    entityTable: 'growth_client_entities',
    commissionTable: 'growth_client_commissions',
    counterKey: 'growth_client',
    commissionKey: 'growth_client',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'service', 'location', 'region', 'info', 'category', 'budget', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'project_name', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  tiper: {
    entityTable: 'growth_tiper_entities',
    commissionTable: 'growth_tiper_commissions',
    counterKey: 'growth_tiper',
    commissionKey: 'growth_tiper',
    entityDefaults: {},
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'linked_entity_type', 'linked_commission_id', 'commission_value', 'is_tipped', 'notes']
  }
};

const pickDefinedFields = (source = {}, fields = []) => {
  const picked = {};
  for (const field of fields) {
    if (source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
};

const buildProjectCommissionResponse = (type, commission, entity) => {
  const payload = {
    id: commission.id,
    commission_id: commission.commission_id,
    entity_id: commission.entity_id,
    entity_code: commission.entity_code,
    status: commission.status,
    position: commission.position,
    budget: commission.budget,
    state: commission.state,
    assigned_to: commission.assigned_to,
    assigned_user_ids: commission.assigned_user_ids ?? [],
    field: commission.field,
    service_position: commission.service_position,
    location: commission.location,
    info: commission.info,
    category: commission.category,
    deadline: commission.deadline,
    priority: commission.priority,
    phone: commission.phone,
    linked_entity_type: commission.linked_entity_type,
    linked_commission_id: commission.linked_commission_id,
    commission_value: commission.commission_value,
    is_tipped: commission.is_tipped,
    notes: commission.notes,
    created_at: commission.created_at,
    updated_at: commission.updated_at,
    created_by_user_id: commission.created_by_user_id ?? null,
    updated_by_user_id: commission.updated_by_user_id ?? null,
    field_activity: commission.field_activity ?? {},
    entity_company_name: entity?.company_name ?? null,
    entity_field: entity?.field ?? null,
    entity_field_specialization: entity?.field_specialization ?? null,
    entity_company_structure: entity?.company_structure ?? null,
    entity_region_structure: entity?.region_structure ?? null,
    entity_tier: entity?.tier ?? null,
    entity_location_geo: entity?.location_geo ?? null,
    entity_location: entity?.location ?? null,
    entity_region: entity?.region ?? null,
    entity_info: entity?.info ?? null,
    entity_category: entity?.category ?? null,
    entity_first_name: entity?.first_name ?? null,
    entity_last_name: entity?.last_name ?? null,
    entity_email: entity?.email ?? null,
    entity_phone: entity?.phone ?? null,
    entity_website: entity?.website ?? null,
    entity_ico: entity?.ico ?? null
  };

  if (type === 'client') {
    payload.project_name = commission.project_name ?? null;
    payload.entity_service = entity?.service ?? null;
    payload.entity_budget = entity?.budget ?? null;
  }

  return payload;
};

const getNamespaceCommissionRows = async (routeConfig, type, filters = {}) => {
  const config = routeConfig[type];
  const [commissions, entities] = await Promise.all([
    db.getAll(config.commissionTable, filters.status ? { status: filters.status } : {}),
    db.getAll(config.entityTable)
  ]);
  const entityMap = new Map((entities ?? []).map((entity) => [Number(entity.id), entity]));

  return (commissions ?? [])
    .map((commission) => buildProjectCommissionResponse(type, commission, entityMap.get(Number(commission.entity_id))))
    .sort((left, right) => String(left.commission_id).localeCompare(String(right.commission_id)));
};

const getNamespaceCommissionRecord = async (routeConfig, type, id) => {
  const config = routeConfig[type];
  const commission = await db.getById(config.commissionTable, id);
  if (!commission) {
    return null;
  }
  const entity = await db.getById(config.entityTable, Number(commission.entity_id));
  return buildProjectCommissionResponse(type, commission, entity);
};

const createNamespaceEntityRecord = async (routeConfig, type, data = {}, actorUserId) => {
  const config = routeConfig[type];
  const entityId = await db.getNextEntityId(config.counterKey);
  return db.create(config.entityTable, {
    entity_id: entityId,
    status: data.status || 'accepted',
    ...config.entityDefaults,
    ...pickDefinedFields(data, config.entityFields.filter((field) => field !== 'status'))
  }, actorUserId);
};

const createNamespaceCommissionRecord = async (routeConfig, type, entityInternalId, data = {}, actorUserId) => {
  const config = routeConfig[type];
  const entity = await db.getById(config.entityTable, Number(entityInternalId));
  if (!entity) {
    throw new Error('Entity not found');
  }

  const commissionNumber = await db.getNextCommissionNumber(config.commissionKey, entity.entity_id);
  const commissionId = `${entity.entity_id}-${String(commissionNumber).padStart(3, '0')}`;
  const created = await db.create(config.commissionTable, {
    commission_id: commissionId,
    entity_id: Number(entityInternalId),
    entity_code: entity.entity_id,
    status: data.status || 'pending',
    ...pickDefinedFields(data, config.commissionFields.filter((field) => field !== 'status'))
  }, actorUserId);

  return getNamespaceCommissionRecord(routeConfig, type, created.id);
};

const createNamespaceEntityCommissionRoutes = (routeConfig, apiPrefix, entityTypes) => {
  for (const type of entityTypes) {
    const config = routeConfig[type];
    const entitiesPath = `/api/${apiPrefix}/${type}-entities`;
    const commissionsPath = `/api/${apiPrefix}/${type}-commissions`;

    app.get(entitiesPath, authenticateToken, async (req, res) => {
      try {
        const filters = typeof req.query.status === 'string' ? { status: req.query.status } : {};
        const records = await db.getAll(config.entityTable, filters);
        res.json((records ?? []).sort((left, right) => String(left.entity_id).localeCompare(String(right.entity_id))));
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} entities:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} entities` });
      }
    });

    app.get(`${entitiesPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const record = await db.getById(config.entityTable, id);
        if (!record) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(record);
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} entity` });
      }
    });

    app.post(entitiesPath, authenticateToken, async (req, res) => {
      try {
        const payload = await applyAssignmentPayload(req.body || {});
        const created = await createNamespaceEntityRecord(routeConfig, type, payload, getRequestActorUserId(req));
        res.status(201).json(created);
      } catch (error) {
        console.error(`Error creating ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${apiPrefix} ${type} entity` });
      }
    });

    app.put(`${entitiesPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const payload = await applyAssignmentPayload(req.body || {});
        const updated = await db.update(config.entityTable, id, pickDefinedFields(payload || {}, config.entityFields), getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (isLinkableNamespace(apiPrefix)) {
          await propagateLinkedFieldSync('entity', type, apiPrefix, updated, payload);
        }
        await propagateSubjectFieldSync(type, apiPrefix, updated, payload);
        res.json(updated);
      } catch (error) {
        console.error(`Error updating ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to update ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/approve`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updated = await db.update(config.entityTable, id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(updated);
      } catch (error) {
        console.error(`Error approving ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to approve ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/archive`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updated = await db.update(config.entityTable, id, { status: 'archived' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(updated);
      } catch (error) {
        console.error(`Error archiving ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to archive ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/restore`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updated = await db.update(config.entityTable, id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(updated);
      } catch (error) {
        console.error(`Error restoring ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to restore ${apiPrefix} ${type} entity` });
      }
    });

    app.delete(`${entitiesPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const deleted = await db.delete(config.entityTable, id);
        if (!deleted) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.status(204).end();
      } catch (error) {
        console.error(`Error deleting ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to delete ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/with-commission`, authenticateToken, async (req, res) => {
      try {
        const { entity, commission } = req.body || {};
        if (!entity) {
          return res.status(400).json({ error: 'entity data is required' });
        }
        const normalizedEntity = await applyAssignmentPayload(entity);
        const normalizedCommission = await applyAssignmentPayload(commission || {});
        const createdEntity = await createNamespaceEntityRecord(routeConfig, type, {
          ...normalizedEntity,
          status: normalizedEntity?.status || normalizedCommission?.status || 'accepted'
        }, getRequestActorUserId(req));
        const createdCommission = await createNamespaceCommissionRecord(routeConfig, type, createdEntity.id, normalizedCommission, getRequestActorUserId(req));
        res.status(201).json({ entity: createdEntity, commission: createdCommission });
      } catch (error) {
        console.error(`Error creating ${apiPrefix} ${type} entity with commission:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${apiPrefix} ${type} entity with commission` });
      }
    });

    app.get(commissionsPath, authenticateToken, async (req, res) => {
      try {
        const filters = typeof req.query.status === 'string' ? { status: req.query.status } : {};
        const records = await getNamespaceCommissionRows(routeConfig, type, filters);
        res.json(records);
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} commissions:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} commissions` });
      }
    });

    app.get(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const record = await getNamespaceCommissionRecord(routeConfig, type, id);
        if (!record) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(record);
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} commission` });
      }
    });

    app.post(commissionsPath, authenticateToken, async (req, res) => {
      try {
        if (req.body?.entity_data) {
          const normalizedEntity = await applyAssignmentPayload(req.body.entity_data);
          const normalizedCommission = await applyAssignmentPayload(req.body.commission_data || {});
          const createdEntity = await createNamespaceEntityRecord(routeConfig, type, {
            ...normalizedEntity,
            status: normalizedEntity?.status || normalizedCommission?.status || 'accepted'
          }, getRequestActorUserId(req));
          const createdCommission = await createNamespaceCommissionRecord(routeConfig, type, createdEntity.id, normalizedCommission, getRequestActorUserId(req));
          return res.status(201).json(createdCommission);
        }

        if (!req.body?.entity_id) {
          return res.status(400).json({ error: 'Either entity_data or entity_id is required' });
        }

        const payload = await applyAssignmentPayload(req.body);
        const created = await createNamespaceCommissionRecord(routeConfig, type, req.body.entity_id, payload, getRequestActorUserId(req));
        res.status(201).json(created);
      } catch (error) {
        console.error(`Error creating ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${apiPrefix} ${type} commission` });
      }
    });

    app.put(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const payload = await applyAssignmentPayload(req.body || {});
        const updated = await db.update(config.commissionTable, id, pickDefinedFields(payload || {}, config.commissionFields), getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (isLinkableNamespace(apiPrefix)) {
          await propagateLinkedFieldSync('commission', type, apiPrefix, updated, payload);
        }
        await propagateDealFieldSync(apiPrefix, type, updated, payload);
        res.json(await getNamespaceCommissionRecord(routeConfig, type, id));
      } catch (error) {
        console.error(`Error updating ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to update ${apiPrefix} ${type} commission` });
      }
    });

    app.patch(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const payload = await applyAssignmentPayload(req.body || {});
        const updated = await db.update(config.commissionTable, id, pickDefinedFields(payload || {}, config.commissionFields), getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (isLinkableNamespace(apiPrefix)) {
          await propagateLinkedFieldSync('commission', type, apiPrefix, updated, payload);
        }
        await propagateDealFieldSync(apiPrefix, type, updated, payload);
        res.json(await getNamespaceCommissionRecord(routeConfig, type, id));
      } catch (error) {
        console.error(`Error patching ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to update ${apiPrefix} ${type} commission` });
      }
    });

    app.delete(`${commissionsPath}/:id`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const deleted = await db.delete(config.commissionTable, id);
        if (!deleted) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.status(204).end();
      } catch (error) {
        console.error(`Error deleting ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to delete ${apiPrefix} ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/approve`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updated = await db.update(config.commissionTable, id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (updated.entity_id) {
          await db.update(config.entityTable, Number(updated.entity_id), { status: 'accepted' }, getRequestActorUserId(req));
        }
        res.json(await getNamespaceCommissionRecord(routeConfig, type, id));
      } catch (error) {
        console.error(`Error approving ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to approve ${apiPrefix} ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/archive`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updated = await db.update(config.commissionTable, id, { status: 'archived' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        // Nothing left to work on for this subject — archive it alongside its
        // last commission instead of leaving it in the active table. Partners
        // opt out of this and are archived by hand; see archive-cascade.js.
        if (cascadesArchiveToSubject(type) && updated.entity_id && (await db.hasActiveCommissions(config.commissionTable, Number(updated.entity_id))) === false) {
          await db.update(config.entityTable, Number(updated.entity_id), { status: 'archived' }, getRequestActorUserId(req));
        }
        res.json(await getNamespaceCommissionRecord(routeConfig, type, id));
      } catch (error) {
        console.error(`Error archiving ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to archive ${apiPrefix} ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/restore`, authenticateToken, async (req, res) => {
      try {
        const id = Number(req.params.id);
        const updated = await db.update(config.commissionTable, id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (updated.entity_id) {
          await db.update(config.entityTable, Number(updated.entity_id), { status: 'accepted' }, getRequestActorUserId(req));
        }
        res.json(await getNamespaceCommissionRecord(routeConfig, type, id));
      } catch (error) {
        console.error(`Error restoring ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to restore ${apiPrefix} ${type} commission` });
      }
    });
  }
};

createNamespaceEntityCommissionRoutes(PROJECT_ROUTE_CONFIG, 'projects', ['partner', 'client', 'tiper']);
createNamespaceEntityCommissionRoutes(GROWTH_ROUTE_CONFIG, 'growth', ['partner', 'client', 'tiper']);

// =============================================================================
// SECTION LINKING — Veřejné ⇄ Growth Club ⇄ Neveřejné synced groups
// =============================================================================

const NAMESPACE_ROUTE_CONFIGS = { growth: GROWTH_ROUTE_CONFIG, projects: PROJECT_ROUTE_CONFIG };

const createEntityCounterpart = async (type, targetNamespace, sourceRow, actorUserId) => {
  const payload = pickCoreFields('entity', type, sourceRow);
  const routeConfig = NAMESPACE_ROUTE_CONFIGS[targetNamespace];
  if (routeConfig) {
    return createNamespaceEntityRecord(routeConfig, type, payload, actorUserId);
  }
  const Type = type.charAt(0).toUpperCase() + type.slice(1);
  return db[`create${Type}Entity`](payload, actorUserId);
};

const deleteEntityCounterpart = async (type, targetNamespace, internalId) => {
  const routeConfig = NAMESPACE_ROUTE_CONFIGS[targetNamespace];
  if (routeConfig) {
    return db.delete(routeConfig[type].entityTable, internalId);
  }
  const Type = type.charAt(0).toUpperCase() + type.slice(1);
  return db[`delete${Type}Entity`](internalId);
};

const createCommissionCounterpart = async (type, targetNamespace, targetEntityInternalId, sourceRow, actorUserId, overrides = {}) => {
  const payload = { ...pickCoreFields('commission', type, sourceRow), ...overrides };
  const routeConfig = NAMESPACE_ROUTE_CONFIGS[targetNamespace];
  if (routeConfig) {
    return createNamespaceCommissionRecord(routeConfig, type, targetEntityInternalId, payload, actorUserId);
  }
  const Type = type.charAt(0).toUpperCase() + type.slice(1);
  return db[`create${Type}Commission`](targetEntityInternalId, payload, actorUserId);
};

const deleteCommissionCounterpart = async (type, targetNamespace, internalId) => {
  const routeConfig = NAMESPACE_ROUTE_CONFIGS[targetNamespace];
  if (routeConfig) {
    return db.delete(routeConfig[type].commissionTable, internalId);
  }
  const Type = type.charAt(0).toUpperCase() + type.slice(1);
  return db[`delete${Type}Commission`](internalId);
};

// True if some other linkable namespace (besides ownNamespace) still holds a
// row sharing linkId — i.e. the group hasn't shrunk down to this row alone.
const anyCounterpartExists = async (kind, type, ownNamespace, linkId) => {
  if (!linkId) return false;
  for (const ns of otherNamespaces(ownNamespace)) {
    const table = resolveTable(kind, type, ns);
    if (!table) continue;
    const row = await db.getByField(table, 'link_id', linkId);
    if (row) return true;
  }
  return false;
};

// Propagate core-field changes from a just-updated linked row to every other
// linked counterpart. Status/assignment/ids stay independent per section.
const propagateLinkedFieldSync = async (kind, type, namespace, updatedRow, incomingPayload) => {
  try {
    if (!updatedRow?.link_id) return;
    const coreUpdates = pickCoreFields(kind, type, incomingPayload || {});
    if (Object.keys(coreUpdates).length === 0) return;
    for (const targetNamespace of otherNamespaces(namespace)) {
      const targetTable = resolveTable(kind, type, targetNamespace);
      const counterpart = await db.getByField(targetTable, 'link_id', updatedRow.link_id);
      if (!counterpart) continue;
      await db.update(targetTable, counterpart.id, coreUpdates);
    }
  } catch (error) {
    console.error(`Error propagating linked ${kind} sync:`, error);
  }
};

// ── Linking a subject to a row that already exists in another section ──
// (section-link-match.js). Unlike the copy made by a plain attach, this reads
// and changes an existing row of the other section, so the user needs access
// to both sections, and viewers cannot do it.
const canLinkAcrossSections = (req, ...namespaces) => {
  const scope = normalizeAccessScope(req.user?.accessScope ?? req.user?.access_scope);
  return namespaces.every((namespace) => scopeAllowsNamespace(scope, namespace));
};

// The row and every row mirroring it (the same link_id), with their sections.
const sectionLinkGroup = async (type, namespace, row) => {
  const members = [{ namespace, row }];
  if (row.link_id) {
    for (const ns of otherNamespaces(namespace)) {
      const twin = await db.getByField(resolveTable('entity', type, ns), 'link_id', row.link_id);
      if (twin) members.push({ namespace: ns, row: twin });
    }
  }
  return members;
};

// Rows in the target section that look like this subject and are not linked
// with it yet. One that already mirrors a row of a section this subject's
// group also lives in cannot be linked; it is listed with the reason.
app.get('/api/section-link/candidates', authenticateToken, async (req, res) => {
  try {
    const { type, namespace, id, targetNamespace } = req.query || {};
    if (!isValidSectionLinkRequest({ kind: 'entity', type, namespace, id }) || !isLinkableNamespace(targetNamespace) || targetNamespace === namespace) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    if (!canLinkAcrossSections(req, namespace, targetNamespace)) {
      return res.status(403).json({ error: 'Insufficient scope permissions' });
    }
    const source = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });
    const sourceNamespaces = (await sectionLinkGroup(type, namespace, source)).map((member) => member.namespace);
    if (sourceNamespaces.includes(targetNamespace)) return res.json({ candidates: [] });
    const found = findLinkCandidates(source, await db.getAll(resolveTable('entity', type, targetNamespace))).slice(0, 8);
    const candidates = [];
    for (const candidate of found) {
      const group = await sectionLinkGroup(type, targetNamespace, candidate.row);
      const conflict = groupConflict(sourceNamespaces, group.map((member) => member.namespace));
      candidates.push(toCandidate(candidate, conflict ? `Už je propojený se záznamem v sekci ${namespaceLabel(conflict)}.` : null));
    }
    res.json({ candidates });
  } catch (error) {
    console.error('Error finding section-link candidates:', error);
    res.status(500).json({ error: error.message || 'Failed to find section-link candidates' });
  }
});

app.get('/api/section-link/status', authenticateToken, async (req, res) => {
  try {
    const { kind, type, namespace, id } = req.query || {};
    if (!isValidSectionLinkRequest({ kind, type, namespace, id })) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    const sourceTable = resolveTable(kind, type, namespace);
    const source = await db.getById(sourceTable, Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });

    const linkedNamespaces = [];
    if (source.link_id) {
      for (const ns of otherNamespaces(namespace)) {
        const table = resolveTable(kind, type, ns);
        const counterpart = await db.getByField(table, 'link_id', source.link_id);
        if (counterpart) linkedNamespaces.push(ns);
      }
    }

    res.json({ linkId: source.link_id || null, linkedNamespaces });
  } catch (error) {
    console.error('Error fetching section-link status:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch section-link status' });
  }
});

app.post('/api/section-link/attach', authenticateToken, async (req, res) => {
  try {
    const { kind, type, namespace, id, targetNamespace } = req.body || {};
    if (!isValidSectionLinkRequest({ kind, type, namespace, id }) || !isLinkableNamespace(targetNamespace) || targetNamespace === namespace) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    const actorUserId = getRequestActorUserId(req);
    const sourceTable = resolveTable(kind, type, namespace);
    const source = await db.getById(sourceTable, Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });

    // targetId: link with that existing row of the target section instead of
    // making a copy. Both rows (and anything already mirroring them) end up
    // in one group holding the merged values (mergeLinkedCore).
    const { targetId } = req.body || {};
    if (targetId !== undefined && targetId !== null && targetId !== '') {
      if (kind !== 'entity') return res.status(400).json({ error: 'S existujícím záznamem lze propojit jen subjekt.' });
      if (req.user?.role === 'viewer') return res.status(403).json({ error: 'Viewer accounts cannot modify data' });
      if (!canLinkAcrossSections(req, namespace, targetNamespace)) {
        return res.status(403).json({ error: 'Insufficient scope permissions' });
      }
      const targetTable = resolveTable('entity', type, targetNamespace);
      const target = await db.getById(targetTable, Number(targetId));
      if (!target) return res.status(404).json({ error: 'Záznam v cílové sekci neexistuje.' });
      if (source.link_id && source.link_id === target.link_id) {
        return res.json({ linkId: source.link_id, counterpart: target, linkedExisting: true });
      }
      const sourceGroup = await sectionLinkGroup(type, namespace, source);
      const targetGroup = await sectionLinkGroup(type, targetNamespace, target);
      const conflict = groupConflict(sourceGroup.map((member) => member.namespace), targetGroup.map((member) => member.namespace));
      if (conflict) {
        return res.status(409).json({ error: `Nelze propojit: jeden ze záznamů už má propojený záznam v sekci ${namespaceLabel(conflict)}.` });
      }
      const linkId = source.link_id || target.link_id || crypto.randomUUID();
      const merged = mergeLinkedCore(type, source, target);
      let counterpart = target;
      for (const member of [...sourceGroup, ...targetGroup]) {
        const table = resolveTable('entity', type, member.namespace);
        const changes = changedCore(member.row, merged);
        let row = member.row;
        if (Object.keys(changes).length) row = (await db.update(table, member.row.id, changes, actorUserId)) || row;
        if (row.link_id !== linkId) row = (await db.setLinkId(table, member.row.id, linkId)) || row;
        if (member.row === target) counterpart = row;
      }
      return res.json({ linkId, counterpart, linkedExisting: true });
    }

    if (kind === 'commission') {
      const entityTable = resolveTable('entity', type, namespace);
      const parentEntity = await db.getById(entityTable, Number(source.entity_id));
      if (!parentEntity) return res.status(400).json({ error: 'Parent entity not found' });

      let targetEntity = parentEntity.link_id
        ? await db.getByField(resolveTable('entity', type, targetNamespace), 'link_id', parentEntity.link_id)
        : null;

      if (!targetEntity) {
        const parentLinkId = parentEntity.link_id || crypto.randomUUID();
        const createdEntity = await createEntityCounterpart(type, targetNamespace, parentEntity, actorUserId);
        targetEntity = await db.setLinkId(resolveTable('entity', type, targetNamespace), createdEntity.id, parentLinkId);
        await db.setLinkId(entityTable, parentEntity.id, parentLinkId);
      }

      const commissionLinkId = source.link_id || crypto.randomUUID();
      const createdCommission = await createCommissionCounterpart(type, targetNamespace, targetEntity.id, source, actorUserId);
      const updatedCounterpart = await db.setLinkId(resolveTable('commission', type, targetNamespace), createdCommission.id, commissionLinkId);
      await db.setLinkId(sourceTable, source.id, commissionLinkId);

      return res.status(201).json({ linkId: commissionLinkId, counterpart: updatedCounterpart });
    }

    const linkId = source.link_id || crypto.randomUUID();
    const created = await createEntityCounterpart(type, targetNamespace, source, actorUserId);
    const updatedCounterpart = await db.setLinkId(resolveTable('entity', type, targetNamespace), created.id, linkId);
    await db.setLinkId(sourceTable, source.id, linkId);

    res.status(201).json({ linkId, counterpart: updatedCounterpart });
  } catch (error) {
    console.error('Error attaching section link:', error);
    res.status(500).json({ error: error.message || 'Failed to attach section link' });
  }
});

app.post('/api/section-link/detach', authenticateToken, async (req, res) => {
  try {
    const { kind, type, namespace, id, targetNamespace } = req.body || {};
    if (!isValidSectionLinkRequest({ kind, type, namespace, id }) || !isLinkableNamespace(targetNamespace) || targetNamespace === namespace) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    const sourceTable = resolveTable(kind, type, namespace);
    const source = await db.getById(sourceTable, Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });
    if (!source.link_id) return res.status(400).json({ error: 'Record is not linked to another section' });

    const targetTable = resolveTable(kind, type, targetNamespace);
    const counterpart = await db.getByField(targetTable, 'link_id', source.link_id);

    if (counterpart) {
      if (kind === 'entity') {
        await deleteEntityCounterpart(type, targetNamespace, counterpart.id);
        // The counterpart entity's own commissions cascade-deleted with it.
        // Clear stale link_id on this side's commissions that lost every pair.
        const commissionTable = resolveTable('commission', type, namespace);
        const orphanCandidates = (await db.getAll(commissionTable)).filter(
          (c) => Number(c.entity_id) === Number(source.id) && c.link_id
        );
        for (const orphan of orphanCandidates) {
          const stillLinked = await anyCounterpartExists('commission', type, namespace, orphan.link_id);
          if (!stillLinked) {
            await db.setLinkId(commissionTable, orphan.id, null);
          }
        }
      } else {
        await deleteCommissionCounterpart(type, targetNamespace, counterpart.id);
      }
    }

    // Only clear this row's own link_id if the group has shrunk to just this
    // row — if it's still linked to the third section, that pairing stands.
    const stillLinkedElsewhere = await anyCounterpartExists(kind, type, namespace, source.link_id);
    if (!stillLinkedElsewhere) {
      await db.setLinkId(sourceTable, source.id, null);
    }

    res.json({ ok: true });
  } catch (error) {
    console.error('Error detaching section link:', error);
    res.status(500).json({ error: error.message || 'Failed to detach section link' });
  }
});

// =============================================================================
// DEAL LINKING — connect the clients / partners / tipaři of one commission.
// A deal holds any number of participants of each type, and each of them may
// live in a different section (Veřejné / Growth Club / Neveřejné), so a deal is
// resolved across all of them.
// =============================================================================

// Every commission of `type` belonging to this deal, wherever it lives. Each
// entry carries the namespace so callers know which section to write back to.
const findDealMembers = async (type, dealId) => {
  if (!dealId) return [];
  const members = [];
  for (const ns of DEAL_NAMESPACES) {
    const table = resolveTable('commission', type, ns);
    if (!table) continue;
    for (const row of await db.getAllByField(table, 'deal_id', dealId)) {
      members.push({ row, namespace: ns });
    }
  }
  return members;
};

// Is this member the very row the request is acting on?
const isSameCommission = (member, namespace, row) =>
  member.namespace === namespace && Number(member.row.id) === Number(row.id);

const buildDealSlot = async (type, namespace, commissionRow) => {
  if (!commissionRow) return null;
  const entityTable = resolveTable('entity', type, namespace);
  const entity = entityTable ? await db.getById(entityTable, Number(commissionRow.entity_id)) : null;
  return {
    type,
    namespace,
    namespaceLabel: dealNamespaceLabel(namespace),
    commissionInternalId: commissionRow.id,
    commissionId: commissionRow.commission_id,
    status: commissionRow.status,
    entityInternalId: entity ? entity.id : null,
    entityCode: entity ? entity.entity_id : null,
    name: entityDisplayName(entity),
  };
};

// Each type's participants, as a list. The commission the panel is open on
// always leads its own type's list, even before the deal has an id of its own.
const buildDealStatus = async (namespace, sourceType, sourceRow) => {
  const dealId = sourceRow.deal_id || null;
  const slots = {};
  for (const type of DEAL_TYPES) {
    let members = await findDealMembers(type, dealId);
    if (type === sourceType) {
      members = [
        { row: sourceRow, namespace },
        ...members.filter((member) => !isSameCommission(member, namespace, sourceRow)),
      ];
    }
    slots[type] = [];
    for (const member of members) {
      slots[type].push(await buildDealSlot(type, member.namespace, member.row));
    }
  }
  return { dealId, slots };
};

// How many commissions currently share this dealId, of any type, across all
// sections.
const countDealMembers = async (dealId) => {
  if (!dealId) return 0;
  let count = 0;
  for (const type of DEAL_TYPES) {
    count += (await findDealMembers(type, dealId)).length;
  }
  return count;
};

// Propagate core-field edits from a just-updated commission to every other
// participant of its deal, in whichever section each of them lives. A deal can
// hold several participants of the source's own type, so that type is walked
// too — skipping only the row the edit came from.
const propagateDealFieldSync = async (namespace, sourceType, updatedRow, incomingPayload) => {
  try {
    if (!updatedRow?.deal_id) return;
    for (const targetType of DEAL_TYPES) {
      const coreUpdates = pickCoreFields('commission', targetType, incomingPayload || {});
      if (Object.keys(coreUpdates).length === 0) continue;
      for (const member of await findDealMembers(targetType, updatedRow.deal_id)) {
        if (targetType === sourceType && isSameCommission(member, namespace, updatedRow)) continue;
        await db.update(resolveTable('commission', targetType, member.namespace), member.row.id, coreUpdates);
      }
    }
  } catch (error) {
    console.error('Error propagating deal sync:', error);
  }
};

app.get('/api/deal-link/status', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id } = req.query || {};
    if (!isValidDealRequest({ namespace, type, id })) {
      return res.status(400).json({ error: 'Invalid deal-link request' });
    }
    const source = await db.getById(resolveTable('commission', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });
    res.json(await buildDealStatus(namespace, type, source));
  } catch (error) {
    console.error('Error fetching deal-link status:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch deal-link status' });
  }
});

app.post('/api/deal-link/attach', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, targetEntityId } = req.body || {};
    const target = resolveDealTarget(req.body || {});
    if (!isValidDealRequest({ namespace, type, id }) || !target) {
      return res.status(400).json({ error: 'Invalid deal-link request' });
    }
    if (targetEntityId === undefined || targetEntityId === null || targetEntityId === '') {
      return res.status(400).json({ error: 'targetEntityId is required' });
    }
    const { targetType, targetNamespace } = target;
    const actorUserId = getRequestActorUserId(req);
    const sourceTable = resolveTable('commission', type, namespace);
    const source = await db.getById(sourceTable, Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });

    // The counterparty subject lives in its own section, which need not be the
    // source's — that's what makes cross-section deals possible.
    const targetEntity = await db.getById(resolveTable('entity', targetType, targetNamespace), Number(targetEntityId));
    if (!targetEntity) return res.status(400).json({ error: 'Target subject not found' });

    const dealId = source.deal_id || crypto.randomUUID();
    if (!source.deal_id) {
      await db.setDealId(sourceTable, source.id, dealId);
      source.deal_id = dealId;
    }

    // A deal takes any number of participants per type, but each subject joins
    // it once — picking one that is already on the deal is a no-op rather than
    // a second identical mirror commission under it. That also covers picking
    // the source commission's own subject.
    const alreadyOnDeal = (await findDealMembers(targetType, dealId)).some(
      (member) => member.namespace === targetNamespace && Number(member.row.entity_id) === Number(targetEntity.id)
    );
    if (alreadyOnDeal) {
      return res.json(await buildDealStatus(namespace, type, await db.getById(sourceTable, source.id)));
    }

    // The mirror is created under the target subject, so it lands in the target
    // subject's section. It starts in the same approval state as the commission
    // it was created from — without this it would default to "pending" and land
    // in the counterparty's "Ke schválení" tab, so linking an active commission
    // looked like it had added nothing at all to the other side's Zakázky grid.
    const created = await createCommissionCounterpart(targetType, targetNamespace, targetEntity.id, source, actorUserId, {
      status: source.status || 'accepted',
    });
    await db.setDealId(resolveTable('commission', targetType, targetNamespace), created.id, dealId);

    const refreshedSource = await db.getById(sourceTable, source.id);
    res.status(201).json(await buildDealStatus(namespace, type, refreshedSource));
  } catch (error) {
    console.error('Error attaching deal link:', error);
    res.status(500).json({ error: error.message || 'Failed to attach deal link' });
  }
});

app.post('/api/deal-link/detach', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, targetType, targetCommissionId, targetNamespace } = req.body || {};
    if (!isValidDealRequest({ namespace, type, id }) || !isDealType(targetType)) {
      return res.status(400).json({ error: 'Invalid deal-link request' });
    }
    const sourceTable = resolveTable('commission', type, namespace);
    const source = await db.getById(sourceTable, Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });

    const dealId = source.deal_id;
    if (dealId) {
      // A type can hold several participants now, so the one being dropped is
      // named by its commission id. The commission the panel is open on is
      // never a candidate — it leaves a deal by dropping the others.
      const candidates = (await findDealMembers(targetType, dealId)).filter(
        (member) => !(targetType === type && isSameCommission(member, namespace, source))
      );
      const targeted = targetCommissionId === undefined || targetCommissionId === null || targetCommissionId === ''
        // No id given: an older client, which only ever had one side per type.
        ? candidates
        : candidates.filter((member) => (
          Number(member.row.id) === Number(targetCommissionId)
          && (!targetNamespace || member.namespace === targetNamespace)
        ));

      for (const member of targeted) {
        await deleteCommissionCounterpart(targetType, member.namespace, member.row.id);
      }

      // If the deal has shrunk to a single commission, drop the grouping.
      if ((await countDealMembers(dealId)) < MIN_DEAL_MEMBERS) {
        for (const t of DEAL_TYPES) {
          for (const remaining of await findDealMembers(t, dealId)) {
            await db.setDealId(resolveTable('commission', t, remaining.namespace), remaining.row.id, null);
          }
        }
        source.deal_id = null;
      }
    }

    const refreshedSource = await db.getById(sourceTable, source.id);
    res.json(await buildDealStatus(namespace, type, refreshedSource));
  } catch (error) {
    console.error('Error detaching deal link:', error);
    res.status(500).json({ error: error.message || 'Failed to detach deal link' });
  }
});

// =============================================================================
// SUBJECT IDENTITY — the same subject acting as Klient / Partner / Tipař.
//
// A subject is stored once per role, so its commissions used to be visible only
// from the one section the profile panel happened to be open in. `subject_id`
// ties those role records together; these routes read and edit that grouping,
// and move a commission from one of the subject's roles to another.
// See subject-identity.js.
// =============================================================================

const setSubjectIdOn = async (identity, subjectId) => {
  if ((identity.row.subject_id ?? null) === (subjectId ?? null)) return;
  await db.setSubjectId(resolveTable('entity', identity.type, identity.namespace), identity.row.id, subjectId);
  identity.row.subject_id = subjectId;
};

/**
 * Every entity row that is the same real subject as `startRow`: the transitive
 * closure over `subject_id` (the same subject in another role) and `link_id`
 * (the same row mirrored into another section).
 */
const collectSubjectIdentities = async (type, namespace, startRow) => {
  const found = new Map();
  const queue = [{ type, namespace, row: startRow }];

  while (queue.length > 0) {
    const current = queue.shift();
    const key = subjectIdentityKey(current.type, current.namespace, current.row.id);
    if (found.has(key)) continue;
    found.set(key, current);

    if (current.row.subject_id) {
      for (const role of SUBJECT_ROLES) {
        for (const ns of SUBJECT_NAMESPACES) {
          const table = resolveTable('entity', role, ns);
          if (!table) continue;
          for (const row of await db.getAllByField(table, 'subject_id', current.row.subject_id)) {
            queue.push({ type: role, namespace: ns, row });
          }
        }
      }
    }

    if (current.row.link_id) {
      for (const ns of otherNamespaces(current.namespace)) {
        const table = resolveTable('entity', current.type, ns);
        if (!table) continue;
        const twin = await db.getByField(table, 'link_id', current.row.link_id);
        if (twin) queue.push({ type: current.type, namespace: ns, row: twin });
      }
    }
  }

  return [...found.values()];
};

/**
 * Push a subject's shared contact/location fields (SUBJECT_SHARED_FIELDS)
 * from a just-updated role record onto every OTHER record of the same
 * subject — every other role, and each role's own cross-section mirrors.
 * The cross-ROLE twin of propagateLinkedFieldSync, which only syncs within
 * one role across sections; Obor/Zaměření are excluded here so each role
 * keeps its own.
 */
const propagateSubjectFieldSync = async (type, namespace, updatedRow, incomingPayload) => {
  try {
    const sharedUpdates = pickSubjectSharedFields(incomingPayload || {});
    if (Object.keys(sharedUpdates).length === 0) return;
    const selfKey = subjectIdentityKey(type, namespace, updatedRow.id);
    for (const identity of await collectSubjectIdentities(type, namespace, updatedRow)) {
      if (subjectIdentityKey(identity.type, identity.namespace, identity.row.id) === selfKey) continue;
      const table = resolveTable('entity', identity.type, identity.namespace);
      if (!table) continue;
      await db.update(table, identity.row.id, sharedUpdates);
    }
  } catch (error) {
    console.error('Error propagating subject field sync:', error);
  }
};

/**
 * The row together with its cross-section mirrors. Those are the same record,
 * not separate identities, so they join and leave a subject group as one.
 */
const collectSubjectLinkTwins = async (type, namespace, row) => {
  const twins = [{ type, namespace, row }];
  if (!row.link_id) return twins;
  for (const ns of otherNamespaces(namespace)) {
    const table = resolveTable('entity', type, ns);
    if (!table) continue;
    const twin = await db.getByField(table, 'link_id', row.link_id);
    if (twin) twins.push({ type, namespace: ns, row: twin });
  }
  return twins;
};

const buildSubjectIdentityView = (identity, selfKey) => ({
  key: subjectIdentityKey(identity.type, identity.namespace, identity.row.id),
  type: identity.type,
  namespace: identity.namespace,
  namespaceLabel: subjectNamespaceLabel(identity.namespace),
  entityInternalId: identity.row.id,
  entityCode: identity.row.entity_id,
  name: entityDisplayName(identity.row),
  status: identity.row.status,
  self: subjectIdentityKey(identity.type, identity.namespace, identity.row.id) === selfKey,
});

/**
 * The subject's identities and commissions, grouped by role. `status` scopes the
 * commissions to the tab the panel was opened from, so the three role tables
 * agree with the grid behind them instead of mixing archived rows into the
 * active view.
 */
const buildSubjectStatus = async (namespace, type, sourceRow, status) => {
  const identities = await collectSubjectIdentities(type, namespace, sourceRow);
  const selfKey = subjectIdentityKey(type, namespace, sourceRow.id);
  const roles = {};

  for (const role of SUBJECT_ROLES) {
    const roleIdentities = identities.filter((identity) => identity.type === role);
    const commissions = [];

    for (const identity of roleIdentities) {
      const table = resolveTable('commission', role, identity.namespace);
      if (!table) continue;
      for (const row of await db.getAllByField(table, 'entity_id', identity.row.id)) {
        if (status && row.status !== status) continue;
        commissions.push({
          ...subjectCommissionSummary(row),
          type: role,
          namespace: identity.namespace,
          namespaceLabel: subjectNamespaceLabel(identity.namespace),
          entityInternalId: identity.row.id,
          entityCode: identity.row.entity_id,
          entityName: entityDisplayName(identity.row),
          self: subjectIdentityKey(role, identity.namespace, identity.row.id) === selfKey,
        });
      }
    }

    commissions.sort((left, right) => String(left.commissionId).localeCompare(String(right.commissionId)));
    roles[role] = {
      identities: roleIdentities.map((identity) => buildSubjectIdentityView(identity, selfKey)),
      commissions,
    };
  }

  return {
    subjectId: sourceRow.subject_id || null,
    ownType: type,
    ownNamespace: namespace,
    ownEntityInternalId: sourceRow.id,
    roles,
  };
};

/**
 * Create the subject's record in another role and stamp both with one
 * `subject_id`. The copy carries the descriptive profile over — except Obor
 * and Zaměření, which are dropped, because a cross-role copy is the same
 * subject in a different role, and the obor it works in as a partner is
 * rarely the obor it is a client or a tipař for (same rule the client's
 * crossTypeCreate.ts applies to the create-modal's checkboxes). It is created
 * in the requested section, which need not be the source's.
 */
const createSubjectRoleRecord = async (type, namespace, sourceRow, targetType, targetNamespace, actorUserId) => {
  const copySource = {
    ...sourceRow,
    field: null,
    field_specialization: null,
    company_structure: companyStructureWithoutFields(sourceRow.company_structure),
  };
  const created = await createEntityCounterpart(targetType, targetNamespace, copySource, actorUserId);
  if (!created) return null;

  const subjectId = sourceRow.subject_id || crypto.randomUUID();
  const createdTable = resolveTable('entity', targetType, targetNamespace);
  await db.setSubjectId(createdTable, created.id, subjectId);
  // A brand-new role record is its own row, never a section mirror of the source.
  await db.setLinkId(createdTable, created.id, null);

  for (const identity of await collectSubjectIdentities(type, namespace, sourceRow)) {
    await setSubjectIdOn(identity, subjectId);
  }
  sourceRow.subject_id = subjectId;

  return await db.getById(createdTable, created.id);
};

/**
 * The subject's record in `targetType`: the one named by `targetEntityId`, else
 * whichever the identity group already holds (preferring the source's own
 * section), else a fresh one created and linked on the spot.
 */
const resolveSubjectRoleRecord = async (type, namespace, sourceRow, targetType, targetNamespace, targetEntityId, actorUserId) => {
  if (targetEntityId !== undefined && targetEntityId !== null && targetEntityId !== '') {
    return await db.getById(resolveTable('entity', targetType, targetNamespace), Number(targetEntityId));
  }

  const candidates = (await collectSubjectIdentities(type, namespace, sourceRow))
    .filter((identity) => identity.type === targetType);
  const preferred = candidates.find((identity) => identity.namespace === targetNamespace)
    ?? candidates.find((identity) => identity.namespace === namespace)
    ?? candidates[0];
  if (preferred) return preferred.row;

  return await createSubjectRoleRecord(type, namespace, sourceRow, targetType, targetNamespace, actorUserId);
};

app.get('/api/subject-link/status', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, status } = req.query || {};
    if (!isValidSubjectRequest({ namespace, type, id })) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const source = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });
    res.json(await buildSubjectStatus(namespace, type, source, status || null));
  } catch (error) {
    console.error('Error fetching subject-link status:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch subject-link status' });
  }
});

app.post('/api/subject-link/attach', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, targetType, targetNamespace, targetEntityId, status } = req.body || {};
    if (!isValidSubjectRequest({ namespace, type, id }) || !isSubjectRole(targetType) || !isLinkableNamespace(targetNamespace)) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    if (targetEntityId === undefined || targetEntityId === null || targetEntityId === '') {
      return res.status(400).json({ error: 'targetEntityId is required' });
    }

    const source = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });
    const target = await db.getById(resolveTable('entity', targetType, targetNamespace), Number(targetEntityId));
    if (!target) return res.status(400).json({ error: 'Target subject not found' });

    // Either side may already carry an identity of its own, and each drags its
    // cross-section mirrors along, so the two groups merge under one id.
    const group = [
      ...(await collectSubjectIdentities(type, namespace, source)),
      ...(await collectSubjectIdentities(targetType, targetNamespace, target)),
    ];
    const subjectId = source.subject_id || target.subject_id || crypto.randomUUID();
    for (const identity of group) await setSubjectIdOn(identity, subjectId);
    source.subject_id = subjectId;

    res.status(201).json(await buildSubjectStatus(namespace, type, source, status || null));
  } catch (error) {
    console.error('Error attaching subject link:', error);
    res.status(500).json({ error: error.message || 'Failed to attach subject link' });
  }
});

// Create the subject's record in another role and link it in one step — the
// "Vytvořit" button on an empty role table.
app.post('/api/subject-link/create', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, targetType, targetNamespace, status } = req.body || {};
    const resolvedTargetNamespace = targetNamespace || namespace;
    if (!isValidSubjectRequest({ namespace, type, id }) || !isSubjectRole(targetType) || !isLinkableNamespace(resolvedTargetNamespace)) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const actorUserId = getRequestActorUserId(req);

    const source = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });

    const created = await createSubjectRoleRecord(type, namespace, source, targetType, resolvedTargetNamespace, actorUserId);
    if (!created) return res.status(500).json({ error: 'Failed to create subject record' });

    const refreshed = await db.getById(resolveTable('entity', type, namespace), Number(id));
    res.status(201).json(await buildSubjectStatus(namespace, type, refreshed ?? source, status || null));
  } catch (error) {
    console.error('Error creating subject role record:', error);
    res.status(500).json({ error: error.message || 'Failed to create subject record' });
  }
});

// Push this record's shared contact/location fields (SUBJECT_SHARED_FIELDS)
// onto every other role/section record of the same subject — the manual
// "push now" companion to the automatic sync every edit already triggers.
// Obor/Zaměření never move through here, same as the automatic sync.
app.post('/api/subject-link/sync', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, status } = req.body || {};
    if (!isValidSubjectRequest({ namespace, type, id })) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }

    const source = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });

    await propagateSubjectFieldSync(type, namespace, source, source);
    res.json(await buildSubjectStatus(namespace, type, source, status || null));
  } catch (error) {
    console.error('Error syncing subject fields:', error);
    res.status(500).json({ error: error.message || 'Failed to sync subject fields' });
  }
});

app.post('/api/subject-link/detach', authenticateToken, async (req, res) => {
  try {
    const { namespace, type, id, targetType, targetNamespace, targetEntityId, status } = req.body || {};
    if (!isValidSubjectRequest({ namespace, type, id }) || !isSubjectRole(targetType) || !isLinkableNamespace(targetNamespace)) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }

    const source = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!source) return res.status(404).json({ error: 'Not found' });
    const target = await db.getById(resolveTable('entity', targetType, targetNamespace), Number(targetEntityId));
    if (!target) return res.status(400).json({ error: 'Target subject not found' });
    if (targetType === type && targetNamespace === namespace && Number(target.id) === Number(source.id)) {
      return res.status(400).json({ error: 'A subject cannot be unlinked from itself' });
    }

    for (const twin of await collectSubjectLinkTwins(targetType, targetNamespace, target)) {
      await setSubjectIdOn(twin, null);
    }

    // One record left is not a group any more.
    const refreshedSource = await db.getById(resolveTable('entity', type, namespace), Number(id));
    const remaining = await collectSubjectIdentities(type, namespace, refreshedSource ?? source);
    if (remaining.filter((identity) => identity.row.subject_id).length < MIN_SUBJECT_IDENTITIES) {
      for (const identity of remaining) await setSubjectIdOn(identity, null);
    }

    const finalSource = await db.getById(resolveTable('entity', type, namespace), Number(id));
    res.json(await buildSubjectStatus(namespace, type, finalSource ?? source, status || null));
  } catch (error) {
    console.error('Error detaching subject link:', error);
    res.status(500).json({ error: error.message || 'Failed to detach subject link' });
  }
});

/**
 * Move one commission from the role it currently sits under to another role of
 * the SAME subject — "this job is one we did for them as a partner, not as a
 * client". The row is recreated under the target role's record and the original
 * deleted, keeping its deal, its approval state and its assignment. The target
 * record is created and linked on the fly when the subject has none yet.
 *
 * Only fields the target role's table actually has survive the move (see
 * COMMISSION_CORE_FIELDS): a client commission's Název projektu has nowhere to
 * land on the partner side, so the caller warns before asking for the move.
 */
app.post('/api/subject-link/move-commission', authenticateToken, async (req, res) => {
  try {
    const {
      namespace, type, id,
      commissionNamespace, commissionType, commissionId,
      targetType, targetNamespace, targetEntityId, status,
    } = req.body || {};
    const sourceNamespace = commissionNamespace || namespace;
    const sourceType = commissionType || type;
    const resolvedTargetNamespace = targetNamespace || sourceNamespace;
    if (!isValidSubjectRequest({ namespace, type, id })
      || !isSubjectRole(sourceType) || !isLinkableNamespace(sourceNamespace)
      || !isSubjectRole(targetType) || !isLinkableNamespace(resolvedTargetNamespace)
      || commissionId === undefined || commissionId === null || commissionId === '') {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const actorUserId = getRequestActorUserId(req);

    const subject = await db.getById(resolveTable('entity', type, namespace), Number(id));
    if (!subject) return res.status(404).json({ error: 'Not found' });
    const commission = await db.getById(resolveTable('commission', sourceType, sourceNamespace), Number(commissionId));
    if (!commission) return res.status(404).json({ error: 'Commission not found' });

    // Only the subject's own commissions may be moved through its panel.
    const identities = await collectSubjectIdentities(type, namespace, subject);
    const holder = identities.find((identity) => identity.type === sourceType
      && identity.namespace === sourceNamespace
      && Number(identity.row.id) === Number(commission.entity_id));
    if (!holder) return res.status(400).json({ error: 'Commission does not belong to this subject' });

    const target = await resolveSubjectRoleRecord(
      type, namespace, subject, targetType, resolvedTargetNamespace, targetEntityId, actorUserId
    );
    if (!target) return res.status(400).json({ error: 'Target subject not found' });
    // The commission follows its new owner into whichever section that record
    // lives in, which need not be the one the request asked for.
    const targetEntity = target.row;
    const targetEntityNamespace = target.namespace;
    if (targetType === sourceType && targetEntityNamespace === sourceNamespace
      && Number(targetEntity.id) === Number(holder.row.id)) {
      return res.status(400).json({ error: 'The commission is already on that side' });
    }

    const created = await createCommissionCounterpart(targetType, targetEntityNamespace, targetEntity.id, commission, actorUserId, {
      status: commission.status || 'accepted',
      state: commission.state ?? null,
      assigned_to: commission.assigned_to ?? null,
      assigned_user_ids: commission.assigned_user_ids ?? [],
    });

    // The deal survives the move — the job is the same, only the hat changed.
    // Its cross-section mirroring does not: those mirrors belonged to the row
    // that is about to be deleted.
    const createdTable = resolveTable('commission', targetType, targetEntityNamespace);
    await db.setDealId(createdTable, created.id, commission.deal_id ?? null);
    await db.setLinkId(createdTable, created.id, null);

    await deleteCommissionCounterpart(sourceType, sourceNamespace, commission.id);

    const refreshedSubject = await db.getById(resolveTable('entity', type, namespace), Number(id));
    res.status(201).json({
      moved: {
        type: targetType,
        namespace: targetEntityNamespace,
        namespaceLabel: subjectNamespaceLabel(targetEntityNamespace),
        commissionInternalId: created.id,
        commissionId: created.commission_id,
        entityInternalId: targetEntity.id,
        entityCode: targetEntity.entity_id,
        status: created.status ?? commission.status,
      },
      subject: await buildSubjectStatus(namespace, type, refreshedSubject ?? subject, status || null),
    });
  } catch (error) {
    console.error('Error moving commission between subject roles:', error);
    res.status(500).json({ error: error.message || 'Failed to move commission' });
  }
});

app.post('/public-submissions/:type', async (req, res) => {
  try {
    const type = resolvePublicSubmissionType(req.params.type);
    if (!type) {
      return res.status(404).json({ error: 'Unknown submission type' });
    }

    const Type = type.charAt(0).toUpperCase() + type.slice(1);
    const entity = req.body?.entity;
    const commissions = getPublicSubmissionCommissions(req.body);

    if (!entity || typeof entity !== 'object') {
      return res.status(400).json({ error: 'entity data is required' });
    }

    const createEntity = db[`create${Type}Entity`].bind(db);
    const createdEntity = await createEntity({ ...entity, status: 'pending' });
    const createCommission = db[`create${Type}Commission`].bind(db);
    const createdCommissions = [];

    for (const commission of commissions) {
      const createdCommission = await createCommission(createdEntity.id, { ...commission, status: 'pending' });
      createdCommissions.push(createdCommission);
    }

    let notificationUsers = [];
    try {
      if (db.isPostgres()) {
        const usersResult = await db.query(
          "SELECT notification_email FROM users WHERE notification_email IS NOT NULL AND notification_email <> ''"
        );
        notificationUsers = usersResult.rows;
      }
    } catch (userFetchError) {
      console.error('Error fetching user notification emails:', userFetchError);
    }

    await notifyPublicSubmission({
      type,
      entity: createdEntity,
      commissions: createdCommissions,
      users: notificationUsers,
    });

    return res.status(201).json({
      entity: createdEntity,
      commission: createdCommissions[0] || null,
      commissions: createdCommissions,
      entityId: createdEntity?.entity_id || null,
      commissionId: createdCommissions[0]?.commission_id || null,
      commissionIds: createdCommissions.map((item) => item?.commission_id).filter(Boolean)
    });
  } catch (error) {
    console.error('Error creating public submission:', error);
    res.status(500).json({ error: error.message || 'Failed to create public submission' });
  }
});

createCrudRoutes('partners');
createCrudRoutes('clients');
createCrudRoutes('tipers');
createCrudRoutes('users');
createCrudRoutes('employees');
createFutureFunctionsRoutes();

// ============================================
// TEAM CHAT ENDPOINTS
// ============================================

// Get all chat rooms
app.get("/api/chat-rooms", authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    
    if (db.isPostgres()) {
      // Get rooms with unread counts
      const result = await db.query(`
        SELECT 
          r.*,
          COALESCE(
            (SELECT COUNT(*) FROM chat_messages m 
             WHERE m.room_id = r.id 
             AND m.user_id != $1
             AND m.created_at > COALESCE(
               (SELECT last_read_at FROM chat_read_status WHERE user_id = $1 AND room_id = r.id),
               '1970-01-01'::timestamp
             )
            ), 0
          ) as unread_count
        FROM chat_rooms r
        ORDER BY r.last_activity DESC NULLS LAST, r.created_at DESC
      `, [userId]);
      
      const rooms = result.rows.map(r => ({
        ...r,
        unreadCount: parseInt(r.unread_count) || 0
      }));
      return res.json(rooms);
    }
    
    const dbData = readDb();
    res.json(dbData.chatRooms || []);
  } catch (error) {
    console.error("Error fetching chat rooms:", error);
    res.status(500).json({ error: "Failed to fetch chat rooms" });
  }
});

// Create a new chat room
app.post("/api/chat-rooms", authenticateToken, async (req, res) => {
  try {
    const { name, description } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: "Room name is required" });
    }
    
    const roomData = {
      name: name.trim(),
      description: description?.trim() || "",
      created_by: req.user.username,
      members: JSON.stringify([req.user.username])
    };
    
    if (db.isPostgres()) {
      const result = await db.query(
        `INSERT INTO chat_rooms (name, description, created_by, members) 
         VALUES ($1, $2, $3, $4::jsonb) RETURNING *`,
        [roomData.name, roomData.description, roomData.created_by, roomData.members]
      );
      return res.status(201).json(result.rows[0]);
    }
    
    const dbData = readDb();
    if (!dbData.chatRooms) dbData.chatRooms = [];
    
    const room = {
      id: `room_${Date.now()}`,
      ...roomData,
      members: [req.user.username],
      createdAt: new Date().toISOString()
    };
    
    dbData.chatRooms.push(room);
    if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to save" });
    res.status(201).json(room);
  } catch (error) {
    console.error("Error creating chat room:", error);
    res.status(500).json({ error: "Failed to create chat room" });
  }
});

// Get messages for a room (and mark as read)
app.get("/api/chat-rooms/:roomId/messages", authenticateToken, async (req, res) => {
  try {
    const roomId = req.params.roomId;
    const userId = req.user.id;
    
    if (db.isPostgres()) {
      // Mark room as read for this user
      await db.query(`
        INSERT INTO chat_read_status (user_id, room_id, last_read_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (user_id, room_id) 
        DO UPDATE SET last_read_at = NOW()
      `, [userId, roomId]);
      
      const result = await db.query(
        'SELECT * FROM chat_messages WHERE room_id = $1 ORDER BY created_at ASC',
        [roomId]
      );

      const messages = result.rows;
      if (messages.length === 0) {
        return res.json([]);
      }

      const messageIds = messages.map(m => m.id);
      const reactionsResult = await db.query(
        `SELECT message_id, emoji, array_agg(user_id) AS user_ids
         FROM chat_message_reactions
         WHERE message_id = ANY($1::int[])
         GROUP BY message_id, emoji`,
        [messageIds]
      );

      const reactionMap = new Map();
      reactionsResult.rows.forEach(row => {
        const existing = reactionMap.get(row.message_id) || {};
        existing[row.emoji] = row.user_ids || [];
        reactionMap.set(row.message_id, existing);
      });

      const messagesWithReactions = messages.map(m => ({
        ...m,
        reactions: reactionMap.get(m.id) || {}
      }));

      return res.json(messagesWithReactions);
    }
    
    const dbData = readDb();
    if (!dbData.chatReadStatus) dbData.chatReadStatus = {};
    dbData.chatReadStatus[`${userId}_${roomId}`] = new Date().toISOString();
    writeDb(dbData);
    
    const messages = (dbData.chatMessages || [])
      .filter(m => m.roomId === roomId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map(m => ({ ...m, reactions: m.reactions || {} }));
    
    res.json(messages);
  } catch (error) {
    console.error("Error fetching messages:", error);
    res.status(500).json({ error: "Failed to fetch messages" });
  }
});

// Send a message to a room
app.post("/api/chat-rooms/:roomId/messages", authenticateToken, async (req, res) => {
  try {
    const roomId = req.params.roomId;
    const { content, replyToMessageId } = req.body;
    
    if (!content || typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ error: "Message content is required" });
    }
    
    if (db.isPostgres()) {
      // Verify room exists
      const roomCheck = await db.query('SELECT id FROM chat_rooms WHERE id = $1', [roomId]);
      if (roomCheck.rows.length === 0) {
        return res.status(404).json({ error: "Room not found" });
      }
      
      const result = await db.query(
        `INSERT INTO chat_messages (room_id, content, username, user_id, reply_to_message_id) 
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [roomId, content.trim(), req.user.username, req.user.id, replyToMessageId || null]
      );
      
      // Update room's last activity
      await db.query(
        'UPDATE chat_rooms SET last_activity = CURRENT_TIMESTAMP WHERE id = $1',
        [roomId]
      );
      
      const savedMessage = { ...result.rows[0], reactions: {} };
      if (JARVIS_MENTION.test(content)) {
        jarvisRooms.answerInRoom({
          question: content,
          user: req.user,
          postReply: (text) =>
            db.query(
              `INSERT INTO chat_messages (room_id, content, username, user_id, reply_to_message_id)
               VALUES ($1, $2, 'Jarvis', NULL, $3)`,
              [roomId, text, result.rows[0].id]
            ),
        }).catch((error) => console.error("Jarvis room answer failed:", error));
      }
      return res.status(201).json(savedMessage);
    }
    
    const dbData = readDb();
    if (!dbData.chatRooms) dbData.chatRooms = [];
    if (!dbData.chatMessages) dbData.chatMessages = [];
    
    const room = dbData.chatRooms.find(r => r.id === roomId);
    if (!room) {
      return res.status(404).json({ error: "Room not found" });
    }
    
    const message = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      roomId,
      content: content.trim(),
      username: req.user.username,
      userId: req.user.id,
        replyToMessageId: replyToMessageId || null,
      createdAt: new Date().toISOString(),
      reactions: {}
    };
    
    dbData.chatMessages.push(message);
    
    // Update room's last activity
    const roomIdx = dbData.chatRooms.findIndex(r => r.id === roomId);
    if (roomIdx !== -1) {
      dbData.chatRooms[roomIdx].lastActivity = new Date().toISOString();
    }
    
    if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to save" });
    res.status(201).json(message);
  } catch (error) {
    console.error("Error sending message:", error);
    res.status(500).json({ error: "Failed to send message" });
  }
});

// Toggle a reaction on a message
app.post("/api/chat-rooms/:roomId/messages/:messageId/reactions", authenticateToken, async (req, res) => {
  const { emoji } = req.body;
  const roomId = req.params.roomId;
  const messageId = req.params.messageId;

  if (!emoji || typeof emoji !== "string") {
    return res.status(400).json({ error: "Emoji is required" });
  }

  try {
    if (db.isPostgres()) {
      const messageCheck = await db.query('SELECT * FROM chat_messages WHERE id = $1', [messageId]);
      if (messageCheck.rows.length === 0) {
        return res.status(404).json({ error: "Message not found" });
      }

      const foundMessage = messageCheck.rows[0];
      if (String(foundMessage.room_id) !== String(roomId)) {
        return res.status(400).json({ error: "Message does not belong to this room" });
      }

      let committed = false;
      await db.query('BEGIN');
      try {
        const existing = await db.query(
          'SELECT id FROM chat_message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
          [messageId, req.user.id, emoji]
        );

        if (existing.rows.length > 0) {
          await db.query('DELETE FROM chat_message_reactions WHERE id = $1', [existing.rows[0].id]);
        } else {
          await db.query(
            'INSERT INTO chat_message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)',
            [messageId, req.user.id, emoji]
          );
        }

        const reactionsResult = await db.query(
          'SELECT emoji, array_agg(user_id) AS user_ids FROM chat_message_reactions WHERE message_id = $1 GROUP BY emoji',
          [messageId]
        );

        await db.query('COMMIT');
        committed = true;

        const reactions = {};
        reactionsResult.rows.forEach(r => {
          reactions[r.emoji] = r.user_ids || [];
        });

        const messageWithReactions = { ...foundMessage, reactions };
        return res.json(messageWithReactions);
      } finally {
        if (!committed) {
          await db.query('ROLLBACK').catch(() => {});
        }
      }
    }

    const dbData = readDb();
    if (!dbData.chatMessages) dbData.chatMessages = [];
    const messageIdx = dbData.chatMessages.findIndex(m => m.id === messageId && m.roomId === roomId);
    if (messageIdx === -1) {
      return res.status(404).json({ error: "Message not found" });
    }

    const message = dbData.chatMessages[messageIdx];
    const reactions = message.reactions || {};
    const current = reactions[emoji] || [];
    const hasReacted = current.includes(req.user.id);
    const updatedUsers = hasReacted
      ? current.filter(id => id !== req.user.id)
      : [...current, req.user.id];

    if (updatedUsers.length > 0) {
      reactions[emoji] = updatedUsers;
    } else {
      delete reactions[emoji];
    }

    dbData.chatMessages[messageIdx] = { ...message, reactions };
    if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to save" });
    res.json(dbData.chatMessages[messageIdx]);
  } catch (error) {
    console.error("Error toggling reaction:", error);
    res.status(500).json({ error: "Failed to toggle reaction" });
  }
});

// Delete a chat room (admin or creator only)
app.delete("/api/chat-rooms/:roomId", authenticateToken, async (req, res) => {
  try {
    const roomId = req.params.roomId;
    
    if (db.isPostgres()) {
      const roomCheck = await db.query('SELECT * FROM chat_rooms WHERE id = $1', [roomId]);
      if (roomCheck.rows.length === 0) {
        return res.status(404).json({ error: "Room not found" });
      }
      
      const room = roomCheck.rows[0];
      if (req.user.role !== 'admin' && room.created_by !== req.user.username) {
        return res.status(403).json({ error: "Only admin or room creator can delete this room" });
      }
      
      // Delete messages first, then room
      await db.query('DELETE FROM chat_messages WHERE room_id = $1', [roomId]);
      await db.query('DELETE FROM chat_rooms WHERE id = $1', [roomId]);
      
      return res.status(204).end();
    }
    
    const dbData = readDb();
    if (!dbData.chatRooms) dbData.chatRooms = [];
    
    const roomIdx = dbData.chatRooms.findIndex(r => r.id === roomId);
    if (roomIdx === -1) {
      return res.status(404).json({ error: "Room not found" });
    }
    
    const room = dbData.chatRooms[roomIdx];
    if (req.user.role !== 'admin' && room.createdBy !== req.user.username) {
      return res.status(403).json({ error: "Only admin or room creator can delete this room" });
    }
    
    dbData.chatRooms.splice(roomIdx, 1);
    if (dbData.chatMessages) {
      dbData.chatMessages = dbData.chatMessages.filter(m => m.roomId !== roomId);
    }
    
    if (!writeDb(dbData)) return res.status(500).json({ error: "Failed to delete" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting chat room:", error);
    res.status(500).json({ error: "Failed to delete chat room" });
  }
});

// Get all users for team chat
app.get("/api/team-users", authenticateToken, async (req, res) => {
  try {
    if (db.isPostgres()) {
      const result = await db.query('SELECT id, username, role FROM users ORDER BY username');
      return res.json(result.rows);
    }
    
    const dbData = readDb();
    const users = (dbData.users || []).map(u => ({
      id: u.id,
      username: u.username,
      role: u.role
    }));
    res.json(users);
  } catch (error) {
    console.error("Error fetching team users:", error);
    res.status(500).json({ error: "Failed to fetch users" });
  }
});

// ====== ANALYTICS ENDPOINTS ======

// Record an analytics event (authenticated - for in-app events)
app.post("/api/analytics/event", authenticateToken, async (req, res) => {
  try {
    const { event_type, section, source, duration_seconds, metadata } = req.body;
    if (!event_type) return res.status(400).json({ error: "event_type is required" });

    if (db.isPostgres()) {
      const result = await db.query(
        `INSERT INTO analytics_events (event_type, section, user_id, username, source, duration_seconds, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [event_type, section || null, req.user?.id || null, req.user?.username || null, source || null, duration_seconds || null, JSON.stringify(metadata || {})]
      );
      return res.status(201).json(result.rows[0]);
    }

    // JSON fallback
    const dbData = readDb();
    if (!Array.isArray(dbData.analyticsEvents)) dbData.analyticsEvents = [];
    const event = {
      id: dbData.analyticsEvents.length > 0 ? Math.max(...dbData.analyticsEvents.map(e => e.id)) + 1 : 1,
      event_type, section: section || null, user_id: req.user?.id || null, username: req.user?.username || null,
      source: source || null, duration_seconds: duration_seconds || null, metadata: metadata || {},
      created_at: new Date().toISOString()
    };
    dbData.analyticsEvents.push(event);
    writeDb(dbData);
    res.status(201).json(event);
  } catch (error) {
    console.error("Error recording analytics event:", error);
    res.status(500).json({ error: "Failed to record event" });
  }
});

// Record an analytics event (public - for login page / form page visits)
app.post("/api/analytics/public-event", async (req, res) => {
  try {
    const { event_type, section, source, metadata } = req.body;
    if (!event_type) return res.status(400).json({ error: "event_type is required" });

    if (db.isPostgres()) {
      const result = await db.query(
        `INSERT INTO analytics_events (event_type, section, source, metadata)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [event_type, section || null, source || null, JSON.stringify(metadata || {})]
      );
      return res.status(201).json(result.rows[0]);
    }

    const dbData = readDb();
    if (!Array.isArray(dbData.analyticsEvents)) dbData.analyticsEvents = [];
    const event = {
      id: dbData.analyticsEvents.length > 0 ? Math.max(...dbData.analyticsEvents.map(e => e.id)) + 1 : 1,
      event_type, section: section || null, user_id: null, username: null,
      source: source || null, duration_seconds: null, metadata: metadata || {},
      created_at: new Date().toISOString()
    };
    dbData.analyticsEvents.push(event);
    writeDb(dbData);
    res.status(201).json(event);
  } catch (error) {
    console.error("Error recording public analytics event:", error);
    res.status(500).json({ error: "Failed to record event" });
  }
});

// Get analytics summary
app.get("/api/analytics/summary", authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    let events = [];

    if (db.isPostgres()) {
      const result = await db.query('SELECT * FROM analytics_events ORDER BY created_at');
      events = result.rows;
    } else {
      const dbData = readDb();
      events = dbData.analyticsEvents || [];
    }

    const loginPageViews = events.filter(e => e.event_type === "login_page_view").length;
    const successfulLogins = events.filter(e => e.event_type === "login_success").length;
    const failedLogins = events.filter(e => e.event_type === "login_failure").length;
    const totalLoginAttempts = successfulLogins + failedLogins;

    const userSignIns = {};
    events.filter(e => e.event_type === "login_success" && e.username).forEach(e => {
      userSignIns[e.username] = (userSignIns[e.username] || 0) + 1;
    });

    const totalActiveSeconds = events
      .filter(e => e.event_type === "active_time")
      .reduce((sum, e) => sum + (e.duration_seconds || 0), 0);

    const userActiveTime = {};
    events.filter(e => e.event_type === "active_time" && e.username).forEach(e => {
      userActiveTime[e.username] = (userActiveTime[e.username] || 0) + (e.duration_seconds || 0);
    });

    const sectionVisits = {};
    events.filter(e => e.event_type === "section_visit" && e.section).forEach(e => {
      sectionVisits[e.section] = (sectionVisits[e.section] || 0) + 1;
    });

    const userSectionVisits = {};
    events.filter(e => e.event_type === "section_visit" && e.section && e.username).forEach(e => {
      if (!userSectionVisits[e.username]) userSectionVisits[e.username] = {};
      userSectionVisits[e.username][e.section] = (userSectionVisits[e.username][e.section] || 0) + 1;
    });

    // Section active time (total)
    const sectionActiveTime = {};
    events.filter(e => e.event_type === "section_time" && e.section).forEach(e => {
      sectionActiveTime[e.section] = (sectionActiveTime[e.section] || 0) + (e.duration_seconds || 0);
    });

    // Section active time per user
    const userSectionActiveTime = {};
    events.filter(e => e.event_type === "section_time" && e.section && e.username).forEach(e => {
      if (!userSectionActiveTime[e.username]) userSectionActiveTime[e.username] = {};
      userSectionActiveTime[e.username][e.section] = (userSectionActiveTime[e.username][e.section] || 0) + (e.duration_seconds || 0);
    });

    const formClicksFromLogin = events.filter(e => e.event_type === "form_link_click" && e.source === "login").length;
    const formClicksFromApp = events.filter(e => e.event_type === "form_link_click" && e.source === "app").length;
    const formClicksTotal = formClicksFromLogin + formClicksFromApp;

    const userActivityLogs = {};
    events.filter(e => e.event_type === "login_success" && e.username).forEach(e => {
      if (!userActivityLogs[e.username]) userActivityLogs[e.username] = [];
      userActivityLogs[e.username].push({
        event_type: e.event_type,
        created_at: e.created_at || e.timestamp || e.createdAt || null
      });
    });

    res.json({
      loginPageViews, successfulLogins, failedLogins, totalLoginAttempts,
      userSignIns, totalActiveSeconds, userActiveTime,
      sectionVisits, userSectionVisits, sectionActiveTime, userSectionActiveTime,
      userActivityLogs,
      formClicks: { fromLogin: formClicksFromLogin, fromApp: formClicksFromApp, total: formClicksTotal }
    });
  } catch (error) {
    console.error("Error fetching analytics summary:", error);
    res.status(500).json({ error: "Failed to fetch analytics" });
  }
});

// Get raw analytics events
app.get("/api/analytics/events", authenticateToken, async (req, res) => {
  try {
    let events = [];

    if (db.isPostgres()) {
      let query = 'SELECT * FROM analytics_events WHERE 1=1';
      const params = [];
      if (req.query.event_type) {
        params.push(req.query.event_type);
        query += ` AND event_type = $${params.length}`;
      }
      if (req.query.username) {
        params.push(req.query.username);
        query += ` AND username = $${params.length}`;
      }
      query += ' ORDER BY created_at DESC';
      const limit = parseInt(req.query.limit) || 500;
      params.push(limit);
      query += ` LIMIT $${params.length}`;
      const result = await db.query(query, params);
      events = result.rows;
    } else {
      const dbData = readDb();
      events = dbData.analyticsEvents || [];
      if (req.query.event_type) events = events.filter(e => e.event_type === req.query.event_type);
      if (req.query.username) events = events.filter(e => e.username === req.query.username);
      const limit = parseInt(req.query.limit) || 500;
      events = events.slice(-limit);
    }

    res.json(events);
  } catch (error) {
    console.error("Error fetching analytics events:", error);
    res.status(500).json({ error: "Failed to fetch events" });
  }
});

const mapCalendarEventRow = (row) => ({
  id: row.id,
  userId: row.user_id,
  title: row.title,
  start: row.start,
  end: row.end,
  allDay: row.all_day,
  color: row.color,
  description: row.description || "",
  rrule: row.rrule || null,
  duration: row.duration || null,
  extendedProps: row.extended_props || {},
  created_at: row.created_at,
  updated_at: row.updated_at
});

// Calendar events (PostgreSQL)
app.get("/api/calendar-events", authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT * FROM calendar_events WHERE user_id = $1 ORDER BY id`,
      [req.user.id]
    );

    let events = result.rows.map(mapCalendarEventRow);
    const { start, end } = req.query;
    if (start && end) {
      events = events.filter((ev) => {
        const evStart = ev.start || null;
        const evEnd = ev.end || evStart;
        return !!evStart && !!evEnd && evEnd >= start && evStart <= end;
      });
    }

    res.json(events);
  } catch (error) {
    console.error("Error fetching calendar events:", error);
    res.status(500).json({ error: "Failed to fetch calendar events" });
  }
});

app.post("/api/calendar-events", authenticateToken, async (req, res) => {
  try {
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const result = await db.query(
      `INSERT INTO calendar_events (
        user_id, title, start, "end", all_day, color, description, rrule, duration, extended_props
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
      ) RETURNING *`,
      [
        req.user.id,
        body.title || "Untitled",
        body.start || null,
        body.end || null,
        body.allDay ?? false,
        body.color || null,
        body.description || "",
        body.rrule || null,
        body.duration || null,
        body.extendedProps || {}
      ]
    );

    res.status(201).json(mapCalendarEventRow(result.rows[0]));
  } catch (error) {
    console.error("Error creating calendar event:", error);
    res.status(500).json({ error: "Failed to create calendar event" });
  }
});

app.put("/api/calendar-events/:id", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await db.query(
      `SELECT * FROM calendar_events WHERE id = $1`,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }

    const current = existing.rows[0];
    if (current.user_id !== req.user.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const merged = {
      title: body.title ?? current.title,
      start: body.start ?? current.start,
      end: body.end ?? current.end,
      allDay: body.allDay ?? current.all_day,
      color: body.color ?? current.color,
      description: body.description ?? current.description,
      rrule: body.rrule ?? current.rrule,
      duration: body.duration ?? current.duration,
      extendedProps: body.extendedProps ?? current.extended_props
    };

    const updated = await db.query(
      `UPDATE calendar_events
       SET title = $1,
           start = $2,
           "end" = $3,
           all_day = $4,
           color = $5,
           description = $6,
           rrule = $7,
           duration = $8,
           extended_props = $9,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $10 AND user_id = $11
       RETURNING *`,
      [
        merged.title,
        merged.start,
        merged.end,
        merged.allDay,
        merged.color,
        merged.description,
        merged.rrule,
        merged.duration,
        merged.extendedProps,
        id,
        req.user.id
      ]
    );

    res.json(mapCalendarEventRow(updated.rows[0]));
  } catch (error) {
    console.error("Error updating calendar event:", error);
    res.status(500).json({ error: "Failed to update calendar event" });
  }
});

app.delete("/api/calendar-events/:id", authenticateToken, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await db.query(
      `DELETE FROM calendar_events WHERE id = $1 AND user_id = $2 RETURNING id`,
      [id, req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }

    return res.status(204).send();
  } catch (error) {
    console.error("Error deleting calendar event:", error);
    res.status(500).json({ error: "Failed to delete calendar event" });
  }
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `File is too large. Maximum size is ${Math.round(MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024))} MB.` });
    }
    return res.status(400).json({ error: err.message });
  }

  console.error('Unhandled server error:', err);
  return res.status(500).json({ error: 'Unexpected server error' });
});

// Start server
app.listen(PORT, async () => {
  console.log(`
╔════════════════════════════════════════╗
║   Walter System Server Running         ║
╠════════════════════════════════════════╣
║  Port: ${PORT}                        
║  Database: ${db.isPostgres() ? 'PostgreSQL' : 'JSON File'}              
║  Environment: ${process.env.NODE_ENV || 'development'}           
╚════════════════════════════════════════╝
  `);

  if (db.isPostgres()) {
    try {
      await initDatabase();
      console.log('✓ Database initialized successfully');
    } catch (error) {
      console.error('✗ Failed to initialize database:', error);
    }
  }
});
