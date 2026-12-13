// `kanbarn usage` runs as a new process each minute, so the last answer is kept in a file: reused for five minutes,
// ten after the endpoint says to slow down, and its numbers shown through a failed read.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

const FILE = path.join(DATA_DIR, 'usage.json');
const TTL_MS = 5 * 60_000;
const BACKOFF_MS = 10 * 60_000;

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
}

// `sources`: {name: () => Promise<usage>}; each is read only when its cached answer is due.
export async function cachedUsage(sources) {
  const saved = load();
  const now = Date.now();
  const out = {};
  await Promise.all(Object.entries(sources).map(async ([name, read]) => {
    const old = saved[name];
    const wait = old?.state === 'rate_limited' ? BACKOFF_MS : TTL_MS;
    if (old && now - Date.parse(old.checkedAt) < wait) { out[name] = old; return; }
    const fresh = { ...(await read()), checkedAt: new Date(now).toISOString() };
    if (!fresh.windows && old?.windows && ['fetch_error', 'rate_limited'].includes(fresh.state)) fresh.windows = old.windows;
    out[name] = fresh;
  }));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, `${JSON.stringify(out)}\n`, { mode: 0o600 });
  return out;
}
