// One row per user: the list of their element changes (rules.js). Only their
// owner sees or changes them.

import fs from 'node:fs';
import path from 'node:path';
import { parseRules } from './rules.js';

export async function installUiStylesSchema(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS user_ui_styles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      rules JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

// change(userId, fn): fn gets the current rules and returns { rules, … }; the
// whole result comes back once it is saved.
export function createPgUiStyleStore(pool) {
  return {
    async list(userId) {
      const { rows } = await pool.query('SELECT rules FROM user_ui_styles WHERE user_id = $1', [userId]);
      return parseRules(rows[0]?.rules);
    },
    async change(userId, fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('INSERT INTO user_ui_styles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
        const { rows } = await client.query('SELECT rules FROM user_ui_styles WHERE user_id = $1 FOR UPDATE', [userId]);
        const result = fn(parseRules(rows[0]?.rules));
        await client.query('UPDATE user_ui_styles SET rules = $2::jsonb, updated_at = now() WHERE user_id = $1', [
          userId,
          JSON.stringify(result.rules),
        ]);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

export function createFileUiStyleStore(dataDir) {
  const file = path.join(dataDir, 'ui-styles.json');
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return {};
    }
  };
  return {
    async list(userId) {
      return parseRules(read()[userId]);
    },
    async change(userId, fn) {
      const all = read();
      const result = fn(parseRules(all[userId]));
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...all, [userId]: result.rules }), 'utf8');
      return result;
    },
  };
}
