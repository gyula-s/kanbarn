// Projects, with a stand-in `hc` on PATH, so no real terminal is started or listed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-test-')));
const HC = path.join(TMP, 'hc-state.json');
process.env.KANBARN_HOME = path.join(TMP, 'home');
process.env.PATH = `${path.join(TMP, 'bin')}${path.delimiter}${process.env.PATH}`;
fs.mkdirSync(path.join(TMP, 'bin'));
fs.writeFileSync(path.join(TMP, 'bin', 'hc'), `#!${process.execPath}
const fs = require('node:fs');
const F = ${JSON.stringify(HC)};
const list = fs.existsSync(F) ? JSON.parse(fs.readFileSync(F, 'utf8')) : [];
const save = (l) => fs.writeFileSync(F, JSON.stringify(l));
const [cmd, ...a] = process.argv.slice(2);
const flag = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : null);
const mode = fs.existsSync(F + '.mode') ? fs.readFileSync(F + '.mode', 'utf8') : '';
if (mode === 'broken') { console.error('hc is broken'); process.exit(1); }
if (cmd === 'ls') console.log(JSON.stringify({ terminals: list, machines: mode.startsWith('away ') ? [{ name: mode.slice(5), state: 'unreachable', why: 'it is paused' }] : [] }));
if (cmd === 'read') console.log((mode === 'long' ? Array.from({ length: 30 }, (_, i) => 'l' + i) : ['one', '', 'two  ']).join(String.fromCharCode(10)));
if (cmd === 'run') {
  if (mode === 'race') { save([...list, { address: 't9', name: flag('--name'), cwd: flag('--cwd'), state: 'live' }]); process.exit(1); }
  const on = flag('--on');
  const t = { address: (on ? on + '/' : '') + 't' + (list.length + 1), name: flag('--name'), cwd: flag('--cwd'), state: 'live', flags: a.slice(0, a.indexOf('--')), argv: a.slice(a.indexOf('--') + 1) };
  save([...list, ...(mode.startsWith('{') ? [JSON.parse(mode)] : []), t]);
  console.log(JSON.stringify(t));
}
if (cmd === 'kill') save(list.map((t) => (t.address === a[0] ? { ...t, state: 'finished', reason: 'killed' } : t)));
if (cmd === 'keys') { if (mode === 'no keys') process.exit(1); save(list.map((t) => (t.address === a[0] ? { ...t, keys: [...(t.keys ?? []), ...a.slice(1)] } : t))); }
if (cmd === 'get') console.log(JSON.stringify({ ...list.find((t) => t.address === a[0]), finished_ms: 1234 }));
if (cmd === 'rm') save(list.filter((t) => t.address !== a[0]));
`, { mode: 0o755 });

fs.writeFileSync(path.join(TMP, 'bin', 'docker'), `#!/bin/sh\n[ "$1" = run ] && cp '${path.join(TMP, 'home', 'sandbox-folders')}' '${TMP}/at-run' && exit 1\nexit 0\n`, { mode: 0o755 });

const P = await import('../lib/project.js');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const HOME = path.join(TMP, 'home');
test.beforeEach(() => { for (const f of [HC, `${HC}.mode`, ...['approvals', 'servers', 'actions', 'sandboxes.json', 'sandbox-folders'].map((n) => path.join(HOME, n))]) fs.rmSync(f, { recursive: true, force: true }); });

const running = () => (fs.existsSync(HC) ? JSON.parse(fs.readFileSync(HC, 'utf8')) : []).filter((t) => t.state === 'live');
let n = 0;
function checkout(yml, origin = `git@github.com:me/app${n}.git`) {
  const dir = path.join(TMP, `repo${++n}`);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
  if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]);
  if (yml) fs.writeFileSync(path.join(dir, '.kanbarn.yml'), yml);
  return dir;
}
const one = async (dir, machine) => (await P.view([{ dir, machine }]))[0];
// A sandbox on `dir`, as Kanbarn's own record of it; its machine's name.
function sandbox(dir, id = '0123abcd') {
  fs.writeFileSync(path.join(HOME, 'sandboxes.json'), JSON.stringify({ [id]: { id, slug: 'app', dir, agent: 'claude' } }));
  return `sbx-${id}`;
}
const DEV = 'run:\n  command: npm run dev\n  links:\n    Web: http://localhost:5173\n';

test('a repo is the same however its address is written', () => {
  const same = ['git@github.com:Me/App.git', 'https://github.com/me/app', 'https://me:token@github.com/me/app.git/', 'ssh://git@github.com:22/me/app.git'];
  for (const url of same) assert.equal(P.repoKey(url, '/r'), 'github.com/me/app', url);
  for (const url of ['', '/srv/app.git', '../app']) assert.equal(P.repoKey(url, '/r'), '/r', url);
});

test('nothing runs until that command is allowed, and then in every checkout of the repo', async () => {
  const a = checkout(DEV, 'git@github.com:me/shared.git');
  const b = checkout(DEV, 'https://github.com/me/shared');
  await assert.rejects(P.start(a, null), /Allow this command/);
  assert.equal(running().length, 0);
  const { run } = await one(path.join(a, 'src'));
  assert.equal(run.approved, false);
  await P.start(a, null, { allow: run.approval });
  assert.deepEqual([running()[0].cwd, running()[0].argv.at(-1)], [a, 'npm run dev']);
  assert.equal((await one(a)).server.state, 'running');
  assert.equal((await one(b)).run.approved, true);
  fs.writeFileSync(path.join(b, '.kanbarn.yml'), DEV.replace('dev', 'dev; echo hi'));
  assert.equal((await one(b)).run.approved, false);
  assert.equal((await one(checkout(DEV, 'git@github.com:someone/else.git'))).run.approved, false);
});

