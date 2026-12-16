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
if (cmd === 'ls') console.log(JSON.stringify({ terminals: list }));
if (cmd === 'read') console.log(['one', '', 'two  '].join(String.fromCharCode(10)));
if (cmd === 'run') {
  if (mode === 'race') { save([...list, { address: 't9', name: flag('--name'), cwd: flag('--cwd'), state: 'live' }]); process.exit(1); }
  const on = flag('--on');
  const t = { address: (on ? on + '/' : '') + 't' + (list.length + 1), name: flag('--name'), cwd: flag('--cwd'), state: 'live', argv: a.slice(a.indexOf('--') + 1) };
  save([...list, t]);
  console.log(JSON.stringify(t));
}
if (cmd === 'kill') save(list.map((t) => (t.address === a[0] ? { ...t, state: 'finished', reason: 'killed' } : t)));
if (cmd === 'rm') save(list.filter((t) => t.address !== a[0]));
`, { mode: 0o755 });

fs.writeFileSync(path.join(TMP, 'bin', 'docker'), '#!/bin/sh\n', { mode: 0o755 });

const P = await import('../lib/project.js');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const HOME = path.join(TMP, 'home');
test.beforeEach(() => { for (const f of [HC, ...['approvals', 'servers', 'sandboxes.json', 'sandbox-folders'].map((n) => path.join(HOME, n))]) fs.rmSync(f, { recursive: true, force: true }); });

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
  assert.deepEqual(await P.look(dir, null), { output: [], changed: false });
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
