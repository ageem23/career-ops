// tests/morning-brief.test.mjs — the nightly "check last night's batch run" brief.
//
// Builds a fake night (run logs, batch state, a report, a tracker) in a temp
// directory and checks what morning-brief.mjs makes of it: the night window,
// pay-floor skips told apart from real failures, a missing run flagged, and the
// health check diffed against the previous brief. node:test suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildBrief, explainNotCompleted, previousDate, renderMarkdown, sameEmployer, splitRuns, parseRun,
  workerErrorFromLog, median, summaryPrompt, parseFirstPass,
} from '../morning-brief.mjs';

const iso = (...a) => new Date(...a).toISOString();

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'morning-brief-'));
  const w = (rel, text) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); };
  w('tmp/nightly-2026-11-11.log', [
    '================================================',
    '  Nightly career-ops run — 2026-11-11_180003',
    'Companies scanned:     46',
    'New offers added:      5',
    '🚨 FIX NEEDED: 2 target(s) have been unreachable for 3+ runs:',
    '   Parloa, Hightouch',
    'Errors (1):',
    '  ✗ LinkedIn — VP of Engineering: page.goto: Timeout 30000ms exceeded.',
    '',
    '=== Scan complete: 18:16:54 — summary: tmp/nightly-latest-summary.txt ===',
  ].join('\n'));
  w('tmp/nightly-2026-11-11-eval.log', [
    '  Nightly career-ops run — 2026-11-11_220001',
    'imported 3 new offer(s) of 3 pending',
    '=== Verifying pipeline integrity ===',
    '⚠️  Possible duplicates: #1, #2 (Old — Role)',
    '⚠️  Orphan report — no tracker row references #99',
    '⚠️  #7045: unknown employer (?) but the tracker has no Via column — add it with: node merge-tracker.mjs --migrate-via',
    '✅ All statuses are canonical',
    '',
    '=== Run complete: 22:42:10 — summary: tmp/nightly-latest-summary.txt ===',
  ].join('\n'));
  // No -late.log: the 04:00 run never happened.
  w('batch/batch-input.tsv', [
    'id\turl\tsource\tnotes',
    '1\thttps://a/1\tn\tEarlier | Daytime Role',
    '2\thttps://a/2\tn\tAcme | Director of Engineering | Remote',
    '3\thttps://a/3\tn\tCheapCo | Team Lead',
    '4\thttps://a/4\tn\tBrokenCo | Head of AI',
  ].join('\n') + '\n');
  w('batch/batch-state.tsv', [
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    `1\thttps://a/1\tcompleted\t${iso(2026, 10, 11, 17, 15)}\t-\t100\t3.9\t-\t0`,
    `2\thttps://a/2\tcompleted\t${iso(2026, 10, 11, 22, 5)}\t-\t101\t4.2\t-\t0`,
    `3\thttps://a/3\tskipped\t${iso(2026, 10, 11, 22, 6)}\t-\t102\t-\tdealbreaker: "compensation.minimum $175K"\t0`,
    `4\thttps://a/4\tfailed\t${iso(2026, 10, 11, 22, 7)}\t-\t103\t-\tworker timeout\t2`,
  ].join('\n') + '\n');
  w('reports/101-acme-2026-11-11.md', [
    '# Evaluation: Acme — Director of Engineering',
    '',
    '**Score:** 4.2/5',
    '**Decision:** Apply',
    '**Legitimacy:** High Confidence',
    '**URL:** https://acme.example/jobs/1',
    '',
    '**Apply.** Strong fit for the platform team.',
  ].join('\n'));
  w('data/applications.md', [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 50 | 2026-06-01 | Acme | VP Engineering | 3.5/5 | Rejected | ❌ | [50](../reports/050-acme-2026-06-01.md) | |',
    '| 101 | 2026-11-11 | Acme | Director of Engineering | 4.2/5 | Evaluated | ❌ | [101](../reports/101-acme-2026-11-11.md) | |',
  ].join('\n') + '\n');
  w('data/pipeline.md', '## Pendientes\n\n- [ ] https://x/1 | Left | Over\n');
  return dir;
}