test('a command changed after it was shown is not run', async () => {
  const dir = checkout(DEV);
  const { run } = await one(dir);
  fs.writeFileSync(path.join(dir, '.kanbarn.yml'), DEV.replace('npm run dev', 'rm -rf x'));
  await assert.rejects(P.start(dir, null, { allow: run.approval }), /changed/);
  assert.equal(running().length, 0);
});

test('allowed in a sandbox is not allowed on this computer, but the other way round is', () => {
  const inSandbox = { [P.approvalId('r', 'sandbox', 'x')]: {} };
  const onHost = { [P.approvalId('r', 'host', 'x')]: {} };
  assert.deepEqual(['host', 'sandbox'].map((w) => P.isApproved('r', w, 'x', (id) => Object.hasOwn(inSandbox, id))), [false, true]);
  assert.deepEqual(['host', 'sandbox'].map((w) => P.isApproved('r', w, 'x', (id) => Object.hasOwn(onHost, id))), [true, true]);
});

test('one running in another checkout is named, and replaced only when asked', async () => {
  const a = checkout(DEV, 'git@github.com:me/twice.git');
  const b = checkout(DEV, 'git@github.com:me/twice.git');
  await P.start(a, null, { allow: (await one(a)).run.approval });
  assert.equal((await one(b)).run.elsewhere.root, a);
  await assert.rejects(P.start(b, null), /already running/);
  await P.start(b, null, { replace: true });
  assert.deepEqual(running().map((t) => t.cwd), [b]);
  await P.stop(b, null);
  assert.equal(running().length, 0);
  assert.equal((await one(b)).server.state, 'stopped');
});

