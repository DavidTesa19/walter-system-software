import pkg from 'pg';
import dotenv from 'dotenv';
// Scope handling lives in field-options.js so the JSON and Postgres backends
// cannot drift apart on which sections share a catalog of obor options.
import {
  getFieldOptionCatalogScope,
  getFieldOptionReplacementTables,
  getFieldSpecializationReplacementTables,
  normalizeFieldOptionScope,
  normalizeFieldOptionValue,
  REMOVED_FIELD_OPTION_LABEL,
} from './field-options.js';
import {
  removeSpecializationFromCompanyStructure,
  renameFieldInCompanyStructure,
} from './subject-structure.js';
import { installDbContextHook } from './safety/context.js';
import { installSafetyLayer } from './safety/pg-install.js';
import { installJarvisSchema } from './jarvis/store.js';
import { installUiStylesSchema } from './ui-styles/store.js';
import { installFinanceSchema } from './finance/store.js';
import { installTaskSchema } from './tasks/store.js';
import { installBugReportSchema } from './bugs/store.js';

dotenv.config();
const { Pool } = pkg;

// Database connection configuration
// Uses PostgreSQL in production (Railway), JSON file in development
const USE_POSTGRES = process.env.DATABASE_URL ? true : false;

let pool = null;

const ACTIVITY_ACTOR_TABLES = new Set([
  'partners',
  'clients',
  'tipers',
  'users',
  'future_functions',
  'partner_entities',
  'partner_commissions',
  'client_entities',
  'client_commissions',
  'tiper_entities',
  'tiper_commissions',
  'project_partner_entities',
  'project_partner_commissions',
  'project_client_entities',
  'project_client_commissions',
  'project_tiper_entities',
  'project_tiper_commissions',
  'growth_partner_entities',
  'growth_partner_commissions',
  'growth_client_entities',
  'growth_client_commissions',
  'growth_tiper_entities',
  'growth_tiper_commissions',
]);

const toActivityActorUserId = (value) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const withActivityActorFields = (table, data, actorUserId, isCreate = false) => {
  if (!ACTIVITY_ACTOR_TABLES.has(table)) {
    return data;
  }

  const normalizedActorUserId = toActivityActorUserId(actorUserId);
  if (!normalizedActorUserId) {
    return data;
  }

  return {
    ...data,
    ...(isCreate && data.created_by_user_id == null ? { created_by_user_id: normalizedActorUserId } : {}),
    updated_by_user_id: normalizedActorUserId,
  };
};

// Keys that are never treated as user-facing "fields" for per-cell change tracking.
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
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

// Build a merged field-activity map recording which individual fields changed in this
// write, when, by whom, and how (added / updated / removed). Merges onto the row's
// existing map so previously-changed fields keep their marker until seen.
const computeFieldActivity = (currentRow, incomingData, actorUserId) => {
  const actor = toActivityActorUserId(actorUserId);
  const existing = currentRow && currentRow.field_activity && typeof currentRow.field_activity === 'object' && !Array.isArray(currentRow.field_activity)
    ? { ...currentRow.field_activity }
    : {};
  const at = new Date().toISOString();

  for (const [key, newValue] of Object.entries(incomingData || {})) {
    if (ACTIVITY_FIELD_META_KEYS.has(key) || key.startsWith('entity_')) continue;
    const oldValue = currentRow ? currentRow[key] : undefined;
    if (normalizeActivityCompareValue(oldValue) === normalizeActivityCompareValue(newValue)) continue;
    const oldBlank = isBlankActivityValue(oldValue);
    const newBlank = isBlankActivityValue(newValue);
    const type = oldBlank && !newBlank ? 'added' : (!newBlank ? 'updated' : 'removed');
    existing[key] = { at, by: actor, type };
  }

  return existing;
};

// Augment an update payload for an activity-tracked table with actor + field-activity
// columns. Returns a new object; leaves non-tracked tables untouched.
const withUpdateActivityFields = (table, currentRow, data, actorUserId) => {
  if (!ACTIVITY_ACTOR_TABLES.has(table)) return data;
  const next = { ...data, field_activity: computeFieldActivity(currentRow, data, actorUserId) };
  const actor = toActivityActorUserId(actorUserId);
  if (actor) next.updated_by_user_id = actor;
  return next;
};

// Stamp the creating user onto a freshly inserted activity-tracked row. Kept as a
// follow-up UPDATE so the many explicit INSERT column lists stay untouched.
const applyCreateActor = async (table, row, actorUserId) => {
  const actor = toActivityActorUserId(actorUserId);
  if (!row || !actor || !ACTIVITY_ACTOR_TABLES.has(table)) return row;
  const { rows } = await pool.query(
    `UPDATE ${table} SET created_by_user_id = $1, updated_by_user_id = $1 WHERE id = $2 RETURNING *`,
    [actor, row.id]
  );
  return rows[0] || row;
};

if (USE_POSTGRES) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
  });

  pool.on('error', (err) => {
    console.error('Unexpected database error:', err);
  });

  // Tags every checked-out connection with the request's actor, so the change
  // log triggers know who made each change (see safety/context.js).
  installDbContextHook(pool);

  console.log('✓ Using PostgreSQL database');
} else {
  console.log('✓ Using local JSON file database (development mode)');
}

