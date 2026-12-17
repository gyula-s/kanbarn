// A project's own settings on the board: what its .kanbarn.yml gives a card (Start and Stop for its dev server, its
// links) and the Project settings dialog. Kanbarn's server reads and changes the file and runs the dev server
// (server/lib/project.js); this side only asks it through the `kanbarn project` command.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { checking, closeOverlay, exec, layoutOptions, notify, openOverlay, props, setShared, shared, theme, window } from "herdr";
import { isSandbox, kanbarn, openUrl } from "./local.js";

const POLL_MS = 10_000;
// What each card's folder has, read by the board and shared with every part: "machine|folder" -> the server's answer. (No
// NUL between them, as elsewhere in Maps: shared state cuts a key off at one.)
const PROJECTS = "kanbarn.projects";
// Herdr ends everything a closed dialog or menu had started. So the parts only ask, and the title bar, which is always
// there, does it: what's asked for, what's under way (checkout -> "start", "stop", "save", "turn" or "setup"), and what
// a dialog still has to hear (id -> its error, or null).
const WORK = "kanbarn.projectWork";
const BUSY = "kanbarn.projectBusy";
const HEARD = "kanbarn.projectHeard";
// How many of those are done. A read that began before the last of them may have the state from before it.
const DONE = "kanbarn.projectDone";
const DOING = { start: "Starting the dev server", stop: "Stopping the dev server", save: "Saving the settings", turn: "Saving the settings", setup: "Starting a session" };
const WORK_MS = 200;
const CARD_LINKS = 3;
const ARMED_MS = 5_000;
const keyOf = (s) => `${s.space.machine ?? ""}|${s.cwd}`;
const here = (s) => Boolean(s?.cwd) && (!s.space.machine || isSandbox(s.space.machine));
const at = (s) => ["--dir", s.cwd, ...(s.space.machine ? ["--machine", s.space.machine] : [])];
const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** What a card's project gives it, or null: not read yet, or a folder Kanbarn can't see (`unseen`). */
export function projectOf(s) {
  const p = here(s) ? shared(PROJECTS)?.[keyOf(s)] : null;
  return p?.server && (!p.run || p.scope || p.run.error) ? p : null; // one kept from an older Kanbarn is read again first
}
const unseen = (s) => shared(PROJECTS)?.[keyOf(s)] === false;
// Cards in one checkout have one dev server and one file, so one thing at a time there; others don't wait for it.
const placeOf = (s) => `${s.space.machine ?? ""}|${projectOf(s)?.root ?? s.cwd}`;
const busyWith = (s) => shared(BUSY)?.[placeOf(s)] ?? null;
const without = (key, name) => setShared(key, Object.fromEntries(Object.entries(shared(key) ?? {}).filter(([k]) => k !== name)));

// Asks the title bar for something in a card's checkout, unless something is under way there; `after` waits for that
// instead. `work` is {args} for `kanbarn project`, or {session} to start one. Its id, for a dialog that wants to hear how
// it went; or null.
let asked = 0;
function ask(s, word, work, { hear = false, after = false } = {}) {
  const place = placeOf(s);
  const busy = shared(BUSY)?.[place];
  if (busy && !after) return null;
  const id = `${Date.now()}-${asked++}`;
  if (!busy) setShared(BUSY, { ...shared(BUSY), [place]: word });
  setShared(WORK, [...(shared(WORK) ?? []), { id, place, word, hear, name: s.name, ...work }]);
  return id;
}
const stillBusy = (s) => `${DOING[busyWith(s)] ?? "Something"} is still under way here: try again in a moment.`;

// Whether a session other than `id` is in a checkout. One whose folder isn't read yet counts by its path, if at all.
const sharesCheckout = (sessions, { id, root, machine }, unread = true) => sessions().some((x) => {
  if (x.id === id || !here(x) || (x.space.machine ?? null) !== machine) return false;
  const p = projectOf(x);
  if (!p && !unread) return false;
  return p ? p.root === root : x.cwd === root || x.cwd.startsWith(`${root.replace(/[\\/]$/, "")}${root.includes("\\") ? "\\" : "/"}`);
});

