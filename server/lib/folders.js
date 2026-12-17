// The folder each Claude session is in now. Claude's own process stays in the folder it was started in; where its
// commands run is only in its session's log, as the last "cwd".
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TAIL = [64 * 1024, 4 * 1024 * 1024]; // a long answer or a picture can be the last line
const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const run = (bin, args) => new Promise((resolve) => {
  execFile(bin, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
});

/** The entries in the last `most` bytes of a log, newest first. */
export function tailLines(file, most) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const n = Math.min(size, most);
    const b = Buffer.alloc(n);
    fs.readSync(fd, b, 0, n, size - n);
    return b.toString('utf8').split('\n').reverse().flatMap((line) => {
      try { return [JSON.parse(line)].filter(Boolean); } catch { return []; } // cut off by where the tail began, or still being written
    });
  } finally { fs.closeSync(fd); }
}

/** The folder the last line of a session's log that has one says, or null. */
export function lastFolder(file) {
  for (const most of TAIL) {
    const e = tailLines(file, most).find((x) => typeof x.cwd === 'string' && !x.isSidechain);
    if (e) return e.cwd;
    if (fs.statSync(file).size <= most) break;
  }
  return null;
}

function logOf(id, started) {
  if (!/^[\w-]+$/.test(id ?? '')) return null;
  const root = path.join(configDir(), 'projects');
  const usual = path.join(root, String(started).replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
  if (fs.existsSync(usual)) return usual;
  return fs.readdirSync(root).map((d) => path.join(root, d, `${id}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;
}

const terminal = async (address) => JSON.parse(await run('hc', ['get', address, '--json']));

/** A terminal, as hc tells it, and the log of the Claude in it (null: none found). */
export async function sessionOf(address, asked = terminal(address)) {
  const t = await asked;
  const pid = Number(t.foreground?.pid ?? t.pid);
  const s = JSON.parse(fs.readFileSync(path.join(configDir(), 'sessions', `${pid}.json`), 'utf8'));
  return { t, log: logOf(s.sessionId, s.cwd), status: s.status ?? null };
}

async function folderOf(address, session = sessionOf(address)) {
  const { t, log } = await session;
  const cwd = log && lastFolder(log);
  if (!cwd || !path.isAbsolute(cwd) || cwd === t.cwd || !fs.statSync(cwd).isDirectory()) return null;
  return { from: t.cwd, cwd, branch: (await run('git', ['-C', cwd, 'symbolic-ref', '--short', '-q', 'HEAD']))?.trim() || null };
}

/** For each of these terminals whose Claude has left the folder it was started in: {from, cwd, branch}. */
export async function folders(addresses) {
  const found = await Promise.all(addresses.map(async (a) => [a, await folderOf(a).catch(() => null)])); // not known: the card shows where it started
  return Object.fromEntries(found.filter(([, f]) => f));
}

/**
 * What the board asks about every agent: `folders`, as above, and `notes`: terminal -> {msg: what it said last of its
 * work, which hc knows for any agent that tells it, shell: whether a command it started still runs, which only Claude's
 * own list of sessions says}. That list is this computer's: a process id on another machine ("machine/t1") isn't in it.
 */
export async function agents(addresses) {
  const out = { folders: {}, notes: {} };
  await Promise.all(addresses.map(async (a) => {
    const asked = terminal(a);
    const session = a.includes('/') ? Promise.reject(new Error('on another machine')) : sessionOf(a, asked);
    const [t, got, folder] = await Promise.all([asked.catch(() => null), session.catch(() => null), folderOf(a, session).catch(() => null)]);
    if (folder) out.folders[a] = folder;
    const msg = typeof t?.status?.msg === 'string' ? t.status.msg.trim().slice(0, 200) : '';
    const shell = got?.status === 'shell';
    if (msg || shell) out.notes[a] = { msg: msg || null, shell };
  }));
  return out;
}