test('one that ended says how, and can be started again', async () => {
  const dir = checkout(DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  fs.writeFileSync(HC, JSON.stringify(running().map((t) => ({ ...t, state: 'finished', reason: 'exited', exit_code: 1 }))));
  const { server } = await one(dir);
  assert.deepEqual([server.state, server.exit], ['ended', 1]);
  await P.start(dir, null);
  assert.equal((await one(dir)).server.state, 'running');
});

test('a server still running after its settings went can be stopped', async () => {
  const dir = checkout(DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  fs.rmSync(path.join(dir, '.kanbarn.yml'));
  const p = await one(dir);
  assert.deepEqual([p.exists, p.server.state], [false, 'running']);
  await P.stop(dir, null);
  assert.equal(running().length, 0);
});

test('a link in place of the file is neither read nor written', async () => {
  const dir = checkout(null);
  const secret = path.join(TMP, 'secret');
  fs.writeFileSync(secret, 'token: 1\n');
  fs.symlinkSync(secret, path.join(dir, '.kanbarn.yml'));
  const p = await one(dir);
  assert.match(p.error.message, /plain file/);
  assert.equal(p.server.state, 'stopped'); // the board reads it on every card
  assert.throws(() => P.saveRun(dir, null, { command: 'x' }), /plain file/);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'token: 1\n');
});

test('a sandbox only reaches files in the folder it was given', () => {
  const dir = checkout(DEV);
  const sandbox = { id: '0123abcd', dir: path.join(dir, 'src'), slug: 'app' };
  const get = (id) => (id === sandbox.id ? sandbox : null);
  assert.equal(P.checkoutOf(path.join(dir, 'src'), 'sbx-0123abcd', get).root, path.join(dir, 'src'));
  assert.equal(P.checkoutOf(dir, 'sbx-0123abcd', get), null);
  fs.symlinkSync(dir, path.join(dir, 'src', 'up'));
  assert.equal(P.checkoutOf(path.join(dir, 'src', 'up'), 'sbx-0123abcd', get), null);
  assert.equal(P.checkoutOf(dir, 'server-in-the-attic', get), null);
});

test("a sandbox's localhost links go through its own address", () => {
  const web = { name: 'Web', url: 'http://localhost:5173/a?b=1' };
  assert.equal(P.linkFor(web, null).url, web.url);
  assert.match(P.linkFor(web, { slug: 'app' }).url, /^http:\/\/app-5173\.localhost:\d+\/a\?b=1$/);
  assert.equal(P.linkFor({ name: 'S', url: 'https://localhost:1' }, { slug: 'app' }).url, null);
  assert.deepEqual(P.linkFor({ name: 'S', url: 'https://x.test/' }, { slug: 'app' }), { name: 'S', url: 'https://x.test/', local: false });
});

test('settings are saved into the checkout, from any folder in it', async () => {
  const dir = checkout(null);
  assert.equal((await one(dir)).exists, false);
  P.saveRun(path.join(dir, 'src'), null, { command: 'npm start', links: [] });
  P.turn(dir, null, 'run', false);
  const p = await one(dir);
  assert.deepEqual([p.run.command, p.run.on], ['npm start', false]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', '.kanbarn.yml', 'src']);
});

test("a card setting is saved on its own, and leaving it to Herdr makes no file", async () => {
  const dir = checkout(null);
  P.saveCard(dir, null, 'vscode', null);
  assert.equal((await one(dir)).exists, false);
  P.saveCard(dir, null, 'vscode', false);
  const p = await one(dir);
  assert.deepEqual([p.card.vscode, p.run], [false, null]);
});

test('a sandbox runs its command inside, and allowing it there says nothing about this computer', async () => {
  const dir = checkout(DEV, 'git@github.com:me/boxed.git');
  const m = sandbox(dir);
  const { run, argv } = await one(dir, m);
  assert.deepEqual(argv, ['kanbarn-run', 'claude']);
  await P.start(dir, m, { allow: run.approval });
  const [t] = running();
  assert.match(t.address, new RegExp(`^${m}/`));
  assert.deepEqual(t.argv, ['bash', '-lc', 'npm run dev']);
  const host = await one(dir);
  assert.deepEqual([host.server.state, host.run.approved, host.run.elsewhere], ['stopped', false, null]);
  await assert.rejects(P.start(dir, null), /Allow this command/);
  assert.equal((await one(checkout(DEV, 'git@github.com:me/boxed.git'))).run.approved, false); // one no sandbox had, too
});

test("a folder a sandbox ever had can't borrow another repo's approval by naming it as its origin", async () => {
  const good = checkout(DEV, 'git@github.com:me/good.git');
  await P.start(good, null, { allow: (await one(good)).run.approval });
  const other = checkout(DEV, 'git@github.com:me/good.git');
  sandbox(other);
  const { run, scope } = await one(other);
  assert.deepEqual([run.approved, scope], [false, other]);
  fs.rmSync(path.join(HOME, 'sandboxes.json'));
  fs.writeFileSync(path.join(HOME, 'sandbox-folders'), `${JSON.stringify(other)}\n`);
  assert.equal((await one(other)).run.approved, false);
  await P.start(other, null, { allow: run.approval, replace: true });
  assert.equal((await one(other)).server.state, 'running');
});

test("another repo's server, a sandbox's and a finished one are left alone", async () => {
  const a = checkout(DEV, 'git@github.com:me/same.git'), b = checkout(DEV, 'git@github.com:me/same.git');
  const other = checkout(DEV);
  const m = sandbox(a);
  await P.start(other, null, { allow: (await one(other)).run.approval });
  await P.start(a, m, { allow: (await one(a, m)).run.approval });
  const list = JSON.parse(fs.readFileSync(HC, 'utf8'));
  fs.writeFileSync(HC, JSON.stringify([...list, { address: 't8', name: 'kbdev-0000000000000000', cwd: a, state: 'finished', reason: 'exited' }]));
  const { run } = await one(b);
  assert.equal(run.elsewhere, null);
  await P.start(b, null, { allow: run.approval, replace: true });
  assert.deepEqual(running().map((t) => t.cwd).sort(), [a, b, other].sort());
});

test("one card's trouble is its own", async () => {
  const good = checkout(DEV), folder = checkout(null), big = checkout(`# ${'x'.repeat(70_000)}`), gone = checkout(DEV);
  fs.mkdirSync(path.join(folder, '.kanbarn.yml'));
  const m = sandbox(path.join(TMP, 'deleted'));
  const [a, b, c, d, e, f] = await P.view([{ dir: good }, { dir: folder }, { dir: big }, { dir: gone, machine: m }, { dir: path.join(TMP, 'nowhere') }, { dir: 'relative' }]);
  assert.equal(a.run.command, 'npm run dev');
  assert.match(b.error.message, /plain file/);
  assert.match(c.error.message, /64 KB/);
  assert.deepEqual([d, e], [null, null]);
  assert.match(f.error.message, /absolute/);
  for (const p of [a, b, c, f]) assert.ok(p.server.state);
});

test('a server can be stopped when its file went bad, and when its checkout is gone', async () => {
  const dir = checkout(DEV, 'git@github.com:me/went.git'), next = checkout(DEV, 'git@github.com:me/went.git');
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  fs.rmSync(path.join(dir, '.kanbarn.yml'));
  fs.mkdirSync(path.join(dir, '.kanbarn.yml'));
  assert.equal((await one(dir)).server.state, 'running');
  fs.rmSync(dir, { recursive: true });
  const p = await one(path.join(dir, 'src'));
  assert.deepEqual([p.gone, p.root, p.server.state], [true, dir, 'running']);
  // Another run of the command, which hasn't seen the folder while it was there.
  const bin = new URL('../bin/kanbarn.js', import.meta.url).pathname;
  const [seen] = JSON.parse(execFileSync(process.execPath, [bin, 'project', 'cards', JSON.stringify([{ dir: next }]), '--json'], { encoding: 'utf8' }));
  assert.equal(seen.run.elsewhere.root, dir);
  await P.stop(path.join(dir, 'src'), null);
  assert.equal(running().length, 0);
  assert.equal(await one(dir), null);
});

test("without hc the file's settings are still read", async () => {
  const dir = checkout(`${DEV}card:\n  vscode: false\n`);
  fs.writeFileSync(`${HC}.mode`, 'broken');
  try {
    const p = await one(dir);
    assert.deepEqual([p.card.vscode, p.run.command, p.server.state], [false, 'npm run dev', 'unknown']);
    assert.match(p.server.why, /hc is broken/);
  } finally { fs.rmSync(`${HC}.mode`); }
});

test('started twice at once, it is the one that runs', async () => {
  const dir = checkout(DEV);
  const { approval } = (await one(dir)).run;
  fs.writeFileSync(`${HC}.mode`, 'race');
  try { assert.deepEqual(await P.start(dir, null, { allow: approval }), { state: 'running', address: 't9' }); } finally { fs.rmSync(`${HC}.mode`); }
  assert.equal((await P.start(dir, null)).address, 't9');
  assert.equal(running().length, 1);
});

test('nothing starts while its section is off or has a mistake', async () => {
  const dir = checkout(DEV);
  const { approval } = (await one(dir)).run;
  P.turn(dir, null, 'run', false);
  await assert.rejects(P.start(dir, null, { allow: approval }), /no dev server turned on/);
  fs.writeFileSync(path.join(dir, '.kanbarn.yml'), `${DEV}    Bad: nope\n`);
  await assert.rejects(P.start(dir, null, { allow: approval }), /line 5.*Bad/);
  assert.equal(running().length, 0);
});

test('a repo without an origin is one with its worktrees', async () => {
  const dir = checkout(DEV, null);
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...a]);
  git('add', '.'); git('commit', '-qm', 'a');
  const tree = path.join(TMP, 'tree');
  git('worktree', 'add', '-q', tree);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  const { run } = await one(tree);
  assert.deepEqual([run.approved, run.elsewhere.root], [true, dir]);
  assert.equal((await one(checkout(DEV, null))).run.approved, false);
  // Asked for together, a sandbox and this computer each get their own answer.
  const box = checkout(DEV, null), m = sandbox(box), alone = P.approvalId(box, 'sandbox', 'npm run dev');
  for (const cards of [[{ dir: box }, { dir: box, machine: m }], [{ dir: box, machine: m }, { dir: box }]]) {
    assert.equal((await P.view(cards)).find((p) => p.machine).run.approval, alone);
  }
});

