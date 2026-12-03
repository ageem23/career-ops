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
  profileKey, parseExport, mergeExport, historyState, lookupCompany, addHistoryRows,
  parsePeople, serializePeople, NetworkError,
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

test('lookupCompany: close/know only, confirmed rows only, current vs past', () => {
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
  assert.equal(lookupCompany(people, history, 'Globex').past.length, 0);
  history = history.map((h) => (h.company === 'Globex' ? { ...h, status: 'confirmed' } : h));
  assert.equal(lookupCompany(people, history, 'Globex').past.length, 1);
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
    assert.equal(run('history-add', '--url', 'https://www.linkedin.com/in/janedoe', '--company', 'Globex', '--start', '2013', '--end', '2017').status, 0);
    const look = run('lookup', '--company', 'Globex').body;
    assert.deepEqual(look.past.map((h) => h.name), ['Jane Doe']);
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
