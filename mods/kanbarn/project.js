// A project's own settings on the board: what its .kanbarn.yml gives a card (Start and Stop for its dev server, its
// links) and the Project settings dialog. Kanbarn's server reads and changes the file and runs the dev server
// (server/lib/project.js); this side only asks it through the `kanbarn project` command.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { checking, closeOverlay, exec, layoutOptions, notify, openOverlay, props, setShared, shared, theme } from "herdr";
import { kanbarn, openUrl } from "./local.js";

const POLL_MS = 10_000;
// What each card's folder has, read by the board and shared with every part: "machine|folder" -> the server's answer. (No
// NUL between them, as elsewhere in Maps: shared state cuts a key off at one.)
const PROJECTS = "kanbarn.projects";
const CARD_LINKS = 3;
const keyOf = (s) => `${s.space.machine ?? ""}|${s.cwd}`;
const here = (s) => Boolean(s?.cwd) && (!s.space.machine || /^sbx-/.test(s.space.machine));
const at = (s) => ["--dir", s.cwd, ...(s.space.machine ? ["--machine", s.space.machine] : [])];
const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** What a card's project gives it, or null: not read yet, or a folder Kanbarn can't see. */
export const projectOf = (s) => (here(s) ? shared(PROJECTS)?.[keyOf(s)] ?? null : null);
/** Whether a card can have project settings: its files are on this computer (a sandbox's are). */
export const hasProject = here;

// Herdr's Settings → Look, for every project that doesn't say itself.
const codeByDefault = () => (layoutOptions()?.vscode ?? "show") === "show";
/** Whether a card has the VS Code button: its project's own setting, or else Herdr's. */
export const showsCode = (s) => projectOf(s)?.card?.vscode ?? codeByDefault();

/** Reads every card's project into shared state. */
async function refresh(sessions) {
  const cards = [...new Map(sessions().filter(here).map((s) => [keyOf(s), s])).values()];
  const list = cards.length ? JSON.parse(await kanbarn(["project", "cards", JSON.stringify(cards.map((s) => ({ dir: s.cwd, machine: s.space.machine ?? null }))), "--json"], 30_000)) : [];
  const next = Object.fromEntries(cards.map((s, i) => [keyOf(s), list[i]]).filter(([, p]) => p));
  if (JSON.stringify(next) !== JSON.stringify(shared(PROJECTS) ?? {})) setShared(PROJECTS, next);
}

/** Gives a part what it needs to act on projects; the board also keeps them fresh (`poll`). */
export function followProjects(view, cx, sessions, { poll = false } = {}) {
  view.projectBusy = null; // "start <key>" while something is under way
  view.projectArmed = null; // the card whose Start was pressed once while another checkout's server runs
  view.projectsError = null;
  view.reloadProjects = (cx) => cx.spawn(async (cx) => {
    if (view.projectsReading) return;
    view.projectsReading = true;
    try { await refresh(sessions); view.projectsError = null; } catch (e) { view.projectsError = String(e.message ?? e); }
    view.projectsReading = false;
    cx.notify();
  });
  // Runs `kanbarn project <args>` for a card, then reads the projects again; `done` is called when it worked.
  view.projectAct = (cx, s, word, args, done = () => {}) => {
    if (view.projectBusy) return;
    view.projectBusy = `${word} ${keyOf(s)}`;
    view.projectError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await kanbarn(["project", ...args, ...at(s), "--json"], 90_000);
        done();
      } catch (e) {
        view.projectError = String(e.message ?? e);
        if (view.part === "board") notify({ title: `${s.name}: ${word} failed`, body: view.projectError, level: "error" });
      }
      await refresh(sessions).catch(() => { /* the next poll says why */ });
      view.projectBusy = null;
      cx.notify();
    });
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
  const p = projectOf(s);
  if (p?.server?.state !== "running") return;
  if (sessions().some((x) => x.id !== s.id && projectOf(x)?.root === p.root && (x.space.machine ?? null) === (s.space.machine ?? null))) return;
  kanbarn(["project", "stop", ...at(s), "--json"], 60_000).catch((e) => notify({ title: "Couldn't stop the dev server", body: String(e.message ?? e), level: "error" }));
}

