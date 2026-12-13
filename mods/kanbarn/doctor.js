// Health on the board: `kanbarn doctor --json`, read now and then. The title bar shows a chip only while something
// needs fixing, and the Health dialog lists every check with its fix. When the board can't run `kanbarn` at all (the
// checkout it was installed from is gone, say), it works out why itself, since the doctor can't run either.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, closeOverlay, props, readTextFile, setShared, shared, theme } from "herdr";
import { copyText, kanbarn } from "./local.js";

const EVERY_MS = 10 * 60_000;
const BAD = new Set(["fail", "warn"]);
// The last reading, shared by every part: a check run from the Health dialog updates the title bar's chip too.
const HEALTH = "kanbarn.health"; // {checks, at}
const reading = () => shared(HEALTH) ?? null;

// Why `kanbarn` can't run, as a check of its own.
async function whyBroken(message) {
  const text = await readTextFile(`${appHome()}/mods/kanbarn/kanbarn.json`).catch(() => null);
  const root = text ? JSON.parse(text).root : null;
  if (!root) return { id: "installed", group: "Kanbarn", title: "Board installed", level: "fail", detail: "The board doesn't know where Kanbarn is.", fix: "./install.sh, from your Kanbarn checkout" };
  const there = await readTextFile(`${root}/server/bin/kanbarn.js`).catch(() => null);
  if (!there) return { id: "installed", group: "Kanbarn", title: "Board installed", level: "fail", detail: `The board runs Kanbarn from ${root}, which isn't there any more.`, fix: "./install.sh, from your Kanbarn checkout" };
  return { id: "run", group: "Kanbarn", title: "Running kanbarn", level: "fail", detail: message, fix: /node/i.test(message) ? "Install Node.js 20 or later" : `cd ${root} && ./install.sh` };
}

/** Reads the checks into shared state now and then; `soon` reads once shortly after opening. */
export function followHealth(view, cx, { every = EVERY_MS, soon = 4000 } = {}) {
  view.checkHealth = (cx) => {
    if (view.healthBusy) return;
    view.healthBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let checks;
      try { checks = JSON.parse(await kanbarn(["doctor", "--json"], 90_000)); } catch (e) { checks = [await whyBroken(String(e.message ?? e))]; }
      setShared(HEALTH, { checks, at: Date.now() });
      view.healthBusy = false;
      cx.notify();
    });
  };
  if (checking()) return;
  cx.timer.after(soon, (cx) => view.checkHealth(cx));
  if (every) cx.timer.every(every, (cx) => view.checkHealth(cx));
}

export const problems = () => (reading()?.checks ?? []).filter((c) => BAD.has(c.level));

/**
 * The title bar's chip, always there: "✓ Healthy" in quiet colours while all is well (when it was last checked on
 * hover), "⚠ N to fix" in amber, or red when one breaks something, and "Checking…" before the first reading.
 */
export function healthChip(view, open) {
  const t = theme();
  const r = reading();
  const bad = problems();
  const color = !r ? t.dim : bad.some((c) => c.level === "fail") ? t.ansi1 : bad.length ? t.blocked : t.muted;
  const at = r ? new Date(r.at) : null;
  const tip = !r ? "Checking every part Kanbarn leans on"
    : bad.length ? bad.map((c) => `${c.title}: ${c.detail}`).join("\n")
      : `Everything Kanbarn leans on checks out (last checked ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}). Click for the details.`;
  return h_flex().id("health").flex_none().h(28).px(10).gap(6).items_center().rounded(7).border(1)
    .border_color(bad.length ? color : t.input).when(!bad.length, (el) => el.bg(t.raised))
    .text_size(12.5).text_color(color).cursor_pointer().hover((st) => st.opacity(0.85))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); open(); })
    .child(!r ? "Checking…" : bad.length ? `⚠ ${bad.length} to fix` : "✓ Healthy");
}

/** The Health dialog. `ui.button` is the board's. */
export function healthDialog(view, ui) {
  const t = theme();
  const p = props() ?? {};
  const mark = { ok: ["✓", t.done], warn: ["!", t.blocked], fail: ["✗", t.ansi1], off: ["–", t.dim] };
  // A reading from before the dialog opened is shown until the fresh one lands.
  const checks = reading()?.checks ?? [];
  const groups = [...new Set(checks.map((c) => c.group))];
  const list = v_flex().id("health-list").max_h(520).overflow_y_scrollbar().gap(4);
  if (!checks.length) list.child(div().text_size(12).text_color(t.dim).child("Checking…"));
  for (const g of groups) {
    list.child(div().pt(8).text_size(11.5).font_semibold().text_color(t.muted).child(g));
    for (const c of checks.filter((x) => x.group === g)) {
      const [m, color] = mark[c.level] ?? mark.off;
      const fix = c.fix && c.level !== "ok" ? c.fix : null;
      list.child(h_flex().id(`check-${c.id}`).gap(8).items_start().py(3)
        .child(div().w(14).flex_none().text_size(12.5).font_semibold().text_color(color).child(m))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(6).child(div().flex_none().text_size(12.5).text_color(t.foreground).child(c.title))
            .child(div().min_w(0).text_size(12).text_color(c.level === "ok" || c.level === "off" ? t.dim : color).child(c.detail ?? "")))
          .when(Boolean(fix), (el) => el.child(h_flex().gap(6).items_center()
            .child(div().min_w(0).truncate().font_family("JetBrains Mono").text_size(11).text_color(t.muted).child(fix))
            .child(div().id(`copy-${c.id}`).flex_none().px(6).rounded(4).bg(t.raised).text_size(11).text_color(t.accent).cursor_pointer()
              .on_click((_e, cx) => { copyText(fix).then(() => { view.copied = c.id; cx.notify(); }, () => {}); })
              .child(view.copied === c.id ? "Copied" : "Copy"))))));
    }
  }
  const bad = problems().length;
  return v_flex().id("health-dialog").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
    .w_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Health"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_size(12).text_color(t.muted).child(view.healthBusy ? "Checking every part Kanbarn leans on…"
      : bad ? `${bad} thing${bad === 1 ? "" : "s"} to fix. The same checks run in a terminal as: node bin/kanbarn.js doctor (in server/).` : "All good."))
    .child(list)
    .child(h_flex().gap(8).justify_end()
      .child(ui.button("health-again", view.healthBusy ? "Checking…" : "Check again", false, (cx) => view.checkHealth(cx)))
      .child(ui.button("health-done", "Done", true, () => closeOverlay(p.overlay))));
}