/** The title bar's part: does what the others ask for. `start` starts a session. */
export function doProjectWork(cx, sessions, start) {
  if (checking()) return;
  // Left from a window that closed halfway, but a server whose last session ended has still to be stopped.
  const left = (shared(WORK) ?? []).filter((job) => job.lastOf);
  for (const key of [BUSY, HEARD, DONE]) setShared(key, null);
  setShared(WORK, left.length ? left : null);
  const doing = new Set(); // the checkouts something is under way in: one thing at a time there, in the order asked
  // Until one isn't overtaken, so what follows goes by how things are now.
  const readAll = async () => { for (let i = 0; i < 5 && !await refresh(sessions); i++); };
  const work = async (cx, job) => {
    let error = null;
    try {
      if (job.lastOf) {
        await readAll().catch(() => { /* then by their paths */ });
        if (!sharesCheckout(sessions, job.lastOf)) await kanbarn(["project", ...job.args, "--json"], 90_000);
      } else if (job.session) {
        await start(job.session);
        notify({ title: `Setting up ${baseName(job.session.folder)}`, body: "It's on a new card, in the same lane.", level: "success" });
      } else await kanbarn(["project", ...job.args, "--json"], 90_000);
    } catch (e) { error = String(e.message ?? e); }
    setShared(DONE, (shared(DONE) ?? 0) + 1);
    await readAll().catch(() => { /* the next poll says why */ });
    without(BUSY, job.place);
    doing.delete(job.place);
    if (job.hear) {
      setShared(HEARD, { ...shared(HEARD), [job.id]: error });
      await cx.sleep(1_000);
      if (!Object.hasOwn(shared(HEARD) ?? {}, job.id)) return;
      without(HEARD, job.id); // the dialog has closed
    }
    if (error) notify({ title: `${job.name}: ${job.word === "setup" ? "Set up" : job.word} failed`, body: error, level: "error" });
  };
  cx.timer.every(WORK_MS, (cx) => {
    const jobs = shared(WORK) ?? [];
    const now = jobs.filter((job) => !doing.has(job.place) && doing.add(job.place));
    if (!now.length) return;
    setShared(WORK, jobs.filter((job) => !now.includes(job)));
    for (const job of now) {
      if (shared(BUSY)?.[job.place] !== job.word) setShared(BUSY, { ...shared(BUSY), [job.place]: job.word });
      cx.spawn((cx) => work(cx, job));
    }
  });
}

/** Whether a card can have project settings: its files are on this computer (a sandbox's are). */
export const hasProject = here;

// Herdr's Settings → Look, for every project that doesn't say itself.
const byDefault = (key) => (layoutOptions()?.[key] ?? "show") === "show";
/** Whether cards have a button ("github", "pr", "review" or "vscode"): its project's own setting, or else Herdr's. */
export const showsButton = (s, key) => projectOf(s)?.card?.[key] ?? byDefault(key);
const BUTTONS = [["github", "GitHub"], ["pr", "PR and its status"], ["review", "Review (Kanbarn's reviewer)"], ["vscode", "VS Code"]];

/** Reads every card's project into shared state, or only the card `one`. Whether it did: not when it was overtaken. */
async function refresh(sessions, one = null) {
  const cards = [...new Map((one ? [one] : sessions()).filter(here).map((s) => [keyOf(s), s])).values()];
  const done = shared(DONE) ?? 0;
  const list = cards.length ? JSON.parse(await kanbarn(["project", "cards", JSON.stringify(cards.map((s) => ({ dir: s.cwd, machine: s.space.machine ?? null }))), "--json"], 30_000)) : [];
  if ((shared(DONE) ?? 0) !== done) return false; // overtaken: whatever was done reads them again itself
  const read = Object.fromEntries(cards.map((s, i) => [keyOf(s), list[i] ?? false]));
  const next = one ? { ...shared(PROJECTS), ...read } : read;
  if (JSON.stringify(next) !== JSON.stringify(shared(PROJECTS) ?? {})) setShared(PROJECTS, next);
  return true;
}

