import express from "express";
import cors from "cors";
import compression from "compression";
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import dotenv from "dotenv";
import axios from "axios";
import * as cheerio from "cheerio";
import multer from "multer";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import AdmZip from "adm-zip";
import * as entityCommissionJson from "./entity-commission-json.js";
import { cascadesArchiveToSubject } from "./archive-cascade.js";
import { registerSafetyRoutes } from "./safety/routes.js";
import { JARVIS_MENTION, registerJarvisRoutes } from "./jarvis/routes.js";
import { createLoginGuard, lockedMessage } from "./login-guard.js";
import { activityListFields } from "./list-fields.js";
import { registerAresRoutes } from "./ares.js";
import { registerPaletteAiRoutes } from "./palettes/aiPalette.js";
import { registerUiStyleRoutes } from "./ui-styles/routes.js";
import { readVisibility, sharedPalettesFromUsers } from "./palettes/sharing.js";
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
import {
  normalizeNotificationEmail,
} from "./submission-notifications.js";
import { notifyPublicSubmission } from "./email.js";
import {
  getFieldOptionCatalogScope,
  getFieldOptionReplacementTables,
  getFieldSpecializationReplacementTables,
  hasDuplicateFieldOptionValue,
  hasFixedFieldOptionValue,
  normalizeFieldOptionScope,
  normalizeFieldOptionValue,
  REMOVED_FIELD_OPTION_LABEL,
} from "./field-options.js";
import {
  companyStructureWithoutFields,
  removeSpecializationFromCompanyStructure,
  renameFieldInCompanyStructure,
} from "./subject-structure.js";
import {
  otherNamespaces,
  isLinkableNamespace,
  resolveTable,
  pickCoreFields,
  isValidSectionLinkRequest,
} from "./section-linking.js";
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

// Load environment variables
dotenv.config();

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

const DEFAULT_COLOR_PALETTES = [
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

const cloneDefaultPalettes = () => DEFAULT_COLOR_PALETTES.map(palette => ({
  ...palette,
  colors: { ...palette.colors },
  typography: { ...palette.typography }
}));

// Clone palettes from shared color_palettes table if available, otherwise use defaults
const getInitialPalettes = (db) => {
  if (db.color_palettes && db.color_palettes.length > 0) {
    return db.color_palettes.map(palette => ({
      ...palette,
      colors: { ...palette.colors },
      typography: palette.typography ? { ...palette.typography } : { ...DEFAULT_TYPOGRAPHY }
    }));
  }
  return cloneDefaultPalettes();
};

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

// Map URL entity names to JSON store keys (for entities with different naming conventions)
const ENTITY_STORE_KEY = {
  "future-functions": "futureFunctions"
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
  const safe = path.basename(value).replace(/[\r\n]/g, "").trim();
  return safe.length > 180 ? safe.slice(-180) : safe;
};

const DIRECTORY_MIME_TYPE = "inode/directory";

const getDocumentItemKind = (doc) => doc?.itemKind ?? (doc?.mimeType === DIRECTORY_MIME_TYPE ? "folder" : "file");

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
    entityType: doc.entityType,
    entityId: doc.entityId,
    itemKind: getDocumentItemKind(doc),
    parentId: normalizeDocumentParentId(doc.parentId),
    filename: doc.filename,
    mimeType: doc.mimeType,
    sizeBytes: Number(doc.sizeBytes ?? 0),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt ?? null,
    archivedAt: doc.archivedAt ?? null,
    labelColor: doc.labelColor ?? null,
    noteId: doc.noteId ?? null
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

const touchStoreRecordTimestamp = (record, timestamp) => {
  if (!record || typeof record !== 'object') {
    return;
  }

  if (Object.prototype.hasOwnProperty.call(record, 'updated_at') || Object.prototype.hasOwnProperty.call(record, 'created_at')) {
    record.updated_at = timestamp;
  }

  if (Object.prototype.hasOwnProperty.call(record, 'updatedAt') || Object.prototype.hasOwnProperty.call(record, 'createdAt')) {
    record.updatedAt = timestamp;
  }
};

const touchEntityParentsInStore = (store, entity, entityId, timestamp = new Date().toISOString()) => {
  let touched = false;

  for (const storeKey of getParentStoreKeys(entity)) {
    const collection = store?.[storeKey];
    if (!Array.isArray(collection)) {
      continue;
    }

    for (const record of collection) {
      if (Number(record?.id) !== Number(entityId)) {
        continue;
      }

      touchStoreRecordTimestamp(record, timestamp);
      touched = true;
    }
  }

  return touched;
};

const isDocumentEntity = (value = "") => DOCUMENT_ENTITY_TYPES.has(value);

const toTrimmedString = value => (typeof value === "string" ? value.trim() : "");

const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

const sanitizeStringSection = (sectionName, keys, source, errors) => {
  if (!isPlainObject(source)) {
    errors.push(sectionName);
    return null;
  }

  const sanitized = {};
  for (const key of keys) {
    const trimmed = toTrimmedString(source[key]);
    if (!trimmed) {
      errors.push(`${sectionName}.${key}`);
    } else {
      sanitized[key] = trimmed;
    }
  }

  return Object.keys(sanitized).length === keys.length ? sanitized : null;
};

const normalizeAssignedUserIds = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0))];
};

const applyAssignmentPayload = (store, payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }

  if (!Object.prototype.hasOwnProperty.call(payload, 'assigned_user_ids')) {
    return payload;
  }

  const assignedUserIds = normalizeAssignedUserIds(payload.assigned_user_ids);
  const usersById = new Map((store.users || []).map((user) => [Number(user.id), user]));
  const users = assignedUserIds
    .map((id) => usersById.get(id))
    .filter(Boolean);

  return {
    ...payload,
    assigned_user_ids: users.map((user) => user.id),
    assigned_to: users.length > 0 ? users.map((user) => user.username).join(', ') : null,
  };
};

const ensurePalettes = db => {
  let mutated = false;
  if (!Array.isArray(db.color_palettes)) {
    db.color_palettes = cloneDefaultPalettes();
    mutated = true;
  }

  const modes = ["light", "dark"];
  let nextId = db.color_palettes.reduce((max, palette) => Math.max(max, Number(palette.id) || 0), 0);

  for (const mode of modes) {
    const modePalettes = db.color_palettes.filter(palette => palette.mode === mode);
    if (modePalettes.length === 0) {
      const fallback = cloneDefaultPalettes().find(palette => palette.mode === mode);
      if (fallback) {
        nextId += 1;
        fallback.id = nextId;
        db.color_palettes.push(fallback);
        mutated = true;
      }
      continue;
    }

    const activePalettes = modePalettes.filter(palette => palette.is_active);
    if (activePalettes.length === 0) {
      modePalettes[0].is_active = true;
      mutated = true;
    } else if (activePalettes.length > 1) {
      let index = 0;
      for (const palette of activePalettes) {
        palette.is_active = index === 0;
        index += 1;
      }
      mutated = true;
    }

    for (const palette of modePalettes) {
      if (!palette.colors || typeof palette.colors !== "object") {
        palette.colors = {};
      }

      const fallback = DEFAULT_COLOR_PALETTES.find(item => item.mode === palette.mode) ?? DEFAULT_COLOR_PALETTES[0];
      for (const key of PALETTE_COLOR_KEYS) {
        const value = palette.colors[key];
        if (typeof value !== "string" || !value.trim()) {
          palette.colors[key] = fallback.colors[key];
          mutated = true;
        } else {
          palette.colors[key] = value.trim();
        }
      }

      if (!palette.typography || typeof palette.typography !== "object") {
        palette.typography = {};
      }

      for (const key of PALETTE_TYPOGRAPHY_KEYS) {
        const value = palette.typography[key];
        if (typeof value !== "string" || !value.trim()) {
          const fallbackFont = fallback.typography?.[key] ?? DEFAULT_TYPOGRAPHY[key];
          palette.typography[key] = fallbackFont;
          mutated = true;
        } else {
          palette.typography[key] = value.trim();
        }
      }
    }
  }

  return mutated;
};

const sanitizePalettePayload = (body = {}, { partial = false, allowMode = true } = {}) => {
  const errors = [];
  const payload = {};
  const source = body ?? {};
  const shouldValidate = field => !partial || source[field] !== undefined;

  if (shouldValidate("name")) {
    const trimmedName = toTrimmedString(source.name);
    if (!trimmedName) {
      errors.push("name");
    } else {
      payload.name = trimmedName;
    }
  }

  if (allowMode && shouldValidate("mode")) {
    if (source.mode === "light" || source.mode === "dark") {
      payload.mode = source.mode;
    } else {
      errors.push("mode");
    }
  }

  if (shouldValidate("colors")) {
    const sanitizedColors = sanitizeStringSection("colors", PALETTE_COLOR_KEYS, source.colors, errors);
    if (sanitizedColors) {
      payload.colors = sanitizedColors;
    }
  }

  if (shouldValidate("typography")) {
    const sanitizedTypography = sanitizeStringSection("typography", PALETTE_TYPOGRAPHY_KEYS, source.typography, errors);
    if (sanitizedTypography) {
      payload.typography = sanitizedTypography;
    }
  }

  if (source.is_active !== undefined) {
    payload.is_active = Boolean(source.is_active);
  }

  Object.assign(payload, readVisibility(source));

  // Gradients (palettes/gradients.js): only when sent; null removes them.
  const gradients = readGradients(source);
  errors.push(...gradients.errors);
  if (gradients.gradients !== undefined) payload.gradients = gradients.gradients;

  return { payload, errors };
};

const DEFAULT_CHAT_MODEL = "gpt-4o-mini";

const DEFAULT_PROVIDER = "openai";

const SUPPORTED_PROVIDERS = {
  openai: "openai",
  claude: "claude"
};

const parseChatRequest = body => {
  const payload = isPlainObject(body) ? body : {};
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
    console.log("Executing web search:", args.query);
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
  console.log("Making follow-up call with function results");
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
  console.log("Responses API raw data:", JSON.stringify(data, null, 2));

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
    console.warn("Non-string response, stringifying:", responseMessage);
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
  console.log("Calling OpenAI with params:", { model, messageCount: messagesWithSystem.length, useWebSearch, ...params });
  const completion = await openai.chat.completions.create(params);
  console.log("OpenAI response - finish_reason:", completion.choices?.[0]?.finish_reason);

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

// ================================
// Claude (Anthropic) Integration
// ================================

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

const getNextPaletteId = palettes => palettes.reduce(
  (max, palette) => Math.max(max, typeof palette.id === "number" ? palette.id : 0),
  0
) + 1;

const setActivePalette = (palettes, id) => {
  const palette = palettes.find(item => item.id === id);
  if (!palette) return null;
  for (const item of palettes) {
    if (item.mode === palette.mode) {
      item.is_active = item.id === palette.id;
    }
  }
  return palette;
};

const removePalette = (palettes, id) => {
  const index = palettes.findIndex(item => item.id === id);
  if (index === -1) return null;
  const [removed] = palettes.splice(index, 1);
  return removed;
};

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 3004;
// For free tier: use temp directory or current directory
const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "db.json");
// Use the db.json co-located with this server by default
const SEED_FILE = process.env.SEED_FILE || path.resolve(process.cwd(), "db.json");

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Fetch and extract webpage content
async function fetchWebpageContent(url, maxLength = 3000) {
  try {
    const response = await axios.get(url, {
      timeout: 5000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      }
    });

    const $ = cheerio.load(response.data);
    
    // Remove script, style, and other non-content elements
    $('script, style, nav, footer, header, iframe, noscript').remove();
    
    // Extract text from main content areas
    let content = '';
    const selectors = ['article', 'main', '.content', '#content', '.post-content', '.entry-content', 'body'];
    
    for (const selector of selectors) {
      const element = $(selector);
      if (element.length > 0) {
        content = element.text();
        break;
      }
    }
    
    // Fallback to body if no content found
    if (!content) {
      content = $('body').text();
    }
    
    // Clean up whitespace
    content = content
      .replaceAll(/\s+/g, ' ')
      .replaceAll(/\n+/g, '\n')
      .trim();
    
    // Truncate if too long
    if (content.length > maxLength) {
      content = content.substring(0, maxLength) + '...';
    }
    
    return content;
  } catch (error) {
    console.error(`Failed to fetch ${url}:`, error.message);
    return null;
  }
}

// Web Search Function using Brave Search API
async function searchWeb(query, maxResults = 3, fetchContent = true) {
  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY;
  
  if (!braveApiKey || braveApiKey === 'your_brave_search_api_key_here') {
    throw new Error('Brave Search API key not configured. Get one at https://brave.com/search/api/');
  }

  try {
    const response = await axios.get('https://api.search.brave.com/res/v1/web/search', {
      params: {
        q: query,
        count: maxResults,
      },
      headers: {
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip',
        'X-Subscription-Token': braveApiKey,
      },
    });

    recordAiUsage({ provider: "brave", feature: "web_search", units: 1 });
    recordBraveQuota(response.headers);

    const results = response.data.web?.results || [];
    
    // Fetch actual webpage content for better results
    const enrichedResults = [];
    for (const result of results) {
      const enrichedResult = {
        title: result.title,
        url: result.url,
        description: result.description,
        snippet: result.extra_snippets?.join(' ') || result.description,
      };
      
      if (fetchContent) {
        console.log(`Fetching content from: ${result.url}`);
        const content = await fetchWebpageContent(result.url);
        if (content) {
          enrichedResult.content = content;
        }
      }
      
      enrichedResults.push(enrichedResult);
    }
    
    return enrichedResults;
  } catch (error) {
    console.error('Brave Search error:', error.response?.data || error.message);
    throw new Error(`Web search failed: ${error.message}`);
  }
}

// Define the web search tool for OpenAI function calling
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
          description: "The search query to find information on the web",
        },
        max_results: {
          type: "number",
          description: "Maximum number of search results to return (default: 5)",
          default: 5,
        },
      },
      required: ["query"],
    },
  },
};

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

// The only writable fields on a future function. Rows handed to the client carry
// display-only extras — the activity_* fields the grid attaches for the change
// dots — and both the grid and the detail panel round-trip the whole row back on
// save. Postgres rejects those extras outright (no such column), so filter them
// here too rather than letting the two backends accept different payloads.
const FUTURE_FUNCTION_FIELDS = Object.keys(FUTURE_FUNCTION_DEFAULTS);

const pickFutureFunctionFields = (body) => {
  const source = isPlainObject(body) ? body : {};
  const picked = {};
  for (const field of FUTURE_FUNCTION_FIELDS) {
    if (source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
};

// Ensure data directory exists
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
          users: [],
          partners: [],
          clients: [],
          tipers: [],
          employees: [],
          futureFunctions: [],
          documents: [],
          notes: [],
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
          growth_partner_entities: [],
          growth_partner_commissions: [],
          growth_client_entities: [],
          growth_client_commissions: [],
          growth_tiper_entities: [],
          growth_tiper_commissions: [],
          field_options: [],
          field_specialization_options: [],
          color_palettes: cloneDefaultPalettes()
        };
      fs.writeFileSync(DATA_FILE, JSON.stringify(defaultData, null, 2));
      console.log("Created empty data file");
    }
  } catch (e) {
    console.error("Failed to initialize data file:", e);
  }
}

// CORS: allow specific origin if provided, otherwise allow all (useful for local dev)
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN;
app.use(
  cors({
    origin: true, // Allow all origins in development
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

// Veřejné and Growth Club used to keep separate catalogs of custom obor and
// Zaměření options, so an obor added in one section was missing in the other.
// They now share the 'standard' catalog: fold the old per-section rows into it
// on read, dropping the ones the shared catalog already covers.
const foldFieldOptionCatalogScopes = (entries, buildKey) => {
  if (!Array.isArray(entries)) {
    return [];
  }

  const seen = new Set();
  const folded = [];
  for (const entry of entries) {
    const catalogScope = getFieldOptionCatalogScope(entry?.scope);
    if (!catalogScope) {
      folded.push(entry);
      continue;
    }

    const key = buildKey(catalogScope, entry);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    folded.push(entry.scope === catalogScope ? entry : { ...entry, scope: catalogScope });
  }

  return folded;
};

const comparableFieldOptionValue = (value) => String(value ?? '').trim().toLocaleLowerCase('cs');

function readDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const obj = JSON.parse(raw || "{}");
    if (!obj.partners) {
      obj.partners = [];
    }
    if (!obj.clients) {
      obj.clients = [];
    }
    if (!obj.tipers) {
      obj.tipers = [];
    }
    if (!obj.futureFunctions) {
      obj.futureFunctions = [];
    }
    if (!Array.isArray(obj.partner_entities)) {
      obj.partner_entities = [];
    }
    if (!Array.isArray(obj.partner_commissions)) {
      obj.partner_commissions = [];
    }
    if (!Array.isArray(obj.client_entities)) {
      obj.client_entities = [];
    }
    if (!Array.isArray(obj.client_commissions)) {
      obj.client_commissions = [];
    }
    if (!Array.isArray(obj.tiper_entities)) {
      obj.tiper_entities = [];
    }
    if (!Array.isArray(obj.tiper_commissions)) {
      obj.tiper_commissions = [];
    }
    if (!Array.isArray(obj.project_partner_entities)) {
      obj.project_partner_entities = [];
    }
    if (!Array.isArray(obj.project_partner_commissions)) {
      obj.project_partner_commissions = [];
    }
    if (!Array.isArray(obj.project_client_entities)) {
      obj.project_client_entities = [];
    }
    if (!Array.isArray(obj.project_client_commissions)) {
      obj.project_client_commissions = [];
    }
    if (!Array.isArray(obj.project_tiper_entities)) {
      obj.project_tiper_entities = [];
    }
    if (!Array.isArray(obj.project_tiper_commissions)) {
      obj.project_tiper_commissions = [];
    }
    if (!Array.isArray(obj.growth_partner_entities)) {
      obj.growth_partner_entities = [];
    }
    if (!Array.isArray(obj.growth_partner_commissions)) {
      obj.growth_partner_commissions = [];
    }
    if (!Array.isArray(obj.growth_client_entities)) {
      obj.growth_client_entities = [];
    }
    if (!Array.isArray(obj.growth_client_commissions)) {
      obj.growth_client_commissions = [];
    }
    if (!Array.isArray(obj.growth_tiper_entities)) {
      obj.growth_tiper_entities = [];
    }
    if (!Array.isArray(obj.growth_tiper_commissions)) {
      obj.growth_tiper_commissions = [];
    }
    obj.field_options = foldFieldOptionCatalogScopes(
      obj.field_options,
      (catalogScope, entry) => `${catalogScope}::${comparableFieldOptionValue(entry?.value)}`
    );
    obj.field_specialization_options = foldFieldOptionCatalogScopes(
      obj.field_specialization_options,
      (catalogScope, entry) => (
        `${catalogScope}::${comparableFieldOptionValue(entry?.field_value)}::${comparableFieldOptionValue(entry?.value)}`
      )
    );
    if (!Array.isArray(obj.documents)) {
      obj.documents = [];
    }
    if (!Array.isArray(obj.notes)) {
      obj.notes = [];
    }
    if (!Array.isArray(obj.calendarEvents)) {
      obj.calendarEvents = [];
    }
    // Keep backwards compatibility
    if (!obj.users) {
      obj.users = [];
    }
    if (!obj.employees) {
      obj.employees = [];
    }
    if (!Array.isArray(obj.analyticsEvents)) {
      obj.analyticsEvents = [];
    }
    // ensurePalettes(obj); // No longer needed for global palettes
    return obj;
  } catch (e) {
    console.error("Error reading DB:", e);
    return {
      partners: [],
      clients: [],
      tipers: [],
      users: [],
      employees: [],
      futureFunctions: [],
      documents: [],
      notes: [],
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
      growth_partner_entities: [],
      growth_partner_commissions: [],
      growth_client_entities: [],
      growth_client_commissions: [],
      growth_tiper_entities: [],
      growth_tiper_commissions: [],
      field_options: [],
      field_specialization_options: [],
      // color_palettes: cloneDefaultPalettes() // No longer needed for global palettes
    };
  }
}

function writeDb(db) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), "utf8");
    return true;
  } catch (e) {
    console.error("Error writing DB:", e);
    return false;
  }
}

