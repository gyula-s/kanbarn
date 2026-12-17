// Sandboxes: one container each, from the sandbox image, with only its project folder mounted. Each is added
// to herdr-core as a machine reached through `docker exec`, so Herdr runs its terminals inside it, and each
// asks the broker for sign-ins with its own key. Records live in sandboxes.json; the server reads them on
// every request, so removing one revokes its key at once.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as aws from './aws.js';
import { ensureImage } from './image.js';
import * as router from './router.js';
import { BROKER_HOME, BROKER_URL, DATA_DIR, RUN_DIR, childEnv, sandboxKey } from './paths.js';

const FILE = path.join(DATA_DIR, 'sandboxes.json');
// Shared by every sandbox, so Claude's settings, plugins and herdr-core's own install persist.
const HOME_VOLUME = 'kanbarn-home';
// herdr-core's state holds its identity, so each sandbox gets its own (an unnamed volume, gone with it):
// shared, every sandbox after the first would answer as a copy of the first and hc would refuse it.
const HC_STATE = '/home/node/.local/state/herdr-core';
// Optional skills and tools for every sandbox, mounted read-only: a Claude plugin in plugin/, and for Codex the same
// rewritten in codex/ with codex.config.toml. A link to a folder elsewhere works too.
const SHARED_DIR = path.join(DATA_DIR, 'claude-shared');
const SHARED_IN_CONTAINER = '/opt/kanbarn-shared';
// herdr-core starts terminals with a clean environment, so the settings below also go into a shell file mounted
// read-only here, which sessions and login shells read (docker/kanbarn-env.sh): the sandbox can't change it.
const SESSION_ENV = '/etc/kanbarn/session.sh';
const ID = /^[0-9a-f]{8}$/;
const AGENTS = ['claude', 'codex'];

export const containerName = (id) => `kanbarn-${id}`;
export const machineName = (id) => `sbx-${id}`;

// The sandbox's name on the network, and in its browser address: the folder's name, made DNS-safe, unless another
// sandbox has it. Short enough that "<slug>-<port>" fits in one DNS label (63).
function pickSlug(folder, id, records) {
  const base = path.basename(folder).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  const name = !base || base.startsWith('kanbarn') ? `sandbox-${id}` : base;
  const taken = new Set(Object.values(records).map((r) => r.slug));
  return taken.has(name) ? `${name}-${id}` : name;
}

// What the assistant inside is told, so it starts servers the browser can reach and gives the right address.
const sessionNote = (slug) => `This sandbox's servers can be opened in the user's browser at ${router.urlPattern(slug)}`
  + ' (for example a dev server on 5173 is at ' + router.urlPattern(slug).replace('<port>', '5173') + ').'
  + ' Bind servers to 0.0.0.0, not localhost (for Vite: --host 0.0.0.0), or they cannot be reached from outside.'
  + ' Give the user that address rather than localhost, which on their computer is not this sandbox.';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function cmd(file, args, { timeout = 30_000, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(file, args, { env: childEnv, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout).trim(), stderr: String(stderr || err?.message || '').trim() }));
    if (input != null) child.stdin.end(input);
  });
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function save(records) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

export const get = (id) => (ID.test(id) ? load()[id] ?? null : null);

// Paths compared after resolving symlinks, so a link can't smuggle a folder past the check.
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const within = (child, parent) => child === parent || child.startsWith(parent + path.sep);

// The folder is the sandbox's whole view of this machine, so it must not hold any broker's sign-ins.
function checkDir(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw fail('Give the folder as an absolute path');
  let stat;
  try { stat = fs.statSync(dir); } catch { throw fail(`No such folder: ${dir}`); }
  if (!stat.isDirectory()) throw fail(`Not a folder: ${dir}`);
  const d = real(dir);
  const home = real(os.homedir());
  if (within(home, d)) throw fail('Refusing to mount your home folder, or a folder above it');
  // Settings and sign-ins live in the home folder's hidden folders (~/.ssh, ~/.config, ~/.aws, …).
  if (within(d, home) && path.relative(home, d).startsWith('.')) throw fail(`Refusing to mount ${dir}: hidden folders in your home hold settings and sign-ins`);
  for (const secret of [DATA_DIR, BROKER_HOME].map(real)) {
    if (within(secret, d) || within(d, secret)) throw fail(`Refusing to mount ${dir}: it holds a broker's sign-ins`);
  }
  return d;
}

// Every folder a sandbox was ever given, kept after the sandbox is gone: what it wrote there stays, git settings included.
const SHARED_FOLDERS = path.join(DATA_DIR, 'sandbox-folders');
const ownName = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

