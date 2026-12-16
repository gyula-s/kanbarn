// The board's side of Kanbarn's local server (server/ in the repo): starting it, opening the reviewer signed in, and
// running the `kanbarn` command. The installer writes kanbarn.json beside this file with where the repo is.
import { appHome, exec, home, readTextFile, window } from "herdr";

export const PORT = 7710;
export const isSandbox = (machine) => /^sbx-[0-9a-f]{8}$/.test(machine ?? "");
const NAME = "kanbarn-server";

export function openUrl(url) {
  const platform = window()?.platform;
  // Not `cmd /c start`: cmd would run what follows an & in the address, and a project's links come from its repo.
  if (platform === "windows") return exec("rundll32", ["url.dll,FileProtocolHandler", url]);
  return exec(platform === "macos" ? "open" : "xdg-open", [url]);
}

// Puts text on the clipboard with the system's own tool: mods have no clipboard of their own, and Herdr's text isn't
// selectable. The text goes in as an argument, never as shell code.
export async function copyText(text) {
  const platform = window()?.platform;
  const r = platform === "macos"
    ? await exec("osascript", ["-e", "on run argv", "-e", "set the clipboard to item 1 of argv", "-e", "end run", String(text)], { timeout: 5_000 })
    : platform === "windows"
      ? await exec("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value $args[0]", String(text)], { timeout: 10_000 })
      : await exec("sh", ["-c", 'printf %s "$1" | (wl-copy 2>/dev/null || xclip -selection clipboard 2>/dev/null || xsel -b)', "sh", String(text)], { timeout: 5_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't copy");
}

// A GitHub PR link (any page of it) as {repo, number}; null for anything else.
export function prOf(url) {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(String(url ?? ""));
  return m && ![m[1], m[2]].includes(".") && ![m[1], m[2]].includes("..") ? { repo: `${m[1]}/${m[2]}`, number: Number(m[3]) } : null;
}

async function serverDir() {
  const text = await readTextFile(`${appHome()}/mods/kanbarn/kanbarn.json`);
  const root = text ? JSON.parse(text).root : null;
  if (!root) throw new Error("Kanbarn's server isn't set up: run install.sh (or install.ps1) from the Kanbarn repo again.");
  return `${root}/server`;
}

// `kanbarn <args>` in the repo's server folder; its stdout, or an error with what it said.
export async function kanbarn(args, timeout = 60_000) {
  const r = await exec("node", ["bin/kanbarn.js", ...args], { cwd: await serverDir(), timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^kanbarn: /, "") || `kanbarn exited ${r.code}`);
  return r.stdout;
}

// Starts the server under herdr-core (so it outlives the window) unless it's already running.
export async function ensureServer() {
  const got = await exec("hc", ["get", NAME, "--json"], { timeout: 10_000 });
  if (got.code === 0 && JSON.parse(got.stdout || "{}").state === "live") return;
  if (got.code === 0) await exec("hc", ["rm", NAME], { timeout: 10_000 });
  const r = await exec("hc", ["run", "--bg", "--keep", "--name", NAME, "--cwd", await serverDir(), "--", "node", "bin/kanbarn.js", "serve"], { timeout: 20_000 });
  if (r.code !== 0) throw new Error(`Couldn't start Kanbarn's server: ${r.stderr.trim() || r.stdout.trim()}`);
  // Its "listening" line may come before a wait starts (a wait only sees what's printed after it), so look first;
  // a short wait in between stands in for a sleep, which mods don't have.
  for (let i = 0; i < 20; i++) {
    const got = await exec("hc", ["get", NAME, "--json"], { timeout: 5_000 });
    const screen = (await exec("hc", ["read", NAME], { timeout: 5_000 })).stdout;
    if (/listening on|already running/i.test(screen)) return;
    if (got.code !== 0 || JSON.parse(got.stdout || "{}").state !== "live") {
      throw new Error(`Kanbarn's server didn't start: ${screen.trim().split("\n").slice(-3).join(" ") || "it exited"}`);
    }
    await exec("hc", ["wait", NAME, "--output", "listening on", "--timeout", "1"], { timeout: 5_000 });
  }
  throw new Error("Kanbarn's server didn't start in time; see its terminal with: hc read kanbarn-server");
}

// A reviewer page in the browser, signed in: the server swaps the token for a cookie and drops it from the address.
export async function openPage(path) {
  await ensureServer();
  const token = (await readTextFile(`${home()}/.kanbarn/web-token`))?.trim();
  if (!token) throw new Error("Kanbarn's server has no sign-in token yet.");
  return openUrl(`http://127.0.0.1:${PORT}${path}?token=${token}`);
}

export const openReview = ({ repo, number }) => openPage(`/review/${repo}/${number}`);
