// `kanbarn doctor`: checks each part Kanbarn leans on and says what fixes anything wrong. A check is
// {id, group, title, level: ok|warn|fail|off, detail, fix, hint, repair, news}: `fail` breaks the board or a feature you use, `warn`
// is worth fixing, `off` is an optional part that isn't set up (sandboxes without Docker, say). `fix` is only ever a
// command to paste in a terminal (the board offers to copy it); advice in words goes in `hint`.
// `repair` names the one that `kanbarn fix` can do itself (fix.js), where there is one. `news` is what an update brings, newest first.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeFingerprint } from './fingerprint.js';
import { DATA_DIR, PORT, childEnv } from './paths.js';
import { standing } from './updates.js';

export const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = path.dirname(SERVER);
const APP = process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
// What install.sh copies, and what it leaves alone in the installed folder.
const NOT_COPIED = new Set(['.import.json', 'gpui-kit.d.ts', 'jsconfig.json', 'kanbarn.json']);

const WINDOWS = process.platform === 'win32';
// The installer for this platform, as a fix to copy.
const INSTALL = WINDOWS ? `cd "${ROOT}"; .\\install.ps1` : `cd "${ROOT}" && ./install.sh`;
const UPDATE = WINDOWS ? `cd "${ROOT}"; git pull --ff-only; .\\install.ps1` : `cd "${ROOT}" && git pull --ff-only && ./install.sh`;

// On Windows npm's and VS Code's commands are .cmd shims, which only a shell runs. The arguments are always this
// file's own constants, never anything typed, so the shell has nothing to misread.
function sh(cmd, args, timeout = 10_000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: childEnv, timeout, shell: WINDOWS }, (err, stdout, stderr) => {
      resolve({ ok: !err, missing: err?.code === 'ENOENT' || (WINDOWS && /not recognized/i.test(String(stderr))), stdout: String(stdout ?? '').trim(), stderr: String(stderr ?? '').trim() });
    });
  });
}

const ok = (detail) => ({ level: 'ok', detail });
const problem = (level) => (detail, fix = null, hint = null) => ({ level, detail, ...(fix && { fix }), ...(hint && { hint }) });
const warn = problem('warn');
const fail = problem('fail');
const off = problem('off');
const RESTART = 'hc kill kanbarn-server';
const RESTARTS = 'The board starts it again, with the code as it is now. Open reviews and sandboxes lose it for a moment'; // said with RESTART
const REPAIRS = { [UPDATE]: 'update', [INSTALL]: 'install', [RESTART]: 'server' };
const firstLine = (s) => String(s).split('\n')[0];

function node() {
  const major = Number(process.versions.node.split('.')[0]);
  return major >= 20 ? ok(`Node.js ${process.versions.node}`) : fail(`Node.js ${process.versions.node} is too old`, null, 'Install Node.js 20 or later');
}

// The board starts the server from kanbarn.json's root; a moved or deleted checkout breaks it ("cannot run node").
function installed() {
  const file = path.join(APP, 'mods', 'kanbarn', 'kanbarn.json');
  let root;
  try { root = JSON.parse(fs.readFileSync(file, 'utf8')).root; } catch {
    return fs.existsSync(path.join(APP, 'mods', 'kanbarn'))
      ? fail(`The installed board doesn't say where Kanbarn is (${file})`, INSTALL)
      : fail(`The board isn't installed in Herdr (${APP})`, INSTALL);
  }
  if (!fs.existsSync(path.join(root, 'server', 'bin', 'kanbarn.js'))) {
    return fail(`The board runs Kanbarn from ${root}, which isn't there any more, so it can't run node`, INSTALL);
  }
  if (!fs.existsSync(path.join(root, 'server', 'node_modules'))) return fail(`${root}/server has no node_modules`, INSTALL);
  if (path.resolve(root) !== ROOT) return warn(`The board runs Kanbarn from ${root}, not this checkout (${ROOT})`, INSTALL, 'If this is the checkout you mean');
  return ok(`From ${root}`);
}

function listFiles(dir) {
  try { return fs.readdirSync(dir).filter((f) => !NOT_COPIED.has(f)); } catch { return []; }
}

// Edits only reach Herdr when install.sh copies them over.
function upToDate() {
  const pairs = [[path.join(ROOT, 'layouts', 'kanbarn.json'), path.join(APP, 'layouts', 'kanbarn.json')]];
  const src = path.join(ROOT, 'mods', 'kanbarn');
  for (const f of listFiles(src)) pairs.push([path.join(src, f), path.join(APP, 'mods', 'kanbarn', f)]);
  const stale = pairs.filter(([a, b]) => {
    try { return fs.statSync(a).isFile() && !fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return true; }
  }).map(([a]) => path.relative(ROOT, a));
  return stale.length
    ? warn(`The installed board differs from this checkout: ${stale.slice(0, 4).join(', ')}${stale.length > 4 ? ` and ${stale.length - 4} more` : ''}`, INSTALL)
    : ok('The installed board matches this checkout');
}

