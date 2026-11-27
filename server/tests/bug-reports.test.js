// Hlášení chyb: who may edit a report (bugs/routes.js), what an edit may
// contain, and adding / removing screenshots in the JSON store (bugs/store.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canEditReport, canTriage, editRefusal, unsupportedScreenshot, updateInput } from '../bugs/routes.js';
import { createFileBugReportStore } from '../bugs/store.js';

const admin = { id: 1, role: 'admin' };
const manager = { id: 2, role: 'manager' };
const author = { id: 3, role: 'salesman' };
const colleague = { id: 4, role: 'salesman' };
const viewerAuthor = { id: 5, role: 'viewer' };
const report = { id: 10, reporterUserId: 3, status: 'in_progress' };

test('admins and managers triage; nobody else', () => {
  assert.equal(canTriage(admin), true);
  assert.equal(canTriage(manager), true);
  assert.equal(canTriage(author), false);
  // Roles are compared as stored: "Admin" is not an admin.
  assert.equal(canTriage({ id: 9, role: 'Admin' }), false);
});

test('a report is edited by its author and by whoever triages', () => {
  assert.equal(canEditReport(admin, report), true);
  assert.equal(canEditReport(manager, report), true);
  assert.equal(canEditReport(author, report), true);
  assert.equal(canEditReport(colleague, report), false);
  // The token may carry the id as text.
  assert.equal(canEditReport({ id: '3', role: 'salesman' }, report), true);
  // A viewer can report a bug, so a viewer can correct their own report.
  assert.equal(canEditReport(viewerAuthor, { ...report, reporterUserId: 5 }), true);
  // A report without an author belongs to nobody but the triagers.
  assert.equal(canEditReport({ role: 'salesman' }, { ...report, reporterUserId: null }), false);
  assert.equal(canEditReport(colleague, { ...report, reporterUserId: null }), false);
});

test('the author changes the content, never the status or the resolution note', () => {
  assert.equal(editRefusal(author, report, { title: 'Jinak', description: '', severity: 'high' }), null);
  assert.match(editRefusal(author, report, { status: 'resolved' }), /Stav a poznámku/);
  assert.match(editRefusal(author, report, { title: 'Jinak', resolutionNote: null }), /Stav a poznámku/);
  assert.match(editRefusal(colleague, report, { title: 'Jinak' }), /jen jeho autor/);
  assert.equal(editRefusal(manager, report, { status: 'resolved', resolutionNote: 'Opraveno' }), null);
  assert.equal(editRefusal(admin, report, { title: 'Jinak' }), null);
});

test('an edit is checked like a new report', () => {
  assert.equal(updateInput.safeParse({ title: '  Nejde uložit  ', severity: 'low' }).data.title, 'Nejde uložit');
  assert.equal(updateInput.safeParse({ title: '   ' }).success, false);
  assert.equal(updateInput.safeParse({ title: 'a'.repeat(301) }).success, false);
  assert.equal(updateInput.safeParse({ description: 'a'.repeat(10001) }).success, false);
  assert.equal(updateInput.safeParse({ severity: 'urgent' }).success, false);
  // Nothing but the known fields: the reporter, the dates and the screen stay.
  assert.equal(updateInput.safeParse({ title: 'Nejde uložit', reporterUserId: 1 }).success, false);
});

test('only raster images are screenshots', () => {
  const png = { mimetype: 'image/png' };
  const svg = { mimetype: 'image/svg+xml' };
  assert.equal(unsupportedScreenshot([png, { mimetype: 'image/webp' }]), null);
  assert.equal(unsupportedScreenshot([png, svg]), svg);
});

test('JSON store: screenshots are added up to the maximum and removed one by one', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walter-bugs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createFileBugReportStore(dir);
  const shot = (name) => ({ filename: name, mimeType: 'image/png', buffer: Buffer.from(`png:${name}`) });

  const created = await store.createReport({ title: 'Nejde uložit', severity: 'medium', status: 'new', reporterUserId: 3 }, [shot('a.png')]);
  const other = await store.createReport({ title: 'Jiná chyba', severity: 'low', status: 'new', reporterUserId: 4 }, [shot('x.png')]);
  assert.equal(created.screenshots.length, 1);

  const added = await store.addScreenshots(created.id, [shot('b.png'), shot('c.png')], 6);
  assert.deepEqual(added.report.screenshots.map((item) => item.filename), ['a.png', 'b.png', 'c.png']);
  assert.ok(added.report.updatedAt >= created.updatedAt);
  assert.equal(added.report.title, 'Nejde uložit');

  // Three there, four more would make seven.
  assert.deepEqual(await store.addScreenshots(created.id, [1, 2, 3, 4].map((n) => shot(`${n}.png`)), 6), { error: 'too_many' });
  assert.equal((await store.getReport(created.id)).screenshots.length, 3);
  assert.deepEqual(await store.addScreenshots(999, [shot('z.png')], 6), { error: 'not_found' });

  const [first, second] = added.report.screenshots;
  const afterDelete = await store.deleteScreenshot(created.id, second.id);
  assert.deepEqual(afterDelete.screenshots.map((item) => item.filename), ['a.png', 'c.png']);
  assert.equal(await store.getScreenshot(created.id, second.id), null);
  assert.equal((await store.getScreenshot(created.id, first.id)).buffer.toString(), 'png:a.png');

  // Gone already, or another report's picture: nothing is removed.
  assert.equal(await store.deleteScreenshot(created.id, second.id), null);
  assert.equal(await store.deleteScreenshot(created.id, other.screenshots[0].id), null);
  assert.equal((await store.getReport(other.id)).screenshots.length, 1);

  // A new picture never reuses a removed one's id.
  const again = await store.addScreenshots(created.id, [shot('d.png')], 6);
  assert.ok(again.report.screenshots.at(-1).id > second.id);
});
