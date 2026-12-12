// The broker's sign-ins (`claude`, `gh`, `codex`) run in throwaway containers with the broker's
// home mounted: they write plain files there, never the host's Keychain or the host's own logins.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { ensureImage } from './image.js';
import { BROKER_HOME } from './paths.js';

export { BROKER_HOME };

async function dockerArgs(name, entrypoint, args) {
  const image = await ensureImage({ verbose: true });
  fs.mkdirSync(BROKER_HOME, { recursive: true, mode: 0o700 });
  return ['run', '--rm', '-i', '--name', name, '--label', 'kanbarn-broker=1',
    '-v', `${BROKER_HOME}:/home/node`, '--entrypoint', entrypoint, image, ...args];
}

const removeContainer = (name) =>
  new Promise((resolve) => execFile('docker', ['rm', '-f', name], { timeout: 20_000 }, () => resolve()));

export async function run(entrypoint, args, timeout = 60_000) {
  const name = `kanbarn-${entrypoint}-${process.pid}-${Date.now()}`;
  const argv = await dockerArgs(name, entrypoint, args);
  return new Promise((resolve) => {
    execFile('docker', argv, { timeout }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: stdout.trim(), stderr: stderr.trim() }),
    );
  });
}

// An interactive sign-in: gh and codex poll until approved; claude waits for the code the user
// pastes back. `parse` pulls the URL and code to show out of the CLI's output.
export class Flow {
  constructor(kind, parse, timeoutMs) {
    this.kind = kind;
    this.parse = parse;
    this.timeoutMs = timeoutMs;
    this.state = 'pending';
    this.url = null;
    this.code = null;
    this.error = null;
    this.output = '';
    this.container = `kanbarn-login-${kind}`;
  }

  async start(entrypoint, args) {
    // A sign-in abandoned by a crash would still hold the name.
    await removeContainer(this.container);
    this.proc = spawn('docker', await dockerArgs(this.container, entrypoint, args), { stdio: ['pipe', 'pipe', 'pipe'] });
    const onData = (chunk) => {
      this.output = (this.output + chunk).slice(-8000);
      Object.assign(this, this.parse(this.output, this));
    };
    this.proc.stdout.on('data', onData);
    this.proc.stderr.on('data', onData);
    const timer = setTimeout(() => this.finish('failed', 'Timed out waiting for sign-in'), this.timeoutMs);
    this.proc.on('close', (code) => {
      clearTimeout(timer);
      if (this.state !== 'pending') return;
      if (code === 0) this.finish('done');
      else this.finish('failed', this.output.trim().split('\n').slice(-3).join('\n') || `exited with ${code}`);
    });
    this.proc.on('error', (err) => this.finish('failed', err.message));
    this.done = new Promise((resolve) => (this.resolveDone = resolve));
    return this;
  }

  write(text) {
    if (this.state === 'pending') this.proc.stdin.write(text);
  }

  // Killing the `docker run` client leaves the container running, so remove it too.
  finish(state, error = null) {
    if (this.state !== 'pending') return;
    this.state = state;
    this.error = error;
    this.proc.kill();
    if (state !== 'done') removeContainer(this.container);
    this.resolveDone();
  }

  view() {
    return { state: this.state, url: this.url, code: this.code, error: this.error };
  }
}