// Initialize database tables
export async function initDatabase() {
  if (!USE_POSTGRES) return;

  const client = await pool.connect();
  try {
    // Create partners table
    await client.query(`
      CREATE TABLE IF NOT EXISTS partners (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        company VARCHAR(255),
        location VARCHAR(255),
        mobile VARCHAR(50),
        field VARCHAR(255),
        info TEXT,
        commission VARCHAR(255),
        status VARCHAR(50) DEFAULT 'pending',
        stage VARCHAR(50) DEFAULT 'Not Started',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create clients table
    await client.query(`
      CREATE TABLE IF NOT EXISTS clients (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        company VARCHAR(255),
        location VARCHAR(255),
        mobile VARCHAR(50),
        info TEXT,
        field VARCHAR(255),
        date DATE,
        status VARCHAR(50) DEFAULT 'pending',
        stage VARCHAR(50) DEFAULT 'Not Started',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create tipers table
    await client.query(`
      CREATE TABLE IF NOT EXISTS tipers (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        company VARCHAR(255),
        location VARCHAR(255),
        mobile VARCHAR(50),
        field VARCHAR(255),
        info TEXT,
        commission VARCHAR(255),
        status VARCHAR(50) DEFAULT 'pending',
        stage VARCHAR(50) DEFAULT 'Not Started',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create users table (for authentication)
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255),
        role VARCHAR(50) DEFAULT 'employee',
        access_scope VARCHAR(50) DEFAULT 'all',
        notification_email VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create user_palettes table (for user-specific themes)
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_palettes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(120) NOT NULL,
        mode VARCHAR(12) NOT NULL CHECK (mode IN ('light', 'dark')),
        colors JSONB NOT NULL,
        typography JSONB NOT NULL DEFAULT '{}'::jsonb,
        is_active BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create employees table
    await client.query(`
      CREATE TABLE IF NOT EXISTS employees (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        position VARCHAR(255),
        department VARCHAR(255),
        email VARCHAR(255),
        mobile VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS future_functions (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        priority VARCHAR(50),
        complexity VARCHAR(50),
        phase VARCHAR(120),
        info TEXT,
        status VARCHAR(50) DEFAULT 'Planned',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS documents (
        id SERIAL PRIMARY KEY,
        entity_type VARCHAR(50) NOT NULL,
        entity_id INTEGER NOT NULL,
        item_kind VARCHAR(20) NOT NULL DEFAULT 'file',
        parent_id INTEGER DEFAULT NULL,
        filename VARCHAR(255) NOT NULL,
        mime_type VARCHAR(120) NOT NULL,
        size_bytes INTEGER NOT NULL,
        data BYTEA NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        label_color VARCHAR(128) DEFAULT NULL,
        archived_at TIMESTAMP DEFAULT NULL
      )
    `);

    await client.query(`
      ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT NULL
    `);

    await client.query(`
      ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS note_id INTEGER DEFAULT NULL
    `);

    await client.query(`
      ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS item_kind VARCHAR(20) DEFAULT 'file'
    `);

    await client.query(`
      ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS parent_id INTEGER DEFAULT NULL
    `);

    await client.query(`
      ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS label_color VARCHAR(128) DEFAULT NULL
    `);

    await client.query(`
      ALTER TABLE documents
      ALTER COLUMN label_color TYPE VARCHAR(128)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_documents_entity
        ON documents (entity_type, entity_id)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_documents_parent
        ON documents (parent_id)
    `);

    // Create notes table
    await client.query(`
      CREATE TABLE IF NOT EXISTS notes (
        id SERIAL PRIMARY KEY,
        entity_type VARCHAR(50) NOT NULL,
        entity_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        author VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP
      )
    `);

    await client.query(`
      ALTER TABLE notes
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP
    `);

    await client.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS access_scope VARCHAR(50) DEFAULT 'all'
    `);

    await client.query(`
      UPDATE users
      SET access_scope = 'all'
      WHERE access_scope IS NULL
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_notes_entity
        ON notes (entity_type, entity_id)
    `);

    // Create chat_rooms table for team chat
    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_rooms (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        created_by VARCHAR(255) NOT NULL,
        members JSONB DEFAULT '[]'::jsonb,
        last_activity TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create chat_messages table for team chat
    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        room_id INTEGER REFERENCES chat_rooms(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        username VARCHAR(255) NOT NULL,
        user_id INTEGER,
        reply_to_message_id INTEGER,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_chat_messages_room
        ON chat_messages (room_id, created_at)
    `);

    await client.query(
      'ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to_message_id INTEGER'
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_message_reactions (
        id SERIAL PRIMARY KEY,
        message_id INTEGER REFERENCES chat_messages(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL,
        emoji TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(message_id, user_id, emoji)
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_chat_message_reactions_message
        ON chat_message_reactions (message_id)
    `);

    // Create chat_read_status table for tracking unread messages
    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_read_status (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        room_id INTEGER REFERENCES chat_rooms(id) ON DELETE CASCADE,
        last_read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, room_id)
      )
    `);

    // Create color palettes table
    await client.query(`
      CREATE TABLE IF NOT EXISTS color_palettes (
        id SERIAL PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        mode VARCHAR(12) NOT NULL CHECK (mode IN ('light', 'dark')),
        colors JSONB NOT NULL,
        typography JSONB NOT NULL DEFAULT '{}'::jsonb,
        is_active BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS field_options (
        id SERIAL PRIMARY KEY,
        scope VARCHAR(20) NOT NULL CHECK (scope IN ('standard', 'project', 'growth')),
        value VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      ALTER TABLE field_options DROP CONSTRAINT IF EXISTS field_options_scope_check
    `);
    await client.query(`
      ALTER TABLE field_options ADD CONSTRAINT field_options_scope_check CHECK (scope IN ('standard', 'project', 'growth'))
    `);

    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_field_options_scope_value_lower
        ON field_options (scope, LOWER(value))
    `);

    // Specialization ("Zaměření") options: like field_options but each option
    // additionally belongs to a single obor value (field_value). Starts empty.
    await client.query(`
      CREATE TABLE IF NOT EXISTS field_specialization_options (
        id SERIAL PRIMARY KEY,
        scope VARCHAR(20) NOT NULL CHECK (scope IN ('standard', 'project', 'growth')),
        field_value VARCHAR(255) NOT NULL,
        value VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_field_spec_options_scope_field_value_lower
        ON field_specialization_options (scope, LOWER(field_value), LOWER(value))
    `);

    // Veřejné and Growth Club used to keep separate catalogs of custom obor and
    // Zaměření options, so an obor added in one section was missing in the
    // other. They now share the 'standard' catalog: drop the growth rows the
    // shared catalog already covers, then move the rest across.
    await client.query(`
      DELETE FROM field_options AS growth_option
       USING field_options AS standard_option
       WHERE growth_option.scope = 'growth'
         AND standard_option.scope = 'standard'
         AND LOWER(growth_option.value) = LOWER(standard_option.value)
    `);
    await client.query(`
      UPDATE field_options SET scope = 'standard' WHERE scope = 'growth'
    `);

    await client.query(`
      DELETE FROM field_specialization_options AS growth_option
       USING field_specialization_options AS standard_option
       WHERE growth_option.scope = 'growth'
         AND standard_option.scope = 'standard'
         AND LOWER(growth_option.field_value) = LOWER(standard_option.field_value)
         AND LOWER(growth_option.value) = LOWER(standard_option.value)
    `);
    await client.query(`
      UPDATE field_specialization_options SET scope = 'standard' WHERE scope = 'growth'
    `);

    // Create calendar events table
    await client.query(`
      CREATE TABLE IF NOT EXISTS calendar_events (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(255) NOT NULL DEFAULT 'Untitled',
        start TEXT,
        "end" TEXT,
        all_day BOOLEAN DEFAULT FALSE,
        color VARCHAR(50),
        description TEXT DEFAULT '',
        rrule JSONB,
        duration VARCHAR(50),
        extended_props JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_calendar_events_user
        ON calendar_events (user_id, id)
    `);

    // Keep legacy databases in sync with new columns
    const columnMigrations = [
      "ALTER TABLE partners ADD COLUMN IF NOT EXISTS field VARCHAR(255)",
      "ALTER TABLE partners ADD COLUMN IF NOT EXISTS info TEXT",
      "ALTER TABLE partners ADD COLUMN IF NOT EXISTS commission VARCHAR(255)",
      "ALTER TABLE partners ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'pending'",
      "ALTER TABLE partners ADD COLUMN IF NOT EXISTS stage VARCHAR(50) DEFAULT 'Not Started'",
      "ALTER TABLE clients ADD COLUMN IF NOT EXISTS info TEXT",
      "ALTER TABLE clients ADD COLUMN IF NOT EXISTS field VARCHAR(255)",
      "ALTER TABLE clients ADD COLUMN IF NOT EXISTS date DATE",
      "ALTER TABLE clients ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'pending'",
      "ALTER TABLE clients ADD COLUMN IF NOT EXISTS stage VARCHAR(50) DEFAULT 'Not Started'",
      "ALTER TABLE tipers ADD COLUMN IF NOT EXISTS field VARCHAR(255)",
      "ALTER TABLE tipers ADD COLUMN IF NOT EXISTS info TEXT",
      "ALTER TABLE tipers ADD COLUMN IF NOT EXISTS commission VARCHAR(255)",
      "ALTER TABLE tipers ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'pending'",
      "ALTER TABLE tipers ADD COLUMN IF NOT EXISTS stage VARCHAR(50) DEFAULT 'Not Started'",
      "ALTER TABLE color_palettes ADD COLUMN IF NOT EXISTS typography JSONB NOT NULL DEFAULT '{}'::jsonb",
      // Motivy › sharing: a palette in the team's "Tým" tab.
      "ALTER TABLE user_palettes ADD COLUMN IF NOT EXISTS is_shared BOOLEAN NOT NULL DEFAULT false",
      // Palettes are public to colleagues unless the owner makes one private.
      "ALTER TABLE user_palettes ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false",
      // Motivy › přechody: colours painted as a gradient (palettes/gradients.js); NULL = none.
      "ALTER TABLE user_palettes ADD COLUMN IF NOT EXISTS gradients JSONB",
      "ALTER TABLE field_options ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
      "ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS priority VARCHAR(50)",
      "ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS complexity VARCHAR(50)",
      "ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS phase VARCHAR(120)",
      "ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS info TEXT",
      "ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'Planned'",
      "ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS archived BOOLEAN DEFAULT FALSE",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255)",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(50) DEFAULT 'employee'",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS access_scope VARCHAR(50) DEFAULT 'all'",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_email VARCHAR(255)",
      "ALTER TABLE documents ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT NULL",
      "ALTER TABLE documents ADD COLUMN IF NOT EXISTS note_id INTEGER DEFAULT NULL",
      "ALTER TABLE documents ADD COLUMN IF NOT EXISTS item_kind VARCHAR(20) DEFAULT 'file'",
      "ALTER TABLE documents ADD COLUMN IF NOT EXISTS parent_id INTEGER DEFAULT NULL",
      "ALTER TABLE partner_entities ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'accepted'",
      "ALTER TABLE client_entities ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'accepted'",
      "ALTER TABLE tiper_entities ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'accepted'",
      "ALTER TABLE partner_entities ADD COLUMN IF NOT EXISTS assigned_to TEXT",
      "ALTER TABLE partner_entities ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE client_entities ADD COLUMN IF NOT EXISTS assigned_to TEXT",
      "ALTER TABLE client_entities ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE tiper_entities ADD COLUMN IF NOT EXISTS assigned_to TEXT",
      "ALTER TABLE tiper_entities ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE partner_commissions ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE client_commissions ADD COLUMN IF NOT EXISTS project_name VARCHAR(255)",
      "ALTER TABLE client_commissions ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE tiper_commissions ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_partner_entities ADD COLUMN IF NOT EXISTS assigned_to TEXT",
      "ALTER TABLE project_partner_entities ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_client_entities ADD COLUMN IF NOT EXISTS assigned_to TEXT",
      "ALTER TABLE project_client_entities ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_tiper_entities ADD COLUMN IF NOT EXISTS assigned_to TEXT",
      "ALTER TABLE project_tiper_entities ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_partner_commissions ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_client_commissions ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_tiper_commissions ADD COLUMN IF NOT EXISTS assigned_user_ids INTEGER[] DEFAULT '{}'",
      "ALTER TABLE project_client_commissions ADD COLUMN IF NOT EXISTS project_name VARCHAR(255)",
      "ALTER TABLE growth_client_commissions ADD COLUMN IF NOT EXISTS project_name VARCHAR(255)",
      "ALTER TABLE partner_commissions ALTER COLUMN assigned_to TYPE TEXT",
      "ALTER TABLE client_commissions ALTER COLUMN assigned_to TYPE TEXT",
      "ALTER TABLE tiper_commissions ALTER COLUMN assigned_to TYPE TEXT",
      "ALTER TABLE project_partner_commissions ALTER COLUMN assigned_to TYPE TEXT",
      "ALTER TABLE project_client_commissions ALTER COLUMN assigned_to TYPE TEXT",
      "ALTER TABLE project_tiper_commissions ALTER COLUMN assigned_to TYPE TEXT"
    ];

    // On an empty database — a fresh one being restored into after a disaster —
    // the entity/commission tables do not exist yet at this point. They are
    // created further down with these columns already in place, so skip them.
    const runIfTableExists = async (sql) => {
      const table = /^(?:ALTER TABLE|UPDATE)\s+(\w+)/i.exec(sql)?.[1];
      if (table) {
        const { rows } = await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${table}`]);
        if (!rows[0].present) return;
      }
      await client.query(sql);
    };

    for (const sql of columnMigrations) {
      await runIfTableExists(sql);
    }

    // Set existing records without status to 'accepted' (legacy data)
    await client.query("UPDATE partners SET status = 'accepted' WHERE status IS NULL");
    await client.query("UPDATE clients SET status = 'accepted' WHERE status IS NULL");
    await client.query("UPDATE tipers SET status = 'accepted' WHERE status IS NULL");
    await runIfTableExists("UPDATE partner_entities SET status = 'accepted' WHERE status IS NULL");
    await runIfTableExists("UPDATE client_entities SET status = 'accepted' WHERE status IS NULL");
    await runIfTableExists("UPDATE tiper_entities SET status = 'accepted' WHERE status IS NULL");
    await client.query("UPDATE partners SET stage = 'Not Started' WHERE stage IS NULL");
    await client.query("UPDATE clients SET stage = 'Not Started' WHERE stage IS NULL");
    await client.query("UPDATE tipers SET stage = 'Not Started' WHERE stage IS NULL");
  await client.query("UPDATE future_functions SET status = 'Planned' WHERE status IS NULL");
  await client.query("UPDATE future_functions SET archived = FALSE WHERE archived IS NULL");

  // completedAt column — handle rename from lowercase (if old migration ran) + create if fresh
  await client.query(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'future_functions' AND column_name = 'completedat') THEN
        ALTER TABLE future_functions RENAME COLUMN completedat TO "completedAt";
      END IF;
    END $$
  `);
  await client.query(`ALTER TABLE future_functions ADD COLUMN IF NOT EXISTS "completedAt" VARCHAR(50) DEFAULT NULL`);

    // Create analytics_events table
    await client.query(`
      CREATE TABLE IF NOT EXISTS analytics_events (
        id SERIAL PRIMARY KEY,
        event_type VARCHAR(100) NOT NULL,
        section VARCHAR(100),
        user_id INTEGER,
        username VARCHAR(255),
        source VARCHAR(100),
        duration_seconds INTEGER,
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_analytics_events_type
        ON analytics_events (event_type, created_at)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_analytics_events_user
        ON analytics_events (user_id, created_at)
    `);

    // Create conversations table for AI chat history
    await client.query(`
      CREATE TABLE IF NOT EXISTS conversations (
        id VARCHAR(50) PRIMARY KEY,
        title VARCHAR(500) NOT NULL DEFAULT 'New Conversation',
        messages JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Counter table for sequential entity IDs (P001, K001, T001)
    await client.query(`
      CREATE TABLE IF NOT EXISTS entity_counters (
        entity_type VARCHAR(50) PRIMARY KEY,
        next_number INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    

    // Create partner_entities and partner_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS partner_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS partner_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES partner_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create client_entities and client_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        service VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        budget VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Backfill columns for existing deployments created before this schema expansion.
    await client.query(`ALTER TABLE client_entities ADD COLUMN IF NOT EXISTS service VARCHAR(255)`);
    await client.query(`ALTER TABLE client_entities ADD COLUMN IF NOT EXISTS budget VARCHAR(100)`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS client_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES client_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        project_name VARCHAR(255),
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create tiper_entities and tiper_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS tiper_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tiper_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES tiper_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create project_partner_entities and project_partner_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_partner_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS project_partner_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES project_partner_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create project_client_entities and project_client_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_client_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        service VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        budget VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS project_client_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES project_client_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create project_tiper_entities and project_tiper_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_tiper_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS project_tiper_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES project_tiper_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        linked_entity_type VARCHAR(50),
        linked_commission_id VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create growth_partner_entities and growth_partner_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS growth_partner_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS growth_partner_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES growth_partner_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create growth_client_entities and growth_client_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS growth_client_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        service VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        budget VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS growth_client_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES growth_client_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create growth_tiper_entities and growth_tiper_commissions
    await client.query(`
      CREATE TABLE IF NOT EXISTS growth_tiper_entities (
        id SERIAL PRIMARY KEY,
        entity_id VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(50) DEFAULT 'accepted',
        company_name VARCHAR(255),
        field VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        website VARCHAR(255),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS growth_tiper_commissions (
        id SERIAL PRIMARY KEY,
        commission_id VARCHAR(50) UNIQUE NOT NULL,
        entity_id INTEGER REFERENCES growth_tiper_entities(id) ON DELETE CASCADE,
        entity_code VARCHAR(50),
        status VARCHAR(50) DEFAULT 'pending',
        position VARCHAR(255),
        budget VARCHAR(100),
        state VARCHAR(100),
        assigned_to TEXT,
        assigned_user_ids INTEGER[] DEFAULT '{}',
        field VARCHAR(255),
        service_position VARCHAR(255),
        location VARCHAR(255),
        info TEXT,
        category VARCHAR(100),
        deadline VARCHAR(100),
        priority VARCHAR(50),
        phone VARCHAR(50),
        linked_entity_type VARCHAR(50),
        linked_commission_id VARCHAR(50),
        commission_value VARCHAR(100),
        is_tipped BOOLEAN DEFAULT false,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Kraj (region) — entity-level column added after the entity tables exist,
    // so both fresh installs and existing deployments get it.
    const regionColumnTables = [
      'partner_entities',
      'client_entities',
      'tiper_entities',
      'project_partner_entities',
      'project_client_entities',
      'project_tiper_entities',
      'growth_partner_entities',
      'growth_client_entities',
      'growth_tiper_entities',
    ];

    for (const tableName of regionColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS region VARCHAR(255)`);
    }

    // Multi-value fields (Obor/field, Společnost/company_name, Kraj/region,
    // Lokalita/location) can hold several values on a single subject; two or
    // more values are stored as a JSON array string in the same column. Widen
    // those columns to TEXT so multiple values never exceed the old VARCHAR(255)
    // limit. (Safe/idempotent — re-running keeps the type as TEXT.)
    const multiValueColumnTables = regionColumnTables;
    for (const tableName of multiValueColumnTables) {
      for (const columnName of ['field', 'location', 'company_name', 'region']) {
        await client.query(`ALTER TABLE ${tableName} ALTER COLUMN ${columnName} TYPE TEXT`);
      }
    }

    // Zaměření (specialization) — one chosen specialization per obor value,
    // stored as a JSON object string in this entity-level column.
    for (const tableName of regionColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS field_specialization TEXT`);
    }

    // Úroveň (tier) — Bronze / Silver / Gold / VIP, one per subject.
    for (const tableName of regionColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS tier VARCHAR(50)`);
    }

    // IČO — the subject's Czech company registration number (8 digits),
    // checked against ARES in the app.
    for (const tableName of regionColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS ico VARCHAR(20)`);
    }

    // Lokalita coordinates — a JSON object keyed by the address, holding the
    // lat/lng/place_id of each address picked from Google Maps.
    for (const tableName of regionColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS location_geo TEXT`);
    }

    // The two nested subject trees, each a JSON array string (see the client's
    // hierarchy.ts):
    //   company_structure  Společnost → Obor → Zaměření
    //   region_structure   Kraj → Lokalita
    // The flat columns above (company_name / field / field_specialization and
    // region / location) stay as their derived mirrors, so every existing
    // reader keeps working and a record written by an older client is still
    // readable.
    for (const tableName of regionColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS company_structure TEXT`);
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS region_structure TEXT`);
    }

    // link_id — pairs a row with its counterpart(s) in the other sections
    // (Veřejné, Growth Club, Neveřejné) so they can be kept in sync. A row
    // can be linked to one or both other sections, sharing the same link_id.
    const linkIdColumnTables = [
      'client_entities', 'growth_client_entities', 'project_client_entities',
      'partner_entities', 'growth_partner_entities', 'project_partner_entities',
      'tiper_entities', 'growth_tiper_entities', 'project_tiper_entities',
      'client_commissions', 'growth_client_commissions', 'project_client_commissions',
      'partner_commissions', 'growth_partner_commissions', 'project_partner_commissions',
      'tiper_commissions', 'growth_tiper_commissions', 'project_tiper_commissions',
    ];

    for (const tableName of linkIdColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS link_id VARCHAR(64)`);
    }

    // deal_id — groups a client/partner/tiper commission trio WITHIN one section
    // (Veřejné, Growth Club or Neveřejné) into a single "deal". Unlike link_id
    // (which pairs the same subject across sections), deal_id connects the two
    // (or three) sides of one commission: who provides, who needs, who tipped.
    const dealIdColumnTables = [
      'client_commissions', 'growth_client_commissions', 'project_client_commissions',
      'partner_commissions', 'growth_partner_commissions', 'project_partner_commissions',
      'tiper_commissions', 'growth_tiper_commissions', 'project_tiper_commissions',
    ];

    for (const tableName of dealIdColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS deal_id VARCHAR(64)`);
    }

    // subject_id — groups the entity rows that are the SAME real-world subject
    // acting in different ROLES (a company registered as both a client and a
    // partner), across every section. Where link_id pairs one row with itself in
    // another section, subject_id pairs a client row with the partner/tipař row
    // standing for the same subject. See subject-identity.js.
    const subjectIdColumnTables = [
      'client_entities', 'growth_client_entities', 'project_client_entities',
      'partner_entities', 'growth_partner_entities', 'project_partner_entities',
      'tiper_entities', 'growth_tiper_entities', 'project_tiper_entities',
    ];

    for (const tableName of subjectIdColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS subject_id VARCHAR(64)`);
    }

    const activityActorColumnTables = [
      'partners',
      'clients',
      'tipers',
      'users',
      'future_functions',
      'partner_entities',
      'partner_commissions',
      'client_entities',
      'client_commissions',
      'tiper_entities',
      'tiper_commissions',
      'project_partner_entities',
      'project_partner_commissions',
      'project_client_entities',
      'project_client_commissions',
      'project_tiper_entities',
      'project_tiper_commissions',
      'growth_partner_entities',
      'growth_partner_commissions',
      'growth_client_entities',
      'growth_client_commissions',
      'growth_tiper_entities',
      'growth_tiper_commissions',
    ];

    for (const tableName of activityActorColumnTables) {
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS created_by_user_id INTEGER`);
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS updated_by_user_id INTEGER`);
      await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS field_activity JSONB DEFAULT '{}'::jsonb`);
    }

    await ensureDefaultPalettes(client);
    await ensureLegacyEntityCommissionMigration();

    // Jarvis's conversations. Before the safety layer, so the table gets its
    // guards on this boot.
    try {
      await installJarvisSchema(client);
    } catch (error) {
      console.error('✗ Jarvis schema could not be created:', error.message);
    }
    // Each user's own look of single elements (ui-styles/).
    try {
      await installUiStylesSchema(client);
    } catch (error) {
      console.error('✗ UI styles schema could not be created:', error.message);
    }

    // The finance overview's cost list, AI usage log and provider bills.
    try {
      await installFinanceSchema(client);
    } catch (error) {
      console.error('✗ Finance schema could not be created:', error.message);
    }

    // Úkoly and Hlášení chyb.
    try {
      await installTaskSchema(client);
      await installBugReportSchema(client);
    } catch (error) {
      console.error('✗ Tasks / bug report schema could not be created:', error.message);
    }

    // Change log, delete/truncate/drop guards and AI agent brakes. Runs last so
    // every table above gets its triggers. Never throws.
    await installSafetyLayer(client);

    console.log('✓ Database tables initialized');
  } catch (error) {
    console.error('Error initializing database:', error);
    throw error;
  } finally {
    client.release();
  }
}

async function ensureLegacyEntityCommissionMigration() {
  if (!USE_POSTGRES) return;

  const migrationConfigs = [
    {
      type: 'partner',
      legacyTable: 'partners',
      entityTable: 'partner_entities',
      commissionTable: 'partner_commissions',
      migrateRow: async (row) => {
        await db.createPartnerWithCommission(
          {
            status: row.status || 'accepted',
            company_name: row.company || row.name || 'Bez nazvu',
            field: row.field,
            location: row.location,
            info: row.info,
            first_name: row.name,
            phone: row.mobile,
          },
          {
            status: row.status || 'accepted',
            commission_value: row.commission,
          }
        );
      },
    },
    {
      type: 'client',
      legacyTable: 'clients',
      entityTable: 'client_entities',
      commissionTable: 'client_commissions',
      migrateRow: async (row) => {
        await db.createClientWithCommission(
          {
            status: row.status || 'accepted',
            company_name: row.company || row.name || 'Bez nazvu',
            field: row.field,
            location: row.location,
            info: row.info,
            first_name: row.name,
            phone: row.mobile,
          },
          {
            status: row.status || 'accepted',
            deadline: row.date,
          }
        );
      },
    },
    {
      type: 'tiper',
      legacyTable: 'tipers',
      entityTable: 'tiper_entities',
      commissionTable: 'tiper_commissions',
      migrateRow: async (row) => {
        const nameParts = String(row.name || 'Bez jmena').trim().split(/\s+/).filter(Boolean);
        const firstName = nameParts[0] || 'Bez';
        const lastName = nameParts.slice(1).join(' ') || null;

        await db.createTiperWithCommission(
          {
            status: row.status || 'accepted',
            company_name: row.company || null,
            first_name: firstName,
            last_name: lastName,
            field: row.field,
            location: row.location,
            info: row.info,
            phone: row.mobile,
          },
          {
            status: row.status || 'accepted',
            commission_value: row.commission,
          }
        );
      },
    },
  ];

  for (const config of migrationConfigs) {
    const [{ rows: legacyCountRows }, { rows: entityCountRows }, { rows: commissionCountRows }] = await Promise.all([
      pool.query(`SELECT COUNT(*)::INT AS count FROM ${config.legacyTable}`),
      pool.query(`SELECT COUNT(*)::INT AS count FROM ${config.entityTable}`),
      pool.query(`SELECT COUNT(*)::INT AS count FROM ${config.commissionTable}`),
    ]);

    const legacyCount = legacyCountRows[0]?.count ?? 0;
    const entityCount = entityCountRows[0]?.count ?? 0;
    const commissionCount = commissionCountRows[0]?.count ?? 0;

    if (legacyCount === 0 || entityCount > 0 || commissionCount > 0) {
      continue;
    }

    const { rows: legacyRows } = await pool.query(`SELECT * FROM ${config.legacyTable} ORDER BY id ASC`);
    console.log(`↺ Migrating ${legacyRows.length} legacy ${config.type} records into ${config.entityTable}/${config.commissionTable}`);

    for (const row of legacyRows) {
      await config.migrateRow(row);
    }

    console.log(`✓ Migrated legacy ${config.type} records`);
  }
}

async function ensureDefaultPalettes(client) {
  const { rows } = await client.query('SELECT COUNT(*)::INT AS count FROM color_palettes');
  const hasPalettes = rows[0]?.count > 0;

  const defaultPalettes = [
    {
      name: 'Walter Light',
      mode: 'light',
      colors: {
        primary: 'hsl(221, 83%, 55%)',
        accent: 'hsl(172, 66%, 45%)',
        background: 'hsl(210, 33%, 98%)',
        surface: 'hsl(0, 0%, 100%)',
        text: 'hsl(224, 33%, 16%)',
        muted: 'hsl(220, 12%, 46%)',
        border: 'hsl(214, 32%, 89%)'
      },
      typography: {
        heading: "'Inter', 'Segoe UI', system-ui, sans-serif",
        subheading: "'Poppins', 'Segoe UI', sans-serif",
        body: "'Inter', system-ui, sans-serif"
      },
      is_active: true
    },
    {
      name: 'Walter Dark',
      mode: 'dark',
      colors: {
        primary: 'hsl(217, 86%, 65%)',
        accent: 'hsl(162, 87%, 60%)',
        background: 'hsl(222, 47%, 11%)',
        surface: 'hsl(218, 39%, 14%)',
        text: 'hsl(210, 40%, 96%)',
        muted: 'hsl(215, 20%, 65%)',
        border: 'hsl(220, 23%, 28%)'
      },
      typography: {
        heading: "'Inter', 'Segoe UI', system-ui, sans-serif",
        subheading: "'Poppins', 'Segoe UI', sans-serif",
        body: "'Inter', system-ui, sans-serif"
      },
      is_active: true
    }
  ];

  if (!hasPalettes) {
    for (const palette of defaultPalettes) {
      await client.query(
        `INSERT INTO color_palettes (name, mode, colors, typography, is_active)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
         ON CONFLICT DO NOTHING`,
        [
          palette.name,
          palette.mode,
          JSON.stringify(palette.colors),
          JSON.stringify(palette.typography ?? {}),
          palette.is_active
        ]
      );
    }
    return;
  }

  const modes = ['light', 'dark'];
  for (const mode of modes) {
    const { rows: activeRows } = await client.query(
      'SELECT id FROM color_palettes WHERE mode = $1 AND is_active = true LIMIT 1',
      [mode]
    );

    if (activeRows.length === 0) {
      const { rows: firstRows } = await client.query(
        'SELECT id FROM color_palettes WHERE mode = $1 ORDER BY id LIMIT 1',
        [mode]
      );

      if (firstRows.length > 0) {
        await client.query(
          'UPDATE color_palettes SET is_active = (id = $1) WHERE mode = $2',
          [firstRows[0].id, mode]
        );
      } else {
        const fallback = defaultPalettes.find(p => p.mode === mode);
        if (fallback) {
          await client.query(
            `INSERT INTO color_palettes (name, mode, colors, is_active)
             VALUES ($1, $2, $3::jsonb, true)` ,
            [fallback.name, fallback.mode, JSON.stringify(fallback.colors)]
          );
        }
      }
    }
  }
}

function toDocumentResponse(row, { includeData = false } = {}) {
  if (!row) {
    return null;
  }

  const itemKind = row.item_kind ?? row.itemKind ?? ((row.mime_type ?? row.mimeType) === 'inode/directory' ? 'folder' : 'file');
  const parentIdRaw = row.parent_id ?? row.parentId;

  const base = {
    id: row.id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    itemKind,
    parentId: parentIdRaw == null ? null : Number(parentIdRaw),
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: typeof row.size_bytes === 'number' ? row.size_bytes : Number(row.size_bytes),
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? null,
    archivedAt: row.archived_at ?? null,
    labelColor: row.label_color ?? row.labelColor ?? null,
    noteId: row.note_id ?? null
  };

  if (includeData) {
    base.data = row.data;
  }

  return base;
}

const ENTITY_ACTIVITY_TABLES = {
  clients: ['client_entities', 'client_commissions'],
  partners: ['partner_entities', 'partner_commissions'],
  tipers: ['tiper_entities', 'tiper_commissions'],
  'project-clients': ['project_client_entities', 'project_client_commissions'],
  'project-partners': ['project_partner_entities', 'project_partner_commissions'],
  'project-tipers': ['project_tiper_entities', 'project_tiper_commissions'],
  'growth-clients': ['growth_client_entities', 'growth_client_commissions'],
  'growth-partners': ['growth_partner_entities', 'growth_partner_commissions'],
  'growth-tipers': ['growth_tiper_entities', 'growth_tiper_commissions'],
  'future-functions': ['future_functions']
};

async function touchEntityActivityRecords(entityType, entityId) {
  if (!USE_POSTGRES || Number.isNaN(Number(entityId))) {
    return;
  }

  const tables = ENTITY_ACTIVITY_TABLES[entityType] ?? [];
  if (tables.length === 0) {
    return;
  }

  await Promise.all(
    tables.map((table) =>
      pool.query(`UPDATE ${table} SET updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [entityId])
    )
  );
}

// The Společnost tree holds the same obor and zaměření values as the flat
// columns, and wins on read — so a catalog deletion has to be applied to it too,
// or the tree would put the dangling value straight back. Deletions are rare and
// the affected row counts small, so the trees are rewritten row by row rather
// than picked apart in SQL.
async function rewriteCompanyStructures(client, tableNames, transform) {
  for (const tableName of tableNames) {
    const { rows } = await client.query(
      `SELECT id, company_structure FROM ${tableName} WHERE company_structure LIKE '[%'`
    );

    for (const row of rows) {
      const next = transform(row.company_structure);
      if (next === row.company_structure) continue;
      await client.query(
        `UPDATE ${tableName} SET company_structure = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [next, row.id]
      );
    }
  }
}

async function replaceDeletedFieldOptionReferences(client, scope, value) {
  const normalizedScope = normalizeFieldOptionScope(scope);
  const normalizedValue = normalizeFieldOptionValue(value);
  if (!normalizedScope || !normalizedValue) {
    return;
  }

  const tableNames = getFieldOptionReplacementTables(normalizedScope);
  for (const tableName of tableNames) {
    await client.query(
      `UPDATE ${tableName}
          SET field = $1,
              updated_at = CURRENT_TIMESTAMP
        WHERE field = $2`,
      [REMOVED_FIELD_OPTION_LABEL, normalizedValue]
    );
  }

  await rewriteCompanyStructures(client, tableNames, (raw) =>
    renameFieldInCompanyStructure(raw, normalizedValue, REMOVED_FIELD_OPTION_LABEL)
  );
}

// When a specialization option is deleted, drop it from every subject's
// obor -> specialization map that had it selected (rather than leaving a
// dangling reference to a value that no longer exists in the catalog).
async function replaceDeletedFieldSpecializationOptionReferences(client, scope, fieldValue, value) {
  const normalizedScope = normalizeFieldOptionScope(scope);
  const normalizedField = normalizeFieldOptionValue(fieldValue);
  const normalizedValue = normalizeFieldOptionValue(value);
  if (!normalizedScope || !normalizedField || !normalizedValue) {
    return;
  }

  const tableNames = getFieldSpecializationReplacementTables(normalizedScope);
  for (const tableName of tableNames) {
    await client.query(
      `UPDATE ${tableName}
          SET field_specialization = CASE
                WHEN (field_specialization::jsonb - $1::text) = '{}'::jsonb THEN NULL
                ELSE (field_specialization::jsonb - $1::text)::text
              END,
              updated_at = CURRENT_TIMESTAMP
        WHERE field_specialization LIKE '{%'
          AND field_specialization::jsonb ->> $1 = $2`,
      [normalizedField, normalizedValue]
    );
  }

  await rewriteCompanyStructures(client, tableNames, (raw) =>
    removeSpecializationFromCompanyStructure(raw, normalizedField, normalizedValue)
  );
}

// Generic database operations
export const db = {
  // Execute raw query
  async query(text, params) {
    if (!USE_POSTGRES) return { rows: [] };
    return pool.query(text, params);
  },

  // Get all records from a table
  async getAll(table, filters = {}) {
    if (!USE_POSTGRES) return null; // Handled by JSON file logic
    
    let query = `SELECT * FROM ${table}`;
    const values = [];
    
    // Add WHERE clause for filters
    if (filters.status) {
      query += ` WHERE status = $1`;
      values.push(filters.status);
    }
    
    query += ` ORDER BY id`;
    
    const result = await pool.query(query, values);
    return result.rows;
  },

  // Get single record by ID
  async getById(table, id) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `SELECT * FROM ${table} WHERE id = $1`,
      [id]
    );
    return result.rows[0] || null;
  },

  // Get single record by an arbitrary column value (e.g. link_id lookups)
  async getByField(table, field, value) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `SELECT * FROM ${table} WHERE "${field}" = $1 LIMIT 1`,
      [value]
    );
    return result.rows[0] || null;
  },

  // Every record with this column value. Used where a value groups a set rather
  // than identifying one row — a deal_id, say, which any number of commissions
  // can share.
  async getAllByField(table, field, value) {
    if (!USE_POSTGRES) return [];

    const result = await pool.query(
      `SELECT * FROM ${table} WHERE "${field}" = $1 ORDER BY id`,
      [value]
    );
    return result.rows;
  },

  // Set the section-link pairing id directly, bypassing activity/updated_at
  // bookkeeping since this is internal plumbing, not a user-visible edit.
  async setLinkId(table, id, linkId) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `UPDATE ${table} SET link_id = $1 WHERE id = $2 RETURNING *`,
      [linkId, id]
    );
    return result.rows[0] || null;
  },

  // Set the deal-link grouping id directly (client/partner/tiper trio inside one
  // section). Same internal-plumbing rationale as setLinkId.
  async setDealId(table, id, dealId) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `UPDATE ${table} SET deal_id = $1 WHERE id = $2 RETURNING *`,
      [dealId, id]
    );
    return result.rows[0] || null;
  },

  // Set the subject-identity grouping id directly (the same subject acting as
  // client / partner / tipař). Same internal-plumbing rationale as setLinkId.
  async setSubjectId(table, id, subjectId) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `UPDATE ${table} SET subject_id = $1 WHERE id = $2 RETURNING *`,
      [subjectId, id]
    );
    return result.rows[0] || null;
  },

  // Create new record (supports explicit id for undo-recreation)
  async create(table, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    const nextData = withActivityActorFields(table, data, actorUserId, true);
    
    const hasExplicitId = nextData.id != null;
    const fields = Object.keys(nextData).filter(k => (k !== 'id' || hasExplicitId) && k !== 'created_at' && k !== 'updated_at');
    const values = fields.map(f => nextData[f]);
    const placeholders = fields.map((_, i) => `$${i + 1}`).join(', ');
    
    const query = `
      INSERT INTO ${table} (${fields.map(f => `"${f}"`).join(', ')}, updated_at)
      VALUES (${placeholders}, CURRENT_TIMESTAMP)
      RETURNING *
    `;
    
    const result = await pool.query(query, values);

    // Bump the serial sequence so future auto-IDs don't collide
    if (hasExplicitId) {
      try {
        await pool.query(
          `SELECT setval(pg_get_serial_sequence($1, 'id'), GREATEST((SELECT MAX(id) FROM ${table}), 1))`,
          [table]
        );
      } catch (_) { /* ignore if table has no serial sequence */ }
    }

    return result.rows[0];
  },

  // Update record
  async update(table, id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    let nextData = withActivityActorFields(table, data, actorUserId);
    if (ACTIVITY_ACTOR_TABLES.has(table)) {
      const current = await this.getById(table, id);
      nextData = { ...nextData, field_activity: computeFieldActivity(current, data, actorUserId) };
    }

    // Filter out id and PostgreSQL metadata fields
    const fields = Object.keys(nextData).filter(k => k !== 'id' && k !== 'created_at' && k !== 'updated_at');
    const values = fields.map(f => nextData[f]);
    const setClause = fields.map((f, i) => `"${f}" = $${i + 1}`).join(', ');
    
    const query = `
      UPDATE ${table}
      SET ${setClause}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $${fields.length + 1}
      RETURNING *
    `;
    
    const result = await pool.query(query, [...values, id]);
    return result.rows[0] || null;
  },

  // Delete record
  async delete(table, id) {
    if (!USE_POSTGRES) return null;
    
    const result = await pool.query(
      `DELETE FROM ${table} WHERE id = $1 RETURNING *`,
      [id]
    );
    return result.rows[0] || null;
  },

  // Does this subject still have a commission that is not archived? The archive
  // routes use it to decide whether the subject should follow its last
  // commission into the archive. Pending counts as active on purpose: a
  // commission waiting for approval has not been dealt with yet.
  async hasActiveCommissions(commissionTable, entityId) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `SELECT 1 FROM ${commissionTable} WHERE entity_id = $1 AND status IS DISTINCT FROM 'archived' LIMIT 1`,
      [entityId]
    );
    return result.rowCount > 0;
  },

  // Get database connection pool (for custom queries)
  getPool() {
    return pool;
  },

  // Check if using PostgreSQL
  isPostgres() {
    return USE_POSTGRES;
  },

  async getColorPalettes() {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      'SELECT * FROM color_palettes ORDER BY mode, id'
    );
    return result.rows;
  },

  async getFieldOptions(scope) {
    if (!USE_POSTGRES) return null;

    const catalogScope = getFieldOptionCatalogScope(scope);
    if (!catalogScope) {
      throw new Error('Invalid field option scope');
    }

    const result = await pool.query(
      `SELECT id, scope, value, created_at, updated_at
         FROM field_options
        WHERE scope = $1
        ORDER BY created_at ASC, id ASC`,
      [catalogScope]
    );
    return result.rows;
  },

  async createFieldOption(scope, value) {
    if (!USE_POSTGRES) return null;

    const catalogScope = getFieldOptionCatalogScope(scope);
    const normalizedValue = normalizeFieldOptionValue(value);
    if (!catalogScope || !normalizedValue) {
      throw new Error('Invalid field option payload');
    }

    const result = await pool.query(
      `INSERT INTO field_options (scope, value)
       VALUES ($1, $2)
       RETURNING id, scope, value, created_at, updated_at`,
      [catalogScope, normalizedValue]
    );

    return result.rows[0] ?? null;
  },

  async deleteFieldOption(id) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        `SELECT id, scope, value, created_at, updated_at
           FROM field_options
          WHERE id = $1`,
        [id]
      );

      if (rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const deletedOption = rows[0];

      await client.query('DELETE FROM field_options WHERE id = $1', [id]);
      await replaceDeletedFieldOptionReferences(client, deletedOption.scope, deletedOption.value);

      await client.query('COMMIT');
      return deletedOption;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  // --- Specialization ("Zaměření") options, scoped per obor value ---

  async getFieldSpecializationOptions(scope) {
    if (!USE_POSTGRES) return null;

    const catalogScope = getFieldOptionCatalogScope(scope);
    if (!catalogScope) {
      throw new Error('Invalid field option scope');
    }

    const result = await pool.query(
      `SELECT id, scope, field_value, value, created_at, updated_at
         FROM field_specialization_options
        WHERE scope = $1
        ORDER BY created_at ASC, id ASC`,
      [catalogScope]
    );
    return result.rows;
  },

  async createFieldSpecializationOption(scope, fieldValue, value) {
    if (!USE_POSTGRES) return null;

    const catalogScope = getFieldOptionCatalogScope(scope);
    const normalizedField = normalizeFieldOptionValue(fieldValue);
    const normalizedValue = normalizeFieldOptionValue(value);
    if (!catalogScope || !normalizedField || !normalizedValue) {
      throw new Error('Invalid specialization option payload');
    }

    const result = await pool.query(
      `INSERT INTO field_specialization_options (scope, field_value, value)
       VALUES ($1, $2, $3)
       RETURNING id, scope, field_value, value, created_at, updated_at`,
      [catalogScope, normalizedField, normalizedValue]
    );

    return result.rows[0] ?? null;
  },

  async deleteFieldSpecializationOption(id) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        `SELECT id, scope, field_value, value, created_at, updated_at
           FROM field_specialization_options
          WHERE id = $1`,
        [id]
      );

      if (rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const deletedOption = rows[0];

      await client.query('DELETE FROM field_specialization_options WHERE id = $1', [id]);
      await replaceDeletedFieldSpecializationOptionReferences(
        client,
        deletedOption.scope,
        deletedOption.field_value,
        deletedOption.value
      );

      await client.query('COMMIT');
      return deletedOption;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async createColorPalette({ name, mode, colors, typography, is_active }) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (is_active) {
        await client.query('UPDATE color_palettes SET is_active = false WHERE mode = $1', [mode]);
      }

      const result = await client.query(
        `INSERT INTO color_palettes (name, mode, colors, typography, is_active)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
         RETURNING *`,
        [name, mode, JSON.stringify(colors), JSON.stringify(typography ?? {}), Boolean(is_active)]
      );

      if (!is_active) {
        await client.query(
          `UPDATE color_palettes
             SET is_active = true
           WHERE id = $1
             AND NOT EXISTS (
               SELECT 1 FROM color_palettes WHERE mode = $2 AND is_active = true
             )`,
          [result.rows[0].id, mode]
        );
      }

      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async updateColorPalette(id, { name, colors, typography, is_active }) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const current = await client.query(
        'SELECT mode FROM color_palettes WHERE id = $1',
        [id]
      );

      if (current.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const mode = current.rows[0].mode;

      if (is_active) {
        await client.query('UPDATE color_palettes SET is_active = false WHERE mode = $1', [mode]);
      }

      const result = await client.query(
        `UPDATE color_palettes
           SET name = COALESCE($2, name),
               colors = COALESCE($3::jsonb, colors),
               typography = COALESCE($4::jsonb, typography),
               is_active = COALESCE($5, is_active),
               updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [
          id,
          name ?? null,
          colors ? JSON.stringify(colors) : null,
          typography ? JSON.stringify(typography) : null,
          typeof is_active === 'boolean' ? is_active : null
        ]
      );

      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      if (!is_active) {
        const { rows } = await client.query(
          'SELECT COUNT(*)::INT AS count FROM color_palettes WHERE mode = $1 AND is_active = true',
          [mode]
        );
        if (rows[0].count === 0) {
          await client.query(
            'UPDATE color_palettes SET is_active = true WHERE id = $1',
            [id]
          );
          result.rows[0].is_active = true;
        }
      }

      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async deleteColorPalette(id, userId) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: toDelete } = await client.query(
        'SELECT id, mode, is_active FROM user_palettes WHERE id = $1 AND user_id = $2',
        [id, userId]
      );

      if (toDelete.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const palette = toDelete[0];

      await client.query('DELETE FROM user_palettes WHERE id = $1 AND user_id = $2', [id, userId]);

      if (palette.is_active) {
        const { rows } = await client.query(
          'SELECT id FROM user_palettes WHERE mode = $1 AND user_id = $2 ORDER BY id LIMIT 1',
          [palette.mode, userId]
        );
        if (rows.length > 0) {
          await client.query(
            'UPDATE user_palettes SET is_active = true WHERE id = $1 AND user_id = $2',
            [rows[0].id, userId]
          );
        }
      }

      await client.query('COMMIT');
      return palette;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async activateColorPalette(id, userId) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        'SELECT mode FROM user_palettes WHERE id = $1 AND user_id = $2',
        [id, userId]
      );

      if (rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const mode = rows[0].mode;

      await client.query(
        'UPDATE user_palettes SET is_active = false WHERE mode = $1 AND user_id = $2',
        [mode, userId]
      );

      const result = await client.query(
        'UPDATE user_palettes SET is_active = true, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2 RETURNING *',
        [id, userId]
      );

      await client.query('COMMIT');
      return result.rows[0] ?? null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async getActivePalettes() {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `SELECT * FROM color_palettes
        WHERE is_active = true
        ORDER BY mode`
    );
    return result.rows;
  },

  async getActivePaletteByMode(mode) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      'SELECT * FROM color_palettes WHERE mode = $1 AND is_active = true LIMIT 1',
      [mode]
    );
    return result.rows[0] ?? null;
  },

  async getDocuments(entityType, entityId, { includeArchived = false } = {}) {
    if (!USE_POSTGRES) return null;

    const archivedFilter = includeArchived ? '' : ' AND archived_at IS NULL';
    const result = await pool.query(
      `SELECT id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id
         FROM documents
        WHERE entity_type = $1 AND entity_id = $2${archivedFilter}
        ORDER BY CASE WHEN item_kind = 'folder' THEN 0 ELSE 1 END, LOWER(filename) ASC, created_at DESC`,
      [entityType, entityId]
    );

    return result.rows.map((row) => toDocumentResponse(row));
  },

  async getDocumentById(id, { includeData = false } = {}) {
    if (!USE_POSTGRES) return null;

    const columns = includeData
      ? 'id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id, data'
      : 'id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id';

    const result = await pool.query(
      `SELECT ${columns} FROM documents WHERE id = $1`,
      [id]
    );

    return toDocumentResponse(result.rows[0], { includeData });
  },

  async createDocument(entityType, entityId, { filename, mimeType, sizeBytes, buffer, noteId, parentId }) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `INSERT INTO documents (entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, data, note_id)
       VALUES ($1, $2, 'file', $3, $4, $5, $6, $7, $8)
       RETURNING id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id`,
      [entityType, entityId, parentId ?? null, filename, mimeType, sizeBytes, buffer, noteId || null]
    );

    await touchEntityActivityRecords(entityType, entityId);

    return toDocumentResponse(result.rows[0]);
  },

  async createDocumentFolder(entityType, entityId, { name, parentId }) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `INSERT INTO documents (entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, data)
       VALUES ($1, $2, 'folder', $3, $4, 'inode/directory', 0, $5)
       RETURNING id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id`,
      [entityType, entityId, parentId ?? null, name, Buffer.alloc(0)]
    );

    await touchEntityActivityRecords(entityType, entityId);

    return toDocumentResponse(result.rows[0]);
  },

  async updateDocumentItem(id, { filename, parentId, labelColor }) {
    if (!USE_POSTGRES) return null;

    const updates = [];
    const values = [];

    if (filename !== undefined) {
      values.push(filename);
      updates.push(`filename = $${values.length}`);
    }

    if (parentId !== undefined) {
      values.push(parentId);
      updates.push(`parent_id = $${values.length}`);
    }

    if (labelColor !== undefined) {
      values.push(labelColor);
      updates.push(`label_color = $${values.length}`);
    }

    if (updates.length === 0) {
      return this.getDocumentById(id);
    }

    values.push(id);

    const result = await pool.query(
      `UPDATE documents
          SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP
        WHERE id = $${values.length}
    RETURNING id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id`,
      values
    );

    const updated = result.rows[0];
    if (updated) {
      await touchEntityActivityRecords(updated.entity_type, updated.entity_id);
    }

    return toDocumentResponse(updated);
  },

  async isDocumentDescendant(ancestorId, descendantId) {
    if (!USE_POSTGRES) return false;

    const result = await pool.query(
      `WITH RECURSIVE document_tree AS (
         SELECT id, parent_id
           FROM documents
          WHERE id = $1
         UNION ALL
         SELECT d.id, d.parent_id
           FROM documents d
           INNER JOIN document_tree dt ON d.parent_id = dt.id
       )
       SELECT 1
         FROM document_tree
        WHERE id = $2
        LIMIT 1`,
      [ancestorId, descendantId]
    );

    return result.rows.length > 0;
  },

  async deleteDocument(id) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `WITH RECURSIVE document_tree AS (
         SELECT id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id
           FROM documents
          WHERE id = $1
         UNION ALL
         SELECT d.id, d.entity_type, d.entity_id, d.item_kind, d.parent_id, d.filename, d.mime_type, d.size_bytes, d.created_at, d.updated_at, d.archived_at, d.label_color, d.note_id
           FROM documents d
           INNER JOIN document_tree dt ON d.parent_id = dt.id
       )
       DELETE FROM documents
        WHERE id IN (SELECT id FROM document_tree)
    RETURNING id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id`,
      [id]
    );

    const deleted = result.rows.find((row) => Number(row.id) === Number(id)) ?? result.rows[0];
    if (deleted) {
      await touchEntityActivityRecords(deleted.entity_type, deleted.entity_id);
    }

    return toDocumentResponse(deleted);
  },

  async archiveDocument(id) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `UPDATE documents
         SET archived_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND archived_at IS NULL
   RETURNING id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id`,
      [id]
    );

    const archived = result.rows[0];
    if (archived) {
      await touchEntityActivityRecords(archived.entity_type, archived.entity_id);
    }

    return toDocumentResponse(archived);
  },

  async unarchiveDocument(id) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `UPDATE documents
         SET archived_at = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND archived_at IS NOT NULL
   RETURNING id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id`,
      [id]
    );

    const unarchived = result.rows[0];
    if (unarchived) {
      await touchEntityActivityRecords(unarchived.entity_type, unarchived.entity_id);
    }

    return toDocumentResponse(unarchived);
  },

  async getNotes(entityType, entityId) {
    if (!USE_POSTGRES) return null;

    const notesResult = await pool.query(
      `SELECT id, entity_type, entity_id, content, author, created_at, updated_at
         FROM notes
        WHERE entity_type = $1 AND entity_id = $2
        ORDER BY created_at DESC`,
      [entityType, entityId]
    );

    // Fetch all documents linked to these notes in one query
    const noteIds = notesResult.rows.map(r => r.id);
    let docsByNoteId = {};
    if (noteIds.length > 0) {
      const docsResult = await pool.query(
        `SELECT id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id
           FROM documents
          WHERE note_id = ANY($1::int[])`,
        [noteIds]
      );
      for (const doc of docsResult.rows) {
        const nid = doc.note_id;
        if (!docsByNoteId[nid]) docsByNoteId[nid] = [];
        docsByNoteId[nid].push(toDocumentResponse(doc));
      }
    }

    return notesResult.rows.map(row => ({
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      content: row.content,
      author: row.author,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      attachments: docsByNoteId[row.id] || []
    }));
  },

  async createNote(entityType, entityId, { content, author }) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `INSERT INTO notes (entity_type, entity_id, content, author)
       VALUES ($1, $2, $3, $4)
       RETURNING id, entity_type, entity_id, content, author, created_at, updated_at`,
      [entityType, entityId, content, author]
    );

    await touchEntityActivityRecords(entityType, entityId);

    const row = result.rows[0];
    return {
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      content: row.content,
      author: row.author,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      attachments: []
    };
  },

  async updateNote(id, { content }) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `UPDATE notes
          SET content = $2,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      RETURNING id, entity_type, entity_id, content, author, created_at, updated_at`,
      [id, content]
    );

    const row = result.rows[0];
    if (!row) return null;

    await touchEntityActivityRecords(row.entity_type, row.entity_id);

    const docsResult = await pool.query(
      `SELECT id, entity_type, entity_id, item_kind, parent_id, filename, mime_type, size_bytes, created_at, updated_at, archived_at, label_color, note_id
         FROM documents
        WHERE note_id = $1`,
      [id]
    );

    return {
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      content: row.content,
      author: row.author,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      attachments: docsResult.rows.map((doc) => toDocumentResponse(doc))
    };
  },

  async getNoteById(id) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `SELECT id, entity_type, entity_id, content, author, created_at, updated_at
         FROM notes
        WHERE id = $1`,
      [id]
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      content: row.content,
      author: row.author,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  },

  async deleteNote(id) {
    if (!USE_POSTGRES) return null;

    const result = await pool.query(
      `DELETE FROM notes WHERE id = $1 RETURNING id, entity_type, entity_id`,
      [id]
    );

    const deleted = result.rows[0] || null;
    if (deleted) {
      await touchEntityActivityRecords(deleted.entity_type, deleted.entity_id);
    }

    return deleted;
  },

  // Approve a pending record (change status to accepted)
  async approve(table, id, actorUserId) {
    if (!USE_POSTGRES) return null;

    const normalizedActorUserId = toActivityActorUserId(actorUserId);
    const setClauses = ["status = 'accepted'", 'updated_at = CURRENT_TIMESTAMP'];
    const params = [id];

    if (ACTIVITY_ACTOR_TABLES.has(table) && normalizedActorUserId) {
      setClauses.push('updated_by_user_id = $2');
      params.push(normalizedActorUserId);
    }
    
    const result = await pool.query(
      `UPDATE ${table} SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
      params
    );
    return result.rows[0] || null;
  },

  // Archive a record (mark for removal)
  async archive(table, id, actorUserId) {
    if (!USE_POSTGRES) return null;

    const normalizedActorUserId = toActivityActorUserId(actorUserId);
    const setClauses = ["status = 'archived'", 'updated_at = CURRENT_TIMESTAMP'];
    const params = [id];

    if (ACTIVITY_ACTOR_TABLES.has(table) && normalizedActorUserId) {
      setClauses.push('updated_by_user_id = $2');
      params.push(normalizedActorUserId);
    }

    const result = await pool.query(
      `UPDATE ${table} SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
      params
    );
    return result.rows[0] || null;
  },

  // Restore a record from archive (back to accepted)
  async restore(table, id, actorUserId) {
    if (!USE_POSTGRES) return null;

    const normalizedActorUserId = toActivityActorUserId(actorUserId);
    const setClauses = ["status = 'accepted'", 'updated_at = CURRENT_TIMESTAMP'];
    const params = [id];

    if (ACTIVITY_ACTOR_TABLES.has(table) && normalizedActorUserId) {
      setClauses.push('updated_by_user_id = $2');
      params.push(normalizedActorUserId);
    }

    const result = await pool.query(
      `UPDATE ${table} SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
      params
    );
    return result.rows[0] || null;
  },

  // =========================================================================
  // ENTITY-COMMISSION OPERATIONS
  // =========================================================================

  /**
   * Generate next entity ID (P001, K001, T001)
   */
  async getNextEntityId(entityType) {
    if (!USE_POSTGRES) return null;

    const prefixMap = {
      partner: 'P',
      client: 'K',
      tiper: 'T',
      project_partner: 'PP',
      project_client: 'PK',
      project_tiper: 'PT',
      growth_partner: 'GP',
      growth_client: 'GK',
      growth_tiper: 'GT'
    };
    const prefix = prefixMap[entityType];
    if (!prefix) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      
      // Get and increment counter
      const { rows } = await client.query(
        `INSERT INTO entity_counters (entity_type, next_number)
         VALUES ($1, 1)
         ON CONFLICT (entity_type) DO UPDATE SET next_number = entity_counters.next_number + 1
         RETURNING next_number - 1 AS current_number`,
        [entityType]
      );
      
      // If this was an insert, current_number will be 0, we want 1
      let num = rows[0]?.current_number ?? 0;
      if (num === 0) {
        const { rows: updated } = await client.query(
          `UPDATE entity_counters SET next_number = 2 WHERE entity_type = $1 RETURNING next_number - 1 AS current_number`,
          [entityType]
        );
        num = updated[0]?.current_number ?? 1;
      }
      
      await client.query('COMMIT');
      return `${prefix}${String(num).padStart(3, '0')}`;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  /**
   * Get next commission number for an entity
   */
  async getNextCommissionNumber(entityTablePrefix, entityId) {
    if (!USE_POSTGRES) return null;

    const commissionTable = `${entityTablePrefix}_commissions`;
    const { rows } = await pool.query(
      `SELECT COALESCE(MAX(
         CASE
           WHEN commission_id ~ ('^' || $1 || '-[0-9]+$')
             THEN split_part(commission_id, '-', 2)::INT
           ELSE NULL
         END
       ), 0) + 1 AS next_num
       FROM ${commissionTable}
       WHERE entity_code = $1 OR commission_id LIKE $2`,
      [entityId, `${entityId}-%`]
    );
    return rows[0]?.next_num ?? 1;
  },

  // =========================================================================
  // PARTNER ENTITY OPERATIONS
  // =========================================================================

  async getPartnerEntities(filters = {}) {
    if (!USE_POSTGRES) return null;
    let query = 'SELECT * FROM partner_entities';
    const values = [];
    if (filters.status) {
      query += ' WHERE status = $1';
      values.push(filters.status);
    }
    query += ' ORDER BY entity_id';
    const { rows } = await pool.query(query, values);
    return rows;
  },

  async getPartnerEntityById(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('SELECT * FROM partner_entities WHERE id = $1', [id]);
    return rows[0] || null;
  },

  async getPartnerEntityByCode(entityCode) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('SELECT * FROM partner_entities WHERE entity_id = $1', [entityCode]);
    return rows[0] || null;
  },

  async createPartnerEntity(data, actorUserId) {
    if (!USE_POSTGRES) return null;

    const entityId = await this.getNextEntityId('partner');
    const { rows } = await pool.query(
      `INSERT INTO partner_entities (entity_id, status, company_name, field, location, region, info, category, first_name, last_name, email, phone, website, assigned_to, assigned_user_ids, field_specialization, tier, location_geo, company_structure, region_structure, ico)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING *`,
      [entityId, data.status || 'accepted', data.company_name, data.field, data.location, data.region ?? null, data.info, data.category, data.first_name, data.last_name, data.email, data.phone, data.website, data.assigned_to ?? null, data.assigned_user_ids ?? [], data.field_specialization ?? null, data.tier ?? null, data.location_geo ?? null, data.company_structure ?? null, data.region_structure ?? null, data.ico ?? null]
    );
    return applyCreateActor('partner_entities', rows[0], actorUserId);
  },

  async updatePartnerEntity(id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    data = withUpdateActivityFields('partner_entities', await this.getPartnerEntityById(id), data, actorUserId);
    const fields = Object.keys(data).filter(k => k !== 'id' && k !== 'entity_id' && k !== 'created_at' && k !== 'updated_at');
    if (fields.length === 0) return this.getPartnerEntityById(id);

    const values = fields.map(f => data[f]);
    const setClause = fields.map((f, i) => `${f} = $${i + 1}`).join(', ');

    const { rows } = await pool.query(
      `UPDATE partner_entities SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $${fields.length + 1} RETURNING *`,
      [...values, id]
    );
    return rows[0] || null;
  },

  async deletePartnerEntity(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('DELETE FROM partner_entities WHERE id = $1 RETURNING *', [id]);
    return rows[0] || null;
  },

  // =========================================================================
  // PARTNER COMMISSION OPERATIONS
  // =========================================================================

  async getPartnerCommissions(filters = {}) {
    if (!USE_POSTGRES) return null;

    let query = `
      SELECT 
        c.*,
        e.entity_id as e_entity_id,
        e.company_name as e_company_name,
        e.field as e_field,
        e.field_specialization as e_field_specialization,
        e.company_structure as e_company_structure,
        e.region_structure as e_region_structure,
        e.tier as e_tier,
        e.location_geo as e_location_geo,
        e.location as e_location,
        e.region as e_region,
        e.info as e_info,
        e.category as e_category,
        e.first_name as e_first_name,
        e.last_name as e_last_name,
        e.email as e_email,
        e.phone as e_phone,
        e.website as e_website,
        e.ico as e_ico
      FROM partner_commissions c
      JOIN partner_entities e ON c.entity_id = e.id
    `;
    
    const values = [];
    if (filters.status) {
      query += ' WHERE c.status = $1';
      values.push(filters.status);
    }
    query += ' ORDER BY c.commission_id';

    const { rows } = await pool.query(query, values);
    return rows.map(row => ({
      // Commission data
      id: row.id,
      commission_id: row.commission_id,
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      status: row.status,
      position: row.position,
      budget: row.budget,
      state: row.state,
      assigned_to: row.assigned_to,
      assigned_user_ids: row.assigned_user_ids ?? [],
      field: row.field,
      service_position: row.service_position,
      location: row.location,
      info: row.info,
      category: row.category,
      deadline: row.deadline,
      priority: row.priority,
      phone: row.phone,
      commission_value: row.commission_value,
      is_tipped: row.is_tipped,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id,
      updated_by_user_id: row.updated_by_user_id,
      field_activity: row.field_activity,
      // Entity data (prefixed)
      entity_company_name: row.e_company_name,
      entity_field: row.e_field,
      entity_field_specialization: row.e_field_specialization,
      entity_company_structure: row.e_company_structure,
      entity_region_structure: row.e_region_structure,
      entity_tier: row.e_tier,
      entity_location_geo: row.e_location_geo,
      entity_location: row.e_location,
      entity_region: row.e_region,
      entity_info: row.e_info,
      entity_category: row.e_category,
      entity_first_name: row.e_first_name,
      entity_last_name: row.e_last_name,
      entity_email: row.e_email,
      entity_phone: row.e_phone,
      entity_website: row.e_website,
      entity_ico: row.e_ico
    }));
  },

  async getPartnerCommissionById(id) {
    if (!USE_POSTGRES) return null;

    const { rows } = await pool.query(
      `SELECT 
        c.*,
        e.entity_id as e_entity_id,
        e.company_name as e_company_name,
        e.field as e_field,
        e.field_specialization as e_field_specialization,
        e.company_structure as e_company_structure,
        e.region_structure as e_region_structure,
        e.tier as e_tier,
        e.location_geo as e_location_geo,
        e.location as e_location,
        e.region as e_region,
        e.info as e_info,
        e.category as e_category,
        e.first_name as e_first_name,
        e.last_name as e_last_name,
        e.email as e_email,
        e.phone as e_phone,
        e.website as e_website,
        e.ico as e_ico
      FROM partner_commissions c
      JOIN partner_entities e ON c.entity_id = e.id
      WHERE c.id = $1`,
      [id]
    );
    
    if (!rows[0]) return null;
    const row = rows[0];
    
    return {
      id: row.id,
      commission_id: row.commission_id,
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      status: row.status,
      position: row.position,
      budget: row.budget,
      state: row.state,
      assigned_to: row.assigned_to,
      assigned_user_ids: row.assigned_user_ids ?? [],
      field: row.field,
      service_position: row.service_position,
      location: row.location,
      info: row.info,
      category: row.category,
      deadline: row.deadline,
      priority: row.priority,
      phone: row.phone,
      commission_value: row.commission_value,
      is_tipped: row.is_tipped,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id,
      updated_by_user_id: row.updated_by_user_id,
      field_activity: row.field_activity,
      entity_company_name: row.e_company_name,
      entity_field: row.e_field,
      entity_field_specialization: row.e_field_specialization,
      entity_company_structure: row.e_company_structure,
      entity_region_structure: row.e_region_structure,
      entity_tier: row.e_tier,
      entity_location_geo: row.e_location_geo,
      entity_location: row.e_location,
      entity_region: row.e_region,
      entity_info: row.e_info,
      entity_category: row.e_category,
      entity_first_name: row.e_first_name,
      entity_last_name: row.e_last_name,
      entity_email: row.e_email,
      entity_phone: row.e_phone,
      entity_website: row.e_website,
      entity_ico: row.e_ico
    };
  },

  async createPartnerCommission(entityInternalId, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    // Get entity code
    const entity = await this.getPartnerEntityById(entityInternalId);
    if (!entity) throw new Error('Partner entity not found');

    const commissionNum = await this.getNextCommissionNumber('partner', entity.entity_id);
    const commissionId = `${entity.entity_id}-${String(commissionNum).padStart(3, '0')}`;

    const { rows } = await pool.query(
      `INSERT INTO partner_commissions 
        (commission_id, entity_id, entity_code, status, position, budget, state, assigned_to, assigned_user_ids, field, service_position, location, info, category, deadline, priority, phone, commission_value, is_tipped, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING *`,
      [commissionId, entityInternalId, entity.entity_id, data.status || 'pending', data.position, data.budget, data.state, data.assigned_to, data.assigned_user_ids ?? [], data.field, data.service_position, data.location, data.info, data.category, data.deadline, data.priority, data.phone, data.commission_value, data.is_tipped || false, data.notes]
    );
    return applyCreateActor('partner_commissions', rows[0], actorUserId);
  },

  async updatePartnerCommission(id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    data = withUpdateActivityFields('partner_commissions', await this.getPartnerCommissionById(id), data, actorUserId);
    const fields = Object.keys(data).filter(k =>
      k !== 'id' && k !== 'commission_id' && k !== 'entity_id' && k !== 'entity_code' &&
      k !== 'created_at' && k !== 'updated_at' && !k.startsWith('entity_')
    );
    if (fields.length === 0) return this.getPartnerCommissionById(id);

    const values = fields.map(f => data[f]);
    const setClause = fields.map((f, i) => `${f} = $${i + 1}`).join(', ');

    await pool.query(
      `UPDATE partner_commissions SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $${fields.length + 1}`,
      [...values, id]
    );
    return this.getPartnerCommissionById(id);
  },

  async deletePartnerCommission(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('DELETE FROM partner_commissions WHERE id = $1 RETURNING *', [id]);
    return rows[0] || null;
  },

  // =========================================================================
  // CLIENT ENTITY OPERATIONS
  // =========================================================================

  async getClientEntities(filters = {}) {
    if (!USE_POSTGRES) return null;
    let query = 'SELECT * FROM client_entities';
    const values = [];
    if (filters.status) {
      query += ' WHERE status = $1';
      values.push(filters.status);
    }
    query += ' ORDER BY entity_id';
    const { rows } = await pool.query(query, values);
    return rows;
  },

  async getClientEntityById(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('SELECT * FROM client_entities WHERE id = $1', [id]);
    return rows[0] || null;
  },

  async getClientEntityByCode(entityCode) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('SELECT * FROM client_entities WHERE entity_id = $1', [entityCode]);
    return rows[0] || null;
  },

  async createClientEntity(data, actorUserId) {
    if (!USE_POSTGRES) return null;

    const entityId = await this.getNextEntityId('client');
    const { rows } = await pool.query(
      `INSERT INTO client_entities (entity_id, status, company_name, field, service, location, region, info, category, budget, first_name, last_name, email, phone, website, assigned_to, assigned_user_ids, field_specialization, tier, location_geo, company_structure, region_structure, ico)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
       RETURNING *`,
      [entityId, data.status || 'accepted', data.company_name, data.field, data.service, data.location, data.region ?? null, data.info, data.category, data.budget, data.first_name, data.last_name, data.email, data.phone, data.website, data.assigned_to ?? null, data.assigned_user_ids ?? [], data.field_specialization ?? null, data.tier ?? null, data.location_geo ?? null, data.company_structure ?? null, data.region_structure ?? null, data.ico ?? null]
    );
    return applyCreateActor('client_entities', rows[0], actorUserId);
  },

  async updateClientEntity(id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    data = withUpdateActivityFields('client_entities', await this.getClientEntityById(id), data, actorUserId);
    const fields = Object.keys(data).filter(k => k !== 'id' && k !== 'entity_id' && k !== 'created_at' && k !== 'updated_at');
    if (fields.length === 0) return this.getClientEntityById(id);

    const values = fields.map(f => data[f]);
    const setClause = fields.map((f, i) => `${f} = $${i + 1}`).join(', ');

    const { rows } = await pool.query(
      `UPDATE client_entities SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $${fields.length + 1} RETURNING *`,
      [...values, id]
    );
    return rows[0] || null;
  },

  async deleteClientEntity(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('DELETE FROM client_entities WHERE id = $1 RETURNING *', [id]);
    return rows[0] || null;
  },

  // =========================================================================
  // CLIENT COMMISSION OPERATIONS
  // =========================================================================

  async getClientCommissions(filters = {}) {
    if (!USE_POSTGRES) return null;

    let query = `
      SELECT 
        c.*,
        e.entity_id as e_entity_id,
        e.company_name as e_company_name,
        e.field as e_field,
        e.field_specialization as e_field_specialization,
        e.company_structure as e_company_structure,
        e.region_structure as e_region_structure,
        e.tier as e_tier,
        e.location_geo as e_location_geo,
        e.service as e_service,
        e.location as e_location,
        e.region as e_region,
        e.info as e_info,
        e.category as e_category,
        e.budget as e_budget,
        e.first_name as e_first_name,
        e.last_name as e_last_name,
        e.email as e_email,
        e.phone as e_phone,
        e.website as e_website,
        e.ico as e_ico
      FROM client_commissions c
      JOIN client_entities e ON c.entity_id = e.id
    `;
    
    const values = [];
    if (filters.status) {
      query += ' WHERE c.status = $1';
      values.push(filters.status);
    }
    query += ' ORDER BY c.commission_id';

    const { rows } = await pool.query(query, values);
    return rows.map(row => ({
      id: row.id,
      commission_id: row.commission_id,
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      status: row.status,
      position: row.position,
      budget: row.budget,
      state: row.state,
      assigned_to: row.assigned_to,
      assigned_user_ids: row.assigned_user_ids ?? [],
      field: row.field,
      service_position: row.service_position,
      location: row.location,
      info: row.info,
      category: row.category,
      deadline: row.deadline,
      priority: row.priority,
      phone: row.phone,
      commission_value: row.commission_value,
      is_tipped: row.is_tipped,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id,
      updated_by_user_id: row.updated_by_user_id,
      field_activity: row.field_activity,
      entity_company_name: row.e_company_name,
      entity_field: row.e_field,
      entity_field_specialization: row.e_field_specialization,
      entity_company_structure: row.e_company_structure,
      entity_region_structure: row.e_region_structure,
      entity_tier: row.e_tier,
      entity_location_geo: row.e_location_geo,
      entity_service: row.e_service,
      entity_location: row.e_location,
      entity_region: row.e_region,
      entity_info: row.e_info,
      entity_category: row.e_category,
      entity_budget: row.e_budget,
      entity_first_name: row.e_first_name,
      entity_last_name: row.e_last_name,
      entity_email: row.e_email,
      entity_phone: row.e_phone,
      entity_website: row.e_website,
      entity_ico: row.e_ico
    }));
  },

  async getClientCommissionById(id) {
    if (!USE_POSTGRES) return null;

    const { rows } = await pool.query(
      `SELECT 
        c.*,
        e.entity_id as e_entity_id,
        e.company_name as e_company_name,
        e.field as e_field,
        e.field_specialization as e_field_specialization,
        e.company_structure as e_company_structure,
        e.region_structure as e_region_structure,
        e.tier as e_tier,
        e.location_geo as e_location_geo,
        e.service as e_service,
        e.location as e_location,
        e.region as e_region,
        e.info as e_info,
        e.category as e_category,
        e.budget as e_budget,
        e.first_name as e_first_name,
        e.last_name as e_last_name,
        e.email as e_email,
        e.phone as e_phone,
        e.website as e_website,
        e.ico as e_ico
      FROM client_commissions c
      JOIN client_entities e ON c.entity_id = e.id
      WHERE c.id = $1`,
      [id]
    );
    
    if (!rows[0]) return null;
    const row = rows[0];
    
    return {
      id: row.id,
      commission_id: row.commission_id,
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      status: row.status,
      position: row.position,
      budget: row.budget,
      state: row.state,
      assigned_to: row.assigned_to,
      assigned_user_ids: row.assigned_user_ids ?? [],
      field: row.field,
      service_position: row.service_position,
      location: row.location,
      info: row.info,
      category: row.category,
      deadline: row.deadline,
      priority: row.priority,
      phone: row.phone,
      commission_value: row.commission_value,
      is_tipped: row.is_tipped,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id,
      updated_by_user_id: row.updated_by_user_id,
      field_activity: row.field_activity,
      entity_company_name: row.e_company_name,
      entity_field: row.e_field,
      entity_field_specialization: row.e_field_specialization,
      entity_company_structure: row.e_company_structure,
      entity_region_structure: row.e_region_structure,
      entity_tier: row.e_tier,
      entity_location_geo: row.e_location_geo,
      entity_service: row.e_service,
      entity_location: row.e_location,
      entity_region: row.e_region,
      entity_info: row.e_info,
      entity_category: row.e_category,
      entity_budget: row.e_budget,
      entity_first_name: row.e_first_name,
      entity_last_name: row.e_last_name,
      entity_email: row.e_email,
      entity_phone: row.e_phone,
      entity_website: row.e_website,
      entity_ico: row.e_ico
    };
  },

  async createClientCommission(entityInternalId, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    const entity = await this.getClientEntityById(entityInternalId);
    if (!entity) throw new Error('Client entity not found');

    const commissionNum = await this.getNextCommissionNumber('client', entity.entity_id);
    const commissionId = `${entity.entity_id}-${String(commissionNum).padStart(3, '0')}`;

    const { rows } = await pool.query(
      `INSERT INTO client_commissions 
        (commission_id, entity_id, entity_code, status, position, budget, state, assigned_to, assigned_user_ids, field, service_position, location, info, category, deadline, priority, phone, commission_value, is_tipped, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING *`,
      [commissionId, entityInternalId, entity.entity_id, data.status || 'pending', data.position, data.budget, data.state, data.assigned_to, data.assigned_user_ids ?? [], data.field, data.service_position, data.location, data.info, data.category, data.deadline, data.priority, data.phone, data.commission_value, data.is_tipped || false, data.notes]
    );
    return applyCreateActor('client_commissions', rows[0], actorUserId);
  },

  async updateClientCommission(id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    data = withUpdateActivityFields('client_commissions', await this.getClientCommissionById(id), data, actorUserId);
    const fields = Object.keys(data).filter(k =>
      k !== 'id' && k !== 'commission_id' && k !== 'entity_id' && k !== 'entity_code' &&
      k !== 'created_at' && k !== 'updated_at' && !k.startsWith('entity_')
    );
    if (fields.length === 0) return this.getClientCommissionById(id);

    const values = fields.map(f => data[f]);
    const setClause = fields.map((f, i) => `${f} = $${i + 1}`).join(', ');

    await pool.query(
      `UPDATE client_commissions SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $${fields.length + 1}`,
      [...values, id]
    );
    return this.getClientCommissionById(id);
  },

  async deleteClientCommission(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('DELETE FROM client_commissions WHERE id = $1 RETURNING *', [id]);
    return rows[0] || null;
  },

  // =========================================================================
  // TIPER ENTITY OPERATIONS
  // =========================================================================

  async getTiperEntities(filters = {}) {
    if (!USE_POSTGRES) return null;
    let query = 'SELECT * FROM tiper_entities';
    const values = [];
    if (filters.status) {
      query += ' WHERE status = $1';
      values.push(filters.status);
    }
    query += ' ORDER BY entity_id';
    const { rows } = await pool.query(query, values);
    return rows;
  },

  async getTiperEntityById(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('SELECT * FROM tiper_entities WHERE id = $1', [id]);
    return rows[0] || null;
  },

  async getTiperEntityByCode(entityCode) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('SELECT * FROM tiper_entities WHERE entity_id = $1', [entityCode]);
    return rows[0] || null;
  },

  async createTiperEntity(data, actorUserId) {
    if (!USE_POSTGRES) return null;

    const entityId = await this.getNextEntityId('tiper');
    const { rows } = await pool.query(
      `INSERT INTO tiper_entities (entity_id, status, company_name, first_name, last_name, field, location, region, info, category, email, phone, website, assigned_to, assigned_user_ids, field_specialization, tier, location_geo, company_structure, region_structure, ico)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING *`,
      [entityId, data.status || 'accepted', data.company_name, data.first_name, data.last_name, data.field, data.location, data.region ?? null, data.info, data.category, data.email, data.phone, data.website, data.assigned_to ?? null, data.assigned_user_ids ?? [], data.field_specialization ?? null, data.tier ?? null, data.location_geo ?? null, data.company_structure ?? null, data.region_structure ?? null, data.ico ?? null]
    );
    return applyCreateActor('tiper_entities', rows[0], actorUserId);
  },

  async updateTiperEntity(id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    data = withUpdateActivityFields('tiper_entities', await this.getTiperEntityById(id), data, actorUserId);
    const fields = Object.keys(data).filter(k => k !== 'id' && k !== 'entity_id' && k !== 'created_at' && k !== 'updated_at');
    if (fields.length === 0) return this.getTiperEntityById(id);

    const values = fields.map(f => data[f]);
    const setClause = fields.map((f, i) => `${f} = $${i + 1}`).join(', ');

    const { rows } = await pool.query(
      `UPDATE tiper_entities SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $${fields.length + 1} RETURNING *`,
      [...values, id]
    );
    return rows[0] || null;
  },

  async deleteTiperEntity(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('DELETE FROM tiper_entities WHERE id = $1 RETURNING *', [id]);
    return rows[0] || null;
  },

  // =========================================================================
  // TIPER COMMISSION OPERATIONS
  // =========================================================================

  async getTiperCommissions(filters = {}) {
    if (!USE_POSTGRES) return null;

    let query = `
      SELECT 
        c.*,
        e.entity_id as e_entity_id,
        e.company_name as e_company_name,
        e.first_name as e_first_name,
        e.last_name as e_last_name,
        e.field as e_field,
        e.field_specialization as e_field_specialization,
        e.company_structure as e_company_structure,
        e.region_structure as e_region_structure,
        e.tier as e_tier,
        e.location_geo as e_location_geo,
        e.location as e_location,
        e.region as e_region,
        e.info as e_info,
        e.category as e_category,
        e.email as e_email,
        e.phone as e_phone,
        e.website as e_website,
        e.ico as e_ico
      FROM tiper_commissions c
      JOIN tiper_entities e ON c.entity_id = e.id
    `;
    
    const values = [];
    if (filters.status) {
      query += ' WHERE c.status = $1';
      values.push(filters.status);
    }
    query += ' ORDER BY c.commission_id';

    const { rows } = await pool.query(query, values);
    return rows.map(row => ({
      id: row.id,
      commission_id: row.commission_id,
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      status: row.status,
      position: row.position,
      budget: row.budget,
      state: row.state,
      assigned_to: row.assigned_to,
      assigned_user_ids: row.assigned_user_ids ?? [],
      field: row.field,
      service_position: row.service_position,
      location: row.location,
      info: row.info,
      category: row.category,
      deadline: row.deadline,
      priority: row.priority,
      phone: row.phone,
      commission_value: row.commission_value,
      is_tipped: row.is_tipped,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id,
      updated_by_user_id: row.updated_by_user_id,
      field_activity: row.field_activity,
      entity_company_name: row.e_company_name,
      entity_first_name: row.e_first_name,
      entity_last_name: row.e_last_name,
      entity_field: row.e_field,
      entity_field_specialization: row.e_field_specialization,
      entity_company_structure: row.e_company_structure,
      entity_region_structure: row.e_region_structure,
      entity_tier: row.e_tier,
      entity_location_geo: row.e_location_geo,
      entity_location: row.e_location,
      entity_region: row.e_region,
      entity_info: row.e_info,
      entity_category: row.e_category,
      entity_email: row.e_email,
      entity_phone: row.e_phone,
      entity_website: row.e_website,
      entity_ico: row.e_ico
    }));
  },

  async getTiperCommissionById(id) {
    if (!USE_POSTGRES) return null;

    const { rows } = await pool.query(
      `SELECT 
        c.*,
        e.entity_id as e_entity_id,
        e.company_name as e_company_name,
        e.first_name as e_first_name,
        e.last_name as e_last_name,
        e.field as e_field,
        e.field_specialization as e_field_specialization,
        e.company_structure as e_company_structure,
        e.region_structure as e_region_structure,
        e.tier as e_tier,
        e.location_geo as e_location_geo,
        e.location as e_location,
        e.region as e_region,
        e.info as e_info,
        e.category as e_category,
        e.email as e_email,
        e.phone as e_phone,
        e.website as e_website,
        e.ico as e_ico
      FROM tiper_commissions c
      JOIN tiper_entities e ON c.entity_id = e.id
      WHERE c.id = $1`,
      [id]
    );
    
    if (!rows[0]) return null;
    const row = rows[0];
    
    return {
      id: row.id,
      commission_id: row.commission_id,
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      status: row.status,
      position: row.position,
      budget: row.budget,
      state: row.state,
      assigned_to: row.assigned_to,
      assigned_user_ids: row.assigned_user_ids ?? [],
      field: row.field,
      service_position: row.service_position,
      location: row.location,
      info: row.info,
      category: row.category,
      deadline: row.deadline,
      priority: row.priority,
      phone: row.phone,
      commission_value: row.commission_value,
      is_tipped: row.is_tipped,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
      created_by_user_id: row.created_by_user_id,
      updated_by_user_id: row.updated_by_user_id,
      field_activity: row.field_activity,
      entity_company_name: row.e_company_name,
      entity_first_name: row.e_first_name,
      entity_last_name: row.e_last_name,
      entity_field: row.e_field,
      entity_field_specialization: row.e_field_specialization,
      entity_company_structure: row.e_company_structure,
      entity_region_structure: row.e_region_structure,
      entity_tier: row.e_tier,
      entity_location_geo: row.e_location_geo,
      entity_location: row.e_location,
      entity_region: row.e_region,
      entity_info: row.e_info,
      entity_category: row.e_category,
      entity_email: row.e_email,
      entity_phone: row.e_phone,
      entity_website: row.e_website,
      entity_ico: row.e_ico
    };
  },

  async createTiperCommission(entityInternalId, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    const entity = await this.getTiperEntityById(entityInternalId);
    if (!entity) throw new Error('Tiper entity not found');

    const commissionNum = await this.getNextCommissionNumber('tiper', entity.entity_id);
    const commissionId = `${entity.entity_id}-${String(commissionNum).padStart(3, '0')}`;

    const { rows } = await pool.query(
      `INSERT INTO tiper_commissions 
        (commission_id, entity_id, entity_code, status, position, budget, state, assigned_to, assigned_user_ids, field, service_position, location, info, category, deadline, priority, phone, commission_value, is_tipped, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING *`,
      [commissionId, entityInternalId, entity.entity_id, data.status || 'pending', data.position, data.budget, data.state, data.assigned_to, data.assigned_user_ids ?? [], data.field, data.service_position, data.location, data.info, data.category, data.deadline, data.priority, data.phone, data.commission_value, data.is_tipped || false, data.notes]
    );
    return applyCreateActor('tiper_commissions', rows[0], actorUserId);
  },

  async updateTiperCommission(id, data, actorUserId) {
    if (!USE_POSTGRES) return null;

    data = withUpdateActivityFields('tiper_commissions', await this.getTiperCommissionById(id), data, actorUserId);
    const fields = Object.keys(data).filter(k =>
      k !== 'id' && k !== 'commission_id' && k !== 'entity_id' && k !== 'entity_code' &&
      k !== 'created_at' && k !== 'updated_at' && !k.startsWith('entity_')
    );
    if (fields.length === 0) return this.getTiperCommissionById(id);

    const values = fields.map(f => data[f]);
    const setClause = fields.map((f, i) => `${f} = $${i + 1}`).join(', ');

    await pool.query(
      `UPDATE tiper_commissions SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $${fields.length + 1}`,
      [...values, id]
    );
    return this.getTiperCommissionById(id);
  },

  async deleteTiperCommission(id) {
    if (!USE_POSTGRES) return null;
    const { rows } = await pool.query('DELETE FROM tiper_commissions WHERE id = $1 RETURNING *', [id]);
    return rows[0] || null;
  },

  // =========================================================================
  // COMBINED ENTITY + COMMISSION OPERATIONS
  // =========================================================================

  /**
   * Create a new partner with their first commission
   */
  async createPartnerWithCommission(entityData, commissionData, actorUserId) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Create entity
      const entity = await this.createPartnerEntity({
        ...entityData,
        status: entityData?.status || commissionData?.status || 'accepted'
      }, actorUserId);

      // Create first commission
      const commission = await this.createPartnerCommission(entity.id, commissionData, actorUserId);

      await client.query('COMMIT');
      return { entity, commission };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  /**
   * Create a new client with their first commission
   */
  async createClientWithCommission(entityData, commissionData, actorUserId) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const entity = await this.createClientEntity({
        ...entityData,
        status: entityData?.status || commissionData?.status || 'accepted'
      }, actorUserId);
      const commission = await this.createClientCommission(entity.id, commissionData, actorUserId);

      await client.query('COMMIT');
      return { entity, commission };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  /**
   * Create a new tiper with their first commission
   */
  async getConversations() {
    if (!USE_POSTGRES) return null;
    const result = await pool.query('SELECT * FROM conversations ORDER BY updated_at DESC');
    return result.rows.map(r => ({ id: r.id, title: r.title, messages: r.messages, createdAt: r.created_at, updatedAt: r.updated_at }));
  },

  async getConversationById(id) {
    if (!USE_POSTGRES) return null;
    const result = await pool.query('SELECT * FROM conversations WHERE id = $1', [id]);
    if (!result.rows[0]) return null;
    const r = result.rows[0];
    return { id: r.id, title: r.title, messages: r.messages, createdAt: r.created_at, updatedAt: r.updated_at };
  },

  async createConversation(data) {
    if (!USE_POSTGRES) return null;
    const { id, title, messages } = data;
    const result = await pool.query(
      'INSERT INTO conversations (id, title, messages) VALUES ($1, $2, $3) RETURNING *',
      [id, title, JSON.stringify(messages ?? [])]
    );
    const r = result.rows[0];
    return { id: r.id, title: r.title, messages: r.messages, createdAt: r.created_at, updatedAt: r.updated_at };
  },

  async updateConversation(id, data) {
    if (!USE_POSTGRES) return null;
    const fields = [];
    const values = [];
    let idx = 1;
    if (data.title !== undefined) { fields.push(`title = $${idx++}`); values.push(data.title); }
    if (data.messages !== undefined) { fields.push(`messages = $${idx++}`); values.push(JSON.stringify(data.messages)); }
    fields.push(`updated_at = $${idx++}`);
    values.push(new Date());
    values.push(id);
    const result = await pool.query(
      `UPDATE conversations SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
      values
    );
    if (!result.rows[0]) return null;
    const r = result.rows[0];
    return { id: r.id, title: r.title, messages: r.messages, createdAt: r.created_at, updatedAt: r.updated_at };
  },

  async deleteConversation(id) {
    if (!USE_POSTGRES) return null;
    const result = await pool.query('DELETE FROM conversations WHERE id = $1', [id]);
    return result.rowCount > 0;
  },

  async createTiperWithCommission(entityData, commissionData, actorUserId) {
    if (!USE_POSTGRES) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const entity = await this.createTiperEntity({
        ...entityData,
        status: entityData?.status || commissionData?.status || 'accepted'
      }, actorUserId);
      const commission = await this.createTiperCommission(entity.id, commissionData, actorUserId);

      await client.query('COMMIT');
      return { entity, commission };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
};

export default db;
