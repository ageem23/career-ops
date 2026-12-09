#!/usr/bin/env node
/**
 * network-read.mjs — read close contacts' employer history off their LinkedIn
 * Experience pages, a few a night (personal extension).
 *
 * Runs like the LinkedIn job search (providers/linkedin.mjs): the same saved
 * signed-in browser profile, headless, never an interactive login, random
 * pauses. It is not a job provider (scan.mjs would load it as one), so the
 * nightly script calls it right after the scan, when the profile is free.
 *
 * Each night it takes up to --limit people (default 10, never more than 25 a
 * day: the cap counts every read started today, so a second run the same day
 * reads only what is left of it). It takes close contacts whose history is
 * not started and who were never tried, alphabetically.
 *
 * Every person is tried ONCE. Before their page loads they are marked
 * `reading`; afterwards `ok` or `failed`, with why. Neither failed nor reading
 * (a run that died mid-profile) is ever picked again: the Network page lists
 * them under "Auto-read failed" for you to paste by hand. `node network.mjs
 * read-reset --url <url>` puts someone back in the queue, and `--url` here
 * reads one person now.
 *
 * What counts as read properly: the Experience page gave at least one dated
 * role, and one of them is the employer your Connections export lists for
 * them. Roles from a read that passes are saved CONFIRMED (source "LinkedIn
 * profile"), except one whose company looks misread (suspectRole() in
 * network.mjs: a date, location or heading where the company should be,
 * impossible years), which is saved proposed with why, to confirm on the
 * Network page. A read that fails saves no roles.
 *
 * If LinkedIn shows a security check, a sign-in wall or a restriction notice,
 * the run stops at once, the person being read is left untried (not their
 * fault), and every later run does nothing until you clear the check in a
 * browser and run `--resume`. A session that is simply logged out stops the
 * run before any profile is opened, with no pause: log in with
 * `node scan.mjs --login linkedin`.
 *
 * Run:
 *   node network-read.mjs [--limit 10] [--closeness close] [--headed] [--json]
 *   node network-read.mjs --url <profile url> [--headed] [--json]   (one person now, even if tried before)
 *   node network-read.mjs --plan [--limit 10] [--json]               (who the next run takes; opens nothing)
 *   node network-read.mjs --status [--json]
 *   node network-read.mjs --resume                                   (lift a pause after a security check)
 */

import { readFileSync, writeFileSync, existsSync, rmSync } from 'fs';
import { join } from 'path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { localToday } from './lib/local-today.mjs';
import {
  networkPaths, loadNetwork, mutate, pickProfileReads, readsStartedOn, recordProfileRead, experienceUrl,
  checkReadRoles, parseExperience, historyState, profileKey, NetworkError,
} from './network.mjs';

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 25;
// Pause between two profiles, in ms.
export const DELAY_BETWEEN = [45_000, 150_000];

