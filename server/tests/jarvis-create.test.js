// Jarvis proposing new subjects and zakázky: what the card shows, what the
// app's API receives on "Potvrdit", and what is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ProposalError,
  applyProposal,
  buildCreateCommissionProposal,
  buildCreateSubjectProposal,
  describeProposal,
} from '../jarvis/proposals.js';

const me = { id: 7, name: 'vám (david)' };

test('a new subject with its first zakázka: payload columns, card rows, assignment', () => {
  const proposal = buildCreateSubjectProposal({
    section: 'public',
    role: 'client',
    subject: { name: 'Jan Novák', company: 'Alza.cz a.s.', ico: '27082440', phone: '+420 777 123 456', region: 'Hlavní město Praha', location: 'Praha 7' },
    commission: { position: 'Nový e-shop', priority: 'vysoká', deadline: '30.11.2026' },
    assignee: me,
  });
  assert.equal(proposal.type, 'create_subject');
  assert.equal(proposal.recordId, null);
  assert.deepEqual(proposal.payload.entity, {
    first_name: 'Jan Novák',
    company_name: 'Alza.cz a.s.',
    ico: '27082440',
    phone: '+420 777 123 456',
    region: 'Praha',
    location: 'Praha 7',
    status: 'accepted',
    assigned_user_ids: [7],
  });
  assert.deepEqual(proposal.payload.commission, {
    position: 'Nový e-shop',
    priority: 'Vysoká',
    deadline: '2026-11-30',
    status: 'accepted',
    assigned_user_ids: [7],
  });
  assert.ok(proposal.changes.some((row) => row.label === 'Zařadit do' && row.toText === 'Aktivní'));
  assert.ok(proposal.changes.every((row) => row.fromText === ''), 'a new record has no "from"');
  assert.match(describeProposal(proposal), /nový klient Alza\.cz a\.s\. · Jan Novák .*se zakázkou Nový e-shop/);
});

test('what a new subject refuses', () => {
  const build = (subject, extra = {}) => () => buildCreateSubjectProposal({ section: 'public', role: 'partner', subject, ...extra });
  assert.throws(build({ email: 'a@b.cz' }), (error) => error instanceof ProposalError && /jméno nebo společnost/.test(error.message));
  assert.throws(build({ company: 'X', ico: '12345678' }), /IČO 12345678 není platné/);
  assert.throws(build({ company: 'X', region: 'Bavorsko' }), /Povolené hodnoty/);
  assert.throws(build({ company: 'X', location: 'Brno' }), /zadej i Kraj/);
  assert.throws(build({ company: 'X', field: 'IT' }), /Pole field/);
  assert.throws(build({ company: 'X' }, { commission: { priority: 'Nízká' } }), /název \(position\)/);
  const noCommission = buildCreateSubjectProposal({ section: 'growth', role: 'tiper', subject: { name: 'Eva' }, commission: {}, status: 'pending' });
  assert.equal(noCommission.payload.commission, undefined, 'an empty commission object is no commission');
  assert.equal(noCommission.payload.entity.status, 'pending');
  assert.deepEqual(noCommission.payload.entity.assigned_user_ids, []);
});

const fakeApi = (handlers) => {
  const calls = [];
  return {
    calls,
    async request(method, path, body) {
      calls.push([method, path, body]);
      const handler = handlers[`${method} ${path}`];
      if (!handler) throw Object.assign(new Error(`unexpected ${method} ${path}`), { status: 500 });
      return handler(body);
    },
  };
};

test('confirming a new subject posts it with its zakázka through the app API', async () => {
  const proposal = buildCreateSubjectProposal({
    section: 'public',
    role: 'client',
    subject: { company: 'Firma s.r.o.' },
    commission: { position: 'Web' },
  });
  const api = fakeApi({
    'POST /api/client-entities/with-commission': () => ({ entity: { id: 45, entity_id: 'K045' }, commission: { id: 90, commission_id: 'K045-001' } }),
  });
  const result = await applyProposal(proposal, api);
  assert.deepEqual(result.created, { kind: 'subject', section: 'public', role: 'client', id: 45, code: 'K045 / K045-001' });
  assert.deepEqual(api.calls[0][2], proposal.payload);
});

