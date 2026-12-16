// `kanbarn fix`, on a copy of the checkout with its own Herdr folder and stand-ins for hc and npm on the PATH.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const skip = process.platform === 'win32' && 'the stand-ins are shell scripts';
const PORT = 20_000 + (process.pid % 20_000);

function setup(t, { npm = 'exit 0', serves = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-fix-')));
  const p = (...a) => path.join(dir, ...a);
  for (const d of ['bin', 'app', 'home']) fs.mkdirSync(p(d));
  for (const f of ['install.sh', 'layouts', 'mods', 'server/lib', 'server/bin', 'server/package.json']) fs.cpSync(path.join(REPO, f), p('repo', f), { recursive: true });
  fs.symlinkSync(path.join(REPO, 'server', 'node_modules'), p('repo', 'server', 'node_modules'));
  const script = (name, body) => fs.writeFileSync(p('bin', name), `#!/bin/sh\necho "${name} $*" >> "${p('log')}"\n${body}\n`, { mode: 0o755 });
  script('npm', npm);
  // One terminal, kept as its process id; `run` starts the real server.
  script('hc', `pid="${p('pid')}"
case "$1" in
  get) [ -f "$pid" ] || exit 1; echo '{"state":"live"}' ;;
  kill) kill "$(cat "$pid")" ;;
  rm) rm -f "$pid" ;;
  run) ${serves ? `cd "${p('repo', 'server')}" && { node bin/kanbarn.js serve >/dev/null 2>&1 & echo $! > "$pid"; }` : 'echo "no room" >&2; exit 1'} ;;
esac`);
  const env = { ...process.env, PATH: `${p('bin')}${path.delimiter}${process.env.PATH}`, HERDR_APP_HOME: p('app'), KANBARN_HOME: p('home'), KANBARN_PORT: String(PORT) };
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [p('repo', 'server', 'bin', 'kanbarn.js'), ...args], { env }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
  });
  t.after(() => {
    try { process.kill(Number(fs.readFileSync(p('pid'), 'utf8'))); } catch { /* not running */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const check = async (id) => JSON.parse((await run('doctor', '--quick', '--json')).stdout).find((c) => c.id === id);
  return { p, run, check, log: () => { try { return fs.readFileSync(p('log'), 'utf8'); } catch { return ''; } } };
}

test('installs the board, and the doctor says so', { skip }, async (t) => {
  const k = setup(t);
  assert.equal((await k.check('installed')).repair, 'install');
  assert.equal((await k.run('fix', 'install')).code, 0);
  assert.equal((await k.check('up-to-date')).level, 'ok');
  fs.appendFileSync(k.p('repo', 'mods', 'kanbarn', 'main.js'), '\n// edited\n');
  const stale = await k.check('up-to-date');
  assert.deepEqual([stale.level, stale.repair], ['warn', 'install']);
});

test('restarts a server whose code has changed', { skip }, async (t) => {
  const k = setup(t);
  assert.equal((await k.run('fix', 'server')).code, 0);
  const first = fs.readFileSync(k.p('pid'), 'utf8');
  assert.equal((await k.check('server')).level, 'ok');
  fs.appendFileSync(k.p('repo', 'server', 'lib', 'cron.js'), '\n// edited\n');
  assert.equal((await k.check('server')).repair, 'server');
  assert.equal((await k.run('fix', 'server')).code, 0);
  assert.notEqual(fs.readFileSync(k.p('pid'), 'utf8'), first);
  assert.equal((await k.check('server')).level, 'ok');
});

test('in the background: installs before restarting, and refuses a second one meanwhile', { skip }, async (t) => {
  const k = setup(t, { npm: 'sleep 2' });
  const started = JSON.parse((await k.run('fix', 'server', 'install', '--bg', '--json')).stdout);
  assert.deepEqual([started.state, started.names], ['running', ['install', 'server']]);
  assert.match((await k.run('fix', 'install', '--bg')).stderr, /already running/);
  let s;
  for (let i = 0; i < 60; i++) {
    s = JSON.parse((await k.run('fix', 'status', '--json')).stdout);
    if (s.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(s.state, 'done', s.error);
  assert.ok(k.log().indexOf('npm install') < k.log().indexOf('hc run'));
});

test('a failed installer says why and leaves the server alone', { skip }, async (t) => {
  const k = setup(t, { npm: 'echo "npm is offline" >&2; exit 1' });
  const r = await k.run('fix', 'install', 'server');
  assert.equal(r.code, 1);
  const s = JSON.parse((await k.run('fix', 'status', '--json')).stdout);
  assert.deepEqual([s.state, s.names], ['failed', ['install']]);
  assert.match(s.error, /npm is offline/);
  assert.doesNotMatch(k.log(), /^hc /m);
});

test("a server that can't start says why", { skip }, async (t) => {
  const r = await setup(t, { serves: false }).run('fix', 'server');
  assert.match(r.stderr, /didn't come back: no room/);
});

// The copy as a clone on main, with the repo it came from one commit ahead of it.
function behind(k, change) {
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const [repo, theirs] = [k.p('repo'), k.p('theirs')];
  git(k.p(), 'init', '-q', '-b', 'main', 'repo');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'Start');
  git(k.p(), 'clone', '-q', 'repo', 'theirs');
  git(repo, 'remote', 'add', 'origin', theirs);
  change(path.join(theirs, 'server', 'lib'), path.join(theirs, 'mods', 'kanbarn'));
  git(theirs, 'commit', '-qam', 'Better cards');
  return { git: (...a) => git(repo, ...a), updates: async () => JSON.parse((await k.run('doctor', '--json')).stdout).find((c) => c.id === 'updates') };
}

test('an update is announced, then fetched, installed and put in use', { skip }, async (t) => {
  const k = setup(t);
  await k.run('fix', 'install', 'server');
  const first = fs.readFileSync(k.p('pid'), 'utf8');
  const r = behind(k, (lib, mod) => { for (const f of [path.join(lib, 'cron.js'), path.join(mod, 'main.js')]) fs.appendFileSync(f, '\n// newer\n'); });
  const c = await r.updates();
  assert.deepEqual([c.level, c.repair, c.news], ['warn', 'update', ['Better cards']]);
  assert.equal((await k.check('updates')).level, 'warn'); // a quick look still knows
  const fixed = await k.run('fix', 'update');
  assert.equal(fixed.code, 0, fixed.stderr);
  for (const id of ['updates', 'up-to-date', 'server']) assert.equal((await k.check(id)).level, 'ok', id);
  assert.match(fs.readFileSync(k.p('app', 'mods', 'kanbarn', 'main.js'), 'utf8'), /newer/);
  assert.notEqual(fs.readFileSync(k.p('pid'), 'utf8'), first);
});

test("an update that doesn't touch the server leaves it running", { skip }, async (t) => {
  const k = setup(t);
  await k.run('fix', 'install', 'server');
  const first = fs.readFileSync(k.p('pid'), 'utf8');
  behind(k, (_lib, mod) => fs.appendFileSync(path.join(mod, 'main.js'), '\n// newer\n'));
  assert.equal((await k.run('fix', 'update')).code, 0);
  assert.equal(fs.readFileSync(k.p('pid'), 'utf8'), first);
});

test("an update never touches someone's own work", { skip }, async (t) => {
  const k = setup(t);
  const r = behind(k, (lib) => fs.appendFileSync(path.join(lib, 'cron.js'), '\n// newer\n'));
  const start = r.git('rev-parse', 'HEAD');
  const refused = async (why) => {
    assert.match((await k.run('fix', 'update')).stderr, why);
    assert.doesNotMatch(k.log(), /^(npm|hc (run|kill))/m);
  };
  fs.appendFileSync(k.p('repo', 'server', 'lib', 'cron.js'), '\n// mine\n');
  await refused(/local changes[^]*cron\.js/);
  assert.match(fs.readFileSync(k.p('repo', 'server', 'lib', 'cron.js'), 'utf8'), /mine/);
  r.git('commit', '-qam', 'Mine');
  assert.equal((await r.updates()).repair, undefined);
  await refused(/commits of its own/);
  r.git('switch', '-qc', 'feature', start);
  assert.deepEqual([(await r.updates()).level, (await r.updates()).repair], ['off', undefined]);
  await refused(/on feature/);
});

test("without the network, or without git, it's no problem to fix", { skip }, async (t) => {
  const k = setup(t);
  assert.equal((await k.check('updates')).level, 'off');
  const r = behind(k, (lib) => fs.appendFileSync(path.join(lib, 'cron.js'), '\n// newer\n'));
  r.git('fetch', '-q', 'origin');
  r.git('merge', '-q', '--ff-only', 'origin/main');
  fs.renameSync(k.p('theirs'), k.p('gone'));
  const c = await r.updates();
  assert.equal(c.level, 'ok');
  assert.match(c.detail, /couldn't look/);
  assert.match((await k.run('fix', 'update')).stderr, /Couldn't get the update/);
});

test('only the named repairs', { skip }, async (t) => {
  const k = setup(t);
  for (const args of [[], ['rm -rf /'], ['install', 'constructor']]) assert.match((await k.run('fix', ...args)).stderr, /Say what to fix/);
  assert.equal(k.log(), '');
});

test('a fix whose process died counts as failed', { skip }, async (t) => {
  const k = setup(t);
  fs.writeFileSync(k.p('home', 'fix.json'), JSON.stringify({ state: 'running', names: ['install'], pid: 2 ** 30, at: Date.now() - 60_000 }));
  assert.equal(JSON.parse((await k.run('fix', 'status', '--json')).stdout).state, 'failed');
});
