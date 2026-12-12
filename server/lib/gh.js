// The reviewer acts as *you*: it uses this Mac's own `gh` login, not the broker's account
// (sandboxes push as the broker's account, so you can review and approve their PRs).
import { execFile } from 'node:child_process';
import { childEnv } from './paths.js';
import { HttpError } from './paths.js';

const env = Object.fromEntries(Object.entries(childEnv).filter(([k]) => k !== 'GH_CONFIG_DIR' && k !== 'GH_TOKEN' && k !== 'GITHUB_TOKEN'));
const MAX_BUFFER = 64 * 1024 * 1024;

// `.` and `..` are refused as names, since they'd be resolved as path segments in API calls.
export const REPO = /^(?!\.\.?\/)[A-Za-z0-9_.-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

function gh(args, { input, timeout = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', args, { env, timeout, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const message = (stderr || err.message).trim().split('\n').slice(-3).join(' ');
      reject(new HttpError(/HTTP 404|Could not resolve/.test(message) ? 404 : 502, `GitHub: ${message}`));
    });
    if (input != null) child.stdin.end(input);
  });
}

// REST call; `accept` selects a media type, e.g. the raw diff. `raw` returns the text as is,
// which for Actions logs means letting through the colour codes gh otherwise refuses to print.
export async function rest(path, { method = 'GET', body, accept, timeout, raw = false } = {}) {
  const args = ['api', '--method', method, path];
  if (accept) args.push('-H', `Accept: ${accept}`);
  if (raw) args.push('--allow-escape-sequences');
  if (body) args.push('--input', '-');
  const out = await gh(args, { input: body ? JSON.stringify(body) : undefined, timeout });
  return accept || raw ? out : out.trim() ? JSON.parse(out) : null;
}

export async function graphql(query, variables = {}) {
  const out = await gh(['api', 'graphql', '--input', '-'], { input: JSON.stringify({ query, variables }) });
  const res = JSON.parse(out);
  if (res.errors?.length) throw new HttpError(502, `GitHub: ${res.errors.map((e) => e.message).join('; ')}`);
  return res.data;
}

// Clones as you, so private repos work. The remote uses your gh protocol setting; sandboxes
// rewrite SSH remotes to HTTPS, so either works there.
export async function clone(repo, target) {
  await gh(['repo', 'clone', repo, target, '--', '--quiet'], { timeout: 10 * 60_000 });
}

// owner/repo from a remote URL (https or ssh), or null if it isn't on GitHub.
export function repoFromRemote(url) {
  const m = /github\.com[:/]([^/\s]+\/[^/\s#?]+?)(?:\.git)?\/?$/.exec(url || '');
  return m && REPO.test(m[1]) ? m[1] : null;
}