// A page LinkedIn shows instead of a profile when it wants a human: any of
// these stops the whole run and pauses later ones.
const STOP_URL = /\/(?:checkpoint|challenge|authwall|uas\/login|login)(?:[/?#]|$)/i;
const STOP_TEXT = /security check|security verification|verify (?:that )?you(?:'|’)?re (?:a )?human|captcha|account (?:has been |is )?restricted|unusual activity|sign in to (?:see|view)|join linkedin to/i;
const UNAVAILABLE_TEXT = /this page doesn(?:'|’)t exist|page not found|profile (?:is )?(?:not available|unavailable)|this profile is not available/i;

/**
 * What one page read was. stop: LinkedIn wants a human, end the run. failed:
 * this person's history could not be read properly. ok: roles that passed the
 * check against the export.
 * @returns {{ kind: 'stop' | 'failed', reason: string } | { kind: 'ok', roles: object[] }}
 */
export function classifyRead(person, page) {
  let path = '';
  try { path = new URL(page.finalUrl || '').pathname; } catch { /* no URL */ }
  if (STOP_URL.test(path)) return { kind: 'stop', reason: `LinkedIn sent the browser to ${path}` };
  if (page.error) return { kind: 'failed', reason: `page did not load (${page.error})` };
  const text = String(page.text ?? '');
  const roles = parseExperience(text);
  // The text heuristics only count on a page with no roles: a role's own
  // description can say "unusual activity" (a fraud analyst) or "captcha".
  if (!roles.length && STOP_TEXT.test(text)) return { kind: 'stop', reason: `LinkedIn showed: "${text.match(STOP_TEXT)[0]}"` };
  if (page.status === 404 || (!roles.length && UNAVAILABLE_TEXT.test(text))) return { kind: 'failed', reason: 'profile not available' };
  if (!text.trim()) return { kind: 'failed', reason: 'the Experience page came back empty' };
  const problem = checkReadRoles(person, roles);
  if (problem) return { kind: 'failed', reason: problem };
  return { kind: 'ok', roles };
}

export const pausePath = (root = getCareerOpsRoot()) => join(root, 'data', '.network-read-paused.json');

export function readPause(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return { since: '?', reason: 'pause file is unreadable' };
  }
}

const randomBetween = ([min, max]) => Math.floor(min + Math.random() * (max - min));

/**
 * One run. Every dependency with a side effect outside the network files is
 * passed in, so tests drive it with a fake reader and no waiting.
 */
export async function runProfileReads({
  paths = networkPaths(), pauseFile = pausePath(), today = localToday(), limit = DEFAULT_LIMIT, closeness = ['close'],
  onlyUrl = '', openReader, wait = (ms) => new Promise((r) => setTimeout(r, ms)), delay = DELAY_BETWEEN, log = () => {},
}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new NetworkError('BAD_INPUT', `--limit must be 1 to ${MAX_LIMIT}`);
  const paused = readPause(pauseFile);
  if (paused) return { status: 'paused', pause: paused, results: [] };

  const { people, history } = loadNetwork(paths);
  let queue;
  if (onlyUrl) {
    const key = profileKey(onlyUrl);
    const p = people.find((x) => x.key === key);
    if (!p) throw new NetworkError('NOT_FOUND', `No connection with profile ${onlyUrl}`);
    if (!p.key.startsWith('li:')) throw new NetworkError('BAD_INPUT', `${p.name} has no LinkedIn /in/ profile URL`);
    queue = readsStartedOn(people, today) < limit ? [p] : [];
  } else {
    queue = pickProfileReads(people, history, { limit, today, closeness });
  }
  if (!queue.length) {
    return { status: readsStartedOn(people, today) >= limit ? 'cap-reached' : 'nothing-to-read', results: [] };
  }

  const reader = await openReader();
  const results = [];
  try {
    if (!(await reader.checkSession())) return { status: 'signed-out', results };
    for (const [i, person] of queue.entries()) {
      if (i > 0) await wait(randomBetween(delay));
      const url = experienceUrl(person);
      await mutate(paths, (s) => recordProfileRead(s.people, s.history, person.key, { state: 'reading' }, today));
      let page;
      try {
        page = await reader.read(url);
      } catch (err) {
        page = { finalUrl: url, status: 0, text: '', error: String(err?.message ?? err).split('\n')[0] };
      }
      const c = classifyRead(person, page);
      if (c.kind === 'stop') {
        // Not this person's fault: leave them untried for after the pause.
        await mutate(paths, (s) => recordProfileRead(s.people, s.history, person.key, { state: '' }, today));
        const pause = { since: today, reason: c.reason, at: person.name };
        writeFileSync(pauseFile, JSON.stringify(pause, null, 2) + '\n');
        log(`  ■ ${person.name}: ${c.reason}. Stopping; later runs are paused.`);
        return { status: 'paused', pause, results };
      }
      if (c.kind === 'failed') {
        await mutate(paths, (s) => recordProfileRead(s.people, s.history, person.key, { state: 'failed', note: c.reason }, today));
        results.push({ name: person.name, linkedin: person.linkedin, state: 'failed', reason: c.reason });
        log(`  ✗ ${person.name}: ${c.reason}`);
        continue;
      }
      let saved;
      await mutate(paths, (s) => {
        saved = recordProfileRead(s.people, s.history, person.key,
          { state: 'ok', note: `${c.roles.length} role(s) read`, roles: c.roles, sourceUrl: url }, today);
        return saved;
      });
      results.push({ name: person.name, linkedin: person.linkedin, state: 'ok', roles: c.roles.length, added: saved.added.length, merged: saved.merged.length });
      log(`  ✓ ${person.name}: ${c.roles.length} role(s), ${saved.added.length} new to review`);
    }
    return { status: 'done', results };
  } finally {
    await reader.close();
  }
}

/** Counts for --status and the nightly summary line. */
export function readStatus(people, history, { closeness = ['close'], limit = DEFAULT_LIMIT, today = localToday() } = {}) {
  const group = people.filter((p) => closeness.includes(p.closeness || 'unreviewed'));
  const count = (s) => group.filter((p) => p.profile_read === s).length;
  const remaining = group.filter((p) => p.key.startsWith('li:') && !p.profile_read && historyState(p, history) === 'not-started').length;
  return {
    people: group.length, ok: count('ok'), failed: count('failed'), interrupted: count('reading'), remaining,
    nights_left: Math.ceil(remaining / limit), started_today: readsStartedOn(people, today),
  };
}

export function summaryLine(run, status, pause) {
  if (pause) return `Network profiles: PAUSED since ${pause.since}: ${pause.reason}. Clear it in a browser, then run: node network-read.mjs --resume`;
  const ok = run.results.filter((r) => r.state === 'ok').length;
  const failed = run.results.filter((r) => r.state === 'failed').length;
  const head = {
    'signed-out': 'not run, LinkedIn session is logged out (node scan.mjs --login linkedin)',
    'cap-reached': "today's cap already used",
    'nothing-to-read': 'nobody left to read',
  }[run.status] ?? `${ok} read${failed ? `, ${failed} failed (do by hand: Network page, Auto-read failed)` : ''}`;
  const todo = status.failed + status.interrupted;
  return `Network profiles: ${head}. ${status.remaining} left (~${status.nights_left} night(s))${todo ? `, ${todo} to do by hand` : ''}.`;
}

// --- CLI ---------------------------------------------------------------------

const USAGE = readFileSync(new URL(import.meta.url), 'utf-8').match(/\* Run:\n([\s\S]*?)\n \*\//)?.[1].replace(/^ \* ?/gm, '') ?? '';

async function main(args) {
  if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
    console.log(USAGE);
    return 0;
  }
  const valueFlags = ['--limit', '--closeness', '--url'];
  validateFlags(args, [...valueFlags, '--headed', '--plan', '--status', '--resume', '--json', '--help'], USAGE, { valueFlags, usageExitCode: 2 });
  const json = hasFlag(args, '--json');
  const limit = flagValue(args, '--limit') == null ? DEFAULT_LIMIT : Number(flagValue(args, '--limit'));
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new NetworkError('BAD_INPUT', `--limit must be 1 to ${MAX_LIMIT}`);
  const closeness = String(flagValue(args, '--closeness') ?? 'close').split(',').map((s) => s.trim()).filter(Boolean);
  const paths = networkPaths();
  const pauseFile = pausePath();
  const today = localToday();
  const print = (obj, text) => console.log(json ? JSON.stringify(obj, null, 2) : text);

  if (hasFlag(args, '--resume')) {
    const had = readPause(pauseFile);
    rmSync(pauseFile, { force: true });
    print({ ok: true, was_paused: Boolean(had) }, had ? 'Pause lifted. The next run reads again.' : 'Not paused.');
    return 0;
  }
  if (hasFlag(args, '--status') || hasFlag(args, '--plan')) {
    const { people, history } = loadNetwork(paths);
    const status = readStatus(people, history, { closeness, limit, today });
    const pause = readPause(pauseFile);
    if (hasFlag(args, '--plan')) {
      const next = pickProfileReads(people, history, { limit, today, closeness });
      print({ paused: pause, next: next.map((p) => ({ name: p.name, company: p.company, url: experienceUrl(p) })) },
        `${pause ? `PAUSED since ${pause.since}: ${pause.reason}\n` : ''}Next run reads ${next.length}:\n${next.map((p) => `  ${p.name}${p.company ? ` (${p.company})` : ''}`).join('\n')}`);
      return 0;
    }
    print({ ...status, paused: pause },
      `${status.people} ${closeness.join('/')} contacts: ${status.ok} read, ${status.failed} failed, ${status.interrupted} interrupted, ${status.remaining} left (~${status.nights_left} night(s) at ${limit}).`
      + (pause ? `\nPAUSED since ${pause.since}: ${pause.reason}. Run --resume once it is cleared.` : ''));
    return 0;
  }

  const { openProfileReader } = await import('./lib/linkedin-profile-reader.mjs');
  const run = await runProfileReads({
    paths, pauseFile, today, limit, closeness, onlyUrl: flagValue(args, '--url') ?? '',
    openReader: () => openProfileReader({ headed: hasFlag(args, '--headed') }),
    log: json ? () => {} : (m) => console.log(m),
  });
  const { people, history } = loadNetwork(paths);
  const status = readStatus(people, history, { closeness, limit, today });
  print({ ...run, counts: status }, summaryLine(run, status, run.status === 'paused' ? run.pause : null));
  return run.status === 'signed-out' ? 1 : 0;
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