const JWT_SECRET = process.env.JWT_SECRET || "walter-secret-key-change-in-prod";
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

const toActivityActorUserId = (value) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const getRequestActorUserId = (req) => toActivityActorUserId(req?.user?.id);

const createAuditedJsonRecord = (data, actorUserId, explicitCreatedAt) => {
  const now = new Date().toISOString();
  const normalizedActorUserId = toActivityActorUserId(actorUserId);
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

// `status` is intentionally trackable — it's a real editable field (Future Functions'
// Stav, projects' Schválení column), not just row-lifecycle bookkeeping.
const ACTIVITY_FIELD_META_KEYS = new Set([
  'id', 'entity_id', 'entity_code', 'commission_id', 'created_at', 'updated_at',
  'field_activity', 'created_by_user_id', 'updated_by_user_id',
]);

const isBlankActivityValue = (value) =>
  value == null || value === '' || (Array.isArray(value) && value.length === 0);

const normalizeActivityCompareValue = (value) => {
  if (isBlankActivityValue(value)) return '';
  if (Array.isArray(value)) return JSON.stringify([...value].map((item) => String(item)).sort());
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const computeJsonFieldActivity = (existing, updates, actorUserId) => {
  const actor = toActivityActorUserId(actorUserId);
  const map = existing && existing.field_activity && typeof existing.field_activity === 'object' && !Array.isArray(existing.field_activity)
    ? { ...existing.field_activity }
    : {};
  const at = new Date().toISOString();
  for (const [key, newValue] of Object.entries(updates || {})) {
    if (ACTIVITY_FIELD_META_KEYS.has(key) || key.startsWith('entity_')) continue;
    const oldValue = existing ? existing[key] : undefined;
    if (normalizeActivityCompareValue(oldValue) === normalizeActivityCompareValue(newValue)) continue;
    const oldBlank = isBlankActivityValue(oldValue);
    const newBlank = isBlankActivityValue(newValue);
    const type = oldBlank && !newBlank ? 'added' : (!newBlank ? 'updated' : 'removed');
    map[key] = { at, by: actor, type };
  }
  return map;
};

const updateAuditedJsonRecord = (existing, updates, actorUserId) => {
  const normalizedActorUserId = toActivityActorUserId(actorUserId);
  return {
    ...existing,
    ...updates,
    created_at: existing?.created_at ?? new Date().toISOString(),
    updated_at: new Date().toISOString(),
    field_activity: computeJsonFieldActivity(existing, updates, actorUserId),
    ...(normalizedActorUserId ? {
      created_by_user_id: existing?.created_by_user_id ?? normalizedActorUserId,
      updated_by_user_id: normalizedActorUserId,
    } : {}),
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

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
};

// Middleware to require specific role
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

// The change log and backups live in Postgres; this JSON backend only tells the
// admin screen they are not available here.
registerSafetyRoutes(app, { authenticateToken, requireRole, pool: null });

// Jarvis, the AI agent — calls this server's own API as the signed-in user.
// The IČO field checks numbers against the ARES business register.
registerAresRoutes(app, { authenticateToken });
registerPaletteAiRoutes(app, { authenticateToken });
// The user's own look of single elements (Motivy, Jarvis).
registerUiStyleRoutes(app, { authenticateToken, pool: null, dataDir: DATA_DIR });

const jarvisRooms = registerJarvisRoutes(app, {
  authenticateToken,
  pool: null,
  dataDir: DATA_DIR,
  port: PORT,
  signAgentToken: (user) => jwt.sign({ ...toAuthUser(user), actorType: 'ai_agent' }, JWT_SECRET, { expiresIn: '15m' }),
});

// Analýza › Finance: the cost list, the AI usage log and the providers' bills —
// admin only. Registered here so the usage log is ready before any AI call.
registerFinanceRoutes(app, {
  authenticateToken,
  requireRole,
  pool: null,
  dataDir: DATA_DIR,
});

// Analýza › Dokumenty: every uploaded file, its size and storage cost — admin only.
registerDocumentOverviewRoutes(app, { authenticateToken, requireRole, pool: null, readStore: () => readDb(), writeStore: (store) => writeDb(store) });

// Úkoly (personal and team to-do lists) and Hlášení chyb (bug reports with
// screenshots) — every signed-in user.
registerTaskRoutes(app, { authenticateToken, pool: null, dataDir: DATA_DIR });
registerBugReportRoutes(app, { authenticateToken, pool: null, dataDir: DATA_DIR });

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

// Block write operations for viewer role on all data routes
const rejectViewerWrites = (req, res, next) => {
  if (req.method === 'OPTIONS' || req.method === 'GET') {
    return next();
  }
  if (req.user && req.user.role === 'viewer') {
    return res.status(403).json({ error: 'Viewer accounts cannot modify data' });
  }
  next();
};

// Optional auth middleware - doesn't fail if no token, just sets req.user if valid
const optionalAuth = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return next();
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (!err) {
      req.user = user;
    }
    next();
  });
};

const ensureFieldOptionsCollection = (store) => {
  if (!Array.isArray(store.field_options)) {
    store.field_options = [];
  }
};

const getNextFieldOptionId = (store) => {
  ensureFieldOptionsCollection(store);
  return store.field_options.reduce((maxId, item) => Math.max(maxId, Number(item.id) || 0), 0) + 1;
};

const ensureFieldSpecializationOptionsCollection = (store) => {
  if (!Array.isArray(store.field_specialization_options)) {
    store.field_specialization_options = [];
  }
};

const getNextFieldSpecializationOptionId = (store) => {
  ensureFieldSpecializationOptionsCollection(store);
  return store.field_specialization_options.reduce((maxId, item) => Math.max(maxId, Number(item.id) || 0), 0) + 1;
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

const replaceDeletedFieldOptionReferencesInStore = (store, scope, value, actorUserId) => {
  const normalizedScope = normalizeFieldOptionScope(scope);
  const normalizedValue = normalizeFieldOptionValue(value);
  if (!normalizedScope || !normalizedValue) {
    return;
  }

  for (const tableName of getFieldOptionReplacementTables(normalizedScope)) {
    if (!Array.isArray(store[tableName])) {
      continue;
    }

    store[tableName] = store[tableName].map((record) => {
      // The Společnost tree holds the same obor value, and wins on read — so it
      // has to be renamed along with the flat column.
      const structure = renameFieldInCompanyStructure(
        record?.company_structure,
        normalizedValue,
        REMOVED_FIELD_OPTION_LABEL
      );
      const renamedStructure = structure !== record?.company_structure;

      if (record?.field !== normalizedValue && !renamedStructure) {
        return record;
      }

      return updateAuditedJsonRecord(
        record,
        {
          ...(record?.field === normalizedValue ? { field: REMOVED_FIELD_OPTION_LABEL } : {}),
          ...(renamedStructure ? { company_structure: structure } : {}),
        },
        actorUserId
      );
    });
  }
};

const parseSpecializationMapForCleanup = (raw) => {
  if (typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('{')) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const serializeSpecializationMapForCleanup = (map) => (
  Object.keys(map || {}).length === 0 ? null : JSON.stringify(map)
);

// When a specialization option is deleted, drop it from every subject's
// obor -> specialization map that had it selected (rather than leaving a
// dangling reference to a value that no longer exists in the catalog).
const replaceDeletedFieldSpecializationOptionReferencesInStore = (store, scope, fieldValue, value, actorUserId) => {
  const normalizedScope = normalizeFieldOptionScope(scope);
  const normalizedField = normalizeFieldOptionValue(fieldValue);
  const normalizedValue = normalizeFieldOptionValue(value);
  if (!normalizedScope || !normalizedField || !normalizedValue) {
    return;
  }

  for (const tableName of getFieldSpecializationReplacementTables(normalizedScope)) {
    if (!Array.isArray(store[tableName])) {
      continue;
    }

    store[tableName] = store[tableName].map((record) => {
      const map = parseSpecializationMapForCleanup(record?.field_specialization);
      const hasMapping = map[normalizedField] === normalizedValue;

      // Same value again inside the Společnost tree, which wins on read.
      const structure = removeSpecializationFromCompanyStructure(
        record?.company_structure,
        normalizedField,
        normalizedValue
      );
      const clearedStructure = structure !== record?.company_structure;

      if (!hasMapping && !clearedStructure) {
        return record;
      }

      const nextMap = { ...map };
      delete nextMap[normalizedField];

      return updateAuditedJsonRecord(
        record,
        {
          ...(hasMapping ? { field_specialization: serializeSpecializationMapForCleanup(nextMap) } : {}),
          ...(clearedStructure ? { company_structure: structure } : {}),
        },
        actorUserId
      );
    });
  }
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
app.use(/^\/documents\/\d+(?=\/|$)/, authenticateToken, rejectViewerWrites, (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  const id = Number(/^\/documents\/(\d+)/.exec(req.originalUrl)?.[1]);
  const doc = findDocumentInStore(readDb(), id);
  const allowed = doc ? documentScopes(doc.entityType) : null;
  if (allowed && !allowed.includes(normalizeAccessScope(req.user.accessScope ?? req.user.access_scope))) {
    return res.status(403).json({ error: "Insufficient scope permissions" });
  }
  next();
});

// A note hangs off a subject just like a document, so editing or deleting it by
// its id follows the same rule. DELETE /notes/:id has no author check, so
// without this any signed-in user could delete any note in any section.
app.use(/^\/notes\/\d+(?=\/|$)/, authenticateToken, rejectViewerWrites, (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  const id = Number(/^\/notes\/(\d+)/.exec(req.originalUrl)?.[1]);
  const note = (readDb().notes || []).find((item) => item.id === id);
  const allowed = note ? documentScopes(note.entityType) : null;
  if (allowed && !allowed.includes(normalizeAccessScope(req.user.accessScope ?? req.user.access_scope))) {
    return res.status(403).json({ error: "Insufficient scope permissions" });
  }
  next();
});

// AUTH ROUTES
const loginGuard = createLoginGuard();

app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body;
  const lockedMs = loginGuard.lockedFor(username);
  if (lockedMs) {
    res.setHeader("Retry-After", String(Math.ceil(lockedMs / 1000)));
    return res.status(429).json({ error: lockedMessage(lockedMs) });
  }
  const db = readDb();

  const user = db.users.find(u => u.username === username);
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
    JWT_SECRET,
    { expiresIn: "8h" }
  );

  res.json({
    token,
    user: toAuthUser(user)
  });
});

// Registration requires admin role (except for initial setup)
app.post("/auth/register", authenticateToken, requireRole('admin'), async (req, res) => {
  const { username, password, role, accessScope, notificationEmail } = req.body;
  const db = readDb();
  
  if (db.users.find(u => u.username === username)) {
    return res.status(400).json({ error: "User already exists" });
  }

  const salt = await bcrypt.genSalt(10);
  const password_hash = await bcrypt.hash(password, salt);

  const maxId = db.users.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0);
  const nextId = maxId + 1;

  const newUser = {
    id: nextId,
    username,
    password_hash,
    role: role || 'employee',
    accessScope: normalizeAccessScope(accessScope),
    notification_email: normalizeNotificationEmail(notificationEmail),
    ...createAuditedJsonRecord({}, getRequestActorUserId(req))
  };

  db.users.push(newUser);
  writeDb(db);

  res.status(201).json({ message: "User created", userId: newUser.id });
});

// Routes
app.get("/health", (_req, res) => res.json({ ok: true }));

// Auth validation endpoint
app.get("/auth/me", authenticateToken, (req, res) => {
  res.json(toAuthUser(req.user));
});

// CRUD for users (admin only)
app.get("/users", authenticateToken, requireRole('admin'), (_req, res) => {
  const db = readDb();
  res.json((db.users || []).map(serializeManagedUser));
});

app.post("/users", authenticateToken, requireRole('admin'), (req, res) => {
  const db = readDb();
  const user = req.body || {};
  // Simple id assignment (max + 1)
  const maxId = db.users.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0);
  const nextId = maxId + 1;
  const now = new Date().toISOString();
  const newUser = createAuditedJsonRecord(
    {
      id: nextId,
      ...user,
      accessScope: normalizeAccessScope(user.accessScope),
      notification_email: normalizeNotificationEmail(user.notificationEmail),
    },
    getRequestActorUserId(req),
    now
  );
  db.users.push(newUser);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(serializeManagedUser(newUser));
});

app.put("/users/:id", authenticateToken, requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.users.findIndex((u) => u.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  if (db.users[idx].role === 'admin') {
    const currentScope = normalizeAccessScope(db.users[idx].accessScope);
    const roleChanging = req.body.role !== undefined && req.body.role !== db.users[idx].role;
    const scopeChanging = req.body.accessScope !== undefined && normalizeAccessScope(req.body.accessScope) !== currentScope;
    if (roleChanging || scopeChanging) {
      return res.status(403).json({ error: "Cannot change role or access scope of an admin user" });
    }
  }
  const updated = updateAuditedJsonRecord(
    db.users[idx],
    {
      ...req.body,
      id,
      accessScope: normalizeAccessScope(req.body?.accessScope),
      ...(req.body?.notificationEmail !== undefined
        ? { notification_email: normalizeNotificationEmail(req.body.notificationEmail) }
        : {}),
    },
    getRequestActorUserId(req)
  );
  db.users[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(serializeManagedUser(updated));
});

app.patch("/users/:id", authenticateToken, requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.users.findIndex((u) => u.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  if (db.users[idx].role === 'admin') {
    const currentScope = normalizeAccessScope(db.users[idx].accessScope);
    if (req.body.role !== undefined && req.body.role !== db.users[idx].role) {
      return res.status(403).json({ error: "Cannot change role of an admin user" });
    }
    if (req.body.accessScope !== undefined && normalizeAccessScope(req.body.accessScope) !== currentScope) {
      return res.status(403).json({ error: "Cannot change access scope of an admin user" });
    }
  }
  db.users[idx] = updateAuditedJsonRecord(
    db.users[idx],
    {
      ...req.body,
      id,
      accessScope: normalizeAccessScope(req.body?.accessScope ?? db.users[idx]?.accessScope),
      ...(req.body?.notificationEmail !== undefined
        ? { notification_email: normalizeNotificationEmail(req.body.notificationEmail) }
        : {}),
    },
    getRequestActorUserId(req)
  );
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(serializeManagedUser(db.users[idx]));
});

app.delete("/users/:id", authenticateToken, requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const before = db.users.length;
  db.users = db.users.filter((u) => u.id !== id);
  if (db.users.length === before) return res.status(404).json({ error: "Not found" });
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

// CRUD for partners
app.get("/partners", authenticateToken, (req, res) => {
  const db = readDb();
  const status = req.query.status;
  if (status) {
    res.json(db.partners.filter(p => p.status === status));
  } else {
    res.json(db.partners);
  }
});

app.post("/partners", authenticateToken, (req, res) => {
  const db = readDb();
  const partner = req.body || {};
  const maxId = db.partners.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
  const nextId = maxId + 1;
  // Default status is 'pending' if not specified, or use the provided status
  const newPartner = createAuditedJsonRecord({ id: nextId, status: 'pending', ...partner }, getRequestActorUserId(req), partner.created_at);
  db.partners.push(newPartner);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(newPartner);
});

app.put("/partners/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (req.body.status && !VALID_RECORD_STATUSES.includes(req.body.status)) {
    return res.status(400).json({ error: `Invalid status '${req.body.status}'. Must be one of: ${VALID_RECORD_STATUSES.join(', ')}` });
  }
  const db = readDb();
  const idx = db.partners.findIndex((p) => p.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  const updated = updateAuditedJsonRecord(db.partners[idx], { ...req.body, id }, getRequestActorUserId(req));
  db.partners[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(updated);
});

app.patch("/partners/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.partners.findIndex((p) => p.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.partners[idx] = updateAuditedJsonRecord(db.partners[idx], { ...req.body, id }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.partners[idx]);
});

app.delete("/partners/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const before = db.partners.length;
  db.partners = db.partners.filter((p) => p.id !== id);
  if (db.partners.length === before) return res.status(404).json({ error: "Not found" });
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

// Approve partner (change status from pending to accepted)
app.post("/partners/:id/approve", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.partners.findIndex((p) => p.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.partners[idx] = updateAuditedJsonRecord(db.partners[idx], { status: "accepted" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.partners[idx]);
});

// Archive partner (change status to archived for removal approval)
app.post("/partners/:id/archive", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.partners.findIndex((p) => p.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.partners[idx] = updateAuditedJsonRecord(db.partners[idx], { status: "archived" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.partners[idx]);
});

app.get("/field-options", authenticateToken, (req, res) => {
  const scope = requireFieldOptionScopeAccess(req, res, req.query.scope, { write: false });
  if (!scope) {
    return;
  }

  const catalogScope = getFieldOptionCatalogScope(scope);
  const store = readDb();
  ensureFieldOptionsCollection(store);

  const options = store.field_options
    .filter((entry) => entry.scope === catalogScope)
    .sort((left, right) => {
      const leftCreatedAt = left.created_at ?? '';
      const rightCreatedAt = right.created_at ?? '';
      if (leftCreatedAt !== rightCreatedAt) {
        return leftCreatedAt.localeCompare(rightCreatedAt);
      }
      return Number(left.id) - Number(right.id);
    });

  res.json(options);
});

app.post("/field-options", authenticateToken, (req, res) => {
  const scope = requireFieldOptionScopeAccess(req, res, req.body?.scope, { write: true });
  if (!scope) {
    return;
  }

  const value = normalizeFieldOptionValue(req.body?.value ?? req.body?.name);
  if (!value) {
    return res.status(400).json({ error: 'Field option value is required' });
  }

  const catalogScope = getFieldOptionCatalogScope(scope);
  const store = readDb();
  ensureFieldOptionsCollection(store);

  const existingOptions = store.field_options.filter((entry) => entry.scope === catalogScope);
  if (hasFixedFieldOptionValue(scope, value) || hasDuplicateFieldOptionValue(existingOptions, value)) {
    return res.status(409).json({ error: 'Field option already exists' });
  }

  const newFieldOption = createAuditedJsonRecord(
    {
      id: getNextFieldOptionId(store),
      scope: catalogScope,
      value,
    },
    getRequestActorUserId(req)
  );

  store.field_options.push(newFieldOption);

  if (!writeDb(store)) {
    return res.status(500).json({ error: 'Failed to persist field option' });
  }

  res.status(201).json(newFieldOption);
});

app.delete("/field-options/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid field option id' });
  }

  const store = readDb();
  ensureFieldOptionsCollection(store);

  const fieldOption = store.field_options.find((entry) => Number(entry.id) === id);
  if (!fieldOption) {
    return res.status(404).json({ error: 'Field option not found' });
  }

  const scope = requireFieldOptionScopeAccess(req, res, fieldOption.scope, { write: true });
  if (!scope) {
    return;
  }

  store.field_options = store.field_options.filter((entry) => Number(entry.id) !== id);
  replaceDeletedFieldOptionReferencesInStore(store, scope, fieldOption.value, getRequestActorUserId(req));

  if (!writeDb(store)) {
    return res.status(500).json({ error: 'Failed to delete field option' });
  }

  res.json(fieldOption);
});

app.get("/field-specialization-options", authenticateToken, (req, res) => {
  const scope = requireFieldOptionScopeAccess(req, res, req.query.scope, { write: false });
  if (!scope) {
    return;
  }

  const catalogScope = getFieldOptionCatalogScope(scope);
  const store = readDb();
  ensureFieldSpecializationOptionsCollection(store);

  const options = store.field_specialization_options
    .filter((entry) => entry.scope === catalogScope)
    .sort((left, right) => {
      const leftCreatedAt = left.created_at ?? '';
      const rightCreatedAt = right.created_at ?? '';
      if (leftCreatedAt !== rightCreatedAt) {
        return leftCreatedAt.localeCompare(rightCreatedAt);
      }
      return Number(left.id) - Number(right.id);
    });

  res.json(options);
});

app.post("/field-specialization-options", authenticateToken, (req, res) => {
  const scope = requireFieldOptionScopeAccess(req, res, req.body?.scope, { write: true });
  if (!scope) {
    return;
  }

  const fieldValue = normalizeFieldOptionValue(req.body?.field);
  if (!fieldValue) {
    return res.status(400).json({ error: 'Field specialization field is required' });
  }

  const value = normalizeFieldOptionValue(req.body?.value);
  if (!value) {
    return res.status(400).json({ error: 'Field specialization value is required' });
  }

  const catalogScope = getFieldOptionCatalogScope(scope);
  const store = readDb();
  ensureFieldSpecializationOptionsCollection(store);

  const comparisonFieldValue = fieldValue.toLocaleLowerCase('cs');
  const existingOptions = store.field_specialization_options.filter(
    (entry) => entry.scope === catalogScope
      && String(entry.field_value ?? '').trim().toLocaleLowerCase('cs') === comparisonFieldValue
  );
  if (hasDuplicateFieldOptionValue(existingOptions, value)) {
    return res.status(409).json({ error: 'Field specialization option already exists' });
  }

  const newFieldSpecializationOption = createAuditedJsonRecord(
    {
      id: getNextFieldSpecializationOptionId(store),
      scope: catalogScope,
      field_value: fieldValue,
      value,
    },
    getRequestActorUserId(req)
  );

  store.field_specialization_options.push(newFieldSpecializationOption);

  if (!writeDb(store)) {
    return res.status(500).json({ error: 'Failed to persist field specialization option' });
  }

  res.status(201).json(newFieldSpecializationOption);
});

app.delete("/field-specialization-options/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid field specialization option id' });
  }

  const store = readDb();
  ensureFieldSpecializationOptionsCollection(store);

  const fieldSpecializationOption = store.field_specialization_options.find((entry) => Number(entry.id) === id);
  if (!fieldSpecializationOption) {
    return res.status(404).json({ error: 'Field specialization option not found' });
  }

  const scope = requireFieldOptionScopeAccess(req, res, fieldSpecializationOption.scope, { write: true });
  if (!scope) {
    return;
  }

  store.field_specialization_options = store.field_specialization_options.filter((entry) => Number(entry.id) !== id);
  replaceDeletedFieldSpecializationOptionReferencesInStore(
    store,
    scope,
    fieldSpecializationOption.field_value,
    fieldSpecializationOption.value,
    getRequestActorUserId(req)
  );

  if (!writeDb(store)) {
    return res.status(500).json({ error: 'Failed to delete field specialization option' });
  }

  res.json(fieldSpecializationOption);
});

