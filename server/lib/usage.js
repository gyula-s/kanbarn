// Plan usage for the 5-hour and 7-day windows, read with the same OAuth login the Claude
// CLI uses. Only utilization and reset times leave this module, never the token.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TTL_MS = 2 * 60_000;
const WINDOWS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'];

let cache = null;
let inflight = null;

function readKeychain() {
  return new Promise((resolve) => {
    execFile(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      { timeout: 5_000 },
      (err, stdout) => resolve(err ? null : stdout.trim()),
    );
  });
}

async function readToken() {
  // macOS keeps the login in the Keychain; Linux keeps it in a file.
  let raw = process.platform === 'darwin' ? await readKeychain() : null;
  if (!raw) {
    try {
      raw = fs.readFileSync(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8');
    } catch {
      return null;
    }
  }
  try {
    return JSON.parse(raw).claudeAiOauth?.accessToken || null;
  } catch {
    return null;
  }
}

async function fetchUsage() {
  const token = await readToken();
  if (!token) return { state: 'no_credentials' };
  let res;
  try {
    // Undocumented endpoint; the beta header is required and it may change without notice.
    res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { state: 'fetch_error' };
  }
  // A stale access token is renewed by the CLI on its next run, so this is usually transient.
  if (res.status === 401 || res.status === 403) return { state: 'auth_error' };
  if (res.status === 429) return { state: 'rate_limited' };
  if (!res.ok) return { state: 'fetch_error' };
  const data = await res.json();
  const windows = {};
  for (const key of WINDOWS) {
    const bucket = data[key];
    if (bucket && bucket.utilization != null) {
      windows[key] = { utilization: bucket.utilization, resetsAt: bucket.resets_at ?? null };
    }
  }
  return { state: Object.keys(windows).length ? 'ok' : 'no_quota', windows };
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
