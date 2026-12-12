// GitHub repos for the New session dialog: the ones your own `gh` login can reach, and what cloning one into a
// folder would do. A clone goes into the folder itself (never a subfolder named after the repo), so the folder is
// checked first: a folder that's already another checkout, holds other files, or sits inside a checkout is caught.
import { exec, shared, setShared, window } from "herdr";

const REPOS = "kanbarn.repos"; // {at, login, list: [{name, private, pushed}]}
const REPOS_TTL_MS = 10 * 60_000;
const REPOS_MAX = 1000;

// "owner/repo" from a GitHub URL (any page of it), an SSH remote or a bare owner/repo; null otherwise.
export function parseRepo(text) {
  const t = String(text ?? "").trim();
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i.exec(t)
    ?? /^(?:ssh:\/\/)?git@github\.com[:/]([\w.-]+)\/([\w.-]+)/i.exec(t)
    ?? /^([\w.-]+)\/([\w.-]+)$/.exec(t);
  return m ? `${m[1]}/${m[2].replace(/\.git$/i, "")}` : null;
}

export const looksLikeUrl = (text) => /github\.com/i.test(String(text ?? ""));
export const repoName = (repo) => repo.split("/")[1];
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const parentOf = (p) => p.replace(/[\\/][^\\/]+[\\/]*$/, "") || "/";
const baseOf = (p) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

export const cachedRepos = () => shared(REPOS) ?? null;

export async function loadRepos(force = false) {
  const c = shared(REPOS);
  if (!force && c && Date.now() - c.at < REPOS_TTL_MS) return c;
  const [user, list] = await Promise.all([
    exec("gh", ["api", "user", "--jq", ".login"], { timeout: 20_000 }),
    exec("gh", ["api", "--paginate", "user/repos?per_page=100&affiliation=owner,collaborator,organization_member&sort=pushed",
      "--jq", ".[] | [.full_name, .private, .pushed_at] | @tsv"], { timeout: 60_000 }),
  ]);
  if (list.code !== 0) throw new Error(list.stderr.trim().split("\n").pop() || "gh couldn't list your repos");
  const value = {
    at: Date.now(),
    login: user.stdout.trim(),
    list: list.stdout.split("\n").filter(Boolean).slice(0, REPOS_MAX).map((line) => {
      const [name, priv, pushed] = line.split("\t");
      return { name, private: priv === "true", pushed };
    }),
  };
  setShared(REPOS, value);
  return value;
}

// The best matches for what's typed, most recently pushed first.
export function matchRepos(query, limit = 6) {
  const list = cachedRepos()?.list ?? [];
  const q = (parseRepo(query) ?? String(query ?? "")).trim().toLowerCase();
  if (!q) return list.slice(0, limit);
  const hits = list.filter((r) => r.name.toLowerCase().includes(q));
  hits.sort((a, b) => Number(!repoName(a.name).toLowerCase().startsWith(q)) - Number(!repoName(b.name).toLowerCase().startsWith(q)));
  return hits.slice(0, limit);
}

async function listDir(folder) {
  const r = window()?.platform === "windows"
    ? await exec("cmd", ["/c", "dir", "/b", "/a", folder], { timeout: 10_000 })
    : await exec("ls", ["-A", folder], { timeout: 10_000 });
  return r.code === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
}

// The checkout a folder is in (or would be, for one that doesn't exist yet): its top and its GitHub origin.
async function checkoutOf(folder) {
  let p = folder;
  for (let i = 0; i < 40; i++) {
    const r = await exec("git", ["-C", p, "rev-parse", "--show-toplevel", "--show-prefix"], { timeout: 10_000 });
    if (r.code === 0) {
      const [top, prefix = ""] = r.stdout.split("\n");
      const origin = await exec("git", ["-C", top, "remote", "get-url", "origin"], { timeout: 10_000 });
      return { top, isTop: p === folder && prefix.trim() === "", origin: origin.code === 0 ? parseRepo(origin.stdout.trim()) : null };
    }
    if (!/cannot change to|no such file/i.test(r.stderr)) return null;
    const up = parentOf(p);
    if (up === p) return null;
    p = up;
  }
  return null;
}

// What starting `repo` in `folder` would do. `mode`: "clone" or "use" (it's already checked out there).
// `level`: "ok", "warn" (Start asks again) or "block". `suggest`: a folder that would work, when there's one.
export async function checkRepoFolder(repo, folder) {
  const notes = [];
  let level = "ok";
  const raise = (l, text) => { notes.push({ level: l, text }); if (l === "block" || (l === "warn" && level === "ok")) level = l; };
  const name = repoName(repo);
  const suggest = (p) => `${p.replace(/[\\/]+$/, "")}/${name}`;

  const known = cachedRepos()?.list;
  if (known && !known.some((r) => same(r.name, repo))) {
    const v = await exec("gh", ["repo", "view", repo, "--json", "nameWithOwner,viewerPermission"], { timeout: 20_000 });
    if (v.code !== 0) return { mode: "clone", level: "block", notes: [{ level: "block", text: `Your GitHub login can't see ${repo}.` }] };
    const perm = JSON.parse(v.stdout || "{}").viewerPermission;
    if (perm === "READ" || !perm) raise("ok", `${repo} isn't one of yours: you can read it, not push to it.`);
  }

  const entries = await listDir(folder);
  const co = await checkoutOf(folder);
  if (co?.origin && same(co.origin, repo)) {
    notes.push({ level: "ok", text: co.isTop ? `Already a checkout of ${repo}: starts the session in it, nothing is cloned.` : `Inside your checkout of ${repo}: starts the session there, nothing is cloned.` });
    return { mode: "use", level, notes };
  }
  if (co?.isTop) {
    return { mode: "clone", level: "block", suggest: suggest(parentOf(folder)), notes: [...notes, { level: "block", text: `This folder is already a checkout of ${co.origin ?? "another git repo"}.` }] };
  }
  if (entries?.length) {
    return { mode: "clone", level: "block", suggest: suggest(folder), notes: [...notes, { level: "block", text: `This folder already has ${entries.length} item${entries.length === 1 ? "" : "s"} in it, and it isn't a checkout of ${repo}. The repo is cloned into the folder itself, so it needs to be empty or new.` }] };
  }
  if (co) raise("warn", `This is inside your checkout of ${co.origin ?? co.top}: the clone would be a repo inside that repo.`);
  const base = baseOf(folder).toLowerCase();
  if (!base.includes(name.toLowerCase()) && !name.toLowerCase().includes(base)) raise("warn", `The folder's name (${baseOf(folder)}) doesn't look like ${name}.`);
  notes.unshift({ level: "ok", text: entries ? `Clones ${repo} into this empty folder.` : `Creates the folder and clones ${repo} into it.` });
  return { mode: "clone", level, notes, ...(level !== "ok" && { suggest: suggest(co ? parentOf(co.top) : parentOf(folder)) }) };
}

export async function cloneInto(repo, folder) {
  const r = await exec("gh", ["repo", "clone", repo, folder, "--", "--quiet"], { timeout: 30 * 60_000 });
  if (r.code !== 0) throw new Error(`Cloning ${repo} failed: ${r.stderr.trim().split("\n").slice(-2).join(" ")}`);
}