// Whether the repo this checkout came from has something newer. A branch other than main is someone working on Kanbarn.
async function updatesCheck(fetch) {
  const s = await standing(ROOT, { fetch });
  if (!s) return off("This copy isn't a git checkout, so it can't look for updates");
  const unsure = s.fetched && !s.fetched.ok ? " (couldn't look for newer ones just now)" : '';
  const changes = `${s.behind} new change${s.behind === 1 ? '' : 's'}`;
  if (!s.behind) return ok(`Up to date${unsure}`);
  if (s.branch !== s.main) return off(`On ${s.branch ?? 'no branch'}, and ${s.main} has ${changes}`, null, `Switch the checkout to ${s.main} to update from here`);
  if (s.ahead) return { ...warn(`${changes}, but this checkout has commits of its own`, null, `Bring ${s.main} up to date by hand`), news: s.news };
  return { ...warn(`${changes}${unsure}`, UPDATE), news: s.news };
}

async function herdrCore() {
  const r = await sh('hc', ['server', 'status']);
  if (r.missing) return fail("hc (Herdr's command line) isn't on the PATH", null, 'Open Herdr once; it installs hc');
  let s = null;
  try { s = JSON.parse(r.stdout); } catch { /* text */ }
  const detail = s?.version ? `Version ${s.version}, ${s.live ?? 0} terminals live` : firstLine(r.stdout) || 'Running';
  return r.ok ? ok(detail) : fail(`herdr-core isn't running: ${firstLine(r.stderr || r.stdout)}`, 'hc server start');
}

// The server keeps the code it started with: after an update it has to restart to pick up the new one.
export async function serverCheck() {
  let token;
  try { token = fs.readFileSync(path.join(DATA_DIR, 'web-token'), 'utf8').trim(); } catch { return warn("Kanbarn's server hasn't run yet", null, 'Open the board; it starts the server'); }
  let health;
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) });
    health = res.ok ? await res.json() : null;
    if (res.status === 404) return warn('The running server is older than this checkout', RESTART, RESTARTS);
  } catch {
    return warn(`Kanbarn's server isn't running on 127.0.0.1:${PORT}, so routines don't run and Reviews and Sign-ins can't open`, RESTART, 'Open the board, which starts it. If it still says this, stop the old one with this and open the board again');
  }
  if (!health) return warn("Kanbarn's server answered oddly");
  if (health.root && path.resolve(health.root) !== ROOT) return warn(`The running server is from ${health.root}`, RESTART, 'The board starts it again from the checkout it was installed from');
  if (health.code !== codeFingerprint(SERVER)) return warn("The running server's code has changed since it started", RESTART, RESTARTS);
  return ok(`Running since ${new Date(health.startedAt).toLocaleString()}`);
}

async function tool(cmd, args, name, missingLevel, fix) {
  const r = await sh(cmd, args);
  if (r.missing) return missingLevel === 'off' ? off(`${name} isn't installed`, fix) : warn(`${name} isn't installed`, fix);
  return r.ok ? ok(firstLine(r.stdout || r.stderr)) : warn(`${name} didn't answer: ${firstLine(r.stderr || r.stdout)}`, fix);
}

async function gh() {
  const v = await sh('gh', ['--version']);
  if (v.missing) return warn("GitHub CLI isn't installed: no PR chips, Reviews or repo picking", WINDOWS ? 'winget install GitHub.cli' : 'brew install gh', 'Then sign in with gh auth login');
  const s = await sh('gh', ['auth', 'status'], 15_000);
  if (!s.ok) return warn("GitHub CLI isn't signed in: no PR chips, Reviews or repo picking", 'gh auth login');
  const who = /account (\S+)/.exec(s.stdout + s.stderr)?.[1];
  return ok(who ? `Signed in as ${who}` : 'Signed in');
}

async function docker() {
  const v = await sh('docker', ['--version']);
  if (v.missing) return off("Docker isn't installed, so sessions can't run in a sandbox", null, 'Install Docker Desktop (only for sandboxes)');
  const info = await sh('docker', ['info', '--format', '{{.ServerVersion}}'], 15_000);
  return info.ok ? ok(`Docker ${info.stdout}`) : off("Docker isn't running, so sandboxes can't start", null, 'Start Docker Desktop');
}

async function router(dockerUp) {
  if (!dockerUp) return off('Needs Docker');
  const { list } = await import('./sandboxes.js');
  if (!(await list()).length) return off('Starts with the first sandbox');
  const r = await sh('docker', ['inspect', '-f', '{{.State.Running}}', 'kanbarn-router']);
  if (r.ok && r.stdout === 'true') return ok('Sandbox servers open at http://<sandbox>-<port>.localhost:8800');
  return warn("The router isn't running, so sandbox servers don't open in your browser", `cd "${SERVER}" && node bin/kanbarn.js sandbox router`);
}