test('a new zakázka checks its subject still exists', async () => {
  const subject = { id: 12, entity_id: 'P012' };
  const proposal = buildCreateCommissionProposal({
    section: 'projects',
    role: 'partner',
    record: subject,
    commission: { position: 'Audit', state: 'plánováno' },
    label: 'P012 · Firma',
  });
  assert.equal(proposal.payload.entity_id, 12);
  assert.equal(proposal.payload.state, 'Plánováno');

  const ok = fakeApi({
    'GET /api/projects/partner-entities/12': () => subject,
    'POST /api/projects/partner-commissions': () => ({ id: 31 }),
    'GET /api/projects/partner-commissions/31': () => ({ id: 31, commission_id: 'P012-002' }),
  });
  assert.equal((await applyProposal(proposal, ok)).created.code, 'P012-002');

  const gone = fakeApi({
    'GET /api/projects/partner-entities/12': () => {
      throw Object.assign(new Error('Not found'), { status: 404 });
    },
  });
  await assert.rejects(applyProposal(proposal, gone), (error) => error instanceof ProposalError && /smazal/.test(error.message));
  assert.equal(gone.calls.length, 1, 'nothing posted');
});

// ── One card for a subject in several sections ──

test('a subject for several sections is one card that says so', () => {
  const proposal = buildCreateSubjectProposal({
    section: 'public',
    role: 'partner',
    subject: { name: 'Sergei Gagarin', company: 'GLJ Partners s.r.o.' },
    alsoSections: ['projects', 'public', 'projects'],
    assignee: me,
  });
  assert.deepEqual(proposal.alsoSections, ['projects']);
  assert.equal(proposal.where, 'Nový partner · Veřejné + Neveřejné');
  const row = proposal.changes.find((change) => change.field === 'also_sections');
  assert.match(row.toText, /^Neveřejné \(propojený záznam/);
  assert.match(describeProposal(proposal), /\(Veřejné \+ Neveřejné\)/);
  // A card for one section is as it always was.
  const single = buildCreateSubjectProposal({ section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin' } });
  assert.equal(single.alsoSections, undefined);
  assert.equal(single.changes.some((change) => change.field === 'also_sections'), false);
});

const recordingApi = (answers) => {
  const calls = [];
  return {
    calls,
    async request(method, path, body) {
      calls.push({ method, path, body });
      const answer = answers(method, path, body);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
};

test('confirming it creates once and links a copy into the other section', async () => {
  const proposal = buildCreateSubjectProposal({
    section: 'public',
    role: 'partner',
    subject: { name: 'Sergei Gagarin', company: 'GLJ Partners s.r.o.' },
    commission: { position: 'Financování' },
    alsoSections: ['projects'],
  });
  const api = recordingApi((method, path, body) => {
    if (path === '/api/partner-entities/with-commission') return { entity: { id: 50, entity_id: 'P050' }, commission: { id: 9, commission_id: 'P050-001' } };
    if (path === '/api/section-link/attach' && body.kind === 'entity') return { linkId: 'L', counterpart: { id: 18, entity_id: 'PP018' } };
    if (path === '/api/section-link/attach') return { linkId: 'M', counterpart: { id: 4 } };
    throw new Error(`unexpected ${method} ${path}`);
  });
  const { created } = await applyProposal(proposal, api);
  assert.equal(created.code, 'P050 / P050-001');
  assert.deepEqual(created.also, [{ section: 'projects', id: 18, code: 'PP018', linked: 'copy' }]);
  assert.deepEqual(api.calls.map((call) => `${call.path} ${call.body.kind ?? ''}`.trim()), [
    '/api/partner-entities/with-commission',
    '/api/section-link/attach entity',
    '/api/section-link/attach commission',
  ]);
  assert.deepEqual(api.calls[1].body, { type: 'partner', namespace: 'public', targetNamespace: 'projects', kind: 'entity', id: 50 });
});

test('a matching row found in the other section is linked, not copied', async () => {
  const proposal = buildCreateSubjectProposal({ section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin' }, alsoSections: ['projects'] });
  proposal.linkTargets = { projects: { id: 17, code: 'PP017' } };
  const api = recordingApi((method, path, body) => {
    if (path === '/api/partner-entities') return { id: 50, entity_id: 'P050' };
    if (path === '/api/section-link/attach') return { linkId: 'L', counterpart: { id: body.targetId, entity_id: 'PP017' }, linkedExisting: true };
    throw new Error(`unexpected ${method} ${path}`);
  });
  const { created } = await applyProposal(proposal, api);
  assert.deepEqual(created.also, [{ section: 'projects', id: 17, code: 'PP017', linked: 'existing' }]);
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[1].body.targetId, 17);
});

test('the matching row gone: a copy; refused: reported, with no stray copy', async () => {
  const make = () => {
    const proposal = buildCreateSubjectProposal({ section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin' }, alsoSections: ['projects'] });
    proposal.linkTargets = { projects: { id: 17, code: 'PP017' } };
    return proposal;
  };
  const failing = (status) =>
    recordingApi((method, path, body) => {
      if (path === '/api/partner-entities') return { id: 50, entity_id: 'P050' };
      if (body.targetId) return Object.assign(new Error('nelze propojit'), { status });
      return { linkId: 'L', counterpart: { id: 18, entity_id: 'PP018' } };
    });

  const gone = failing(404);
  assert.deepEqual((await applyProposal(make(), gone)).created.also, [{ section: 'projects', id: 18, code: 'PP018', linked: 'copy' }]);
  assert.equal(gone.calls.length, 3);

  const refused = failing(409);
  const { created } = await applyProposal(make(), refused);
  assert.equal(created.code, 'P050');
  assert.equal(created.also[0].failed, true);
  assert.equal(refused.calls.length, 2);
});

// ── The tool: what Jarvis is told about the same subject in other sections ──

const { runTool } = await import('../jarvis/tools.js');

const gagarin = { id: 17, entity_id: 'PP017', first_name: 'Sergei', last_name: 'Gagarin', company_name: 'GLJ Partners s.r.o.', status: 'accepted' };

const toolContext = (rowsByPath, sections = ['public', 'projects', 'growth']) => {
  const emitted = [];
  return {
    emitted,
    user: { id: 7, username: 'david', role: 'admin' },
    sections,
    emitProposal: (proposal) => emitted.push(proposal),
    api: {
      async request(method, path) {
        return rowsByPath[path] ?? [];
      },
    },
  };
};

test('one card for two sections links with the row already in the other one', async () => {
  const ctx = toolContext({ '/api/projects/partner-entities': [gagarin] });
  const result = await runTool(
    'propose_create_subject',
    { section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin', company: 'GLJ Partners, s. r. o.' }, also_sections: ['projects'] },
    ctx
  );
  assert.equal(result.isError, false, result.content);
  const [proposal] = ctx.emitted;
  assert.deepEqual(proposal.alsoSections, ['projects']);
  assert.deepEqual(proposal.linkTargets, { projects: { id: 17, code: 'PP017' } });
  assert.match(proposal.warnings[0], /V sekci Neveřejné už je PP017 · .*propojí/);
  assert.match(JSON.parse(result.content).propoji_se_s_existujicim[0], /^Neveřejné: PP017/);
});

test('a card for one section warns when the subject is already in another', async () => {
  const ctx = toolContext({ '/api/projects/partner-entities': [gagarin] });
  const result = await runTool(
    'propose_create_subject',
    { section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin', company: 'GLJ Partners s.r.o.' } },
    ctx
  );
  const answer = JSON.parse(result.content);
  assert.match(answer.stejny_subjekt_v_jine_sekci[0], /^Neveřejné: PP017/);
  assert.match(answer.rada, /also_sections/);
  assert.equal(ctx.emitted[0].linkTargets, undefined);
  assert.match(ctx.emitted[0].warnings[0], /Stejný subjekt už je v sekci Neveřejné/);
});

test('a section the user cannot open is refused, and is never searched', async () => {
  const ctx = toolContext({ '/api/projects/partner-entities': [gagarin] }, ['public']);
  const refused = await runTool(
    'propose_create_subject',
    { section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin' }, also_sections: ['projects'] },
    ctx
  );
  assert.equal(refused.isError, true);
  assert.match(refused.content, /Neveřejné/);
  const plain = await runTool('propose_create_subject', { section: 'public', role: 'partner', subject: { name: 'Sergei Gagarin' } }, ctx);
  assert.equal(JSON.parse(plain.content).stejny_subjekt_v_jine_sekci, undefined);
});