const problemText = (e) => `.kanbarn.yml${e.line ? ` line ${e.line}` : ""}: ${e.message}`;

/** The line on a card whose settings file has a mistake in it. */
export function projectLine(s) {
  const p = projectOf(s);
  const e = p?.error ?? p?.run?.error ?? p?.card?.error;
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
  const busy = view.projectBusy?.endsWith(` ${keyOf(s)}`) ? view.projectBusy.split(" ")[0] : null;
  if (busy) out.push(button(`dev-${s.id}`, [div().text_color(t.muted).child(busy === "stop" ? "Stopping…" : "Starting…")], () => {}));
  else if (running) {
    out.push(button(`dev-${s.id}`, [div().w(6).h(6).rounded(3).bg(t.working), div().child("Stop")], (cx) => view.projectAct(cx, s, "stop", ["stop"]), "The dev server is running: stop it"));
  } else if (run?.command) {
    const other = run.elsewhere;
    const where = other && (sessions().find((x) => !x.space.machine && projectOf(x)?.root === other.root)?.name ?? baseName(other.root));
    const armed = other && view.projectArmed === s.id;
    out.push(button(`dev-${s.id}`, [div().child("▶"), div().child(armed ? `Stop it in ${where}, start here` : "Start")], (cx) => {
      if (!run.approved) { openProject(s); return; }
      if (other && !armed) { view.projectArmed = s.id; cx.notify(); return; }
      view.projectArmed = null;
      view.projectAct(cx, s, "start", ["start", ...(other ? ["--replace"] : [])]);
    }, other ? `Already running in ${where}` : run.approved ? `Start the dev server: ${run.command}` : "Start the dev server: you'll see its command first"));
    if (p.server.state === "ended") {
      out.push(button(`dev-ended-${s.id}`, [div().text_color(p.server.exit ? t.ansi1 : t.muted).child(p.server.exit ? `Server failed (${p.server.exit})` : "Server ended")], () => openProject(s), "See its last output"));
    }
  }
  const links = run?.links ?? [];
  for (const l of links.slice(0, CARD_LINKS)) {
    const live = l.opens.url && (!l.opens.local || running || !run.command);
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
  command: npm run dev           # runs in a shell at the repo's root, and has to keep running (not detach) until stopped
  links:                         # names and http(s) addresses; localhost ones light up while it runs
    Web: http://localhost:5173

# What this project's cards show. Leave this section out unless I ask for it.
card:
  vscode: false                  # whether cards have the VS Code button; left out, Herdr's Settings > Look decides

1. Read the repo (README, package scripts, compose files, launch settings) to find how it's started for development and which address each part opens at: web, admin, API docs, Storybook and so on.
2. Write .kanbarn.yml with a short comment on each section, and no settings beyond the ones above.
3. Ask me about anything you can't tell from the repo, such as which of several start commands I use. Don't start the dev server yourself and don't commit; I allow the command and try it from the board.`;

export function initProject(view, cx, sessions, start) {
  view.handle = cx.focus_handle();
  view.projectForm = null;
  view.projectOutput = [];
  view.projectChanged = false;
  followProjects(view, cx, sessions);
  const s = sessions().find((x) => x.id === props()?.tab);
  view.setUpWithClaude = (cx) => {
    const p = projectOf(s);
    if (!p || view.projectBusy) return;
    view.projectBusy = "setup";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await start(s, p.root, PROMPT);
        notify({ title: `Setting up ${baseName(p.root)}`, body: "It's on a new card, in the same lane.", level: "success" });
        closeOverlay(props().overlay);
        return;
      } catch (e) { view.projectError = String(e.message ?? e); }
      view.projectBusy = null;
      cx.notify();
    });
  };
  if (checking() || !s) return;
  const look = (cx) => cx.spawn(async (cx) => {
    const p = projectOf(s);
    if (!p) return;
    try { view.projectOutput = p.server.state === "stopped" ? [] : JSON.parse(await kanbarn(["project", "output", ...at(s), "--json"], 20_000)); } catch { /* keep the last */ }
    // Asked where the session runs, so a sandbox's git settings are never read here.
    const r = await exec("git", ["-C", p.root, "status", "--porcelain", "--", ".kanbarn.yml"], { on: s.space.machine, timeout: 10_000 }).catch(() => null);
    view.projectChanged = r?.code === 0 && Boolean(r.stdout.trim());
    cx.notify();
  });
  cx.timer.after(600, look);
  cx.timer.every(3_000, (cx) => { view.reloadProjects(cx); look(cx); });
}