async function signins() {
  const [claude, codex, github] = await Promise.all([import('./claude-auth.js'), import('./codex-auth.js'), import('./github.js')]);
  const c = claude.status();
  const x = codex.status();
  const g = await github.status().catch(() => ({ signedIn: false }));
  const missing = [!c.signedIn && 'Claude', !g.signedIn && 'GitHub'].filter(Boolean);
  const stale = [c.refreshError && `Claude (${c.refreshError})`, x.expired && 'ChatGPT (expired)', g.error && `GitHub (${g.error})`].filter(Boolean);
  if (stale.length) return warn(`Sign in again for sandboxes: ${stale.join(', ')}`, null, 'Use Sign-ins on the board');
  if (missing.length) return off(`Not signed in for sandboxes: ${missing.join(', ')}`, null, 'Use Sign-ins on the board');
  return ok(`Claude${x.signedIn ? ', ChatGPT' : ''} and GitHub`);
}

// Routines whose files are broken, or whose card has ended or has no assistant.
async function routineChecks() {
  const R = await import('./routines.js');
  const all = R.load();
  if (!all.length) return [{ id: 'routines', group: 'Routines', title: 'Routines', ...off('None yet', null, 'Add one with Routines on the board') }];
  const out = [];
  for (const r of all) {
    const title = `Routine: ${r.name}`;
    if (r.error) { out.push({ id: `routine-${r.slug}`, group: 'Routines', title, ...fail(r.error, `Edit ${path.join(R.DIR, `${r.slug}.md`)}`) }); continue; }
    const a = await R.findAgent(r.card);
    const check = a.error ? warn(a.error)
      : a.gone ? fail(`Its card (${r.cardName || r.card}) has ended, so it never runs`, null, 'Move it to another card in Routines, or delete it')
        : a.noAgent ? warn('No assistant is running in its card, so it skips its runs', null, 'Start the assistant again in that card')
          : ok(r.paused ? 'Paused' : `In ${a.terminal}`);
    out.push({ id: `routine-${r.slug}`, group: 'Routines', title, ...check });
  }
  return out;
}

// Groups `quick` leaves out: they start the most programs (Docker, gh over the network, VS Code) and rarely change.
export const SLOW_GROUPS = ['Tools', 'Sandboxes'];

/** Every check, in the order they're shown; `quick` leaves out SLOW_GROUPS and doesn't ask the network for updates, for the title bar's regular look. */
export async function run({ quick = false } = {}) {
  const dockerCheck = quick ? null : await docker();
  const all = [
    ['node', 'Kanbarn', 'Node.js', () => node()],
    ['installed', 'Kanbarn', 'Board installed', () => installed()],
    ['up-to-date', 'Kanbarn', 'Board up to date', () => upToDate()],
    ['updates', 'Kanbarn', 'Kanbarn updates', () => updatesCheck(!quick)],
    ['server', 'Kanbarn', "Kanbarn's server", () => serverCheck()],
    ['herdr-core', 'Herdr', 'herdr-core', () => herdrCore()],
    ['claude', 'Tools', 'Claude Code', () => tool('claude', ['--version'], 'Claude Code', 'warn', 'npm install -g @anthropic-ai/claude-code')],
    ['codex', 'Tools', 'Codex CLI', () => tool('codex', ['--version'], 'The Codex CLI', 'off', 'npm install -g @openai/codex')],
    ['gh', 'Tools', 'GitHub CLI', () => gh()],
    ['git', 'Tools', 'git', () => tool('git', ['--version'], 'git', 'warn', 'Install git')],
    ['code', 'Tools', 'VS Code', () => tool('code', ['--version'], "VS Code's code command", 'off', 'In VS Code: Shell Command: Install code in PATH')],
    ['docker', 'Sandboxes', 'Docker', async () => dockerCheck],
    ['router', 'Sandboxes', 'Router', () => router(dockerCheck?.level === 'ok')],
    ['signins', 'Sandboxes', 'Sign-ins', () => signins()],
  ];
  const checks = await Promise.all(all.filter(([, group]) => !quick || !SLOW_GROUPS.includes(group)).map(async ([id, group, title, fn]) => {
    try {
      const c = await fn();
      return { id, group, title, ...c, ...(Object.hasOwn(REPAIRS, c.fix ?? '') && { repair: REPAIRS[c.fix] }) };
    } catch (e) { return { id, group, title, ...warn(`Couldn't check: ${e.message}`) }; }
  }));
  return [...checks, ...(await routineChecks().catch((e) => [{ id: 'routines', group: 'Routines', title: 'Routines', ...warn(`Couldn't check: ${e.message}`) }]))];
}

const MARK = { ok: '✓', warn: '!', fail: '✗', off: '–' };

/** The checks as lines for a terminal. */
export function format(checks) {
  const lines = [];
  let group;
  for (const c of checks) {
    if (c.group !== group) { group = c.group; lines.push(`${lines.length ? '\n' : ''}${group}`); }
    lines.push(`  ${MARK[c.level]} ${c.title}: ${c.detail}${(c.news ?? []).map((n) => `\n      - ${n}`).join('')}${c.fix && c.level !== 'ok' ? `\n      fix: ${c.fix}` : ''}`);
  }
  const bad = checks.filter((c) => c.level === 'fail' || c.level === 'warn').length;
  lines.push('', bad ? `${bad} thing${bad === 1 ? '' : 's'} to fix.` : 'All good.');
  return lines.join('\n');
}
