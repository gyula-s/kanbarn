// The board's side of projects (mods/kanbarn/project.js), with stand-ins for Herdr and its UI kit: what's asked for, in
// which order, and what happens when the last session of a checkout ends.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-board-')));
const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(TMP, file)), { recursive: true }); fs.writeFileSync(path.join(TMP, file), text); };
const module = (name, text) => { put(`node_modules/${name}/package.json`, '{"type":"module","exports":"./index.js"}'); put(`node_modules/${name}/index.js`, text); };
put('package.json', '{"type":"module"}');
module('gpui-kit', 'export const div = () => {};');
module('gpui-base', `export const v_flex = () => {}, h_flex = () => {};
export const InputState = { new: ({ value }) => ({ value: () => value, set_value: (v) => { value = v; } }) };`);
module('herdr', `export const S = {}, said = [];
export const shared = (k) => S[k] ?? null, setShared = (k, v) => { S[k] = v === null ? null : JSON.parse(JSON.stringify(v)); };
export const notify = (n) => said.push(n), checking = () => false, P = { tab: 'A', overlay: 'o' }, props = () => P;
export const opened = [];
export const closeOverlay = () => {}, openOverlay = (o) => opened.push(o.props), exec = async () => ({ code: 0 }), layoutOptions = () => ({}), theme = () => ({}), window = () => ({});`);
put('local.js', `export const H = {}; export const kanbarn = (args) => H.kanbarn(args), isSandbox = (m) => /^sbx-/.test(m ?? ''), openUrl = () => {};`);
put('scroll.js', 'export const scrolls = () => {};');
const source = path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../../mods/kanbarn/project.js');
// With a way in to the form, which only buttons open.
put('project.js', `${fs.readFileSync(source, 'utf8')}\nexport { openForm, save };\n`);

const load = (p) => import(pathToFileURL(path.join(TMP, p)).href);
const { S, P, said, opened } = await load('node_modules/herdr/index.js');
const { H } = await load('local.js');
const B = await load('project.js');

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
let timers = [];
const cx = {
  timer: { every: (ms, f) => timers.push(setInterval(() => f(cx), ms)), after: (ms, f) => timers.push(setTimeout(() => f(cx), ms)) },
  spawn: (f) => f(cx), sleep: wait, notify() {}, focus_handle: () => null,
};
let list, on, calls, slow, fail, acts, ended;
const sessions = () => list;
const session = (id, cwd, machine = null) => ({ id, cwd, name: id, space: { id: `s${id}`, machine, tabs: [{ id }] } });
H.kanbarn = async ([, word, ...a]) => {
  if (word === 'cards') {
    const was = new Set(on);
    await wait(slow.cards ?? 5);
    return JSON.stringify(JSON.parse(a[0]).map(({ dir }) => ({ root: dir, card: null, run: null, scope: 'r', actions: acts[dir] ? { list: acts[dir], error: null } : null, server: { state: was.has(dir) ? 'running' : 'stopped' } })));
  }
  if (word === 'watched') return JSON.stringify(Object.fromEntries(JSON.parse(a[0]).map((n) => [n, ended[n] ?? { state: 'running' }])));
  if (word === 'look') { calls.push(`look ${a[1]}`); return '{"output":[],"changed":false}'; }
  const dir = a[a.indexOf('--dir') + 1];
  calls.push(`${word} ${dir}`);
  H.last = a;
  await wait(slow[word] ?? 5);
  if (fail === word) throw new Error('it broke');
  if (word === 'run') return JSON.stringify({ watch: `kbact-${a[0]}`, name: a[0] });
  if (word === 'start') on.add(dir);
  if (word === 'stop') on.delete(dir);
  return '{}';
};
const until = async (f) => { for (let i = 0; i < 600 && !f(); i++) await wait(20); assert.ok(f(), 'it never happened'); };
const quiet = () => until(() => !Object.keys(S['kanbarn.projectBusy'] ?? {}).length && !S['kanbarn.projectWork']?.length);

