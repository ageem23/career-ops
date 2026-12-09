#!/usr/bin/env node
/**
 * network.mjs — your LinkedIn network as referral paths (personal extension).
 *
 * The one write path for two user-layer files, keyed by LinkedIn profile URL:
 *
 *   data/network-people.tsv   one row per connection: closeness, the
 *                             history-complete flag, notes, and a snapshot of
 *                             the export's current company/title
 *   data/network-history.tsv  one row per person per employer, with where the
 *                             row came from (export | search | pasted | manual)
 *                             and whether you confirmed it
 *
 * data/Connections.csv (LinkedIn's export) is read, never written: a re-export
 * replaces it, so nothing of yours can live there. Re-importing adds new
 * connections, refreshes current employers, and flags people missing from the
 * newer export instead of dropping them, so your marks are never lost.
 *
 * SCOPE: operational only, like linkedin-join.mjs. Who you know changes who you
 * contact and how; it is never an evaluation input and never a content source
 * for a CV, cover letter or form answer. `lookup` reads everyone you have not
 * marked skip (closest first), and only employer rows you confirmed (the export's own
 * current employer counts as confirmed): an unreviewed search proposal never
 * reaches an outreach draft.
 *
 * Run:
 *   node network.mjs import [--csv <path>] [--json]
 *   node network.mjs list [--closeness close,know] [--history not-started,needs-review,started,complete]
 *                         [--read none,ok,failed,reading] [--json]
 *   node network.mjs set --url <url[,url…]> --closeness <unreviewed|close|know|contact|skip> [--json]
 *   node network.mjs complete --url <url> [--undo] [--json]
 *   node network.mjs read-reset --url <url[,url…]> [--json]  (clear the automatic-read mark so the nightly
 *                                                       network-read.mjs may try them again)
 *   node network.mjs note --url <url> --text "<note>" [--json]
 *   node network.mjs contacted --url <url[,url…]> [--date YYYY-MM-DD | --clear] [--json]   (default date: today)
 *   node network.mjs parse-experience [--json]          (LinkedIn Experience text on stdin; prints roles, writes nothing)
 *   node network.mjs history-add --url <url> --company <name> [--title] [--start] [--end] [--current]
 *                                [--source manual|search|pasted] [--source-url <url>] [--proposed] [--json]
 *   node network.mjs history-add --stdin [--json]      (JSON array of rows on stdin; a row may carry
 *                                                       source_url and evidence, a line on what the source says)
 *   node network.mjs history-set --id <n> --status <confirmed|rejected|proposed>
 *                                [--company] [--title] [--start] [--end] [--current|--past] [--json]
 *   node network.mjs lookup --company <name> [--include-weak] [--summary|--json]
 *   node network.mjs companies [--include-weak] [--json]  (JSON array of company names on stdin; lists the
 *                                                       ones where you know someone, names and closeness only)
 *   node network.mjs --help
 */

import { readFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { parseCsv, findHeaderRow, parseConnectedOn, companyTokens, matchCompany } from './linkedin-join.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { acquireDirLock, releaseOrWarn } from './lib/dir-lock.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { localToday } from './lib/local-today.mjs';

// close: you follow up with them personally. know: you have met and talked,
// but no personal follow-up in the first round. contact: only a LinkedIn
// connection. skip: you don't want to talk to them. Every level but skip counts
// as a connection at a company (unreviewed too, listed last).
export const CLOSENESS = ['unreviewed', 'close', 'know', 'contact', 'skip'];
const RANK = { close: 0, know: 1, contact: 2, unreviewed: 3 };
/** Counts as a connection at a company: anyone you haven't skipped. */
export const isConnection = (p) => (p.closeness || 'unreviewed') !== 'skip';
/** How a level reads in lists and prompts. */
export function closenessText(c) {
  return { close: 'close', know: 'know them', contact: 'LinkedIn contact', unreviewed: 'not sorted yet' }[c || 'unreviewed'] ?? c;
}
export const HISTORY_STATES = ['not-started', 'needs-review', 'started', 'complete'];
export const HISTORY_STATUSES = ['proposed', 'confirmed', 'rejected'];
// profile: read off their LinkedIn Experience page by network-read.mjs.
export const HISTORY_SOURCES = ['export', 'search', 'pasted', 'manual', 'profile'];
// The automatic profile read (network-read.mjs), per person. '' = never tried.
// reading: a read began and never finished (the run died mid-profile). Only ok
// is a success; failed and reading both mean "do this one by hand", and
// nothing but `read-reset` puts the person back in the nightly queue.
export const READ_STATES = ['ok', 'failed', 'reading'];

// The columns a people file must have. Columns added later (PEOPLE_ADDED) are
// optional on read, so a file written before them still loads; the next write
// adds them.
const PEOPLE_REQUIRED = ['key', 'name', 'linkedin', 'closeness', 'history_complete', 'company', 'position',
  'connected_on', 'in_export', 'notes', 'first_seen', 'updated'];
const PEOPLE_ADDED = ['first_name', 'last_name', 'last_contacted', 'profile_read', 'profile_read_on', 'profile_read_note'];
export const PEOPLE_COLUMNS = [...PEOPLE_REQUIRED, ...PEOPLE_ADDED];
const HISTORY_REQUIRED = ['id', 'key', 'company', 'title', 'start', 'end', 'current', 'source', 'source_url',
  'status', 'added'];
// evidence: one line on what the source says, for a web-search suggestion.
const HISTORY_ADDED = ['evidence'];
export const HISTORY_COLUMNS = [...HISTORY_REQUIRED, ...HISTORY_ADDED];

export class NetworkError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// --- Keys --------------------------------------------------------------------

/**
 * The stable key for a connection: their profile URL, normalized so the same
 * profile spelled two ways is one person. A row with no URL (LinkedIn leaves it
 * blank for some members) falls back to the folded name.
 */
export function profileKey(url, name = '') {
  const raw = String(url ?? '').trim();
  if (raw) {
    try {
      const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      // www.linkedin.com, uk.linkedin.com and linkedin.com are one site.
      const host = u.hostname.toLowerCase().replace(/^(?:www|[a-z]{2})\.(?=linkedin\.com$)/, '');
      const path = decodeURIComponent(u.pathname).replace(/\/+$/, '').toLowerCase();
      if (host === 'linkedin.com' && path.startsWith('/in/')) return `li:${path.slice(4)}`;
      return `url:${host}${path}`;
    } catch {
      // fall through to the name key
    }
  }
  const folded = String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  return folded ? `name:${folded}` : '';
}

// --- TSV ---------------------------------------------------------------------

const cell = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();

function parseTsv(content, columns, label, required = columns) {
  if (content == null) return [];
  const lines = String(content).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.length);
  if (!lines.length) return [];
  const header = lines[0].split('\t').map((h) => h.trim());
  const missing = required.filter((c) => !header.includes(c));
  if (missing.length) {
    // A malformed file is an error, never "empty": writing back would erase it.
    throw new NetworkError('MALFORMED', `${label} is missing column(s): ${missing.join(', ')}. Fix or move the file; nothing was written.`);
  }
  return lines.slice(1).map((line) => {
    const cells = line.split('\t');
    const row = Object.fromEntries(columns.map((c) => [c, '']));
    header.forEach((h, i) => { row[h] = (cells[i] ?? '').trim(); });
    return row;
  });
}

function serializeTsv(rows, columns) {
  return [columns.join('\t'), ...rows.map((r) => columns.map((c) => cell(r[c])).join('\t'))].join('\n') + '\n';
}

export const parsePeople = (content) => parseTsv(content, PEOPLE_COLUMNS, 'data/network-people.tsv', PEOPLE_REQUIRED);
export const parseHistory = (content) => parseTsv(content, HISTORY_COLUMNS, 'data/network-history.tsv', HISTORY_REQUIRED)
  .map((r) => ({ ...r, id: Number(r.id) }));
export const serializePeople = (rows) => serializeTsv(rows, PEOPLE_COLUMNS);
export const serializeHistory = (rows) => serializeTsv(rows, HISTORY_COLUMNS);

// --- The export --------------------------------------------------------------

/**
 * Every connection in a LinkedIn Connections.csv, including those with no
 * employer listed (linkedin-join drops those; a close friend between jobs is
 * still a close friend).
 */
export function parseExport(text) {
  const rows = parseCsv(String(text ?? ''));
  const headerIdx = findHeaderRow(rows);
  if (headerIdx === -1) throw new NetworkError('NO_HEADER', 'No Connections.csv header row found. Is this a LinkedIn Connections export?');
  const header = rows[headerIdx].map((c) => c.trim().toLowerCase());
  const col = (n) => header.indexOf(n);
  const idx = { first: col('first name'), last: col('last name'), url: col('url'), company: col('company'), position: col('position'), connected: col('connected on') };
  const out = [];
  for (const cells of rows.slice(headerIdx + 1)) {
    if (!cells.length || cells.every((c) => !String(c).trim())) continue;
    const get = (k) => (idx[k] !== -1 && cells[idx[k]] != null ? String(cells[idx[k]]).trim() : '');
    const name = [get('first'), get('last')].filter(Boolean).join(' ');
    const key = profileKey(get('url'), name);
    if (!name || !key) continue;
    out.push({ key, name, first: get('first'), last: get('last'), linkedin: get('url'), company: get('company'), position: get('position'),
      connectedOn: parseConnectedOn(get('connected')).iso || '' });
  }
  return out;
}

/** Same employer? exact/strong company-name match (see linkedin-join.mjs). */
export function sameCompany(a, b) {
  const tier = matchCompany(companyTokens(a), companyTokens(b));
  return tier === 'exact' || tier === 'strong';
}

