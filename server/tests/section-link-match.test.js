import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changedCore,
  companyKey,
  findLinkCandidates,
  groupConflict,
  icoKey,
  matchReasons,
  mergeLinkedCore,
  phoneKey,
  scopeAllowsNamespace,
  toCandidate,
} from '../section-link-match.js';

// The pair from the bug report: the same partner entered in two sections.
const tree = (fields) => JSON.stringify([{ company: 'GLJ Partners s.r.o.', fields }]);
const publicRow = {
  id: 49, entity_id: 'P049', link_id: null, first_name: 'Sergei', last_name: 'Gagarin',
  company_name: 'GLJ Partners s.r.o.', field: 'Development', field_specialization: null,
  company_structure: tree([{ field: 'Development', specialization: '' }]),
  region: 'Praha', location: 'Londýnská 730/59', email: null, phone: null, ico: null, status: 'accepted',
};
const projectsRow = {
  id: 17, entity_id: 'PP017', link_id: null, first_name: 'Sergei', last_name: 'Gagarin',
  company_name: 'GLJ Partners s.r.o.', field: null, field_specialization: null,
  company_structure: tree([]), region: 'Praha', location: 'Londýnská 730/59',
  email: 'sergei@example.com', phone: '+420 777 123 456', ico: null, status: 'accepted',
};

test('scopes open their own section only', () => {
  for (const ns of ['public', 'growth', 'projects']) assert.equal(scopeAllowsNamespace('all', ns), true);
  assert.equal(scopeAllowsNamespace('standard', 'public'), true);
  assert.equal(scopeAllowsNamespace('standard', 'projects'), false);
  assert.equal(scopeAllowsNamespace('projects', 'projects'), true);
  assert.equal(scopeAllowsNamespace('projects', 'public'), false);
  assert.equal(scopeAllowsNamespace('growth', 'growth'), true);
  assert.equal(scopeAllowsNamespace(undefined, 'public'), false);
});

test('keys ignore formatting and the app placeholders', () => {
  assert.equal(companyKey('GLJ Partners s.r.o.'), companyKey('GLJ partners, s. r. o.'));
  assert.equal(companyKey('Alfa a.s.'), 'alfa');
  assert.equal(companyKey('Nová Společnost'), '');
  assert.equal(companyKey('["Beta spol. s r.o.","Gama"]'), 'beta');
  assert.equal(icoKey('2707 4358'), '27074358');
  assert.equal(icoKey('123456'), '00123456');
  assert.equal(icoKey('00000000'), '');
  assert.equal(phoneKey('+420 777 123 456'), phoneKey('777123456'));
  assert.equal(phoneKey('000 000 000'), '');
  assert.equal(phoneKey('12345'), '');
});

test('the same person in the same company is a match by name', () => {
  assert.deepEqual(matchReasons(publicRow, projectsRow), ['name']);
  assert.deepEqual(matchReasons(publicRow, { ...projectsRow, company_name: null }), ['name']);
  // The same name in a different company is somebody else.
  assert.deepEqual(matchReasons(publicRow, { ...projectsRow, company_name: 'Jiná firma a.s.' }), []);
  // Accents and case do not matter.
  assert.deepEqual(matchReasons({ first_name: 'Jiří', last_name: 'NOVÁK' }, { first_name: 'jiri', last_name: 'novak' }), ['name']);
});

test('IČO, e-mail and phone each match on their own; placeholders never do', () => {
  const a = { first_name: 'A', last_name: 'B', ico: '27074358', email: 'Info@Firma.cz', phone: '777 123 456' };
  assert.deepEqual(matchReasons(a, { first_name: 'X', last_name: 'Y', ico: '27074358' }), ['ico']);
  assert.deepEqual(matchReasons(a, { email: 'info@firma.cz' }), ['email']);
  assert.deepEqual(matchReasons(a, { phone: '+420777123456' }), ['phone']);
  assert.deepEqual(matchReasons({ phone: '000000000' }, { phone: '000 000 000' }), []);
  assert.deepEqual(
    matchReasons({ first_name: 'Nový', last_name: 'Klient', company_name: 'Nová Společnost' }, { first_name: 'Nový', last_name: 'Klient', company_name: 'Nová Společnost' }),
    []
  );
});