function openForm(view, run) {
  const link = (l = {}) => ({ name: InputState.new({ value: l.name ?? "", placeholder: "Web" }), url: InputState.new({ value: l.url ?? "", placeholder: "http://localhost:5173" }) });
  view.projectForm = {
    command: InputState.new({ value: run?.command ?? "", placeholder: "npm run dev" }),
    links: (run?.links?.length ? run.links : [{}]).map(link), link,
  };
  view.projectError = null;
}

function save(view, cx, s) {
  const f = view.projectForm;
  const links = f.links.map((l) => ({ name: l.name.value().trim(), url: l.url.value().trim() })).filter((l) => l.name || l.url);
  view.projectAct(cx, s, "save", ["set-run", JSON.stringify({ command: f.command.value().trim(), links })], () => { view.projectForm = null; });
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
  if (!p) return frame.child(note(view.projectsError ?? "Reading the project…", view.projectsError ? t.ansi1 : t.dim));

  frame.child(div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.dim)
    .child([ui.tildify(p.file), s.branch && `on ${s.branch}`, !p.exists ? "not there yet" : view.projectChanged && "not committed yet"].filter(Boolean).join(" · ")));
  if (view.projectForm) return frame.child(form(view, ui, s));

  if (p.error) frame.child(note(problemText(p.error), t.ansi1));
  else if (p.run) frame.child(runSection(view, ui, s, p));
  else {
    frame.child(note("This project has no dev server set up yet. With one, its cards get a Start button and links to what it serves. Claude can read the repo and fill it in, or you can."))
      .child(h_flex().child(ui.button("project-fill", "Fill it in myself", false, (cx) => { openForm(view, null); cx.notify(); })));
  }
  if (!p.run && p.server.state === "running") {
    frame.child(h_flex().gap(10).items_center().child(note("Its dev server is still running, from before the settings changed.")).child(stopButton(view, ui, s)));
  }
  if (!p.error) frame.child(cardSection(view, ui, s, p));
  for (const w of p.warnings) frame.child(note(problemText(w), t.blocked));
  if (view.projectError) frame.child(note(view.projectError, t.ansi1));
  frame.child(div().text_size(11.5).text_color(t.dim).child("These settings are part of the repo: commit the file, and other checkouts have them once they pull it."));
  return frame.child(h_flex().gap(8)
    .child(ui.button("project-claude", view.projectBusy === "setup" ? "Starting…" : "Set up with Claude", !p.exists, (cx) => view.setUpWithClaude(cx)))
    .when(p.exists, (el) => el.child(ui.button("project-open", "Open file", false, () => exec("code", [p.file]))))
    .child(div().flex_1())
    .child(ui.button("project-done", "Done", p.exists, close)));
}

