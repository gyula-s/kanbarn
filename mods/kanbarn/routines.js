// Routines on the board: the Routines dialog (the list, and a form that adds or edits one), the schedule fields New
// session reuses, and the line a card shows for its routine. The routines themselves are files Kanbarn's server
// keeps and runs (server/lib/routines.js); this side only asks it through the `kanbarn routines` command.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, closeOverlay, props, setShared, shared, theme } from "herdr";
import { kanbarn } from "./local.js";
import { scrolls } from "./scroll.js";

const POLL_MS = 30_000;
const IDLE_POLL_MS = 120_000; // with no routines, a file added by hand still shows within two minutes
// The list, read by the board and shared with every part (the card menu, the dialog), so only the board polls.
const LIST = "kanbarn.routines";
export const routineList = () => shared(LIST) ?? null;
export const PRESETS = [
  ["Every day 07:00", "0 7 * * *"],
  ["Weekdays 08:30", "30 8 * * 1-5"],
  ["Every 2 hours, 07–19", "0 7-19/2 * * *"],
  ["Every hour", "0 * * * *"],
  ["Mondays 09:00", "0 9 * * 1"],
];

const pad = (n) => String(n).padStart(2, "0");

/** "14:00", "tomorrow 07:00", "Mon 07:00" or "12 Jan 07:00", as close as it is. */
export function when(iso, now = Date.now()) {
  if (!iso) return "";
  const d = new Date(iso);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = (x) => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((day(d) - day(now)) / 86_400_000);
  if (days === 0) return hm;
  if (days === 1) return `tomorrow ${hm}`;
  if (days === -1) return `yesterday ${hm}`;
  if (Math.abs(days) < 7) return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${hm}`;
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${hm}`;
}

// ---- the list, as every part reads it ---------------------------------------------------------------------------

/**
 * Keeps the shared routine list fresh: the board polls (`poll`), other parts read what it has, and `fresh` reads it
 * once on opening (the Routines dialog, which shouldn't show a list up to a poll old).
 */
export function followRoutines(view, cx, { poll = false, fresh = false } = {}) {
  view.routinesError = null;
  view.reloadRoutines = (cx) => cx.spawn(async (cx) => {
    try { setShared(LIST, JSON.parse(await kanbarn(["routines", "--json"], 20_000))); view.routinesError = null; } catch (e) { view.routinesError = String(e.message ?? e); }
    cx.notify();
  });
  if (checking()) return;
  if (poll) {
    view.reloadRoutines(cx);
    let last = Date.now();
    cx.timer.every(POLL_MS, (cx) => {
      if (!routineList()?.length && Date.now() - last < IDLE_POLL_MS) return;
      last = Date.now();
      view.reloadRoutines(cx);
    });
  } else if (fresh || routineList() === null) view.reloadRoutines(cx);
}

/** Reads the list into shared state now, for a part that just changed it (New session saving a routine). */
export async function refreshRoutines() {
  setShared(LIST, JSON.parse(await kanbarn(["routines", "--json"], 20_000)));
}

export const routinesOf = (_view, tabId) => (routineList() ?? []).filter((r) => r.card === tabId);

/** The line on a card with a routine: what it runs and when next, amber while it waits, red when it's broken. */
export function cardLine(view, s) {
  const mine = routinesOf(view, s.id);
  if (!mine.length) return null;
  const t = theme();
  const r = mine[0];
  const more = mine.length > 1 ? ` +${mine.length - 1}` : "";
  const failed = r.error || r.last?.word === "failed";
  const text = r.error ? "Routine broken"
    : r.waiting ? `Routine waiting · ${r.waiting.why ?? "its session is busy"}`
      : r.paused ? `Routine paused · ${r.name}`
        : `⏱ ${r.name} · ${r.next[0] ? `next ${when(r.next[0], view.now)}` : "no next run"}`;
  const tip = [r.name, r.describe, r.error, r.last && `Last: ${r.last.word} ${when(r.last.at, view.now)}: ${r.last.why}`].filter(Boolean).join("\n");
  return div().id(`routine-${s.id}`).min_w(0).truncate().text_size(11).tooltip(tip)
    .text_color(failed ? t.ansi1 : r.waiting ? t.blocked : t.muted).child(`${text}${more}`);
}

// ---- the schedule fields ----------------------------------------------------------------------------------------

/** A schedule input with presets, read back in words as it's typed. Attach once, in init. */
export function initSchedule(view, cx, value = PRESETS[0][1]) {
  const sc = { input: InputState.new({ value, placeholder: "minute hour day month weekday" }), read: null, seq: 0 };
  view.schedule = sc;
  const readBack = (cx) => {
    const seq = ++sc.seq;
    cx.timer.after(300, (cx) => cx.spawn(async (cx) => {
      if (seq !== sc.seq) return;
      let read;
      try { read = JSON.parse(await kanbarn(["routines", "when", sc.input.value().trim(), "--json"], 10_000)); } catch (e) { read = { ok: false, error: String(e.message ?? e) }; }
      if (seq !== sc.seq) return;
      sc.read = read;
      cx.notify();
    }));
  };
  sc.input.on("change", (_e, cx) => readBack(cx));
  if (!checking()) readBack(cx);
  return sc;
}

