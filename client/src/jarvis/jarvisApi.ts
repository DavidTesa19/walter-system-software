import { API_BASE, apiDelete, apiGet, apiPatch, apiPost, apiPut, apiUpload } from '../utils/api';
import type { TranscriptionHints } from './transcriptionHints';
import type { ModelChoice } from './models';
import type { PaletteColors, PaletteTypography, Theme } from '../theme/ThemeContext';
import type { PaletteGradients } from '../theme/gradients';
import type { UiPicked, UiSnapshot } from '../theme/uiInventory';
import type { UiStyleChange } from '../theme/uiStylesApi';

export type JarvisSection = 'public' | 'projects' | 'growth';
export type JarvisRole = 'client' | 'partner' | 'tiper';
export type JarvisKind = 'subject' | 'commission';

export interface JarvisOpenAction {
  type: 'open_record';
  section: JarvisSection;
  role: JarvisRole;
  kind: JarvisKind;
  id: number;
  entityId: number;
  status: string;
  label: string;
}

// A change Jarvis proposes; applied only when the user confirms it.
export interface JarvisProposalChange {
  field: string;
  label: string;
  fromText: string;
  toText: string;
}

export interface JarvisProposal {
  id: string;
  type: 'update' | 'note' | 'create_subject' | 'create_commission' | 'task' | 'bulk';
  kind: JarvisKind;
  section: JarvisSection;
  role: JarvisRole;
  /** The record changed; for a new zakázka its subject; null for a new subject. */
  recordId: number | null;
  label: string;
  where: string;
  changes?: JarvisProposalChange[];
  /** A new subject's first zakázka. */
  commissionChanges?: JarvisProposalChange[];
  /** Similar records that already exist. */
  warnings?: string[];
  payload?: { status?: string; entity?: { status?: string } };
  note?: string;
  reason?: string;
  /** A bulk card: every record with its own changes. */
  items?: Array<{ recordId: number; label: string; changes: JarvisProposalChange[] }>;
  /** Bulk: records already as asked, and ones that cannot take the change. */
  skipped?: string[];
  errors?: string[];
}

export type ProposalStatus = 'applied' | 'rejected' | 'stale' | 'failed' | 'partial';

export interface ProposalDecision {
  type: 'proposal_status';
  id: string;
  status: ProposalStatus;
  error?: string;
  /** What a confirmed create made. */
  created?: {
    kind: JarvisKind;
    section: JarvisSection;
    role: JarvisRole;
    id: number;
    code: string;
    /** The same subject in the card's further sections (linked rows). */
    also?: Array<{ section: JarvisSection; id?: number | null; code?: string | null; linked?: 'existing' | 'copy'; failed?: boolean; error?: string }>;
  };
  /** A bulk card: what happened to each record. */
  results?: Array<{ recordId: number; label: string; status: 'applied' | 'failed'; error?: string }>;
  at: string;
}

// A note Jarvis saved to (or dropped from) the user's memory.
export interface JarvisMemoryCard {
  action: 'saved' | 'updated' | 'forgotten';
  id: number;
  text: string;
}

export interface JarvisMemory {
  id: number;
  text: string;
  source: 'jarvis' | 'user';
  conversationId: string | null;
  createdAt: string;
  updatedAt: string;
}

// An e-mail draft sent from its card ("Odeslat").
export interface EmailSent {
  type: 'email_status';
  id: string;
  status: 'sent';
  to: string[];
  cc: string[];
  subject: string;
  copyToMe: boolean;
  replyTo: string | null;
  at: string;
}

// The look of the app (server/jarvis/look.js). A palette is only tried on until
// the user saves it; changes to single elements are made already.
export interface JarvisPaletteData {
  name: string;
  mode: Theme;
  colors: PaletteColors;
  typography: PaletteTypography;
  gradients: PaletteGradients | null;
}

