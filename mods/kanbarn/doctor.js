// Health on the board: `kanbarn doctor --json`, read now and then. The title bar always shows a chip, "✓ Healthy" or
// "⚠ N to fix", and the Health dialog lists every check with its fix. When the board can't run `kanbarn` at all (the
// checkout it was installed from is gone, say), it works out why itself, since the doctor can't run either. A check with
// a `repair` also gets a Fix (or Update) button: `kanbarn fix` does it in a process of its own, since installing reloads
// this board.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, closeOverlay, props, readTextFile, setShared, shared, theme, window } from "herdr";
import { copyText, kanbarn } from "./local.js";
import { scrolls } from "./scroll.js";

const EVERY_MS = 10 * 60_000;
const FULL_EVERY = 6; // of those looks, every sixth is in full: hourly
const BAD = new Set(["fail", "warn"]);
// The last reading, shared by every part: a check run from the Health dialog updates the title bar's chip too.
const HEALTH = "kanbarn.health"; // {checks, at}
const FIXING = "kanbarn.fix"; // what `kanbarn fix status` last said, shared like the reading
const FIX_POLL_MS = 1_000;
const reading = () => shared(HEALTH) ?? null;
// What a quick look leaves out (server/lib/doctor.js SLOW_GROUPS): those keep their last full reading.
const SLOW_GROUPS = ["Tools", "Sandboxes"];
const GROUPS = ["Kanbarn", "Herdr", "Tools", "Sandboxes", "Routines"];
const install = () => ({ fix: window()?.platform === "windows" ? ".\\install.ps1" : "./install.sh", hint: "Run it in your Kanbarn checkout" });

// Why `kanbarn` can't run, as a check of its own. Nothing in here may throw: it's what explains a broken install.
async function whyBroken(message) {
  let root = null;
  try { root = JSON.parse((await readTextFile(`${appHome()}/mods/kanbarn/kanbarn.json`)) || "{}").root ?? null; } catch { /* missing or corrupt */ }
  if (!root) return { id: "installed", group: "Kanbarn", title: "Board installed", level: "fail", detail: "The board doesn't know where Kanbarn is.", ...install() };
  const there = await readTextFile(`${root}/server/bin/kanbarn.js`).catch(() => null);
  if (!there) return { id: "installed", group: "Kanbarn", title: "Board installed", level: "fail", detail: `The board runs Kanbarn from ${root}, which isn't there any more.`, ...install() };
  return { id: "run", group: "Kanbarn", title: "Running kanbarn", level: "fail", detail: message, ...(/node/i.test(message) ? { hint: "Install Node.js 20 or later" } : install()) };
}

// A quick reading keeps the slow groups' checks from the last full one.
function merge(prev, checks, quick) {
  if (!quick || !prev) return checks;
  const kept = prev.checks.filter((c) => SLOW_GROUPS.includes(c.group));
  return [...checks, ...kept].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}

/**
 * Reads the checks into shared state now and then: in full `soon` after opening (and on Check again), then a quick
 * look every `every` ms, which leaves out the checks that start the most programs.
 */