/**
 * Merge an export into the two tables. Pure: returns new arrays and counts.
 * Your closeness, notes, flags and every non-export history row are kept.
 */
export function mergeExport(people, history, exportRows, today) {
  const byKey = new Map(people.map((p) => [p.key, { ...p }]));
  const hist = history.map((h) => ({ ...h }));
  let nextId = hist.reduce((m, h) => Math.max(m, h.id || 0), 0) + 1;
  const seen = new Set();
  const counts = { added: 0, updated: 0, moved: 0, missing: 0, total: exportRows.length };

  for (const e of exportRows) {
    if (seen.has(e.key)) continue; // a duplicated export row is one person
    seen.add(e.key);
    let p = byKey.get(e.key);
    if (!p) {
      p = { key: e.key, closeness: 'unreviewed', history_complete: '', notes: '', first_seen: today };
      byKey.set(e.key, p);
      counts.added++;
    } else if (p.company !== e.company || p.position !== e.position || p.name !== e.name) {
      counts.updated++;
    }
    Object.assign(p, { name: e.name, first_name: e.first ?? '', last_name: e.last ?? '', linkedin: e.linkedin || p.linkedin || '',
      company: e.company, position: e.position, connected_on: e.connectedOn || p.connected_on || '', in_export: 'yes' });

    const current = hist.find((h) => h.key === e.key && h.source === 'export' && h.current === 'yes');
    if (!e.company) {
      if (current) { current.current = ''; counts.moved++; }
      continue;
    }
    if (current && sameCompany(current.company, e.company)) {
      current.title = e.position;
      continue;
    }
    if (current) { current.current = ''; counts.moved++; }
    hist.push({ id: nextId++, key: e.key, company: e.company, title: e.position, start: '', end: '', current: 'yes',
      source: 'export', source_url: '', status: 'confirmed', added: today });
  }

  for (const p of byKey.values()) {
    if (!seen.has(p.key) && p.in_export === 'yes') { p.in_export = ''; counts.missing++; }
    if (!seen.has(p.key) && !p.in_export) p.in_export = '';
  }
  return { people: [...byKey.values()], history: hist, counts };
}

// --- Derived state -----------------------------------------------------------

/** not-started | needs-review | started | complete — see the Network page filter. */
export function historyState(person, rows) {
  if (person.history_complete === 'yes') return 'complete';
  const mine = rows.filter((h) => h.key === person.key && h.status !== 'rejected');
  if (mine.some((h) => h.status === 'proposed')) return 'needs-review';
  if (mine.some((h) => h.source !== 'export')) return 'started';
  return 'not-started';
}

