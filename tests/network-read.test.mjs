// tests/network-read.test.mjs — the nightly LinkedIn profile read: who it
// picks, the daily cap, how a page is judged, and that nobody is tried twice.
// A fake reader stands in for the browser; fixture people are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseExport, mergeExport, pickProfileReads, recordProfileRead, checkReadRoles, experienceUrl, loadNetwork, suspectRole,
  serializePeople, serializeHistory, networkPaths, listPeople,
} from '../network.mjs';
import { classifyRead, runProfileReads, readStatus, summaryLine } from '../network-read.mjs';

const CSV = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
Ann,Able,https://www.linkedin.com/in/annable,,Acme Corp,VP Engineering,14 Aug 2021
Bob,Baker,https://www.linkedin.com/in/bobbaker,,Globex,Staff Engineer,02 Feb 2019
Cy,Cole,https://www.linkedin.com/in/cycole,,Initech,Director,01 Jan 2020
Di,Dunn,https://www.linkedin.com/in/didunn,,Hooli,Engineer,01 Jan 2020
`;

const ANN_PAGE = `Experience
VP Engineering
Acme Corp · Full-time
Jan 2021 - Present · 3 yrs 11 mos
Watched for unusual activity in the payments platform.
Engineering Manager
Globex Corporation · Contract
Mar 2016 – Dec 2020 · 4 yrs 10 mos`;

const WRONG_PAGE = `Experience
Barista
Coffee Place · Part-time
2010 - 2012 · 2 yrs`;

function network(closeAll = true) {
  const { people, history } = mergeExport([], [], parseExport(CSV), '2026-12-01');
  for (const p of people) if (closeAll || p.name !== 'Di Dunn') p.closeness = 'close';
  return { people, history };
}

function tempRoot(state) {
  const root = mkdtempSync(join(tmpdir(), 'co-netread-'));
  mkdirSync(join(root, 'data'));
  const paths = networkPaths(root);
  writeFileSync(paths.people, serializePeople(state.people));
  writeFileSync(paths.history, serializeHistory(state.history));
  return { root, paths, pauseFile: join(root, 'data', '.network-read-paused.json') };
}

/** A reader that serves canned pages by profile slug. */
function fakeReader(pages, { session = true } = {}) {
  const calls = { opened: 0, reads: [], closed: 0 };
  const open = async () => {
    calls.opened++;
    return {
      checkSession: async () => session,
      read: async (url) => {
        calls.reads.push(url);
        const slug = url.match(/\/in\/([^/]+)/)[1];
        const page = pages[slug];
        if (page instanceof Error) throw page;
        return { finalUrl: url, status: 200, ...page };
      },
      close: async () => { calls.closed++; },
    };
  };
  return { open, calls };
}

const noWait = async () => {};

test('pickProfileReads takes close, never-tried, not-started people, up to what is left of today', () => {
  const { people, history } = network(false);
  people.find((p) => p.name === 'Bob Baker').profile_read = 'failed';
  const picked = pickProfileReads(people, history, { limit: 10, today: '2026-12-09' });
  assert.deepEqual(picked.map((p) => p.name), ['Ann Able', 'Cy Cole'], 'Di is not close, Bob was tried');

  Object.assign(people.find((p) => p.name === 'Bob Baker'), { profile_read_on: '2026-12-09' });
  assert.deepEqual(pickProfileReads(people, history, { limit: 2, today: '2026-12-09' }).map((p) => p.name), ['Ann Able'],
    "a read started today counts against today's cap, whatever its outcome");
  assert.equal(pickProfileReads(people, history, { limit: 1, today: '2026-12-09' }).length, 0);

  people.find((p) => p.name === 'Ann Able').profile_read = 'reading';
  assert.deepEqual(pickProfileReads(people, history, { limit: 10, today: '2026-12-10' }).map((p) => p.name), ['Cy Cole'],
    'an interrupted read is never picked again');
});

test('experienceUrl opens the full Experience list', () => {
  const { people } = network();
  assert.equal(experienceUrl(people[0]), 'https://www.linkedin.com/in/annable/details/experience/');
});

test('checkReadRoles wants the export employer among the roles read', () => {
  const ann = network().people.find((p) => p.name === 'Ann Able');
  assert.equal(checkReadRoles(ann, [{ company: 'Acme Corp, Inc.' }]), '');
  assert.match(checkReadRoles(ann, [{ company: 'Coffee Place' }]), /none is Acme Corp/);
  assert.match(checkReadRoles(ann, []), /no roles/);
  assert.equal(checkReadRoles({ ...ann, company: '' }, [{ company: 'Anything' }]), '', 'no export employer, nothing to check against');
});

test('classifyRead: a challenge stops the run, a bad page fails the person, a good one passes', () => {
  const ann = network().people.find((p) => p.name === 'Ann Able');
  const at = (finalUrl, extra = {}) => ({ finalUrl, status: 200, text: '', ...extra });
  assert.equal(classifyRead(ann, at('https://www.linkedin.com/checkpoint/challenge/abc')).kind, 'stop');
  assert.equal(classifyRead(ann, at('https://www.linkedin.com/authwall?trk=x')).kind, 'stop');
  assert.equal(classifyRead(ann, at('https://www.linkedin.com/in/annable/details/experience/', { text: "Let's do a quick security check" })).kind, 'stop');

  const ok = classifyRead(ann, at('https://www.linkedin.com/in/annable/details/experience/', { text: ANN_PAGE }));
  assert.equal(ok.kind, 'ok', 'a role description saying "unusual activity" is not a challenge');
  assert.equal(ok.roles.length, 2);

  const failed = (extra) => classifyRead(ann, at('https://www.linkedin.com/in/annable/details/experience/', extra));
  assert.match(failed({ error: 'timed out' }).reason, /did not load/);
  assert.match(failed({ status: 404 }).reason, /not available/);
  assert.match(failed({ text: "This page doesn't exist" }).reason, /not available/);
  assert.match(failed({ text: '   ' }).reason, /empty/);
  assert.match(failed({ text: 'Experience\nNothing to see for now' }).reason, /no roles/);
  assert.match(failed({ text: WRONG_PAGE }).reason, /none is Acme Corp/);
});

test('a run saves good reads as proposed, marks failures, and tries nobody twice', async () => {
  const { root, paths, pauseFile } = tempRoot(network(false));
  try {
    const { open, calls } = fakeReader({ annable: { text: ANN_PAGE }, bobbaker: { text: WRONG_PAGE }, cycole: new Error('Target closed') });
    const run = await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 10, openReader: open, wait: noWait });
    assert.equal(run.status, 'done');
    assert.equal(calls.reads.length, 3, 'Di is not close');
    assert.equal(calls.closed, 1);

    const { people, history } = loadNetwork(paths);
    const by = (n) => people.find((p) => p.name === n);
    assert.equal(by('Ann Able').profile_read, 'ok');
    assert.equal(by('Ann Able').profile_read_on, '2026-12-09');
    assert.equal(by('Bob Baker').profile_read, 'failed');
    assert.match(by('Bob Baker').profile_read_note, /none is Globex/);
    assert.equal(by('Cy Cole').profile_read, 'failed');
    assert.match(by('Cy Cole').profile_read_note, /Target closed/);

    const annRows = history.filter((h) => h.key === by('Ann Able').key);
    const globex = annRows.find((h) => h.company === 'Globex Corporation');
    assert.equal(globex.source, 'profile');
    assert.equal(globex.status, 'confirmed', 'a read that passes the export check is confirmed');
    assert.equal(globex.evidence, '');
    assert.equal(globex.source_url, 'https://www.linkedin.com/in/annable/details/experience/');
    const acme = annRows.find((h) => h.company === 'Acme Corp');
    assert.equal(acme.source, 'export', 'the current job fills in the export row');
    assert.equal(acme.start, '2021');
    assert.equal(history.filter((h) => h.key === by('Bob Baker').key && h.source === 'profile').length, 0, 'a failed read saves no roles');

    assert.deepEqual(listPeople(people, history, { read: ['failed'] }).map((p) => p.name), ['Bob Baker', 'Cy Cole']);

    const again = fakeReader({});
    const next = await runProfileReads({ paths, pauseFile, today: '2026-12-10', limit: 10, openReader: again.open, wait: noWait });
    assert.equal(next.status, 'nothing-to-read');
    assert.equal(again.calls.opened, 0, 'no browser is opened when nobody is left');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the daily cap holds across two runs on one day', async () => {
  const { root, paths, pauseFile } = tempRoot(network());
  try {
    const pages = { annable: { text: ANN_PAGE }, bobbaker: { text: WRONG_PAGE }, cycole: { text: WRONG_PAGE }, didunn: { text: WRONG_PAGE } };
    const first = fakeReader(pages);
    await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 2, openReader: first.open, wait: noWait });
    assert.equal(first.calls.reads.length, 2);
    const second = fakeReader(pages);
    const run = await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 2, openReader: second.open, wait: noWait });
    assert.equal(run.status, 'cap-reached');
    assert.equal(second.calls.opened, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a security check stops the run, leaves that person untried, and pauses later runs', async () => {
  const { root, paths, pauseFile } = tempRoot(network(false));
  try {
    const { open, calls } = fakeReader({
      annable: { text: ANN_PAGE },
      bobbaker: { finalUrl: 'https://www.linkedin.com/checkpoint/challenge/xyz', text: '' },
      cycole: { text: ANN_PAGE },
    });
    const run = await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 10, openReader: open, wait: noWait });
    assert.equal(run.status, 'paused');
    assert.equal(calls.reads.length, 2, 'Cy is never opened');
    assert.ok(existsSync(pauseFile));
    const { people } = loadNetwork(paths);
    assert.equal(people.find((p) => p.name === 'Bob Baker').profile_read, '', 'not their fault: still untried');
    assert.equal(people.find((p) => p.name === 'Ann Able').profile_read, 'ok');

    const later = fakeReader({});
    const next = await runProfileReads({ paths, pauseFile, today: '2026-12-10', limit: 10, openReader: later.open, wait: noWait });
    assert.equal(next.status, 'paused');
    assert.equal(later.calls.opened, 0, 'a paused run opens no browser');
    assert.match(summaryLine(next, readStatus(people, []), next.pause), /PAUSED since 2026-12-09/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a logged-out session stops before any profile and marks nobody', async () => {
  const { root, paths, pauseFile } = tempRoot(network(false));
  try {
    const { open, calls } = fakeReader({}, { session: false });
    const run = await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 10, openReader: open, wait: noWait });
    assert.equal(run.status, 'signed-out');
    assert.equal(calls.reads.length, 0);
    assert.equal(calls.closed, 1);
    assert.ok(!existsSync(pauseFile), 'logged out is not a pause');
    assert.ok(loadNetwork(paths).people.every((p) => !p.profile_read));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--url reads one person again even after a failure, within the cap', async () => {
  const state = network(false);
  Object.assign(state.people.find((p) => p.name === 'Bob Baker'), { profile_read: 'failed', profile_read_on: '2026-12-01', profile_read_note: 'x' });
  const { root, paths, pauseFile } = tempRoot(state);
  try {
    const { open, calls } = fakeReader({ bobbaker: { text: ANN_PAGE.replace('Acme Corp', 'Globex') } });
    const run = await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 10, onlyUrl: 'https://www.linkedin.com/in/bobbaker/', openReader: open, wait: noWait });
    assert.equal(run.status, 'done');
    assert.deepEqual(calls.reads, ['https://www.linkedin.com/in/bobbaker/details/experience/']);
    assert.equal(loadNetwork(paths).people.find((p) => p.name === 'Bob Baker').profile_read, 'ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recordProfileRead with an empty state clears the mark', () => {
  const { people, history } = network();
  const key = people[0].key;
  recordProfileRead(people, history, key, { state: 'reading' }, '2026-12-09');
  assert.equal(people[0].profile_read_on, '2026-12-09');
  recordProfileRead(people, history, key, { state: '' }, '2026-12-09');
  assert.equal(people[0].profile_read, '');
  assert.equal(people[0].profile_read_on, '');
});

test('suspectRole flags parser slips and nothing that is just an unusual name', () => {
  const ok = (company, extra = {}) => assert.equal(suspectRole({ company, title: 'Analyst', start: '2015', end: '2021', ...extra }, '2026-12-09'), '', company);
  ok('Metropolitan Opera');
  ok('University of Wisconsin Oshkosh');
  ok('FTI');
  ok('Acme, Inc.');
  ok('Remote Year');
  ok('Globex', { start: '2024', end: '', current: true });
  const bad = (company, re, extra = {}) => assert.match(suspectRole({ company, title: 'Analyst', start: '2015', end: '2021', ...extra }, '2026-12-09'), re, company);
  bad('Chicago, Illinois, United States', /location/);
  bad('Greater Boston Area', /location/);
  bad('New York, NY', /location/);
  bad('Remote', /location/);
  bad('Full-time', /date or job type/);
  bad('3 yrs 2 mos', /date or job type/);
  bad('Acme · Full-time', /suffix/);
  bad('Education', /section heading/);
  bad('Analyst', /same/);
  bad('2019', /no letters/);
  bad('Acme', /start year 2031/, { start: '2031', end: '' });
  bad('Acme', /end year 2014/, { start: '2015', end: '2014' });
});

test('one misread role in a good read is held for review; the rest are confirmed', async () => {
  const { root, paths, pauseFile } = tempRoot(network(false));
  try {
    const page = ANN_PAGE + `
Consultant
Chicago, Illinois, United States · Contract
2012 - 2015 · 3 yrs`;
    const { open } = fakeReader({ annable: { text: page }, bobbaker: { text: WRONG_PAGE }, cycole: { text: WRONG_PAGE } });
    await runProfileReads({ paths, pauseFile, today: '2026-12-09', limit: 1, openReader: open, wait: noWait });
    const { people, history } = loadNetwork(paths);
    const ann = people.find((p) => p.name === 'Ann Able');
    const rows = history.filter((h) => h.key === ann.key && h.source === 'profile');
    const held = rows.find((h) => h.company.startsWith('Chicago'));
    assert.equal(held.status, 'proposed');
    assert.match(held.evidence, /^Check: .*location/);
    assert.equal(rows.find((h) => h.company === 'Globex Corporation').status, 'confirmed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