function cardSection(view, ui, s, p) {
  const t = theme();
  const now = p.card?.vscode ?? null;
  const set = (word) => (cx) => view.projectAct(cx, s, "save", ["set-card", "vscode", word]);
  return v_flex().gap(8).px(12).py(10).rounded(8).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(6).items_center()
      .child(div().flex_1().text_size(13).font_semibold().child("VS Code button on cards"))
      .child(ui.chip("card-code-default", codeByDefault() ? "Default (shown)" : "Default (hidden)", now === null, set("default")))
      .child(ui.chip("card-code-on", "Show", now === true, set("on")))
      .child(ui.chip("card-code-off", "Hide", now === false, set("off"))))
    .when(Boolean(p.card?.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(problemText(p.card?.error ?? {}))))
    .child(div().text_size(11.5).text_color(t.dim).child("Default follows Herdr's Settings → Look. Opening VS Code from a card's ⋯ menu or an open session stays."));
}

const stopButton = (view, ui, s) => ui.button("run-stop", view.projectBusy ? "Stopping…" : "Stop", false, (cx) => view.projectAct(cx, s, "stop", ["stop"]));

function runSection(view, ui, s, p) {
  const t = theme();
  const r = p.run;
  const mono = (text, color = t.muted) => div().font_family("JetBrains Mono").text_size(11.5).text_color(color).child(text);
  const running = p.server.state === "running";
  const busy = Boolean(view.projectBusy);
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
  else if (r.on && r.command && !r.approved) {
    box.child(v_flex().gap(8).p(10).rounded(8).border(1).border_color(t.blocked)
      .child(div().text_size(12).text_color(t.foreground).child(r.where === "sandbox"
        ? "This project wants to run this command in its sandbox:" : "This project wants to run this command on this computer, as you:"))
      .children(r.command.split("\n").map((l) => mono(l, t.foreground)))
      .child(div().text_size(11.5).text_color(t.dim).child("Allowing it covers every checkout of this repo, until the command changes. Scripts it calls aren't checked."))
      .child(h_flex().child(ui.button("run-allow", busy ? "Starting…" : r.elsewhere ? `Allow, stop it in ${baseName(r.elsewhere.root)} and start here` : "Allow and start", true,
        (cx) => view.projectAct(cx, s, "start", ["start", "--allow", r.approval, ...(r.elsewhere ? ["--replace"] : [])])))));
  } else if (r.on && r.command) {
    box.child(h_flex().child(ui.button("run-start", busy ? "Starting…" : r.elsewhere ? `Stop it in ${baseName(r.elsewhere.root)} and start here` : "Start", false,
      (cx) => view.projectAct(cx, s, "start", ["start", ...(r.elsewhere ? ["--replace"] : [])]))));
  }
  box.children(r.links.map((l, i) => {
    const live = r.on && l.opens.url && (!l.opens.local || running || !r.command);
    return h_flex().id(`run-link-${i}`).gap(8).items_center().when(Boolean(live), (el) => el.cursor_pointer().on_click(() => openUrl(l.opens.url)))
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
    .children(f.links.map((l, i) => h_flex().id(`form-link-${i}`).gap(8).items_center()
      .child(div().w(130).flex_none().child(ui.field(l.name)))
      .child(div().flex_1().min_w(0).child(ui.field(l.url).font_family("JetBrains Mono")))
      .child(ui.button(`form-rm-${i}`, "✕", false, (cx) => { f.links.splice(i, 1); cx.notify(); }))))
    .child(h_flex().child(ui.button("form-add", "Add link", false, (cx) => { f.links.push(f.link()); cx.notify(); })))
    .when(Boolean(view.projectError), (el) => el.child(div().pt(6).text_size(12).text_color(t.ansi1).child(view.projectError)))
    .child(h_flex().pt(10).gap(8).justify_end()
      .child(ui.button("form-cancel", "Cancel", false, (cx) => { view.projectForm = null; view.projectError = null; cx.notify(); }))
      .child(ui.button("form-save", view.projectBusy ? "Saving…" : "Save", true, (cx) => save(view, cx, s))));
}