export function listPeople(people, history, { closeness = [], states = [], read = [] } = {}) {
  return people
    .map((p) => {
      const rows = history.filter((h) => h.key === p.key).sort((a, b) => (b.current === 'yes') - (a.current === 'yes') || a.id - b.id);
      return { ...p, history_state: historyState(p, history), history: rows };
    })
    .filter((p) => !closeness.length || closeness.includes(p.closeness || 'unreviewed'))
    .filter((p) => !states.length || states.includes(p.history_state))
    .filter((p) => !read.length || read.includes(p.profile_read || 'none'))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Who could open a door at `company`: anyone you haven't skipped with a
 * CONFIRMED employer row matching it, closest first, split into works-there-now (direct referral) and
 * worked-there-before (intro to former colleagues).
 */
export function lookupCompany(people, history, company, opts = {}) {
  return lookupIndexed(indexEmployers(people, history), company, opts);
}

/**
 * The confirmed employer rows of everyone not skipped, each with its company
 * name tokenized once. Tokenizing is the expensive part of a lookup, so a
 * many-company lookup builds this once instead of once per company.
 */
function indexEmployers(people, history) {
  const byKey = new Map(people.map((p) => [p.key, p]));
  const out = [];
  for (const h of history) {
    if (h.status !== 'confirmed') continue;
    const p = byKey.get(h.key);
    if (p && isConnection(p)) out.push({ h, p, tokens: companyTokens(h.company) });
  }
  return out;
}

function lookupIndexed(index, company, { includeWeak = false } = {}) {
  const target = companyTokens(company);
  const ok = (tier) => tier === 'exact' || tier === 'strong' || (includeWeak && tier === 'weak');
  const current = [];
  const past = [];
  for (const { h, p, tokens } of index) {
    const match = matchCompany(tokens, target);
    if (!ok(match)) continue;
    const hit = { key: p.key, name: p.name, linkedin: p.linkedin, closeness: p.closeness || 'unreviewed', notes: p.notes,
      last_contacted: p.last_contacted || '', company: h.company, title: h.title, start: h.start, end: h.end,
      source: h.source, match };
    (h.current === 'yes' ? current : past).push(hit);
  }
  const rank = (a, b) => (RANK[a.closeness || 'unreviewed'] ?? 9) - (RANK[b.closeness || 'unreviewed'] ?? 9) || a.name.localeCompare(b.name);
  const dedupe = (list) => list.filter((x, i) => list.findIndex((y) => y.key === x.key) === i);
  const currentKeys = new Set(current.map((c) => c.key));
  return {
    company,
    current: dedupe(current.sort(rank)),
    // Someone who works there now is listed once, as current.
    past: dedupe(past.filter((p) => !currentKeys.has(p.key)).sort(rank)),
  };
}

/**
 * lookupCompany for many companies at once (the web's tracker and follow-up
 * lists mark rows where you know someone). Only companies with at least one
 * person come back, each with names and closeness only: no notes, no URLs.
 * The usable rows are filtered and tokenized once up front, so a long tracker
 * stays cheap (re-tokenizing them per company took ~13 s on a 2,700-row tracker).
 * @returns {Record<string, { current: {name: string, closeness: string}[], past: {name: string, closeness: string}[] }>}
 */
export function lookupCompanies(people, history, companies, { includeWeak = false } = {}) {
  const index = indexEmployers(people, history);
  const out = {};
  if (!index.length) return out;
  for (const company of new Set(companies.map((c) => String(c ?? '').trim()).filter(Boolean))) {
    const r = lookupIndexed(index, company, { includeWeak });
    if (!r.current.length && !r.past.length) continue;
    const brief = (h) => ({ name: h.name, closeness: h.closeness });
    out[company] = { current: r.current.map(brief), past: r.past.map(brief) };
  }
  return out;
}

// --- Edits (pure) ------------------------------------------------------------

function requirePerson(people, url) {
  const key = profileKey(url);
  const p = people.find((x) => x.key === key || (url && x.key === url));
  if (!p) throw new NetworkError('NOT_FOUND', `No connection with profile ${url}`);
  return p;
}

const MAX_EVIDENCE = 400;

export function addHistoryRows(people, history, inputs, today) {
  let nextId = history.reduce((m, h) => Math.max(m, h.id || 0), 0) + 1;
  const rows = history.map((h) => ({ ...h }));
  const added = [];
  const skipped = [];
  const merged = [];
  for (const [i, raw] of inputs.entries()) {
    const p = requirePerson(people, raw.url ?? raw.linkedin ?? raw.key);
    const company = cell(raw.company);
    if (!company) throw new NetworkError('BAD_INPUT', `row ${i + 1}: company is required`);
    const source = raw.source ? String(raw.source) : 'manual';
    if (!HISTORY_SOURCES.includes(source) || source === 'export') throw new NetworkError('BAD_INPUT', `row ${i + 1}: source must be search, pasted or manual`);
    const start = cell(raw.start);
    const current = raw.current === true || raw.current === 'yes' ? 'yes' : '';
    // The same job already on file: same company, and the same start year, or
    // one side has no start year and both agree on whether it is current (the
    // export's row for a current job never has one). Rejected rows count, so a
    // re-search does not re-propose what you turned down.
    const known = rows.find((h) => h.key === p.key && sameCompany(h.company, company)
      && ((h.start || '') === start || ((!h.start || !start) && (h.current === 'yes') === (current === 'yes'))));
    if (known) {
      if (!known.start && start && known.status !== 'rejected') {
        // Fill in what the known row lacks; never overwrite what it has.
        known.start = start;
        if (!known.end) known.end = cell(raw.end);
        if (!known.title) known.title = cell(raw.title);
        if (!known.source_url) known.source_url = cell(raw.source_url ?? raw.sourceUrl);
        if (!known.evidence) known.evidence = cell(raw.evidence).slice(0, MAX_EVIDENCE);
        merged.push({ id: known.id, name: p.name, company: known.company });
      } else {
        skipped.push({ name: p.name, company });
      }
      continue;
    }
    const status = raw.status ? String(raw.status) : (source === 'manual' ? 'confirmed' : 'proposed');
    if (!HISTORY_STATUSES.includes(status)) throw new NetworkError('BAD_INPUT', `row ${i + 1}: status must be ${HISTORY_STATUSES.join(', ')}`);
    const row = { id: nextId++, key: p.key, company, title: cell(raw.title), start, end: current ? '' : cell(raw.end),
      current, source, source_url: cell(raw.source_url ?? raw.sourceUrl), status, added: today,
      evidence: cell(raw.evidence).slice(0, MAX_EVIDENCE) };
    rows.push(row);
    added.push(row);
  }
  return { history: rows, added, skipped, merged };
}

// --- Automatic profile reads (network-read.mjs) ---------------------------------

/** How many profile reads were started on `today` (any outcome): the daily cap counts these. */
export function readsStartedOn(people, today) {
  return people.filter((p) => p.profile_read && p.profile_read_on === today).length;
}

/**
 * Who the next automatic read takes, at most `limit` minus what today already
 * started. Only people with a LinkedIn /in/ profile, at the given closeness,
 * whose history is not-started and who were never tried: a failed or
 * interrupted read is never picked again (see READ_STATES).
 */
export function pickProfileReads(people, history, { limit, today, closeness = ['close'] }) {
  const budget = Math.max(0, limit - readsStartedOn(people, today));
  if (!budget) return [];
  return people
    .filter((p) => closeness.includes(p.closeness || 'unreviewed'))
    .filter((p) => p.key.startsWith('li:') && !p.profile_read)
    .filter((p) => historyState(p, history) === 'not-started')
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, budget);
}