// Color palette routes for local JSON storage

app.get("/color-palettes", authenticateToken, (req, res) => {
  const mode = req.query.mode;
  if (mode && mode !== "light" && mode !== "dark") {
    return res.status(400).json({ error: "Invalid mode" });
  }

  const db = readDb();
  const userId = req.user.id;
  const user = db.users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: "User not found" });

  // Initialize user palettes if not present - copy from shared color_palettes or defaults
  if (!user.palettes) {
    user.palettes = getInitialPalettes(db);
    writeDb(db);
  }

  const palettes = mode
    ? user.palettes.filter(palette => palette.mode === mode)
    : user.palettes;
  res.json(palettes);
});

// Other users' public palettes (Motivy › Tým and one tab per colleague), read only.
app.get("/color-palettes/shared", authenticateToken, (req, res) => {
  const db = readDb();
  res.json(sharedPalettesFromUsers(db.users, req.user.id, [...DEFAULT_COLOR_PALETTES, ...(db.color_palettes ?? [])]));
});

app.get("/color-palettes/active", authenticateToken, (req, res) => {
  const mode = req.query.mode;
  if (mode && mode !== "light" && mode !== "dark") {
    return res.status(400).json({ error: "Invalid mode" });
  }

  const db = readDb();
  const userId = req.user.id;
  const user = db.users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: "User not found" });

  if (!user.palettes) {
    user.palettes = getInitialPalettes(db);
    writeDb(db);
  }

  if (mode) {
    const palette = user.palettes.find(item => item.mode === mode && item.is_active);
    if (!palette) {
      return res.status(404).json({ error: "Active palette not found" });
    }
    return res.json(palette);
  }

  const response = {
    light: user.palettes.find(item => item.mode === "light" && item.is_active) || null,
    dark: user.palettes.find(item => item.mode === "dark" && item.is_active) || null
  };

  res.json(response);
});

app.post("/color-palettes", authenticateToken, (req, res) => {
  const { payload, errors } = sanitizePalettePayload(req.body, { partial: false, allowMode: true });
  if (errors.length) {
    return res.status(400).json({ error: "Invalid payload", details: errors });
  }

  const db = readDb();
  const userId = req.user.id;
  const user = db.users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: "User not found" });

  if (!user.palettes) {
    user.palettes = getInitialPalettes(db);
  }

  const id = getNextPaletteId(user.palettes);
  const newPalette = {
    id,
    ...payload,
    is_active: Boolean(payload.is_active)
  };

  if (newPalette.is_active) {
    for (const item of user.palettes) {
      if (item.mode === newPalette.mode) {
        item.is_active = false;
      }
    }
  }

  user.palettes.push(newPalette);

  if (newPalette.is_active) {
    setActivePalette(user.palettes, newPalette.id);
  }

  if (!writeDb(db)) {
    return res.status(500).json({ error: "Failed to persist palette" });
  }

  res.status(201).json(newPalette);
});

app.put("/color-palettes/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: "Invalid palette id" });
  }

  const { payload, errors } = sanitizePalettePayload(req.body, { partial: true, allowMode: false });
  if (errors.length) {
    return res.status(400).json({ error: "Invalid payload", details: errors });
  }

  const db = readDb();
  const userId = req.user.id;
  const user = db.users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!user.palettes) user.palettes = getInitialPalettes(db);

  const idx = user.palettes.findIndex(palette => palette.id === id);
  if (idx === -1) {
    return res.status(404).json({ error: "Palette not found" });
  }

  const updated = {
    ...user.palettes[idx],
    ...payload
  };

  user.palettes[idx] = updated;

  if (payload.is_active) {
    setActivePalette(user.palettes, id);
  }

  if (!writeDb(db)) {
    return res.status(500).json({ error: "Failed to persist palette" });
  }

  res.json(updated);
});

app.delete("/color-palettes/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: "Invalid palette id" });
  }

  const db = readDb();
  const userId = req.user.id;
  const user = db.users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!user.palettes) user.palettes = getInitialPalettes(db);

  const removed = removePalette(user.palettes, id);
  if (!removed) {
    return res.status(404).json({ error: "Palette not found" });
  }

  if (!writeDb(db)) {
    return res.status(500).json({ error: "Failed to persist palette" });
  }

  res.status(204).end();
});

app.post("/color-palettes/:id/activate", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: "Invalid palette id" });
  }

  const db = readDb();
  const userId = req.user.id;
  const user = db.users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!user.palettes) user.palettes = getInitialPalettes(db);

  const activated = setActivePalette(user.palettes, id);
  if (!activated) {
    return res.status(404).json({ error: "Palette not found" });
  }

  if (!writeDb(db)) {
    return res.status(500).json({ error: "Failed to persist palette activation" });
  }

  res.json(activated);
});

const respondUnsupportedEntity = (res) => res.status(400).json({ error: "Documents are only available for clients, partners, tipers, future-functions, and Projects records" });

const ensureParentRecord = (entity, entityId) => {
  const store = readDb();
  const exists = getParentStoreKeys(entity).some((storeKey) => {
    const collection = Array.isArray(store[storeKey]) ? store[storeKey] : [];
    return collection.some((record) => Number(record.id) === entityId);
  });
  return exists ? { ok: true, store } : { ok: false, status: 404, message: "Parent record not found" };
};

app.get("/:entity/:id/documents", authenticateToken, (req, res) => {
  const entity = req.params.entity;
  const entityId = Number(req.params.id);

  if (!isDocumentEntity(entity)) {
    return respondUnsupportedEntity(res);
  }

  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }

  try {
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

app.post("/:entity/:id/documents", authenticateToken, upload.single("file"), (req, res) => {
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
    const { ok, status, message, store } = ensureParentRecord(entity, entityId);
    if (!ok) {
      return res.status(status).json({ error: message });
    }

    const { parentId, error: parentError } = parseDocumentParentId(req.body.parentId);
    if (parentError) {
      return res.status(400).json({ error: parentError });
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
      filename: sanitizeFilename(uploadedFilename(req.file.originalname)),
      mimeType: req.file.mimetype || "application/octet-stream",
      sizeBytes: req.file.size,
      createdAt: new Date().toISOString(),
      data: req.file.buffer.toString("base64"),
      noteId: req.body.noteId ? Number(req.body.noteId) : null
    };

    ensureDocumentsCollection(store);
    store.documents.push(entry);

    touchEntityParentsInStore(store, entity, entityId, entry.createdAt);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document" });
    }

    return res.status(201).json(stripDocumentData(entry));
  } catch (error) {
    console.error(`Error uploading document for ${entity}:`, error);
    res.status(500).json({ error: "Failed to upload document" });
  }
});

app.post("/:entity/:id/document-folders", authenticateToken, (req, res) => {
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
    const { ok, status, message, store } = ensureParentRecord(entity, entityId);
    if (!ok) {
      return res.status(status).json({ error: message });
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
    touchEntityParentsInStore(store, entity, entityId, entry.createdAt);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist folder" });
    }

    return res.status(201).json(stripDocumentData(entry));
  } catch (error) {
    console.error(`Error creating document folder for ${entity}:`, error);
    res.status(500).json({ error: "Failed to create folder" });
  }
});

app.patch("/documents/:documentId", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    const hasParentUpdate = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'parentId');
    if (hasParentUpdate) {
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

    touchEntityParentsInStore(store, doc.entityType, doc.entityId);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document update" });
    }

    return res.json(stripDocumentData(doc));
  } catch (error) {
    console.error("Error updating document:", error);
    res.status(500).json({ error: "Failed to update document" });
  }
});

app.delete("/documents/:documentId", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    const store = readDb();
    const removed = removeDocumentFromStore(store, documentId);
    if (!removed) {
      return res.status(404).json({ error: "Document not found" });
    }

    touchEntityParentsInStore(store, removed.entityType, removed.entityId);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document removal" });
    }

    return res.json(stripDocumentData(removed));
  } catch (error) {
    console.error("Error deleting document:", error);
    res.status(500).json({ error: "Failed to delete document" });
  }
});

app.post("/documents/:documentId/archive", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    if (doc.archivedAt) {
      return res.json(stripDocumentData(doc));
    }

    doc.archivedAt = new Date().toISOString();
    touchEntityParentsInStore(store, doc.entityType, doc.entityId, doc.archivedAt);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist document archive" });
    }

    return res.json(stripDocumentData(doc));
  } catch (error) {
    console.error("Error archiving document:", error);
    res.status(500).json({ error: "Failed to archive document" });
  }
});

app.post("/documents/:documentId/unarchive", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
    const store = readDb();
    const doc = findDocumentInStore(store, documentId);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    if (!doc.archivedAt) {
      return res.json(stripDocumentData(doc));
    }

    doc.archivedAt = null;
    touchEntityParentsInStore(store, doc.entityType, doc.entityId);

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

app.post("/documents/:documentId/extract", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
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

    const zipBuffer = Buffer.from(doc.data || "", "base64");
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

    let totalUncompressed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory) {
        totalUncompressed += Number(entry.header.size || 0);
      }
      if (totalUncompressed > MAX_DOCUMENT_SIZE_BYTES * 4) {
        return res.status(413).json({ error: `Obsah archivu přesahuje povolený limit ${Math.round(MAX_DOCUMENT_SIZE_BYTES * 4 / (1024 * 1024))} MB.` });
      }
    }

    const parentEntity = doc.entityType;
    const parentEntityId = Number(doc.entityId);
    const parentFolderId = doc.parentId ?? null;
    const baseFolderName = stripZipExtension(doc.filename);

    ensureDocumentsCollection(store);

    const createFolderEntry = (parentId, name) => {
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
      return entry.id;
    };

    const createFileEntry = (parentId, name, buffer) => {
      const filename = sanitizePathSegment(name);
      const entry = {
        id: nextDocumentId(store),
        entityType: parentEntity,
        entityId: parentEntityId,
        itemKind: "file",
        parentId,
        filename,
        mimeType: guessMimeTypeFromName(filename),
        sizeBytes: buffer.length,
        createdAt: new Date().toISOString(),
        data: buffer.toString("base64"),
        noteId: null
      };
      store.documents.push(entry);
    };

    const rootExtractFolderId = createFolderEntry(parentFolderId, baseFolderName);
    const folderIdByPath = new Map();
    folderIdByPath.set("", rootExtractFolderId);

    const ensurePathFolders = (segments) => {
      let currentParentId = rootExtractFolderId;
      let currentPath = "";
      for (const segment of segments) {
        currentPath = currentPath ? `${currentPath}/${segment}` : segment;
        if (folderIdByPath.has(currentPath)) {
          currentParentId = folderIdByPath.get(currentPath);
          continue;
        }
        const newId = createFolderEntry(currentParentId, segment);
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
        ensurePathFolders(segments);
        continue;
      }

      const fileSegment = segments[segments.length - 1];
      const folderSegments = segments.slice(0, -1);
      const targetParentId = folderSegments.length > 0
        ? ensurePathFolders(folderSegments)
        : rootExtractFolderId;

      const fileBuffer = entry.getData();
      if (fileBuffer.length > MAX_DOCUMENT_SIZE_BYTES) {
        console.warn(`Skipping ${entry.entryName}: exceeds max size`);
        continue;
      }
      createFileEntry(targetParentId, fileSegment, fileBuffer);
    }

    touchEntityParentsInStore(store, parentEntity, parentEntityId);
    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to persist extracted archive" });
    }

    return res.status(201).json({ ok: true, folderId: rootExtractFolderId });
  } catch (error) {
    console.error("Error extracting ZIP document:", error);
    res.status(500).json({ error: "Failed to extract archive" });
  }
});

app.get("/documents/:documentId/download", authenticateToken, (req, res) => {
  const documentId = Number(req.params.documentId);
  if (Number.isNaN(documentId)) {
    return res.status(400).json({ error: "Invalid document id" });
  }

  try {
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

  const token = crypto.randomBytes(32).toString('hex');
  publicDocumentTokens.set(token, {
    documentId,
    expiresAt: Date.now() + 60 * 60 * 1000 // 1 hour
  });

  res.json({ token });
});

app.get("/documents/public/:token", (req, res) => {
  const token = req.params.token;
  const info = publicDocumentTokens.get(token);

  if (!info || info.expiresAt < Date.now()) {
    return res.status(403).send("Invalid or expired token");
  }

  try {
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

app.get("/:entity/:id/notes", authenticateToken, (req, res) => {
  const { entity, id } = req.params;
  const entityId = Number(id);

  if (!DOCUMENT_ENTITY_TYPES.has(entity)) {
    return res.status(400).json({ error: "Invalid entity type" });
  }
  if (Number.isNaN(entityId)) {
    return res.status(400).json({ error: "Invalid entity id" });
  }

  try {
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

app.post("/:entity/:id/notes", authenticateToken, (req, res) => {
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
    const store = readDb();
    const newNote = {
      id: Date.now(),
      entityType: entity,
      entityId: entityId,
      content: content.trim(),
      author: req.user?.username || "Admin",
      createdAt: new Date().toISOString(),
      updatedAt: null,
      attachments: []
    };

    if (!store.notes) {
      store.notes = [];
    }
    store.notes.push(newNote);

    touchEntityParentsInStore(store, entity, entityId, newNote.createdAt);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to save note" });
    }

    return res.status(201).json(newNote);
  } catch (error) {
    console.error("Error creating note:", error);
    res.status(500).json({ error: "Failed to create note" });
  }
});

app.put("/notes/:noteId", authenticateToken, (req, res) => {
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
    touchEntityParentsInStore(store, updatedNote.entityType, updatedNote.entityId, updatedNote.updatedAt);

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

app.delete("/notes/:noteId", authenticateToken, (req, res) => {
  const noteId = Number(req.params.noteId);
  if (Number.isNaN(noteId)) {
    return res.status(400).json({ error: "Invalid note id" });
  }

  try {
    const store = readDb();
    if (!store.notes) {
      return res.status(404).json({ error: "Note not found" });
    }

    const idx = store.notes.findIndex((n) => n.id === noteId);
    if (idx === -1) {
      return res.status(404).json({ error: "Note not found" });
    }

    const removed = store.notes.splice(idx, 1)[0];
    touchEntityParentsInStore(store, removed.entityType, removed.entityId);

    if (!writeDb(store)) {
      return res.status(500).json({ error: "Failed to delete note" });
    }

    return res.json(removed);
  } catch (error) {
    console.error("Error deleting note:", error);
    res.status(500).json({ error: "Failed to delete note" });
  }
});

// Restore partner from archive (change status back to accepted)
app.post("/partners/:id/restore", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.partners.findIndex((p) => p.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.partners[idx] = updateAuditedJsonRecord(db.partners[idx], { status: "accepted" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.partners[idx]);
});

// CRUD for employees
app.get("/employees", authenticateToken, (_req, res) => {
  const db = readDb();
  res.json(db.employees);
});

app.post("/employees", authenticateToken, (req, res) => {
  const db = readDb();
  const employee = req.body || {};
  // Simple id assignment (max + 1)
  const maxId = db.employees.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0);
  const nextId = maxId + 1;
  const newEmployee = { id: nextId, ...employee };
  db.employees.push(newEmployee);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(newEmployee);
});

app.put("/employees/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.employees.findIndex((e) => e.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  const updated = { ...req.body, id };
  db.employees[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(updated);
});

app.patch("/employees/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.employees.findIndex((e) => e.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.employees[idx] = { ...db.employees[idx], ...req.body, id };
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.employees[idx]);
});

app.delete("/employees/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const before = db.employees.length;
  db.employees = db.employees.filter((e) => e.id !== id);
  if (db.employees.length === before) return res.status(404).json({ error: "Not found" });
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: `File is too large. Maximum size is ${Math.round(MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024))} MB.` });
    }
    return res.status(400).json({ error: err.message });
  }

  console.error("Unhandled server error:", err);
  return res.status(500).json({ error: "Unexpected server error" });
});

