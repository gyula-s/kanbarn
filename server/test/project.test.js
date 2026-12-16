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
if (cmd === 'ls') console.log(JSON.stringify({ terminals: list }));
if (cmd === 'run') {
  const on = flag('--on');
  const t = { address: (on ? on + '/' : '') + 't' + (list.length + 1), name: flag('--name'), cwd: flag('--cwd'), state: 'live', argv: a.slice(a.indexOf('--') + 1) };
  save([...list, t]);
  console.log(JSON.stringify(t));
}
if (cmd === 'kill') save(list.map((t) => (t.address === a[0] ? { ...t, state: 'finished', reason: 'killed' } : t)));
if (cmd === 'rm') save(list.filter((t) => t.address !== a[0]));
`, { mode: 0o755 });

const P = await import('../lib/project.js');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
test.beforeEach(() => { for (const f of [HC, path.join(TMP, 'home', 'approvals.json')]) fs.rmSync(f, { force: true }); });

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
  assert.deepEqual(['host', 'sandbox'].map((w) => P.isApproved('r', w, 'x', inSandbox)), [false, true]);
  assert.deepEqual(['host', 'sandbox'].map((w) => P.isApproved('r', w, 'x', onHost)), [true, true]);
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
  assert.match((await one(dir)).error.message, /plain file/);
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