/** Gives a part what it needs to act on projects; the board also keeps them fresh (`poll`). */
export function followProjects(view, cx, sessions, { poll = false, one = () => null } = {}) {
  view.projectArmed = null; // {card, server}: Start was pressed once while that server runs in another checkout
  view.projectsError = null;
  view.reloadProjects = (cx) => cx.spawn(async (cx) => {
    if (view.projectsReading) return;
    view.projectsReading = true;
    try { await refresh(sessions, one()); view.projectsError = null; } catch (e) {
      const said = view.projectsError;
      view.projectsError = String(e.message ?? e);
      // Once, not at every try: until it works again the cards show what was read last.
      if (poll && !said) notify({ title: "Couldn't read the projects' settings", body: view.projectsError, level: "warning" });
    }
    view.projectsReading = false;
    cx.notify();
  });
  // Runs `kanbarn project <args>` for a card; in a dialog, `done` is called when it worked.
  view.projectAct = (cx, s, word, args, done = () => {}) => {
    const id = ask(s, word, { args: [...args, ...at(s)] }, { hear: view.part === "project" });
    if (view.part === "project") {
      view.projectError = id ? null : stillBusy(s);
      if (id) view.projectWaits = { id, done };
    } else if (!id) notify({ title: s.name, body: stillBusy(s), level: "info" });
    cx.notify();
  };
  if (checking()) return;
  view.reloadProjects(cx);
  if (poll) cx.timer.every(POLL_MS, (cx) => view.reloadProjects(cx));
}

export function openProject(s) {
  openOverlay({ mod: "kanbarn", kind: "dialog", width: 620, props: { part: "project", tab: s.id } });
}

/** Stops a checkout's dev server as its last session ends; nothing else on the board would show it. */
export function stopWithLast(s, sessions) {
  if (isSandbox(s.space.machine) && !sessions().some((x) => x.id !== s.id && x.space.machine === s.space.machine)) return; // it goes with its sandbox
  const p = projectOf(s);
  const of = p && { id: s.id, root: p.root, machine: s.space.machine ?? null };
  if (!p || (p.server.state !== "running" && busyWith(s) !== "start") || sharesCheckout(sessions, of, false)) return;
  // After what's under way there, which may be starting it, or a session that will need it: so it's looked at again then.
  ask(s, "stop", { args: ["stop", ...at(s)], lastOf: of }, { after: true });
}

// Whether a link has something to open: one on localhost needs the dev server, if it's Kanbarn that starts it.
const linkLive = (p, run, l) => Boolean(run.on && l.opens.url && (!l.opens.local || p.server.state === "running" || !run.command));
const startArgs = (run, allow) => ["start", ...(allow ? ["--allow", run.approval] : []), ...(run.elsewhere ? ["--replace"] : [])];

const problemText = (e) => `.kanbarn.yml${e.line ? ` line ${e.line}` : ""}: ${e.message}`;

/** The line on a card whose settings file has a mistake in it. */
export function projectLine(s) {
  const p = projectOf(s);
  const e = p?.error ?? (p?.run?.on ? p.run.error : null) ?? p?.card?.error;
  if (!e) return null;
  return div().id(`project-bad-${s.id}`).min_w(0).truncate().text_size(11).text_color(theme().ansi1).tooltip(problemText(e)).cursor_pointer()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); openProject(s); })
    .child(problemText(e));
}