// CRUD for clients
app.get("/clients", authenticateToken, (req, res) => {
  const db = readDb();
  const status = req.query.status;
  if (status) {
    res.json(db.clients.filter(c => c.status === status));
  } else {
    res.json(db.clients);
  }
});

app.post("/clients", authenticateToken, (req, res) => {
  const db = readDb();
  const client = req.body || {};
  const maxId = db.clients.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0);
  const nextId = maxId + 1;
  // Default status is 'pending' if not specified, or use the provided status
  const newClient = createAuditedJsonRecord({ id: nextId, status: 'pending', ...client }, getRequestActorUserId(req), client.created_at);
  db.clients.push(newClient);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(newClient);
});

app.put("/clients/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (req.body.status && !VALID_RECORD_STATUSES.includes(req.body.status)) {
    return res.status(400).json({ error: `Invalid status '${req.body.status}'. Must be one of: ${VALID_RECORD_STATUSES.join(', ')}` });
  }
  const db = readDb();
  const idx = db.clients.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  const updated = updateAuditedJsonRecord(db.clients[idx], { ...req.body, id }, getRequestActorUserId(req));
  db.clients[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(updated);
});

app.patch("/clients/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.clients.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.clients[idx] = updateAuditedJsonRecord(db.clients[idx], { ...req.body, id }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.clients[idx]);
});

app.delete("/clients/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const before = db.clients.length;
  db.clients = db.clients.filter((c) => c.id !== id);
  if (db.clients.length === before) return res.status(404).json({ error: "Not found" });
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

// Approve client (change status from pending to accepted)
app.post("/clients/:id/approve", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.clients.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.clients[idx] = updateAuditedJsonRecord(db.clients[idx], { status: "accepted" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.clients[idx]);
});

// Archive client (change status to archived for removal approval)
app.post("/clients/:id/archive", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.clients.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.clients[idx] = updateAuditedJsonRecord(db.clients[idx], { status: "archived" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.clients[idx]);
});

// Restore client from archive (change status back to accepted)
app.post("/clients/:id/restore", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.clients.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.clients[idx] = updateAuditedJsonRecord(db.clients[idx], { status: "accepted" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.clients[idx]);
});

// CRUD for tipers
app.get("/tipers", authenticateToken, (req, res) => {
  const db = readDb();
  const status = req.query.status;
  if (status) {
    res.json(db.tipers.filter(t => t.status === status));
  } else {
    res.json(db.tipers);
  }
});

app.post("/tipers", authenticateToken, (req, res) => {
  const db = readDb();
  const tiper = req.body || {};
  const maxId = db.tipers.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0);
  const nextId = maxId + 1;
  // Default status is 'pending' if not specified, or use the provided status
  const newTiper = createAuditedJsonRecord({ id: nextId, status: 'pending', ...tiper }, getRequestActorUserId(req), tiper.created_at);
  db.tipers.push(newTiper);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(newTiper);
});

app.put("/tipers/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  if (req.body.status && !VALID_RECORD_STATUSES.includes(req.body.status)) {
    return res.status(400).json({ error: `Invalid status '${req.body.status}'. Must be one of: ${VALID_RECORD_STATUSES.join(', ')}` });
  }
  const db = readDb();
  const idx = db.tipers.findIndex((t) => t.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  const updated = updateAuditedJsonRecord(db.tipers[idx], { ...req.body, id }, getRequestActorUserId(req));
  db.tipers[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(updated);
});

app.patch("/tipers/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.tipers.findIndex((t) => t.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.tipers[idx] = updateAuditedJsonRecord(db.tipers[idx], { ...req.body, id }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.tipers[idx]);
});

app.delete("/tipers/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const before = db.tipers.length;
  db.tipers = db.tipers.filter((t) => t.id !== id);
  if (db.tipers.length === before) return res.status(404).json({ error: "Not found" });
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

// Approve tiper (change status from pending to accepted)
app.post("/tipers/:id/approve", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.tipers.findIndex((t) => t.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.tipers[idx] = updateAuditedJsonRecord(db.tipers[idx], { status: "accepted" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.tipers[idx]);
});

// Archive tiper (change status to archived for removal approval)
app.post("/tipers/:id/archive", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.tipers.findIndex((t) => t.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.tipers[idx] = updateAuditedJsonRecord(db.tipers[idx], { status: "archived" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.tipers[idx]);
});

// Restore tiper from archive (change status back to accepted)
app.post("/tipers/:id/restore", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.tipers.findIndex((t) => t.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.tipers[idx] = updateAuditedJsonRecord(db.tipers[idx], { status: "accepted" }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.tipers[idx]);
});

// =============================================================================
// NEW ENTITY-COMMISSION API ENDPOINTS
// =============================================================================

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

// Helper to migrate old data if needed
const ensureMigrated = (db) => {
  if (!db.partner_entities || db.partner_entities.length === 0) {
    if (db.partners && db.partners.length > 0) {
      entityCommissionJson.migrateOldData(db);
      return true;
    }
  }
  entityCommissionJson.ensureEntityCommissionCollections(db);
  return false;
};

// Pending counts as active on purpose: a commission waiting for approval has
// not been dealt with yet, so its subject still has work attached to it.
const hasActiveCommissionsForEntity = (commissions, entityId) => {
  if (entityId === null || entityId === undefined) {
    return true;
  }
  return (commissions || []).some(
    (commission) =>
      Number(commission.entity_id) === Number(entityId) && commission.status !== "archived"
  );
};

// A subject of a cascading type only belongs in the active tables while it
// still has work attached to it. Once its last non-archived commission is
// archived there is nothing left to do with the subject either, so it follows
// its commissions into the archive rather than lingering in the active view
// with an empty commission list. See archive-cascade.js for which types those
// are — partners are archived by hand.
const shouldArchiveSubjectWithCommission = (type, commissions, entityId) =>
  cascadesArchiveToSubject(type) && !hasActiveCommissionsForEntity(commissions, entityId);

// --- PARTNER ENTITIES ---

app.get("/api/partner-entities", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const filters = req.query.status ? { status: req.query.status } : {};
    res.json(entityCommissionJson.getPartnerEntities(db, filters));
  } catch (error) {
    console.error("Error fetching partner entities:", error);
    res.status(500).json({ error: "Failed to fetch partner entities" });
  }
});

app.get("/api/partner-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const entity = entityCommissionJson.getPartnerEntityById(db, id);
    if (!entity) return res.status(404).json({ error: "Not found" });
    res.json(entity);
  } catch (error) {
    console.error("Error fetching partner entity:", error);
    res.status(500).json({ error: "Failed to fetch partner entity" });
  }
});

app.put("/api/partner-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updatePartnerEntity(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'entity', 'partner', 'public', updated, payload);
    propagateSubjectFieldSync(db, 'partner', 'public', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating partner entity:", error);
    res.status(500).json({ error: "Failed to update partner entity" });
  }
});

app.post("/api/partner-entities", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const entity = entityCommissionJson.createPartnerEntity(db, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(201).json(entity);
  } catch (error) {
    console.error("Error creating partner entity:", error);
    res.status(500).json({ error: error.message || "Failed to create partner entity" });
  }
});

app.post("/api/partner-entities/:id/approve", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updatePartnerEntity(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error approving partner entity:", error);
    res.status(500).json({ error: "Failed to approve partner entity" });
  }
});

app.post("/api/partner-entities/:id/archive", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updatePartnerEntity(db, id, { status: "archived" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error archiving partner entity:", error);
    res.status(500).json({ error: "Failed to archive partner entity" });
  }
});

app.post("/api/partner-entities/:id/restore", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updatePartnerEntity(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error restoring partner entity:", error);
    res.status(500).json({ error: "Failed to restore partner entity" });
  }
});

app.delete("/api/partner-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const deleted = entityCommissionJson.deletePartnerEntity(db, id);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting partner entity:", error);
    res.status(500).json({ error: "Failed to delete partner entity" });
  }
});

// Create partner entity with commission
app.post("/api/partner-entities/with-commission", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const { entity, commission } = req.body;
    if (!entity) {
      return res.status(400).json({ error: "entity data is required" });
    }
    const normalizedEntity = applyAssignmentPayload(db, entity);
    const normalizedCommission = applyAssignmentPayload(db, commission || {});
    const result = entityCommissionJson.createPartnerWithCommission(db, normalizedEntity, normalizedCommission);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(201).json(result);
  } catch (error) {
    console.error("Error creating partner with commission:", error);
    res.status(500).json({ error: error.message || "Failed to create partner with commission" });
  }
});

// --- PARTNER COMMISSIONS ---

app.get("/api/partner-commissions", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    const migrated = ensureMigrated(db);
    if (migrated) writeDb(db);
    
    const status = req.query.status;
    const filters = status ? { status } : {};
    res.json(entityCommissionJson.getPartnerCommissions(db, filters));
  } catch (error) {
    console.error("Error fetching partner commissions:", error);
    res.status(500).json({ error: "Failed to fetch partner commissions" });
  }
});

app.get("/api/partner-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const commission = entityCommissionJson.getPartnerCommissionById(db, id);
    if (!commission) return res.status(404).json({ error: "Not found" });
    res.json(commission);
  } catch (error) {
    console.error("Error fetching partner commission:", error);
    res.status(500).json({ error: "Failed to fetch partner commission" });
  }
});

app.post("/api/partner-commissions", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    
    const { entity_data, commission_data } = req.body;
    
    // If entity_data is provided, create new entity with commission
    if (entity_data) {
      const normalizedEntity = applyAssignmentPayload(db, entity_data);
      const normalizedCommission = applyAssignmentPayload(db, commission_data || {});
      const result = entityCommissionJson.createPartnerWithCommission(db, normalizedEntity, normalizedCommission);
      if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
      res.status(201).json(result.commission);
    } 
    // Otherwise, add commission to existing entity
    else if (req.body.entity_id) {
      const payload = applyAssignmentPayload(db, req.body);
      const commission = entityCommissionJson.createPartnerCommission(db, req.body.entity_id, payload);
      if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
      res.status(201).json(commission);
    }
    else {
      return res.status(400).json({ error: "Either entity_data or entity_id is required" });
    }
  } catch (error) {
    console.error("Error creating partner commission:", error);
    res.status(500).json({ error: error.message || "Failed to create partner commission" });
  }
});

app.put("/api/partner-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updatePartnerCommission(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'commission', 'partner', 'public', updated, payload);
    propagateDealFieldSync(db, 'public', 'partner', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating partner commission:", error);
    res.status(500).json({ error: "Failed to update partner commission" });
  }
});

app.patch("/api/partner-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updatePartnerCommission(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'commission', 'partner', 'public', updated, payload);
    propagateDealFieldSync(db, 'public', 'partner', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error patching partner commission:", error);
    res.status(500).json({ error: "Failed to update partner commission" });
  }
});

app.delete("/api/partner-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const deleted = entityCommissionJson.deletePartnerCommission(db, id);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting partner commission:", error);
    res.status(500).json({ error: "Failed to delete partner commission" });
  }
});

app.post("/api/partner-commissions/:id/approve", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updatePartnerCommission(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (updated.entity_id) {
      entityCommissionJson.updatePartnerEntity(db, updated.entity_id, { status: "accepted" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error approving partner commission:", error);
    res.status(500).json({ error: "Failed to approve partner commission" });
  }
});

app.post("/api/partner-commissions/:id/archive", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updatePartnerCommission(db, id, { status: "archived" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (shouldArchiveSubjectWithCommission("partner", db.partner_commissions, updated.entity_id)) {
      entityCommissionJson.updatePartnerEntity(db, updated.entity_id, { status: "archived" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error archiving partner commission:", error);
    res.status(500).json({ error: "Failed to archive partner commission" });
  }
});

app.post("/api/partner-commissions/:id/restore", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updatePartnerCommission(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (updated.entity_id) {
      entityCommissionJson.updatePartnerEntity(db, updated.entity_id, { status: "accepted" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error restoring partner commission:", error);
    res.status(500).json({ error: "Failed to restore partner commission" });
  }
});

// --- CLIENT ENTITIES ---

app.get("/api/client-entities", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const filters = req.query.status ? { status: req.query.status } : {};
    res.json(entityCommissionJson.getClientEntities(db, filters));
  } catch (error) {
    console.error("Error fetching client entities:", error);
    res.status(500).json({ error: "Failed to fetch client entities" });
  }
});

app.get("/api/client-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const entity = entityCommissionJson.getClientEntityById(db, id);
    if (!entity) return res.status(404).json({ error: "Not found" });
    res.json(entity);
  } catch (error) {
    console.error("Error fetching client entity:", error);
    res.status(500).json({ error: "Failed to fetch client entity" });
  }
});

app.put("/api/client-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updateClientEntity(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'entity', 'client', 'public', updated, payload);
    propagateSubjectFieldSync(db, 'client', 'public', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating client entity:", error);
    res.status(500).json({ error: "Failed to update client entity" });
  }
});

app.post("/api/client-entities", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const entity = entityCommissionJson.createClientEntity(db, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(201).json(entity);
  } catch (error) {
    console.error("Error creating client entity:", error);
    res.status(500).json({ error: error.message || "Failed to create client entity" });
  }
});

app.post("/api/client-entities/:id/approve", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateClientEntity(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error approving client entity:", error);
    res.status(500).json({ error: "Failed to approve client entity" });
  }
});

app.post("/api/client-entities/:id/archive", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateClientEntity(db, id, { status: "archived" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error archiving client entity:", error);
    res.status(500).json({ error: "Failed to archive client entity" });
  }
});

app.post("/api/client-entities/:id/restore", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateClientEntity(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error restoring client entity:", error);
    res.status(500).json({ error: "Failed to restore client entity" });
  }
});

app.delete("/api/client-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const deleted = entityCommissionJson.deleteClientEntity(db, id);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting client entity:", error);
    res.status(500).json({ error: "Failed to delete client entity" });
  }
});

// Create client entity with commission
app.post("/api/client-entities/with-commission", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const { entity, commission } = req.body;
    if (!entity) {
      return res.status(400).json({ error: "entity data is required" });
    }
    const normalizedEntity = applyAssignmentPayload(db, entity);
    const normalizedCommission = applyAssignmentPayload(db, commission || {});
    const result = entityCommissionJson.createClientWithCommission(db, normalizedEntity, normalizedCommission);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(201).json(result);
  } catch (error) {
    console.error("Error creating client with commission:", error);
    res.status(500).json({ error: error.message || "Failed to create client with commission" });
  }
});

// --- CLIENT COMMISSIONS ---

app.get("/api/client-commissions", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    const migrated = ensureMigrated(db);
    if (migrated) writeDb(db);
    
    const status = req.query.status;
    const filters = status ? { status } : {};
    res.json(entityCommissionJson.getClientCommissions(db, filters));
  } catch (error) {
    console.error("Error fetching client commissions:", error);
    res.status(500).json({ error: "Failed to fetch client commissions" });
  }
});

app.get("/api/client-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const commission = entityCommissionJson.getClientCommissionById(db, id);
    if (!commission) return res.status(404).json({ error: "Not found" });
    res.json(commission);
  } catch (error) {
    console.error("Error fetching client commission:", error);
    res.status(500).json({ error: "Failed to fetch client commission" });
  }
});

app.post("/api/client-commissions", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    
    const { entity_data, commission_data } = req.body;
    
    if (entity_data) {
      const normalizedEntity = applyAssignmentPayload(db, entity_data);
      const normalizedCommission = applyAssignmentPayload(db, commission_data || {});
      const result = entityCommissionJson.createClientWithCommission(db, normalizedEntity, normalizedCommission);
      if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
      res.status(201).json(result.commission);
    } 
    else if (req.body.entity_id) {
      const payload = applyAssignmentPayload(db, req.body);
      const commission = entityCommissionJson.createClientCommission(db, req.body.entity_id, payload);
      if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
      res.status(201).json(commission);
    }
    else {
      return res.status(400).json({ error: "Either entity_data or entity_id is required" });
    }
  } catch (error) {
    console.error("Error creating client commission:", error);
    res.status(500).json({ error: error.message || "Failed to create client commission" });
  }
});

app.put("/api/client-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updateClientCommission(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'commission', 'client', 'public', updated, payload);
    propagateDealFieldSync(db, 'public', 'client', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating client commission:", error);
    res.status(500).json({ error: "Failed to update client commission" });
  }
});

app.patch("/api/client-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updateClientCommission(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'commission', 'client', 'public', updated, payload);
    propagateDealFieldSync(db, 'public', 'client', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error patching client commission:", error);
    res.status(500).json({ error: "Failed to update client commission" });
  }
});

app.delete("/api/client-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const deleted = entityCommissionJson.deleteClientCommission(db, id);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting client commission:", error);
    res.status(500).json({ error: "Failed to delete client commission" });
  }
});

app.post("/api/client-commissions/:id/approve", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateClientCommission(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (updated.entity_id) {
      entityCommissionJson.updateClientEntity(db, updated.entity_id, { status: "accepted" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error approving client commission:", error);
    res.status(500).json({ error: "Failed to approve client commission" });
  }
});

app.post("/api/client-commissions/:id/archive", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateClientCommission(db, id, { status: "archived" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (shouldArchiveSubjectWithCommission("client", db.client_commissions, updated.entity_id)) {
      entityCommissionJson.updateClientEntity(db, updated.entity_id, { status: "archived" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error archiving client commission:", error);
    res.status(500).json({ error: "Failed to archive client commission" });
  }
});

app.post("/api/client-commissions/:id/restore", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateClientCommission(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (updated.entity_id) {
      entityCommissionJson.updateClientEntity(db, updated.entity_id, { status: "accepted" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error restoring client commission:", error);
    res.status(500).json({ error: "Failed to restore client commission" });
  }
});

// --- TIPER ENTITIES ---

app.get("/api/tiper-entities", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const filters = req.query.status ? { status: req.query.status } : {};
    res.json(entityCommissionJson.getTiperEntities(db, filters));
  } catch (error) {
    console.error("Error fetching tiper entities:", error);
    res.status(500).json({ error: "Failed to fetch tiper entities" });
  }
});

app.get("/api/tiper-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const entity = entityCommissionJson.getTiperEntityById(db, id);
    if (!entity) return res.status(404).json({ error: "Not found" });
    res.json(entity);
  } catch (error) {
    console.error("Error fetching tiper entity:", error);
    res.status(500).json({ error: "Failed to fetch tiper entity" });
  }
});

app.put("/api/tiper-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updateTiperEntity(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'entity', 'tiper', 'public', updated, payload);
    propagateSubjectFieldSync(db, 'tiper', 'public', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating tiper entity:", error);
    res.status(500).json({ error: "Failed to update tiper entity" });
  }
});

app.post("/api/tiper-entities", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const entity = entityCommissionJson.createTiperEntity(db, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(201).json(entity);
  } catch (error) {
    console.error("Error creating tiper entity:", error);
    res.status(500).json({ error: error.message || "Failed to create tiper entity" });
  }
});

app.post("/api/tiper-entities/:id/approve", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateTiperEntity(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error approving tiper entity:", error);
    res.status(500).json({ error: "Failed to approve tiper entity" });
  }
});

app.post("/api/tiper-entities/:id/archive", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateTiperEntity(db, id, { status: "archived" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error archiving tiper entity:", error);
    res.status(500).json({ error: "Failed to archive tiper entity" });
  }
});

app.post("/api/tiper-entities/:id/restore", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateTiperEntity(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error restoring tiper entity:", error);
    res.status(500).json({ error: "Failed to restore tiper entity" });
  }
});

