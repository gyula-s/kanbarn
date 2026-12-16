// What a project's .kanbarn.yml gives its cards: which checkout a card is in, whether its commands may run, and its dev
// server. A repo's file can name any command, so none runs until the person has allowed that exact command for that
// repo; a changed one has to be allowed again. The dev server is a herdr-core terminal named after its checkout, so
// every card in that checkout shows the same one and it keeps running while the window is closed.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILE_NAME, parse, setCard, setEnabled, setRun } from './project-file.js';
import { DATA_DIR, childEnv } from './paths.js';
import { urlPattern } from './router.js';
import * as sandboxes from './sandboxes.js';

// One file each, so two started at once can't lose the other's: what may run, and which repo each dev server is for (its
// checkout may be gone by the time that's asked).
const APPROVALS = path.join(DATA_DIR, 'approvals');
const SERVERS = path.join(DATA_DIR, 'servers');
const MAX_FILE = 64 * 1024;
const TAIL_LINES = 12;
const PREFIX = 'kbdev-';

const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function cmd(file, args, { timeout = 20_000, env } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { env: { ...childEnv, ...env }, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err ? err.code : 0, stdout: String(stdout).trim(), stderr: String(stderr || err?.message || '').trim() }));
  });
}

// ---- which checkout ---------------------------------------------------------------------------------------------

const within = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

// macOS takes a path in any case, and only this gives the folder's own spelling, so one checkout isn't two.
const real = process.platform === 'darwin' ? fs.realpathSync.native : fs.realpathSync;

/**
 * The checkout a card's folder is in: {root, machine, sandbox}. A sandbox says itself which folder its card is in, so
 * that has to be inside the folder it was given. Null for another machine, whose files aren't here.
 */
export function checkoutOf(dir, machine = null, getSandbox = sandboxes.get) {
  if (!path.isAbsolute(dir ?? '')) throw new Error('Give the folder as an absolute path');
  const sandbox = machine ? getSandbox(/^sbx-([0-9a-f]{8})$/.exec(machine)?.[1] ?? '') : null;
  if (machine && !sandbox) return null;
  let at, limit;
  try { at = real(dir); limit = sandbox ? real(sandbox.dir) : null; } catch { return null; }
  if (limit && !within(at, limit)) return null;
  for (let p = at; ; p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, '.git'))) return { root: p, machine, sandbox };
    if (p === limit || p === path.dirname(p)) return { root: limit ?? at, machine, sandbox };
  }
}