/** A card's project buttons. `button(id, children, run, tip)` is the board's; `sessions` names another checkout. */
export function projectActions(view, s, button, sessions) {
  const t = theme();
  const p = projectOf(s);
  if (!p) return [];
  const out = [];
  const run = p.run?.on && !p.run.error && !p.error ? p.run : null;
  const running = p.server.state === "running";
  const busy = busyWith(s);
  if (busy === "start" || busy === "stop") out.push(button(`dev-${s.id}`, [div().text_color(t.muted).child(busy === "stop" ? "Stopping…" : "Starting…")], () => {}));
  else if (running) {
    out.push(button(`dev-${s.id}`, [div().w(6).h(6).rounded(3).bg(t.working), div().child("Stop")], (cx) => view.projectAct(cx, s, "stop", ["stop"]), "The dev server is running: stop it"));
  } else if (run?.command && p.server.state !== "unknown") {
    const other = run.elsewhere;
    const where = other && (sessions().find((x) => !x.space.machine && projectOf(x)?.root === other.root)?.name ?? baseName(other.root));
    const armed = other && view.projectArmed?.card === s.id && view.projectArmed.server === other.address;
    out.push(button(`dev-${s.id}`, [div().child("▶"), div().child(armed ? `Stop it in ${where}, start here` : "Start")], (cx) => {
      if (!run.approved) { openProject(s); return; }
      if (other && !armed) {
        const now = view.projectArmed = { card: s.id, server: other.address };
        cx.timer.after(ARMED_MS, (cx) => { if (view.projectArmed === now) { view.projectArmed = null; cx.notify(); } });
        cx.notify();
        return;
      }
      view.projectArmed = null;
      view.projectAct(cx, s, "start", startArgs(run));
    }, other ? `Already running in ${where}` : run.approved ? `Start the dev server: ${run.command}` : "Start the dev server: you'll see its command first"));
    if (p.server.state === "ended") {
      out.push(button(`dev-ended-${s.id}`, [div().text_color(p.server.exit ? t.ansi1 : t.muted).child(p.server.exit ? `Server failed (${p.server.exit})` : "Server ended")], () => openProject(s), "See its last output"));
    }
  }
  const links = run?.links ?? [];
  for (const l of links.slice(0, CARD_LINKS)) {
    const live = linkLive(p, run, l);
    out.push(button(`link-${s.id}-${l.name}`, [div().text_color(live ? t.foreground : t.dim).child(l.name), div().text_color(live ? t.muted : t.dim).child("↗")],
      () => { if (live) openUrl(l.opens.url); }, live ? l.opens.url : l.opens.why ?? "Opens once the dev server is running"));
  }
  if (links.length > CARD_LINKS) out.push(button(`links-${s.id}`, [div().child(`+${links.length - CARD_LINKS}`)], () => openProject(s), "More links"));
  return out;
}

// ---- the dialog -------------------------------------------------------------------------------------------------

const PROMPT = `Set up this project's Kanbarn settings. Kanbarn is a board that shows a card for each coding session, and the file .kanbarn.yml at the root of this repo says what its cards can do. If the file is there, improve it and keep its comments. It supports two sections so far:

# The dev server: gives the card Start and Stop, and a button for each link.
run:
  enabled: true                  # optional; false hides it
  command: npm run dev           # runs in a login shell at the repo's root, and has to keep running (not detach) until stopped
  links:                         # names and http(s) addresses; localhost ones light up while it runs
    Web: http://localhost:5173

# What this project's cards show. Leave this section out unless I ask for it.
card:
  vscode: false                  # whether cards have the VS Code button; github, pr and review work the same. Left out, Herdr's Settings > Look decides

1. Read the repo (README, package scripts, compose files, launch settings) to find how it's started for development and which address each part opens at: web, admin, API docs, Storybook and so on.
2. Write .kanbarn.yml with a short comment on each section, and no settings beyond the ones above.
   - The shell isn't interactive, so what's only set up in .zshrc or .bashrc (nvm, say) isn't there: load it in the command if the project needs it.
   - Write the addresses of its servers as http://localhost:<port>, also if you're in a sandbox and were told to give another address: everyone who has the repo uses this file, and Kanbarn turns localhost into a sandbox's own address by itself.
   - Have the server listen on 0.0.0.0 where that's easy to set (for Vite: --host 0.0.0.0), or its links don't open from a sandbox. If that would let others on my network reach it, ask me first.
3. Ask me about anything you can't tell from the repo, such as which of several start commands I use. Don't start the dev server yourself and don't commit; I allow the command and try it from the board.`;