app.delete("/api/tiper-entities/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const deleted = entityCommissionJson.deleteTiperEntity(db, id);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting tiper entity:", error);
    res.status(500).json({ error: "Failed to delete tiper entity" });
  }
});

// Create tiper entity with commission
app.post("/api/tiper-entities/with-commission", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    const { entity, commission } = req.body;
    if (!entity) {
      return res.status(400).json({ error: "entity data is required" });
    }
    const normalizedEntity = applyAssignmentPayload(db, entity);
    const normalizedCommission = applyAssignmentPayload(db, commission || {});
    const result = entityCommissionJson.createTiperWithCommission(db, normalizedEntity, normalizedCommission);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(201).json(result);
  } catch (error) {
    console.error("Error creating tiper with commission:", error);
    res.status(500).json({ error: error.message || "Failed to create tiper with commission" });
  }
});

// --- TIPER COMMISSIONS ---

app.get("/api/tiper-commissions", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    const migrated = ensureMigrated(db);
    if (migrated) writeDb(db);
    
    const status = req.query.status;
    const filters = status ? { status } : {};
    res.json(entityCommissionJson.getTiperCommissions(db, filters));
  } catch (error) {
    console.error("Error fetching tiper commissions:", error);
    res.status(500).json({ error: "Failed to fetch tiper commissions" });
  }
});

app.get("/api/tiper-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const commission = entityCommissionJson.getTiperCommissionById(db, id);
    if (!commission) return res.status(404).json({ error: "Not found" });
    res.json(commission);
  } catch (error) {
    console.error("Error fetching tiper commission:", error);
    res.status(500).json({ error: "Failed to fetch tiper commission" });
  }
});

app.post("/api/tiper-commissions", authenticateToken, (req, res) => {
  try {
    const db = readDb();
    ensureMigrated(db);
    
    const { entity_data, commission_data } = req.body;
    
    if (entity_data) {
      const normalizedEntity = applyAssignmentPayload(db, entity_data);
      const normalizedCommission = applyAssignmentPayload(db, commission_data || {});
      const result = entityCommissionJson.createTiperWithCommission(db, normalizedEntity, normalizedCommission);
      if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
      res.status(201).json(result.commission);
    } 
    else if (req.body.entity_id) {
      const payload = applyAssignmentPayload(db, req.body);
      const commission = entityCommissionJson.createTiperCommission(db, req.body.entity_id, payload);
      if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
      res.status(201).json(commission);
    }
    else {
      return res.status(400).json({ error: "Either entity_data or entity_id is required" });
    }
  } catch (error) {
    console.error("Error creating tiper commission:", error);
    res.status(500).json({ error: error.message || "Failed to create tiper commission" });
  }
});

app.put("/api/tiper-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updateTiperCommission(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'commission', 'tiper', 'public', updated, payload);
    propagateDealFieldSync(db, 'public', 'tiper', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error updating tiper commission:", error);
    res.status(500).json({ error: "Failed to update tiper commission" });
  }
});

app.patch("/api/tiper-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const payload = applyAssignmentPayload(db, req.body || {});
    const updated = entityCommissionJson.updateTiperCommission(db, id, payload);
    if (!updated) return res.status(404).json({ error: "Not found" });
    propagateLinkedFieldSync(db, 'commission', 'tiper', 'public', updated, payload);
    propagateDealFieldSync(db, 'public', 'tiper', updated, payload);
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error patching tiper commission:", error);
    res.status(500).json({ error: "Failed to update tiper commission" });
  }
});

app.delete("/api/tiper-commissions/:id", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const deleted = entityCommissionJson.deleteTiperCommission(db, id);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.status(204).end();
  } catch (error) {
    console.error("Error deleting tiper commission:", error);
    res.status(500).json({ error: "Failed to delete tiper commission" });
  }
});

app.post("/api/tiper-commissions/:id/approve", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateTiperCommission(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (updated.entity_id) {
      entityCommissionJson.updateTiperEntity(db, updated.entity_id, { status: "accepted" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error approving tiper commission:", error);
    res.status(500).json({ error: "Failed to approve tiper commission" });
  }
});

app.post("/api/tiper-commissions/:id/archive", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateTiperCommission(db, id, { status: "archived" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (shouldArchiveSubjectWithCommission("tiper", db.tiper_commissions, updated.entity_id)) {
      entityCommissionJson.updateTiperEntity(db, updated.entity_id, { status: "archived" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error archiving tiper commission:", error);
    res.status(500).json({ error: "Failed to archive tiper commission" });
  }
});

app.post("/api/tiper-commissions/:id/restore", authenticateToken, (req, res) => {
  try {
    const id = Number(req.params.id);
    const db = readDb();
    ensureMigrated(db);
    const updated = entityCommissionJson.updateTiperCommission(db, id, { status: "accepted" });
    if (!updated) return res.status(404).json({ error: "Not found" });
    if (updated.entity_id) {
      entityCommissionJson.updateTiperEntity(db, updated.entity_id, { status: "accepted" });
    }
    if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
    res.json(updated);
  } catch (error) {
    console.error("Error restoring tiper commission:", error);
    res.status(500).json({ error: "Failed to restore tiper commission" });
  }
});

const PROJECT_JSON_CONFIG = {
  partner: {
    entityCollection: 'project_partner_entities',
    commissionCollection: 'project_partner_commissions',
    counterKey: 'project_partner',
    entityPrefix: 'PP',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  client: {
    entityCollection: 'project_client_entities',
    commissionCollection: 'project_client_commissions',
    counterKey: 'project_client',
    entityPrefix: 'PK',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'service', 'location', 'region', 'info', 'category', 'budget', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'project_name', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  tiper: {
    entityCollection: 'project_tiper_entities',
    commissionCollection: 'project_tiper_commissions',
    counterKey: 'project_tiper',
    entityPrefix: 'PT',
    entityDefaults: {},
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'linked_entity_type', 'linked_commission_id', 'commission_value', 'is_tipped', 'notes']
  }
};

const GROWTH_JSON_CONFIG = {
  partner: {
    entityCollection: 'growth_partner_entities',
    commissionCollection: 'growth_partner_commissions',
    counterKey: 'growth_partner',
    entityPrefix: 'GP',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  client: {
    entityCollection: 'growth_client_entities',
    commissionCollection: 'growth_client_commissions',
    counterKey: 'growth_client',
    entityPrefix: 'GK',
    entityDefaults: { company_name: 'Nová společnost' },
    entityFields: ['status', 'company_name', 'field', 'service', 'location', 'region', 'info', 'category', 'budget', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'project_name', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'commission_value', 'is_tipped', 'notes']
  },
  tiper: {
    entityCollection: 'growth_tiper_entities',
    commissionCollection: 'growth_tiper_commissions',
    counterKey: 'growth_tiper',
    entityPrefix: 'GT',
    entityDefaults: {},
    entityFields: ['status', 'company_name', 'field', 'location', 'region', 'info', 'category', 'first_name', 'last_name', 'email', 'phone', 'website', 'assigned_to', 'assigned_user_ids', 'field_specialization', 'company_structure', 'region_structure', 'tier', 'location_geo', 'ico'],
    commissionFields: ['status', 'position', 'budget', 'state', 'assigned_to', 'assigned_user_ids', 'field', 'service_position', 'location', 'info', 'category', 'deadline', 'priority', 'phone', 'linked_entity_type', 'linked_commission_id', 'commission_value', 'is_tipped', 'notes']
  }
};

const ensureNamespaceCollections = (store, routeConfig, countersStoreKey) => {
  for (const type of Object.keys(routeConfig)) {
    const config = routeConfig[type];
    if (!Array.isArray(store[config.entityCollection])) store[config.entityCollection] = [];
    if (!Array.isArray(store[config.commissionCollection])) store[config.commissionCollection] = [];
  }
  if (!store[countersStoreKey] || typeof store[countersStoreKey] !== 'object') {
    store[countersStoreKey] = Object.fromEntries(
      Object.values(routeConfig).map((config) => [config.counterKey, 1])
    );
  }
};

const ensureProjectCollections = (store) => ensureNamespaceCollections(store, PROJECT_JSON_CONFIG, 'project_entity_counters');
const ensureGrowthCollections = (store) => ensureNamespaceCollections(store, GROWTH_JSON_CONFIG, 'growth_entity_counters');

const pickDefinedFields = (source = {}, fields = []) => {
  const picked = {};
  for (const field of fields) {
    if (source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
};

const nextCollectionId = (collection) => collection.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;

const nextNamespaceEntityCode = (store, countersStoreKey, counterKey, prefix) => {
  const counters = store[countersStoreKey];
  const current = Number(counters[counterKey] || 1);
  counters[counterKey] = current + 1;
  return `${prefix}${String(current).padStart(3, '0')}`;
};

const nextProjectCommissionCode = (commissions, entityCode) => {
  const nextNumber = commissions.reduce((max, item) => {
    const matchesEntity = item?.entity_code === entityCode
      || (typeof item?.commission_id === 'string' && item.commission_id.startsWith(`${entityCode}-`));

    if (!matchesEntity || typeof item?.commission_id !== 'string') {
      return max;
    }

    const [, rawSuffix] = item.commission_id.split('-');
    const suffix = Number.parseInt(rawSuffix ?? '', 10);
    return Number.isInteger(suffix) ? Math.max(max, suffix) : max;
  }, 0) + 1;

  return `${entityCode}-${String(nextNumber).padStart(3, '0')}`;
};

const buildProjectCommissionResponse = (type, commission, entity) => {
  const payload = {
    ...commission,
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
    payload.entity_service = entity?.service ?? null;
    payload.entity_budget = entity?.budget ?? null;
  }

  return payload;
};

const getNamespaceCommissionRows = (routeConfig, countersStoreKey, ensureFn, type, store, filters = {}) => {
  ensureFn(store);
  const config = routeConfig[type];
  const entities = Array.isArray(store[config.entityCollection]) ? store[config.entityCollection] : [];
  const entityMap = new Map(entities.map((entity) => [Number(entity.id), entity]));
  const commissions = (Array.isArray(store[config.commissionCollection]) ? store[config.commissionCollection] : [])
    .filter((commission) => !filters.status || commission.status === filters.status)
    .map((commission) => buildProjectCommissionResponse(type, commission, entityMap.get(Number(commission.entity_id))))
    .sort((left, right) => String(left.commission_id).localeCompare(String(right.commission_id)));

  return commissions;
};

const getNamespaceCommissionRecord = (routeConfig, countersStoreKey, ensureFn, type, store, id) => {
  ensureFn(store);
  const config = routeConfig[type];
  const commission = (store[config.commissionCollection] || []).find((item) => Number(item.id) === Number(id));
  if (!commission) {
    return null;
  }
  const entity = (store[config.entityCollection] || []).find((item) => Number(item.id) === Number(commission.entity_id)) || null;
  return buildProjectCommissionResponse(type, commission, entity);
};

const createNamespaceEntity = (routeConfig, countersStoreKey, ensureFn, type, store, data = {}, actorUserId) => {
  ensureFn(store);
  const config = routeConfig[type];
  const collection = store[config.entityCollection];
  const now = new Date().toISOString();
  const entity = createAuditedJsonRecord({
    id: nextCollectionId(collection),
    entity_id: nextNamespaceEntityCode(store, countersStoreKey, config.counterKey, config.entityPrefix),
    status: data.status || 'accepted',
    ...config.entityDefaults,
    ...pickDefinedFields(data, config.entityFields.filter((field) => field !== 'status')),
  }, actorUserId, now);
  collection.push(entity);
  return entity;
};

const updateNamespaceEntity = (routeConfig, countersStoreKey, ensureFn, type, store, id, data = {}, actorUserId) => {
  ensureFn(store);
  const config = routeConfig[type];
  const collection = store[config.entityCollection];
  const index = collection.findIndex((item) => Number(item.id) === Number(id));
  if (index === -1) {
    return null;
  }
  const updated = updateAuditedJsonRecord(
    collection[index],
    {
      ...pickDefinedFields(data, config.entityFields),
      id: collection[index].id,
      entity_id: collection[index].entity_id,
    },
    actorUserId
  );
  collection[index] = updated;
  return updated;
};

const deleteNamespaceEntity = (routeConfig, countersStoreKey, ensureFn, type, store, id) => {
  ensureFn(store);
  const config = routeConfig[type];
  const entities = store[config.entityCollection];
  const entityIndex = entities.findIndex((item) => Number(item.id) === Number(id));
  if (entityIndex === -1) {
    return null;
  }
  const [removed] = entities.splice(entityIndex, 1);
  store[config.commissionCollection] = (store[config.commissionCollection] || []).filter((item) => Number(item.entity_id) !== Number(id));
  return removed;
};

const createNamespaceCommission = (routeConfig, countersStoreKey, ensureFn, type, store, entityInternalId, data = {}, actorUserId) => {
  ensureFn(store);
  const config = routeConfig[type];
  const entities = store[config.entityCollection];
  const commissions = store[config.commissionCollection];
  const entity = entities.find((item) => Number(item.id) === Number(entityInternalId));
  if (!entity) {
    throw new Error('Entity not found');
  }

  const now = new Date().toISOString();
  const commission = createAuditedJsonRecord({
    id: nextCollectionId(commissions),
    commission_id: nextProjectCommissionCode(commissions, entity.entity_id),
    entity_id: Number(entityInternalId),
    entity_code: entity.entity_id,
    status: data.status || 'pending',
    ...pickDefinedFields(data, config.commissionFields.filter((field) => field !== 'status')),
  }, actorUserId, now);
  commissions.push(commission);
  return getNamespaceCommissionRecord(routeConfig, countersStoreKey, ensureFn, type, store, commission.id);
};

const updateNamespaceCommission = (routeConfig, countersStoreKey, ensureFn, type, store, id, data = {}, actorUserId) => {
  ensureFn(store);
  const config = routeConfig[type];
  const commissions = store[config.commissionCollection];
  const index = commissions.findIndex((item) => Number(item.id) === Number(id));
  if (index === -1) {
    return null;
  }

  const filteredUpdates = {};
  for (const [key, value] of Object.entries(data)) {
    if (!key.startsWith('entity_') && key !== 'id' && key !== 'commission_id' && key !== 'entity_id' && key !== 'entity_code' && config.commissionFields.includes(key)) {
      filteredUpdates[key] = value;
    }
  }

  commissions[index] = updateAuditedJsonRecord(
    commissions[index],
    {
      ...filteredUpdates,
      id: commissions[index].id,
      commission_id: commissions[index].commission_id,
      entity_id: commissions[index].entity_id,
      entity_code: commissions[index].entity_code,
    },
    actorUserId
  );

  return getNamespaceCommissionRecord(routeConfig, countersStoreKey, ensureFn, type, store, id);
};

const deleteNamespaceCommission = (routeConfig, countersStoreKey, ensureFn, type, store, id) => {
  ensureFn(store);
  const config = routeConfig[type];
  const commissions = store[config.commissionCollection];
  const index = commissions.findIndex((item) => Number(item.id) === Number(id));
  if (index === -1) {
    return null;
  }
  const [removed] = commissions.splice(index, 1);
  return removed;
};

const createNamespaceRoutes = (routeConfig, countersStoreKey, ensureFn, apiPrefix, entityTypes) => {
  for (const type of entityTypes) {
    const config = routeConfig[type];
    const entitiesPath = `/api/${apiPrefix}/${type}-entities`;
    const commissionsPath = `/api/${apiPrefix}/${type}-commissions`;

    app.get(entitiesPath, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        ensureFn(store);
        const records = (store[config.entityCollection] || [])
          .filter((item) => !req.query.status || item.status === req.query.status)
          .sort((left, right) => String(left.entity_id).localeCompare(String(right.entity_id)));
        res.json(records);
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} entities:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} entities` });
      }
    });

    app.get(`${entitiesPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        ensureFn(store);
        const record = (store[config.entityCollection] || []).find((item) => Number(item.id) === Number(req.params.id));
        if (!record) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(record);
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} entity` });
      }
    });

    app.post(entitiesPath, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const payload = applyAssignmentPayload(store, req.body || {});
        const created = createNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, payload, getRequestActorUserId(req));
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.status(201).json(created);
      } catch (error) {
        console.error(`Error creating ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${apiPrefix} ${type} entity` });
      }
    });

    app.put(`${entitiesPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const payload = applyAssignmentPayload(store, req.body || {});
        const updated = updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, payload, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (isLinkableNamespace(apiPrefix)) {
          propagateLinkedFieldSync(store, 'entity', type, apiPrefix, updated, payload);
        }
        propagateSubjectFieldSync(store, type, apiPrefix, updated, payload);
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error updating ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to update ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/approve`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const updated = updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error approving ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to approve ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/archive`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const updated = updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, { status: 'archived' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error archiving ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to archive ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/:id/restore`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const updated = updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error restoring ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to restore ${apiPrefix} ${type} entity` });
      }
    });

    app.delete(`${entitiesPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const deleted = deleteNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id);
        if (!deleted) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.status(204).end();
      } catch (error) {
        console.error(`Error deleting ${apiPrefix} ${type} entity:`, error);
        res.status(500).json({ error: `Failed to delete ${apiPrefix} ${type} entity` });
      }
    });

    app.post(`${entitiesPath}/with-commission`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const { entity, commission } = req.body || {};
        if (!entity) {
          return res.status(400).json({ error: 'entity data is required' });
        }
        const normalizedEntity = applyAssignmentPayload(store, entity);
        const normalizedCommission = applyAssignmentPayload(store, commission || {});
        const createdEntity = createNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, {
          ...normalizedEntity,
          status: normalizedEntity?.status || normalizedCommission?.status || 'accepted'
        }, getRequestActorUserId(req));
        const createdCommission = createNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, createdEntity.id, normalizedCommission, getRequestActorUserId(req));
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.status(201).json({ entity: createdEntity, commission: createdCommission });
      } catch (error) {
        console.error(`Error creating ${apiPrefix} ${type} entity with commission:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${apiPrefix} ${type} entity with commission` });
      }
    });

    app.get(commissionsPath, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const filters = typeof req.query.status === 'string' ? { status: req.query.status } : {};
        res.json(getNamespaceCommissionRows(routeConfig, countersStoreKey, ensureFn, type, store, filters));
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} commissions:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} commissions` });
      }
    });

    app.get(`${commissionsPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const record = getNamespaceCommissionRecord(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id);
        if (!record) {
          return res.status(404).json({ error: 'Not found' });
        }
        res.json(record);
      } catch (error) {
        console.error(`Error fetching ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to fetch ${apiPrefix} ${type} commission` });
      }
    });

    app.post(commissionsPath, authenticateToken, (req, res) => {
      try {
        const store = readDb();

        if (req.body?.entity_data) {
          const normalizedEntity = applyAssignmentPayload(store, req.body.entity_data);
          const normalizedCommission = applyAssignmentPayload(store, req.body.commission_data || {});
          const createdEntity = createNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, {
            ...normalizedEntity,
            status: normalizedEntity?.status || normalizedCommission?.status || 'accepted'
          }, getRequestActorUserId(req));
          const createdCommission = createNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, createdEntity.id, normalizedCommission, getRequestActorUserId(req));
          if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
          return res.status(201).json(createdCommission);
        }

        if (!req.body?.entity_id) {
          return res.status(400).json({ error: 'Either entity_data or entity_id is required' });
        }

        const payload = applyAssignmentPayload(store, req.body);
        const created = createNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.body.entity_id, payload, getRequestActorUserId(req));
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.status(201).json(created);
      } catch (error) {
        console.error(`Error creating ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: error.message || `Failed to create ${apiPrefix} ${type} commission` });
      }
    });

    app.put(`${commissionsPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const payload = applyAssignmentPayload(store, req.body || {});
        const updated = updateNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, payload, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (isLinkableNamespace(apiPrefix)) {
          propagateLinkedFieldSync(store, 'commission', type, apiPrefix, updated, payload);
        }
        propagateDealFieldSync(store, apiPrefix, type, updated, payload);
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error updating ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to update ${apiPrefix} ${type} commission` });
      }
    });

    app.patch(`${commissionsPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const payload = applyAssignmentPayload(store, req.body || {});
        const updated = updateNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, payload, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (isLinkableNamespace(apiPrefix)) {
          propagateLinkedFieldSync(store, 'commission', type, apiPrefix, updated, payload);
        }
        propagateDealFieldSync(store, apiPrefix, type, updated, payload);
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error patching ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to update ${apiPrefix} ${type} commission` });
      }
    });

    app.delete(`${commissionsPath}/:id`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const deleted = deleteNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id);
        if (!deleted) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.status(204).end();
      } catch (error) {
        console.error(`Error deleting ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to delete ${apiPrefix} ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/approve`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const updated = updateNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (updated.entity_id) {
          updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, updated.entity_id, { status: 'accepted' }, getRequestActorUserId(req));
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error approving ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to approve ${apiPrefix} ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/archive`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const updated = updateNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, { status: 'archived' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (shouldArchiveSubjectWithCommission(type, store[config.commissionCollection], updated.entity_id)) {
          updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, updated.entity_id, { status: 'archived' }, getRequestActorUserId(req));
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error archiving ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to archive ${apiPrefix} ${type} commission` });
      }
    });

    app.post(`${commissionsPath}/:id/restore`, authenticateToken, (req, res) => {
      try {
        const store = readDb();
        const updated = updateNamespaceCommission(routeConfig, countersStoreKey, ensureFn, type, store, req.params.id, { status: 'accepted' }, getRequestActorUserId(req));
        if (!updated) {
          return res.status(404).json({ error: 'Not found' });
        }
        if (updated.entity_id) {
          updateNamespaceEntity(routeConfig, countersStoreKey, ensureFn, type, store, updated.entity_id, { status: 'accepted' }, getRequestActorUserId(req));
        }
        if (!writeDb(store)) return res.status(500).json({ error: 'Failed to persist' });
        res.json(updated);
      } catch (error) {
        console.error(`Error restoring ${apiPrefix} ${type} commission:`, error);
        res.status(500).json({ error: `Failed to restore ${apiPrefix} ${type} commission` });
      }
    });
  }
};

