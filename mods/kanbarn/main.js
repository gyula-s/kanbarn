// Kanbarn: a kanban board of agent sessions, as a Herdr layout. One mod draws every part; props().part says which: "top" (the title bar),
// "board" (the lanes of session cards), "panel" (the open session's header), "menu" (a card's menu), "lane" (a lane's
// menu), "new" (the New session dialog), "signins", "routines", "health" and "project" (their dialogs). A session is a Herdr tab; its lane is kept in shared state.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  spaces, agents, panes, run, props, exec, shared, setShared, theme, window, home, readTextFile, openOverlay,
  closeOverlay, pickFolder, knownAgents, layout, checking, setAgentOrder, appHome, writeTextFile, notify, layoutOptions,
} from "herdr";
import { ensureServer, isSandbox, kanbarn, openPage, openReview, openUrl, prOf } from "./local.js";
import { cardLine, followRoutines, initRoutinesDialog, initSchedule, refreshRoutines, routinesDialog, routinesOf, scheduleFields } from "./routines.js";
import { followHealth, healthChip, healthDialog } from "./doctor.js";
import { confirmDialog, dialogCard, doProjectWork, endNote, followProjects, hasProject, initProject, menuActions, openProject, projectActions, projectDialog, projectLine, shows, stopWithLast } from "./project.js";
import { goneQuiet, quietNow } from "./quiet.js";
import { NAMES, initSignins, read as readSignins, ready, signinsPanel } from "./signins.js";
import { parseRepo, looksLikeUrl, repoName, cachedRepos, loadRepos, matchRepos, checkRepoFolder, cloneInto } from "./repos.js";

const MOD = "kanbarn";
const LANES = "kanbarn.lanes"; // [{id, name}]
const NEW_LANE = "kanbarn.newLane"; // the lane new sessions start in
const CARDS = "kanbarn.cards"; // tab id -> lane id
const OPEN = "kanbarn.open"; // the tab shown in the side panel
const LAST_FOLDER = "kanbarn.lastFolder";
const ORDER = "kanbarn.order"; // tab ids, top to bottom; a lane shows its cards in this order
const EDIT_LANE = "kanbarn.editLane";
const FULL = "kanbarn.full"; // {px}: the open session fills the window; px is the panel width to go back to
const ORIGIN_TTL_MS = 5 * 60_000;
const SWEEP_MS = 60_000;
const USAGE_MS = 60_000;
const WINDOW_MS = { "5h": 5 * 3_600_000, "7d": 7 * 86_400_000 };

function until(iso, now) {
  const ms = Date.parse(iso) - now;
  if (!(ms > 0)) return "now";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}m`;
}

// Where even use would put you now, and whether this rate runs out before the reset.
function pace(label, w, now) {
  const span = WINDOW_MS[label];
  const left = Date.parse(w.resetsAt) - now;
  if (!span || !(left > 0) || left > span) return null;
  const elapsed = span - left;
  const expected = (elapsed / span) * 100;
  const runsOutIn = w.utilization > 0 ? ((100 - w.utilization) / w.utilization) * elapsed : Infinity;
  return { expected, ahead: w.utilization - expected, runsOutIn, short: runsOutIn < left };
}
const SANDBOX_GRACE_MS = 5 * 60_000; // a new sandbox gets this long to have its space made before it counts as unused

// Shows an error from a button's work, which has nowhere else to say it.
const report = (title) => (e) => notify({ title, body: String(e?.message ?? e), level: "error" }); // a lane the menu asked the board to rename inline
const DRAG_PX = 6;
const DEFAULT_LANES = [
  { id: "ready", name: "Ready" }, { id: "doing", name: "In progress" }, { id: "review", name: "Review" }, { id: "done", name: "Done" },
];
const PR_TTL_MS = 60_000;
const PR_MAX = 200;
const TICK_MS = 5000;
const FOLDERS = "kanbarn.folders"; // terminal -> {from, cwd, branch}: where a Claude that left its first folder is now
const NOTES = "kanbarn.notes"; // terminal -> {msg, shell}: what its agent said last, and whether a command a Claude started still runs
const FOLDERS_MS = 10_000;
const QUIET_READ_MS = 30_000;
const QUIET_TOLD = "kanbarn.quietTold"; // terminal -> the last write it was already notified about
const PRESSED = "30"; // how strongly a pressed button is tinted with the text color
const LIT_MS = 600; // a card's button stays lit this long after a click: what it opens can take a moment
const PR_COLORS = { OPEN: "#53cf91", DRAFT: "#8a898e", MERGED: "#a690e8", CLOSED: "#e0707f" };
const PR_COLORS_LIGHT = { OPEN: "#1a7f37", DRAFT: "#59636e", MERGED: "#8250df", CLOSED: "#cf222e" };
const isLight = (color) => /^#[0-9a-f]{6}/i.test(color ?? "") && [1, 3, 5].reduce((n, i) => n + parseInt(color.slice(i, i + 2), 16), 0) > 382;

const findNode = (node, id) => (node?.id === id ? node : (node?.children ?? []).reduce((f, c) => f ?? findNode(c, id), null));
const sideOpen = () => { const n = findNode(layout(), "side"); return Boolean(n && !n.hidden); };
const spinner = (size, color) => svg(`mods/${MOD}/spinner.svg`).size(size).flex_none().text_color(color).spin(900);
const expand = (p) => p.replace(/^~(?=\/|\\|$)/, home());
const option = (key, fallback) => layoutOptions()?.[key] ?? fallback;
const tint = (color, alpha) => (/^#[0-9a-f]{6}$/i.test(color) ? `${color}${alpha}` : color); // a theme color, see-through
const compact = () => option("cards", "full") === "compact";

function tildify(p) {
  const h = home();
  if (!p) return "";
  return h && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p;
}

function dur(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${Math.floor(h / 24)}d`;
}

// Stopped, seen or not: Herdr calls a finished agent "idle" once you've looked at it, but it still waits for its next
// instruction.
const yourTurn = (s) => Boolean(s.agent) && (s.status === "done" || s.status === "idle") && shows(s, "your_turn");
// When its agent last changed state (looking at it doesn't count), or null.
const changedAt = (s) => s.agent?.since ?? s.tab.changed_at ?? null;

// What a blocked agent asks: the lowest line on its screen that reads as a question.
async function question(address) {
  const r = await exec("hc", ["read", address]);
  if (r.code !== 0) return "";
  const lines = r.stdout.split("\n").map((l) => l.replace(/^[\s│┃╭╰╮╯─━❯›>⎿⏺●•◆□☐✳*]+/u, "").trim()).reverse();
  const q = lines.find((l) => l.length >= 10 && /\p{L}/u.test(l) && /\?(\s|\)|$)/.test(l) && !l.startsWith("?") && !/shortcuts/i.test(l));
  return !q ? "" : q.length > 140 ? `${q.slice(0, 139)}…` : q;
}

// Every tab with a terminal is a session card. Its folder and branch are its lead pane's (the agent's, else the first),
// or where Claude has gone from there: its own process never leaves the folder it was started in.
function sessions() {
  const byTab = new Map();
  for (const p of panes()) {
    if (!p.terminal) continue;
    if (!byTab.has(p.tab)) byTab.set(p.tab, []);
    byTab.get(p.tab).push(p);
  }
  const agentOf = new Map();
  for (const a of agents()) if (!agentOf.has(a.tab)) agentOf.set(a.tab, a);
  const moved = shared(FOLDERS) ?? {};
  const out = [];
  for (const s of spaces()) {
    for (const t of s.tabs) {
      const ps = byTab.get(t.id);
      if (!ps) continue;
      const a = agentOf.get(t.id) ?? null;
      const lead = (a && ps.find((p) => p.terminal === a.address)) ?? ps[0];
      const now = a && lead.terminal === a.address && moved[a.address]?.from === lead.cwd ? moved[a.address] : lead;
      out.push({
        id: t.id, tab: t, space: s, agent: a, pane: lead, status: t.status,
        name: t.named ? t.name : s.tabs.length > 1 ? `${s.name} · ${t.name}` : s.name,
        cwd: now.cwd, branch: now.branch, started: lead.cwd, program: a?.program ?? lead.program,
      });
    }
  }
  return out;
}

function lanes() {
  const l = shared(LANES);
  return Array.isArray(l) && l.length ? l : DEFAULT_LANES;
}
function newLane() {
  const l = lanes();
  const id = shared(NEW_LANE);
  return l.some((x) => x.id === id) ? id : l[0].id;
}
function laneOf(s, cards = shared(CARDS) ?? {}) {
  const id = cards[s.id];
  return lanes().some((l) => l.id === id) ? id : newLane();
}
function moveTo(tabId, laneId) {
  setShared(CARDS, { ...(shared(CARDS) ?? {}), [tabId]: laneId });
}