export function followHealth(view, cx, { every = EVERY_MS, soon = 4000 } = {}) {
  view.checkHealth = (cx, quick = false) => {
    if (view.healthBusy) return;
    view.healthBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        let checks;
        try {
          checks = JSON.parse(await kanbarn(["doctor", "--json", ...(quick ? ["--quick"] : [])], 90_000));
        } catch (e) {
          checks = [await whyBroken(String(e.message ?? e))];
          quick = false;
        }
        setShared(HEALTH, { checks: merge(reading(), checks, quick), at: Date.now() });
      } catch { /* leave the last reading */ } finally {
        view.healthBusy = false;
        cx.notify();
      }
    });
  };
  // While a fix runs, follows it, then checks again. Also picks up one begun before a reload, or by another window.
  const follow = (cx) => cx.spawn(async (cx) => {
    if (view.fixReading) return;
    view.fixReading = true;
    try {
      const now = JSON.parse(await kanbarn(["fix", "status", "--json"], 10_000));
      if (JSON.stringify(now) !== JSON.stringify(shared(FIXING) ?? null)) setShared(FIXING, now);
      if (now.state === "running") view.fixFollowed = true;
      else if (view.fixFollowed && !view.healthBusy) { view.fixFollowed = false; view.checkHealth(cx, true); } // a check under way may predate the fix
    } catch { /* kanbarn can't run just now (mid-install, say); the next look tells */ }
    view.fixReading = false;
    cx.notify();
  });
  view.fix = (cx, names) => {
    if (fixing()) return;
    setShared(FIXING, { state: "running", what: "Starting", names });
    view.fixFollowed = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { setShared(FIXING, JSON.parse(await kanbarn(["fix", ...names, "--bg", "--json"], 20_000))); } catch (e) {
        view.fixFollowed = false;
        setShared(FIXING, { state: "failed", names, error: String(e.message ?? e) });
      }
      cx.notify();
    });
  };
  if (checking()) return;
  follow(cx);
  cx.timer.every(FIX_POLL_MS, (cx) => { if (fixing() || view.fixFollowed) follow(cx); });
  cx.timer.after(soon, (cx) => view.checkHealth(cx));
  // Quick only on top of a full reading (one from a broken install has no slow checks to keep), and in full once an
  // hour, so a Docker or gh problem fixed or found since is noticed.
  let ticks = 0;
  if (every) cx.timer.every(every, (cx) => {
    const full = ++ticks % FULL_EVERY === 0 || !reading()?.checks?.some((c) => SLOW_GROUPS.includes(c.group));
    view.checkHealth(cx, !full);
  });
}

const fixing = () => shared(FIXING)?.state === "running";

export const problems = () => (reading()?.checks ?? []).filter((c) => BAD.has(c.level));
// "2 things to fix", or, when nothing is wrong but there's something newer, that.
const onlyNews = (bad) => bad.length > 0 && bad.every((c) => c.news);

/**
 * The title bar's chip, always there: "✓ Healthy" in quiet colours while all is well (when it was last checked on
 * hover), "↑ Update" when all there is to do is update, "⚠ N to fix" in amber, or red when one breaks something, and
 * "Checking…" before the first reading.
 */
export function healthChip(view, open) {
  const t = theme();
  const r = reading();
  const bad = problems();
  const news = onlyNews(bad);
  const color = !r ? t.dim : news ? t.accent : bad.some((c) => c.level === "fail") ? t.ansi1 : bad.length ? t.blocked : t.muted;
  const at = r ? new Date(r.at) : null;
  const tip = !r ? "Checking every part Kanbarn leans on"
    : bad.length ? bad.map((c) => `${c.title}: ${c.detail}`).join("\n")
      : `Everything Kanbarn leans on checks out (last checked ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}). Click for the details.`;
  return h_flex().id("health").flex_none().h(28).px(10).gap(6).items_center().rounded(7).border(1)
    .border_color(bad.length ? color : t.input).when(!bad.length, (el) => el.bg(t.raised))
    .text_size(12.5).text_color(color).cursor_pointer().hover((st) => st.opacity(0.85)).active((st) => st.opacity(0.6))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); open(); })
    .child(!r ? "Checking…" : news ? "↑ Update" : bad.length ? `⚠ ${bad.length} to fix` : "✓ Healthy");
}