createNamespaceRoutes(PROJECT_JSON_CONFIG, 'project_entity_counters', ensureProjectCollections, 'projects', ['partner', 'client', 'tiper']);
createNamespaceRoutes(GROWTH_JSON_CONFIG, 'growth_entity_counters', ensureGrowthCollections, 'growth', ['partner', 'client', 'tiper']);

// =============================================================================
// SECTION LINKING — Veřejné ⇄ Growth Club ⇄ Neveřejné synced groups
// =============================================================================

const capitalize = (type) => type.charAt(0).toUpperCase() + type.slice(1);

const NAMESPACE_JSON_CONFIGS = {
  growth: { config: GROWTH_JSON_CONFIG, counterKey: 'growth_entity_counters', ensure: ensureGrowthCollections },
  projects: { config: PROJECT_JSON_CONFIG, counterKey: 'project_entity_counters', ensure: ensureProjectCollections },
};

const getSectionLinkRows = (db, kind, type, namespace) => {
  const nsConfig = NAMESPACE_JSON_CONFIGS[namespace];
  if (nsConfig) {
    nsConfig.ensure(db);
    const config = nsConfig.config[type];
    return db[kind === 'entity' ? config.entityCollection : config.commissionCollection];
  }
  entityCommissionJson.ensureEntityCommissionCollections(db);
  return db[kind === 'entity' ? `${type}_entities` : `${type}_commissions`];
};

const findSectionLinkRowById = (rows, id) => rows.find((row) => Number(row.id) === Number(id)) || null;
const findSectionLinkRowByLinkId = (rows, linkId) => rows.find((row) => row.link_id === linkId) || null;

const createEntityCounterpart = (db, type, targetNamespace, sourceRow, actorUserId) => {
  const payload = pickCoreFields('entity', type, sourceRow);
  const nsConfig = NAMESPACE_JSON_CONFIGS[targetNamespace];
  if (nsConfig) {
    return createNamespaceEntity(nsConfig.config, nsConfig.counterKey, nsConfig.ensure, type, db, payload, actorUserId);
  }
  return entityCommissionJson[`create${capitalize(type)}Entity`](db, payload);
};

const deleteEntityCounterpart = (db, type, targetNamespace, internalId) => {
  const nsConfig = NAMESPACE_JSON_CONFIGS[targetNamespace];
  if (nsConfig) {
    return deleteNamespaceEntity(nsConfig.config, nsConfig.counterKey, nsConfig.ensure, type, db, internalId);
  }
  return entityCommissionJson[`delete${capitalize(type)}Entity`](db, internalId);
};

const createCommissionCounterpart = (db, type, targetNamespace, targetEntityInternalId, sourceRow, actorUserId, overrides = {}) => {
  const payload = { ...pickCoreFields('commission', type, sourceRow), ...overrides };
  const nsConfig = NAMESPACE_JSON_CONFIGS[targetNamespace];
  if (nsConfig) {
    return createNamespaceCommission(nsConfig.config, nsConfig.counterKey, nsConfig.ensure, type, db, targetEntityInternalId, payload, actorUserId);
  }
  return entityCommissionJson[`create${capitalize(type)}Commission`](db, targetEntityInternalId, payload);
};

const deleteCommissionCounterpart = (db, type, targetNamespace, internalId) => {
  const nsConfig = NAMESPACE_JSON_CONFIGS[targetNamespace];
  if (nsConfig) {
    return deleteNamespaceCommission(nsConfig.config, nsConfig.counterKey, nsConfig.ensure, type, db, internalId);
  }
  return entityCommissionJson[`delete${capitalize(type)}Commission`](db, internalId);
};

// True if some other linkable namespace (besides ownNamespace) still holds a
// row sharing linkId — i.e. the group hasn't shrunk down to this row alone.
const anyCounterpartExists = (db, kind, type, ownNamespace, linkId) => {
  if (!linkId) return false;
  for (const ns of otherNamespaces(ownNamespace)) {
    const rows = getSectionLinkRows(db, kind, type, ns);
    if (findSectionLinkRowByLinkId(rows, linkId)) return true;
  }
  return false;
};

// Propagate core-field changes from a just-updated linked row to every other
// linked counterpart. Status/assignment/ids stay independent per section.
const propagateLinkedFieldSync = (db, kind, type, namespace, updatedRow, incomingPayload) => {
  if (!updatedRow?.link_id) return;
  const coreUpdates = pickCoreFields(kind, type, incomingPayload || {});
  if (Object.keys(coreUpdates).length === 0) return;
  for (const targetNamespace of otherNamespaces(namespace)) {
    const targetRows = getSectionLinkRows(db, kind, type, targetNamespace);
    const counterpart = findSectionLinkRowByLinkId(targetRows, updatedRow.link_id);
    if (!counterpart) continue;
    Object.assign(counterpart, coreUpdates, { updated_at: new Date().toISOString() });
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
const sectionLinkGroup = (db, type, namespace, row) => {
  const members = [{ namespace, row }];
  if (row.link_id) {
    for (const ns of otherNamespaces(namespace)) {
      const twin = findSectionLinkRowByLinkId(getSectionLinkRows(db, 'entity', type, ns), row.link_id);
      if (twin) members.push({ namespace: ns, row: twin });
    }
  }
  return members;
};

// Rows in the target section that look like this subject and are not linked
// with it yet. One that already mirrors a row of a section this subject's
// group also lives in cannot be linked; it is listed with the reason.
app.get('/api/section-link/candidates', authenticateToken, (req, res) => {
  try {
    const { type, namespace, id, targetNamespace } = req.query || {};
    if (!isValidSectionLinkRequest({ kind: 'entity', type, namespace, id }) || !isLinkableNamespace(targetNamespace) || targetNamespace === namespace) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    if (!canLinkAcrossSections(req, namespace, targetNamespace)) {
      return res.status(403).json({ error: 'Insufficient scope permissions' });
    }
    const db = readDb();
    ensureMigrated(db);
    const source = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });
    const sourceNamespaces = sectionLinkGroup(db, type, namespace, source).map((member) => member.namespace);
    if (sourceNamespaces.includes(targetNamespace)) return res.json({ candidates: [] });
    const candidates = findLinkCandidates(source, getSectionLinkRows(db, 'entity', type, targetNamespace))
      .slice(0, 8)
      .map((candidate) => {
        const conflict = groupConflict(
          sourceNamespaces,
          sectionLinkGroup(db, type, targetNamespace, candidate.row).map((member) => member.namespace)
        );
        return toCandidate(candidate, conflict ? `Už je propojený se záznamem v sekci ${namespaceLabel(conflict)}.` : null);
      });
    res.json({ candidates });
  } catch (error) {
    console.error('Error finding section-link candidates:', error);
    res.status(500).json({ error: error.message || 'Failed to find section-link candidates' });
  }
});

app.get('/api/section-link/status', authenticateToken, (req, res) => {
  try {
    const { kind, type, namespace, id } = req.query || {};
    if (!isValidSectionLinkRequest({ kind, type, namespace, id })) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    const db = readDb();
    ensureMigrated(db);
    const sourceRows = getSectionLinkRows(db, kind, type, namespace);
    const source = findSectionLinkRowById(sourceRows, id);
    if (!source) return res.status(404).json({ error: 'Not found' });

    const linkedNamespaces = [];
    if (source.link_id) {
      for (const ns of otherNamespaces(namespace)) {
        const rows = getSectionLinkRows(db, kind, type, ns);
        if (findSectionLinkRowByLinkId(rows, source.link_id)) linkedNamespaces.push(ns);
      }
    }

    res.json({ linkId: source.link_id || null, linkedNamespaces });
  } catch (error) {
    console.error('Error fetching section-link status:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch section-link status' });
  }
});

app.post('/api/section-link/attach', authenticateToken, (req, res) => {
  try {
    const { kind, type, namespace, id, targetNamespace } = req.body || {};
    if (!isValidSectionLinkRequest({ kind, type, namespace, id }) || !isLinkableNamespace(targetNamespace) || targetNamespace === namespace) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    const db = readDb();
    ensureMigrated(db);
    const actorUserId = getRequestActorUserId(req);

    const sourceRows = getSectionLinkRows(db, kind, type, namespace);
    const source = findSectionLinkRowById(sourceRows, id);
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
      const target = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, targetNamespace), targetId);
      if (!target) return res.status(404).json({ error: 'Záznam v cílové sekci neexistuje.' });
      if (source.link_id && source.link_id === target.link_id) {
        return res.json({ linkId: source.link_id, counterpart: target, linkedExisting: true });
      }
      const sourceGroup = sectionLinkGroup(db, type, namespace, source);
      const targetGroup = sectionLinkGroup(db, type, targetNamespace, target);
      const conflict = groupConflict(sourceGroup.map((member) => member.namespace), targetGroup.map((member) => member.namespace));
      if (conflict) {
        return res.status(409).json({ error: `Nelze propojit: jeden ze záznamů už má propojený záznam v sekci ${namespaceLabel(conflict)}.` });
      }
      const linkId = source.link_id || target.link_id || crypto.randomUUID();
      const merged = mergeLinkedCore(type, source, target);
      for (const member of [...sourceGroup, ...targetGroup]) {
        Object.assign(member.row, changedCore(member.row, merged), { link_id: linkId, updated_at: new Date().toISOString() });
      }
      if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
      return res.json({ linkId, counterpart: target, linkedExisting: true });
    }

    if (kind === 'commission') {
      const entityRowsSource = getSectionLinkRows(db, 'entity', type, namespace);
      const parentEntity = findSectionLinkRowById(entityRowsSource, source.entity_id);
      if (!parentEntity) return res.status(400).json({ error: 'Parent entity not found' });

      let targetEntity = parentEntity.link_id
        ? findSectionLinkRowByLinkId(getSectionLinkRows(db, 'entity', type, targetNamespace), parentEntity.link_id)
        : null;

      if (!targetEntity) {
        const parentLinkId = parentEntity.link_id || crypto.randomUUID();
        targetEntity = createEntityCounterpart(db, type, targetNamespace, parentEntity, actorUserId);
        targetEntity.link_id = parentLinkId;
        parentEntity.link_id = parentLinkId;
      }

      const commissionLinkId = source.link_id || crypto.randomUUID();
      // createCommissionCounterpart returns a computed/merged response object,
      // not the raw array element — find the live row to mutate link_id on it.
      const createdCommissionResponse = createCommissionCounterpart(db, type, targetNamespace, targetEntity.id, source, actorUserId);
      const createdCommissionRow = findSectionLinkRowById(
        getSectionLinkRows(db, 'commission', type, targetNamespace),
        createdCommissionResponse.id
      );
      if (createdCommissionRow) createdCommissionRow.link_id = commissionLinkId;
      source.link_id = commissionLinkId;

      if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
      return res.status(201).json({ linkId: commissionLinkId, counterpart: { ...createdCommissionResponse, link_id: commissionLinkId } });
    }

    const linkId = source.link_id || crypto.randomUUID();
    const created = createEntityCounterpart(db, type, targetNamespace, source, actorUserId);
    created.link_id = linkId;
    source.link_id = linkId;

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.status(201).json({ linkId, counterpart: created });
  } catch (error) {
    console.error('Error attaching section link:', error);
    res.status(500).json({ error: error.message || 'Failed to attach section link' });
  }
});

app.post('/api/section-link/detach', authenticateToken, (req, res) => {
  try {
    const { kind, type, namespace, id, targetNamespace } = req.body || {};
    if (!isValidSectionLinkRequest({ kind, type, namespace, id }) || !isLinkableNamespace(targetNamespace) || targetNamespace === namespace) {
      return res.status(400).json({ error: 'Invalid section-link request' });
    }
    const db = readDb();
    ensureMigrated(db);

    const sourceRows = getSectionLinkRows(db, kind, type, namespace);
    const source = findSectionLinkRowById(sourceRows, id);
    if (!source) return res.status(404).json({ error: 'Not found' });
    if (!source.link_id) return res.status(400).json({ error: 'Record is not linked to another section' });

    const targetRows = getSectionLinkRows(db, kind, type, targetNamespace);
    const counterpart = findSectionLinkRowByLinkId(targetRows, source.link_id);

    if (counterpart) {
      if (kind === 'entity') {
        deleteEntityCounterpart(db, type, targetNamespace, counterpart.id);
        const survivingCommissions = getSectionLinkRows(db, 'commission', type, namespace)
          .filter((commission) => Number(commission.entity_id) === Number(source.id) && commission.link_id);
        for (const commission of survivingCommissions) {
          const stillLinked = anyCounterpartExists(db, 'commission', type, namespace, commission.link_id);
          if (!stillLinked) commission.link_id = null;
        }
      } else {
        deleteCommissionCounterpart(db, type, targetNamespace, counterpart.id);
      }
    }

    // Only clear this row's own link_id if the group has shrunk to just this
    // row — if it's still linked to the third section, that pairing stands.
    const stillLinkedElsewhere = anyCounterpartExists(db, kind, type, namespace, source.link_id);
    if (!stillLinkedElsewhere) {
      source.link_id = null;
    }

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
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
const findDealMemberRows = (db, type, dealId) => {
  if (!dealId) return [];
  const members = [];
  for (const ns of DEAL_NAMESPACES) {
    for (const row of getSectionLinkRows(db, 'commission', type, ns)) {
      if (row.deal_id === dealId) members.push({ row, namespace: ns });
    }
  }
  return members;
};

// Is this member the very row the request is acting on?
const isSameCommission = (member, namespace, row) =>
  member.namespace === namespace && Number(member.row.id) === Number(row.id);

const buildDealSlot = (db, type, namespace, commissionRow) => {
  if (!commissionRow) return null;
  const entity = getSectionLinkRows(db, 'entity', type, namespace)
    .find((e) => Number(e.id) === Number(commissionRow.entity_id)) || null;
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
const buildDealStatus = (db, namespace, sourceType, sourceRow) => {
  const dealId = sourceRow.deal_id || null;
  const slots = {};
  for (const type of DEAL_TYPES) {
    let members = findDealMemberRows(db, type, dealId);
    if (type === sourceType) {
      members = [
        { row: sourceRow, namespace },
        ...members.filter((member) => !isSameCommission(member, namespace, sourceRow)),
      ];
    }
    slots[type] = members.map((member) => buildDealSlot(db, type, member.namespace, member.row));
  }
  return { dealId, slots };
};

// How many commissions currently share this dealId, of any type, across all
// sections.
const countDealMembers = (db, dealId) => {
  if (!dealId) return 0;
  return DEAL_TYPES.reduce((count, type) => count + findDealMemberRows(db, type, dealId).length, 0);
};

// Propagate core-field edits from a just-updated commission to every other
// participant of its deal, in whichever section each of them lives. Ids/status/
// assignment stay independent per side, exactly like the cross-section link
// sync. A deal can hold several participants of the source's own type, so that
// type is walked too — skipping only the row the edit came from.
const propagateDealFieldSync = (db, namespace, sourceType, updatedRow, incomingPayload) => {
  if (!updatedRow?.deal_id) return;
  for (const targetType of DEAL_TYPES) {
    const coreUpdates = pickCoreFields('commission', targetType, incomingPayload || {});
    if (Object.keys(coreUpdates).length === 0) continue;
    for (const member of findDealMemberRows(db, targetType, updatedRow.deal_id)) {
      if (targetType === sourceType && isSameCommission(member, namespace, updatedRow)) continue;
      Object.assign(member.row, coreUpdates, { updated_at: new Date().toISOString() });
    }
  }
};

app.get('/api/deal-link/status', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id } = req.query || {};
    if (!isValidDealRequest({ namespace, type, id })) {
      return res.status(400).json({ error: 'Invalid deal-link request' });
    }
    const db = readDb();
    ensureMigrated(db);
    const source = findSectionLinkRowById(getSectionLinkRows(db, 'commission', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });
    res.json(buildDealStatus(db, namespace, type, source));
  } catch (error) {
    console.error('Error fetching deal-link status:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch deal-link status' });
  }
});