// Moves a card into a lane, just above `before` (a tab id) or at the lane's end. Ended tabs drop out of both maps.
function place(tabId, laneId, before = null) {
  const live = new Set(sessions().map((s) => s.id));
  const cards = Object.fromEntries(Object.entries(shared(CARDS) ?? {}).filter(([id]) => live.has(id)));
  cards[tabId] = laneId;
  const order = (Array.isArray(shared(ORDER)) ? shared(ORDER) : []).filter((id) => live.has(id) && id !== tabId);
  for (const id of live) if (!order.includes(id) && id !== tabId) order.push(id);
  const at = before ? order.indexOf(before) : -1;
  if (at >= 0) order.splice(at, 0, tabId);
  else {
    const last = order.findLastIndex((id) => cards[id] === laneId);
    order.splice(last + 1, 0, tabId);
  }
  setShared(CARDS, cards);
  setShared(ORDER, order);
}

function setLanes(list) {
  setShared(LANES, list);
}

function addLane(after = null) {
  const l = lanes();
  const lane = { id: `lane-${Math.random().toString(16).slice(2, 10)}`, name: "New lane" };
  const at = after ? l.findIndex((x) => x.id === after) + 1 : l.length;
  setLanes([...l.slice(0, at), lane, ...l.slice(at)]);
  setShared(EDIT_LANE, lane.id);
}

// Its cards go to the lane before it (or after, for the first), so nothing is lost.
function deleteLane(id) {
  const l = lanes();
  if (l.length < 2) return;
  const i = l.findIndex((x) => x.id === id);
  const heir = l[i > 0 ? i - 1 : 1].id;
  const cards = Object.fromEntries(Object.entries(shared(CARDS) ?? {}).map(([tab, lane]) => [tab, lane === id ? heir : lane]));
  setShared(CARDS, cards);
  setLanes(l.filter((x) => x.id !== id));
  if (shared(NEW_LANE) === id) setShared(NEW_LANE, heir);
}

// Shows a session in the side panel and gives its terminal the keyboard.
function openSession(s, full = false) {
  run("space.select", { id: s.space.id });
  run("tab.select", { id: s.id });
  run("layout.show", { id: "side" });
  run("pane.focus", { pane: s.pane.pane });
  setShared(OPEN, s.id);
  setFull(full);
}
function closeSession() {
  setFull(false);
  run("layout.hide", { id: "side" });
  setShared(OPEN, null);
}

// Full screen hides the board and lets the panel take its width; leaving it puts the dragged width back.
function setFull(on) {
  const was = shared(FULL);
  if (on && !was) {
    setShared(FULL, { px: findNode(layout(), "side")?.size?.px ?? 900 });
    run("layout.hide", { id: "board" });
    run("layout.resize", { id: "side", weight: 1 });
  } else if (!on && was) {
    setShared(FULL, null);
    run("layout.resize", { id: "side", px: was.px });
    run("layout.show", { id: "board" });
  }
}

// GitHub's page for a branch of a repo ("owner/name"); the repo itself on its default branch.
function githubUrl(repo, branch) {
  const base = `https://github.com/${repo}`;
  return !branch || branch === "main" || branch === "master" ? base : `${base}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`;
}

function reveal(path) {
  const platform = window()?.platform;
  if (platform === "windows") return exec("explorer", [path]);
  return exec(platform === "macos" ? "open" : "xdg-open", [path]);
}

function renameSession(s) {
  openOverlay({
    mod: "prompt", kind: "dialog", width: 420,
    props: { title: "Rename session", value: s.tab.named ? s.tab.name : "", hint: "Empty gives it Herdr's own name again.", command: { name: "tab.rename", args: { id: s.id } } },
  });
}

// A new sandbox on the folder, and a session in it. Arguments after the command in `argv` (such as `--resume <id>`)
// are added to the sandbox's own command for its assistant.
async function startSandboxSession({ folder, name, argv, lane, awsProfile = null }) {
  const agent = argv?.[0] === "codex" ? "codex" : "claude";
  const args = ["sandbox", "create", "--dir", folder, "--agent", agent, "--json", ...(awsProfile ? ["--aws-profile", awsProfile] : [])];
  // The first one builds the sandbox image, which takes a few minutes.
  const box = JSON.parse(await kanbarn(args, 30 * 60_000));
  const run = [...box.argv, ...(argv ?? []).slice(1)];
  const spec = JSON.stringify({ machine: box.machine, folder, argv: run, focus: false, ...(name && { tab: name }) });
  // The window hears of a new machine a moment after hc adds it; until then space.new says it has no such machine.
  let r, out;
  for (let i = 0; i < 30; i++) {
    r = await exec("herdr-app", ["do", "space.new", spec]);
    out = JSON.parse(r.stdout || "{}");
    if (!/no machine called/.test(out.error ?? "")) break;
    await exec("node", ["-e", "setTimeout(() => {}, 1000)"], { timeout: 5_000 });
  }
  if (r.code !== 0 || out.error) throw new Error(`The sandbox is ready but its session didn't start: ${out.error || r.stderr.trim()}`);
  if (out.tab && lane) moveTo(out.tab, lane);
  return out;
}

// Starts an assistant in a folder: a new tab in the space that already has that folder, otherwise a new space.
// `made` maps folders to spaces made earlier in the same batch, which spaces() may not list yet.
async function startSession({ folder, name, argv, lane, space: given = null }, made = new Map()) {
  const space = given ?? made.get(folder) ?? spaces().find((s) => !s.machine && s.folder.replace(/\/+$/, "") === folder)?.id;
  const args = space
    ? ["do", "tab.new", JSON.stringify({ space, folder, argv, focus: false, ...(name && { name }) })]
    : ["do", "space.new", JSON.stringify({ folder, argv, focus: false, ...(name && { tab: name }) })];
  const r = await exec("herdr-app", args);
  const out = JSON.parse(r.stdout || "{}");
  if (r.code !== 0 || out.error) throw new Error(out.error || r.stderr.trim() || `herdr-app exited ${r.code}`);
  if (out.space) made.set(folder, out.space);
  if (out.tab && lane) moveTo(out.tab, lane);
  return out;
}

// The board checks .import.json beside this file on every tick and starts the sessions it lists
// ([{name, folder, argv, lane}]). Hidden, so writing it doesn't reload the mod.
async function importSessions() {
  const file = `${appHome()}/mods/${MOD}/.import.json`;
  const text = await readTextFile(file);
  const list = JSON.parse(text || "[]");
  if (!list.length) return;
  // Claimed before anything starts, so a second tick or copy can't start the same sessions again.
  try { await writeTextFile(file, "[]\n", text); } catch { return; }
  const made = new Map();
  const failed = [];
  for (const item of list) {
    try { await (item.sandbox ? startSandboxSession(item) : startSession(item, made)); } catch (e) { failed.push(`${item.name}: ${e.message ?? e}`); }
  }
  notify(failed.length
    ? { title: `Imported ${list.length - failed.length} of ${list.length} sessions`, body: failed.join("\n"), level: "warning" }
    : { title: `Imported ${list.length} sessions`, level: "success" });
}

// What starts a session beside a card, in its checkout and lane, running `argv`: in the card's sandbox if it has one.
const beside = (s, folder, argv) => ({ folder, name: "Project settings", argv, lane: laneOf(s), space: isSandbox(s.space.machine) ? s.space.id : null });

function openSignins() {
  openOverlay({ mod: MOD, kind: "dialog", width: 640, props: { part: "signins" } });
}

function openRoutines(tab = null) {
  openOverlay({ mod: MOD, kind: "dialog", width: 680, props: { part: "routines", ...(tab && { tab }) } });
}

function openHealth() {
  openOverlay({ mod: MOD, kind: "dialog", width: 680, props: { part: "health" } });
}

function newSession() {
  openOverlay({ mod: MOD, kind: "dialog", width: 520, props: { part: "new" } });
}

export default class Kanbarn extends View {
  init(_props, cx) {
    this.part = _props?.part ?? props()?.part;
    this.now = Date.now();
    if (this.part === "board") this.initBoard(cx);
    else if (this.part === "menu" || this.part === "lane") { this.armed = false; if (this.part === "menu") { followRoutines(this, cx); followProjects(this, cx, sessions, { one: () => sessions().find((x) => x.id === props()?.tab) }); } }
    else if (this.part === "new") this.initNew(cx);
    else if (this.part === "top") this.initTop(cx);
    else if (this.part === "signins") { this.handle = cx.focus_handle(); initSignins(this, cx, () => true); }
    else if (this.part === "routines") initRoutinesDialog(this, cx, sessions);
    else if (this.part === "health") { this.handle = cx.focus_handle(); followHealth(this, cx, { every: 0, soon: 0 }); }
    else if (this.part === "project-run") { this.handle = cx.focus_handle(); followProjects(this, cx, sessions, { one: () => dialogCard(sessions) }); }
    else if (this.part === "project") initProject(this, cx, sessions, { beside, agents: knownAgents });
    else cx.timer.every(30_000, (cx) => { this.now = Date.now(); cx.notify(); });
  }

  // Plan usage, asked for every minute; `kanbarn usage` answers from its own cache, so the endpoints are read less often.
  initTop(cx) {
    this.usage = null;
    const read = (cx) => cx.spawn(async (cx) => {
      try { this.usage = JSON.parse(await kanbarn(["usage", "--json"], 30_000)); } catch { /* keep the last numbers */ }
      this.now = Date.now();
      cx.notify();
    });
    if (!checking()) read(cx);
    cx.timer.every(USAGE_MS, read);
    followHealth(this, cx);
    doProjectWork(cx, sessions, startSession);
  }

