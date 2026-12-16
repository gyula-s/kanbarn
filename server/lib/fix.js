// `kanbarn fix`: the problems the doctor finds that Kanbarn can put right itself, by name: `update` brings this checkout
// up to date, then does the others as needed, `install` runs its installer, `server` restarts Kanbarn's server with the code as it is now. Nothing else can be asked for,
// so a check's text is never run as a command. Installing makes Herdr reload the board, which may take the program the
// board was waiting on with it, so the board has the work done in a process of its own and reads how it went from a file.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, SERVER, serverCheck } from './doctor.js';
import { DATA_DIR, childEnv } from './paths.js';
import { pull } from './updates.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'kanbarn.js');
const STATE = path.join(DATA_DIR, 'fix.json'); // {state: running|done|failed, what, names, error, pid, at}
const NAME = 'kanbarn-server';
const HANDOVER_MS = 10_000; // how long the process doing the work has to take over from the one that started it
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cmd(file, args, { timeout = 30_000, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { env: childEnv, timeout, cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout).trim(), stderr: String(stderr).trim() || (err ? err.message : '') }));
  });
}

async function install() {
  const r = process.platform === 'win32'
    ? await cmd('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'install.ps1')], { cwd: ROOT, timeout: 300_000 })
    : await cmd('sh', [path.join(ROOT, 'install.sh')], { cwd: ROOT, timeout: 300_000 });
  if (!r.ok) throw new Error(`The installer failed: ${r.stderr || r.stdout}`);
}

// The board's ensureServer (mods/kanbarn/local.js) starts it the same way.
async function server() {
  const got = await cmd('hc', ['get', NAME, '--json']);
  if (got.ok) {
    if (JSON.parse(got.stdout).state === 'live') {
      const killed = await cmd('hc', ['kill', NAME]);
      if (!killed.ok) throw new Error(`Couldn't stop the old server: ${killed.stderr}`);
    }
    await cmd('hc', ['rm', NAME]);
  }
  const r = await cmd('hc', ['run', '--bg', '--keep', '--name', NAME, '--cwd', SERVER, '--', 'node', 'bin/kanbarn.js', 'serve']);
  let check;
  for (let i = 0; i < 40; i++) {
    check = await serverCheck();
    if (check.level === 'ok') return; // ours, or one the board started first
    if (!r.ok) break;
    await sleep(500);
  }
  const said = r.ok ? (await cmd('hc', ['read', NAME])).stdout.split('\n').filter((l) => l.trim()).slice(-3).join(' ') : r.stderr;
  throw new Error(`The server didn't come back: ${said || check.detail}`);
}

const REPAIRS = {
  update: { run: () => pull(ROOT), what: 'Getting the update' },
  install: { run: install, what: 'Installing the board' },
  server: { run: server, what: 'Restarting the server' },
};

/**
 * The repairs asked for, once each, in order: the installer brings the packages the server starts with, and an update
 * reaches neither the board nor the server without them.
 */
export function plan(names) {
  const unknown = names.filter((n) => !Object.hasOwn(REPAIRS, n));
  if (unknown.length || !names.length) throw new Error(`Say what to fix: ${Object.keys(REPAIRS).join(', ')}`);
  return Object.keys(REPAIRS).filter((n) => names.includes('update') || names.includes(n));
}

function write(value) {
  const tmp = `${STATE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...value, pid: process.pid, at: Date.now() }), { mode: 0o600 });
  fs.renameSync(tmp, STATE);
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** How the last fix went, or is going: {state: none|running|done|failed, what, names, error, at}. */
export function status() {
  let s;
  try { s = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { state: 'none' }; }
  if (s.state === 'running' && !alive(s.pid) && Date.now() - s.at > HANDOVER_MS) return { ...s, state: 'failed', error: 'It stopped before it finished' };
  return s;
}

/** Does the repairs here, stopping at the first that fails. */
export async function fix(names) {
  const todo = plan(names);
  for (const name of todo) {
    // An update that left the server's code alone needn't interrupt it.
    if (name === 'server' && todo.includes('update') && (await serverCheck()).level === 'ok') continue;
    write({ state: 'running', what: REPAIRS[name].what, names: todo });
    try { await REPAIRS[name].run(); } catch (e) {
      write({ state: 'failed', names: [name], error: e.message });
      throw e;
    }
  }
  write({ state: 'done', names: todo });
}

/** Starts the repairs in a process of their own, which outlives this one and whatever started it. */
export function start(names) {
  const todo = plan(names);
  if (status().state === 'running') throw new Error('A fix is already running');
  write({ state: 'running', what: REPAIRS[todo[0]].what, names: todo });
  spawn(process.execPath, [BIN, 'fix', ...todo], { cwd: SERVER, env: childEnv, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return status();
}