/** The Health dialog. `ui.button` is the board's. */
export function healthDialog(view, ui) {
  const t = theme();
  const p = props() ?? {};
  const mark = { ok: ["✓", t.done], warn: ["!", t.blocked], fail: ["✗", t.ansi1], off: ["–", t.dim] };
  // A reading from before the dialog opened is shown until the fresh one lands.
  const checks = reading()?.checks ?? [];
  const fix = shared(FIXING);
  const busy = fixing();
  const repairs = [...new Set(problems().map((c) => c.repair).filter(Boolean))];
  let told = false; // whether a check shows why the last fix failed
  const groups = [...new Set(checks.map((c) => c.group))];
  const list = v_flex().gap(4);
  if (!checks.length) list.child(div().text_size(12).text_color(t.dim).child("Checking…"));
  for (const g of groups) {
    list.child(div().pt(8).text_size(11.5).font_semibold().text_color(t.muted).child(g));
    for (const c of checks.filter((x) => x.group === g)) {
      const [m, color] = c.news ? ["↑", t.accent] : mark[c.level] ?? mark.off;
      // A fix is a command to paste, so it gets Copy; a hint is advice in words.
      const command = c.fix && c.level !== "ok" ? c.fix : null;
      const repair = c.level !== "ok" ? c.repair : null;
      const failed = repair && fix?.state === "failed" && fix.names?.includes(repair) ? fix.error : null;
      if (failed) told = true;
      const hint = c.hint && c.level !== "ok" ? c.hint : null;
      list.child(h_flex().id(`check-${c.id}`).gap(8).items_start().py(3)
        .child(div().w(14).flex_none().text_size(12.5).font_semibold().text_color(color).child(m))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(6).child(div().flex_none().text_size(12.5).text_color(t.foreground).child(c.title))
            .child(div().min_w(0).text_size(12).text_color(c.level === "ok" || c.level === "off" ? t.dim : color).child(c.detail ?? "")))
          .children((c.news ?? []).map((n) => div().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(`• ${n}`)))
          .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(hint)))
          .when(Boolean(command), (el) => el.child(h_flex().gap(6).items_center()
            .child(div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.muted).child(command))
            .child(div().id(`copy-${c.id}`).flex_none().px(6).rounded(4).bg(t.raised).text_size(11).text_color(t.accent).cursor_pointer().active((st) => st.opacity(0.6))
              .on_click((_e, cx) => { copyText(command).then(() => { view.copied = c.id; cx.notify(); }, () => {}); })
              .child(view.copied === c.id ? "Copied" : "Copy"))
            .when(Boolean(repair), (el) => el.child(div().id(`fix-${c.id}`).flex_none().px(6).rounded(4).bg(t.raised).text_size(11).text_color(busy ? t.dim : t.accent)
              .when(!busy, (b) => b.cursor_pointer().active((st) => st.opacity(0.6)).on_click((_e, cx) => view.fix(cx, [repair])))
              .child(repair === "update" ? (busy && fix.names?.includes(repair) ? "Updating…" : "Update") : busy && fix.names?.includes(repair) ? "Fixing…" : "Fix")))))
          .when(Boolean(failed), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(failed)))));
    }
  }
  const bad = problems().length;
  const news = onlyNews(problems());
  // The installer can fail once the board's files are in place, and then every check about it passes.
  const lost = fix?.state === "failed" && !told && Date.now() - (fix.at ?? Date.now()) < 60 * 60_000 ? fix : null;
  return v_flex().id("health-dialog").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
    .w_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Health"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_size(12).text_color(t.muted).child(busy ? `${fix.what}…` : view.healthBusy ? "Checking every part Kanbarn leans on…"
      : news ? "Everything works, and there's something newer." : bad ? `${bad} thing${bad === 1 ? "" : "s"} to fix. The same checks run in a terminal as: node bin/kanbarn.js doctor (in server/).` : "All good."))
    .when(Boolean(lost), (el) => el.child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).text_size(12).text_color(t.ansi1).child(lost?.error ?? ""))
      .child(ui.button("health-retry", "Try again", false, (cx) => view.fix(cx, lost.names)))))
    .child(scrolls("health-list", 520, list))
    .child(h_flex().gap(8).justify_end()
      .when(repairs.length > 1, (el) => el.child(ui.button("health-fix", busy ? "Fixing…" : "Fix all", false, (cx) => view.fix(cx, repairs))))
      .child(ui.button("health-again", view.healthBusy ? "Checking…" : "Check again", false, (cx) => view.checkHealth(cx)))
      .child(ui.button("health-done", "Done", true, () => closeOverlay(p.overlay))));
}