// One line each: {dir, ino}, the second to know it by when it's been moved. (Not its creation time: a sandbox can change it.) Throws when it can't be read.
const sharedFolders = () => {
  try { return fs.readFileSync(SHARED_FOLDERS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((l) => (typeof l === 'string' ? { dir: l } : l)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
};
const inoOf = (p) => fs.statSync(p, { throwIfNoEntry: false })?.ino;
function rememberFolder(dir) {
  const line = JSON.stringify({ dir, ino: inoOf(dir) });
  try { if (sharedFolders().some((l) => JSON.stringify(l) === line)) return; } catch { /* added all the same */ }
  fs.appendFileSync(SHARED_FOLDERS, `\n${line}\n`, { mode: 0o600 }); // on its own line, even after one cut short
}

/** Whether a sandbox can write in any of these places, or ever could. Each is taken as it is, with no link followed. */
export function sharedWith(places) {
  const folders = [...sharedFolders(), ...Object.values(load())].map(({ dir, ino }) => ({ dir: ownName(dir), ino }));
  return places.some((p) => {
    const ino = inoOf(p);
    return folders.some((f) => within(p, f.dir) || (f.ino && f.ino === ino));
  });
}

/** The command a sandbox's assistant starts with. */
export const argvOf = ({ agent, shared }) => ['kanbarn-run', ...(agent === 'codex'
  ? ['codex', '--no-alt-screen']
  : ['claude', ...(shared ?? fs.existsSync(SHARED_DIR) ? ['--plugin-dir', `${SHARED_IN_CONTAINER}/plugin`] : [])])];

export async function sandboxEnv(id, record) {
  return {
    TERM: 'xterm-256color',
    // Also in the image, but sessions start without the image's environment: the CLIs can't update in here.
    DISABLE_AUTOUPDATER: '1',
    KANBARN_BROKER_URL: BROKER_URL,
    KANBARN_SESSION: id,
    KANBARN_BROKER_KEY: sandboxKey(id),
    KANBARN_AGENT: record.agent,
    KANBARN_SLUG: record.slug,
    KANBARN_PREVIEW_URL: router.urlPattern(record.slug),
    KANBARN_SESSION_NOTE: sessionNote(record.slug),
    ...(record.agent === 'codex' && { CODEX_HOME: `/home/node/.codex-sandboxes/${id}` }),
    ...(record.awsProfile && await awsEnv(record.awsProfile)),
  };
}

// For a session's shell: each setting unless the session already has its own, and not TERM, which is the
// terminal's. Values are single-quoted, so nothing in them runs.
export function sessionScript(env) {
  const lines = Object.entries(env).filter(([k]) => k !== 'TERM').map(([k, v]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`Not a variable name: ${k}`);
    return `[ -n "\${${k}+x}" ] || export ${k}='${String(v).replaceAll("'", "'\\''")}'`;
  });
  return `# This sandbox's settings, written by Kanbarn's server.\n${lines.join('\n')}\n`;
}

// The env file for `docker run`, and the same as a shell file for sessions. The shell file is readable by others
// (inside the container, the session's user isn't this one), but RUN_DIR isn't, so only the container sees it.
async function writeEnvFiles(id, record) {
  fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(RUN_DIR, 0o700); // also when it was made earlier, or by someone else's rules
  const env = await sandboxEnv(id, record);
  const envFile = path.join(RUN_DIR, `${id}.env`);
  const shellFile = path.join(RUN_DIR, `${id}.sh`);
  fs.writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  fs.writeFileSync(shellFile, sessionScript(env), { mode: 0o644 });
  fs.chmodSync(shellFile, 0o644);
  return { envFile, shellFile };
}

// Points the AWS CLI and SDKs at a config whose credential_process asks the broker.
async function awsEnv(profile) {
  const region = await aws.region(profile);
  return {
    AWS_CONFIG_FILE: '/usr/local/share/kanbarn/aws-config',
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    ...(region && { AWS_REGION: region, AWS_DEFAULT_REGION: region }),
  };
}

// The entrypoint syncs the sign-ins and then execs `sleep`, so a running sleep means it's ready.
async function waitReady(container) {
  for (let i = 0; i < 60; i++) {
    if ((await cmd('docker', ['exec', container, 'pgrep', '-x', 'sleep'], { timeout: 10_000 })).ok) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw fail('The sandbox started but its setup never finished', 500);
}

export async function create({ dir, agent = 'claude', awsProfile = null }) {
  const folder = checkDir(dir);
  if (!AGENTS.includes(agent)) throw fail(`Unknown assistant: ${agent}`);
  if (awsProfile && !(await aws.checkProfile(awsProfile))) throw fail(`No AWS profile called ${awsProfile} on this machine`);
  const image = await ensureImage({ verbose: true });
  const id = crypto.randomBytes(4).toString('hex');
  const records = load();
  const slug = pickSlug(folder, id, records);
  const record = { id, slug, dir: folder, agent, awsProfile: awsProfile || null, shared: fs.existsSync(SHARED_DIR), createdAt: new Date().toISOString() };
  rememberFolder(folder); // first, so there's never a sandbox whose folder isn't known
  // Saved before the container starts: its entrypoint asks the broker straight away.
  save({ ...records, [id]: record });
  const container = containerName(id);
  const machine = machineName(id);
  try {
    const { envFile, shellFile } = await writeEnvFiles(id, record);
    const shared = record.shared ? real(SHARED_DIR) : null;
    await router.ensureNetwork();
    const run = await cmd('docker', [
      'run', '-d', '--init', '--name', container, '--label', 'kanbarn=sandbox',
      '--network', router.NETWORK, '--network-alias', slug,
      '--add-host=host.docker.internal:host-gateway', '--env-file', envFile,
      '-v', `${HOME_VOLUME}:/home/node`, '-v', HC_STATE, '-v', `${shellFile}:${SESSION_ENV}:ro`,
      ...(shared ? ['-v', `${shared}:${SHARED_IN_CONTAINER}:ro`] : []),
      '-v', `${folder}:${folder}`, '-w', folder,
      image, 'sleep', 'infinity',
    ], { timeout: 60_000 });
    if (!run.ok) throw fail(`docker run: ${run.stderr}`, 500);
    const routing = router.ensureRouter().catch((err) => `The sandbox router didn't start: ${err.message}`);
    await waitReady(container);
    const add = await cmd('hc', ['machine', 'add', '--via', `docker exec -i ${container} sh -c`, '--name', machine, '--install', '--json'], { timeout: 5 * 60_000 });
    if (!add.ok) throw fail(`hc machine add: ${add.stderr || add.stdout}`, 500);
    // kanbarn-run takes the broker's latest sign-ins first, so one made after the sandbox started still counts.
    const argv = argvOf(record);
    const warning = await routing;
    return { ...record, container, machine, argv, url: router.urlPattern(slug), ...(warning && { warning }) };
  } catch (err) {
    await remove(id).catch(() => {});
    throw err;
  }
}

// Forgets the machine, removes the container (ending everything in it) and revokes the key.
export async function remove(id) {
  if (!ID.test(id)) throw fail('Not a sandbox id');
  await cmd('hc', ['machine', 'rm', machineName(id)], { timeout: 30_000 });
  await cmd('docker', ['rm', '-f', '-v', containerName(id)], { timeout: 60_000 });
  for (const ext of ['env', 'sh']) fs.rmSync(path.join(RUN_DIR, `${id}.${ext}`), { force: true });
  const records = load();
  const existed = id in records;
  // One made before these were kept. Failing that mustn't leave its key valid, so it's said after.
  let unkept = null;
  try { if (existed) rememberFolder(records[id].dir); } catch (e) { unkept = e; }
  delete records[id];
  save(records);
  if (!existed) throw fail(`No sandbox ${id}`, 404);
  if (unkept) throw fail(`The sandbox is gone, but its folder couldn't be noted: ${unkept.message}`, 500);
}

export async function list() {
  const records = Object.values(load());
  const ps = await cmd('docker', ['ps', '-a', '--filter', 'label=kanbarn=sandbox', '--format', '{{.Names}}\t{{.State}}'], { timeout: 15_000 });
  const states = new Map(ps.ok ? ps.stdout.split('\n').filter(Boolean).map((l) => l.split('\t')) : []);
  return records.map((r) => ({
    ...r, container: containerName(r.id), machine: machineName(r.id), state: states.get(containerName(r.id)) ?? 'gone',
    ...(r.slug && { url: router.urlPattern(r.slug) }),
  }));
}

// Starts the router, and puts sandboxes made before it on its network under a name, running ones at once. Returns
// why the router isn't up, or null.
export async function ensureRouting() {
  const warning = await router.ensureRouter();
  const records = load();
  for (const r of Object.values(records)) {
    if (r.slug) continue;
    r.slug = pickSlug(r.dir, r.id, records);
    if (!(await router.connect(containerName(r.id), r.slug))) delete r.slug;
  }
  // Merged into the latest records, so one created or removed meanwhile isn't undone.
  const now = load();
  for (const r of Object.values(records)) if (r.slug && now[r.id] && !now[r.id].slug) now[r.id].slug = r.slug;
  save(now);
  return warning;
}