// The same for every checkout of a repo: its origin, without a sign-in or the ways of writing one address; a folder
// without one counts as itself.
export function repoKey(origin, root) {
  const url = String(origin ?? '').trim();
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)(?::\d+(?=\/))?[:/]+(.+?)(?:\.git)?\/*$/i.exec(url);
  return m && !/^[./]/.test(url) ? `${m[1]}/${m[2]}`.toLowerCase() : root;
}

// The git folder a checkout's settings are in, which for a worktree is its main checkout's. Null without one; false when
// it can't be told.
async function gitFolder(root) {
  const at = path.join(root, '.git');
  try {
    if (!fs.statSync(at).isFile()) return real(at);
    const r = await cmd('git', ['-C', root, 'rev-parse', '--git-common-dir'], { timeout: 5_000 });
    return r.ok && r.stdout ? real(path.resolve(root, r.stdout)) : false;
  } catch (e) { return e.code === 'ENOENT' ? null : false; }
}

const repos = new Map(); // root, and whether a sandbox asks -> its repo, for this run of the command: every card asks, and it means a git each
function repoOf({ root, machine }) {
  const of = `${Boolean(machine)} ${root}`;
  if (!repos.has(of)) repos.set(of, (async () => {
    const key = repoKey((await cmd('git', ['-C', root, 'config', '--get', 'remote.origin.url'], { timeout: 5_000 })).stdout, root);
    if (key !== root || machine) return key;
    // Without an origin, a checkout and its worktrees still share one git folder.
    return await gitFolder(root) || root;
  })());
  return repos.get(of);
}

// Only a plain file: a link in its place could show, or overwrite, a file somewhere else. What's read is what was
// checked, since a sandbox can swap the file in between. Null when there's none.
function readFile(root) {
  const file = path.join(root, FILE_NAME);
  let found;
  try { found = fs.lstatSync(file); } catch { return null; }
  if (!found.isFile()) throw new Error(`${FILE_NAME} isn't a plain file`);
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try { fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); } catch (e) { throw new Error(`Couldn't read ${FILE_NAME}: ${e.code}`); }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.ino !== found.ino) throw new Error(`${FILE_NAME} isn't a plain file`);
    if (stat.size > MAX_FILE) throw new Error(`${FILE_NAME} is larger than ${MAX_FILE / 1024} KB`);
    return { text: fs.readFileSync(fd, 'utf8'), mode: stat.mode & 0o777 };
  } finally { fs.closeSync(fd); }
}

function writeAtomic(file, text, mode) {
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// ---- what may run -----------------------------------------------------------------------------------------------

export const approvalId = (repo, where, command) => sha([repo, where, command]);
const approved = (id) => fs.existsSync(path.join(APPROVALS, `${id}.json`));

// Allowed on this computer covers a sandbox too; allowed in a sandbox doesn't cover this computer.
export function isApproved(repo, where, command, has = approved) {
  return ['host', where].some((w) => has(approvalId(repo, w, command)));
}

function approve(repo, where, command) {
  fs.mkdirSync(APPROVALS, { recursive: true, mode: 0o700 });
  writeAtomic(path.join(APPROVALS, `${approvalId(repo, where, command)}.json`), JSON.stringify({ repo, where, command, at: new Date().toISOString() }, null, 2), 0o600);
}

// What allowing a command covers: every checkout of the repo. But a sandbox can write the git settings of the folder it's
// given, and so name any repo as its origin, for that folder's worktrees elsewhere too; a command allowed on this
// computer in such a checkout covers only that one.
async function scopeOf({ root, sandbox }, repo) {
  if (sandbox) return repo;
  const git = await gitFolder(root);
  return git === false || [root, git].some((p) => p && sandboxes.sharedWith(p)) ? root : repo;
}

// ---- the dev server ---------------------------------------------------------------------------------------------

export const terminalName = (checkout) => PREFIX + sha([checkout.machine, checkout.root]).slice(0, 16);

// Every dev server herdr-core has, here and in sandboxes, finished ones too.
async function terminals() {
  const r = await cmd('hc', ['ls', '--all', '--json']);
  if (!r.ok) throw new Error(`Couldn't list terminals: ${r.stderr}`);
  return (JSON.parse(r.stdout).terminals ?? []).filter((t) => t.name?.startsWith(PREFIX))
    .map((t) => ({ ...t, machine: t.address.includes('/') ? t.address.slice(0, t.address.lastIndexOf('/')) : null }));
}

const own = (list, checkout) => {
  const mine = list.filter((t) => t.name === terminalName(checkout) && t.machine === checkout.machine);
  return mine.find((t) => t.state === 'live') ?? mine.at(-1) ?? null;
};

// The repo a dev server was started for.
async function repoOfServer(t) {
  try { return JSON.parse(fs.readFileSync(path.join(SERVERS, `${t.name}.json`), 'utf8')).repo; } catch { return repoOf({ root: t.cwd, machine: null }); }
}

// The same repo's dev server in another checkout on this computer, which likely has the port this one wants.
async function elsewhere(list, checkout, repo) {
  if (checkout.machine) return null;
  for (const t of list) {
    if (t.state !== 'live' || t.machine || t.name === terminalName(checkout) || !t.cwd) continue;
    if (await repoOfServer(t) === repo) return { address: t.address, root: t.cwd };
  }
  return null;
}

const LOCAL = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])$/;

/** Where a link opens: localhost in a sandbox is the sandbox's own address, through the router. */
export function linkFor({ name, url }, sandbox) {
  const u = new URL(url);
  if (!LOCAL.test(u.hostname)) return { name, url: u.href, local: false };
  if (!sandbox) return { name, url: u.href, local: true };
  if (u.protocol !== 'http:') return { name, url: null, local: true, why: 'Only http:// servers in a sandbox can be opened from here' };
  if (!sandbox.slug) return { name, url: null, local: true, why: "This sandbox's servers can't be opened from here" };
  return { name, url: urlPattern(sandbox.slug).replace('<port>', u.port || '80') + u.pathname + u.search + u.hash, local: true };
}

function shell(command, sandbox) {
  if (sandbox) return ['bash', '-lc', command];
  if (process.platform === 'win32') return ['cmd', '/d', '/s', '/c', command];
  // A login shell, for the person's PATH, but not an interactive one: that can stop to ask something (oh-my-zsh offers
  // its updates) with nobody there to answer.
  return [os.userInfo().shell || process.env.SHELL || '/bin/sh', '-lc', command];
}