// What "Set up with …" starts: in a sandbox its own assistant, the only one signed in there; on this computer the card's,
// or else one that's installed. Null until that's known; `argv` is null when there's none.
function assistantFor(view, s, p) {
  const name = (key) => (key === "codex" ? "Codex" : "Claude");
  if (isSandbox(s.space.machine)) return p.argv ? { name: name(p.agent), argv: p.argv } : null;
  if (!view.assistants) return null;
  const can = view.assistants.filter((a) => a.installed && ["claude", "codex"].includes(a.key));
  const a = can.find((x) => x.key === s.program?.key) ?? can.find((x) => x.key === "claude") ?? can[0];
  return a ? { name: name(a.key), argv: a.run } : { name: "Claude", argv: null };
}

/** `beside(s, folder, argv)` is what starts a session beside a card; `agents()` lists the assistants on this computer. */
export function initProject(view, cx, sessions, { beside, agents }) {
  view.handle = cx.focus_handle();
  view.projectForm = null;
  view.projectOutput = [];
  view.projectChanged = false;
  const card = () => sessions().find((x) => x.id === props()?.tab); // looked up each time: its folder can change
  followProjects(view, cx, sessions, { one: card });
  view.assistants = null;
  view.projectWaits = null; // {id, done} for what this dialog asked for last
  view.setUpWithClaude = (cx) => {
    const s = card();
    const p = s && projectOf(s);
    if (!p) return;
    const who = assistantFor(view, s, p);
    view.projectError = !who ? "Still looking which assistants there are: try again in a moment." : !who.argv ? "Neither Claude nor Codex is installed on this computer." : null;
    const id = view.projectError ? null : ask(s, "setup", { session: beside(s, p.root, [...who.argv, PROMPT]) }, { hear: true });
    if (!id) view.projectError ??= stillBusy(s);
    if (id) view.projectWaits = { id, done: () => closeOverlay(props().overlay) };
    cx.notify();
  };
  if (checking() || !card()) return;
  cx.spawn(async (cx) => {
    try { view.assistants = await agents(); } catch { view.assistants = [{ key: "claude", installed: true, run: ["claude"] }]; } // not known: just try
    cx.notify();
  });
  const look = (cx) => cx.spawn(async (cx) => {
    const s = card();
    const p = s && projectOf(s);
    if (!p || p.gone || view.looking) return;
    view.looking = true;
    try {
      const l = JSON.parse(await kanbarn(["project", "look", ...at(s), "--json"], 20_000));
      view.projectOutput = l.output;
      view.projectChanged = l.changed;
    } catch { /* keep the last */ }
    view.looking = false;
    cx.notify();
  });
  cx.timer.every(WORK_MS, (cx) => {
    const { id, done } = view.projectWaits ?? {};
    if (!id || !Object.hasOwn(shared(HEARD) ?? {}, id)) return;
    view.projectError = shared(HEARD)[id];
    view.projectWaits = null;
    without(HEARD, id);
    if (!view.projectError) done();
    cx.notify();
  });
  cx.timer.after(600, look);
  cx.timer.every(3_000, (cx) => { view.reloadProjects(cx); look(cx); });
}

function openForm(view, run) {
  const link = (l = {}) => ({ name: InputState.new({ value: l.name ?? "", placeholder: "Web" }), url: InputState.new({ value: l.url ?? "", placeholder: "http://localhost:5173" }) });
  view.projectForm = {
    was: run && { command: run.command, links: run.links.map(({ name, url }) => ({ name, url })) }, // the file can change meanwhile
    command: InputState.new({ value: run?.command ?? "", placeholder: "npm run dev" }),
    links: (run?.links?.length ? run.links : [{}]).map(link), link,
  };
  view.projectError = null;
}