export interface JarvisPaletteCard {
  kind: 'palette';
  id: string;
  title: string;
  action: 'create' | 'update' | 'use';
  palette: JarvisPaletteData;
  /** update and use: the saved palette. */
  paletteId?: number;
  /** update: how it was, for the undo. */
  base?: JarvisPaletteData & { isActive: boolean };
  changes?: Array<{ label: string; fromText: string; toText: string; fromSwatch?: string; toSwatch?: string }>;
  warnings?: string[];
  note?: string;
}

export interface JarvisStyleCard {
  kind: 'style';
  id: string;
  title: string;
  rows: Array<{ label: string; where: string; changes: UiStyleChange[]; removed: string[] }>;
  reason?: string;
}

export type JarvisLookCard = JarvisPaletteCard | JarvisStyleCard;

export interface LookDecision {
  type: 'look_status';
  id: string;
  status: 'saved' | 'discarded' | 'undone' | 'changed' | 'failed';
  /** saved: the palette it became, and what the user had before. */
  paletteId?: number;
  previous?: { theme: Theme; activeId: number | null };
  error?: string;
  at: string;
}

// A change Jarvis made to (or proposes for) the user's calendar.
export interface JarvisCalendarCard {
  id: string;
  action: 'create' | 'update' | 'delete';
  eventId: number;
  title: string;
  when: string;
  changes?: Array<{ label: string; fromText: string; toText: string }>;
  overlaps?: string[];
  reason?: string;
}

export type CalendarCardStatus = 'undone' | 'deleted' | 'kept' | 'restored' | 'changed' | 'gone' | 'failed';

export interface CalendarDecision {
  type: 'calendar_status';
  id: string;
  status: CalendarCardStatus;
  error?: string;
  at: string;
}

// An e-mail Jarvis drafted. It is never sent by Jarvis: the card lets the user
// edit it, copy it or open it in their own mail program.
// A file Jarvis made (create_document, export_records). The server renders it
// again on every download; an export always has the current rows.
export interface JarvisDocument {
  id: string;
  format: 'docx' | 'pdf' | 'xlsx';
  title: string;
  filename: string;
  size?: number;
  // Exports: how many records it had when made.
  rows?: number;
  // The subject the file is about, if Jarvis named one: the card offers to
  // file it under that subject's documents.
  related?: JarvisDocumentSubject;
}

export interface JarvisDocumentSubject {
  section: JarvisSection;
  role: JarvisRole;
  id: number;
  label: string;
}

// A file filed under a subject's documents from its card.
export interface JarvisDocumentSaved {
  type: 'document_saved';
  documentId: string;
  subject: JarvisDocumentSubject;
  storedId: number | null;
  at: string;
}

// A web page an answer cites.
export interface JarvisSource {
  url: string;
  title: string;
}

export interface JarvisEmailDraft {
  id: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  related?: JarvisOpenAction;
}

// What needs the user's attention: their zakázky past or near their deadline,
// untouched ones, and personal to-dos due (GET /api/jarvis/attention).
export type AttentionKind = 'overdue' | 'today' | 'task' | 'soon' | 'stale';

export interface AttentionItem {
  kind: AttentionKind;
  label: string;
  detail: string;
  ref?: string;
  action?: JarvisOpenAction;
}

export interface JarvisAttention {
  urgent: number;
  counts: Record<AttentionKind, number>;
  items: AttentionItem[];
}

// Why this model answered: chosen by the user, or matched to the question.
export interface AnswerRouting {
  mode: 'auto' | 'manual';
  key?: string;
  reason?: string;
}

export type TranscriptItem =
  | { type: 'question'; text: string; at?: string; voice?: boolean; attachments?: AttachmentSummary[]; picked?: string }
  | { type: 'answer'; text: string; model?: string; routing?: AnswerRouting }
  | { type: 'note'; text: string }
  | { type: 'tool'; name: string; label: string; ok: boolean }
  | { type: 'notice'; text: string }
  | { type: 'action'; action: JarvisOpenAction }
  | { type: 'proposal'; proposal: JarvisProposal }
  | ProposalDecision
  | { type: 'calendar'; card: JarvisCalendarCard }
  | CalendarDecision
  | { type: 'look'; card: JarvisLookCard }
  | LookDecision
  | { type: 'email'; draft: JarvisEmailDraft }
  | EmailSent
  | { type: 'memory'; memory: JarvisMemoryCard }
  | { type: 'document'; document: JarvisDocument }
  | JarvisDocumentSaved
  | JarvisFeedback
  | { type: 'sources'; sources: JarvisSource[] };

