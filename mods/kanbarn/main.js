// Kanbarn: a kanban board of agent sessions, as a Herdr layout. One mod draws every part; props().part says which: "top" (the title bar),
// "board" (columns of session cards), "panel" (the open session's header), "menu" (a card's menu), "space" (a
// column's menu) and "new" (the New session dialog). A session is a Herdr tab. The layout's `columns` option picks
// what a column is: a Herdr space (a folder, or a machine's), or one of the board's own lanes in shared state.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  spaces, agents, panes, run, props, exec, shared, setShared, theme, window, home, readTextFile, openOverlay,
  closeOverlay, pickFolder, knownAgents, layout, checking, setAgentOrder, appHome, writeTextFile, notify, layoutOptions,
} from "herdr";
import { kanbarn, kanbarnInTab, openPage, openReview, openUrl, prOf } from "./local.js";
import { parseRepo, looksLikeUrl, repoName, cachedRepos, loadRepos, matchRepos, checkRepoFolder, cloneInto } from "./repos.js";

const MOD = "kanbarn";
const LANES = "kanbarn.lanes"; // [{id, name}]
const NEW_LANE = "kanbarn.newLane"; // the lane new sessions start in
const CARDS = "kanbarn.cards"; // tab id -> lane id
const OPEN = "kanbarn.open"; // the tab shown in the side panel
const LAST_FOLDER = "kanbarn.lastFolder";
const PARKED = "kanbarn.parked"; // space ids folded into the Parked column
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
const isSandbox = (machine) => /^sbx-[0-9a-f]{8}$/.test(machine ?? "");

// Shows an error from a button's work, which has nowhere else to say it.
const report = (title) => (e) => notify({ title, body: String(e?.message ?? e), level: "error" }); // a lane the menu asked the board to rename inline
const DRAG_PX = 6;
const DEFAULT_LANES = [
  { id: "ready", name: "Ready" }, { id: "doing", name: "In progress" }, { id: "review", name: "Review" }, { id: "done", name: "Done" },
];
const PR_TTL_MS = 60_000;
const PR_MAX = 200;
const TICK_MS = 5000;
const PR_COLORS = { OPEN: "#53cf91", DRAFT: "#8a898e", MERGED: "#a690e8", CLOSED: "#e0707f" };

const findNode = (node, id) => (node?.id === id ? node : (node?.children ?? []).reduce((f, c) => f ?? findNode(c, id), null));
const sideOpen = () => { const n = findNode(layout(), "side"); return Boolean(n && !n.hidden); };
const spinner = (size, color) => svg(`mods/${MOD}/spinner.svg`).size(size).flex_none().text_color(color).spin(900);
const expand = (p) => p.replace(/^~(?=\/|\\|$)/, home());
const option = (key, fallback) => layoutOptions()?.[key] ?? fallback;
const bySpace = () => option("columns", "lanes") === "spaces";
const parked = () => new Set(Array.isArray(shared(PARKED)) ? shared(PARKED) : []);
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

// What a blocked agent asks: the lowest line on its screen that reads as a question.
async function question(address) {
  const r = await exec("hc", ["read", address]);
  if (r.code !== 0) return "";
  const lines = r.stdout.split("\n").map((l) => l.replace(/^[\s│┃╭╰╮╯─━❯›>⎿⏺●•◆□☐✳*]+/u, "").trim()).reverse();
  const q = lines.find((l) => l.length >= 10 && /\p{L}/u.test(l) && /\?(\s|\)|$)/.test(l) && !l.startsWith("?") && !/shortcuts/i.test(l));
  return !q ? "" : q.length > 140 ? `${q.slice(0, 139)}…` : q;
}