// In VS Code, or whatever the system opens it with when `code` isn't there.
async function openFile(view, cx, file) {
  const tries = [["code", file]];
  const platform = window()?.platform;
  tries.push(platform === "windows" ? ["explorer", file] : platform === "macos" ? ["open", "-t", file] : ["xdg-open", file]);
  for (const [program, ...args] of tries) {
    const r = await exec(program, args, { timeout: 15_000 }).catch(() => null);
    if (r?.code === 0 || (r && program === "explorer")) return; // explorer says 1 when it worked, too
  }
  view.projectError = `Nothing here could open it. It's at ${file}`;
  cx.notify();
}

function save(view, cx, s) {
  const f = view.projectForm;
  const links = f.links.map((l) => ({ name: l.name.value().trim(), url: l.url.value().trim() })).filter((l) => l.name || l.url);
  view.projectAct(cx, s, "save", ["set-run", JSON.stringify({ command: f.command.value().trim(), links, was: f.was })], () => { view.projectForm = null; });
}

/** The dialog. `ui` has the board's button, chip and field, `sessions()` and `tildify`. */
export function projectDialog(view, ui) {
  const t = theme();
  const pr = props() ?? {};
  const s = ui.sessions().find((x) => x.id === pr.tab);
  const p = s && projectOf(s);
  const close = () => closeOverlay(pr.overlay);
  const note = (text, color = t.muted) => div().text_size(12).text_color(color).child(text);
  const frame = v_flex().id("project").track_focus(view.handle)
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      cx.stop_propagation();
      if (view.projectForm) { view.projectForm = null; view.projectError = null; cx.notify(); } else close();
    })
    .w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(p ? `Project settings · ${baseName(p.root)}` : "Project settings"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")));
  if (!s) return frame.child(note("This session has ended."));
  if (!p && unseen(s)) return frame.child(note("Kanbarn can't see this session's folder: it isn't there any more, or it's outside the folder its sandbox was given."));
  if (!p) return frame.child(note(view.projectsError ?? "Reading the project…", view.projectsError ? t.ansi1 : t.dim));
  if (view.projectsError) frame.child(note(`This may be out of date: ${view.projectsError}`, t.ansi1));
  else if (p.server.why) frame.child(note(p.server.why, t.ansi1));
  if (p.gone) {
    frame.child(note("This checkout's folder isn't there any more, but its dev server still runs."));
    if (view.projectError) frame.child(note(view.projectError, t.ansi1));
    return frame.child(h_flex().child(stopButton(view, ui, s)));
  }

  frame.child(div().flex_none().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.dim)
    .child([ui.tildify(p.file), s.branch && `on ${s.branch}`, !p.exists ? "not there yet" : view.projectChanged && "not committed yet"].filter(Boolean).join(" · ")));
  if (view.projectForm) return frame.child(form(view, ui, s));

  const body = v_flex().id("project-body").max_h(460).overflow_y_scrollbar().gap(12); // a long command or list of links scrolls
  if (p.error) body.child(note(problemText(p.error), t.ansi1));
  else if (p.run) body.child(runSection(view, ui, s, p));
  else {
    body.child(note("This project has no dev server set up yet. With one, its cards get a Start button and links to what it serves. Claude can read the repo and fill it in, or you can."))
      .child(h_flex().child(ui.button("project-fill", "Fill it in myself", false, (cx) => { openForm(view, null); cx.notify(); })));
  }
  if (!p.run && p.server.state === "running") {
    body.child(h_flex().gap(10).items_center().child(note("Its dev server is still running, from before the settings changed.")).child(stopButton(view, ui, s)));
  }
  if (!p.error) body.child(cardSection(view, ui, s, p));
  for (const w of p.warnings) body.child(note(problemText(w), t.blocked));
  frame.child(body);
  if (view.projectError) frame.child(note(view.projectError, t.ansi1));
  frame.child(div().text_size(11.5).text_color(t.dim).child("These settings are part of the repo: commit the file, and other checkouts have them once they pull it."));
  return frame.child(h_flex().gap(8)
    .child(ui.button("project-claude", busyWith(s) === "setup" ? "Starting…" : `Set up with ${assistantFor(view, s, p)?.name ?? "Claude"}`, !p.exists, (cx) => view.setUpWithClaude(cx)))
    .when(p.exists, (el) => el.child(ui.button("project-open", "Open file", false, (cx) => cx.spawn((cx) => openFile(view, cx, p.file)))))
    .child(div().flex_1())
    .child(ui.button("project-done", "Done", p.exists, close)));
}