test("whether the file is committed is asked without running anything the repo's git settings name", async () => {
  const dir = checkout(DEV, null);
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...a]);
  assert.equal((await P.look(dir, null)).changed, true);
  git('add', '.'); git('commit', '-qm', 'a');
  const mark = path.join(TMP, 'ran');
  const bad = path.join(TMP, 'bad.sh');
  fs.writeFileSync(bad, `#!/bin/sh\ntouch '${mark}'\ncat\n`, { mode: 0o755 });
  for (const [k, v] of [['core.fsmonitor', bad], ['filter.e.clean', bad], ['filter.e.smudge', bad], ['core.sshCommand', bad]]) execFileSync('git', ['-C', dir, 'config', k, v]);
  fs.writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '* filter=e\n');
  assert.deepEqual(await P.look(dir, null), { output: [], outputs: {}, changed: false });
  fs.writeFileSync(path.join(dir, '.kanbarn.yml'), DEV.replaceAll('\n', '\r\n'));
  assert.equal((await P.look(dir, null)).changed, false);
  fs.appendFileSync(path.join(dir, '.kanbarn.yml'), '# more\n');
  assert.equal((await P.look(dir, null)).changed, true);
  // The committed file itself missing, to be fetched from a server only the repo names.
  const blob = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD:.kanbarn.yml']).toString().trim();
  fs.rmSync(path.join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.url', 'ssh://x/y'], ['remote.origin.promisor', 'true']]) execFileSync('git', ['-C', dir, 'config', k, v]);
  await P.look(dir, null);
  assert.equal(fs.existsSync(mark), false);
});

