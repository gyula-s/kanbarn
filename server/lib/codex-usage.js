// ChatGPT plan usage for the 5-hour and 7-day windows, as the Codex CLI's own status shows
// it. Read with this computer's Codex sign-in, or the broker's when it has none. Tokens are
// only read here, never refreshed: a refresh would end the sign-in for whoever owns it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tokens as brokerTokens } from './codex-auth.js';

const TTL_MS = 2 * 60_000;
const WINDOW_KEYS = { 18000: 'five_hour', 604800: 'seven_day' };

let cache = null;
let inflight = null;

function hostTokens() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')).tokens ?? null;
  } catch {
    return null;
  }
}

async function fetchWith(tokens) {
  let res;
  try {
    // Undocumented endpoint, the one the CLI's /status reads; it may change without notice.
    res = await fetch('https://chatgpt.com/backend-api/wham/usage', {
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        ...(tokens.account_id && { 'chatgpt-account-id': tokens.account_id }),
        'User-Agent': 'codex-cli',
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { state: 'fetch_error' };
  }
  // A stale access token is renewed by the CLI on its next run, so this is usually transient.
  if (res.status === 401 || res.status === 403) return { state: 'auth_error' };
  if (res.status === 429) return { state: 'rate_limited' };
  if (!res.ok) return { state: 'fetch_error' };
  const limits = (await res.json()).rate_limit || {};
  const windows = {};
  for (const w of [limits.primary_window, limits.secondary_window]) {
    const key = WINDOW_KEYS[w?.limit_window_seconds];
    if (key && w.used_percent != null) {
      windows[key] = { utilization: w.used_percent, resetsAt: w.reset_at ? new Date(w.reset_at * 1000).toISOString() : null };
    }
  }
  return { state: Object.keys(windows).length ? 'ok' : 'no_quota', windows };
}

async function fetchUsage() {
  const sources = [hostTokens(), brokerTokens()].filter((t) => t?.access_token);
  let result = { state: 'no_credentials' };
  for (const tokens of sources) {
    result = await fetchWith(tokens);
    if (result.state !== 'auth_error') break;
  }
  return result;
}

export async function getUsage() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  inflight ??= fetchUsage().finally(() => (inflight = null));
  const value = { ...(await inflight), checkedAt: new Date().toISOString() };
  // Keep the last good numbers on screen through a transient failure.
  if (value.state === 'fetch_error' && cache?.value.windows) value.windows = cache.value.windows;
  cache = { at: Date.now(), value };
  return value;
}
