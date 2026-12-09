#!/usr/bin/env node
/**
 * quick-setup.mjs: one-step install for this fork on macOS, Windows or Linux.
 *
 *   node quick-setup.mjs              # run from the folder you cloned
 *   node quick-setup.mjs --no-web     # skip the portal (web dashboard) service
 *   node quick-setup.mjs --no-browser # skip the Chromium download (no PDFs)
 *   node quick-setup.mjs --no-open    # don't open the portal in a browser at the end
 *
 * Run it again after `git pull`: every step is safe to repeat, and the portal
 * service is reinstalled, so it rebuilds and serves the new code.
 *
 * It deliberately does NOT create cv.md, config/profile.yml or portals.yml.
 * The portal's first-run screen and the assistant ask for those, and they only
 * appear while the files are missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const isWin = process.platform === 'win32';
const flags = new Set(process.argv.slice(2));

const step = (m) => console.log(`\n> ${m}`);
const ok = (m) => console.log(`  OK  ${m}`);
const warn = (m) => console.log(`  !!  ${m}`);
const fail = (m) => { console.error(`\nSetup stopped: ${m}\n`); process.exit(1); };

function onPath(cmd) {
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  return (process.env.PATH || '').split(delimiter).some(
    (dir) => dir && exts.some((ext) => existsSync(join(dir, cmd + ext))),
  );
}

// npm and npx are .cmd shims on Windows, which Node can only start through a
// shell. Their arguments here are fixed words with no spaces, so joining is
// safe. Node scripts run through process.execPath directly, with no shell.
function run(cmd, args, cwd = ROOT) {
  if (cmd === 'node') return spawnSync(process.execPath, args, { cwd, stdio: 'inherit' }).status === 0;
  const r = isWin
    ? spawnSync([cmd, ...args].join(' '), { cwd, stdio: 'inherit', shell: true })
    : spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  return r.status === 0;
}

// Any HTTP answer means the server is up; only a refused or timed-out
// connection means it is still building or starting.
async function waitForPortal(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastNote = Date.now();
  while (Date.now() < deadline) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(4000) });
      return true;
    } catch { /* not up yet */ }
    if (Date.now() - lastNote > 30_000) {
      console.log('      still building...');
      lastNote = Date.now();
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  return false;
}

function openInBrowser(url) {
  const [cmd, args] = isWin ? ['cmd.exe', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); } catch { /* no browser: the URL is printed */ }
}

// 1. Prerequisites ------------------------------------------------------------
step('Checking prerequisites');
const [major, minor] = process.versions.node.split('.').map(Number);
if (!(major === 22 ? minor >= 13 : major === 23 ? minor >= 4 : major > 23)) {
  fail(`Node ${process.versions.node} is too old. Install Node 22.13 or newer from https://nodejs.org (the LTS button), then run this again.`);
}
ok(`Node ${process.versions.node}`);
if (onPath('git')) ok('git');
else warn('git not found. You need it to get updates (git pull). Install it from https://git-scm.com');
const hasClaude = onPath('claude');
if (hasClaude) ok('Claude Code (claude)');
else warn('Claude Code not found. Install it from https://docs.claude.com/en/docs/claude-code/setup, then open a new terminal.');

// 2. Packages -----------------------------------------------------------------
// package.json's postinstall downloads Chromium unless this is set.
if (flags.has('--no-browser')) process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1';
step('Installing packages (a minute or two the first time)');
if (!run('npm', ['install', '--no-audit', '--no-fund'])) fail('npm install failed. Scroll up for the error.');
ok('packages installed');

// 3. Chromium, for PDFs and job-page checks ---------------------------------------
if (flags.has('--no-browser')) {
  warn('skipped Chromium (--no-browser): PDF generation will not work until you run: npx playwright install chromium');
} else {
  step('Checking Chromium for PDFs and job-page checks (about 150 MB the first time)');
  if (run('npx', ['playwright', 'install', 'chromium'])) ok('Chromium ready');
  else warn(`Chromium download failed. Retry later with: npx playwright install chromium${process.platform === 'linux' ? ' --with-deps' : ''}`);
}

// 4. Folders for your resume and LinkedIn export ------------------------------------
const { getCareerOpsRoot } = await import('./path-resolver.mjs');
const dataRoot = getCareerOpsRoot();
step('Preparing your folders');
for (const sub of ['documents/cv', 'documents/linkedin']) {
  mkdirSync(join(dataRoot, sub), { recursive: true });
}
ok(`documents folder ready at ${join(dataRoot, 'documents')}`);

// 5. Remember that this install runs in Claude Code ---------------------------------
// Before the portal starts, so it comes up already pointed at Claude Code.
const envFile = join(dataRoot, '.env');
const cliSet = process.env.CAREER_OPS_CLI
  || (existsSync(envFile) && /^\s*CAREER_OPS_CLI=/m.test(readFileSync(envFile, 'utf8')));
if (hasClaude && !cliSet && run('node', ['remember-cli.mjs', 'claude'])) ok('set Claude Code as the agent');

// 6. The portal, as a login service ---------------------------------------------------
// web-service.mjs installs the web packages and builds the portal itself on its
// first start, and again whenever the code changes. Installing over an existing
// service replaces it and restarts it, so this same step handles updates.
// No separate `npm ci` here: it would delete the packages of a running portal.
const portalUrl = `http://127.0.0.1:${process.env.PORT || 3000}`;
let portalUp = false;
if (flags.has('--no-web')) {
  warn('skipped the portal (--no-web)');
} else if (existsSync(join(ROOT, 'web', 'package.json'))) {
  step('Installing the portal as a service (starts at login, restarts if it stops)');
  if (!run('node', ['web/scripts/web-service.mjs', 'install'])) {
    warn('the service could not be installed (see above). You can still run the portal by hand: npm --prefix web ci, then npm run ui');
  } else {
    step('Waiting for the portal to build and start (a few minutes the first time)');
    portalUp = await waitForPortal(portalUrl, 15 * 60_000);
    if (portalUp) ok(`portal running at ${portalUrl}`);
    else warn(`the portal isn't answering yet. It may still be building: check ${join(dataRoot, 'data', 'web-service.log')}`
      + ' (on Linux: journalctl --user -u career-ops-web), or run: node web/scripts/web-service.mjs status');
  }
}

// 7. What is still missing ---------------------------------------------------------
step('Checking setup');
const doctor = spawnSync(process.execPath, ['doctor.mjs', '--json'], { cwd: ROOT, encoding: 'utf8' });
let missing = [];
try { missing = JSON.parse(doctor.stdout).missing ?? []; } catch { /* doctor printed no JSON */ }
if (missing.length) ok(`still to create (the portal's setup walks you through them): ${missing.join(', ')}`);
else ok('profile files are in place');

if (portalUp && !flags.has('--no-open')) openInBrowser(portalUrl);

console.log(`
Done. Next steps:
  1. Open the portal: ${portalUrl}
     It starts by itself whenever you log in. Bookmark it.
  2. On the Today page, upload your resume, then click "Set me up with the assistant".
  3. Test it: paste a job URL into "Paste a job URL to evaluate..." and click Evaluate.
  4. Set up the nightly job so new jobs are scanned and scored while you sleep.

Full guide, including the nightly job: docs/QUICK_SETUP.md
`);