test('the last output is shown, without its empty lines', async () => {
  const dir = checkout(DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  assert.deepEqual(await P.output(dir, null), ['one', 'two']);
});

test('a folder whose name only starts like the one a sandbox has is not in it', () => {
  const dir = checkout(DEV);
  fs.cpSync(dir, `${dir}-more`, { recursive: true });
  assert.equal(P.checkoutOf(`${dir}-more`, 'sbx-0123abcd', () => ({ dir })), null);
});

test('the command asks before it runs or replaces anything, and refuses a flag without its value', async () => {
  const bin = new URL('../bin/kanbarn.js', import.meta.url).pathname;
  const run = (...a) => { try { return execFileSync(process.execPath, [bin, 'project', ...a], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { return `failed: ${e.stderr}`; } };
  const a = checkout(DEV, 'git@github.com:me/cli.git'), b = checkout(DEV, 'git@github.com:me/cli.git');
  assert.match(run('start', '--dir', a), /failed: .*Allow this command/);
  const [p] = JSON.parse(run('cards', JSON.stringify([{ dir: a, machine: null }]), '--json'));
  assert.match(run('start', '--dir', a, '--allow', p.run.approval), /Running/);
  assert.match(run('start', '--dir', b), /failed: .*already running/);
  assert.match(run('start', '--dir', b, '--replace'), /Running/);
  assert.deepEqual(running().map((t) => t.cwd), [b]);
  for (const [word, want] of [['off', false], ['default', null]]) { run('set-card', 'vscode', word, '--dir', b); assert.equal((await one(b)).card?.vscode ?? null, want); }
  for (const bad of [['--dir'], [`--dir=${a}`], ['--dir', a, '--machine', '--json']]) assert.match(run('show', ...bad), /failed: .*its value/);
});

test("a worktree elsewhere of a folder a sandbox had can't borrow an approval either", async () => {
  const good = checkout(DEV, 'git@github.com:me/lent.git');
  await P.start(good, null, { allow: (await one(good)).run.approval });
  const main = checkout(DEV, 'git@github.com:me/lent.git');
  const git = (...a) => execFileSync('git', ['-C', main, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...a]);
  git('add', '.'); git('commit', '-qm', 'a');
  const tree = path.join(TMP, 'tree-elsewhere');
  git('worktree', 'add', '-q', tree);
  assert.equal((await one(tree)).run.approved, true);
  sandbox(main);
  const p = await one(tree);
  assert.deepEqual([p.run.approved, p.scope], [false, tree]);
});

test('a folder is remembered when its sandbox is removed', async () => {
  const dir = checkout(DEV, 'git@github.com:me/kept.git');
  sandbox(dir);
  await (await import('../lib/sandboxes.js')).remove('0123abcd');
  assert.equal(fs.readFileSync(path.join(HOME, 'sandboxes.json'), 'utf8'), '{}');
  assert.equal((await one(dir)).scope, dir);
});

test("a change keeps the file's permissions", () => {
  const dir = checkout(DEV), file = path.join(dir, '.kanbarn.yml');
  fs.chmodSync(file, 0o600);
  P.turn(dir, null, 'run', false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

// ---- what the second review found --------------------------------------------------------------------------------

const mode = (v) => fs.writeFileSync(`${HC}.mode`, v);
const gitIn = (dir) => (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...a], { stdio: 'pipe' });

test('an odd origin is no repo, and quickly', () => {
  const before = Date.now();
  for (const url of [`https://x/${'/'.repeat(12_000)}`, `x${'/'.repeat(900)}`, `a:${'/.git'.repeat(190)}/\n`, `${'a@'.repeat(450)}`, 'https://github.com/me/app\u0007']) P.repoKey(url, '/r');
  assert.ok(Date.now() - before < 200);
  assert.equal(P.repoKey(`https://x/${'y'.repeat(2_000)}`, '/r'), '/r');
  assert.equal(P.repoKey('https://github.com/me/app\nx', '/r'), '/r');
});

test("a worktree whose git folder a sandbox had can't be led to another repo's approval", async () => {
  const good = checkout(DEV, 'git@github.com:me/led.git');
  await P.start(good, null, { allow: (await one(good)).run.approval });
  for (const how of ['commondir', 'a link for the folder', 'a link for .git']) {
    const main = checkout(DEV, 'git@github.com:me/other.git');
    gitIn(main)('add', '.'); gitIn(main)('commit', '-qm', 'a');
    const tree = `${main}-tree`;
    gitIn(main)('worktree', 'add', '-q', tree);
    sandbox(main);
    const at = path.join(main, '.git', 'worktrees', path.basename(tree));
    if (how === 'commondir') fs.writeFileSync(path.join(at, 'commondir'), path.join(good, '.git'));
    else if (how === 'a link for the folder') { fs.rmSync(at, { recursive: true }); fs.symlinkSync(path.join(good, '.git'), at); }
    else { fs.rmSync(path.join(tree, '.git')); fs.symlinkSync(path.join(main, '.git', 'to'), path.join(tree, '.git')); fs.symlinkSync(path.join(good, '.git'), path.join(main, '.git', 'to')); }
    const p = await one(tree);
    assert.deepEqual([p.scope, p.run.approved], [tree, false], how);
  }
});

test("a checkout whose git folder can't be told, or with an unreadable list of sandbox folders, asks for itself", async () => {
  const good = checkout(DEV, 'git@github.com:me/told.git');
  await P.start(good, null, { allow: (await one(good)).run.approval });
  const odd = checkout(DEV, 'git@github.com:me/told.git');
  assert.equal((await one(odd)).run.approved, true);
  fs.writeFileSync(path.join(odd, '.git', 'commondir'), 'x'.repeat(5_000));
  assert.equal((await one(odd)).scope, odd);
  fs.writeFileSync(path.join(HOME, 'sandbox-folders'), '"/cut sho');
  const p = await one(good);
  assert.deepEqual([p.scope, p.run.approved, p.server.state], [good, false, 'running']);
});

test("a sandbox's folder is known after it's moved, and one broken line doesn't keep a sandbox", async () => {
  const dir = checkout(DEV, 'git@github.com:me/moved.git');
  sandbox(dir);
  fs.writeFileSync(path.join(HOME, 'sandbox-folders'), '"/cut sho');
  const { remove } = await import('../lib/sandboxes.js');
  await remove('0123abcd');
  assert.equal(fs.readFileSync(path.join(HOME, 'sandboxes.json'), 'utf8'), '{}');
  const lines = fs.readFileSync(path.join(HOME, 'sandbox-folders'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  fs.writeFileSync(path.join(HOME, 'sandbox-folders'), `${lines[1]}\n`);
  fs.utimesSync(dir, 1e9, 1e9); // which puts its creation time back as well
  fs.renameSync(dir, `${dir}-moved`);
  assert.equal((await one(`${dir}-moved`)).scope, `${dir}-moved`);
  // When its folder can't be noted the sandbox, and its key, still go.
  const next = checkout(DEV);
  sandbox(next);
  fs.rmSync(path.join(HOME, 'sandbox-folders'));
  fs.mkdirSync(path.join(HOME, 'sandbox-folders'));
  await assert.rejects(remove('0123abcd'), /couldn't be noted/);
  assert.equal(fs.readFileSync(path.join(HOME, 'sandboxes.json'), 'utf8'), '{}');
});

test('allowed in one sandbox, it is allowed in the repo\'s others', async () => {
  const a = checkout(DEV, 'git@github.com:me/both.git'), b = checkout(DEV, 'git@github.com:me/both.git');
  await P.start(a, sandbox(a), { allow: (await one(a, sandbox(a))).run.approval });
  assert.equal((await one(b, sandbox(b))).run.approved, true);
});

test('a deleted checkout its own server writes in again is still gone, and its server stoppable', async () => {
  const dir = checkout(DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  fs.rmSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'cache'), { recursive: true });
  for (const at of [dir, path.join(dir, 'src')]) { const p = await one(at); assert.deepEqual([p.gone, p.root, p.server.state], [true, dir, 'running']); }
  await P.stop(path.join(dir, 'src'), null);
  assert.equal(running().length, 0);
});

test("a deleted subfolder is still its checkout's, and a repo inside one that runs is its own", async () => {
  const dir = checkout(DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  fs.rmSync(path.join(dir, 'src'), { recursive: true });
  const p = await one(path.join(dir, 'src'));
  assert.deepEqual([p.gone, p.root, p.run.command], [undefined, dir, 'npm run dev']);
  fs.mkdirSync(path.join(dir, 'sub'));
  execFileSync('git', ['init', '-q', path.join(dir, 'sub')]);
  assert.deepEqual([(await one(path.join(dir, 'sub'))).root, (await one(path.join(dir, 'sub'))).server.state], [path.join(dir, 'sub'), 'stopped']);
});

test('a folder without git, with its server running, is not a deleted checkout', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'plain-'));
  fs.writeFileSync(path.join(dir, '.kanbarn.yml'), DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  const p = await one(dir);
  assert.deepEqual([p.gone, p.server.state, p.run.command], [undefined, 'running', 'npm run dev']);
});

test('a sandbox is given the folder the way it was typed', async () => {
  const dir = checkout(DEV), as = `${dir}-link`;
  fs.symlinkSync(dir, as);
  const m = sandbox(as);
  await P.start(path.join(as, 'src'), m, { allow: (await one(as, m)).run.approval });
  assert.equal(running()[0].cwd, as);
  assert.equal((await one(as, m)).server.state, 'running');
});

test('two checkouts started at the same moment: the later one gives way', async () => {
  const a = checkout(DEV, 'git@github.com:me/race.git'), b = checkout(DEV, 'git@github.com:me/race.git');
  const twin = { address: 't0', name: P.terminalName({ machine: null, root: a }), cwd: a, state: 'live' };
  const { run } = await one(b);
  mode(JSON.stringify({ ...twin, address: 't10' }));
  await P.start(b, null, { allow: run.approval });
  assert.deepEqual(running().map((t) => t.cwd), [a, b]);
  // Starting here ends every other one.
  const c = checkout(DEV, 'git@github.com:me/race.git');
  mode('');
  await P.start(c, null, { replace: true });
  assert.deepEqual(running().map((t) => t.cwd), [c]);
  fs.writeFileSync(HC, '[]');
  mode(JSON.stringify(twin));
  await assert.rejects(P.start(b, null, { allow: run.approval }), /already running in/);
  assert.deepEqual(running().map((t) => t.cwd), [a]);
});

test('a server started before its repo had an origin is found after', async () => {
  const a = checkout(DEV, null), b = checkout(DEV, 'git@github.com:me/late.git');
  await P.start(a, null, { allow: (await one(a)).run.approval });
  gitIn(a)('remote', 'add', 'origin', 'git@github.com:me/late.git');
  // In a run of its own, as the board's are: a repo is asked for once in each.
  const bin = new URL('../bin/kanbarn.js', import.meta.url).pathname;
  const [p] = JSON.parse(execFileSync(process.execPath, [bin, 'project', 'cards', JSON.stringify([{ dir: b }]), '--json'], { encoding: 'utf8' }));
  assert.equal(p.run.elsewhere?.root, a);
});

test("a sandbox that can't be reached is said, not called stopped", async () => {
  const dir = checkout(DEV), m = sandbox(dir);
  mode(`away ${m}`);
  const { server, run } = await one(dir, m);
  assert.equal(server.state, 'unknown');
  assert.match(server.why, /it is paused/);
  await assert.rejects(P.stop(dir, m), /it is paused/);
  await assert.rejects(P.start(dir, m, { allow: run.approval }), /it is paused/);
  assert.equal((await one(dir)).server.state, 'stopped');
});

test('what hc is told, in full', async () => {
  const dir = checkout(DEV), m = sandbox(dir);
  await P.start(dir, m, { allow: (await one(dir, m)).run.approval });
  const other = checkout(DEV);
  await P.start(other, null, { allow: (await one(other)).run.approval });
  const told = (at, machine) => ['--bg', '--json', '--no-parent', '--outlive-parent', '--no-notify', '--name', P.terminalName({ machine, root: at }), ...(machine ? ['--on', machine] : []), '--cwd', at];
  const [inBox, here] = running();
  assert.deepEqual([inBox.flags, inBox.argv], [told(dir, m), ['bash', '-lc', 'npm run dev']]);
  assert.deepEqual([here.flags, here.argv], [told(other, null), [os.userInfo().shell || process.env.SHELL || '/bin/sh', '-lc', 'npm run dev']]);
});

test('one that was killed is stopped, not ended, and only the last lines are shown', async () => {
  const dir = checkout(DEV);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  mode('long');
  assert.deepEqual([(await P.output(dir, null)).length, (await P.output(dir, null)).at(-1)], [12, 'l29']);
  fs.writeFileSync(HC, JSON.stringify(running().map((t) => ({ ...t, state: 'finished', reason: 'killed' }))));
  assert.equal((await one(dir)).server.state, 'stopped');
});

test("where a sandbox's links open", () => {
  for (const [url, host] of [['http://127.0.0.1:3000/', 'app-3000'], ['http://localhost/', 'app-80'], ['http://0.0.0.0:8/', 'app-8']]) {
    assert.equal(new URL(P.linkFor({ name: 'x', url }, { slug: 'app' }).url).hostname, `${host}.localhost`, url);
  }
});

test('the form is refused when the file has changed since', () => {
  const dir = checkout(DEV), was = { command: 'npm run dev', links: [{ name: 'Web', url: 'http://localhost:5173' }] };
  P.saveRun(dir, null, { command: 'a', links: was.links, was });
  assert.throws(() => P.saveRun(dir, null, { command: 'b', links: [], was }), /has changed since/);
  assert.throws(() => P.saveRun(dir, null, { command: 'b', links: [], was: null }), /has changed since/);
  P.saveRun(checkout(null), null, { command: 'b', links: [], was: null });
  assert.match(fs.readFileSync(path.join(dir, '.kanbarn.yml'), 'utf8'), /command: a\n/);
});

test('what it says to run next works from any folder', async () => {
  const bin = new URL('../bin/kanbarn.js', import.meta.url).pathname;
  const dir = `${checkout(DEV)} it's`;
  fs.renameSync(dir.slice(0, -5), dir);
  const said = execFileSync(process.execPath, [bin, 'project', 'show', '--dir', dir], { encoding: 'utf8' });
  const next = /kanbarn project (start .*--allow \w+)/.exec(said)[1];
  execFileSync('/bin/sh', ['-c', `"$0" "$1" project ${next}`, process.execPath, bin], { cwd: '/' });
  assert.deepEqual(running().map((t) => t.cwd), [dir]);
});

test("another repo inside a checkout is its own, also when the one around it, or the card's folder, is gone", async () => {
  const dir = checkout(DEV), sub = path.join(dir, 'sub');
  execFileSync('git', ['init', '-q', sub]);
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  assert.deepEqual([(await one(path.join(sub, 'x'))).root, (await one(path.join(sub, 'x'))).server.state], [sub, 'stopped']);
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  const p = await one(sub);
  assert.deepEqual([p.gone, p.root], [undefined, sub]);
  await P.stop(sub, null);
  assert.equal(running().length, 1);
});

test('a sandbox\'s folder is known before its container starts', async () => {
  const dir = checkout(DEV);
  await assert.rejects((await import('../lib/sandboxes.js')).create({ dir }), /docker run/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(TMP, 'at-run'), 'utf8')).dir, dir);
});

test("folders noted by an earlier Kanbarn count, and only those; links that go round, and others' terminals, don't hang or count", async () => {
  const good = checkout(DEV, 'git@github.com:me/noted.git'), had = checkout(DEV, 'git@github.com:me/noted.git');
  await P.start(good, null, { allow: (await one(good)).run.approval });
  fs.writeFileSync(path.join(HOME, 'sandbox-folders'), `${JSON.stringify(had)}\n`);
  assert.deepEqual([(await one(good)).run.approved, (await one(had)).run.approved], [true, false]);
  const round = checkout(DEV, 'git@github.com:me/noted.git');
  fs.rmSync(path.join(round, '.git'), { recursive: true });
  fs.symlinkSync('a', path.join(round, '.git')); fs.symlinkSync('.git', path.join(round, 'a'));
  assert.equal((await one(round)).scope ?? round, round);
  fs.writeFileSync(HC, JSON.stringify([{ address: 't1', name: 'kbdev-../x', cwd: good, state: 'live' }]));
  assert.equal((await one(had)).run.elsewhere, null);
});

// ---- the other commands ---------------------------------------------------------------------------------------

const ACTS = `actions:
  Release:
    command: npm run release
    confirm: Uploads it
    sandbox: false
  Run tests:
    command: npm test
`;
const act = async (dir, name, machine) => (await one(dir, machine)).actions.list.find((a) => a.name === name);
const endWith = (more) => fs.writeFileSync(HC, JSON.stringify(JSON.parse(fs.readFileSync(HC, 'utf8')).map((t) => (t.name.startsWith('kbact-') ? { ...t, state: 'finished', ...more } : t))));

test('a command runs only once allowed and confirmed, and not changed since', async () => {
  const dir = checkout(ACTS);
  const a = await act(dir, 'Release');
  assert.deepEqual([a.state, a.approved, a.confirm], ['idle', false, 'Uploads it']);
  await assert.rejects(P.runAction(dir, null, 'Release', { confirmed: true }), /Allow this command/);
  await assert.rejects(P.runAction(dir, null, 'Release', { allow: a.approval }), /Confirm it first: Uploads it/);
  assert.equal((await act(dir, 'Release')).approved, false); // a refused one allows nothing
  fs.writeFileSync(path.join(dir, '.kanbarn.yml'), ACTS.replace('npm run release', 'rm -rf x'));
  await assert.rejects(P.runAction(dir, null, 'Release', { allow: a.approval, confirmed: true }), /changed/);
  fs.writeFileSync(path.join(dir, '.kanbarn.yml'), ACTS);
  assert.equal(running().length, 0);
  await P.runAction(dir, null, 'Release', { allow: a.approval, confirmed: true });
  assert.deepEqual([running()[0].cwd, running()[0].argv.at(-1)], [dir, 'npm run release']);
  for (const f of ['--bg', '--outlive-parent', '--no-notify']) assert.ok(running()[0].flags.includes(f), f);
  assert.equal((await act(dir, 'Run tests')).approved, false);
  await assert.rejects(P.runAction(dir, null, 'Nope'), /no command called Nope/);
});

test('a command runs beside the dev server and others, but never twice', async () => {
  const dir = checkout(DEV + ACTS, 'git@github.com:me/beside.git');
  const other = checkout(DEV + ACTS, 'git@github.com:me/beside.git');
  await P.start(dir, null, { allow: (await one(dir)).run.approval });
  const tests = await act(dir, 'Run tests');
  const { watch } = await P.runAction(dir, null, 'Run tests', { allow: tests.approval });
  await assert.rejects(P.runAction(dir, null, 'Run tests'), /already running/);
  assert.equal(running().length, 2);
  assert.equal((await one(dir)).server.state, 'running');
  // Another checkout has its own, and what runs in this one doesn't count as its dev server.
  assert.equal((await act(other, 'Run tests')).state, 'idle');
  await P.stop(dir, null);
  assert.equal((await one(other)).run.elsewhere, null);
  await P.runAction(other, null, 'Run tests');
  assert.equal(running().length, 2);
  assert.deepEqual(await P.watched([watch, 'kbdev-0000000000000000', 'x']), { [watch]: { state: 'running', exit: null } });
});

test('how a command ended shows until it runs again', async () => {
  const dir = checkout(ACTS);
  const { watch } = await P.runAction(dir, null, 'Run tests', { allow: (await act(dir, 'Run tests')).approval });
  endWith({ reason: 'exited', exit_code: 3 });
  const a = await act(dir, 'Run tests');
  assert.deepEqual([a.state, a.exit], ['failed', 3]);
  assert.deepEqual((await P.watched([watch]))[watch], { state: 'failed', exit: 3 });
  assert.deepEqual((await P.look(dir, null)).outputs, { 'Run tests': { lines: ['one', 'two'], ended: 1234 } });
  endWith({ reason: 'exited', exit_code: 0 });
  assert.equal((await act(dir, 'Run tests')).state, 'done');
  endWith({ reason: 'signal', exit_code: undefined, signal: 9 });
  assert.equal((await act(dir, 'Run tests')).state, 'failed');
  await P.runAction(dir, null, 'Run tests');
  assert.deepEqual([(await act(dir, 'Run tests')).state, running().length], ['running', 1]);
  fs.rmSync(HC);
  assert.deepEqual((await P.watched([watch]))[watch], { state: 'gone' });
});

test('stopping a command is one Ctrl+C, and killing it is only for when asked', async () => {
  const dir = checkout(ACTS);
  await P.runAction(dir, null, 'Run tests', { allow: (await act(dir, 'Run tests')).approval });
  fs.writeFileSync(`${HC}.mode`, 'no keys');
  await assert.rejects(P.stopAction(dir, null, 'Run tests'), /Couldn't stop it/);
  fs.rmSync(`${HC}.mode`);
  assert.equal((await act(dir, 'Run tests')).state, 'running');
  await P.stopAction(dir, null, 'Run tests');
  await P.stopAction(dir, null, 'Run tests');
  assert.deepEqual([running()[0].keys, (await act(dir, 'Run tests')).state], [['ctrl+c'], 'stopping']);
  await assert.rejects(P.runAction(dir, null, 'Run tests'), /already running/);
  endWith({ reason: 'exited', exit_code: 1 }); // it cleaned up and said 1
  assert.equal((await act(dir, 'Run tests')).state, 'stopped');
  await P.runAction(dir, null, 'Run tests');
  assert.equal((await act(dir, 'Run tests')).state, 'running');
  await P.stopAction(dir, null, 'Run tests', { force: true });
  assert.deepEqual([running().length, (await act(dir, 'Run tests')).state], [0, 'stopped']);
});

test('a command that runs stays stoppable when the file no longer has it, or went bad', async () => {
  const dir = checkout(ACTS);
  await P.runAction(dir, null, 'Run tests', { allow: (await act(dir, 'Run tests')).approval });
  for (const yml of ['card:\n  pr: true\n', 'actions: [', 'actions: 1\n', null]) {
    if (yml) fs.writeFileSync(path.join(dir, '.kanbarn.yml'), yml); else fs.rmSync(path.join(dir, '.kanbarn.yml'));
    const a = await act(dir, 'Run tests');
    assert.deepEqual([a.gone, a.state, a.command], [true, 'running', 'npm test'], yml);
  }
  await assert.rejects(P.runAction(dir, null, 'Run tests'), /no command called/);
  await P.stopAction(dir, null, 'Run tests', { force: true });
  assert.equal((await one(dir)).actions, null);
});

test("a command that's only for this computer isn't run in a sandbox, and others run inside", async () => {
  const dir = checkout(ACTS);
  const m = sandbox(dir);
  const release = await act(dir, 'Release', m);
  assert.equal(release.here, false);
  await assert.rejects(P.runAction(dir, m, 'Release', { allow: release.approval, confirmed: true }), /only runs on this computer/);
  await P.runAction(dir, m, 'Run tests', { allow: (await act(dir, 'Run tests', m)).approval });
  const [t] = running();
  assert.deepEqual([t.flags[t.flags.indexOf('--on') + 1], t.argv], [m, ['bash', '-lc', 'npm test']]);
  assert.deepEqual([(await act(dir, 'Run tests')).approved, (await act(dir, 'Run tests')).state], [false, 'idle']);
  fs.writeFileSync(`${HC}.mode`, `away ${m}`);
  assert.equal((await act(dir, 'Run tests', m)).state, 'unknown');
  assert.deepEqual(Object.values(await P.watched([t.name])), [{ state: 'unknown' }]);
  await assert.rejects(P.stopAction(dir, m, 'Run tests'), /Couldn't reach/);
});

test('a command is saved from the form unless the file changed meanwhile', async () => {
  const dir = checkout(ACTS);
  const was = { name: 'Run tests', command: 'npm test', confirm: null, sandbox: true };
  P.saveAction(dir, null, { was, ...was, command: 'npm t' });
  assert.equal((await act(dir, 'Run tests')).command, 'npm t');
  assert.throws(() => P.saveAction(dir, null, { was, ...was, command: 'npm run t' }), /has changed since/);
  P.saveAction(dir, null, { name: 'Lint', command: 'npm run lint' });
  P.dropAction(dir, null, 'Run tests');
  assert.deepEqual((await one(dir)).actions.list.map((a) => a.name), ['Release', 'Lint']);
});

test('what it says to run a command with works as it is', async () => {
  const dir = checkout(ACTS);
  const cli = (...a) => execFileSync(process.execPath, [path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../bin/kanbarn.js'), 'project', ...a], { encoding: 'utf8', env: process.env });
  const line = cli('show', '--dir', dir).split('\n').find((l) => l.includes('project run Release'));
  execFileSync('sh', ['-c', line.replace(/.*: kanbarn/, `"${process.execPath}" "${path.resolve('bin/kanbarn.js')}"`)], { env: process.env });
  assert.equal((await act(dir, 'Release')).state, 'running');
  assert.match(cli('halt', 'Release', '--dir', dir), /cleaning up/);
  assert.match(cli('output', 'Release', '--dir', dir), /one\ntwo/);
});