async function board(cards, running = [], commands = {}) {
  acts = commands;
  for (const t of timers) clearTimeout(t);
  timers = [];
  Object.assign(S, Object.fromEntries(Object.keys(S).map((k) => [k, null])));
  said.length = opened.length = 0;
  [list, on, calls, slow, fail, ended] = [cards, new Set(running), [], {}, null, {}];
  B.doProjectWork(cx, sessions, async () => {});
  const view = { part: 'board' };
  B.followProjects(view, cx, sessions);
  await until(() => S['kanbarn.projects']);
  return view;
}
const endLast = (s) => { B.stopWithLast(s, sessions); list = list.filter((x) => x !== s); };
test.after(() => { for (const t of timers) clearTimeout(t); fs.rmSync(TMP, { recursive: true, force: true }); });

test('ending the last session stops the server, also one still starting', async () => {
  const [a, b] = [session('A', '/a'), session('B', '/b')];
  const view = await board([a, b], ['/a']);
  endLast(a);
  await quiet();
  assert.deepEqual([calls, [...on]], [['stop /a'], []]);
  slow.start = 300;
  view.projectAct(cx, b, 'start', ['start']);
  endLast(b);
  await quiet();
  assert.deepEqual([calls.slice(1), [...on]], [['start /b', 'stop /b'], []]);
});

test('one with another session in its checkout runs on, and so does one that got one meanwhile', async () => {
  const a = session('A', '/a');
  const view = await board([a, session('B', '/a')], ['/a']);
  endLast(a);
  await wait(300);
  const b = list[0];
  slow.turn = 300;
  view.projectAct(cx, b, 'turn', ['turn']);
  endLast(b);
  list = [session('C', '/a')];
  await quiet();
  assert.deepEqual([calls, [...on]], [['turn /a'], ['/a']]);
});

test("a session in another repo inside it, not read yet, doesn't keep it running", async () => {
  const a = session('A', '/a');
  await board([a], ['/a']);
  list = [a, session('B', '/a/worktrees/x')];
  endLast(a);
  await quiet();
  assert.deepEqual([...on], []);
});

test('a start that is done shows as running, whatever ends at the same time elsewhere', async () => {
  const [a, b] = [session('A', '/a'), session('B', '/b')];
  const view = await board([a, b]);
  Object.assign(slow, { cards: 250, save: 100, 'set-run': 150 });
  view.projectAct(cx, a, 'start', ['start']);
  view.projectAct(cx, b, 'save', ['set-run', '{}']);
  await until(() => calls.length === 2);
  await until(() => !S['kanbarn.projectBusy']['|/a']);
  assert.equal(B.projectOf(a).server.state, 'running');
});

test('a read from before a stop is dropped', async () => {
  const a = session('A', '/a');
  const view = await board([a], ['/a']);
  slow.cards = 500;
  view.reloadProjects(cx);
  slow.cards = 5;
  view.projectAct(cx, a, 'stop', ['stop']);
  await quiet();
  await wait(400);
  assert.equal(B.projectOf(a).server.state, 'stopped');
});

test("a sandbox's server goes with it, unless it has another session", async () => {
  const [a, b] = [session('A', '/a', 'sbx-0'), session('B', '/b', 'sbx-0')];
  await board([a, b], ['/a', '/b']);
  endLast(a);
  await quiet();
  endLast(b);
  await wait(300);
  assert.deepEqual(calls, ['stop /a']);
});

test('a stop that was waiting when the window closed is still done', async () => {
  const a = session('A', '/a'), b = session('B', '/b');
  await board([a, b], ['/a']);
  endLast(a);
  S['kanbarn.projectWork'].push({ id: 'x', place: '|/b', word: 'start', args: ['start', '--dir', '/b'], name: 'B' });
  for (const t of timers) clearTimeout(t);
  B.doProjectWork(cx, sessions, async () => {});
  await quiet();
  assert.deepEqual(calls, ['stop /a']);
});

test('asked while something is under way it says what, and a failure is said once', async () => {
  const a = session('A', '/a');
  const view = await board([a]);
  Object.assign(slow, { start: 100 });
  fail = 'start';
  view.projectAct(cx, a, 'start', ['start']);
  view.projectAct(cx, a, 'save', ['set-run', '{}']);
  assert.match(said[0].body, /^Starting the dev server is still under way/);
  await quiet();
  await until(() => said.length === 2);
  assert.deepEqual([calls, said[1].title, said[1].body], [['start /a'], 'A: start failed', 'it broke']);
});