app.post('/api/deal-link/attach', authenticateToken, (req, res) => {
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
    const db = readDb();
    ensureMigrated(db);
    const actorUserId = getRequestActorUserId(req);

    const source = findSectionLinkRowById(getSectionLinkRows(db, 'commission', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });

    // The counterparty subject lives in its own section, which need not be the
    // source's — that's what makes cross-section deals possible.
    const targetEntity = findSectionLinkRowById(getSectionLinkRows(db, 'entity', targetType, targetNamespace), targetEntityId);
    if (!targetEntity) return res.status(400).json({ error: 'Target subject not found' });

    const dealId = source.deal_id || crypto.randomUUID();
    source.deal_id = dealId;

    // A deal takes any number of participants per type, but each subject joins
    // it once — picking one that is already on the deal is a no-op rather than
    // a second identical mirror commission under it. That also covers picking
    // the source commission's own subject.
    const alreadyOnDeal = findDealMemberRows(db, targetType, dealId).some(
      (member) => member.namespace === targetNamespace && Number(member.row.entity_id) === Number(targetEntity.id)
    );
    if (alreadyOnDeal) {
      if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
      return res.json(buildDealStatus(db, namespace, type, source));
    }

    // The mirror is created under the target subject, so it lands in the target
    // subject's section. It starts in the same approval state as the commission
    // it was created from — without this it would default to "pending" and land
    // in the counterparty's "Ke schválení" tab, so linking an active commission
    // looked like it had added nothing at all to the other side's Zakázky grid.
    const createdResponse = createCommissionCounterpart(db, targetType, targetNamespace, targetEntity.id, source, actorUserId, {
      status: source.status || 'accepted',
    });
    const createdRow = findSectionLinkRowById(getSectionLinkRows(db, 'commission', targetType, targetNamespace), createdResponse.id);
    if (createdRow) createdRow.deal_id = dealId;

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.status(201).json(buildDealStatus(db, namespace, type, source));
  } catch (error) {
    console.error('Error attaching deal link:', error);
    res.status(500).json({ error: error.message || 'Failed to attach deal link' });
  }
});

app.post('/api/deal-link/detach', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id, targetType, targetCommissionId, targetNamespace } = req.body || {};
    if (!isValidDealRequest({ namespace, type, id }) || !isDealType(targetType)) {
      return res.status(400).json({ error: 'Invalid deal-link request' });
    }
    const db = readDb();
    ensureMigrated(db);

    const source = findSectionLinkRowById(getSectionLinkRows(db, 'commission', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });

    const dealId = source.deal_id;
    if (dealId) {
      // A type can hold several participants now, so the one being dropped is
      // named by its commission id. The commission the panel is open on is
      // never a candidate — it leaves a deal by dropping the others.
      const candidates = findDealMemberRows(db, targetType, dealId).filter(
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
        deleteCommissionCounterpart(db, targetType, member.namespace, member.row.id);
      }

      // If the deal has shrunk to a single commission, drop the grouping.
      if (countDealMembers(db, dealId) < MIN_DEAL_MEMBERS) {
        for (const t of DEAL_TYPES) {
          for (const remaining of findDealMemberRows(db, t, dealId)) remaining.row.deal_id = null;
        }
      }
    }

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.json(buildDealStatus(db, namespace, type, source));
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

const findSubjectEntitiesBySubjectId = (db, type, namespace, subjectId) =>
  getSectionLinkRows(db, 'entity', type, namespace).filter((row) => row.subject_id === subjectId);

/**
 * Every entity row that is the same real subject as `startRow`: the transitive
 * closure over `subject_id` (the same subject in another role) and `link_id`
 * (the same row mirrored into another section).
 */
const collectSubjectIdentities = (db, type, namespace, startRow) => {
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
          for (const row of findSubjectEntitiesBySubjectId(db, role, ns, current.row.subject_id)) {
            queue.push({ type: role, namespace: ns, row });
          }
        }
      }
    }

    if (current.row.link_id) {
      for (const ns of otherNamespaces(current.namespace)) {
        const twin = findSectionLinkRowByLinkId(getSectionLinkRows(db, 'entity', current.type, ns), current.row.link_id);
        if (twin) queue.push({ type: current.type, namespace: ns, row: twin });
      }
    }
  }

  return [...found.values()];
};

/**
 * The row together with its cross-section mirrors. Those are the same record,
 * not separate identities, so they join and leave a subject group as one.
 */
const collectSubjectLinkTwins = (db, type, namespace, row) => {
  const twins = [{ type, namespace, row }];
  if (!row.link_id) return twins;
  for (const ns of otherNamespaces(namespace)) {
    const twin = findSectionLinkRowByLinkId(getSectionLinkRows(db, 'entity', type, ns), row.link_id);
    if (twin) twins.push({ type, namespace: ns, row: twin });
  }
  return twins;
};

/**
 * Push a subject's shared contact/location fields (SUBJECT_SHARED_FIELDS)
 * from a just-updated role record onto every OTHER record of the same
 * subject — every other role, and each role's own cross-section mirrors.
 * The cross-ROLE twin of propagateLinkedFieldSync, which only syncs within
 * one role across sections; Obor/Zaměření are excluded here so each role
 * keeps its own.
 */
const propagateSubjectFieldSync = (db, type, namespace, updatedRow, incomingPayload) => {
  try {
    const sharedUpdates = pickSubjectSharedFields(incomingPayload || {});
    if (Object.keys(sharedUpdates).length === 0) return;
    const selfKey = subjectIdentityKey(type, namespace, updatedRow.id);
    for (const identity of collectSubjectIdentities(db, type, namespace, updatedRow)) {
      if (subjectIdentityKey(identity.type, identity.namespace, identity.row.id) === selfKey) continue;
      Object.assign(identity.row, sharedUpdates, { updated_at: new Date().toISOString() });
    }
  } catch (error) {
    console.error('Error propagating subject field sync:', error);
  }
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
const buildSubjectStatus = (db, namespace, type, sourceRow, status) => {
  const identities = collectSubjectIdentities(db, type, namespace, sourceRow);
  const selfKey = subjectIdentityKey(type, namespace, sourceRow.id);
  const roles = {};

  for (const role of SUBJECT_ROLES) {
    const roleIdentities = identities.filter((identity) => identity.type === role);
    const commissions = [];

    for (const identity of roleIdentities) {
      for (const row of getSectionLinkRows(db, 'commission', role, identity.namespace)) {
        if (Number(row.entity_id) !== Number(identity.row.id)) continue;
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
const createSubjectRoleRecord = (db, type, namespace, sourceRow, targetType, targetNamespace, actorUserId) => {
  const copySource = {
    ...sourceRow,
    field: null,
    field_specialization: null,
    company_structure: companyStructureWithoutFields(sourceRow.company_structure),
  };
  const created = createEntityCounterpart(db, targetType, targetNamespace, copySource, actorUserId);
  const createdRow = findSectionLinkRowById(getSectionLinkRows(db, 'entity', targetType, targetNamespace), created.id);
  if (!createdRow) return null;

  const subjectId = sourceRow.subject_id || crypto.randomUUID();
  createdRow.subject_id = subjectId;
  // A brand-new role record is its own row, never a section mirror of the source.
  createdRow.link_id = null;
  for (const identity of collectSubjectIdentities(db, type, namespace, sourceRow)) {
    identity.row.subject_id = subjectId;
  }
  return createdRow;
};

/**
 * The subject's record in `targetType`: the one named by `targetEntityId`, else
 * whichever the identity group already holds (preferring the source's own
 * section), else a fresh one created and linked on the spot.
 */
const resolveSubjectRoleRecord = (db, type, namespace, sourceRow, targetType, targetNamespace, targetEntityId, actorUserId) => {
  if (targetEntityId !== undefined && targetEntityId !== null && targetEntityId !== '') {
    const row = findSectionLinkRowById(getSectionLinkRows(db, 'entity', targetType, targetNamespace), targetEntityId);
    return row ? { row, namespace: targetNamespace } : null;
  }

  const candidates = collectSubjectIdentities(db, type, namespace, sourceRow)
    .filter((identity) => identity.type === targetType);
  const preferred = candidates.find((identity) => identity.namespace === targetNamespace)
    ?? candidates.find((identity) => identity.namespace === namespace)
    ?? candidates[0];
  // The section comes back with the record. An identity may live in a section
  // the caller never asked about — a Growth Club partner bound to a Veřejné
  // client — and filing its commission in the requested section instead would
  // hang the row off an internal id belonging to a different table, i.e. some
  // unrelated subject that happens to share the number.
  if (preferred) return { row: preferred.row, namespace: preferred.namespace };

  const created = createSubjectRoleRecord(db, type, namespace, sourceRow, targetType, targetNamespace, actorUserId);
  return created ? { row: created, namespace: targetNamespace } : null;
};

app.get('/api/subject-link/status', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id, status } = req.query || {};
    if (!isValidSubjectRequest({ namespace, type, id })) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const db = readDb();
    ensureMigrated(db);
    const source = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });
    res.json(buildSubjectStatus(db, namespace, type, source, status || null));
  } catch (error) {
    console.error('Error fetching subject-link status:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch subject-link status' });
  }
});

app.post('/api/subject-link/attach', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id, targetType, targetNamespace, targetEntityId, status } = req.body || {};
    if (!isValidSubjectRequest({ namespace, type, id }) || !isSubjectRole(targetType) || !isLinkableNamespace(targetNamespace)) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    if (targetEntityId === undefined || targetEntityId === null || targetEntityId === '') {
      return res.status(400).json({ error: 'targetEntityId is required' });
    }
    const db = readDb();
    ensureMigrated(db);

    const source = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });
    const target = findSectionLinkRowById(getSectionLinkRows(db, 'entity', targetType, targetNamespace), targetEntityId);
    if (!target) return res.status(400).json({ error: 'Target subject not found' });

    // Either side may already carry an identity of its own, and each drags its
    // cross-section mirrors along, so the two groups merge under one id.
    const group = [
      ...collectSubjectIdentities(db, type, namespace, source),
      ...collectSubjectIdentities(db, targetType, targetNamespace, target),
    ];
    const subjectId = source.subject_id || target.subject_id || crypto.randomUUID();
    for (const identity of group) identity.row.subject_id = subjectId;

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.status(201).json(buildSubjectStatus(db, namespace, type, source, status || null));
  } catch (error) {
    console.error('Error attaching subject link:', error);
    res.status(500).json({ error: error.message || 'Failed to attach subject link' });
  }
});

// Create the subject's record in another role and link it in one step — the
// "Vytvořit" button on an empty role table.
app.post('/api/subject-link/create', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id, targetType, targetNamespace, status } = req.body || {};
    const resolvedTargetNamespace = targetNamespace || namespace;
    if (!isValidSubjectRequest({ namespace, type, id }) || !isSubjectRole(targetType) || !isLinkableNamespace(resolvedTargetNamespace)) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const db = readDb();
    ensureMigrated(db);
    const actorUserId = getRequestActorUserId(req);

    const source = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });

    const created = createSubjectRoleRecord(db, type, namespace, source, targetType, resolvedTargetNamespace, actorUserId);
    if (!created) return res.status(500).json({ error: 'Failed to create subject record' });

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.status(201).json(buildSubjectStatus(db, namespace, type, source, status || null));
  } catch (error) {
    console.error('Error creating subject role record:', error);
    res.status(500).json({ error: error.message || 'Failed to create subject record' });
  }
});

// Push this record's shared contact/location fields (SUBJECT_SHARED_FIELDS)
// onto every other role/section record of the same subject — the manual
// "push now" companion to the automatic sync every edit already triggers.
// Obor/Zaměření never move through here, same as the automatic sync.
app.post('/api/subject-link/sync', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id, status } = req.body || {};
    if (!isValidSubjectRequest({ namespace, type, id })) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const db = readDb();
    ensureMigrated(db);

    const source = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });

    propagateSubjectFieldSync(db, type, namespace, source, source);
    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.json(buildSubjectStatus(db, namespace, type, source, status || null));
  } catch (error) {
    console.error('Error syncing subject fields:', error);
    res.status(500).json({ error: error.message || 'Failed to sync subject fields' });
  }
});

app.post('/api/subject-link/detach', authenticateToken, (req, res) => {
  try {
    const { namespace, type, id, targetType, targetNamespace, targetEntityId, status } = req.body || {};
    if (!isValidSubjectRequest({ namespace, type, id }) || !isSubjectRole(targetType) || !isLinkableNamespace(targetNamespace)) {
      return res.status(400).json({ error: 'Invalid subject-link request' });
    }
    const db = readDb();
    ensureMigrated(db);

    const source = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!source) return res.status(404).json({ error: 'Not found' });
    const target = findSectionLinkRowById(getSectionLinkRows(db, 'entity', targetType, targetNamespace), targetEntityId);
    if (!target) return res.status(400).json({ error: 'Target subject not found' });
    if (targetType === type && targetNamespace === namespace && Number(target.id) === Number(source.id)) {
      return res.status(400).json({ error: 'A subject cannot be unlinked from itself' });
    }

    for (const twin of collectSubjectLinkTwins(db, targetType, targetNamespace, target)) {
      twin.row.subject_id = null;
    }

    // One record left is not a group any more.
    const remaining = collectSubjectIdentities(db, type, namespace, source);
    if (remaining.filter((identity) => identity.row.subject_id).length < MIN_SUBJECT_IDENTITIES) {
      for (const identity of remaining) identity.row.subject_id = null;
    }

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.json(buildSubjectStatus(db, namespace, type, source, status || null));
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
app.post('/api/subject-link/move-commission', authenticateToken, (req, res) => {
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
    const db = readDb();
    ensureMigrated(db);
    const actorUserId = getRequestActorUserId(req);

    const subject = findSectionLinkRowById(getSectionLinkRows(db, 'entity', type, namespace), id);
    if (!subject) return res.status(404).json({ error: 'Not found' });
    const commission = findSectionLinkRowById(getSectionLinkRows(db, 'commission', sourceType, sourceNamespace), commissionId);
    if (!commission) return res.status(404).json({ error: 'Commission not found' });

    // Only the subject's own commissions may be moved through its panel.
    const identities = collectSubjectIdentities(db, type, namespace, subject);
    const holder = identities.find((identity) => identity.type === sourceType
      && identity.namespace === sourceNamespace
      && Number(identity.row.id) === Number(commission.entity_id));
    if (!holder) return res.status(400).json({ error: 'Commission does not belong to this subject' });

    const target = resolveSubjectRoleRecord(
      db, type, namespace, subject, targetType, resolvedTargetNamespace, targetEntityId, actorUserId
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

    const created = createCommissionCounterpart(db, targetType, targetEntityNamespace, targetEntity.id, commission, actorUserId, {
      status: commission.status || 'accepted',
      state: commission.state ?? null,
      assigned_to: commission.assigned_to ?? null,
      assigned_user_ids: commission.assigned_user_ids ?? [],
    });
    const createdRow = findSectionLinkRowById(getSectionLinkRows(db, 'commission', targetType, targetEntityNamespace), created.id);
    if (createdRow) {
      // The deal survives the move — the job is the same, only the hat changed.
      // Its cross-section mirroring does not: those mirrors belonged to the row
      // that is about to be deleted.
      createdRow.deal_id = commission.deal_id ?? null;
      createdRow.link_id = null;
    }

    deleteCommissionCounterpart(db, sourceType, sourceNamespace, commission.id);

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });
    res.status(201).json({
      moved: {
        type: targetType,
        namespace: targetEntityNamespace,
        namespaceLabel: subjectNamespaceLabel(targetEntityNamespace),
        commissionInternalId: createdRow ? createdRow.id : created.id,
        commissionId: createdRow ? createdRow.commission_id : created.commission_id,
        entityInternalId: targetEntity.id,
        entityCode: targetEntity.entity_id,
        status: createdRow ? createdRow.status : commission.status,
      },
      subject: buildSubjectStatus(db, namespace, type, subject, status || null),
    });
  } catch (error) {
    console.error('Error moving commission between subject roles:', error);
    res.status(500).json({ error: error.message || 'Failed to move commission' });
  }
});

app.post('/public-submissions/:type', (req, res) => {
  try {
    const type = resolvePublicSubmissionType(req.params.type);
    if (!type) {
      return res.status(404).json({ error: 'Unknown submission type' });
    }

    const Type = type.charAt(0).toUpperCase() + type.slice(1);
    const db = readDb();
    ensureMigrated(db);

    const entity = req.body?.entity;
    const commissions = getPublicSubmissionCommissions(req.body);
    if (!entity || typeof entity !== 'object') {
      return res.status(400).json({ error: 'entity data is required' });
    }

    const createEntity = entityCommissionJson[`create${Type}Entity`];
    const createCommission = entityCommissionJson[`create${Type}Commission`];

    const createdEntity = createEntity(db, { ...entity, status: 'pending' });
    const createdCommissions = commissions.map((commission) => {
      return createCommission(db, createdEntity.id, { ...commission, status: 'pending' });
    });

    const result = {
      entity: createdEntity,
      commissions: createdCommissions,
      commission: createdCommissions[0] || null
    };

    if (!writeDb(db)) return res.status(500).json({ error: 'Failed to persist' });

    const notificationUsers = Array.isArray(db.users) ? db.users : [];

    void notifyPublicSubmission({
      type,
      entity: result.entity,
      commissions: result.commissions,
      users: notificationUsers,
    });

    return res.status(201).json({
      entity: result.entity,
      commission: result.commission,
      commissions: result.commissions,
      entityId: result.entity?.entity_id || null,
      commissionId: result.commission?.commission_id || null,
      commissionIds: result.commissions.map((item) => item?.commission_id).filter(Boolean)
    });
  } catch (error) {
    console.error('Error creating public submission:', error);
    res.status(500).json({ error: error.message || 'Failed to create public submission' });
  }
});

// =============================================================================
// END OF ENTITY-COMMISSION API ENDPOINTS
// =============================================================================

// CRUD for future functions roadmap
app.get("/future-functions", authenticateToken, requireRole('admin', 'manager'), (req, res) => {
  const db = readDb();
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  let records = db.futureFunctions ?? [];

  if (status) {
    records = records.filter((record) => record.status === status);
  }

  res.json(records);
});

app.post("/future-functions", authenticateToken, requireRole('admin', 'manager'), (req, res) => {
  const db = readDb();
  const body = isPlainObject(req.body) ? req.body : {};
  const payload = { ...FUTURE_FUNCTION_DEFAULTS, ...pickFutureFunctionFields(body) };
  const futureFunctions = Array.isArray(db.futureFunctions) ? db.futureFunctions : [];
  const now = new Date().toISOString();
  const maxId = futureFunctions.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
  const entry = createAuditedJsonRecord(
    { id: maxId + 1, ...payload },
    getRequestActorUserId(req),
    typeof body.created_at === "string" && body.created_at ? body.created_at : now
  );
  db.futureFunctions = futureFunctions;
  db.futureFunctions.push(entry);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(entry);
});

