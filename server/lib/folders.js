// The folder each Claude session is in now. Claude's own process stays in the folder it was started in; where its
// commands run is only in its session's log, as the last "cwd". Nothing else is read from that log.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TAIL = [64 * 1024, 4 * 1024 * 1024]; // a long answer or a picture can be the last line
const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const run = (bin, args) => new Promise((resolve) => {
  execFile(bin, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
});

/** The folder the last line of a session's log that has one says, or null. */
export function lastFolder(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    for (const most of TAIL) {
      const n = Math.min(size, most);
      const b = Buffer.alloc(n);
      fs.readSync(fd, b, 0, n, size - n);
      for (const line of b.toString('utf8').split('\n').reverse()) {
        let e;
        try { e = JSON.parse(line); } catch { continue; } // cut off by where the tail began, or still being written
        if (e && typeof e.cwd === 'string' && !e.isSidechain) return e.cwd;
      }
      if (n === size) break;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

function logOf(id, started) {
  if (!/^[\w-]+$/.test(id ?? '')) return null;
  const root = path.join(configDir(), 'projects');
  const usual = path.join(root, String(started).replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
  if (fs.existsSync(usual)) return usual;
  return fs.readdirSync(root).map((d) => path.join(root, d, `${id}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;
}

async function folderOf(address) {
  const t = JSON.parse(await run('hc', ['get', address, '--json']));
  const pid = Number(t.foreground?.pid ?? t.pid);
  const s = JSON.parse(fs.readFileSync(path.join(configDir(), 'sessions', `${pid}.json`), 'utf8'));
  const log = logOf(s.sessionId, s.cwd);
  const cwd = log && lastFolder(log);
  if (!cwd || !path.isAbsolute(cwd) || cwd === t.cwd || !fs.statSync(cwd).isDirectory()) return null;
  return { from: t.cwd, cwd, branch: (await run('git', ['-C', cwd, 'symbolic-ref', '--short', '-q', 'HEAD']))?.trim() || null };
}

/** For each of these terminals whose Claude has left the folder it was started in: {from, cwd, branch}. */
export async function folders(addresses) {
  const found = await Promise.all(addresses.map(async (a) => [a, await folderOf(a).catch(() => null)])); // not known: the card shows where it started
  return Object.fromEntries(found.filter(([, f]) => f));
}