async function read(checkout, list) {
  const { root, machine, sandbox } = checkout;
  const base = { root, machine, file: path.join(root, FILE_NAME), exists: false, error: null, warnings: [], run: null, card: null };
  if (sandbox) Object.assign(base, { agent: sandbox.agent, argv: sandboxes.argvOf(sandbox) });
  // A server still running when its section has gone has to stay stoppable.
  const t = list && own(list, checkout);
  const server = !list ? { state: 'unknown', exit: null, address: null }
    : { state: t?.state === 'live' ? 'running' : t?.reason === 'exited' ? 'ended' : 'stopped', exit: t?.exit_code ?? null, address: t?.address ?? null };
  let file;
  try { file = readFile(root); } catch (e) { return { ...base, server, exists: true, error: { line: null, message: e.message } }; }
  if (!file) return { ...base, server };
  const { error, warnings, run, card } = parse(file.text);
  const out = { ...base, exists: true, error, warnings, card, server };
  if (!run) return out;
  const repo = await repoOf(checkout);
  const where = sandbox ? 'sandbox' : 'host';
  const scope = await scopeOf(checkout, repo);
  return {
    ...out, repo, scope,
    run: {
      ...run, where, links: run.links.map((l) => ({ ...l, opens: linkFor(l, sandbox) })),
      ...(run.command && { approved: isApproved(scope, where, run.command), approval: approvalId(scope, where, run.command) }),
      elsewhere: run.command && list && server.state !== 'running' ? await elsewhere(list, checkout, repo) : null,
    },
  };
}

// A folder that's gone, as {root, machine}, while the dev server started in its checkout still runs: it has to stay
// stoppable. Null when there's none.
function goneCheckout(dir, machine, list) {
  let at = path.resolve(dir);
  for (let p = at, rest = ''; ; rest = path.join(path.basename(p), rest), p = path.dirname(p)) {
    try { at = path.join(real(p), rest); break; } catch { if (p === path.dirname(p)) break; }
  }
  const root = (list ?? []).filter((t) => t.state === 'live' && t.machine === machine && t.cwd && within(at.replace(/[\\/]+$/, ''), t.cwd)
    && t.name === terminalName({ machine, root: t.cwd })).map((t) => t.cwd).sort((a, b) => b.length - a.length)[0];
  return root ? { root, machine, sandbox: null } : null;
}

/**
 * What each card's project gives it, in order: [{dir, machine}] in; null where Kanbarn can't see the folder. One card's
 * trouble is that card's `error`, not everyone's.
 */
export async function view(cards) {
  let list = null, why = null;
  try { list = await terminals(); } catch (e) { why = e.message; } // the files' settings can still be read
  const seen = new Map(); // cards in one checkout share an answer
  return Promise.all(cards.map(async ({ dir, machine = null }) => {
    const none = { root: dir, machine, file: path.join(String(dir), FILE_NAME), exists: false, error: null, warnings: [], run: null, card: null,
      server: { state: 'unknown', exit: null, address: null } };
    try {
      const checkout = checkoutOf(dir, machine);
      if (!checkout) {
        const gone = goneCheckout(dir, machine, list);
        const t = gone && own(list, gone);
        return t ? { ...none, root: gone.root, file: path.join(gone.root, FILE_NAME), gone: true, server: { state: 'running', exit: null, address: t.address } } : null;
      }
      const key = terminalName(checkout);
      if (!seen.has(key)) seen.set(key, read(checkout, list).then((p) => (why ? { ...p, server: { ...p.server, why } } : p)));
      return await seen.get(key);
    } catch (e) { return { ...none, error: { line: null, message: e.message } }; }
  }));
}

function need(dir, machine) {
  const checkout = checkoutOf(dir, machine);
  if (!checkout) throw new Error("Kanbarn can't see that folder from here");
  return checkout;
}

/**
 * Starts a card's dev server. `allow` is the approval id of the command the person was shown and allowed, so one
 * changed since then is refused; `replace` stops the same repo's server in another checkout first.
 */
