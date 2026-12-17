// When a Claude last wrote to its log, and what it waits for, with a stand-in `hc` and a made-up ~/.claude.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-quiet-')));
process.env.CLAUDE_CONFIG_DIR = TMP;
process.env.PATH = `${path.join(TMP, 'bin')}${path.delimiter}${process.env.PATH}`;
for (const d of ['bin', 'sessions', 'projects/-w']) fs.mkdirSync(path.join(TMP, d), { recursive: true });
fs.writeFileSync(path.join(TMP, 'bin', 'hc'), `#!${process.execPath}
console.log(JSON.stringify({ cwd: '/w', pid: Number(process.argv[3].slice(1)) }));
`, { mode: 0o755 });
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const { quiet } = await import('../lib/quiet.js');
const use = (id, name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name }] } });
const result = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
const write = (file, lines, at) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  fs.utimesSync(file, at, at);
};
function session(pid, lines, at) {
  fs.writeFileSync(path.join(TMP, 'sessions', `${pid}.json`), JSON.stringify({ sessionId: `s-${pid}`, cwd: '/w' }));
  write(path.join(TMP, 'projects/-w', `s-${pid}.jsonl`), lines, at);
}

test('the last write, and the tool that has not answered', async () => {
  session(1, [use('a', 'Read'), result('a'), use('b', 'Bash')], 1000);
  session(2, [use('a', 'Bash'), result('a'), { type: 'user', message: { content: 'go on' } }], 2000);
  session(3, [use('a', 'Bash'), use('b', 'Read'), result('b')], 3000);
  assert.deepEqual(await quiet(['t1', 't2', 't3']), { t1: { at: 1_000_000, tool: 'Bash' }, t2: { at: 2_000_000, tool: null }, t3: { at: 3_000_000, tool: 'Bash' } });
});

test('a subagent that is writing counts as the session writing', async () => {
  session(4, [use('a', 'Agent')], 1000);
  write(path.join(TMP, 'projects/-w/s-4/subagents/agent-x.jsonl'), [{ isSidechain: true }], 5000);
  assert.deepEqual(await quiet(['t4']), { t4: { at: 5_000_000, tool: 'Agent' } });
});

test('a terminal with no Claude session is left out', async () => {
  assert.deepEqual(await quiet(['t99']), {});
});
