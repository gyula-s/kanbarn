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

const APPROVALS = path.join(DATA_DIR, 'approvals.json');
const MAX_FILE = 64 * 1024;
const TAIL_LINES = 12;
const PREFIX = 'kbdev-';

const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function cmd(file, args, timeout = 20_000) {
  return new Promise((resolve) => {
    execFile(file, args, { env: childEnv, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout).trim(), stderr: String(stderr || err?.message || '').trim() }));
  });
}

// ---- which checkout ---------------------------------------------------------------------------------------------

const within = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * The checkout a card's folder is in: {root, machine, sandbox}. A sandbox says itself which folder its card is in, so
 * that has to be inside the folder it was given. Null for another machine, whose files aren't here.
 */
export function checkoutOf(dir, machine = null, getSandbox = sandboxes.get) {
  if (!path.isAbsolute(dir ?? '')) throw new Error('Give the folder as an absolute path');
  const sandbox = machine ? getSandbox(/^sbx-([0-9a-f]{8})$/.exec(machine)?.[1] ?? '') : null;
  if (machine && !sandbox) return null;
  let at;
  try { at = fs.realpathSync(dir); } catch { return null; }
  const limit = sandbox ? fs.realpathSync(sandbox.dir) : null;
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

async function repoOf(root) {
  return repoKey((await cmd('git', ['-C', root, 'config', '--get', 'remote.origin.url'], 5_000)).stdout, root);
}

// Only a plain file: a link in its place could show, or overwrite, a file somewhere else.
function readFile(root) {
  const file = path.join(root, FILE_NAME);
  let stat;
  try { stat = fs.lstatSync(file); } catch { return null; }
  if (!stat.isFile()) throw new Error(`${FILE_NAME} isn't a plain file`);
  if (stat.size > MAX_FILE) throw new Error(`${FILE_NAME} is larger than ${MAX_FILE / 1024} KB`);
  return fs.readFileSync(file, 'utf8');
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

function approvals() {
  try { return JSON.parse(fs.readFileSync(APPROVALS, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`Couldn't read ${APPROVALS}: ${e.message}`);
  }
}

export const approvalId = (repo, where, command) => sha([repo, where, command]);

// Allowed on this computer covers a sandbox too; allowed in a sandbox doesn't cover this computer.
export function isApproved(repo, where, command, list = approvals()) {
  return ['host', where].some((w) => Object.hasOwn(list, approvalId(repo, w, command)));
}

function approve(repo, where, command) {
  writeAtomic(APPROVALS, JSON.stringify({ ...approvals(), [approvalId(repo, where, command)]: { repo, where, command, at: new Date().toISOString() } }, null, 2), 0o600);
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

// The same repo's dev server in another checkout on this computer, which likely has the port this one wants.
async function elsewhere(list, checkout, repo) {
  if (checkout.machine) return null;
  for (const t of list) {
    if (t.state !== 'live' || t.machine || t.name === terminalName(checkout) || !t.cwd) continue;
    if (await repoOf(t.cwd) === repo) return { address: t.address, root: t.cwd };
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
  let text;
  try { text = readFile(root); } catch (e) { return { ...base, exists: true, error: { line: null, message: e.message } }; }
  const t = own(list, checkout);
  // A server still running when its section has gone has to stay stoppable.
  const server = { state: t?.state === 'live' ? 'running' : t?.reason === 'exited' ? 'ended' : 'stopped', exit: t?.exit_code ?? null, address: t?.address ?? null };
  if (text === null) return { ...base, server };
  const { error, warnings, run, card } = parse(text);
  const out = { ...base, exists: true, error, warnings, card, server };
  if (!run) return out;
  const repo = await repoOf(root);
  const where = sandbox ? 'sandbox' : 'host';
  return {
    ...out, repo,
    run: {
      ...run, where, links: run.links.map((l) => ({ ...l, opens: linkFor(l, sandbox) })),
      ...(run.command && { approved: isApproved(repo, where, run.command), approval: approvalId(repo, where, run.command) }),
      elsewhere: run.command && server.state !== 'running' ? await elsewhere(list, checkout, repo) : null,
    },
  };
}

/** What each card's project gives it, in order: [{dir, machine}] in; null where Kanbarn can't see the folder. */
export async function view(cards) {
  const list = await terminals();
  const seen = new Map(); // cards in one checkout share an answer
  return Promise.all(cards.map(({ dir, machine }) => {
    const checkout = checkoutOf(dir, machine ?? null);
    if (!checkout) return null;
    const key = terminalName(checkout);
    if (!seen.has(key)) seen.set(key, read(checkout, list));
    return seen.get(key);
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
    approve(p.repo, p.run.where, p.run.command);
  }
  if (p.run.elsewhere) {
    if (!replace) throw new Error(`It's already running in ${p.run.elsewhere.root}`);
    await end(p.run.elsewhere.address);
  }
  if (p.server.address) await cmd('hc', ['rm', p.server.address]);
  const r = await cmd('hc', ['run', '--bg', '--json', '--no-parent', '--outlive-parent', '--no-notify', '--name', terminalName(checkout),
    ...(machine ? ['--on', machine] : []), '--cwd', checkout.root, '--', ...shell(p.run.command, checkout.sandbox)], 60_000);
  if (!r.ok) throw new Error(`Couldn't start it: ${r.stderr || r.stdout}`);
  return { state: 'running', address: JSON.parse(r.stdout).address };
}

async function end(address) {
  const r = await cmd('hc', ['kill', address], 60_000);
  if (!r.ok) throw new Error(`Couldn't stop it: ${r.stderr || r.stdout}`);
  await cmd('hc', ['rm', address]);
}

export async function stop(dir, machine) {
  const t = own(await terminals(), need(dir, machine));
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

// ---- changing the file ------------------------------------------------------------------------------------------

function change(dir, machine, edit) {
  const { root } = need(dir, machine);
  const file = path.join(root, FILE_NAME);
  const before = readFile(root);
  const after = edit(before ?? '');
  if (after !== (before ?? '')) writeAtomic(file, after, before === null ? 0o644 : fs.lstatSync(file).mode & 0o777);
  return { file };
}

export const turn = (dir, machine, section, on) => change(dir, machine, (text) => setEnabled(text, section, on));
export const saveRun = (dir, machine, run) => change(dir, machine, (text) => setRun(text, run));
export const saveCard = (dir, machine, key, value) => change(dir, machine, (text) => setCard(text, key, value));