test('the dialog follows its session to another folder, and Save says what the form was made from', async () => {
  await board([session('A', '/a')]);
  const view = { part: 'project' };
  B.initProject(view, cx, sessions, { beside: () => ({}), agents: async () => [] });
  await until(() => calls.includes('look /a'));
  list = [session('A', '/moved')];
  await until(() => calls.includes('look /moved'));
  const run = { command: 'x', links: [{ name: 'Web', url: 'http://localhost:1', opens: {} }] };
  B.openForm(view, run);
  view.projectForm.command.set_value('y');
  B.save(view, cx, list[0]);
  await until(() => view.projectForm === null);
  assert.deepEqual(JSON.parse(H.last[0]), { command: 'y', links: [{ name: 'Web', url: 'http://localhost:1' }], was: { command: 'x', links: [{ name: 'Web', url: 'http://localhost:1' }] } });
});

const action = (name, more = {}) => ({ name, command: `do ${name}`, confirm: null, sandbox: true, here: true, approved: true, approval: 'id', state: 'idle', exit: null, ...more });

test('a press in the menu runs a command, unless there is something to ask or see first', async () => {
  const a = session('A', '/a');
  const view = await board([a], [], { '/a': [action('go'), action('ask', { confirm: 'Sure?' }), action('new', { approved: false, confirm: 'Sure?' }), action('busy', { state: 'running' }), action('mac', { here: false })] });
  const items = B.menuActions(view, a);
  assert.deepEqual(items.map((i) => i.label), ['go', 'ask', 'new', 'busy: running…']);
  for (const i of items.slice(1)) i.run(cx);
  assert.deepEqual(opened.map((o) => [o.part, o.action]), [['project-run', 'ask'], ['project', undefined], ['project', undefined]]);
  assert.equal(S['kanbarn.projectWork'] ?? null, null);
  items[0].run(cx);
  await quiet();
  assert.deepEqual([calls, H.last.slice(0, 2)], [['run /a'], ['go', '--dir']]);
});

test('how a command ended is said once, also when its card has gone', async () => {
  const a = session('A', '/a');
  const view = await board([a], [], { '/a': [action('go')] });
  B.menuActions(view, a)[0].run(cx);
  await quiet();
  list = [];
  ended['kbact-go'] = { state: 'failed', exit: 2 };
  await until(() => said.length);
  assert.deepEqual([said[0].title, said[0].body, said[0].level], ['go failed (exit code 2)', 'A', 'error']);
  await until(() => !Object.keys(S['kanbarn.projectWatched']).length);
  assert.equal(said.length, 1);
});

test('ending a session says what becomes of its commands', async () => {
  const [a, b, c, d] = [session('A', '/a'), session('B', '/a'), session('C', '/c', 'sbx-0'), session('D', '/d', 'sbx-0')];
  await board([a, b, c, d], [], { '/a': [action('go', { state: 'running' })], '/c': [action('x', { state: 'stopping' }), action('y', { state: 'running' })] });
  assert.deepEqual([a, c].map((s) => B.endNote(s, sessions)), [null, null]);
  list = [a, d];
  assert.equal(B.endNote(a, sessions), 'go keeps running');
  assert.equal(B.endNote(d, sessions), '2 commands will be cut off, as the sandbox goes');
});

test('a dialog stays on the folder it was opened for when Claude goes to another one, and that is still read', async () => {
  const a = session('A', '/a');
  const view = await board([a]);
  B.openProject(a);
  assert.equal(opened[0].dir, '/a');
  list = [{ ...a, cwd: '/b', started: '/a' }];
  P.dir = '/a';
  try { assert.equal(B.dialogCard(sessions).cwd, '/a'); } finally { delete P.dir; }
  view.reloadProjects(cx);
  await until(() => S['kanbarn.projects']['|/b']);
  assert.ok(S['kanbarn.projects']['|/a']);
});

test("a server runs on while a session started in its checkout has its Claude elsewhere", async () => {
  const a = session('A', '/a');
  await board([a, { ...session('B', '/b'), started: '/a' }], ['/a']);
  endLast(a);
  await wait(300);
  assert.deepEqual([calls, [...on]], [[], ['/a']]);
});

test('no list pairs a maximum height with the kit\'s own scrollbar, which would cut it off', () => {
  const dir = path.dirname(source);
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
      assert.ok(!(line.includes('.max_h(') && line.includes('overflow_y_scrollbar()')), `${f}:${i + 1}: use scrolls() from scroll.js`);
    });
  }
});
