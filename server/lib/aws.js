// Hands this Mac's own AWS credentials to sandboxed sessions that were started with a
// profile. Only short-lived keys leave the host: `export-credentials` resolves SSO,
// assume-role and the rest, so the sandbox never sees ~/.aws itself.
import { execFile } from 'node:child_process';
import { childEnv } from './paths.js';

const PROFILE = /^[\w.@+-]{1,64}$/;

function aws(args, timeout = 15_000) {
  return new Promise((resolve) =>
    execFile('aws', args, { env: childEnv, timeout }, (err, stdout, stderr) =>
      resolve({ ok: !err, missing: err?.code === 'ENOENT', stdout: stdout.trim(), stderr: (stderr || err?.message || '').trim() }),
    ),
  );
}

// The broker dialog and the New session dialog both ask, so cache briefly.
const PROFILES_TTL_MS = 30_000;
let profilesCache = null;

export async function status() {
  if (profilesCache && Date.now() - profilesCache.at < PROFILES_TTL_MS) return profilesCache.value;
  const res = await aws(['configure', 'list-profiles'], 10_000);
  const value = res.ok
    ? { installed: true, profiles: res.stdout.split('\n').map((p) => p.trim()).filter((p) => PROFILE.test(p)) }
    : { installed: !res.missing, profiles: [], error: res.missing ? null : lastLines(res.stderr) };
  profilesCache = { at: Date.now(), value };
  return value;
}

export async function checkProfile(profile) {
  if (!PROFILE.test(profile)) return false;
  return (await status()).profiles.includes(profile);
}

export async function region(profile) {
  const res = await aws(['configure', 'get', 'region', '--profile', profile], 10_000);
  return res.ok && /^[a-z0-9-]{1,32}$/.test(res.stdout) ? res.stdout : null;
}

// Each `aws` call in a sandbox asks again, so reuse keys until shortly before they expire.
// Keys without an expiry (static access keys) are re-read after a few minutes.
const EXPIRY_MARGIN_MS = 5 * 60_000;
const STATIC_TTL_MS = 5 * 60_000;
const MAX_CACHED = 32;
const credsCache = new Map();

export async function credentials(profile) {
  const hit = credsCache.get(profile);
  if (hit && Date.now() < hit.until) return hit.value;
  const res = await aws(['configure', 'export-credentials', '--profile', profile, '--format', 'process']);
  if (!res.ok) {
    credsCache.delete(profile);
    throw Object.assign(new Error(`aws on the host: ${lastLines(res.stderr)}`), { status: 502 });
  }
  const value = JSON.parse(res.stdout);
  const expires = Date.parse(value.Expiration || '');
  const until = Number.isFinite(expires) ? expires - EXPIRY_MARGIN_MS : Date.now() + STATIC_TTL_MS;
  if (credsCache.size >= MAX_CACHED) credsCache.delete(credsCache.keys().next().value);
  if (until > Date.now()) credsCache.set(profile, { until, value });
  return value;
}

const lastLines = (text) => text.split('\n').filter(Boolean).slice(-2).join(' ');
