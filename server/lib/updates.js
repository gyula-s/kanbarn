// Whether Kanbarn's own checkout is behind the repo it came from, and bringing it up to date. Only a checkout on the
// repo's main branch with nothing of its own on it moves, and only forward, so nobody's work is merged or replaced.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from './paths.js';

const NEWS = 5;
// Nobody is there to answer a question about a sign-in.
const env = { ...childEnv, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

function git(root, args, timeout = 10_000) {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, ...args], { env, timeout, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout).trim(), err: String(stderr).trim() || (err ? err.message : '') }));
  });
}

/**
 * Where a checkout stands: {branch, main, ahead, behind, news, fetched}, or null for a copy without git. `fetch` asks the
 * repo what's new; without it, or when that fails (`fetched` has why), it's as of the last time anything asked.
 */
export async function standing(root, { fetch = false } = {}) {
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const head = await git(root, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
  const main = head.ok ? head.out.replace(/^origin\//, '') : 'main';
  const got = fetch ? await git(root, ['fetch', '--quiet', 'origin', main], 30_000) : null;
  const branch = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'])).out || null;
  const count = await git(root, ['rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${main}`]);
  if (!count.ok) throw new Error(`git can't compare it with origin/${main}: ${(got?.err || count.err).split('\n')[0]}`);
  const [ahead, behind] = count.out.split(/\s+/).map(Number);
  const log = behind ? await git(root, ['log', '--no-merges', '--format=%s', `-${NEWS}`, `HEAD..refs/remotes/origin/${main}`]) : null;
  return { branch, main, ahead, behind, news: log?.out ? log.out.split('\n') : [], fetched: got ? { ok: got.ok, error: got.ok ? null : got.err } : null };
}

/** Moves the checkout forward to its repo's latest, or says why it can't. */
export async function pull(root) {
  const s = await standing(root, { fetch: true });
  if (!s) throw new Error(`${root} isn't a git checkout`);
  if (!s.fetched.ok) throw new Error(`Couldn't get the update: ${s.fetched.error}`);
  if (s.branch !== s.main) throw new Error(`The checkout is on ${s.branch ?? 'no branch'}: switch it to ${s.main} first`);
  if (!s.behind) return;
  if (s.ahead) throw new Error(`The checkout's ${s.main} has commits of its own: bring it up to date by hand`);
  const r = await git(root, ['merge', '--ff-only', '--quiet', `refs/remotes/origin/${s.main}`], 60_000);
  if (!r.ok) throw new Error(`git couldn't update the checkout: ${r.err}`);
}