test('a company matches a row that names no person', () => {
  assert.deepEqual(matchReasons({ company_name: 'Alfa s.r.o.' }, { company_name: 'ALFA, s. r. o.', first_name: 'Eva', last_name: 'Malá' }), ['company']);
  // Two different people of one company are two subjects.
  assert.deepEqual(
    matchReasons({ company_name: 'Alfa s.r.o.', first_name: 'Jan', last_name: 'Nový' }, { company_name: 'Alfa s.r.o.', first_name: 'Eva', last_name: 'Malá' }),
    []
  );
});

test('candidates: best match first, the already linked row left out', () => {
  const source = { ...publicRow, link_id: 'L1', email: 'sergei@example.com' };
  const rows = [
    { ...projectsRow, id: 1, link_id: 'L1' },
    { ...projectsRow, id: 2, email: null },
    { ...projectsRow, id: 3 },
    { id: 4, first_name: 'Někdo', last_name: 'Jiný' },
  ];
  const found = findLinkCandidates(source, rows);
  assert.deepEqual(found.map((item) => item.row.id), [3, 2]);
  assert.deepEqual(found[0].reasons, ['email', 'name']);
  const shown = toCandidate(found[0]);
  assert.equal(shown.code, 'PP017');
  assert.equal(shown.name, 'Sergei Gagarin');
  assert.equal(shown.blocked, null);
});

test('linking keeps the Obor whichever row the user starts from', () => {
  for (const [source, target] of [[publicRow, projectsRow], [projectsRow, publicRow]]) {
    const merged = mergeLinkedCore('partner', source, target);
    assert.equal(merged.field, 'Development');
    assert.equal(merged.company_structure, publicRow.company_structure);
    // What only one row has is kept.
    assert.equal(merged.email, 'sergei@example.com');
    assert.equal(merged.phone, '+420 777 123 456');
    assert.equal(merged.region, 'Praha');
  }
});

test('where both rows have a value, the row the user started from wins', () => {
  const a = { ...publicRow, email: 'a@example.com', info: 'poznámka A', region: 'Praha', location: 'Praha 2' };
  const b = { ...projectsRow, email: 'b@example.com', info: 'poznámka B', field: 'Banky', company_structure: tree([{ field: 'Banky', specialization: '' }]), region: 'Brno', location: null };
  const merged = mergeLinkedCore('partner', a, b);
  assert.equal(merged.email, 'a@example.com');
  assert.equal(merged.info, 'poznámka A');
  assert.equal(merged.field, 'Development');
  // Kraj and Lokalita travel together, from the row that has more of them.
  assert.equal(merged.region, 'Praha');
  assert.equal(merged.location, 'Praha 2');
  const other = mergeLinkedCore('partner', b, a);
  assert.equal(other.field, 'Banky');
  assert.equal(other.region, 'Praha');
  assert.equal(other.location, 'Praha 2');
});

test('only real differences are written', () => {
  const merged = mergeLinkedCore('partner', publicRow, projectsRow);
  const forPublic = changedCore(publicRow, merged);
  assert.deepEqual(Object.keys(forPublic).sort(), ['email', 'phone']);
  const forProjects = changedCore(projectsRow, merged);
  assert.deepEqual(Object.keys(forProjects).sort(), ['company_structure', 'field']);
  // null and '' are the same nothing.
  assert.deepEqual(changedCore({ info: '' }, { info: null }), {});
});

test('two groups join only when they share no section', () => {
  assert.equal(groupConflict(['public'], ['projects']), null);
  assert.equal(groupConflict(['public', 'growth'], ['projects']), null);
  assert.equal(groupConflict(['public', 'growth'], ['projects', 'growth']), 'growth');
});
