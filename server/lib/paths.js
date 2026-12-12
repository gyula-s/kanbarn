// Where the broker keeps its state, and the secret its per-sandbox keys derive from. None of
// this folder is ever mounted into a sandbox: it holds the broker's own sign-ins.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DATA_DIR = process.env.KANBARN_HOME || path.join(os.homedir(), '.kanbarn');
export const BROKER_HOME = process.env.KANBARN_BROKER_HOME || path.join(DATA_DIR, 'broker-home');
export const RUN_DIR = path.join(DATA_DIR, 'run');
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.KANBARN_PORT || 7710);
// Docker Desktop maps host.docker.internal to the host's loopback, where the broker listens.
export const BROKER_URL = `http://host.docker.internal:${PORT}/broker`;

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

// Programs the broker starts shouldn't inherit a Claude Code session's variables.
export const childEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k !== 'CLAUDECODE' && !k.startsWith('CLAUDE_CODE_')),
);

const SECRET_FILE = path.join(DATA_DIR, 'broker-secret');

function loadSecret() {
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600, flag: 'wx' });
  return secret;
}

const SECRET = loadSecret();

// Derived rather than stored: stable across restarts, and useless once the sandbox's record is gone.
export const sandboxKey = (id) => crypto.createHmac('sha256', SECRET).update(`broker:${id}`).digest('hex');

// An error with the HTTP status to answer with.
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