export function scheduleFields(view, ui) {
  const t = theme();
  const sc = view.schedule;
  const cur = sc.input.value().trim();
  const r = sc.read;
  return v_flex().gap(8)
    .child(h_flex().flex_wrap().gap(6).children(PRESETS.map(([label, expr]) => ui.chip(`preset-${expr}`, label, cur === expr, () => sc.input.set_value(expr)))))
    .child(ui.field(sc.input).font_family("JetBrains Mono"))
    .child(div().text_size(11.5).text_color(r && !r.ok ? t.ansi1 : t.dim).child(!r ? "Reading the schedule…"
      : r.ok ? `Runs ${r.describe}. Next: ${r.next.map((x) => when(x)).join(", ")}.`
        : `${r.error}. Five parts: minute hour day month weekday, such as 30 8 * * 1-5 for weekdays at 08:30.`));
}

// ---- the dialog -------------------------------------------------------------------------------------------------

/** The Routines dialog's state. `props.tab` opens it on that card: its routine's form, or a new one for it. */
export function initRoutinesDialog(view, cx, sessions) {
  view.armed = null;
  view.busy = null;
  view.error = null;
  view.form = null;
  view.handle = cx.focus_handle();
  const p = props() ?? {};
  followRoutines(view, cx, { fresh: true });
  if (p.tab) {
    // Opened from a card: once the list is in, edit its routine, or start one for it.
    const s = sessions().find((x) => x.id === p.tab);
    const open = (cx) => {
      if (routineList() === null && !view.routinesError) { cx.timer.after(200, open); return; }
      const r = routinesOf(view, p.tab)[0];
      openForm(view, cx, r ?? { card: p.tab, cardName: s?.name });
      cx.notify();
    };
    open(cx);
  }
}

function openForm(view, cx, r = {}) {
  view.form = {
    slug: r.slug ?? null,
    name: InputState.new({ value: r.name ?? "", placeholder: "Such as School briefing" }),
    prompt: InputState.new({ value: r.prompt ?? "", placeholder: "A command such as /school-briefing, or a prompt" }),
    card: r.card ?? null,
    cardName: r.cardName ?? null,
    clear: r.clear !== false,
    paused: Boolean(r.paused),
  };
  initSchedule(view, cx, r.when ?? PRESETS[0][1]);
  view.error = null;
  view.form.name.focus();
}

async function act(view, cx, key, args) {
  view.busy = key;
  view.error = null;
  cx.notify();
  try { await kanbarn(["routines", ...args, "--json"], 150_000); } catch (e) { view.error = String(e.message ?? e); }
  view.busy = null;
  view.reloadRoutines(cx);
}

function save(view, cx) {
  const f = view.form;
  const args = ["--name", f.name.value().trim(), "--when", view.schedule.input.value().trim(), "--prompt", f.prompt.value().trim(),
    "--card", f.card ?? "", "--card-name", f.cardName ?? "", "--clear", f.clear ? "on" : "off", "--paused", f.paused ? "on" : "off"];
  view.busy = "save";
  view.error = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await kanbarn(f.slug ? ["routines", "edit", f.slug, ...args, "--json"] : ["routines", "add", ...args, "--json"], 20_000);
      view.form = null;
      if ((props() ?? {}).tab) { closeOverlay(props().overlay); return; }
    } catch (e) { view.error = String(e.message ?? e); }
    view.busy = null;
    view.reloadRoutines(cx);
  });
}

/** The dialog: the list, or the form. `ui` has the board's button, chip and field, and `sessions()`. */
export function routinesDialog(view, ui) {
  const t = theme();
  const p = props() ?? {};
  return v_flex().id("routines").track_focus(view.handle)
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      cx.stop_propagation();
      if (view.form && !p.tab) { view.form = null; cx.notify(); } else closeOverlay(p.overlay);
    })
    .w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child(view.form ? (view.form.slug ? "Edit routine" : "New routine") : "Routines"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(view.form ? form(view, ui) : listView(view, ui));
}

function listView(view, ui) {
  const t = theme();
  const p = props() ?? {};
  const list = routineList();
  const names = new Map(ui.sessions().map((s) => [s.id, s.name]));
  const body = v_flex().gap(8);
  if (list === null) body.child(div().text_size(12).text_color(view.routinesError ? t.ansi1 : t.dim).child(view.routinesError ?? "Loading…"));
  else if (!list.length) body.child(div().py(10).text_size(12).text_color(t.dim).child("No routines yet. A routine belongs to a card: pick one below, or use Routine… on a card's menu."));
  else body.children(list.map((r) => row(view, ui, r, names)));
  return v_flex().gap(12)
    .child(div().text_size(12).text_color(t.muted).child("A routine types a command or prompt into a card's session on a schedule, as you would: /clear first, then the routine. A busy session gets half an hour to come free. It runs while the Herdr window is closed too, as long as Kanbarn's server runs."))
    .child(scrolls("routine-list", 460, body))
    .when(Boolean(view.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(view.error)))
    .child(h_flex().gap(8).justify_end()
      .child(ui.button("routine-add", "Add routine", false, (cx) => { openForm(view, cx); cx.notify(); }))
      .child(ui.button("routines-done", "Done", true, () => closeOverlay(p.overlay))));
}