function cardSection(view, ui, s, p) {
  const t = theme();
  const row = ([key, label]) => {
    const now = p.card?.[key] ?? null;
    const set = (word) => (cx) => view.projectAct(cx, s, "save", ["set-card", key, word]);
    return h_flex().id(`card-${key}`).gap(6).items_center()
      .child(div().flex_1().text_size(12.5).child(label))
      .child(ui.chip(`card-${key}-default`, byDefault(key) ? "Default (shown)" : "Default (hidden)", now === null, set("default")))
      .child(ui.chip(`card-${key}-on`, "Show", now === true, set("on")))
      .child(ui.chip(`card-${key}-off`, "Hide", now === false, set("off")));
  };
  return v_flex().gap(8).px(12).py(10).rounded(8).border(1).border_color(t.border).bg(t.surface)
    .child(div().text_size(13).font_semibold().child("Buttons on cards"))
    .children(BUTTONS.map(row))
    .when(Boolean(p.card?.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(problemText(p.card?.error ?? {}))))
    .child(div().text_size(11.5).text_color(t.dim).child("Default follows Herdr's Settings → Look. What you hide stays in a card's ⋯ menu."));
}

const stopButton = (view, ui, s) => ui.button("run-stop", busyWith(s) === "stop" ? "Stopping…" : "Stop", false, (cx) => view.projectAct(cx, s, "stop", ["stop"]));

// What allowing this command covers, in words. A folder a sandbox had counts alone: what's in it can say it's any repo.
function covers(r, p) {
  const until = "until the command changes. Scripts it calls aren't checked.";
  if (/^([a-z]:)?[\\/]/i.test(p.scope)) return `Allowing it covers this folder only${p.scope === p.root ? "" : " (and its git worktrees)"}${r.where === "sandbox" ? ", in sandboxes" : ""}, ${until}`;
  return r.where === "sandbox" ? `Allowing it covers ${p.scope} in any sandbox, but not on this computer, ${until}`
    : `Allowing it covers every checkout of ${p.scope}, on this computer and in sandboxes, ${until} On this computer, a folder that a sandbox was given asks for itself.`;
}

