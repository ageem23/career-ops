// tests/network.test.mjs — network.mjs: import, closeness, employer history, lookup.
// Fixture people are invented; no real export is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  profileKey, parseExport, mergeExport, historyState, lookupCompany, lookupCompanies, isConnection, addHistoryRows,
  parsePeople, serializePeople, parseExperience, parseHistory, serializeHistory, PEOPLE_COLUMNS, HISTORY_COLUMNS, NetworkError,
} from '../network.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const CSV = `Notes:
"When exporting your connection data, you may notice that some of the email addresses are missing."

First Name,Last Name,URL,Email Address,Company,Position,Connected On
Jane,Doe,https://www.linkedin.com/in/janedoe,,Siemens Digital Industries Software,"Director, Platform Engineering",14 Aug 2021
Ravi,Patel,https://www.linkedin.com/in/ravipatel/,,Datavant,Staff Data Engineer,02 Feb 2019
Sam,Lee,https://www.linkedin.com/in/samlee,,,,01 Jan 2020
`;

test('profileKey folds URL spellings of one profile, and only LinkedIn hosts', () => {
  assert.equal(profileKey('https://www.linkedin.com/in/JaneDoe/'), 'li:janedoe');
  assert.equal(profileKey('uk.linkedin.com/in/janedoe?trk=x'), 'li:janedoe');
  assert.equal(profileKey('', 'José  Núñez'), 'name:jose nunez');
  assert.equal(profileKey('https://ab.example.com/x'), 'url:ab.example.com/x');
});

test('parseExport keeps a connection with no employer', () => {
  const rows = parseExport(CSV);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].name, 'Sam Lee');
  assert.equal(rows[2].company, '');
  assert.equal(rows[0].position, 'Director, Platform Engineering');
  assert.throws(() => parseExport('a,b\n1,2\n'), NetworkError);
});

test('mergeExport keeps your marks, moves employers, flags people who left the export', () => {
  const first = mergeExport([], [], parseExport(CSV), '2026-12-01');
  assert.equal(first.counts.added, 3);
  assert.equal(first.history.filter((h) => h.source === 'export').length, 2); // Sam has no employer
  const jane = first.people.find((p) => p.name === 'Jane Doe');
  jane.closeness = 'close';
  jane.notes = 'worked together at Globex';

  const moved = CSV.replace('Siemens Digital Industries Software,"Director, Platform Engineering"', 'Acme,VP Engineering')
    .replace(/Ravi,Patel.*\n/, '');
  const second = mergeExport(first.people, first.history, parseExport(moved), '2026-12-05');
  const jane2 = second.people.find((p) => p.name === 'Jane Doe');
  assert.equal(jane2.closeness, 'close');
  assert.equal(jane2.notes, 'worked together at Globex');
  assert.equal(jane2.company, 'Acme');
  assert.equal(second.counts.moved, 1);
  assert.equal(second.counts.missing, 1);
  assert.equal(second.people.find((p) => p.name === 'Ravi Patel').in_export, '');
  const janeRows = second.history.filter((h) => h.key === jane2.key);
  assert.deepEqual(janeRows.map((h) => [h.company, h.current]), [['Siemens Digital Industries Software', ''], ['Acme', 'yes']]);
});

test('a re-import of the same company under a longer name is not a move', () => {
  const a = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const b = mergeExport(a.people, a.history, parseExport(CSV.replace('Siemens Digital Industries Software', 'Siemens')), '2026-12-02');
  assert.equal(b.counts.moved, 0);
});

test('historyState: not-started → needs-review → started → complete', () => {
  const { people, history } = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const jane = people.find((p) => p.name === 'Jane Doe');
  assert.equal(historyState(jane, history), 'not-started');
  const proposed = addHistoryRows(people, history, [{ url: jane.linkedin, company: 'Globex', source: 'search' }], '2026-12-02').history;
  assert.equal(historyState(jane, proposed), 'needs-review');
  const confirmed = proposed.map((h) => (h.company === 'Globex' ? { ...h, status: 'confirmed' } : h));
  assert.equal(historyState(jane, confirmed), 'started');
  assert.equal(historyState({ ...jane, history_complete: 'yes' }, confirmed), 'complete');
});

test('addHistoryRows: manual rows are confirmed, search rows proposed, known rows skipped (rejected included)', () => {
  const { people, history } = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const r = addHistoryRows(people, history, [
    { url: 'https://linkedin.com/in/janedoe', company: 'Globex', start: '2013' },
    { url: 'https://linkedin.com/in/janedoe', company: 'Initech', source: 'search', source_url: 'https://example.com/bio' },
  ], '2026-12-02');
  assert.deepEqual(r.added.map((h) => h.status), ['confirmed', 'proposed']);
  const rejected = r.history.map((h) => (h.company === 'Initech' ? { ...h, status: 'rejected' } : h));
  const again = addHistoryRows(people, rejected, [{ url: 'https://linkedin.com/in/janedoe', company: 'Initech Inc', source: 'search' }], '2026-12-03');
  assert.equal(again.added.length, 0);
  assert.equal(again.skipped.length, 1);
  assert.throws(() => addHistoryRows(people, history, [{ url: 'https://linkedin.com/in/nobody', company: 'X' }], 'd'), /No connection/);
  assert.throws(() => addHistoryRows(people, history, [{ url: 'https://linkedin.com/in/janedoe', company: 'X', source: 'export' }], 'd'), /source/);
});

test('lookupCompany: everyone but skip, closest first, confirmed rows only, current vs past', () => {
  const base = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const people = base.people.map((p) => ({ ...p, closeness: p.name === 'Jane Doe' ? 'close' : p.name === 'Ravi Patel' ? 'know' : 'skip' }));
  let { history } = addHistoryRows(people, base.history, [
    { url: 'https://linkedin.com/in/janedoe', company: 'Datavant Inc', start: '2015', end: '2019' }, // manual → confirmed
    { url: 'https://linkedin.com/in/samlee', company: 'Datavant' }, // Sam is skip
    { url: 'https://linkedin.com/in/ravipatel', company: 'Globex', source: 'search' }, // proposed: never used
  ], '2026-12-02');
  const datavant = lookupCompany(people, history, 'Datavant');
  assert.deepEqual(datavant.current.map((h) => h.name), ['Ravi Patel']);
  assert.deepEqual(datavant.past.map((h) => h.name), ['Jane Doe']);
  assert.equal(datavant.past[0].key, 'li:janedoe', 'hits carry the key, so the web can mark them contacted');
  assert.equal(datavant.past[0].last_contacted, '');
  assert.equal(lookupCompany(people, history, 'Globex').past.length, 0);
  history = history.map((h) => (h.company === 'Globex' ? { ...h, status: 'confirmed' } : h));
  assert.equal(lookupCompany(people, history, 'Globex').past.length, 1);

  const many = lookupCompanies(people, history, ['Datavant, Inc.', 'Globex', 'Hooli', '', 'Globex']);
  assert.deepEqual(Object.keys(many), ['Datavant, Inc.', 'Globex'], 'only companies where you know someone, each once');
  assert.deepEqual(many['Datavant, Inc.'], { current: [{ name: 'Ravi Patel', closeness: 'know' }], past: [{ name: 'Jane Doe', closeness: 'close' }] });
  assert.equal(JSON.stringify(many).includes('linkedin'), false, 'names and closeness only');
  assert.deepEqual(lookupCompanies(people.map((p) => ({ ...p, closeness: 'skip' })), history, ['Globex']), {});
  // Contacts and unreviewed people count as connections too, after close and know-them.
  const tiers = people.map((p) => ({ ...p, closeness: p.name === 'Sam Lee' ? 'contact' : p.name === 'Ravi Patel' ? 'unreviewed' : p.closeness }));
  history = [...history, { ...history.find((h) => h.key === 'li:ravipatel' && h.company === 'Globex'), id: 99, key: 'li:samlee', company: 'Datavant', current: 'yes', status: 'confirmed' }];
  const d2 = lookupCompany(tiers, history, 'Datavant');
  assert.deepEqual(d2.current.map((h) => [h.name, h.closeness]), [['Sam Lee', 'contact'], ['Ravi Patel', 'unreviewed']], 'contact before unreviewed');
  assert.deepEqual(lookupCompanies(tiers, history, ['Datavant'])['Datavant'].current.map((h) => h.closeness), ['contact', 'unreviewed']);
  assert.ok(isConnection({ closeness: '' }) && isConnection({ closeness: 'contact' }) && !isConnection({ closeness: 'skip' }));
});

test('a malformed people file is an error, never treated as empty', () => {
  assert.throws(() => parsePeople('name\tcloseness\nJane\tclose\n'), /missing column/);
  assert.deepEqual(parsePeople(null), []);
  const row = { key: 'li:x', name: 'Tab\tIn\nName', closeness: 'close' };
  assert.equal(parsePeople(serializePeople([row]))[0].name, 'Tab In Name');
});

test('CLI round trip in a temporary data root', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-network-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'Connections.csv'), CSV);
    const run = (...args) => {
      const r = spawnSync(process.execPath, [join(ROOT, 'network.mjs'), ...args, '--json'], {
        cwd: ROOT, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root },
      });
      return { status: r.status, body: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
    };
    assert.equal(run('import').body.added, 3);
    assert.equal(run('set', '--url', 'https://www.linkedin.com/in/janedoe', '--closeness', 'close').status, 0);
    assert.equal(run('set', '--url', 'https://www.linkedin.com/in/janedoe', '--closeness', 'bestie').status, 2);
    assert.equal(run('set', '--url', 'https://www.linkedin.com/in/janedoe', '--closeness', 'contact').status, 0, 'contact is a valid level');
    assert.equal(run('list', '--closeness', 'contact').body.people.length, 1);
    assert.equal(run('set', '--url', 'https://www.linkedin.com/in/janedoe', '--closeness', 'close').status, 0);
    assert.equal(run('history-add', '--url', 'https://www.linkedin.com/in/janedoe', '--company', 'Globex', '--start', '2013', '--end', '2017').status, 0);
    const look = run('lookup', '--company', 'Globex').body;
    assert.deepEqual(look.past.map((h) => h.name), ['Jane Doe']);
    const many = spawnSync(process.execPath, [join(ROOT, 'network.mjs'), 'companies', '--json'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root }, input: JSON.stringify(['Globex Corp', 'Hooli']),
    });
    assert.deepEqual(JSON.parse(many.stdout).companies, { 'Globex Corp': { current: [], past: [{ name: 'Jane Doe', closeness: 'close' }] } });
    const badMany = spawnSync(process.execPath, [join(ROOT, 'network.mjs'), 'companies', '--json'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root }, input: '{"not":"a list"}',
    });
    assert.equal(badMany.status, 2);
    const list = run('list', '--closeness', 'close').body.people;
    assert.equal(list.length, 1);
    assert.equal(list[0].history_state, 'started');
    assert.equal(run('complete', '--url', 'https://www.linkedin.com/in/janedoe').status, 0);
    assert.equal(run('list', '--history', 'complete').body.people.length, 1);
    const id = list[0].history.find((h) => h.company === 'Globex').id;
    assert.equal(run('history-set', '--id', String(id), '--status', 'rejected').status, 0);
    assert.equal(run('lookup', '--company', 'Globex').body.past.length, 0);
    assert.match(readFileSync(join(root, 'data', 'network-people.tsv'), 'utf8'), /^key\tname\t/);
    assert.equal(run('note', '--url', 'https://www.linkedin.com/in/nobody', '--text', 'x').status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a people file written before the newer columns still loads, and the next write adds them', () => {
  const old = 'key\tname\tlinkedin\tcloseness\thistory_complete\tcompany\tposition\tconnected_on\tin_export\tnotes\tfirst_seen\tupdated\n'
    + 'li:jane\tJane Doe\thttps://linkedin.com/in/jane\tclose\t\tAcme\tVP\t2021-08-14\tyes\t\t2026-12-01\t2026-12-01\n';
  const [jane] = parsePeople(old);
  assert.equal(jane.closeness, 'close');
  assert.equal(jane.last_contacted, '');
  assert.equal(serializePeople([jane]).split('\n')[0], PEOPLE_COLUMNS.join('\t'));
});

test('import records first and last name from the export', () => {
  const { people } = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const jane = people.find((p) => p.name === 'Jane Doe');
  assert.equal(jane.first_name, 'Jane');
  assert.equal(jane.last_name, 'Doe');
});

const PASTE_SINGLE = `Experience
Experience
VP EngineeringVP Engineering
Acme Corp · Full-timeAcme Corp · Full-time
Jan 2021 - Present · 3 yrs 11 mosJan 2021 - Present · 3 yrs 11 mos
Chicago, Illinois, United StatesChicago, Illinois, United States
Led the platform organization through two reorganizations.
Engineering Manager
Engineering Manager
Globex Corporation · Contract
Mar 2016 – Dec 2020 · 4 yrs 10 mos
Skills: Leadership · Kubernetes`;

const PASTE_GROUPED = `Initech
Initech
6 yrs 2 mos
6 yrs 2 mos
Senior Engineer
Senior Engineer
Full-time
Jan 2012 - Feb 2016 · 4 yrs 2 mos
Engineer
Engineer
2010 - 2012 · 2 yrs
Education
State University
Bachelor of Science
2006 - 2010`;

test('parseExperience reads one-role entries, doubled lines and en dashes', () => {
  assert.deepEqual(parseExperience(PASTE_SINGLE), [
    { company: 'Acme Corp', title: 'VP Engineering', start: '2021', end: '', current: true },
    { company: 'Globex Corporation', title: 'Engineering Manager', start: '2016', end: '2020', current: false },
  ]);
});

test('parseExperience reads several roles under one company and stops at Education', () => {
  assert.deepEqual(parseExperience(PASTE_GROUPED), [
    { company: 'Initech', title: 'Senior Engineer', start: '2012', end: '2016', current: false },
    { company: 'Initech', title: 'Engineer', start: '2010', end: '2012', current: false },
  ]);
  assert.deepEqual(parseExperience('nothing here\nat all'), []);
});

test('a pasted current job fills in the export row instead of duplicating it', () => {
  const { people, history } = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const r = addHistoryRows(people, history, [
    { url: 'https://linkedin.com/in/janedoe', company: 'Siemens', title: 'Director', start: '2021', current: true, source: 'pasted', status: 'confirmed' },
    { url: 'https://linkedin.com/in/janedoe', company: 'Globex', start: '2016', end: '2020', source: 'pasted', status: 'confirmed' },
  ], '2026-12-02');
  assert.equal(r.added.length, 1);
  assert.equal(r.merged.length, 1);
  const siemens = r.history.find((h) => h.company.startsWith('Siemens'));
  assert.equal(siemens.source, 'export');
  assert.equal(siemens.start, '2021');
  assert.equal(siemens.title, 'Director, Platform Engineering', 'what the known row has is never overwritten');
  assert.equal(history.find((h) => h.company.startsWith('Siemens')).start, '', 'the input array is not mutated');
});

test('a web-search row is found by network key, keeps its source and evidence, and an older history file still loads', () => {
  const { people, history } = mergeExport([], [], parseExport(CSV), '2026-12-01');
  const r = addHistoryRows(people, history, [
    { url: 'li:janedoe', company: 'Globex', start: '2013', end: '2016', source: 'search', source_url: 'https://example.com/bio',
      evidence: 'Speaker bio:\tformerly at Globex.' + 'x'.repeat(600) },
  ], '2026-12-04');
  const [row] = r.added;
  assert.equal(row.status, 'proposed');
  assert.equal(row.source_url, 'https://example.com/bio');
  assert.match(row.evidence, /^Speaker bio: formerly at Globex\.x+$/);
  assert.equal(row.evidence.length, 400);
  const back = parseHistory(serializeHistory(r.history));
  assert.equal(back.at(-1).evidence, row.evidence);
  const legacy = ['id', 'key', 'company', 'title', 'start', 'end', 'current', 'source', 'source_url', 'status', 'added'].join('\t') + '\n'
    + ['1', 'li:janedoe', 'Acme', '', '', '', 'yes', 'export', '', 'confirmed', '2026-12-01'].join('\t') + '\n';
  const [old] = parseHistory(legacy);
  assert.equal(old.evidence, '');
  assert.equal(serializeHistory([old]).split('\n')[0], HISTORY_COLUMNS.join('\t'));
});

test('CLI: contacted sets, validates and clears the date', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-network-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'Connections.csv'), CSV);
    const run = (...args) => {
      const r = spawnSync(process.execPath, [join(ROOT, 'network.mjs'), ...args, '--json'], {
        cwd: ROOT, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root },
      });
      return { status: r.status, body: r.stdout ? JSON.parse(r.stdout) : null };
    };
    run('import');
    const url = '--url=https://www.linkedin.com/in/janedoe';
    assert.equal(run('contacted', url, '--date=2026-11-30').status, 0);
    assert.equal(run('list').body.people.find((p) => p.name === 'Jane Doe').last_contacted, '2026-11-30');
    assert.equal(run('contacted', url, '--date=2026-02-30').status, 2);
    assert.equal(run('contacted', url, '--date=2999-01-01').status, 2);
    assert.equal(run('contacted', url, '--clear').status, 0);
    assert.equal(run('list').body.people.find((p) => p.name === 'Jane Doe').last_contacted, '');
    const parsed = spawnSync(process.execPath, [join(ROOT, 'network.mjs'), 'parse-experience', '--json'], { input: PASTE_GROUPED, encoding: 'utf8' });
    assert.equal(JSON.parse(parsed.stdout).roles.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