/** The Experience page of a profile: the full list, which the profile page itself cuts short. */
export function experienceUrl(person) {
  return `https://www.linkedin.com/in/${encodeURIComponent(person.key.slice(3))}/details/experience/`;
}

/**
 * Check roles read off someone's Experience page against what the export says,
 * before anything is saved. Returns '' when they look right, or why not. The
 * export's current employer is the one fact we already trust: if none of the
 * roles read is that company, the page was misread (or is not theirs).
 */
export function checkReadRoles(person, roles) {
  if (!roles.length) return 'no roles found on the Experience page';
  if (person.company && !roles.some((r) => sameCompany(r.company, person.company))) {
    return `read ${roles.length} role(s), but none is ${person.company}, the current employer in your export`;
  }
  return '';
}

// A company cell that is really a location line ("Chicago, Illinois, United
// States", "Greater Boston Area", "Remote"). Narrow on purpose: "Metropolitan
// Opera" is a company.
const LOCATION_LIKE = /(?:^|,\s*)(?:united states|united kingdom|canada|india)$|\b(?:metropolitan|metro|greater \S.*) area$|^(?:remote|hybrid|on-site|onsite)$|^[^,]+,\s*[A-Z]{2}$/i;

/**
 * Why one role read off an Experience page looks misread, or '' when it looks
 * right. Only shapes a parser slip produces: a date, duration, employment type
 * or location where the company should be, the title repeated as the company,
 * a section heading, or years that cannot be. A role flagged here is saved for
 * you to confirm; the rest of the read is confirmed.
 */
export function suspectRole(role, today) {
  const company = String(role.company ?? '').trim();
  const year = Number(String(today).slice(0, 4)) || new Date().getFullYear();
  if (!/\p{L}/u.test(company)) return 'the company has no letters';
  if (company.length > 100) return 'the company is unusually long';
  if (company.includes(' · ')) return 'the company still carries a " · " suffix';
  if (DATE_RANGE.test(company) || DURATION.test(company) || EMPLOYMENT.test(company)) return 'the company reads like a date or job type';
  if (SECTION_END.test(company) || /^experience$/i.test(company)) return 'the company reads like a section heading';
  if (LOCATION_LIKE.test(company)) return 'the company reads like a location';
  if (role.title && company.toLowerCase() === String(role.title).trim().toLowerCase()) return 'the company and title are the same';
  const start = Number(role.start);
  const end = Number(role.end);
  if (role.start && (start < 1950 || start > year)) return `start year ${role.start} is not plausible`;
  if (role.end && (end > year || (role.start && end < start))) return `end year ${role.end} is not plausible`;
  return '';
}

/**
 * Record one read. ok saves the roles as confirmed rows, except a role
 * suspectRole() flags, which is saved as proposed with why (you confirm it on
 * the Network page); anything else saves no roles, only the mark and why.
 */
export function recordProfileRead(people, history, key, { state, note = '', roles = [], sourceUrl = '' }, today) {
  if (!READ_STATES.includes(state) && state !== '') throw new NetworkError('BAD_INPUT', `read state must be one of: ${READ_STATES.join(', ')}`);
  const p = people.find((x) => x.key === key);
  if (!p) throw new NetworkError('NOT_FOUND', `No connection with key ${key}`);
  let added = [];
  let merged = [];
  let next = history;
  if (state === 'ok' && roles.length) {
    const r = addHistoryRows(people, history, roles.map((x) => {
      const suspect = suspectRole(x, today);
      return {
        key, company: x.company, title: x.title, start: x.start, end: x.end, current: x.current,
        source: 'profile', source_url: sourceUrl, status: suspect ? 'proposed' : 'confirmed', evidence: suspect ? `Check: ${suspect}` : '',
      };
    }), today);
    ({ added, merged } = r);
    next = r.history;
  }
  Object.assign(p, { profile_read: state, profile_read_on: state ? today : '', profile_read_note: cell(note).slice(0, MAX_EVIDENCE), updated: today });
  return { people, history: next, added, merged };
}

