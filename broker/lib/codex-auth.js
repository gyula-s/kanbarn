// The broker's ChatGPT sign-in, for sessions that run the Codex CLI. Codex refreshes its
// token itself when it's a few days old, and the refresh token rotates on every exchange.
// So the broker refreshes daily and sessions re-sync: no sandbox's copy gets old enough to
// refresh on its own and kill the others'.
import fs from 'node:fs';
import path from 'node:path';
import { BROKER_HOME, Flow, run } from './box.js';

const AUTH = path.join(BROKER_HOME, '.codex', 'auth.json');
const TOKEN_URL = 'https://auth.openai.com/oauth/token';
// Public client id of the Codex CLI's OAuth app.
const OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const REFRESH_AFTER_MS = 24 * 60 * 60_000;
const EXPIRY_MARGIN_MS = 30 * 60_000;
const CHECK_INTERVAL_MS = 5 * 60_000;
const LOGIN_TIMEOUT_MS = 15 * 60_000;
// A container has no keyring, but say so anyway: the token must land in the file.
const FILE_STORE = ['-c', 'cli_auth_credentials_store="file"'];

function readAuth() {
  try {
    return JSON.parse(fs.readFileSync(AUTH, 'utf8'));
  } catch {
    return null;
  }
}

// For the usage meters, which only read with them.
export const tokens = () => readAuth()?.tokens ?? null;

// Read for display and expiry only; the token is never verified here.
function claims(jwt) {
  try {
    return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

const expiresAt = (tokens) => (claims(tokens.access_token).exp || 0) * 1000;

export function status() {
  const tokens = readAuth()?.tokens;
  if (!tokens?.access_token) return { signedIn: false };
  const id = claims(tokens.id_token);
  const expires = expiresAt(tokens);
  return {
    signedIn: true,
    email: id.email ?? null,
    plan: id['https://api.openai.com/auth']?.chatgpt_plan_type ?? null,
    expiresAt: expires ? new Date(expires).toISOString() : null,
    expired: expires > 0 && expires < Date.now(),
    refreshError: failedRefresh?.refreshToken === tokens.refresh_token ? failedRefresh.message : null,
  };
}

// Kept with the refresh token that failed, so signing in again clears the error.
let failedRefresh = null;
let refreshing = null;

export function refreshIfNeeded() {
  refreshing ??= doRefresh().finally(() => (refreshing = null));
  return refreshing;
}

async function doRefresh() {
  const auth = readAuth();
  const tokens = auth?.tokens;
  if (!tokens?.refresh_token) return false;
  const age = Date.now() - (Date.parse(auth.last_refresh) || 0);
  const expires = expiresAt(tokens);
  if (age < REFRESH_AFTER_MS && !(expires && expires < Date.now() + EXPIRY_MARGIN_MS)) return false;
  // A refresh that just failed isn't retried on every request, only on the timer.
  if (failedRefresh?.refreshToken === tokens.refresh_token && Date.now() - failedRefresh.at < CHECK_INTERVAL_MS) return false;
  const failed = (message) => { failedRefresh = { refreshToken: tokens.refresh_token, message, at: Date.now() }; return false; };
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: OAUTH_CLIENT_ID, grant_type: 'refresh_token', refresh_token: tokens.refresh_token }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    return failed(`Token refresh failed: ${err.message}`);
  }
  if (!res.ok) return failed(`Token refresh rejected (HTTP ${res.status}); sign in again if sessions stop working`);
  const fresh = await res.json();
  if (!fresh.access_token) return failed('Token refresh returned no token');
  tokens.access_token = fresh.access_token;
  if (fresh.id_token) tokens.id_token = fresh.id_token;
  if (fresh.refresh_token) tokens.refresh_token = fresh.refresh_token;
  auth.last_refresh = new Date().toISOString();
  const tmp = `${AUTH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, AUTH);
  failedRefresh = null;
  return true;
}

setInterval(() => refreshIfNeeded(), CHECK_INTERVAL_MS).unref();

// The whole auth.json, which is what the Codex CLI reads.
export async function vend() {
  await refreshIfNeeded();
  const auth = readAuth();
  return auth?.tokens?.access_token ? { auth } : null;
}

let flow = null;

export const flowState = () => flow?.view() ?? { state: 'idle' };

const ANSI = /\x1b\[[0-9;]*m/g;

function parseDevice(out) {
  const text = out.replace(ANSI, '');
  return {
    url: /(https:\/\/auth\.openai\.com\/\S*device\S*)/.exec(text)?.[1] ?? null,
    code: /one-time code[^\n]*\n\s*([A-Z0-9]+-[A-Z0-9]+)/.exec(text)?.[1] ?? null,
  };
}

// The device-code flow: the CLI's default sign-in needs a browser on the same machine.
export async function startLogin() {
  if (flow?.state === 'pending') return flowState();
  flow = new Flow('codex', parseDevice, LOGIN_TIMEOUT_MS);
  await flow.start('codex', ['login', '--device-auth', ...FILE_STORE]);
  return flowState();
}

export function cancelLogin() {
  flow?.finish('cancelled');
  return flowState();
}

export async function logout() {
  const res = await run('codex', ['logout', ...FILE_STORE]);
  if (!res.ok) throw Object.assign(new Error(res.stderr || 'codex logout failed'), { status: 500 });
}