function runSection(view, ui, s, p) {
  const t = theme();
  const r = p.run;
  const mono = (text, color = t.muted) => div().font_family("JetBrains Mono").text_size(11.5).text_color(color).child(text);
  const running = p.server.state === "running";
  const busy = busyWith(s) === "start";
  const stop = () => h_flex().child(stopButton(view, ui, s));
  const box = v_flex().gap(8).px(12).py(10).rounded(8).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(8).items_center()
      .child(ui.toggle("run-on", r.on, (cx) => view.projectAct(cx, s, "turn", ["turn", "run", r.on ? "off" : "on"])))
      .child(div().flex_1().text_size(13).font_semibold().child("Dev server"))
      .when(running, (el) => el.child(div().text_size(11.5).text_color(t.done).child("Running")))
      // A command over several lines doesn't fit the form's one, so it's changed in the file.
      .when(!r.error && !r.command?.includes("\n"), (el) => el.child(ui.button("run-edit", "Edit", false, (cx) => { openForm(view, r); cx.notify(); }))));
  if (r.error) return box.child(div().text_size(12).text_color(t.ansi1).child(problemText(r.error))).when(running, (el) => el.child(stop()));
  if (r.command && (r.approved || !r.on)) box.children(r.command.split("\n").map((l) => mono(l)));
  // Whatever the file says now, one that's running can be stopped.
  if (running) box.child(stop());
  else if (p.server.state === "unknown") { /* said above */ }
  else if (r.on && r.command && !r.approved) {
    box.child(v_flex().gap(8).p(10).rounded(8).border(1).border_color(t.blocked)
      .child(div().text_size(12).text_color(t.foreground).child(r.where === "sandbox"
        ? "This project wants to run this command in its sandbox:" : "This project wants to run this command on this computer, as you:"))
      .children(r.command.split("\n").map((l) => mono(l, t.foreground)))
      .child(div().text_size(11.5).text_color(t.dim).child(covers(r, p)))
      .child(h_flex().child(ui.button("run-allow", busy ? "Starting…" : r.elsewhere ? `Allow, stop it in ${baseName(r.elsewhere.root)} and start here` : "Allow and start", true,
        (cx) => view.projectAct(cx, s, "start", startArgs(r, true))))));
  } else if (r.on && r.command) {
    box.child(h_flex().child(ui.button("run-start", busy ? "Starting…" : r.elsewhere ? `Stop it in ${baseName(r.elsewhere.root)} and start here` : "Start", false,
      (cx) => view.projectAct(cx, s, "start", startArgs(r)))));
  }
  box.children(r.links.map((l, i) => {
    const live = linkLive(p, r, l);
    return h_flex().id(`run-link-${i}`).gap(8).items_center().when(live, (el) => el.cursor_pointer().on_click(() => openUrl(l.opens.url)))
      .child(div().w(110).flex_none().truncate().text_size(12).text_color(live ? t.foreground : t.dim).child(l.name))
      .child(div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11.5).text_color(live ? t.accent : t.dim).child(l.opens.url ?? l.opens.why));
  }));
  if (p.server.state === "ended") box.child(div().text_size(12).text_color(p.server.exit ? t.ansi1 : t.muted).child(p.server.exit ? `It stopped by itself, with exit code ${p.server.exit}. Its last output:` : "It ended by itself. The command has to keep running; its last output:"));
  if (view.projectOutput.length && p.server.state !== "stopped") {
    box.child(v_flex().id("run-output").p(8).gap(1).rounded(6).bg(t.background).children(view.projectOutput.map((l) => div().min_w(0).truncate().font_family("JetBrains Mono").text_size(10.5).text_color(t.muted).child(l))));
  }
  return box;
}

function form(view, ui, s) {
  const t = theme();
  const f = view.projectForm;
  const label = (text) => div().pt(4).text_size(11.5).text_color(t.dim).child(text);
  return v_flex().gap(6)
    .child(label("The command that starts the dev server, at the repo's root (leave empty for links only)"))
    .child(ui.field(f.command).font_family("JetBrains Mono"))
    .child(label("Links: a name, and the address it opens"))
    .child(v_flex().id("form-links").max_h(300).overflow_y_scrollbar().gap(6).children(f.links.map((l, i) => h_flex().id(`form-link-${i}`).gap(8).items_center()
      .child(div().w(130).flex_none().child(ui.field(l.name)))
      .child(div().flex_1().min_w(0).child(ui.field(l.url).font_family("JetBrains Mono")))
      .child(ui.button(`form-rm-${i}`, "✕", false, (cx) => { f.links.splice(i, 1); cx.notify(); })))))
    .child(h_flex().child(ui.button("form-add", "Add link", false, (cx) => { f.links.push(f.link()); cx.notify(); })))
    .when(Boolean(view.projectError), (el) => el.child(div().pt(6).text_size(12).text_color(t.ansi1).child(view.projectError)))
    .child(h_flex().pt(10).gap(8).justify_end()
      .child(ui.button("form-cancel", "Cancel", false, (cx) => { view.projectForm = null; view.projectError = null; cx.notify(); }))
      .child(ui.button("form-save", busyWith(s) === "save" ? "Saving…" : "Save", true, (cx) => save(view, cx, s))));
}
