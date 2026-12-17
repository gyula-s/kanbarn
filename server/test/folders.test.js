// Where a Claude session is now, with a stand-in `hc` and a made-up ~/.claude.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-folders-')));
const CLAUDE = path.join(TMP, 'claude');
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.PATH = `${path.join(TMP, 'bin')}${path.delimiter}${process.env.PATH}`;
const start = path.join(TMP, 'work'), repo = path.join(start, 'repo');
for (const d of [path.join(TMP, 'bin'), repo, path.join(CLAUDE, 'sessions'), path.join(CLAUDE, 'projects')]) fs.mkdirSync(d, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'feat/x', repo]);
// t<n> runs a Claude with process id <n>.
fs.writeFileSync(path.join(TMP, 'bin', 'hc'), `#!${process.execPath}
const n = Number(process.argv[3].split('/').pop().slice(1));
console.log(JSON.stringify({ address: process.argv[3], cwd: ${JSON.stringify(start)}, pid: 1, foreground: { pid: n }, status: n === 41 || n === 44 ? { state: 'done', msg: ' All tests pass ' } : null }));
`, { mode: 0o755 });
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const { agents, folders } = await import('../lib/folders.js');
function session(pid, lines, dir = start.replace(/[^a-zA-Z0-9]/g, '-')) {
  fs.writeFileSync(path.join(CLAUDE, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: `s-${pid}`, cwd: start }));
  fs.mkdirSync(path.join(CLAUDE, 'projects', dir), { recursive: true });
  fs.writeFileSync(path.join(CLAUDE, 'projects', dir, `s-${pid}.jsonl`), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
}
const moved = { from: start, cwd: repo, branch: 'feat/x' };

test('a Claude that went to another folder is there, with its branch', async () => {
  session(11, [{ cwd: start }, { cwd: repo }, { type: 'summary' }, '']);
  assert.deepEqual(await folders(['t11']), { t11: moved });
});

test('one that never left, came back, or went to a folder that is gone is where it started', async () => {
  session(21, [{ cwd: start }]);
  session(22, [{ cwd: start }, { cwd: repo }, { cwd: start }]);
  session(23, [{ cwd: path.join(start, 'deleted') }]);
  assert.deepEqual(await folders(['t21', 't22', 't23', 't99']), {});
});

test('a subagent\'s folder and a half-written line do not count; a huge last line and a log kept elsewhere do not hide it', async () => {
  session(31, [{ cwd: repo }, { cwd: start, isSidechain: true }, '{"cwd":"/tm']);
  session(32, [{ cwd: repo }, { type: 'x', text: 'y'.repeat(300_000) }]);
  session(33, [{ cwd: repo }], 'elsewhere');
  assert.deepEqual(await folders(['t31', 't32', 't33']), { t31: moved, t32: moved, t33: moved });
});

test('what the board asks at once: folders, what each said last, and whether a command still runs', async () => {
  session(41, [{ cwd: repo }]);
  session(42, [{ cwd: start }]);
  session(43, [{ cwd: start }]);
  fs.writeFileSync(path.join(CLAUDE, 'sessions', '42.json'), JSON.stringify({ pid: 42, sessionId: 's-42', cwd: start, status: 'shell' }));
  assert.deepEqual(await agents(['t41', 't42', 't43', 't99']), {
    folders: { t41: moved }, notes: { t41: { msg: 'All tests pass', shell: false }, t42: { msg: null, shell: true } },
  });
});

test('another agent, and one on another machine, has what it said last, and nothing of a Claude here with the same process id', async () => {
  assert.deepEqual(await agents(['t44']), { folders: {}, notes: { t44: { msg: 'All tests pass', shell: false } } });
  session(41, [{ cwd: repo }]);
  fs.writeFileSync(path.join(CLAUDE, 'sessions', '41.json'), JSON.stringify({ pid: 41, sessionId: 's-41', cwd: start, status: 'shell' }));
  assert.deepEqual(await agents(['sbx-1/t41']), { folders: {}, notes: { 'sbx-1/t41': { msg: 'All tests pass', shell: false } } });
});