// 👍/👎 on the `turn`-th answer (from 0); 'none' takes it back. The newest wins.
export type FeedbackRating = 'up' | 'down' | 'none';
export interface JarvisFeedback {
  type: 'feedback';
  turn: number;
  rating: FeedbackRating;
  comment?: string;
  at?: string;
}

export type AttachmentKind = 'image' | 'pdf' | 'text';

// A file attached to a question, as the transcript remembers it.
export interface AttachmentSummary {
  name: string;
  kind: AttachmentKind;
}

// One uploaded file: its id to send with the message, or why it was refused.
export type UploadedAttachment =
  | { id: string; name: string; kind: AttachmentKind; size: number; error?: undefined }
  | { id?: undefined; name: string; error: string };

export interface JarvisPrompt {
  id: number;
  userId: number;
  title: string;
  text: string;
  shared: boolean;
  mine: boolean;
  updatedAt: string;
}

export interface JarvisPromptInput {
  title: string;
  text: string;
  shared?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string | null;
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
}

// An open record, as the server's <kontext> block names it.
export interface JarvisContextRecord {
  section: JarvisSection;
  role: JarvisRole;
  kind: JarvisKind;
  id: number;
  label: string;
}

export interface JarvisContext {
  view?: string;
  // The subject whose profile is open, and the zakázka selected in it.
  record?: JarvisContextRecord;
  commission?: JarvisContextRecord;
  // The question was spoken: Jarvis keeps the answer short and speakable.
  voice?: boolean;
}

export interface JarvisVoiceOption {
  id: string;
  label: string;
  gender: 'female' | 'male' | 'neutral';
}

export interface JarvisVoiceEngine {
  id: string;
  // 'openai' or 'elevenlabs': the voice menu groups the engines by it (a
  // server from before the providers sends none, which means OpenAI).
  provider?: string;
  label: string;
  description: string;
  voices: JarvisVoiceOption[];
  // The voice this engine reads in until the user picks one.
  defaultVoice?: string;
}

export interface JarvisVoiceProvider {
  id: string;
  label: string;
  description: string;
}

export interface JarvisStatus {
  available: boolean;
  model: string;
  // Drafts can be sent from their card through the app's Brevo account.
  emailSend?: boolean;
  // The server can transcribe and speak (OpenAI); otherwise the browser's own
  // speech engines are used.
  voice?: boolean;
  // Who reads answers aloud (ElevenLabs only when the server has its key).
  providers?: JarvisVoiceProvider[];
  engines?: JarvisVoiceEngine[];
  defaultEngine?: string;
  defaultVoice?: string;
  speeds?: number[];
  defaultSpeed?: number;
}

export type JarvisEvent =
  | { event: 'conversation'; data: { id: string; isNew: boolean } }
  | { event: 'text_start'; data: Record<string, never> }
  | { event: 'text'; data: { delta: string } }
  | { event: 'text_reset'; data: Record<string, never> }
  | { event: 'thinking'; data: { delta: string } }
  | { event: 'tool'; data: { id: string; name: string; label: string } }
  | { event: 'tool_done'; data: { id: string; ok: boolean } }
  | { event: 'action'; data: JarvisOpenAction }
  | { event: 'proposal'; data: JarvisProposal }
  | { event: 'calendar'; data: JarvisCalendarCard }
  | { event: 'look'; data: JarvisLookCard }
  | { event: 'theme'; data: { mode: Theme } }
  | { event: 'email'; data: JarvisEmailDraft }
  | { event: 'memory'; data: JarvisMemoryCard }
  | { event: 'document'; data: JarvisDocument }
  | { event: 'sources'; data: { sources: JarvisSource[] } }
  | { event: 'notice'; data: { text: string } }
  | { event: 'error'; data: { message: string } }
  | { event: 'done'; data: { stopReason: string } };