// --- Pasted LinkedIn experience ---------------------------------------------

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE_RANGE = new RegExp(`^(?:${MONTH}\\s+)?(\\d{4})\\s*[-–—]\\s*(?:(present|current|now)|(?:${MONTH}\\s+)?(\\d{4}))(?:\\s*·.*)?$`, 'i');
const DURATION = /^(?:(?:full|part)[- ]time\s*·\s*)?(?:\d+\s*(?:yrs?|years?)(?:\s+\d+\s*(?:mos?|months?))?|\d+\s*(?:mos?|months?))$/i;
const EMPLOYMENT = /^(?:full[- ]time|part[- ]time|contract|contractor|self[- ]employed|freelance|internship|apprenticeship|seasonal|permanent|temporary)$/i;
const SECTION_END = /^(?:education|licenses?\s*&\s*certifications|volunteering|volunteer experience|skills|recommendations|projects|publications|honors\s*&\s*awards|courses|languages|interests|activity)$/i;

/** LinkedIn's copied text often doubles each line ("TitleTitle"), joined or on two lines. */
function undouble(line) {
  const t = line.trim();
  if (t.length % 2 === 0 && t.length >= 4 && t.slice(0, t.length / 2) === t.slice(t.length / 2)) return t.slice(0, t.length / 2).trim();
  return t;
}

const splitDot = (line) => {
  const i = line.lastIndexOf(' · ');
  return i === -1 ? [line, ''] : [line.slice(0, i).trim(), line.slice(i + 3).trim()];
};

/**
 * Roles from the Experience section copied off a LinkedIn profile. Each role
 * is anchored on its date line ("Jan 2020 - Present · 4 yrs"); the title and
 * company sit just above it, either as "Title / Company · Full-time" (one role
 * at a company) or under a company header with a total duration (several
 * roles at one company). A heuristic: the page shows the result as an
 * editable preview, and nothing is saved until you add it.
 */
export function parseExperience(text) {
  const raw = String(text ?? '').replace(/\r/g, '').split('\n').map(undouble).filter(Boolean);
  const lines = raw.filter((l, i) => i === 0 || l !== raw[i - 1]);
  const roles = [];
  let group = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (SECTION_END.test(line) && roles.length) break;
    if (DURATION.test(line) && i > 0) {
      group = lines[i - 1];
      continue;
    }
    const m = line.match(DATE_RANGE);
    if (!m) continue;
    const p1 = lines[i - 1] ?? '';
    const p2 = lines[i - 2] ?? '';
    let title = '';
    let company = '';
    const [head, tail] = splitDot(p1);
    if (tail && EMPLOYMENT.test(tail)) {
      // Title / "Company · Full-time": one role at that company.
      company = head;
      title = p2;
      group = '';
    } else if (EMPLOYMENT.test(p1)) {
      title = p2;
      company = group;
    } else if (group) {
      title = p1;
      company = group;
    } else {
      company = p1;
      title = p2;
    }
    if (!company || DATE_RANGE.test(company) || DURATION.test(company)) continue;
    if (DATE_RANGE.test(title) || DURATION.test(title) || /^experience$/i.test(title)) title = '';
    roles.push({ company, title, start: m[1], end: m[2] ? '' : (m[3] ?? ''), current: Boolean(m[2]) });
  }
  return roles;
}

// --- I/O ---------------------------------------------------------------------

export function networkPaths(root = getCareerOpsRoot()) {
  return {
    people: join(root, 'data', 'network-people.tsv'),
    history: join(root, 'data', 'network-history.tsv'),
    csv: join(root, 'data', 'Connections.csv'),
    lock: join(root, 'data', '.network.lock'),
  };
}

