// /api/ui-styles: the signed-in user's own element changes. Jarvis writes
// here with the agent token, the Motivy screen as the user; both only ever
// reach the user's own row.

import { UiStyleError, applyChanges, buildCss, describeRules, fontsOf, restoreRules } from './rules.js';
import { createFileUiStyleStore, createPgUiStyleStore } from './store.js';

const MAX_CHANGES = 40;

const view = (rules) => ({ rules: describeRules(rules), css: buildCss(rules), fonts: fontsOf(rules) });

const isTouched = (value) =>
  Array.isArray(value) && value.length <= 200 && value.every((item) => item && typeof item.id === 'string' && (item.rule === null || typeof item.rule === 'object'));

export function registerUiStyleRoutes(app, { authenticateToken, pool, dataDir }) {
  const store = pool ? createPgUiStyleStore(pool) : createFileUiStyleStore(dataDir);
  const fail = (res, error) => {
    if (error instanceof UiStyleError) return res.status(error.status).json({ error: error.message });
    console.error('UI styles failed:', error);
    return res.status(500).json({ error: 'Úpravy prvků se nepodařilo uložit.' });
  };

  app.get('/api/ui-styles', authenticateToken, async (req, res) => {
    try {
      res.json(view(await store.list(Number(req.user.id))));
    } catch (error) {
      console.error('UI styles: loading failed:', error);
      res.status(500).json({ error: 'Úpravy prvků se nepodařilo načíst.' });
    }
  });

  // { set: [rule…], remove: [id…] | 'all' }. `before` / `after` are what an
  // undo sends back.
  app.post('/api/ui-styles/changes', authenticateToken, async (req, res) => {
    const set = req.body?.set ?? [];
    const remove = req.body?.remove ?? [];
    const removeOk = remove === 'all' || (Array.isArray(remove) && remove.length <= 200 && remove.every((id) => typeof id === 'string'));
    if (!Array.isArray(set) || set.length > MAX_CHANGES || !removeOk || (!set.length && !remove.length)) {
      return res.status(400).json({ error: 'Neplatný požadavek.' });
    }
    try {
      const result = await store.change(Number(req.user.id), (rules) => applyChanges(rules, { set, remove }));
      res.json({ ...view(result.rules), before: result.before, after: result.after });
    } catch (error) {
      fail(res, error);
    }
  });

  app.post('/api/ui-styles/restore', authenticateToken, async (req, res) => {
    const { before, after } = req.body ?? {};
    if (!isTouched(before) || !isTouched(after)) return res.status(400).json({ error: 'Neplatný požadavek.' });
    try {
      const result = await store.change(Number(req.user.id), (rules) => ({ rules: restoreRules(rules, { before, after }) }));
      res.json(view(result.rules));
    } catch (error) {
      fail(res, error);
    }
  });
}