  // What the routines and health parts borrow from the board's look.
  ui() {
    return { button: (...a) => this.button(...a), chip: (...a) => this.chip(...a), field: (st) => this.field(st), toggle: (...a) => this.toggle(...a), sessions, tildify };
  }

  render(cx) {
    if (this.part === "top") return this.top();
    if (this.part === "signins") return this.signinsDialog();
    if (this.part === "routines") return routinesDialog(this, this.ui());
    if (this.part === "health") return healthDialog(this, this.ui());
    if (this.part === "project") return projectDialog(this, this.ui());
    if (this.part === "project-run") return confirmDialog(this, this.ui());
    if (this.part === "board") return this.board();
    if (this.part === "panel") return this.panel();
    if (this.part === "menu") return this.menu();
    if (this.part === "lane") return this.laneMenu();
    if (this.part === "new") return this.newDialog();
    return div().child(`kanbarn: unknown part ${this.part}`);
  }

  // ---- the board ----------------------------------------------------------------------------------------------

  initBoard(cx) {
    this.prs = new Map(); // "cwd\0branch" -> {at, value, loading}
    this.origins = new Map(); // "machine\0cwd" -> {at, value: "owner/name" | null, loading}
    this.asks = {}; // terminal address -> the question on its screen
    this.asking = false;
    this.quiet = {}; // terminal address -> {since, tool}: a working Claude whose log stands still
    this.handle = cx.focus_handle();
    this.drag = null; // {id, x, y, moved, lane, before}
    this.edit = null; // {id, input}
    followRoutines(this, cx, { poll: true });
    followProjects(this, cx, sessions, { poll: true });
    if (checking()) return;
    // Routines run in Kanbarn's server, so it's started with the board rather than when Reviews first opens.
    cx.spawn(() => ensureServer().catch(() => { /* Health says why */ }));
    if (!shared(LANES)) { setShared(LANES, DEFAULT_LANES); setShared(NEW_LANE, DEFAULT_LANES[0].id); }
    // The layout remembers a shown side panel across reloads; nothing is open yet, so match it.
    if (sideOpen() && !shared(OPEN)) run("layout.hide", { id: "side" });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.timer.every(FOLDERS_MS, (cx) => this.readFolders(cx));
    this.readFolders(cx);
    cx.timer.every(QUIET_READ_MS, (cx) => this.readQuiet(cx));
    cx.timer.every(30_000, (cx) => { this.now = Date.now(); cx.notify(); });
    this.tick(cx);
  }

  tick(cx) {
    this.now = Date.now();
    const list = sessions();
    for (const s of list) {
      if (!s.cwd || !s.branch || s.branch === "main" || s.branch === "master") continue;
      const key = `${s.cwd}\0${s.branch}`;
      const hit = this.prs.get(key);
      if (hit && (hit.loading || Date.now() - hit.at < PR_TTL_MS)) continue;
      const entry = { at: Date.now(), value: hit?.value ?? null, loading: true };
      this.prs.delete(key);
      this.prs.set(key, entry);
      if (this.prs.size > PR_MAX) this.prs.delete(this.prs.keys().next().value);
      cx.spawn(async (cx) => {
        try {
          const r = await exec("gh", ["pr", "list", "--head", s.branch, "--state", "all", "--limit", "1", "--json", "number,state,isDraft,url,title"], { cwd: s.cwd, on: s.space.machine, timeout: 20_000 });
          if (r.code === 0) {
            const p = JSON.parse(r.stdout || "[]")[0];
            entry.value = p ? { number: p.number, state: p.isDraft && p.state === "OPEN" ? "DRAFT" : p.state, url: p.url, title: p.title } : null;
          }
        } catch { /* no gh, or not a GitHub repo */ }
        entry.loading = false;
        cx.notify();
      });
    }
    this.readOrigins(cx, list);
    this.readAsks(cx, list);
    if (Date.now() - (this.swept ?? 0) > SWEEP_MS) { this.swept = Date.now(); cx.spawn(() => this.sweepSandboxes()); }
    if (!this.importing) {
      this.importing = true;
      cx.spawn(async () => {
        await importSessions().catch((e) => notify({ title: "Import failed", body: String(e.message ?? e), level: "error" }));
        this.importing = false;
      });
    }
  }

  // Removes sandboxes whose sessions have all ended: their machine is reachable and has no space left. One that
  // can't be reached (Docker stopped, say) is left alone, since its spaces just aren't listed then.
  async sweepSandboxes() {
    const live = (await exec("hc", ["machine", "ls", "--json"], { timeout: 10_000 }));
    if (live.code !== 0) return;
    const machines = JSON.parse(live.stdout || "{}").machines ?? [];
    if (!machines.some((m) => isSandbox(m.name))) return;
    let list;
    try { list = JSON.parse(await kanbarn(["sandbox", "ls", "--json"])); } catch { return; }
    const used = new Set(spaces().map((sp) => sp.machine).filter(Boolean));
    for (const sb of list) {
      const m = machines.find((x) => x.name === sb.machine);
      if (!m || m.state !== "connected" || used.has(sb.machine)) continue;
      if (Date.now() - Date.parse(sb.createdAt) < SANDBOX_GRACE_MS) continue;
      try { await kanbarn(["sandbox", "rm", sb.id]); } catch (e) { report("Couldn't remove a sandbox")(e); }
    }
  }

  // Where each Claude on this computer is now. If it can't be read, the cards keep what they had.
  readFolders(cx) {
    if (this.foldersReading) return;
    const list = agents().map((a) => a.address);
    this.foldersReading = true;
    cx.spawn(async (cx) => {
      try {
        const { folders: next, notes } = list.length ? JSON.parse(await kanbarn(["agents", ...list, "--json"], 30_000)) : { folders: {}, notes: {} };
        if (JSON.stringify(notes) !== JSON.stringify(shared(NOTES) ?? {})) { setShared(NOTES, notes); cx.notify(); }
        if (JSON.stringify(next) !== JSON.stringify(shared(FOLDERS) ?? {})) { setShared(FOLDERS, next); this.reloadProjects(cx); cx.notify(); }
      } catch { /* as it was */ }
      this.foldersReading = false;
    });
  }

  // Which working Claudes have gone quiet. Each is notified about once, until it writes again.
  readQuiet(cx) {
    const now = Date.now();
    // Nothing is written while the computer sleeps, so that time doesn't count.
    if (this.quietRead && now - this.quietRead > 3 * QUIET_READ_MS) this.woke = now;
    this.quietRead = now;
    if (this.quietReading) return;
    const list = sessions().filter((s) => s.status === "working" && s.agent?.status === "working" && s.agent.app === "claude-code" && !s.space.machine && shows(s, "quiet"));
    if (!list.length) { this.quiet = {}; return; }
    this.quietReading = true;
    cx.spawn(async (cx) => {
      try {
        const got = JSON.parse(await kanbarn(["quiet", ...list.map((s) => s.agent.address), "--json"], 30_000));
        const was = shared(QUIET_TOLD) ?? {};
        const { quiet, told, news } = goneQuiet(list, got, { now: Date.now(), woke: this.woke, told: was });
        for (const s of news) {
          const { since, tool } = quiet[s.agent.address];
          notify({ title: `${s.name} has gone quiet`, body: `Nothing for ${dur(Date.now() - since)}${tool ? `, waiting for ${tool}` : ""}. It may be stuck.`, level: "warning" });
        }
        this.quiet = quiet;
        if (JSON.stringify(told) !== JSON.stringify(was)) setShared(QUIET_TOLD, told);
        cx.notify();
      } catch { /* as it was */ }
      this.quietReading = false;
    });
  }

  // Each folder's GitHub repo, from its origin remote, so a card can link to it.
  readOrigins(cx, list) {
    for (const s of list) {
      if (!s.cwd) continue;
      const key = `${s.space.machine ?? ""}\0${s.cwd}`;
      const hit = this.origins.get(key);
      if (hit && (hit.loading || Date.now() - hit.at < ORIGIN_TTL_MS)) continue;
      const entry = { at: Date.now(), value: hit?.value ?? null, loading: true };
      this.origins.delete(key);
      this.origins.set(key, entry);
      if (this.origins.size > PR_MAX) this.origins.delete(this.origins.keys().next().value);
      cx.spawn(async (cx) => {
        try {
          const r = await exec("git", ["-C", s.cwd, "remote", "get-url", "origin"], { on: s.space.machine, timeout: 10_000 });
          entry.value = r.code === 0 ? parseRepo(r.stdout.trim()) : null;
        } catch { entry.value = null; }
        entry.loading = false;
        cx.notify();
      });
    }
  }

  readAsks(cx, list) {
    if (this.asking) return;
    const blocked = list.filter((s) => s.status === "blocked" && s.agent);
    if (!blocked.length) return;
    this.asking = true;
    cx.spawn(async (cx) => {
      let changed = false;
      for (const s of blocked) {
        let q = "";
        try { q = await question(s.agent.address); } catch { /* no screen */ }
        if (q !== (this.asks[s.agent.address] ?? "")) { this.asks[s.agent.address] = q; changed = true; }
      }
      this.asking = false;
      if (changed) cx.notify();
    });
  }

