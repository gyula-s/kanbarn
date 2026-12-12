// The broker's Claude sign-in (`claude auth login` in the broker home) and the upkeep the
// CLI would otherwise do itself. The CLI only refreshes its token as a side effect of an
// API call, and the broker never makes one, so the broker refreshes on a timer and right
// before handing credentials out. The refresh token rotates on every exchange, which is
// why the broker must be the only one refreshing; sessions just re-sync from it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BROKER_HOME, Flow, run } from './box.js';

const CREDS = path.join(BROKER_HOME, '.claude', '.credentials.json');
const CONFIG = path.join(BROKER_HOME, '.claude.json');

// Public OAuth client values baked into the CLI (same as the herder broker uses).
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const OAUTH_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const CHECK_INTERVAL_MS = 15 * 60_000;
const REFRESH_MARGIN_MS = 30 * 60_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

// Cloudflare blocks the token exchange unless the User-Agent looks like the CLI's.
let userAgent = 'claude-cli/2.1.316 (external, cli)';
execFile('claude', ['--version'], { timeout: 10_000 }, (err, out) => {
  const version = /^(\d+\.\d+\.\d+)/.exec(out || '')?.[1];
  if (!err && version) userAgent = `claude-cli/${version} (external, cli)`;
});

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function status() {
  const oauth = readJson(CREDS)?.claudeAiOauth;
  if (!oauth?.accessToken) return { signedIn: false };
  return {
    signedIn: true,
    email: readJson(CONFIG)?.oauthAccount?.emailAddress ?? null,
    expiresAt: oauth.expiresAt ? new Date(oauth.expiresAt).toISOString() : null,
    refreshError: failedRefresh?.refreshToken === oauth.refreshToken ? failedRefresh.message : null,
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
  const raw = readJson(CREDS);
  const oauth = raw?.claudeAiOauth;
  if (!oauth?.refreshToken || !(oauth.expiresAt > 0)) return false;
  if (oauth.expiresAt > Date.now() + REFRESH_MARGIN_MS) return false;
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': userAgent,
        'anthropic-beta': 'oauth-2025-04-20',
      },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: oauth.refreshToken, client_id: OAUTH_CLIENT_ID }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    failedRefresh = { refreshToken: oauth.refreshToken, message: `Token refresh failed: ${err.message}` };
    return false;
  }
  if (!res.ok) {
    // A dead refresh token can't be fixed here; the user has to sign the broker in again.
    failedRefresh = { refreshToken: oauth.refreshToken, message: `Token refresh rejected (HTTP ${res.status}); sign in again` };
    return false;
  }
  const token = await res.json();
  oauth.accessToken = token.access_token;
  if (token.refresh_token) oauth.refreshToken = token.refresh_token;
  oauth.expiresAt = Date.now() + token.expires_in * 1000;
  if (token.scope) oauth.scopes = token.scope.split(' ');
  const tmp = `${CREDS}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(raw), { mode: 0o600 });
  fs.renameSync(tmp, CREDS);
  failedRefresh = null;
  return true;
}

setInterval(() => refreshIfNeeded(), CHECK_INTERVAL_MS).unref();

// The credentials plus `.claude.json`, which the CLI cross-checks against them. Forcing
// the onboarding flag keeps every session out of the first-run wizard.
export async function vend() {
  await refreshIfNeeded();
  const credentials = readJson(CREDS);
  const config = readJson(CONFIG);
  if (!credentials?.claudeAiOauth?.accessToken || !config) return null;
  return { credentials, config: { ...config, hasCompletedOnboarding: true } };
}

let flow = null;

export const flowState = () => flow?.view() ?? { state: 'idle' };

export async function startLogin() {
  if (flow?.state === 'pending') return flowState();
  flow = new Flow('claude', (out) => ({ url: /https?:\/\/\S*oauth\/authorize\?\S+/i.exec(out)?.[0] ?? null }), LOGIN_TIMEOUT_MS);
  await flow.start('claude', ['auth', 'login']);
  return flowState();
}

// The code the user copies from the browser after approving.
export function submitCode(code) {
  code = String(code || '').trim();
  if (!code) throw Object.assign(new Error('Code is empty'), { status: 400 });
  if (flow?.state !== 'pending') throw Object.assign(new Error('No sign-in in progress'), { status: 409 });
  flow.write(`${code}\n`);
  return flowState();
}

export function cancelLogin() {
  flow?.finish('cancelled');
  return flowState();
}

export async function logout() {
  const res = await run('claude', ['auth', 'logout']);
  if (!res.ok) throw Object.assign(new Error(res.stderr || 'claude auth logout failed'), { status: 500 });
}