// Every tab with a terminal is a session card. Its folder and branch are its lead pane's: the agent's, else the first.
function sessions() {
  const byTab = new Map();
  for (const p of panes()) {
    if (!p.terminal) continue;
    if (!byTab.has(p.tab)) byTab.set(p.tab, []);
    byTab.get(p.tab).push(p);
  }
  const agentOf = new Map();
  for (const a of agents()) if (!agentOf.has(a.tab)) agentOf.set(a.tab, a);
  const out = [];
  for (const s of spaces()) {
    for (const t of s.tabs) {
      const ps = byTab.get(t.id);
      if (!ps) continue;
      const a = agentOf.get(t.id) ?? null;
      const lead = (a && ps.find((p) => p.terminal === a.address)) ?? ps[0];
      out.push({
        id: t.id, tab: t, space: s, agent: a, pane: lead, status: t.status,
        name: t.named ? t.name : s.tabs.length > 1 ? `${s.name} · ${t.name}` : s.name,
        cwd: lead.cwd, branch: lead.branch, program: a?.program ?? lead.program,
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

// Starts an assistant in a folder: a new tab in the space that already has that folder, otherwise a new space.
// `made` maps folders to spaces made earlier in the same batch, which spaces() may not list yet.
async function startSession({ folder, name, argv, lane, space: chosen }, made = new Map()) {
  const space = chosen ?? made.get(folder) ?? spaces().find((s) => !s.machine && s.folder.replace(/\/+$/, "") === folder)?.id;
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
    try { await startSession(item, made); } catch (e) { failed.push(`${item.name}: ${e.message ?? e}`); }
  }
  notify(failed.length
    ? { title: `Imported ${list.length - failed.length} of ${list.length} sessions`, body: failed.join("\n"), level: "warning" }
    : { title: `Imported ${list.length} sessions`, level: "success" });
}

// `space` starts it there (a column's New session); otherwise the folder picks the space.
function newSession(space = null) {
  openOverlay({ mod: MOD, kind: "dialog", width: 520, props: { part: "new", space: space?.id ?? null, folder: space?.folder ?? null } });
}

function setParked(spaceId, on) {
  const p = parked();
  if (on) p.add(spaceId); else p.delete(spaceId);
  // Spaces closed since are dropped, so the list stays bounded by the spaces that exist.
  const live = new Set(spaces().map((s) => s.id));
  setShared(PARKED, [...p].filter((id) => live.has(id)));
}

export default class Kanbarn extends View {
  init(_props, cx) {
    this.part = _props?.part ?? props()?.part;
    this.now = Date.now();
    if (this.part === "board") this.initBoard(cx);
    else if (this.part === "menu" || this.part === "space" || this.part === "lane") this.armed = false;
    else if (this.part === "new") this.initNew(cx);
    else if (this.part === "top") this.initTop(cx);
    else cx.timer.every(30_000, (cx) => { this.now = Date.now(); cx.notify(); });
  }

  // Plan usage, read every minute by `kanbarn usage` (the endpoints only allow so many reads).
  initTop(cx) {
    this.usage = null;
    const read = (cx) => cx.spawn(async (cx) => {
      try { this.usage = JSON.parse(await kanbarn(["usage", "--json"], 30_000)); } catch { /* keep the last numbers */ }
      this.now = Date.now();
      cx.notify();
    });
    if (!checking()) read(cx);
    cx.timer.every(USAGE_MS, read);
  }

  render(cx) {
    if (this.part === "top") return this.top();
    if (this.part === "board") return this.board();
    if (this.part === "panel") return this.panel();
    if (this.part === "menu") return this.menu();
    if (this.part === "space") return this.spaceMenu();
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
    this.handle = cx.focus_handle();
    this.drag = null; // {id, x, y, moved, lane, before}
    this.edit = null; // {id, input}
    if (checking()) return;
    // Boards from before the rename kept their state under "overwatch."; carried over once.
    if (!shared(LANES) && shared("overwatch.lanes")) {
      for (const key of [LANES, NEW_LANE, CARDS, ORDER, PARKED, LAST_FOLDER]) {
        const old = shared(key.replace(/^kanbarn\./, "overwatch."));
        if (old != null) setShared(key, old);
      }
    }
    if (!shared(LANES)) cx.spawn(async () => this.seedLanes());
    // The layout remembers a shown side panel across reloads; nothing is open yet, so match it.
    if (sideOpen() && !shared(OPEN)) run("layout.hide", { id: "side" });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.timer.every(30_000, (cx) => { this.now = Date.now(); cx.notify(); });
    this.tick(cx);
  }

  // Starts from Overwatch's own lanes when it's on this machine, so the two boards line up.
  async seedLanes() {
    let lanes = DEFAULT_LANES;
    let first = null;
    try {
      const s = JSON.parse((await readTextFile(`${home()}/.overwatch/settings.json`)) ?? "{}");
      if (Array.isArray(s.lanes) && s.lanes.length) { lanes = s.lanes.map((l) => ({ id: l.id, name: l.name })); first = s.newSessionLane; }
    } catch { /* the defaults */ }
    if (shared(LANES)) return;
    setShared(LANES, lanes);
    setShared(NEW_LANE, first ?? lanes[0].id);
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
    return bySpace() ? this.spaceBoard() : this.laneBoard();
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
      // Clicking the board, not a card, closes the open session, as Overwatch's click outside the terminal does.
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
      .hover((st) => st.bg(t.raised).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(); })
      .child("⋯");
  }

  // One column per Herdr space, in Herdr's order; parked spaces fold into one column at the end.
  spaceBoard() {
    const t = theme();
    const list = sessions();
    const all = spaces();
    const p = parked();
    const shown = all.filter((sp) => !p.has(sp.id));
    const folded = all.filter((sp) => p.has(sp.id));
    const of = (sp) => list.filter((s) => s.space.id === sp.id);
    setAgentOrder(shown.flatMap(of).filter((s) => s.agent).map((s) => s.agent.address));
    const open = sideOpen() ? shared(OPEN) : null;
    const header = (sp, n) => v_flex().flex_none().gap(2).px(2)
      .child(h_flex().h(22).gap(8).items_center()
        .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(sp.name))
        .child(this.count(n))
        .child(div().flex_1())
        .child(this.more(`space-more-${sp.id}`, () => this.openSpaceMenu(sp))))
      .child(h_flex().gap(6).items_center().min_w(0)
        .when(Boolean(sp.machine), (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent).child(isSandbox(sp.machine) ? "⬢ sandbox" : `⬢ ${sp.machine}`)))
        .child(div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.dim).child(tildify(sp.folder) || "~")));
    const parkedColumn = v_flex().id("col-parked").w(220).flex_none().h_full().gap(6).px(10).pt(12).border_r(1).border_color(t.border)
      .child(h_flex().h(22).gap(8).items_center().px(2)
        .child(div().text_size(13).font_semibold().text_color(t.muted).child("Parked")).child(this.count(folded.length)))
      .children(folded.map((sp) => h_flex().id(`parked-${sp.id}`).gap(8).px(8).py(6).rounded(6).items_center().bg(t.surface)
        .border(1).border_color(t.border).cursor_pointer().hover((st) => st.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openSpaceMenu(sp); })
        .on_click((_e, cx) => { cx.stop_propagation(); setParked(sp.id, false); })
        .child(div().w(7).h(7).flex_none().rounded(4).bg({ working: t.working, blocked: t.blocked, done: t.done }[sp.status] ?? t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(sp.name))
        .child(div().text_size(11).text_color(t.dim).child(String(of(sp).length)))))
      .child(div().pt(4).px(2).text_size(11).text_color(t.dim).child("Click one to bring it back."));
    return this.frame([
      ...shown.map((sp) => this.column(sp.id, header(sp, of(sp).length), of(sp), open, "No sessions in this space.")),
      ...(folded.length ? [parkedColumn] : []),
    ], list, open);
  }

  openSpaceMenu(sp) {
    openOverlay({ mod: MOD, kind: "popup", width: 230, height: 7 * 30 + 24, props: { part: "space", space: sp.id } });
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
        .hover((st) => st.bg(t.hover).text_color(t.foreground))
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

  activity(s) {
    const t = theme();
    if (s.status === "blocked") {
      const q = this.asks[s.agent?.address];
      return div().text_size(12).text_color(t.blocked).truncate().child(q ? `Needs you · ${q}` : "Needs you");
    }
    if (s.status === "working") {
      const since = s.tab.working_since;
      return h_flex().gap(6).items_center().child(spinner(11, t.working))
        .child(div().text_size(12).text_color(t.muted).child(since ? `Working · ${dur(this.now - since)}` : "Working"));
    }
    if (s.status === "done") return div().text_size(12).text_color(t.done).child("Finished");
    if (!s.agent) return div().text_size(12).text_color(t.dim).child(s.program?.shell ? "No agent · shell open" : s.program?.name ?? "");
    return null;
  }

  location(s) {
    const t = theme();
    if (!s.branch) return null;
    return div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.muted).child(`⎇ ${s.branch}`);
  }

  // A small button on a card. It swallows the press, so it neither opens the card nor starts a drag.
  action(id, children, run, tip) {
    const t = theme();
    return h_flex().id(id).flex_none().h(22).px(7).gap(5).rounded(6).items_center().border(1).border_color(t.input).bg(t.raised)
      .text_size(11.5).text_color(t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); run(); })
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .children(children);
  }

  actions(s) {
    const t = theme();
    const pr = s.branch ? this.prs.get(`${s.cwd}\0${s.branch}`)?.value : null;
    const repo = s.cwd ? this.origins.get(`${s.space.machine ?? ""}\0${s.cwd}`)?.value : null;
    const out = [];
    if (pr) {
      out.push(this.action(`pr-${s.id}`, [
        div().w(6).h(6).rounded(3).bg(PR_COLORS[pr.state] ?? t.dim),
        div().child(`#${pr.number} ${pr.state.toLowerCase()}`),
        div().text_color(t.muted).child("↗"),
      ], () => openUrl(pr.url), pr.title ? `${pr.title}: open the PR on GitHub` : "Open the PR on GitHub"));
    }
    const target = pr && prOf(pr.url);
    if (target) out.push(this.action(`review-${s.id}`, [div().child("Review")], () => openReview(target).catch(report("Couldn't open the reviewer")), "Open the PR in Kanbarn's reviewer"));
    if (repo) out.push(this.action(`gh-${s.id}`, [div().child("GitHub"), div().text_color(t.muted).child("↗")], () => openUrl(githubUrl(repo, s.branch)), `${repo}${s.branch ? ` at ${s.branch}` : ""} on GitHub`));
    if (s.cwd && !s.space.machine) out.push(this.action(`code-${s.id}`, [div().child("VS Code")], () => exec("code", ["-n", s.cwd])));
    return h_flex().flex_wrap().gap(6).pt(3).children(out);
  }

  glyph(s) {
    const t = theme();
    const p = s.program;
    if (p?.icon) return p.tint ? svg(p.icon).size(14).flex_none().text_color(t.muted) : image(p.icon).w(14).h(14).flex_none();
    return div().w(14).h(14).flex_none();
  }

  card(s, isOpen, lane = null) {
    const t = theme();
    const d = this.drag;
    const lifted = d?.moved && d.id === s.id;
    const marker = d?.moved && lane && d.lane === lane && d.before === s.id && d.id !== s.id;
    const color = { working: t.working, blocked: t.blocked, done: t.done, idle: t.idle }[s.status] ?? t.dim;
    const dot = s.status === "blocked"
      ? div().w(8).h(8).flex_none().rounded(4).bg(color).loop("opacity", { from: 0.35, to: 1, period: 1200 })
      : div().w(8).h(8).flex_none().rounded(4).when(Boolean(s.agent), (el) => el.bg(color)).when(!s.agent, (el) => el.border(1).border_color(t.dim));
    const activity = this.activity(s);
    const location = this.location(s);
    return v_flex().id(`card-${s.id}`).w_full().flex_none().gap(5).px(11).py(9).rounded(8)
      .bg(s.status === "blocked" ? t.raised : t.surface).border(1).border_color(isOpen ? t.accent : t.border)
      .cursor_pointer().hover((st) => st.bg(t.hover))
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
      .child(h_flex().w_full().gap(8).items_center()
        .child(dot)
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(s.name))
        .child(this.more(`more-${s.id}`, () => this.openMenu(s))))
      .children(activity ? [activity] : [])
      .children(location && !compact() ? [location] : [])
      // By space, the column already says where; a session only names its folder when it has wandered off.
      .when(!compact() && (!bySpace() || tildify(s.cwd) !== tildify(s.space.folder)), (el) => el.child(h_flex().gap(6).items_center().min_w(0)
        .child(this.glyph(s))
        .when(Boolean(s.space.machine) && !bySpace(), (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent).child(isSandbox(s.space.machine) ? "⬢ sandbox" : `⬢ ${s.space.machine}`)))
        .child(div().id(`path-${s.id}`).min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.dim)
          .when(!s.space.machine, (el) => el.cursor_pointer().hover((st) => st.text_color(t.foreground)).tooltip(window()?.platform === "macos" ? "Show in Finder" : "Open the folder")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); reveal(s.cwd); }))
          .child(tildify(s.cwd)))))
      .when(!compact(), (el) => el.child(this.actions(s)));
  }

  openMenu(s) {
    const items = 5 + (bySpace() ? 0 : lanes().length);
    openOverlay({ mod: MOD, kind: "popup", width: 230, height: items * 30 + 24, props: { part: "menu", tab: s.id } });
  }

  // ---- the card menu ------------------------------------------------------------------------------------------

  menu() {
    const t = theme();
    const p = props() ?? {};
    const s = sessions().find((x) => x.id === p.tab);
    const done = () => closeOverlay(p.overlay);
    if (!s) return div().p(10).text_size(12).text_color(t.dim).child("This session has ended.");
    const item = (id, label, action, danger) => div().id(id).w_full().px(10).py(6).rounded(6).text_size(12.5)
      .text_color(danger ? t.ansi1 : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => action(cx)).child(label);
    const sep = () => div().h(1).my(4).mx(6).bg(t.border);
    const current = bySpace() ? null : laneOf(s);
    return v_flex().id("menu").w_full().p(6).bg(t.popover).text_color(t.foreground)
      .child(item("m-open", "Open", () => { done(); openSession(s); }))
      .child(item("m-rename", "Rename…", () => { done(); renameSession(s); }))
      .when(Boolean(s.cwd), (el) => el.child(item("m-code", "Open in VS Code", () => { done(); exec("code", ["-n", s.cwd]); })))
      .child(sep())
      .when(!bySpace(), (el) => el
        .children(lanes().filter((l) => l.id !== current).map((l) => item(`m-lane-${l.id}`, `Move to ${l.name}`, () => { done(); place(s.id, l.id); })))
        .child(sep()))
      .child(item("m-close", this.armed ? "Click again to end it" : "End session…", (cx) => {
        if (!this.armed) { this.armed = true; cx.notify(); return; }
        done();
        if (shared(OPEN) === s.id) closeSession();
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
      .text_color(danger ? t.ansi1 : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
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

  // ---- a column's menu (by space) ------------------------------------------------------------------------------

  spaceMenu() {
    const t = theme();
    const p = props() ?? {};
    const all = spaces();
    const sp = all.find((x) => x.id === p.space);
    const done = () => closeOverlay(p.overlay);
    if (!sp) return div().p(10).text_size(12).text_color(t.dim).child("This space has closed.");
    const item = (id, label, action, danger) => div().id(id).w_full().px(10).py(6).rounded(6).text_size(12.5)
      .text_color(danger ? t.ansi1 : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => action(cx)).child(label);
    const sep = () => div().h(1).my(4).mx(6).bg(t.border);
    const isParked = parked().has(sp.id);
    const at = all.indexOf(sp) + 1; // space.move counts from 1
    return v_flex().id("space-menu").w_full().p(6).bg(t.popover).text_color(t.foreground)
      .child(item("s-new", "New session here…", () => { done(); newSession(sp); }))
      .child(item("s-rename", "Rename…", () => {
        done();
        openOverlay({ mod: "prompt", kind: "dialog", width: 420, props: { title: "Rename space", value: sp.named ? sp.name : "", hint: "Empty names it after its folder again.", command: { name: "space.rename", args: { id: sp.id } } } });
      }))
      .when(at > 1, (el) => el.child(item("s-left", "Move left", () => { done(); run("space.move", { id: sp.id, index: at - 1 }); })))
      .when(at < all.length, (el) => el.child(item("s-right", "Move right", () => { done(); run("space.move", { id: sp.id, index: at + 1 }); })))
      .child(item("s-park", isParked ? "Unpark" : "Park", () => { done(); setParked(sp.id, !isParked); }))
      .child(sep())
      .child(item("s-close", this.armed ? "Click again to end its sessions" : "Close space…", (cx) => {
        if (!this.armed) { this.armed = true; cx.notify(); return; }
        done();
        if (sp.tabs.some((tb) => tb.id === shared(OPEN))) closeSession();
        run("space.close", { id: sp.id, confirmed: true });
      }, true));
  }

  // ---- bars ---------------------------------------------------------------------------------------------------

  top() {
    const t = theme();
    const list = sessions();
    const needs = list.filter((s) => s.status === "blocked").length;
    const working = list.filter((s) => s.status === "working").length;
    const mac = window()?.platform === "macos";
    const noDrag = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    return h_flex().id("top").size_full().bg(t.chrome).border_b(1).border_color(t.border).items_center().gap(14)
      .pl(mac ? 88 : 16).pr(12)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Kanbarn"))
      .child(h_flex().gap(10).items_center()
        .when(needs > 0, (el) => el.child(h_flex().gap(5).items_center()
          .child(div().w(7).h(7).rounded(4).bg(t.blocked))
          .child(div().text_size(12).text_color(t.blocked).child(`${needs} need${needs === 1 ? "s" : ""} you`))))
        .when(working > 0, (el) => el.child(h_flex().gap(5).items_center()
          .child(spinner(10, t.working))
          .child(div().text_size(12).text_color(t.muted).child(`${working} working`)))))
      .child(div().flex_1())
      .children(this.usageMeters())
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
      .when(Boolean(s?.cwd) && !s?.space.machine, (el) => el.child(noDrag(this.button("panel-code", "Open in VS Code", false, () => exec("code", ["-n", s.cwd])))))
      .child(noDrag(this.button("panel-full", shared(FULL) ? "Exit full screen" : "Full screen", false, () => setFull(!shared(FULL)))))
      .child(noDrag(this.button("panel-close", "✕", false, () => closeSession())));
  }

  button(id, label, primary, action) {
    const t = theme();
    return h_flex().id(id).flex_none().h(28).px(12).items_center().rounded(7).border(1)
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((st) => st.opacity(0.88))
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(label);
  }

  // ---- New session ----------------------------------------------------------------------------------------------

  initNew(cx) {
    this.name = InputState.new({ value: "" });
    const p = props() ?? {};
    this.space = p.space ?? null;
    this.spaceFolder = p.folder ? tildify(p.folder) : null;
    this.folder = InputState.new({ value: this.spaceFolder ?? (tildify(String(shared(LAST_FOLDER) ?? "")) || "~") });
    this.repo = InputState.new({ value: "", placeholder: "Start typing a repo name, or paste a GitHub link" });
    this.repoOpen = false;
    this.repoError = null;
    this.check = null; // checkRepoFolder's answer for what's typed now
    this.checkSeq = 0;
    this.confirmed = false; // Start pressed once over a warning
    this.status = null;
    this.sandboxed = false;
    this.broker = null; // `kanbarn status`, read when Sandbox is ticked: {claude, codex, github, aws} or {error}
    this.awsProfile = null;
    this.lane = newLane();
    // Both always offered: a sandbox has both built in, even when this computer has only one.
    this.agentsList = [
      { key: "claude", name: "Claude", run: ["claude"], installed: null },
      { key: "codex", name: "ChatGPT (Codex)", run: ["codex"], installed: null },
    ];
    this.agent = this.agentsList[0];
    this.error = null;
    this.busy = false;
    this.handle = cx.focus_handle();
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
    if (this.sandboxed) this.readBroker(cx);
    cx.notify();
  }

  readBroker(cx) {
    this.broker = null;
    cx.spawn(async (cx) => {
      try { this.broker = JSON.parse(await kanbarn(["status", "--json"])); } catch (e) { this.broker = { error: String(e.message ?? e) }; }
      cx.notify();
    });
  }

  // Signs the broker in, in a terminal shown beside the board: Claude's sign-in asks you to paste a code back.
  signIn(kind, cx) {
    cx.spawn(async () => {
      try {
        const tab = await kanbarnInTab(["login", kind], `Sign in to ${kind} for sandboxes`);
        closeOverlay(props().overlay);
        run("tab.select", { id: tab });
        run("layout.show", { id: "side" });
        setShared(OPEN, tab);
      } catch (e) { report("Couldn't start the sign-in")(e); }
    });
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
        const lane = bySpace() ? null : this.lane;
        if (!this.sandboxed && this.agent.installed === false) throw new Error(`${this.agent.name} isn't installed on this computer: pick In a sandbox, or install it first.`);
        if (this.sandboxed) {
          this.status = "Starting the sandbox…";
          cx.notify();
          // The first one builds the sandbox image, which takes a few minutes.
          const args = ["sandbox", "create", "--dir", folder, "--agent", this.agent?.key === "codex" ? "codex" : "claude", "--json", ...(this.awsProfile ? ["--aws-profile", this.awsProfile] : [])];
          const box = JSON.parse(await kanbarn(args, 30 * 60_000));
          const r = await exec("herdr-app", ["do", "space.new", JSON.stringify({ machine: box.machine, folder, argv: box.argv, focus: false, ...(name && { tab: name }) })]);
          const out = JSON.parse(r.stdout || "{}");
          if (r.code !== 0 || out.error) throw new Error(`The sandbox is ready but its session didn't start: ${out.error || r.stderr.trim()}`);
          if (out.tab && lane) moveTo(out.tab, lane);
        } else {
          // A column's own space, unless the folder was changed to somewhere else.
          const space = this.space && tildify(folder) === this.spaceFolder?.replace(/\/+$/, "") ? this.space : undefined;
          await startSession({ folder, name, argv: this.agent?.run ?? ["claude"], lane, space });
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
    const field = (state) => Input.new(state).h(34).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground);
    const choice = (id, text, on, action) => h_flex().id(id).h(28).px(10).items_center().rounded(7).border(1)
      .border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised).text_size(12.5).text_color(t.foreground)
      .cursor_pointer().on_click((_e, cx) => { action(); cx.notify(); }).child(text);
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
      .when(!parseRepo(this.repo.value()), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.dim).child(this.space
        ? `Starts in ${spaces().find((x) => x.id === this.space)?.name ?? "this space"}; a different folder picks its own space.`
        : "A folder that already has a space gets a new tab there; otherwise a new space.")))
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
      .when(!bySpace(), (el) => el.child(label("Lane"))
        .child(h_flex().flex_wrap().gap(8).children(lanes().map((l) => choice(`lane-${l.id}`, l.name, this.lane === l.id, () => { this.lane = l.id; })))))
      .when(Boolean(this.error), (el) => el.child(div().pt(12).text_size(12).text_color(t.ansi1).child(this.error)))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(this.button("new-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(this.button("new-create", this.status ?? (this.busy ? "Starting…" : this.confirmed ? "Start anyway" : "Start"), true, (cx) => this.create(cx))));
  }

  // What a sandbox is, and what it will be able to use: the broker's sign-ins, and an AWS profile if you pick one.
  sandboxNotes() {
    const t = theme();
    const b = this.broker;
    const line = (id, text, color = t.dim) => div().id(id).text_size(11.5).text_color(color).child(text);
    const box = v_flex().pt(8).gap(5)
      .child(line("sbx-what", "A Docker container that sees only this folder. The assistant can do what it likes in there without reaching the rest of your computer. It ends when its last session in this space ends."));
    if (!b) return box.child(line("sbx-wait", "Checking the broker's sign-ins…"));
    if (b.error) return box.child(line("sbx-err", `Kanbarn's server isn't set up: ${b.error}`, t.ansi1));
    const agent = this.agent?.key === "codex" ? "codex" : "claude";
    const who = { claude: "Claude", codex: "ChatGPT", github: "GitHub" };
    const row = (kind, ok, okText, missing) => h_flex().gap(8).items_center()
      .child(div().w(7).h(7).rounded(4).flex_none().bg(ok ? t.done : t.blocked))
      .child(div().flex_1().text_size(11.5).text_color(ok ? t.dim : t.foreground).child(ok ? okText : missing))
      .when(!ok, (el) => el.child(this.button(`sbx-sign-${kind}`, "Sign in…", false, (cx) => this.signIn(kind, cx))));
    const a = b[agent];
    box.child(div().pt(2).text_size(11.5).text_color(t.muted).child("It signs in through Kanbarn's broker, never your own logins:"))
      .child(row(agent, a?.signedIn, `${who[agent]}: ${a?.email ?? "signed in"}`, `${who[agent]}: not signed in yet. The sandbox's ${who[agent]} would ask you to log in inside it.`))
      .child(row("github", b.github?.signedIn, `GitHub: ${b.github?.login ?? "signed in"} (git push and gh work in there)`, "GitHub: not signed in, so git push and gh won't work in there."));
    const profiles = b.aws?.profiles ?? [];
    if (profiles.length) {
      const pick = (id, text, value) => h_flex().id(id).h(24).px(8).items_center().rounded(6).border(1)
        .border_color(this.awsProfile === value ? t.accent : t.input).bg(this.awsProfile === value ? t.selected : t.raised)
        .text_size(11.5).text_color(t.foreground).cursor_pointer().on_click((_e, cx) => { this.awsProfile = value; cx.notify(); }).child(text);
      box.child(div().pt(2).text_size(11.5).text_color(t.muted).child("AWS: short-lived keys for one of your profiles, or none:"))
        .child(h_flex().flex_wrap().gap(6).child(pick("aws-none", "None", null)).children(profiles.map((p) => pick(`aws-${p}`, p, p))));
    }
    return box;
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
      return h_flex().id(`repo-${r.name}`).gap(8).px(8).py(5).rounded(6).items_center().cursor_pointer().hover((st) => st.bg(t.hover))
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
          .hover((st) => st.opacity(0.8))
          .on_click((_e, cx) => { this.folder.set_value(tildify(c.suggest)); this.recheck(cx); })
          .child(tildify(c.suggest)))
        .child(div().text_size(11.5).text_color(t.dim).child("instead?"))))
      .when(this.confirmed && c.level === "warn", (el) => el.child(div().text_size(11.5).text_color(t.blocked).child("Press Start anyway if that's what you want.")));
  }
}
