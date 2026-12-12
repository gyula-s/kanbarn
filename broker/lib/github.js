// The broker's GitHub sign-in: `gh auth login` with the device-code flow, run in the
// broker home (same command and scopes as the herder broker). In the container there's no
// keyring, so gh keeps the token in hosts.yml, which is where the broker reads it from.
import fs from 'node:fs';
import path from 'node:path';
import { BROKER_HOME, Flow, run } from './box.js';

const HOSTNAME = 'github.com';
// `workflow` lets sessions push changes under .github/workflows/; `repo` covers push and PRs.
const SCOPES = 'repo,workflow';
const REQUIRED_SCOPES = ['workflow'];
const HOSTS = path.join(BROKER_HOME, '.config', 'gh', 'hosts.yml');
const STATUS_TTL_MS = 60_000;
const LOGIN_TIMEOUT_MS = 15 * 60_000;

// hosts.yml keeps the active account's token as `oauth_token` directly under the host.
export function token() {
  let yml;
  try {
    yml = fs.readFileSync(HOSTS, 'utf8');
  } catch {
    return null;
  }
  const block = yml.split(/^(?=\S)/m).find((b) => b.startsWith(`${HOSTNAME}:`)) || '';
  return /^ {4}oauth_token: (\S+)$/m.exec(block)?.[1] ?? null;
}

let statusCache = null;

export async function status() {
  if (statusCache && Date.now() - statusCache.at < STATUS_TTL_MS) return statusCache.value;
  const value = await lookup();
  statusCache = { at: Date.now(), value };
  return value;
}

async function lookup() {
  const t = token();
  if (!t) return { signedIn: false };
  let res;
  try {
    res = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${t}`, 'User-Agent': 'kanbarn' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { signedIn: true, error: 'Could not reach GitHub' };
  }
  if (!res.ok) {
    return { signedIn: true, rejected: true, error: `GitHub rejected the token (HTTP ${res.status}); sign in again` };
  }
  const granted = (res.headers.get('x-oauth-scopes') || '').split(',').map((s) => s.trim());
  const u = await res.json();
  return {
    signedIn: true,
    login: u.login,
    name: u.name || u.login,
    // The noreply address works even when the account's email is private.
    email: `${u.id}+${u.login}@users.noreply.github.com`,
    scopesOk: REQUIRED_SCOPES.every((s) => granted.includes(s)),
  };
}

let flow = null;

export const flowState = () => flow?.view() ?? { state: 'idle' };

const parseDevice = (out) => ({
  code: /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(out)?.[1] ?? null,
  url: /(https:\/\/github\.com\/login\/device\S*)/.exec(out)?.[1] ?? null,
});

// `refresh` adds the required scopes to an older sign-in without a full re-login.
export async function startFlow(kind) {
  if (flow?.state === 'pending') return flowState();
  const args = kind === 'refresh'
    ? ['auth', 'refresh', '--hostname', HOSTNAME, '--scopes', SCOPES]
    : ['auth', 'login', '--hostname', HOSTNAME, '--git-protocol', 'https', '--scopes', SCOPES, '--web=false'];
  flow = new Flow('gh', parseDevice, LOGIN_TIMEOUT_MS);
  await flow.start('gh', args);
  flow.done.then(() => (statusCache = null));
  return flowState();
}

export function cancelFlow() {
  flow?.finish('cancelled');
  return flowState();
}

export async function logout() {
  const res = await run('gh', ['auth', 'logout', '--hostname', HOSTNAME]);
  statusCache = null;
  if (!res.ok) throw Object.assign(new Error(res.stderr || 'gh auth logout failed'), { status: 500 });
}