function row(view, ui, r, names) {
  const t = theme();
  const live = names.get(r.card);
  const word = r.last?.word;
  const dot = r.error || word === "failed" ? t.ansi1 : r.paused ? t.dim : r.waiting || word === "skipped" || word === "missed" ? t.blocked : t.done;
  const small = (id, label, action, danger) => div().id(id).flex_none().px(7).h(22).flex().items_center().rounded(6).border(1).border_color(t.input).bg(t.raised)
    .text_size(11.5).text_color(danger ? t.ansi1 : t.foreground).cursor_pointer().hover((st) => st.bg(t.hover)).active((st) => st.opacity(0.6))
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  return v_flex().id(`r-${r.slug}`).gap(4).px(11).py(9).rounded(8).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(8).items_center()
      .child(div().w(8).h(8).flex_none().rounded(4).bg(dot))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(r.name))
      .child(small(`r-run-${r.slug}`, view.busy === `run-${r.slug}` ? "Running…" : "Run now", (cx) => act(view, cx, `run-${r.slug}`, ["run", r.slug])))
      .when(!r.error, (el) => el.child(small(`r-pause-${r.slug}`, r.paused ? "Resume" : "Pause", (cx) => act(view, cx, `pause-${r.slug}`, ["edit", r.slug, "--paused", r.paused ? "off" : "on"]))))
      .child(small(`r-edit-${r.slug}`, "Edit", (cx) => { openForm(view, cx, r); cx.notify(); }))
      .child(small(`r-rm-${r.slug}`, view.armed === r.slug ? "Delete it" : "Delete", (cx) => {
        if (view.armed !== r.slug) { view.armed = r.slug; cx.notify(); return; }
        view.armed = null;
        act(view, cx, `rm-${r.slug}`, ["rm", r.slug]);
      }, true)))
    .child(div().text_size(11.5).text_color(t.muted).child([
      r.paused ? "Paused" : r.describe,
      live ? `in ${live}` : `in ${r.cardName || "a card"}, which has ended`,
      !r.paused && r.next[0] && `next ${when(r.next[0], view.now)}`,
    ].filter(Boolean).join(" · ")))
    .child(div().truncate().font_family("JetBrains Mono").text_size(11).text_color(t.dim).child(r.prompt?.split("\n")[0] ?? ""))
    .when(Boolean(r.error), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(r.error)))
    .when(Boolean(r.waiting), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(`Waiting since ${when(new Date(r.waiting.due).toISOString(), view.now)}: ${r.waiting.why ?? "its session is busy"}`)))
    .when(Boolean(r.last), (el) => el.child(div().text_size(11.5).text_color(word === "failed" ? t.ansi1 : word === "ok" ? t.dim : t.blocked)
      .child(`Last ${r.last.manual ? "run by hand" : "run"} ${when(r.last.at, view.now)}: ${word === "ok" ? "" : `${word}, `}${r.last.why}`)));
}

function form(view, ui) {
  const t = theme();
  const p = props() ?? {};
  const f = view.form;
  const label = (text) => div().pt(4).text_size(11.5).text_color(t.dim).child(text);
  const cards = ui.sessions().filter((s) => s.agent || s.id === f.card);
  const gone = f.card && !cards.some((s) => s.id === f.card);
  return v_flex().gap(6)
    .child(label("Name"))
    .child(ui.field(f.name))
    .child(label("What to type"))
    .child(ui.field(f.prompt).font_family("JetBrains Mono"))
    .child(label("The card it runs in"))
    .child(scrolls("r-cards", 130, h_flex().flex_wrap().gap(6)
      .children(cards.map((s) => ui.chip(`r-card-${s.id}`, s.name, f.card === s.id, () => { f.card = s.id; f.cardName = s.name; })))))
    .when(gone, (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(`Its card (${f.cardName || f.card}) has ended: pick another.`)))
    .when(!cards.length, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("No card has an assistant running. Start a session first.")))
    .child(label("When"))
    .child(scheduleFields(view, ui))
    .child(label("Options"))
    .child(h_flex().gap(6)
      .child(ui.chip("r-clear", f.clear ? "✓ Clear the conversation first" : "Keep the conversation", f.clear, () => { f.clear = !f.clear; }))
      .child(ui.chip("r-paused", f.paused ? "Paused" : "Active", !f.paused, () => { f.paused = !f.paused; })))
    .when(Boolean(view.error), (el) => el.child(div().pt(6).text_size(12).text_color(t.ansi1).child(view.error)))
    .child(h_flex().pt(12).gap(8).justify_end()
      .child(ui.button("r-cancel", "Cancel", false, (cx) => { if (p.tab) closeOverlay(p.overlay); else { view.form = null; view.error = null; cx.notify(); } }))
      .child(ui.button("r-save", view.busy === "save" ? "Saving…" : "Save", true, (cx) => save(view, cx))));
}