const getToken = (): string | null => {
  try {
    const stored = localStorage.getItem('walterUser');
    return stored ? (JSON.parse(stored).token as string) ?? null : null;
  } catch {
    return null;
  }
};

const authHeaders = (): Record<string, string> => {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const toBase64 = (text: string) => {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const failure = async (response: Response, fallback: string) => {
  const data = await response.json().catch(() => ({}));
  return new Error(data?.error || `${fallback} (${response.status}).`);
};

export const jarvisApi = {
  status: () => apiGet<JarvisStatus>('/api/jarvis/status'),

  // A recorded question in, its text out. The hints (names it probably
  // mentions) travel in a header, base64 because names are not ASCII.
  async transcribe(audio: Blob, signal?: AbortSignal, hints?: TranscriptionHints): Promise<string> {
    const encoded = hints && (hints.keywords.length > 0 || hints.context) ? toBase64(JSON.stringify(hints)) : null;
    const response = await fetch(`${API_BASE}/api/jarvis/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': audio.type || 'audio/webm', ...(encoded ? { 'X-Jarvis-Hints': encoded } : {}), ...authHeaders() },
      body: audio,
      signal,
    });
    if (!response.ok) throw await failure(response, 'Nahrávku se nepodařilo přepsat');
    const data = (await response.json()) as { text?: string };
    return (data.text ?? '').trim();
  },

  // Text in, speech out (WAV or MP3; the browser decodes either).
  async speech(text: string, signal?: AbortSignal, options: { engine?: string | null; voice?: string | null; speed?: number } = {}): Promise<Blob> {
    const response = await fetch(`${API_BASE}/api/jarvis/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        text,
        ...(options.engine ? { engine: options.engine } : {}),
        ...(options.voice ? { voice: options.voice } : {}),
        ...(options.speed ? { speed: options.speed } : {}),
      }),
      signal,
    });
    if (!response.ok) throw await failure(response, 'Odpověď se nepodařilo přečíst');
    return response.blob();
  },

  // A file Jarvis made in a conversation.
  async downloadDocument(conversationId: string, documentId: string): Promise<Blob> {
    const response = await fetch(`${API_BASE}/api/jarvis/conversations/${conversationId}/documents/${documentId}`, {
      headers: authHeaders(),
    });
    if (!response.ok) throw await failure(response, 'Soubor se nepodařilo stáhnout');
    return response.blob();
  },

  // Files a document from a card under a subject's documents (the card's own
  // subject unless another is named).
  saveDocument: (conversationId: string, documentId: string, subject?: Omit<JarvisDocumentSubject, 'label'>) =>
    apiPost<JarvisDocumentSaved>(`/api/jarvis/conversations/${conversationId}/documents/${documentId}/save`, subject ? { subject } : {}),

  feedback: (conversationId: string, turn: number, rating: FeedbackRating, comment?: string) =>
    apiPost<JarvisFeedback>(`/api/jarvis/conversations/${conversationId}/feedback`, { turn, rating, ...(comment ? { comment } : {}) }),

  attention: (fresh = false) => apiGet<JarvisAttention>(`/api/jarvis/attention${fresh ? '?fresh=1' : ''}`),

  conversations: () => apiGet<ConversationSummary[]>('/api/jarvis/conversations'),
  conversation: (id: string) =>
    apiGet<{ id: string; title: string | null; transcript: TranscriptItem[] }>(`/api/jarvis/conversations/${id}`),
  deleteConversation: (id: string) => apiDelete(`/api/jarvis/conversations/${id}`),
  // Rename or pin (the Jarvis screen's list).
  updateConversation: (id: string, patch: { title?: string; pinned?: boolean }) =>
    apiPatch<ConversationSummary>(`/api/jarvis/conversations/${id}`, patch),

  // Send a draft as edited on its card; the click is the user's approval.
  sendEmail: (conversationId: string, emailId: string, mail: { to: string[]; cc: string[]; subject: string; body: string; copyToMe: boolean }) =>
    apiPost<EmailSent>(`/api/jarvis/conversations/${conversationId}/emails/${emailId}/send`, mail),

  // Jarvis's notes about the user (Nastavení › Paměť, memory cards).
  memories: () => apiGet<JarvisMemory[]>('/api/jarvis/memories'),
  createMemory: (text: string) => apiPost<JarvisMemory>('/api/jarvis/memories', { text }),
  updateMemory: (id: number, text: string) => apiPut<JarvisMemory>(`/api/jarvis/memories/${id}`, { text }),
  deleteMemory: (id: number) => apiDelete<JarvisMemory>(`/api/jarvis/memories/${id}`),

  // Saved questions ("Šablony"): the user's own and the team's shared ones.
  prompts: () => apiGet<JarvisPrompt[]>('/api/jarvis/prompts'),
  createPrompt: (input: JarvisPromptInput) => apiPost<JarvisPrompt>('/api/jarvis/prompts', input),
  updatePrompt: (id: number, input: JarvisPromptInput) => apiPut<JarvisPrompt>(`/api/jarvis/prompts/${id}`, input),
  deletePrompt: (id: number) => apiDelete(`/api/jarvis/prompts/${id}`),
  // Undo a calendar change, or confirm / keep a proposed deletion.
  decideCalendar: (conversationId: string, cardId: string, action: 'undo' | 'confirm' | 'keep') =>
    apiPost<CalendarDecision>(`/api/jarvis/conversations/${conversationId}/calendar/${cardId}`, { action }),
  // Undo a change to single elements, or note what became of a palette card
  // (the palette itself is saved by the browser, as the user).
  decideLook: (
    conversationId: string,
    cardId: string,
    action: 'undo' | 'saved' | 'discarded' | 'undone',
    extra: { paletteId?: number; previous?: { theme: Theme; activeId: number | null } } = {}
  ) => apiPost<LookDecision>(`/api/jarvis/conversations/${conversationId}/looks/${cardId}`, { action, ...extra }),
  // Confirm (apply) or turn down a change Jarvis proposed.
  decideProposal: (conversationId: string, proposalId: string, decision: 'apply' | 'reject') =>
    apiPost<ProposalDecision>(`/api/jarvis/conversations/${conversationId}/proposals/${proposalId}`, { decision }),

  // Upload a file to attach to the next message.
  async uploadAttachment(file: File): Promise<UploadedAttachment> {
    const form = new FormData();
    form.append('files', file, file.name);
    const data = await apiUpload<{ attachments: UploadedAttachment[] }>('/api/jarvis/attachments', form);
    return data.attachments[0] ?? { name: file.name, error: 'Soubor se nepodařilo nahrát.' };
  },
  // Drop an attachment that will not be sent after all.
  deleteAttachment: (id: string) => apiDelete(`/api/jarvis/attachments/${id}`),

  // Sends one message and calls onEvent for every Server-Sent Event of the
  // reply. Resolves when the reply ends; rejects with the server's message on
  // an HTTP error. Abort the signal to stop Jarvis.
  async chat(
    body: { message: string; conversationId?: string | null; context?: JarvisContext; attachments?: string[]; model?: ModelChoice; memory?: boolean; ui?: UiSnapshot & { picked?: UiPicked } },
    onEvent: (event: JarvisEvent) => void,
    signal: AbortSignal
  ): Promise<void> {
    const response = await fetch(`${API_BASE}/api/jarvis/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok || !response.body) throw await failure(response, 'Jarvis neodpověděl');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const chunk = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = /^event: (.*)$/m.exec(chunk)?.[1];
        const data = /^data: (.*)$/m.exec(chunk)?.[1];
        if (event && data) {
          try {
            onEvent({ event, data: JSON.parse(data) } as JarvisEvent);
          } catch {
            // A malformed event is skipped rather than ending the reply.
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  },
};