app.put("/future-functions/:id", authenticateToken, requireRole('admin', 'manager'), (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.futureFunctions.findIndex((record) => record.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  const updated = updateAuditedJsonRecord(
    db.futureFunctions[idx],
    {
      ...FUTURE_FUNCTION_DEFAULTS,
      ...db.futureFunctions[idx],
      ...pickFutureFunctionFields(req.body),
      id,
    },
    getRequestActorUserId(req)
  );
  db.futureFunctions[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(updated);
});

app.patch("/future-functions/:id", authenticateToken, requireRole('admin', 'manager'), (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const idx = db.futureFunctions.findIndex((record) => record.id === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  db.futureFunctions[idx] = updateAuditedJsonRecord(db.futureFunctions[idx], { ...pickFutureFunctionFields(req.body), id }, getRequestActorUserId(req));
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(db.futureFunctions[idx]);
});

app.delete("/future-functions/:id", authenticateToken, requireRole('admin', 'manager'), (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  const before = db.futureFunctions.length;
  db.futureFunctions = db.futureFunctions.filter((record) => record.id !== id);
  if (db.futureFunctions.length === before) return res.status(404).json({ error: "Not found" });
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

// =============================================================================
// CALENDAR EVENTS CRUD
// =============================================================================

app.get("/api/calendar-events", authenticateToken, (req, res) => {
  const db = readDb();
  const { start, end } = req.query;
  const userId = req.user.id;
  // Filter to only this user's events
  let events = (db.calendarEvents ?? []).filter((ev) => ev.userId === userId);
  // Optional date range filtering
  if (start && end) {
    events = events.filter((ev) => {
      const evStart = ev.start || ev.date;
      const evEnd = ev.end || evStart;
      return evEnd >= start && evStart <= end;
    });
  }
  res.json(events);
});

app.post("/api/calendar-events", authenticateToken, (req, res) => {
  const db = readDb();
  if (!Array.isArray(db.calendarEvents)) db.calendarEvents = [];
  const body = isPlainObject(req.body) ? req.body : {};
  const maxId = db.calendarEvents.reduce((max, ev) => Math.max(max, Number(ev.id) || 0), 0);
  const event = {
    id: maxId + 1,
    userId: req.user.id,
    title: body.title || "Untitled",
    start: body.start || null,
    end: body.end || null,
    allDay: body.allDay ?? false,
    color: body.color || null,
    description: body.description || "",
    rrule: body.rrule || null,
    duration: body.duration || null,
    extendedProps: body.extendedProps || {},
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  db.calendarEvents.push(event);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(201).json(event);
});

app.put("/api/calendar-events/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  if (!Array.isArray(db.calendarEvents)) db.calendarEvents = [];
  const idx = db.calendarEvents.findIndex((ev) => Number(ev.id) === id);
  if (idx === -1) return res.status(404).json({ error: "Not found" });
  if (db.calendarEvents[idx].userId !== req.user.id) return res.status(403).json({ error: "Forbidden" });
  const body = isPlainObject(req.body) ? req.body : {};
  // Prevent userId from being overwritten
  const updated = { ...db.calendarEvents[idx], ...body, id, userId: req.user.id, updated_at: new Date().toISOString() };
  db.calendarEvents[idx] = updated;
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.json(updated);
});

app.delete("/api/calendar-events/:id", authenticateToken, (req, res) => {
  const id = Number(req.params.id);
  const db = readDb();
  if (!Array.isArray(db.calendarEvents)) db.calendarEvents = [];
  const event = db.calendarEvents.find((ev) => Number(ev.id) === id);
  if (!event) return res.status(404).json({ error: "Not found" });
  if (event.userId !== req.user.id) return res.status(403).json({ error: "Forbidden" });
  db.calendarEvents = db.calendarEvents.filter((ev) => Number(ev.id) !== id);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to persist" });
  res.status(204).end();
});

// ============================================
// AI CHATBOT ENDPOINT
// ============================================

app.post("/api/chat", authenticateToken, async (req, res) => {
  console.log("/api/chat hit at", new Date().toISOString());
  console.log("API key set:", !!process.env.OPENAI_API_KEY);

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
    console.log("Final response message length:", message.length, "chars");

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
    console.error("OpenAI API Error:", JSON.stringify(errPayload, null, 2));
    res.status(Number.isInteger(status) ? status : 500).json(errPayload);
  }
});

// ============================================
// AI CHATBOT STREAMING ENDPOINT
// ============================================

app.post("/api/chat/stream", authenticateToken, async (req, res) => {
  console.log("/api/chat/stream hit at", new Date().toISOString());
  
  // Set headers for SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  
  try {
    const { messages, model = "gpt-4o-mini", responseStyle = "concise", useWebSearch = false, maxTokens = 8000 } = req.body ?? {};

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

    // Build system instruction
    let styleInstruction = "";
    if (responseStyle === "concise") {
      styleInstruction = "Keep answers concise and helpful. Be brief but accurate.";
    } else {
      styleInstruction = "Provide detailed, comprehensive answers. Explain concepts thoroughly with examples when relevant.";
    }

    // Get current date for context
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
        styleInstruction,
    };

    const messagesWithSystem = Array.isArray(messages)
      ? [systemMessage, ...messages]
      : [systemMessage];

    // API parameters
    const apiParams = {
      model,
      messages: messagesWithSystem,
      stream: true, // Enable streaming
      stream_options: { include_usage: true },
    };

    // Add web search tool if enabled
    if (useWebSearch) {
      apiParams.tools = [webSearchTool];
      apiParams.tool_choice = "auto";
    }

    const isRestrictedModel = model.startsWith('o1') || 
                             model.startsWith('o3') || 
                             model.toLowerCase().includes('gpt-5');
    
    if (isRestrictedModel) {
      apiParams.max_completion_tokens = Math.min(maxTokens, 4000);
      // Reasoning models don't support function calling yet
      delete apiParams.tools;
      delete apiParams.tool_choice;
    } else {
      apiParams.temperature = 0.7;
      apiParams.max_tokens = maxTokens;
    }

    console.log("Starting stream with model:", model, "useWebSearch:", useWebSearch);
    const stream = await openai.chat.completions.create(apiParams);

    let fullContent = '';
    let totalTokens = { prompt: 0, completion: 0, total: 0 };
    let toolCalls = [];
    let currentToolCall = null;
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
      
      // Handle text content
      const content = delta?.content || '';
      if (content) {
        fullContent += content;
        res.write(`data: ${JSON.stringify({ type: 'content', content })}\n\n`);
      }

      // Handle tool calls (function calling)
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
            } else {
              // Append to existing tool call
              if (toolCallDelta.function?.arguments) {
                toolCalls[toolCallDelta.index].function.arguments += toolCallDelta.function.arguments;
              }
            }
          }
        }
      }

      // Check for completion
      if (chunk.choices[0]?.finish_reason) {
        const finishReason = chunk.choices[0].finish_reason;
        
        // Handle function calling
        if (finishReason === 'tool_calls' && toolCalls.length > 0) {
          console.log("Function call detected in stream:", toolCalls);
          
          // Notify client that we're executing a function
          res.write(`data: ${JSON.stringify({ type: 'function_call', message: 'Searching the web...' })}\n\n`);
          
          // Add assistant message with tool calls
          messagesWithSystem.push({
            role: 'assistant',
            content: null,
            tool_calls: toolCalls
          });
          
          // Execute tool calls
          for (const toolCall of toolCalls) {
            if (toolCall.function.name === 'web_search') {
              try {
                const args = JSON.parse(toolCall.function.arguments);
                console.log("Executing web search:", args.query);
                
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
                  content: `Search results for "${args.query}":\n\n${resultsText}`,
                });
              } catch (error) {
                console.error("Web search error:", error);
                messagesWithSystem.push({
                  role: "tool",
                  tool_call_id: toolCall.id,
                  content: `Error performing web search: ${error.message}`,
                });
              }
            }
          }
          
          // Make follow-up streaming request with function results
          const followUpParams = {
            model,
            messages: messagesWithSystem,
            stream: true,
            stream_options: { include_usage: true },
          };
          
          if (!isRestrictedModel) {
            followUpParams.temperature = 0.7;
            followUpParams.max_tokens = maxTokens || 8000;
          } else {
            followUpParams.max_completion_tokens = maxTokens || 4000;
          }
          
          console.log("Making follow-up stream with function results");
          const followUpStream = await openai.chat.completions.create(followUpParams);
          
          fullContent = ''; // Reset for follow-up response
          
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
                  total: followUpChunk.usage.total_tokens || 0,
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
          // Normal completion without function calls
          if (chunk.usage) {
            totalTokens = {
              prompt: chunk.usage.prompt_tokens || 0,
              completion: chunk.usage.completion_tokens || 0,
              total: chunk.usage.total_tokens || 0,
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
// CONVERSATION MANAGEMENT ENDPOINTS
// ============================================

// Get all conversations
app.get("/api/conversations", authenticateToken, (req, res) => {
  const db = readDb();
  const conversations = db.conversations || [];
  res.json(conversations);
});

// Get single conversation
app.get("/api/conversations/:id", authenticateToken, (req, res) => {
  const db = readDb();
  const conversation = db.conversations?.find(c => c.id === req.params.id);
  if (!conversation) {
    return res.status(404).json({ error: "Conversation not found" });
  }
  res.json(conversation);
});

// Create new conversation
app.post("/api/conversations", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.conversations) db.conversations = [];
  
  const conversation = {
    id: `conv_${Date.now()}`,
    title: req.body.title || "New Conversation",
    messages: req.body.messages || [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  
  db.conversations.push(conversation);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  res.json(conversation);
});

// Update conversation
app.put("/api/conversations/:id", authenticateToken, (req, res) => {
  const db = readDb();
  const index = db.conversations?.findIndex(c => c.id === req.params.id);
  
  if (index === -1 || index === undefined) {
    return res.status(404).json({ error: "Conversation not found" });
  }
  
  db.conversations[index] = {
    ...db.conversations[index],
    ...req.body,
    updatedAt: new Date().toISOString(),
  };
  
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  res.json(db.conversations[index]);
});

// Delete conversation
app.delete("/api/conversations/:id", authenticateToken, (req, res) => {
  const db = readDb();
  const index = db.conversations?.findIndex(c => c.id === req.params.id);
  
  if (index === -1 || index === undefined) {
    return res.status(404).json({ error: "Conversation not found" });
  }
  
  db.conversations.splice(index, 1);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to delete" });
  res.status(204).end();
});

// ============================================
// TEAM CHAT ENDPOINTS
// ============================================

// Get all chat rooms
app.get("/api/chat-rooms", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.chatRooms) db.chatRooms = [];
  if (!db.chatMessages) db.chatMessages = [];
  if (!db.chatReadStatus) db.chatReadStatus = {};
  
  const userId = req.user.id;
  
  // Calculate unread counts for each room
  const roomsWithUnread = db.chatRooms.map(room => {
    const lastRead = db.chatReadStatus[`${userId}_${room.id}`] || '1970-01-01T00:00:00.000Z';
    const unreadCount = db.chatMessages.filter(m => 
      m.roomId === room.id && 
      m.userId !== userId &&
      new Date(m.createdAt) > new Date(lastRead)
    ).length;
    
    return { ...room, unreadCount };
  });
  
  res.json(roomsWithUnread);
});

// Create a new chat room
app.post("/api/chat-rooms", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.chatRooms) db.chatRooms = [];
  
  const { name, description } = req.body;
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: "Room name is required" });
  }
  
  const room = {
    id: `room_${Date.now()}`,
    name: name.trim(),
    description: description?.trim() || "",
    createdBy: req.user.username,
    createdAt: new Date().toISOString(),
    members: [req.user.username] // Creator is automatically a member
  };
  
  db.chatRooms.push(room);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  res.status(201).json(room);
});

// Get messages for a room (and mark as read)
app.get("/api/chat-rooms/:roomId/messages", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.chatMessages) db.chatMessages = [];
  if (!db.chatReadStatus) db.chatReadStatus = {};
  
  const roomId = req.params.roomId;
  const userId = req.user.id;
  
  // Mark room as read for this user
  db.chatReadStatus[`${userId}_${roomId}`] = new Date().toISOString();
  writeDb(db);
  
  const messages = db.chatMessages
    .filter(m => m.roomId === roomId)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    .map(m => ({ ...m, reactions: m.reactions || {} }));
  
  res.json(messages);
});

// Send a message to a room
app.post("/api/chat-rooms/:roomId/messages", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.chatRooms) db.chatRooms = [];
  if (!db.chatMessages) db.chatMessages = [];
  
  const roomId = req.params.roomId;
  const room = db.chatRooms.find(r => r.id === roomId);
  
  if (!room) {
    return res.status(404).json({ error: "Room not found" });
  }
  
  const { content, replyToMessageId } = req.body;
  if (!content || typeof content !== 'string' || !content.trim()) {
    return res.status(400).json({ error: "Message content is required" });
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
  
  db.chatMessages.push(message);
  
  // Update room's last activity
  const roomIdx = db.chatRooms.findIndex(r => r.id === roomId);
  if (roomIdx !== -1) {
    db.chatRooms[roomIdx].lastActivity = new Date().toISOString();
  }
  
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  if (JARVIS_MENTION.test(message.content)) {
    jarvisRooms.answerInRoom({
      question: message.content,
      user: req.user,
      postReply: async (text) => {
        const dbData = readDb();
        if (!dbData.chatMessages) dbData.chatMessages = [];
        dbData.chatMessages.push({
          id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          roomId,
          content: text,
          username: "Jarvis",
          userId: null,
          replyToMessageId: message.id,
          createdAt: new Date().toISOString(),
          reactions: {}
        });
        writeDb(dbData);
      },
    }).catch((error) => console.error("Jarvis room answer failed:", error));
  }
  res.status(201).json(message);
});

// Toggle a reaction on a message
app.post("/api/chat-rooms/:roomId/messages/:messageId/reactions", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.chatMessages) db.chatMessages = [];
  const { emoji } = req.body;
  const roomId = req.params.roomId;
  const messageId = req.params.messageId;
  const userId = req.user.id;

  if (!emoji || typeof emoji !== "string") {
    return res.status(400).json({ error: "Emoji is required" });
  }

  const messageIdx = db.chatMessages.findIndex(m => m.id === messageId && m.roomId === roomId);
  if (messageIdx === -1) {
    return res.status(404).json({ error: "Message not found" });
  }

  const message = db.chatMessages[messageIdx];
  const reactions = message.reactions || {};
  const current = reactions[emoji] || [];

  const hasReacted = current.includes(userId);
  const updatedUsers = hasReacted
    ? current.filter(id => id !== userId)
    : [...current, userId];

  if (updatedUsers.length > 0) {
    reactions[emoji] = updatedUsers;
  } else {
    delete reactions[emoji];
  }

  db.chatMessages[messageIdx] = { ...message, reactions };
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  res.json(db.chatMessages[messageIdx]);
});

// Delete a chat room (admin or creator only)
app.delete("/api/chat-rooms/:roomId", authenticateToken, (req, res) => {
  const db = readDb();
  if (!db.chatRooms) db.chatRooms = [];
  
  const roomId = req.params.roomId;
  const roomIdx = db.chatRooms.findIndex(r => r.id === roomId);
  
  if (roomIdx === -1) {
    return res.status(404).json({ error: "Room not found" });
  }
  
  const room = db.chatRooms[roomIdx];
  
  // Only admin or creator can delete
  if (req.user.role !== 'admin' && room.createdBy !== req.user.username) {
    return res.status(403).json({ error: "Only admin or room creator can delete this room" });
  }
  
  // Remove room
  db.chatRooms.splice(roomIdx, 1);
  
  // Remove all messages for this room
  if (db.chatMessages) {
    db.chatMessages = db.chatMessages.filter(m => m.roomId !== roomId);
  }
  
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to delete" });
  res.status(204).end();
});

// Get online users / all users for team chat
app.get("/api/team-users", authenticateToken, (req, res) => {
  const db = readDb();
  // Return list of usernames (without sensitive data)
  const users = (db.users || []).map(u => ({
    id: u.id,
    username: u.username,
    role: u.role
  }));
  res.json(users);
});

// ====== ANALYTICS ENDPOINTS ======

// Record an analytics event (authenticated - for in-app events)
app.post("/api/analytics/event", authenticateToken, (req, res) => {
  const db = readDb();
  const { event_type, section, source, duration_seconds, metadata } = req.body;

  if (!event_type) return res.status(400).json({ error: "event_type is required" });

  const event = {
    id: (db.analyticsEvents || []).length > 0
      ? Math.max(...db.analyticsEvents.map(e => e.id)) + 1
      : 1,
    event_type,
    section: section || null,
    user_id: req.user?.id || null,
    username: req.user?.username || null,
    source: source || null,
    duration_seconds: duration_seconds || null,
    metadata: metadata || {},
    created_at: new Date().toISOString()
  };

  db.analyticsEvents.push(event);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  res.status(201).json(event);
});

// Record an analytics event (public - for login page / form page visits)
app.post("/api/analytics/public-event", (req, res) => {
  const db = readDb();
  const { event_type, section, source, metadata } = req.body;

  if (!event_type) return res.status(400).json({ error: "event_type is required" });

  const event = {
    id: (db.analyticsEvents || []).length > 0
      ? Math.max(...db.analyticsEvents.map(e => e.id)) + 1
      : 1,
    event_type,
    section: section || null,
    user_id: null,
    username: null,
    source: source || null,
    duration_seconds: null,
    metadata: metadata || {},
    created_at: new Date().toISOString()
  };

  db.analyticsEvents.push(event);
  if (!writeDb(db)) return res.status(500).json({ error: "Failed to save" });
  res.status(201).json(event);
});

// Get analytics summary
app.get("/api/analytics/summary", authenticateToken, requireRole('admin'), (req, res) => {
  const db = readDb();
  const events = db.analyticsEvents || [];

  // Total login page views
  const loginPageViews = events.filter(e => e.event_type === "login_page_view").length;

  // Successful logins
  const successfulLogins = events.filter(e => e.event_type === "login_success").length;

  // Failed logins
  const failedLogins = events.filter(e => e.event_type === "login_failure").length;

  // Total login attempts
  const totalLoginAttempts = successfulLogins + failedLogins;

  // Per-user sign-in counts
  const userSignIns = {};
  events.filter(e => e.event_type === "login_success" && e.username).forEach(e => {
    userSignIns[e.username] = (userSignIns[e.username] || 0) + 1;
  });

  // Active time - sum of all heartbeat durations
  const totalActiveSeconds = events
    .filter(e => e.event_type === "active_time")
    .reduce((sum, e) => sum + (e.duration_seconds || 0), 0);

  // Per-user active time
  const userActiveTime = {};
  events.filter(e => e.event_type === "active_time" && e.username).forEach(e => {
    userActiveTime[e.username] = (userActiveTime[e.username] || 0) + (e.duration_seconds || 0);
  });

  // Section visits (total)
  const sectionVisits = {};
  events.filter(e => e.event_type === "section_visit" && e.section).forEach(e => {
    sectionVisits[e.section] = (sectionVisits[e.section] || 0) + 1;
  });

  // Section visits per user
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

  // Form link clicks
  const formClicksFromLogin = events.filter(e => e.event_type === "form_link_click" && e.source === "login").length;
  const formClicksFromApp = events.filter(e => e.event_type === "form_link_click" && e.source === "app").length;
  const formClicksTotal = formClicksFromLogin + formClicksFromApp;

  // Add chronological activity logs (Logins only)
  const userActivityLogs = {};
  events.filter(e => e.event_type === "login_success" && e.username).forEach(e => {
    if (!userActivityLogs[e.username]) userActivityLogs[e.username] = [];
    userActivityLogs[e.username].push({
      event_type: e.event_type,
      created_at: e.created_at || e.timestamp || e.createdAt || null
    });
  });

  res.json({
    loginPageViews,
    successfulLogins,
    failedLogins,
    totalLoginAttempts,
    userSignIns,
    totalActiveSeconds,
    userActiveTime,
    sectionVisits,
    userSectionVisits,
    sectionActiveTime,
    userSectionActiveTime,
    userActivityLogs,
    formClicks: {
      fromLogin: formClicksFromLogin,
      fromApp: formClicksFromApp,
      total: formClicksTotal
    }
  });
});

// Get raw analytics events (with optional filtering)
app.get("/api/analytics/events", authenticateToken, (req, res) => {
  const db = readDb();
  let events = db.analyticsEvents || [];

  if (req.query.event_type) {
    events = events.filter(e => e.event_type === req.query.event_type);
  }
  if (req.query.username) {
    events = events.filter(e => e.username === req.query.username);
  }

  // Return latest 500 events by default
  const limit = parseInt(req.query.limit) || 500;
  events = events.slice(-limit);

  res.json(events);
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`API listening on http://0.0.0.0:${PORT}`);
  console.log(`Data file: ${DATA_FILE}`);
});