export async function start(dir, machine, { allow = null, replace = false } = {}) {
  const checkout = need(dir, machine);
  const list = await terminals();
  const p = await read(checkout, list);
  const problem = p.error ?? p.run?.error;
  if (problem) throw new Error(`${FILE_NAME}${problem.line ? ` line ${problem.line}` : ''}: ${problem.message}`);
  if (!p.run?.on || !p.run.command) throw new Error('This project has no dev server turned on');
  if (p.server.state === 'running') return p.server;
  if (!p.run.approved) {
    if (!allow) throw new Error('Allow this command first: see Project settings');
    if (allow !== p.run.approval) throw new Error('The command has changed since you were shown it: look at it again');
    approve(p.scope, p.run.where, p.run.command);
  }
  if (p.run.elsewhere) {
    if (!replace) throw new Error(`It's already running in ${p.run.elsewhere.root}`);
    await end(p.run.elsewhere.address);
  }
  if (p.server.address) await cmd('hc', ['rm', p.server.address]);
  fs.mkdirSync(SERVERS, { recursive: true, mode: 0o700 });
  writeAtomic(path.join(SERVERS, `${terminalName(checkout)}.json`), JSON.stringify({ repo: p.repo, root: checkout.root }), 0o600);
  const r = await cmd('hc', ['run', '--bg', '--json', '--no-parent', '--outlive-parent', '--no-notify', '--name', terminalName(checkout),
    ...(machine ? ['--on', machine] : []), '--cwd', checkout.root, '--', ...shell(p.run.command, checkout.sandbox)], { timeout: 60_000 });
  if (!r.ok) {
    // Started a moment ago by another card or window: hc refuses a second terminal of one name.
    const now = own(await terminals(), checkout);
    if (now?.state === 'live') return { state: 'running', address: now.address };
    throw new Error(`Couldn't start it: ${r.stderr || r.stdout}`);
  }
  return { state: 'running', address: JSON.parse(r.stdout).address };
}

async function end(address) {
  const r = await cmd('hc', ['kill', address], { timeout: 60_000 });
  if (!r.ok) throw new Error(`Couldn't stop it: ${r.stderr || r.stdout}`);
  await cmd('hc', ['rm', address]);
}

export async function stop(dir, machine) {
  const list = await terminals();
  const t = own(list, checkoutOf(dir, machine) ?? goneCheckout(dir, machine, list) ?? need(dir, machine));
  if (t?.state === 'live') await end(t.address);
  else if (t) await cmd('hc', ['rm', t.address]);
  return { state: 'stopped' };
}

/** The last lines of the dev server's output. */
export async function output(dir, machine) {
  const t = own(await terminals(), need(dir, machine));
  if (!t) return [];
  const r = await cmd('hc', ['read', t.address]);
  return r.ok ? r.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(-TAIL_LINES) : [];
}

// The committed file is asked for without anything a repo's git settings could have git run (a sandbox can write those):
// `git status` runs programs they name, and fetching an object that's missing runs others.
const NO_FETCH = { GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1' };

/** What the dialog shows beside the settings: the server's last lines, and whether the file has changes to commit. */
export async function look(dir, machine) {
  const { root } = need(dir, machine);
  let file = null;
  try { file = readFile(root); } catch { /* the dialog already says */ }
  const lines = await output(dir, machine).catch(() => []);
  if (!file || !fs.existsSync(path.join(root, '.git'))) return { output: lines, changed: false };
  const r = await cmd('git', ['-C', root, 'cat-file', 'blob', `HEAD:./${FILE_NAME}`], { timeout: 5_000, env: NO_FETCH });
  const plain = (v) => v.replaceAll('\r\n', '\n').trim();
  return { output: lines, changed: r.ok ? plain(r.stdout) !== plain(file.text) : r.code === 128 };
}

// ---- changing the file ------------------------------------------------------------------------------------------

function change(dir, machine, edit) {
  const { root } = need(dir, machine);
  const file = path.join(root, FILE_NAME);
  const before = readFile(root);
  const after = edit(before?.text ?? '');
  if (after !== (before?.text ?? '')) {
    if (readFile(root)?.text !== before?.text) throw new Error(`${FILE_NAME} was changed just now: try again`);
    writeAtomic(file, after, before?.mode ?? 0o644);
  }
  return { file };
}

export const turn = (dir, machine, section, on) => change(dir, machine, (text) => setEnabled(text, section, on));
export const saveRun = (dir, machine, run) => change(dir, machine, (text) => setRun(text, run));
export const saveCard = (dir, machine, key, value) => change(dir, machine, (text) => setCard(text, key, value));