  board() {
    return this.laneBoard();
  }

  // The board's frame: scrolls sideways, closes the open session on Esc or a click outside a card.
  frame(columns, list, open) {
    const t = theme();
    return div().id("board").size_full().flex().flex_row().overflow_x_scrollbar()
      .track_focus(this.handle)
      .on_window_mouse_move((e, cx) => {
        const d = this.drag;
        if (!d) return;
        if (e.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
        if (!d.moved && Math.hypot(e.position.x - d.x, e.position.y - d.y) > DRAG_PX) { d.moved = true; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => { if (this.drag) { this.drag = null; cx.notify(); } })
      .on_key_down((e, cx) => { if (e.key === "escape" && open) { closeSession(); cx.stop_propagation(); } })
      // Clicking the board, not a card, closes the open session, like clicking outside a dialog.
      .on_mouse_down("left", () => { this.handle.focus(); if (open) closeSession(); })
      .children(columns)
      .when(!list.length, (el) => el.child(v_flex().flex_1().items_center().justify_center().gap(10)
        .child(div().text_size(14).text_color(t.muted).child("No sessions yet."))
        .child(this.button("empty-new", "New session", true, () => newSession()))));
  }

  // `lane` makes it a drop target: a dragged card lands above the card under the pointer, or at the end.
  column(key, header, items, open, empty = "No sessions here.", lane = null) {
    const t = theme();
    const d = this.drag?.moved && lane ? this.drag : null;
    const target = d?.lane === lane;
    return v_flex().id(`col-${key}`).w(300).flex_none().h_full().min_h(0).gap(8).px(10).pt(12)
      .border_r(1).border_color(t.border)
      .when(target, (el) => el.bg(t.hover))
      .when(Boolean(lane), (el) => el
        .on_mouse_move((_e, cx) => {
          if (!this.drag?.moved || this.drag.lane === lane) return;
          Object.assign(this.drag, { lane, before: null });
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => {
          const dr = this.drag;
          if (!dr?.moved || dr.lane !== lane) return;
          this.drag = null;
          place(dr.id, lane, dr.before);
          cx.notify();
        }))
      .child(header)
      .child(v_flex().id(`cards-${key}`).w_full().flex_1().min_h(0).gap(8).pb(12).overflow_y_scrollbar()
        .children(items.map((s) => this.card(s, open === s.id, lane)))
        .when(!items.length, (el) => el.child(div().py(14).text_size(12).text_color(t.dim).child(empty))));
  }

  count(n) {
    const t = theme();
    return div().flex_none().px(6).rounded(8).bg(t.raised).text_size(11).text_color(t.muted).child(String(n));
  }

  more(id, action) {
    const t = theme();
    return div().id(id).flex_none().px(6).rounded(4).text_size(14).text_color(t.muted)
      .hover((st) => st.bg(t.raised).text_color(t.foreground)).active((st) => st.bg(tint(t.foreground, PRESSED)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(); })
      .child("⋯");
  }

  laneBoard() {
    const t = theme();
    const list = sessions();
    const ls = lanes();
    const cards = shared(CARDS) ?? {};
    // A tab seen for the first time stays in the lane it started in, even if the new-session lane changes later.
    const unplaced = list.filter((s) => !(s.id in cards));
    if (unplaced.length && !checking()) {
      const lane = newLane();
      setShared(CARDS, { ...cards, ...Object.fromEntries(unplaced.map((s) => [s.id, lane])) });
    }
    const order = Array.isArray(shared(ORDER)) ? shared(ORDER) : [];
    const rank = (s) => { const i = order.indexOf(s.id); return i < 0 ? Infinity : i; };
    const byLane = new Map(ls.map((l) => [l.id, []]));
    for (const s of [...list].sort((a, b) => rank(a) - rank(b))) byLane.get(laneOf(s, cards))?.push(s);
    setAgentOrder(ls.flatMap((l) => byLane.get(l.id)).filter((s) => s.agent).map((s) => s.agent.address));
    const open = sideOpen() ? shared(OPEN) : null;

    this.takeEdit();
    const editing = (l) => this.edit?.id === l.id;
    const header = (l, n) => h_flex().h(22).flex_none().gap(8).items_center().px(2)
      .when(editing(l), (el) => el.child(div().flex_1().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.key === "escape") { this.edit?.cancel(); cx.stop_propagation(); cx.notify(); } })
        .child(Input.new(this.edit.input).h(24).px(6).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))))
      .when(!editing(l), (el) => el
        .child(div().id(`lane-name-${l.id}`).min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground)
          .on_click((e, cx) => { if (e.click_count === 2) { this.startEdit(l); cx.notify(); } })
          .child(l.name))
        .child(this.count(n))
        .when(newLane() === l.id, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("new sessions")))
        .child(div().flex_1())
        .child(this.more(`lane-more-${l.id}`, () => openOverlay({ mod: MOD, kind: "popup", width: 240, height: 8 * 30 + 24, props: { part: "lane", lane: l.id } }))));
    const add = v_flex().id("lane-add").w(180).flex_none().h_full().px(10).pt(12)
      .child(div().id("lane-add-btn").px(8).py(5).rounded(6).text_size(12.5).text_color(t.muted).cursor_pointer()
        .hover((st) => st.bg(t.hover).text_color(t.foreground)).active((st) => st.bg(tint(t.foreground, PRESSED)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); addLane(); })
        .child("+ Add lane"));
    return this.frame([...ls.map((l) => this.column(l.id, header(l, byLane.get(l.id).length), byLane.get(l.id), open, "No sessions here.", l.id)), add], list, open);
  }

  // The lane menu's Rename (and a new lane) asks through shared state; the board owns the input.
  takeEdit() {
    const id = shared(EDIT_LANE);
    if (!id || checking()) return;
    setShared(EDIT_LANE, null);
    const l = lanes().find((x) => x.id === id);
    if (l) this.startEdit(l);
  }

  startEdit(l) {
    const input = InputState.new({ value: l.name });
    const finish = (save) => {
      if (this.edit?.input !== input) return;
      const name = input.value().trim();
      if (save && name) setLanes(lanes().map((x) => (x.id === l.id ? { ...x, name } : x)));
      this.edit = null;
      this.handle.focus();
    };
    input.on("submit", (_e, cx) => { finish(true); cx.notify(); });
    input.on("blur", (_e, cx) => { finish(true); cx.notify(); });
    this.edit = { id: l.id, input, cancel: () => finish(false) };
    input.focus();
  }

  // What a card's agent is up to: the pill's word and color, whether you've yet to see it, and since when.
  state(s) {
    const t = theme();
    if (s.status === "blocked") return { word: "Needs you", color: t.blocked, fresh: true, at: changedAt(s) };
    if (s.status === "working") return { word: "Working", color: t.working, spins: true, at: s.tab.working_since };
    if (yourTurn(s)) return { word: "Your turn", color: t.done, fresh: s.status === "done", at: changedAt(s) };
    if (s.status === "done") return { word: "Finished", color: t.done, fresh: true }; // without "your turn", until it's looked at
    if (!s.agent) return { word: s.program?.shell ? "Shell" : s.program?.name || "Terminal", color: t.dim };
    return null;
  }

  // Filled until you've seen it, tinted after.
  pill(state) {
    const t = theme();
    return h_flex().flex_none().h(19).px(7).gap(5).rounded(10).items_center().bg(state.fresh ? state.color : tint(state.color, "24"))
      .when(Boolean(state.spins), (el) => el.child(spinner(10, state.color)))
      .child(div().text_size(11).font_semibold().text_color(state.fresh ? t.background : state.color).child(state.word));
  }

  // What's worth reading before opening the card: its question, or what its agent said last, and anything odd.
  words(s) {
    const t = theme();
    const out = [];
    const note = s.agent ? shared(NOTES)?.[s.agent.address] : null;
    const text = (id, color, words, lines = 2) => div().id(`${id}-${s.id}`).w_full().max_h(17 * lines).overflow_hidden().whitespace_normal().line_height(1.4).text_size(12).text_color(color).tooltip(words).child(words);
    if (s.status === "blocked" && this.asks[s.agent?.address]) out.push(text("ask", t.foreground, this.asks[s.agent.address], 3));
    if (s.status === "working") {
      const q = shows(s, "quiet") ? quietNow(this.quiet, s) : null;
      if (q) out.push(text("quiet", t.blocked, `Quiet for ${dur(this.now - q.since)}${q.tool ? `, waiting for ${q.tool}` : ""}`));
    }
    if (!compact() && (s.status === "done" || s.status === "idle")) {
      if (note?.msg) out.push(text("said", t.muted, note.msg));
      if (note?.shell) out.push(text("shell", t.dim, "A command it started still runs"));
    }
    return out;
  }

  // Where it works, on one line: machine, folder and branch. The folder's whole path is in its tooltip.
  place(s) {
    const t = theme();
    const mono = (el) => el.font_family("JetBrains Mono").text_size(11);
    const name = s.cwd === home() ? "~" : s.cwd?.split(/[\\/]/).filter(Boolean).pop();
    const path = `${tildify(s.cwd)}${s.cwd !== s.started ? ` · started in ${tildify(s.started)}` : ""}`;
    return h_flex().w_full().min_w(0).gap(6).items_center()
      .when(Boolean(s.space.machine), (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent).child(isSandbox(s.space.machine) ? "⬢ sandbox" : `⬢ ${s.space.machine}`)))
      .when(Boolean(name), (el) => el.child(mono(div()).id(`path-${s.id}`).flex_shrink_0().max_w(s.branch ? 120 : 240).truncate().text_color(t.muted)
        .tooltip(s.space.machine ? path : `${path}\n${window()?.platform === "macos" ? "Show in Finder" : "Open the folder"}`)
        .when(!s.space.machine, (el) => el.cursor_pointer().hover((st) => st.text_color(t.foreground)).active((st) => st.opacity(0.6))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); reveal(s.cwd); }))
        .child(name)))
      .when(Boolean(s.branch), (el) => el.child(mono(div()).id(`branch-${s.id}`).min_w(0).truncate().text_color(t.dim).tooltip(s.branch).child(`⎇ ${s.branch}`)));
  }

  // Keeps a clicked button lit for a moment, so that a quick click shows too.
  light(id, cx) {
    this.lit = id;
    const n = this.litCount = (this.litCount ?? 0) + 1;
    cx.notify();
    cx.timer.after(LIT_MS, (cx) => { if (this.litCount === n) { this.lit = null; cx.notify(); } });
  }

  // A small button on a card. It swallows the press, so it neither opens the card nor starts a drag.
  action(id, children, run, tip) {
    const t = theme();
    const pressed = (el) => el.bg(tint(t.foreground, PRESSED)).text_color(t.foreground);
    return h_flex().id(id).flex_none().h(22).px(6).gap(4).rounded(6).items_center()
      .text_size(11.5).text_color(t.muted).cursor_pointer().when(this.lit !== id, (el) => el.hover((st) => st.bg(t.raised).text_color(t.foreground)))
      .active(pressed).when(this.lit === id, pressed)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.light(id, cx); run(cx); })
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .children(children);
  }

  // The PR and the GitHub repo ("owner/name") of a card, as far as they're known.
  onGithub(s) {
    const pr = s.branch ? this.prs.get(`${s.cwd}\0${s.branch}`)?.value : null;
    const repo = s.cwd ? this.origins.get(`${s.space.machine ?? ""}\0${s.cwd}`)?.value : null;
    return { pr, repo };
  }

  actions(s) {
    const t = theme();
    const { pr, repo } = this.onGithub(s);
    const out = [];
    const target = pr && prOf(pr.url);
    if (target && shows(s, "review")) out.push(this.action(`review-${s.id}`, [div().child("Review")], () => openReview(target).catch(report("Couldn't open the reviewer")), "Open the PR in Kanbarn's reviewer"));
    if (repo && shows(s, "github")) out.push(this.action(`gh-${s.id}`, [div().child("GitHub"), div().text_color(t.muted).child("↗")], () => openUrl(githubUrl(repo, s.branch)), `${repo}${s.branch ? ` at ${s.branch}` : ""} on GitHub`));
    if (s.cwd && !s.space.machine && shows(s, "vscode")) out.push(this.action(`code-${s.id}`, [div().child("VS Code")], () => exec("code", ["-n", s.cwd])));
    out.push(...projectActions(this, s, (...a) => this.action(...a), sessions));
    return out.length ? h_flex().flex_wrap().gap(2).mx(-6).mt(2).pt(5).border_t(1).border_color(t.border).children(out) : null;
  }

  // The PR, in its state's color, beside the pill.
  prChip(s) {
    const { pr } = this.onGithub(s);
    if (!pr || !shows(s, "pr")) return null;
    const color = (isLight(theme().surface) ? PR_COLORS_LIGHT : PR_COLORS)[pr.state] ?? theme().dim;
    return h_flex().id(`pr-${s.id}`).flex_none().h(19).px(7).gap(5).rounded(10).items_center().bg(tint(color, this.lit === `pr-${s.id}` ? "60" : "1c")).cursor_pointer()
      .when(this.lit !== `pr-${s.id}`, (el) => el.hover((st) => st.bg(tint(color, "38")))).active((st) => st.bg(tint(color, "60")))
      .tooltip(pr.title ? `${pr.title}: open the PR on GitHub` : "Open the PR on GitHub")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.light(`pr-${s.id}`, cx); openUrl(pr.url); })
      .child(div().text_size(11).text_color(color).child(`#${pr.number} ${pr.state.toLowerCase()}`));
  }

  glyph(s) {
    const t = theme();
    const p = s.program;
    if (p?.icon) return p.tint ? svg(p.icon).size(14).flex_none().text_color(t.muted) : image(p.icon).w(14).h(14).flex_none();
    return null;
  }

  card(s, isOpen, lane = null) {
    const t = theme();
    const d = this.drag;
    const lifted = d?.moved && d.id === s.id;
    const marker = d?.moved && lane && d.lane === lane && d.before === s.id && d.id !== s.id;
    const state = this.state(s);
    const needs = s.status === "blocked";
    const pr = this.prChip(s);
    const time = state?.at ? dur(this.now - state.at) : null;
    const small = compact();
    return v_flex().id(`card-${s.id}`).w_full().flex_none().gap(7).px(12).py(10).rounded(10)
      .bg(t.surface).border(1).border_color(isOpen ? t.accent : needs ? tint(t.blocked, "99") : t.border)
      .cursor_pointer().hover((st) => st.bg(t.hover)).active((st) => st.bg(t.raised))
      .when(lifted, (el) => el.opacity(0.45))
      .when(marker, (el) => el.border_t(2).border_color(t.accent))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (lane) this.drag = { id: s.id, x: e.position.x, y: e.position.y, moved: false, lane, before: null };
      })
      .when(Boolean(lane), (el) => el.on_mouse_move((_e, cx) => {
        const dr = this.drag;
        if (!dr?.moved || (dr.lane === lane && dr.before === s.id)) return;
        Object.assign(dr, { lane, before: s.id });
        cx.notify();
      }))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        // A drag that ends on the card it started from isn't a click.
        if (this.drag?.moved) return;
        this.drag = null;
        openSession(s);
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(s); })
      .child(h_flex().w_full().gap(7).items_center()
        .children([this.glyph(s)].filter(Boolean))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(s.name))
        .when(Boolean(time), (el) => el.child(div().flex_none().text_size(11).text_color(needs ? t.blocked : t.dim).child(time)))
        .child(this.more(`more-${s.id}`, () => this.openMenu(s))))
      .children(state || pr ? [h_flex().w_full().gap(6).items_center().children([state && this.pill(state), pr].filter(Boolean))] : [])
      .children(this.words(s))
      .children([cardLine(this, s), projectLine(s)].filter(Boolean))
      .when(!small, (el) => el.child(this.place(s)).children([this.actions(s)].filter(Boolean)));
  }

  openMenu(s) {
    const { pr, repo } = this.onGithub(s);
    const items = 7 + lanes().length + (repo ? 1 : 0) + (pr ? 1 : 0) + (pr && prOf(pr.url) ? 1 : 0) + menuActions(this, s).length + (endNote(s, sessions) ? 1 : 0);
    openOverlay({ mod: MOD, kind: "popup", width: 230, height: items * 30 + 24, props: { part: "menu", tab: s.id, repo: repo ?? null, pr: pr && { number: pr.number, url: pr.url } } });
  }

  // ---- the card menu ------------------------------------------------------------------------------------------

  menu() {
    const t = theme();
    const p = props() ?? {};
    const s = sessions().find((x) => x.id === p.tab);
    const done = () => closeOverlay(p.overlay);
    if (!s) return div().p(10).text_size(12).text_color(t.dim).child("This session has ended.");
    const item = (id, label, action, danger) => div().id(id).w_full().px(10).py(6).rounded(6).text_size(12.5)
      .text_color(danger ? t.ansi1 : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover)).active((st) => st.bg(tint(t.foreground, PRESSED)))
      .on_click((_e, cx) => action(cx)).child(label);
    const sep = () => div().h(1).my(4).mx(6).bg(t.border);
    const current = laneOf(s);
    const note = endNote(s, sessions);
    return v_flex().id("menu").w_full().p(6).bg(t.popover).text_color(t.foreground)
      .child(item("m-open", "Open", () => { done(); openSession(s); }))
      .child(item("m-rename", "Rename…", () => { done(); renameSession(s); }))
      .when(Boolean(s.cwd), (el) => el.child(item("m-code", "Open in VS Code", () => { done(); exec("code", ["-n", s.cwd]); })))
      .when(Boolean(p.repo), (el) => el.child(item("m-github", "Open on GitHub", () => { done(); openUrl(githubUrl(p.repo, s.branch)); })))
      .when(Boolean(p.pr), (el) => el.child(item("m-pr", `Open PR #${p.pr?.number}`, () => { done(); openUrl(p.pr.url); })))
      .when(Boolean(p.pr && prOf(p.pr.url)), (el) => el.child(item("m-review", `Review PR #${p.pr?.number}`, () => { done(); openReview(prOf(p.pr.url)).catch(report("Couldn't open the reviewer")); })))
      .child(item("m-routine", routinesOf(this, s.id).length ? "Edit routine…" : "Add a routine…", () => { done(); openRoutines(s.id); }))
      .when(hasProject(s), (el) => el.child(item("m-project", "Project settings…", () => { done(); openProject(s); })))
      .children(menuActions(this, s).map((a) => item(a.id, a.label, (cx) => { done(); a.run(cx); })))
      .child(sep())
      .children(lanes().filter((l) => l.id !== current).map((l) => item(`m-lane-${l.id}`, `Move to ${l.name}`, () => { done(); place(s.id, l.id); })))
      .child(sep())
      .child(item("m-close", this.armed ? [note && `${note}.`, "Click again to end it"].filter(Boolean).join(" ") : "End session…", (cx) => {
        if (!this.armed) { this.armed = true; cx.notify(); return; }
        done();
        if (shared(OPEN) === s.id) closeSession();
        stopWithLast(s, sessions);
        // A sandbox's space ends with its last session, and the board then removes the sandbox.
        if (isSandbox(s.space.machine) && s.space.tabs.length === 1) run("space.close", { id: s.space.id, confirmed: true });
        else run("tab.close", { id: s.id, confirmed: true });
      }, true));
  }

  // ---- a lane's menu --------------------------------------------------------------------------------------------

  laneMenu() {
    const t = theme();
    const p = props() ?? {};
    const ls = lanes();
    const i = ls.findIndex((x) => x.id === p.lane);
    const l = ls[i];
    const done = () => closeOverlay(p.overlay);
    if (!l) return div().p(10).text_size(12).text_color(t.dim).child("This lane is gone.");
    const item = (id, label, action, danger) => div().id(id).w_full().px(10).py(6).rounded(6).text_size(12.5)
      .text_color(danger ? t.ansi1 : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover)).active((st) => st.bg(tint(t.foreground, PRESSED)))
      .on_click((_e, cx) => action(cx)).child(label);
    const sep = () => div().h(1).my(4).mx(6).bg(t.border);
    const swap = (j) => { const next = [...ls]; [next[i], next[j]] = [next[j], next[i]]; setLanes(next); };
    const n = sessions().filter((s) => laneOf(s) === l.id).length;
    return v_flex().id("lane-menu").w_full().p(6).bg(t.popover).text_color(t.foreground)
      .child(item("l-rename", "Rename…", () => { done(); setShared(EDIT_LANE, l.id); }))
      .when(i > 0, (el) => el.child(item("l-left", "Move left", () => { done(); swap(i - 1); })))
      .when(i < ls.length - 1, (el) => el.child(item("l-right", "Move right", () => { done(); swap(i + 1); })))
      .child(item("l-add", "Add a lane after this", () => { done(); addLane(l.id); }))
      .when(newLane() !== l.id, (el) => el.child(item("l-default", "Start new sessions here", () => { done(); setShared(NEW_LANE, l.id); })))
      .when(ls.length > 1, (el) => el.child(sep())
        .child(item("l-delete", this.armed ? `Click again${n ? ` (its ${n} move to ${ls[i > 0 ? i - 1 : 1].name})` : ""}` : "Delete lane…", (cx) => {
          if (!this.armed) { this.armed = true; cx.notify(); return; }
          done();
          deleteLane(l.id);
        }, true)));
  }

  // ---- bars ---------------------------------------------------------------------------------------------------

  top() {
    const t = theme();
    const list = sessions();
    const needs = list.filter((s) => s.status === "blocked").length;
    const working = list.filter((s) => s.status === "working").length;
    const turns = list.filter(yourTurn).length;
    const mac = window()?.platform === "macos";
    const noDrag = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    return h_flex().id("top").size_full().bg(t.chrome).border_b(1).border_color(t.border).items_center().gap(14)
      .pl(mac ? 88 : 16).pr(12)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Kanbarn"))
      .child(h_flex().gap(10).items_center()
        .when(needs > 0, (el) => el.child(h_flex().gap(5).items_center()
          .child(div().w(7).h(7).rounded(4).bg(t.blocked))
          .child(div().text_size(12).text_color(t.blocked).child(`${needs} need${needs === 1 ? "s" : ""} you`))))
        .when(turns > 0, (el) => el.child(h_flex().gap(5).items_center()
          .child(div().w(7).h(7).rounded(4).bg(t.done))
          .child(div().text_size(12).text_color(t.done).child(`${turns} your turn`))))
        .when(working > 0, (el) => el.child(h_flex().gap(5).items_center()
          .child(spinner(10, t.working))
          .child(div().text_size(12).text_color(t.muted).child(`${working} working`)))))
      .child(div().flex_1())
      .children(this.usageMeters())
      .child(healthChip(this, () => openHealth()))
      .child(noDrag(this.button("routines", "Routines", false, () => openRoutines())))
      .child(noDrag(this.button("signins", "Sign-ins", false, () => openSignins())))
      .child(noDrag(this.button("reviews", "Reviews", false, () => openPage("/reviews").catch(report("Couldn't open Reviews")))))
      .child(noDrag(this.button("new-session", "New session", true, () => newSession())));
  }

  usageMeters() {
    const u = this.usage;
    if (!u) return [];
    const ok = (x) => x && !["no_credentials", "auth_error"].includes(x.state) && x.windows;
    const meters = (x, who) => [["5h", x.windows.five_hour], ["7d", x.windows.seven_day]].filter(([, w]) => w).map(([l, w]) => this.meter(`${who}-${l}`, l, w));
    const groups = [ok(u.claude) && ["Claude", meters(u.claude, "claude")], ok(u.chatgpt) && ["ChatGPT", meters(u.chatgpt, "chatgpt")]].filter((g) => g && g[1].length);
    const t = theme();
    // Nothing to draw yet: say why rather than leave a gap (no sign-in shows nothing, as it's nothing to fix here).
    const why = { rate_limited: "Usage: Claude asked to slow down; trying again in 10m", fetch_error: "Usage: couldn't reach Claude" }[u.claude?.state];
    if (!groups.length && why) return [div().id("usage-why").pr(8).text_size(12).text_color(t.dim).child(why)];
    return groups.map(([name, ms]) => h_flex().id(`usage-${name}`).gap(16).items_center().pr(8)
      .when(groups.length > 1, (el) => el.child(div().text_size(12).text_color(t.muted).child(name)))
      .children(ms));
  }

  meter(id, label, w) {
    const t = theme();
    const pct = Math.round(w.utilization);
    const p = w.resetsAt ? pace(label, w, this.now) : null;
    const ahead = p && p.ahead >= 1 ? Math.round(p.ahead) : 0;
    // At a steady rate any lead on even pace runs out before the reset, so red waits for a big lead.
    const color = pct >= 90 || ahead >= 15 ? t.ansi1 : pct >= 70 || ahead ? t.blocked : null;
    let tip = w.resetsAt ? `${label} window, resets in ${until(w.resetsAt, this.now)}` : `${label} window`;
    if (p) {
      tip += `\nEven pace for now: ${Math.round(p.expected)}%`;
      tip += ahead ? `, you're ${ahead}% ahead` : `, you're ${Math.round(-p.ahead)}% under`;
      if (ahead && p.short) tip += `\nAt this rate you run out in ${until(new Date(this.now + p.runsOutIn).toISOString(), this.now)}`;
    }
    const W = 64;
    const mono = (el) => el.font_family("JetBrains Mono").text_size(12);
    return h_flex().id(`meter-${id}`).gap(8).items_center().tooltip(tip)
      .child(mono(div()).text_color(t.dim).child(label))
      .child(div().relative().w(W).h(4).rounded(2).bg(t.border)
        .child(div().absolute().left(0).top(0).h(4).rounded(2).w(Math.round((Math.min(pct, 100) / 100) * W)).bg(color ?? t.muted))
        .when(Boolean(p), (el) => el.child(div().absolute().top(-3).h(10).w(1).left(Math.round((Math.min(p.expected, 100) / 100) * W)).bg(t.foreground))))
      .child(mono(div()).text_color(color ?? t.foreground).child(`${pct}%`))
      .when(ahead > 0, (el) => el.child(mono(div()).text_color(color ?? t.blocked).child(`+${ahead}`)))
      .when(Boolean(w.resetsAt), (el) => el.child(mono(div()).text_color(t.dim).child(until(w.resetsAt, this.now))));
  }

  panel() {
    const t = theme();
    const s = sessions().find((x) => x.id === shared(OPEN));
    const noDrag = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    return h_flex().id("panel").size_full().px(14).gap(10).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().text_size(13.5).font_semibold().text_color(t.foreground).truncate().child(s?.name ?? ""))
      .when(Boolean(s?.cwd), (el) => el.child(div().flex_1().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.dim).child(tildify(s.cwd))))
      .when(!s?.cwd, (el) => el.child(div().flex_1()))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child("Keeps running when closed"))
      .when(hasProject(s), (el) => el.child(noDrag(this.button("panel-project", "⚙ Project", false, () => openProject(s)))))
      .when(Boolean(s?.cwd) && !s?.space.machine, (el) => el.child(noDrag(this.button("panel-code", "Open in VS Code", false, () => exec("code", ["-n", s.cwd])))))
      .child(noDrag(this.button("panel-full", shared(FULL) ? "Exit full screen" : "Full screen", false, () => setFull(!shared(FULL)))))
      .child(noDrag(this.button("panel-close", "✕", false, () => closeSession())));
  }

  // A choice among several, as the dialogs draw them.
  chip(id, text, on, action) {
    const t = theme();
    return h_flex().id(id).h(28).px(10).items_center().rounded(7).border(1)
      .border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised).text_size(12.5).text_color(t.foreground)
      .cursor_pointer().on_click((_e, cx) => { action(cx); cx.notify(); }).child(text);
  }

  toggle(id, on, action) {
    const t = theme();
    return h_flex().id(id).w(30).h(17).px(2).flex_none().items_center().rounded(9).bg(on ? t.accent : t.input).cursor_pointer()
      .when(on, (el) => el.justify_end()).tooltip(on ? "On: click to turn it off" : "Off: click to turn it on")
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(div().w(13).h(13).rounded(7).bg(t.foreground));
  }

  field(state) {
    const t = theme();
    return Input.new(state).h(34).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground);
  }

  button(id, label, primary, action) {
    const t = theme();
    return h_flex().id(id).flex_none().h(28).px(12).items_center().rounded(7).border(1)
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((st) => st.opacity(0.88)).active((st) => st.opacity(0.6))
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(label);
  }

  // ---- New session ----------------------------------------------------------------------------------------------

  initNew(cx) {
    this.name = InputState.new({ value: "" });
    const p = props() ?? {};
    this.folder = InputState.new({ value: tildify(String(shared(LAST_FOLDER) ?? "")) || "~" });
    this.repo = InputState.new({ value: "", placeholder: "Start typing a repo name, or paste a GitHub link" });
    this.repoOpen = false;
    this.repoError = null;
    this.check = null; // checkRepoFolder's answer for what's typed now
    this.checkSeq = 0;
    this.confirmed = false; // Start pressed once over a warning
    this.status = null;
    this.sandboxed = false;
    this.noGithubOk = false; // Start pressed once for a sandbox without GitHub
    this.awsProfile = null;
    this.lane = newLane();
    this.withRoutine = false; // a routine for the new card, set up below the lane
    this.routinePrompt = InputState.new({ value: "", placeholder: "A command such as /school-briefing, or a prompt" });
    // Both always offered: a sandbox has both built in, even when this computer has only one.
    this.agentsList = [
      { key: "claude", name: "Claude", run: ["claude"], installed: null },
      { key: "codex", name: "ChatGPT (Codex)", run: ["codex"], installed: null },
    ];
    this.agent = this.agentsList[0];
    this.error = null;
    this.busy = false;
    this.handle = cx.focus_handle();
    initSignins(this, cx, () => this.sandboxed);
    this.name.on("submit", (_e, cx) => this.create(cx));
    this.folder.on("submit", (_e, cx) => this.create(cx));
    this.repo.on("submit", (_e, cx) => { this.repoOpen = false; this.create(cx); });
    this.repo.on("focus", (_e, cx) => { this.repoOpen = true; cx.notify(); });
    // Late enough that a click on a suggestion lands first.
    this.repo.on("blur", (_e, cx) => cx.timer.after(200, (cx) => { this.repoOpen = false; cx.notify(); }));
    this.repo.on("change", (_e, cx) => { this.repoOpen = true; this.recheck(cx); });
    this.folder.on("change", (_e, cx) => {
      // A GitHub link pasted where the folder goes is meant for the repo field.
      const v = this.folder.value();
      if (looksLikeUrl(v) && parseRepo(v)) { this.repo.set_value(parseRepo(v)); this.folder.set_value(this.folderBefore ?? "~"); }
      else this.folderBefore = v;
      this.recheck(cx);
    });
    this.folderBefore = this.folder.value();
    this.name.focus();
    cx.timer.after(400, () => this.name.focus());
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const known = await knownAgents();
        for (const a of this.agentsList) {
          const k = known.find((x) => x.key === a.key);
          a.installed = Boolean(k?.installed);
          if (k?.installed) a.run = k.run;
        }
      } catch { /* left unknown: Start then just tries */ }
      cx.notify();
    });
    cx.spawn(async (cx) => {
      try { await loadRepos(); } catch (e) { this.repoError = String(e.message ?? e); }
      cx.notify();
    });
  }

  toggleSandbox(cx) {
    this.sandboxed = !this.sandboxed;
    this.noGithubOk = false;
    this.error = null;
    if (this.sandboxed) readSignins(this, cx);
    cx.notify();
  }

  folderPath() {
    return expand(this.folder.value().trim()).replace(/\/+$/, "") || home();
  }

  // Checks the repo against the folder once typing pauses; a later keystroke wins over an earlier answer.
  recheck(cx) {
    const seq = ++this.checkSeq;
    this.confirmed = false;
    const repo = parseRepo(this.repo.value());
    if (!repo) { this.check = null; cx.notify(); return; }
    cx.timer.after(400, (cx) => cx.spawn(async (cx) => {
      if (seq !== this.checkSeq) return;
      let check;
      try { check = await checkRepoFolder(repo, this.folderPath()); } catch (e) { check = { level: "block", notes: [{ level: "block", text: String(e.message ?? e) }] }; }
      if (seq !== this.checkSeq) return;
      this.check = { ...check, repo, folder: this.folderPath() };
      cx.notify();
    }));
    cx.notify();
  }

  create(cx) {
    if (this.busy) return;
    const folder = this.folderPath();
    const typed = this.repo.value().trim();
    const repo = parseRepo(typed);
    if (typed && !repo) { this.error = "Give the repo as owner/name or a GitHub link."; cx.notify(); return; }
    const name = this.name.value().trim() || (repo ? repoName(repo) : "");
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (repo) {
          // Checked again at Start, so a stale answer from before the last keystroke never decides.
          const check = { ...(await checkRepoFolder(repo, folder)), repo, folder };
          this.check = check;
          if (check.level === "block") throw new Error("Pick another folder first (see above).");
          if (check.level === "warn" && !this.confirmed) {
            this.confirmed = true;
            this.busy = false;
            cx.notify();
            return;
          }
          if (check.mode === "clone") {
            this.status = `Cloning ${repo}…`;
            cx.notify();
            await cloneInto(repo, folder);
          }
        }
        const lane = this.lane;
        const routine = this.withRoutine ? { prompt: this.routinePrompt.value().trim(), when: this.schedule.input.value().trim() } : null;
        if (routine && !routine.prompt) throw new Error("Say what the routine types, or turn the routine off.");
        if (routine && this.schedule.read && !this.schedule.read.ok) throw new Error(`The routine's schedule: ${this.schedule.read.error}`);
        if (!this.sandboxed && this.agent.installed === false) throw new Error(`${this.agent.name} isn't installed on this computer: pick In a sandbox, or install it first.`);
        if (this.sandboxed) {
          const r = ready(this, this.agent.key);
          if (!r.known) throw new Error("Still reading the sign-ins; try again in a moment.");
          if (!r.assistant) throw new Error(`Sign ${NAMES[this.agent.key]} in under Sign-ins first, or the sandbox's ${NAMES[this.agent.key]} won't work.`);
          if (!r.github && !this.noGithubOk) {
            this.noGithubOk = true;
            this.busy = false;
            cx.notify();
            return;
          }
        }
        let started;
        if (this.sandboxed) {
          this.status = "Starting the sandbox…";
          cx.notify();
          started = await startSandboxSession({ folder, name, argv: [this.agent.key === "codex" ? "codex" : "claude"], lane, awsProfile: this.awsProfile });
        } else {
          started = await startSession({ folder, name, argv: this.agent?.run ?? ["claude"], lane });
        }
        if (routine && started?.tab) {
          const cardName = name || folder.split(/[\\/]/).filter(Boolean).pop() || folder;
          try {
            await kanbarn(["routines", "add", "--name", cardName, "--when", routine.when, "--prompt", routine.prompt, "--card", started.tab, "--card-name", cardName, "--json"], 20_000);
            // Shown on the new card at once, not at the board's next poll.
            await refreshRoutines().catch(() => {});
          } catch (e) { report("The session started, but its routine wasn't saved")(e); }
        }
        setShared(LAST_FOLDER, folder);
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e.message ?? e);
        this.busy = false;
        this.status = null;
        cx.notify();
      }
    });
  }

  newDialog() {
    const t = theme();
    const p = props() ?? {};
    const label = (text) => div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child(text);
    const field = (state) => this.field(state);
    const choice = (...a) => this.chip(...a);
    return v_flex().id("new").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
      .w_full().p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("New session"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(label("Name (optional)"))
      .child(field(this.name))
      .child(label("GitHub repo (optional)"))
      .child(field(this.repo))
      .when(this.repoOpen, (el) => el.child(this.repoList()))
      .when(!this.repoOpen && !this.repo.value().trim(), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.dim)
        .child("Leave empty to start in a folder as it is. Pick one of your repos, type owner/name, or paste any GitHub link: it's cloned into the folder below (the folder itself, not a subfolder).")))
      .child(label("Folder"))
      .child(h_flex().gap(8).child(div().flex_1().child(field(this.folder)))
        .child(this.button("browse", "Browse…", false, (cx) => cx.spawn(async (cx) => {
          const dir = await pickFolder({ prompt: "Choose" });
          if (dir) { this.folder.set_value(tildify(dir)); cx.notify(); }
        }))))
      .when(Boolean(this.check) || (Boolean(parseRepo(this.repo.value())) && !this.check), (el) => el.child(this.checkNotes()))
      .child(label("Assistant"))
      .child(h_flex().gap(8).children(this.agentsList.map((a) => choice(`agent-${a.key}`, a.name, this.agent.key === a.key, () => { this.agent = a; this.error = null; }))))
      .when(this.agent.installed === false && !this.sandboxed, (el) => el.child(h_flex().pt(8).gap(10).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.blocked).child(this.agent.key === "codex"
          ? "Codex isn't installed on this computer. A sandbox has it built in; or install it here with: npm install -g @openai/codex"
          : `${this.agent.name} isn't installed on this computer. A sandbox has it built in.`))
        .child(this.button("use-sandbox", "Run in a sandbox", false, (cx) => this.toggleSandbox(cx)))))
      .child(label("Where it runs"))
      .child(h_flex().gap(8)
        .child(choice("run-host", "On this computer", !this.sandboxed, () => { if (this.sandboxed) this.sandboxed = false; }))
        .child(h_flex().id("run-sandbox").h(28).px(10).items_center().rounded(7).border(1)
          .border_color(this.sandboxed ? t.accent : t.input).bg(this.sandboxed ? t.selected : t.raised).text_size(12.5).text_color(t.foreground)
          .cursor_pointer().on_click((_e, cx) => { if (!this.sandboxed) this.toggleSandbox(cx); }).child("In a sandbox")))
      .when(this.sandboxed, (el) => el.child(this.sandboxNotes()))
      .child(label("Lane"))
      .child(h_flex().flex_wrap().gap(8).children(lanes().map((l) => choice(`lane-${l.id}`, l.name, this.lane === l.id, () => { this.lane = l.id; }))))
      .child(label("Routine (optional)"))
      .child(h_flex().gap(8)
        .child(choice("routine-off", "None", !this.withRoutine, () => { this.withRoutine = false; }))
        .child(h_flex().id("routine-on").h(28).px(10).items_center().rounded(7).border(1)
          .border_color(this.withRoutine ? t.accent : t.input).bg(this.withRoutine ? t.selected : t.raised).text_size(12.5).text_color(t.foreground)
          .cursor_pointer().on_click((_e, cx) => {
            if (!this.schedule) initSchedule(this, cx);
            this.withRoutine = true;
            cx.notify();
          }).child("Run something on a schedule")))
      .when(this.withRoutine && Boolean(this.schedule), (el) => el.child(v_flex().pt(8).gap(8)
        .child(div().text_size(11.5).text_color(t.dim).child("Typed into this session on a schedule, after /clear. Manage it later under Routines."))
        .child(field(this.routinePrompt).font_family("JetBrains Mono"))
        .child(scheduleFields(this, this.ui()))))
      .when(Boolean(this.error), (el) => el.child(div().pt(12).text_size(12).text_color(t.ansi1).child(this.error)))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(this.button("new-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(this.button("new-create", this.status ?? (this.busy ? "Starting…" : this.confirmed ? "Start anyway" : this.sandboxed && this.noGithubOk ? "Start without GitHub" : "Start"), true, (cx) => this.create(cx))));
  }

  // What a sandbox is, and what it will be able to use: the broker's sign-ins, and an AWS profile if you pick one.
  sandboxNotes() {
    const t = theme();
    const line = (text, c = t.dim) => div().text_size(11.5).text_color(c).child(text);
    const box = v_flex().pt(8).gap(8)
      .child(line("A Docker container that sees only this folder. The assistant can do what it likes in there without reaching the rest of your computer. It ends when its last session ends."))
      .child(line("It signs in through Kanbarn's broker, never your own logins:", t.muted))
      .child(signinsPanel(this, [this.agent.key, "github"]));
    const r = ready(this, this.agent.key);
    if (r.known && (!r.assistant || !r.github)) {
      const missing = !r.assistant
        ? `${NAMES[this.agent.key]} isn't signed in for sandboxes, so the sandbox's ${NAMES[this.agent.key]} won't work.`
        : "GitHub isn't signed in for sandboxes, so git push and gh won't work in there.";
      box.child(h_flex().gap(10).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.blocked).child(`${missing} Sign in under Sign-ins first (top right of the board).`))
        .child(this.button("go-signins", "Go to Sign-ins", true, () => { closeOverlay(props().overlay); openSignins(); })));
    }
    if (this.noGithubOk) box.child(line("Start again to go ahead without GitHub; a sign-in made later reaches the sandbox within a minute.", t.blocked));
    const profiles = this.si?.data?.aws?.profiles ?? [];
    if (profiles.length) {
      const pick = (id, text, value) => h_flex().id(id).h(24).px(8).items_center().rounded(6).border(1)
        .border_color(this.awsProfile === value ? t.accent : t.input).bg(this.awsProfile === value ? t.selected : t.raised)
        .text_size(11.5).text_color(t.foreground).cursor_pointer().on_click((_e, cx) => { this.awsProfile = value; cx.notify(); }).child(text);
      box.child(line("AWS: short-lived keys for one of your profiles, or none:", t.muted))
        .child(h_flex().flex_wrap().gap(6).child(pick("aws-none", "None", null)).children(profiles.map((p) => pick(`aws-${p}`, p, p))));
    }
    return box;
  }

  // The Sign-ins dialog: the broker's sign-ins, which every sandbox uses, to check, sign in, renew or sign out.
  signinsDialog() {
    const t = theme();
    const p = props() ?? {};
    const aws = this.si.data?.aws;
    return v_flex().id("signins").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
      .w_full().p(18).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Sign-ins for sandboxes"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(12).text_color(t.muted).child("Sandboxes never see your own logins. They use these, which Kanbarn's broker keeps apart from yours (in ~/.kanbarn), and running sandboxes pick up a change within a minute."))
      .child(signinsPanel(this, ["claude", "codex", "github"], (...a) => this.button(...a)))
      .when(Boolean(aws), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(aws.installed
        ? `AWS: ${aws.profiles.length} profile${aws.profiles.length === 1 ? "" : "s"} on this computer; New session lets a sandbox use one, with short-lived keys.`
        : "AWS: the aws CLI isn't installed on this computer, so sandboxes get no AWS keys.")))
      .child(h_flex().justify_end().child(this.button("signins-close", "Done", true, () => closeOverlay(p.overlay))));
  }

  repoList() {
    const t = theme();
    const login = cachedRepos()?.login;
    const hits = matchRepos(this.repo.value());
    const box = v_flex().id("repo-list").mt(4).p(4).rounded(8).border(1).border_color(t.border).bg(t.background);
    if (this.repoError) return box.child(div().p(6).text_size(11.5).text_color(t.dim).child(`Couldn't list your repos (${this.repoError}); type owner/name or paste a link.`));
    if (!cachedRepos()) return box.child(div().p(6).text_size(11.5).text_color(t.dim).child("Loading the repos you can reach…"));
    if (!hits.length) return box.child(div().p(6).text_size(11.5).text_color(t.dim).child("None of your repos match; any owner/name or link still works."));
    return box.children(hits.map((r) => {
      const [owner] = r.name.split("/");
      return h_flex().id(`repo-${r.name}`).gap(8).px(8).py(5).rounded(6).items_center().cursor_pointer().hover((st) => st.bg(t.hover)).active((st) => st.opacity(0.6))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.repo.set_value(r.name); this.repoOpen = false; this.recheck(cx); })
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(repoName(r.name)))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(owner === login ? "yours" : owner))
        .when(r.private, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("private")));
    }));
  }

  checkNotes() {
    const t = theme();
    const c = this.check;
    const box = v_flex().pt(8).gap(4);
    if (!c || c.repo !== parseRepo(this.repo.value())) return box.child(div().text_size(11.5).text_color(t.dim).child("Checking the folder…"));
    const color = { ok: t.dim, warn: t.blocked, block: t.ansi1 };
    return box
      .children(c.notes.map((n, i) => div().id(`note-${i}`).text_size(11.5).text_color(color[n.level]).child(n.text)))
      .when(Boolean(c.suggest), (el) => el.child(h_flex().gap(6).items_center()
        .child(div().text_size(11.5).text_color(t.dim).child("Use"))
        .child(div().id("use-suggest").px(6).rounded(4).bg(t.raised).font_family("JetBrains Mono").text_size(11).text_color(t.accent).cursor_pointer()
          .hover((st) => st.opacity(0.8)).active((st) => st.opacity(0.6))
          .on_click((_e, cx) => { this.folder.set_value(tildify(c.suggest)); this.recheck(cx); })
          .child(tildify(c.suggest)))
        .child(div().text_size(11.5).text_color(t.dim).child("instead?"))))
      .when(this.confirmed && c.level === "warn", (el) => el.child(div().text_size(11.5).text_color(t.blocked).child("Press Start anyway if that's what you want.")));
  }
}