test('builds the night from logs, batch state, report and tracker', () => {
  const dir = fixture();
  try {
    const previous = { health: { all: ['⚠️  Possible duplicates: #1, #2 (Old — Role)'] } };
    const b = buildBrief({ root: dir, repoDir: dir, date: '2026-11-12', now: new Date(2026, 10, 12, 4, 30), previous });

    // The 17:15 manual run is outside the night; the three 22:xx rows are in.
    assert.equal(b.evaluated.length, 1);
    assert.equal(b.counts.applyWorthy, 1);
    const pick = b.topPicks[0];
    assert.equal(pick.company, 'Acme');
    assert.equal(pick.role, 'Director of Engineering');
    assert.equal(pick.decision, 'Apply');
    assert.equal(pick.trackerRow, 101);
    assert.deepEqual(pick.seenBefore.map((s) => s.trackerRow), [50]);
    assert.match(pick.verdict, /Strong fit/);

    const byCo = Object.fromEntries(b.notCompleted.map((r) => [r.company, r]));
    assert.equal(byCo.CheapCo.kind, 'skipped');
    assert.match(byCo.CheapCo.reason, /below your \$175K floor/);
    assert.equal(byCo.BrokenCo.kind, 'failed');
    assert.equal(b.counts.skipped, 1);
    assert.equal(b.counts.failed, 1);
    assert.equal(b.counts.pendingLeft, 1);
    assert.equal(b.counts.scanAdded, 5);

    const texts = b.issues.map((i) => i.text).join('\n');
    assert.match(texts, /04:00 catch-up did not run/);
    assert.match(texts, /BrokenCo .*Failed: worker timeout/);
    assert.match(texts, /Scan errors on 1\/46 providers: LinkedIn — VP of Engineering/);
    assert.match(texts, /unreachable for 3\+ runs: Parloa, Hightouch/);
    assert.equal(b.status, 'problem');

    // Only the warning absent from the previous brief is new; Via noise is dropped.
    assert.deepEqual(b.health.newWarnings, ['⚠️  Orphan report — no tracker row references #99']);
    assert.equal(b.health.recurringCount, 1);
    assert.equal(b.health.total, 2); // the Via-column line is dropped as noise
    assert.equal(b.health.seen.length, 2);

    // The next morning diffs against the hashes this brief stored.
    const next = buildBrief({ root: dir, repoDir: dir, date: '2026-11-12', now: new Date(2026, 10, 12, 4, 30), previous: b });
    assert.deepEqual(next.health.newWarnings, []);

    const md = renderMarkdown(b);
    assert.match(md, /## At or above 4\.0/);
    assert.match(md, /❌ 04:00 catch-up: did not run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('first brief records the health check as a baseline', () => {
  const dir = fixture();
  try {
    const b = buildBrief({ root: dir, repoDir: dir, date: '2026-11-12', now: new Date(2026, 10, 12, 4, 30) });
    assert.equal(b.health.baseline, true);
    assert.deepEqual(b.health.newWarnings, []);
    assert.equal(b.health.total, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a mass of new health-check errors is one issue, a few are listed one by one', () => {
  const dir = fixture();
  const evalLog = (errors) => [
    '  Nightly career-ops run — 2026-11-11_220001',
    '=== Verifying pipeline integrity ===',
    ...errors,
    '',
    '=== Run complete: 22:42:10 ===',
  ].join('\n');
  const previous = { health: { seen: [] } };
  const build = () => buildBrief({ root: dir, repoDir: dir, date: '2026-11-12', now: new Date(2026, 10, 12, 4, 30), previous });
  try {
    // A half-copied reports/ folder: every row loses its report at once.
    const many = Array.from({ length: 40 }, (_, i) => `❌ #${i + 1}: Report not found: reports/${i + 1}-x.md`);
    writeFileSync(join(dir, 'tmp/nightly-2026-11-11-eval.log'), evalLog(many));
    const health = build().issues.filter((i) => i.text.startsWith('Tracker health check'));
    assert.equal(health.length, 1);
    assert.match(health[0].text, /40 new errors since the previous brief, for example #1: Report not found/);

    writeFileSync(join(dir, 'tmp/nightly-2026-11-11-eval.log'), evalLog(many.slice(0, 2)));
    assert.equal(build().issues.filter((i) => i.text.startsWith('Tracker health check')).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('splitRuns keeps appended runs apart; parseRun reads an unfinished run', () => {
  const runs = splitRuns('  Nightly career-ops run — 2026-11-11_090000\nimported 1 new offer(s) of 1 pending\n=== Run complete: 09:10:00 ===\n  Nightly career-ops run — 2026-11-11_220001\nTimed out waiting for state lock\n');
  assert.deepEqual(runs.map((r) => r.ts), ['2026-11-11_090000', '2026-11-11_220001']);
  assert.equal(parseRun(runs[0].lines).finished, true);
  const late = parseRun(runs[1].lines);
  assert.equal(late.finished, false);
  assert.equal(late.lockTimeouts, 1);
});

test('helpers', () => {
  assert.equal(previousDate('2026-11-01'), '2026-10-31');
  assert.equal(previousDate('2026-01-01'), '2025-12-31');
  assert.ok(sameEmployer('Temporal', 'Temporal Technologies'));
  assert.ok(sameEmployer('Early Warning Services, LLC', 'Early Warning Services'));
  assert.ok(!sameEmployer('Compass Group', 'Levy Restaurants'));
  assert.ok(!sameEmployer('?', 'Acme'));
  assert.equal(explainNotCompleted({ status: 'processing' }).kind, 'stuck');
  assert.match(explainNotCompleted({ status: 'skipped', error: 'dealbreaker: "no on-site"' }).reason, /dealbreaker \(no on-site\)/);
});

test('worker failures report the real error, not Claude Code startup rule warnings', () => {
  const warn = "Permission allow rule (.claude\settings.local.json): Bash(sed -E 's#x#y#') has a wildcard before the rest of the command, so it also matches any options.";
  const log = [warn, warn, warn, 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare', ''].join('\n');
  assert.equal(workerErrorFromLog(log), 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare');
  assert.equal(workerErrorFromLog([warn, ''].join('\n')), null);
  const r = explainNotCompleted({ status: 'failed', error: 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare' });
  assert.equal(r.kind, 'failed');
  assert.match(r.reason, /Cloudflare 403/);
});

// ---------------------------------------------------------------- scan trend

const SCAN_RUNS_HEADER = 'timestamp\tstatus\tcompanies\tboards\tfound\tfiltered_title\tfiltered_tier\tfiltered_location\tfiltered_posting_age\tfiltered_salary\tfiltered_content\tfiltered_cooldown\tdupes\tnew_added\terrors';

/**
 * Nine nights of scans, 2026-11-03 .. 2026-11-11, brief for the morning of the
 * 12th. Each night: a scan-runs.tsv row (18:15 local), a scan log with one
 * "[linkedin]   ✓" line per LinkedIn posting read, and LinkedIn rows in
 * scan-history.tsv. `nights` overrides { found, linkedin, linkedinErrors }.
 */
function scanFixture(nights = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'morning-brief-scan-'));
  const w = (rel, text) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); };
  const runs = [SCAN_RUNS_HEADER];
  const history = ['url\tfirst_seen\tportal\ttitle\tcompany\tstatus'];
  for (let d = 3; d <= 11; d++) {
    const date = `2026-11-${String(d).padStart(2, '0')}`;
    const n = { found: 4700, linkedin: 250, linkedinErrors: 0, ...(nights[date] ?? {}) };
    runs.push([iso(2026, 10, d, 18, 15), 'completed', 45, 0, n.found, 1300, 0, 0, 0, 0, 0, 0, 900, 80, 0].join('\t'));
    const log = [`  Nightly career-ops run — ${date}_180003`];
    for (let i = 0; i < n.linkedin; i++) log.push(`[linkedin]   ✓ Role ${i} — Co ${i}`);
    log.push(`Total jobs found:      ${n.found}`, 'New offers added:      80');
    if (n.linkedinErrors) {
      log.push(`Errors (${n.linkedinErrors}):`);
      for (let i = 0; i < n.linkedinErrors; i++) log.push(`  ✗ LinkedIn — Search ${i}: Session expired`);
      log.push('');
    }
    log.push('=== Scan complete: 18:16:54 ===');
    w(`tmp/nightly-${date}.log`, log.join('\n'));
    // New-to-history LinkedIn postings: a third of what was read.
    for (let i = 0; i < Math.round(n.linkedin / 3); i++) {
      history.push(`local:jds/li-${date}-${i}.md\t${date}\tlinkedin-api\tRole\tCo\t${i % 2 ? 'added' : 'skipped_title'}`);
    }
  }
  // Last night's evaluations: one from LinkedIn, one from an ATS board.
  history.push('local:jds/li-eval.md\t2026-11-01\tlinkedin-api\tRole\tLinkCo\tadded');
  w('data/scan-runs.tsv', runs.join('\n') + '\n');
  w('data/scan-history.tsv', history.join('\n') + '\n');
  w('batch/batch-input.tsv', 'id\turl\tsource\tnotes\n1\tlocal:jds/li-eval.md\tn\tLinkCo | Director\n2\thttps://jobs.ashbyhq.com/x/1\tn\tAshCo | VP\n');
  w('batch/batch-state.tsv', [
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    `1\tlocal:jds/li-eval.md\tcompleted\t${iso(2026, 10, 11, 22, 5)}\t-\t-\t3.8\t-\t0`,
    `2\thttps://jobs.ashbyhq.com/x/1\tcompleted\t${iso(2026, 10, 11, 22, 6)}\t-\t-\t4.1\t-\t0`,
  ].join('\n') + '\n');
  return dir;
}

const buildScanBrief = (dir, previous = null) => buildBrief({
  root: dir, repoDir: dir, date: '2026-11-12', now: new Date(2026, 10, 12, 4, 30), previous,
  scanHistoryPath: join(dir, 'data/scan-history.tsv'),
});

test('scan trend: last night against the night before and the typical night', () => {
  const dir = scanFixture({ '2026-11-10': { found: 4650, linkedin: 240 }, '2026-11-11': { found: 4772, linkedin: 288 } });
  try {
    const previous = { date: '2026-11-11', counts: { evaluated: 5, evaluatedLinkedIn: 3, failed: 1 }, health: { seen: [] } };
    const b = buildScanBrief(dir, previous);
    assert.equal(b.scan.tonight.found, 4772);
    assert.equal(b.scan.tonight.linkedin.read, 288);
    assert.equal(b.scan.tonight.linkedin.newSeen, 96);
    assert.equal(b.scan.previous.found, 4650);
    assert.equal(b.scan.previous.linkedin.read, 240);
    assert.equal(b.scan.typical.found, 4700);
    assert.equal(b.scan.typical.linkedinRead, 250);
    assert.equal(b.scan.typical.nights, 7);
    assert.equal(b.counts.evaluated, 2);
    assert.equal(b.counts.evaluatedLinkedIn, 1);
    assert.deepEqual(b.scan.previousEvaluations, { evaluated: 5, evaluatedLinkedIn: 3, failed: 1 });
    // A healthy night raises no scan-volume issue.
    assert.deepEqual(b.issues.filter((i) => /LinkedIn|scan found/.test(i.text)), []);
    assert.match(b.headline, /4,772 found \(\+122\) · LinkedIn 288 \(\+48\) · 2 evaluated/);
    const md = renderMarkdown(b);
    assert.match(md, /\| Postings found \(all sources\) \| 4,772 \| 4,650 \(\+122\) \| 4,700 \|/);
    assert.match(md, /\| Evaluations of LinkedIn postings \| 1 \| 3 \(−2\) \| — \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scan trend: LinkedIn at zero is an error, with the streak and its errors', () => {
  const dir = scanFixture({
    '2026-11-09': { linkedin: 0 },
    '2026-11-10': { linkedin: 0 },
    '2026-11-11': { found: 4450, linkedin: 0, linkedinErrors: 5 },
  });
  try {
    const b = buildScanBrief(dir);
    // Zero nights stay out of "typical", so an outage never becomes normal.
    assert.equal(b.scan.typical.linkedinRead, 250);
    assert.equal(b.scan.linkedinZeroStreak, 3);
    const li = b.issues.find((i) => /LinkedIn returned no postings/.test(i.text));
    assert.equal(li.level, 'error');
    assert.match(li.text, /typical 250; previous night 0/);
    assert.match(li.text, /3 nights in a row/);
    assert.match(li.text, /5 LinkedIn error\(s\): LinkedIn — Search 0/);
    assert.match(li.text, /node scan\.mjs --login linkedin/);
    // The outage hides inside the total (down ~5%), under the drop threshold.
    assert.ok(!b.issues.some((i) => /scan found/.test(i.text)));
    assert.equal(b.status, 'problem');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scan trend: a partial LinkedIn drop and a total drop are warnings', () => {
  const dir = scanFixture({ '2026-11-11': { found: 3600, linkedin: 90 } });
  try {
    const texts = buildScanBrief(dir).issues.filter((i) => i.level === 'warn').map((i) => i.text).join('\n');
    assert.match(texts, /LinkedIn returned 90 postings last night, under half the typical 250/);
    assert.match(texts, /The scan found 3600 postings, 23% below the typical 4700; previous night 4700/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scan trend: a night with no scan reads as not run, not as zero', () => {
  const dir = scanFixture();
  try {
    rmSync(join(dir, 'tmp/nightly-2026-11-11.log'));
    const rows = SCAN_RUNS_HEADER + '\n' + [4, 5, 6, 7, 8, 9, 10].map((d) => [iso(2026, 10, d, 18, 15), 'completed', 45, 0, 4700, 0, 0, 0, 0, 0, 0, 0, 0, 80, 0].join('\t')).join('\n') + '\n';
    writeFileSync(join(dir, 'data/scan-runs.tsv'), rows);
    const b = buildScanBrief(dir);
    assert.equal(b.scan.tonight.ran, false);
    assert.ok(!b.issues.some((i) => /LinkedIn returned|scan found/.test(i.text)));
    assert.match(renderMarkdown(b), /\| Postings found \(all sources\) \| did not run \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the summary prompt is about the run, not the postings', () => {
  const dir = scanFixture();
  try {
    const p = summaryPrompt(buildScanBrief(dir));
    assert.match(p, /do NOT list or describe individual postings/);
    assert.match(p, /scan\.tonight\.linkedin\.read/);
    assert.ok(!p.includes('"topPicks"'));
    assert.ok(!p.includes('"nextBest"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an agency re-listing that updated the employer\'s row is not flagged', () => {
  const dir = scanFixture();
  try {
    // The scanner's note names the agency (Archer); the report names the employer.
    writeFileSync(join(dir, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n1\tlocal:jds/li-eval.md\tn\tArcher | AI Senior Manager\n');
    writeFileSync(join(dir, 'batch/batch-state.tsv'), [
      'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
      `1\tlocal:jds/li-eval.md\tcompleted\t${iso(2026, 10, 11, 22, 5)}\t-\t602\t2.1\t-\t0`,
    ].join('\n') + '\n');
    mkdirSync(join(dir, 'reports'), { recursive: true });
    writeFileSync(join(dir, 'reports/602-accenture-2026-11-11.md'), '# Evaluation\n\n**Score:** 2.1/5\n\n## Machine Summary\n\n```yaml\ncompany: "Accenture"\nrole: "AI Senior Manager"\n```\n');
    writeFileSync(join(dir, 'data/applications.md'), [
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 419 | 2026-11-11 | Accenture LLP | AI Senior Manager | 2.1/5 | SKIP | ❌ | [602](../reports/602-accenture-2026-11-11.md) | |',
    ].join('\n') + '\n');
    const b = buildScanBrief(dir);
    assert.equal(b.evaluated[0].reEvaluated.trackerRow, 419);
    assert.ok(!b.issues.some((i) => /Check that these are the same posting/.test(i.text)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('flagged items are handed to the summary for a read-only first pass', () => {
  const dir = scanFixture({ '2026-11-11': { linkedin: 0, linkedinErrors: 2 } });
  try {
    const b = buildScanBrief(dir);
    b.issues.push({ level: 'warn', text: 'Report 7 (X) has no tracker row; the merge may have folded it.', refs: { report: '7', batchId: '9' } });
    const p = summaryPrompt(b, { dataRoot: 'C:/data', repoDir: 'C:/code' });
    assert.match(p, /FIRST PASS ON FLAGGED ITEMS/);
    assert.match(p, /"refs":\{"report":"7","batchId":"9"\}/);
    assert.match(p, /read-only tools .*never say you did/);
    assert.match(p, /Never propose deleting a tracker row/);
    assert.match(p, /\{"firstPass": \[\{"item": 1, "verdict": "Needs you"/);
    assert.match(p, /"item":1,"level":"error"/);
    assert.match(p, /"C:\/data"/);
    // Errors are investigated before warnings.
    const listed = p.match(/FIRST PASS ON FLAGGED ITEMS[^\n]*\n(.*)\n/)[1];
    assert.ok(listed.indexOf('LinkedIn returned no postings') < listed.indexOf('has no tracker row'));
    // A night with nothing flagged asks for no investigation.
    const clean = summaryPrompt({ ...b, issues: [] });
    assert.ok(!clean.includes('FIRST PASS'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseFirstPass splits the prose from the verdicts and validates them', () => {
  const issues = [
    { level: 'error', text: 'flag one', refs: { report: '7567' } },
    { level: 'warn', text: 'flag two' },
    { level: 'warn', text: 'flag three' },
  ];
  const out = [
    'The run worked, but one thing needs you.',
    '',
    '```json',
    JSON.stringify({ firstPass: [
      { item: 1, verdict: 'Needs you', title: 'Row lost', evidence: 'merge log line 259', fix: 'node merge-tracker.mjs', alsoCovers: [3, 9] },
      { item: 2, verdict: 'false alarm', title: 'Agency name', evidence: 'report says re-listing', fix: 'should be dropped' },
      { item: 2, verdict: 'Unclear', title: 'duplicate item number is ignored' },
      { item: 7, verdict: 'Needs you', title: 'out of range' },
      { item: 3, verdict: 'Probably fine', title: 'unknown verdict' },
    ] }),
    '```',
  ].join('\n');
  const r = parseFirstPass(out, issues);
  assert.equal(r.text, 'The run worked, but one thing needs you.');
  assert.equal(r.error, undefined);
  assert.deepEqual(r.firstPass.map((e) => [e.item, e.verdict]), [[1, 'needs_you'], [2, 'false_alarm']]);
  assert.deepEqual(r.firstPass[0].alsoCovers, [3]);
  assert.deepEqual(r.firstPass[0].coveredTexts, ['flag one', 'flag three']);
  assert.deepEqual(r.firstPass[0].issue.refs, { report: '7567' });
  assert.equal(r.firstPass[1].fix, ''); // no fix on a cleared item

  const noBlock = parseFirstPass('Just prose.', issues);
  assert.equal(noBlock.firstPass, null);
  assert.match(noBlock.error, /no firstPass block/);
  const bad = parseFirstPass('Prose.\n```json\n{"firstPass": [oops]}\n```', issues);
  assert.equal(bad.text, 'Prose.');
  assert.match(bad.error, /not valid JSON/);
  assert.equal(parseFirstPass('Clean night.', []).error, undefined);
});

test('the markdown lists the first pass', () => {
  const dir = scanFixture();
  try {
    const b = buildScanBrief(dir);
    b.firstPass = [{ item: 1, verdict: 'needs_you', title: 'Row lost', evidence: 'merge log', fix: 'node merge-tracker.mjs', alsoCovers: [], issue: {}, coveredTexts: [] }];
    assert.match(renderMarkdown(b), /## First pass on flagged items\n\n- \*\*Needs you:\*\* Row lost\. merge log \*\*Fix:\*\* node merge-tracker\.mjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('median', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 3);
  assert.equal(median([]), null);
});