function readIfExists(path) {
  try {
    return readFileSync(path, 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export function loadNetwork(paths = networkPaths()) {
  return { people: parsePeople(readIfExists(paths.people)), history: parseHistory(readIfExists(paths.history)) };
}

export async function mutate(paths, fn) {
  mkdirSync(dirname(paths.people), { recursive: true });
  const lock = await acquireDirLock(paths.lock, {
    timeoutMs: 30_000,
    retryMs: 50,
    staleMs: 5 * 60_000,
    owner: { network: paths.people },
    timeoutError: () => new NetworkError('LOCK_TIMEOUT', `Timed out waiting for the network lock at ${paths.lock}`),
  });
  try {
    const state = loadNetwork(paths);
    const result = fn(state);
    if (result.people) writeFileAtomic(paths.people, serializePeople(result.people));
    if (result.history) writeFileAtomic(paths.history, serializeHistory(result.history));
    return result;
  } finally {
    releaseOrWarn(lock);
  }
}

// --- CLI ---------------------------------------------------------------------

const USAGE = readFileSync(new URL(import.meta.url), 'utf-8').match(/\* Run:\n([\s\S]*?)\n \*\//)?.[1].replace(/^ \* ?/gm, '') ?? '';

const csvList = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

function isIsoDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function readStdin() {
  try {
    return readFileSync(0, 'utf-8');
  } catch {
    return '';
  }
}

function printSummary(result) {
  const line = (h) => {
    const years = h.start || h.end ? ` (${h.start || '?'}–${h.end || (h.current ? 'now' : '?')})` : '';
    const via = h.match !== 'exact' ? ` [${h.match} match: "${h.company}"]` : '';
    return `    · ${h.name} (${closenessText(h.closeness)})${h.title ? ` — ${h.title}` : ''}${years}${via}\n        ${h.linkedin || '(no profile URL)'}${h.last_contacted ? `\n        last contacted: ${h.last_contacted}` : ''}${h.notes ? `\n        note: ${h.notes}` : ''}`;
  };
  console.log(`Who in your network knows "${result.company}"?\n`);
  if (!result.current.length && !result.past.length) {
    console.log("  Nobody you haven't skipped has a confirmed job there.");
    return;
  }
  if (result.current.length) {
    console.log('  Works there now (can refer you directly):');
    result.current.forEach((h) => console.log(line({ ...h, current: true })));
  }
  if (result.past.length) {
    console.log(`${result.current.length ? '\n' : ''}  Worked there before (can introduce you to former colleagues):`);
    result.past.forEach((h) => console.log(line(h)));
  }
}

async function main(argv) {
  const [command, ...args] = argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(USAGE);
    return 0;
  }
  const valueFlags = ['--csv', '--closeness', '--history', '--read', '--url', '--text', '--company', '--title', '--start', '--end',
    '--source', '--source-url', '--id', '--status', '--date'];
  const boolFlags = ['--json', '--summary', '--undo', '--current', '--past', '--proposed', '--stdin', '--include-weak', '--clear', '--help'];
  validateFlags(args, [...valueFlags, ...boolFlags], USAGE, { valueFlags, usageExitCode: 2 });
  const json = hasFlag(args, '--json');
  const out = (obj, text) => (json ? console.log(JSON.stringify(obj, null, 2)) : console.log(text ?? JSON.stringify(obj, null, 2)));
  const paths = networkPaths();
  const today = localToday();

  switch (command) {
    case 'import': {
      const csvPath = flagValue(args, '--csv') || paths.csv;
      if (!existsSync(csvPath)) throw new NetworkError('NO_EXPORT', `No LinkedIn export at ${csvPath}. Put Connections.csv in data/ or pass --csv.`);
      const exportRows = parseExport(readFileSync(csvPath, 'utf-8'));
      const { counts } = await mutate(paths, (s) => mergeExport(s.people, s.history, exportRows, today));
      out({ ok: true, ...counts }, `Imported ${counts.total} connections: ${counts.added} new, ${counts.updated} updated, ${counts.moved} changed employer, ${counts.missing} no longer in the export.`);
      return 0;
    }
    case 'list': {
      const { people, history } = loadNetwork(paths);
      const rows = listPeople(people, history, { closeness: csvList(flagValue(args, '--closeness')), states: csvList(flagValue(args, '--history')),
        read: csvList(flagValue(args, '--read')) });
      out({ people: rows }, rows.map((p) => `${p.closeness.padEnd(10)} ${p.history_state.padEnd(12)} ${p.name} — ${[p.position, p.company].filter(Boolean).join(' @ ')}`).join('\n') || '(nobody matches)');
      return 0;
    }
    case 'set': {
      const level = flagValue(args, '--closeness');
      if (!CLOSENESS.includes(level)) throw new NetworkError('BAD_INPUT', `--closeness must be one of: ${CLOSENESS.join(', ')}`);
      const urls = csvList(flagValue(args, '--url'));
      if (!urls.length) throw new NetworkError('BAD_INPUT', '--url is required');
      await mutate(paths, (s) => {
        for (const u of urls) Object.assign(requirePerson(s.people, u), { closeness: level, updated: today });
        return { people: s.people };
      });
      out({ ok: true, updated: urls.length }, `Set ${urls.length} to ${level}.`);
      return 0;
    }
    case 'complete': {
      const url = flagValue(args, '--url');
      const undo = hasFlag(args, '--undo');
      await mutate(paths, (s) => {
        Object.assign(requirePerson(s.people, url), { history_complete: undo ? '' : 'yes', updated: today });
        return { people: s.people };
      });
      out({ ok: true }, undo ? 'History reopened.' : 'History marked complete.');
      return 0;
    }
    case 'read-reset': {
      const urls = csvList(flagValue(args, '--url'));
      if (!urls.length) throw new NetworkError('BAD_INPUT', '--url is required');
      await mutate(paths, (s) => {
        for (const u of urls) Object.assign(requirePerson(s.people, u), { profile_read: '', profile_read_on: '', profile_read_note: '', updated: today });
        return { people: s.people };
      });
      out({ ok: true, updated: urls.length }, `Cleared the automatic-read mark on ${urls.length}.`);
      return 0;
    }
    case 'note': {
      const url = flagValue(args, '--url');
      const text = flagValue(args, '--text') ?? '';
      await mutate(paths, (s) => {
        Object.assign(requirePerson(s.people, url), { notes: cell(text), updated: today });
        return { people: s.people };
      });
      out({ ok: true }, 'Note saved.');
      return 0;
    }
    case 'contacted': {
      const urls = csvList(flagValue(args, '--url'));
      if (!urls.length) throw new NetworkError('BAD_INPUT', '--url is required');
      const clear = hasFlag(args, '--clear');
      const date = clear ? '' : (flagValue(args, '--date') || today);
      if (!clear && !isIsoDate(date)) throw new NetworkError('BAD_INPUT', '--date must be a real date in YYYY-MM-DD form');
      if (date > today) throw new NetworkError('BAD_INPUT', '--date cannot be in the future');
      await mutate(paths, (s) => {
        for (const u of urls) Object.assign(requirePerson(s.people, u), { last_contacted: date, updated: today });
        return { people: s.people };
      });
      out({ ok: true, updated: urls.length, date }, clear ? `Cleared last-contacted for ${urls.length}.` : `Marked ${urls.length} contacted on ${date}.`);
      return 0;
    }
    case 'parse-experience': {
      const roles = parseExperience(readStdin());
      out({ ok: true, roles }, roles.map((r) => `${r.company} · ${r.title || '(no title)'} · ${r.start}–${r.current ? 'now' : r.end || '?'}`).join('\n') || '(no roles found)');
      return 0;
    }
    case 'history-add': {
      let inputs;
      if (hasFlag(args, '--stdin')) {
        try {
          inputs = JSON.parse(readStdin());
        } catch {
          throw new NetworkError('BAD_INPUT', 'stdin is not valid JSON');
        }
        if (!Array.isArray(inputs)) throw new NetworkError('BAD_INPUT', 'stdin must be a JSON array of rows');
      } else {
        inputs = [{
          url: flagValue(args, '--url'), company: flagValue(args, '--company'), title: flagValue(args, '--title'),
          start: flagValue(args, '--start'), end: flagValue(args, '--end'), current: hasFlag(args, '--current'),
          source: flagValue(args, '--source') || 'manual', source_url: flagValue(args, '--source-url'),
          ...(hasFlag(args, '--proposed') ? { status: 'proposed' } : {}),
        }];
      }
      const result = await mutate(paths, (s) => addHistoryRows(s.people, s.history, inputs, today));
      out({ ok: true, added: result.added, skipped: result.skipped, merged: result.merged },
        `Added ${result.added.length} employer row(s)${result.merged.length ? `, filled in ${result.merged.length} known` : ''}${result.skipped.length ? `, skipped ${result.skipped.length} already known` : ''}.`);
      return 0;
    }
    case 'history-set': {
      const id = Number(flagValue(args, '--id'));
      const status = flagValue(args, '--status');
      if (status && !HISTORY_STATUSES.includes(status)) throw new NetworkError('BAD_INPUT', `--status must be one of: ${HISTORY_STATUSES.join(', ')}`);
      let row;
      await mutate(paths, (s) => {
        row = s.history.find((h) => h.id === id);
        if (!row) throw new NetworkError('NOT_FOUND', `No employer row #${id}`);
        for (const f of ['company', 'title', 'start', 'end']) {
          const v = flagValue(args, `--${f}`);
          if (v != null) row[f] = cell(v);
        }
        if (!row.company) throw new NetworkError('BAD_INPUT', 'company cannot be empty');
        if (hasFlag(args, '--current')) row.current = 'yes';
        if (hasFlag(args, '--past')) row.current = '';
        if (status) row.status = status;
        return { history: s.history };
      });
      out({ ok: true, row }, `Employer row #${id} saved.`);
      return 0;
    }
    case 'lookup': {
      const company = flagValue(args, '--company');
      if (!company) throw new NetworkError('BAD_INPUT', '--company is required');
      const { people, history } = loadNetwork(paths);
      const result = lookupCompany(people, history, company, { includeWeak: hasFlag(args, '--include-weak') });
      if (json) console.log(JSON.stringify(result, null, 2));
      else printSummary(result);
      return 0;
    }
    case 'companies': {
      let names;
      try {
        names = JSON.parse(readStdin());
      } catch {
        throw new NetworkError('BAD_INPUT', 'companies reads a JSON array of company names on stdin');
      }
      if (!Array.isArray(names) || names.some((n) => typeof n !== 'string')) {
        throw new NetworkError('BAD_INPUT', 'companies reads a JSON array of company names on stdin');
      }
      const { people, history } = loadNetwork(paths);
      const companies = lookupCompanies(people, history, names, { includeWeak: hasFlag(args, '--include-weak') });
      if (json) console.log(JSON.stringify({ companies }));
      else for (const [c, r] of Object.entries(companies)) console.log(`${c}: ${r.current.length} work there now, ${r.past.length} worked there before`);
      return 0;
    }
    default:
      console.error(`Unknown command "${command}".\n\n${USAGE}`);
      return 2;
  }
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, code: err.code || 'ERROR', error: err.message }));
      else console.error(`Error: ${err.message}`);
      process.exit(err instanceof NetworkError && err.code === 'BAD_INPUT' ? 2 : 1);
    },
  );
}
