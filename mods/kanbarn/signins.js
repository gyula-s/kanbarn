// The broker's sign-ins, as a panel: the Sign-ins dialog shows it whole, and New session shows it when a sandbox is
// picked. Sign-ins run in Kanbarn's server, so the panel only asks and shows: it opens the sign-in page in the
// browser, shows GitHub's and ChatGPT's code, and takes the code Claude's page gives back. No terminal involved.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme } from "herdr";
import { copyText, ensureServer, kanbarn, openUrl } from "./local.js";

export const NAMES = { claude: "Claude", codex: "ChatGPT (Codex)", github: "GitHub" };
const POLL_MS = 1500;
const DONE_MS = 8000; // how long "Signed in" stays after a sign-in lands
const spinner = (color) => svg("mods/kanbarn/spinner.svg").size(12).flex_none().text_color(color).spin(900);
const IDLE_POLLS = 10; // with no sign-in under way, read every 15 seconds

// Attaches the panel's state to a view; `active()` says whether it's on screen, so a hidden one stays quiet.
export function initSignins(view, cx, active) {
  view.si = {
    data: null, // `kanbarn signins`: {claude, codex, github, aws}, each with its sign-in `flow`
    error: null,
    busy: null, // the kind a button is working on
    armed: null, // the kind whose Sign out was pressed once
    opened: {}, // kind -> the sign-in page already opened, so it opens once
    copied: null, // the code last copied, for the button's "Copied"
    submitted: false, // Claude's code is in and being checked
    landed: {}, // kind -> when its sign-in finished, for a short "Signed in"
    code: InputState.new({ value: "", placeholder: "Paste the code from the page" }),
    polls: 0,
    reading: false,
  };
  view.si.code.on("submit", (_e, cx) => submitCode(view, cx));
  const tick = (cx) => {
    if (!active() || view.si.reading) return;
    const pending = Object.values(view.si.data ?? {}).some((x) => x?.flow?.state === "pending");
    if (view.si.data && !pending && ++view.si.polls % IDLE_POLLS) return;
    read(view, cx);
  };
  cx.timer.every(POLL_MS, tick);
  if (active()) read(view, cx);
}

export function read(view, cx) {
  const si = view.si;
  si.reading = true;
  cx.spawn(async (cx) => {
    try {
      await ensureServer();
      const before = si.data;
      si.data = JSON.parse(await kanbarn(["signins", "--json"]));
      for (const kind of Object.keys(NAMES)) {
        if (before?.[kind]?.flow?.state === "pending" && si.data[kind]?.flow?.state !== "pending") {
          if (si.data[kind]?.flow?.state === "done") {
            si.landed[kind] = Date.now();
            cx.timer.after(DONE_MS + 100, (cx) => cx.notify());
          }
          if (kind === "claude") si.submitted = false;
        }
      }
      si.error = null;
      // The sign-in page opens by itself as soon as the server has it.
      for (const kind of Object.keys(NAMES)) {
        const f = si.data[kind]?.flow;
        if (f?.state === "pending" && f.url && si.opened[kind] !== f.url) { si.opened[kind] = f.url; openUrl(f.url); }
      }
    } catch (e) { si.error = String(e.message ?? e); }
    si.reading = false;
    cx.notify();
  });
}

function act(view, cx, kind, args, after) {
  const si = view.si;
  si.busy = kind;
  si.armed = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await ensureServer();
      await kanbarn(["signin", kind, ...args, "--json"]);
      after?.();
      si.error = null;
    } catch (e) { si.error = String(e.message ?? e); }
    si.busy = null;
    read(view, cx);
  });
}

function submitCode(view, cx) {
  const code = view.si.code.value().trim();
  if (!code) return;
  act(view, cx, "claude", ["code", code], () => { view.si.code.set_value(""); view.si.submitted = true; });
}

// The assistant a sandbox needs signed in, and whether GitHub is: for New session's Start.
export function ready(view, kind) {
  const d = view.si?.data;
  return { known: Boolean(d), assistant: Boolean(d?.[kind]?.signedIn && !problem(kind, d[kind])), github: Boolean(d?.github?.signedIn && !problem("github", d.github)) };
}

function statusRow(view, kind) {
  const t = theme();
  const x = view.si.data[kind] ?? {};
  const issue = problem(kind, x);
  const ok = x.signedIn && !issue;
  const who = (kind === "github" ? x.login : x.email) ?? "signed in";
  return h_flex().id(`si-${kind}`).gap(10).items_center()
    .child(div().w(8).h(8).rounded(4).flex_none().bg(ok ? t.done : t.blocked))
    .child(div().w(120).flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(NAMES[kind]))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(ok ? t.muted : t.blocked)
      .child(x.signedIn ? (issue ? `${who}: ${issue}` : who) : "Not signed in"));
}

// A sign-in that exists but needs doing again.
function problem(kind, x) {
  if (!x?.signedIn) return null;
  if (kind === "claude" && x.refreshError) return `couldn't renew (${x.refreshError})`;
  if (kind === "codex" && x.expired) return "expired";
  if (kind === "github" && x.rejected) return "GitHub rejected it";
  if (kind === "github" && x.scopesOk === false) return "needs more access";
  return null;
}

// `kinds`: the rows to show. `button(id, label, primary, action)` is the view's own button; without one the rows only
// show where each sign-in stands (New session), and changing them is left to the Sign-ins dialog.
export function signinsPanel(view, kinds, button = null) {
  const t = theme();
  const si = view.si;
  const box = v_flex().gap(10);
  if (si.error && !si.data) return box.child(div().text_size(12).text_color(t.ansi1).child(si.error));
  if (!si.data) return box.child(div().text_size(12).text_color(t.dim).child("Reading the sign-ins…"));
  for (const kind of kinds) box.child(row(view, kind, button));
  if (si.error) box.child(div().text_size(11.5).text_color(t.ansi1).child(si.error));
  return box;
}

function row(view, kind, button) {
  if (!button) return statusRow(view, kind);
  const t = theme();
  const si = view.si;
  const x = si.data[kind] ?? {};
  const f = x.flow ?? { state: "idle" };
  const issue = problem(kind, x);
  const who = (kind === "github" ? x.login : x.email) ?? "signed in";
  const busy = si.busy === kind;
  const pending = f.state === "pending";
  const color = x.signedIn && !issue ? t.done : t.blocked;
  const status = x.signedIn ? (issue ? `${who}: ${issue}` : who) : "Not signed in";
  const head = h_flex().gap(10).items_center()
    .child(div().w(8).h(8).rounded(4).flex_none().bg(pending ? t.working : color))
    .child(div().w(120).flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(NAMES[kind]))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(issue || !x.signedIn ? t.blocked : t.muted).child(status));
  if (busy) head.child(div().text_size(12).text_color(t.dim).child("…"));
  else if (pending) head.child(button(`si-cancel-${kind}`, "Cancel", false, (cx) => act(view, cx, kind, ["cancel"])));
  else {
    if (x.signedIn) head.child(button(`si-out-${kind}`, si.armed === kind ? "Click again to sign out" : "Sign out", false, (cx) => {
      if (si.armed !== kind) { si.armed = kind; cx.notify(); return; }
      act(view, cx, kind, ["logout"]);
    }));
    head.child(button(`si-in-${kind}`, x.signedIn ? "Sign in again" : "Sign in", !x.signedIn || Boolean(issue), (cx) => {
      delete si.opened[kind];
      act(view, cx, kind, ["start"]);
    }));
  }
  const out = v_flex().id(`si-${kind}`).gap(6).child(head);
  const note = (text, c = t.muted) => div().pl(18).text_size(11.5).text_color(c).child(text);
  const waiting = (text) => h_flex().pl(18).gap(6).items_center().child(spinner(t.working))
    .child(div().text_size(11.5).text_color(t.muted).child(text));
  if (pending && !f.url) out.child(waiting("Starting the sign-in…"));
  else if (pending && kind === "claude" && si.submitted) out.child(waiting("Checking the code with Claude… this finishes by itself in a few seconds."));
  else if (pending && kind === "claude") {
    out.child(note("Approve in the browser page that just opened, then paste the code it shows here:"))
      .child(h_flex().pl(18).gap(8).items_center()
        .child(div().flex_1().child(Input.new(si.code).h(30).px(10).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
        .child(button("si-code", "Submit", true, (cx) => submitCode(view, cx)))
        .child(button("si-reopen-claude", "Open the page again", false, () => openUrl(f.url))));
  } else if (pending) {
    out.child(note("In the browser page that just opened, enter this code:"))
      .child(h_flex().pl(18).gap(10).items_center()
        .child(div().px(10).py(4).rounded(6).bg(t.raised).font_family("JetBrains Mono").text_size(16).font_semibold().text_color(t.foreground).child(f.code ?? "…"))
        .when(Boolean(f.code), (el) => el.child(button(`si-copy-${kind}`, si.copied === f.code ? "Copied" : "Copy", true, (cx) => cx.spawn(async (cx) => {
          try { await copyText(f.code); si.copied = f.code; si.error = null; } catch (e) { si.error = `Couldn't copy the code: ${e.message ?? e}`; }
          cx.notify();
        }))))
        .child(button(`si-reopen-${kind}`, "Open the page again", false, () => openUrl(f.url))))
      .child(waiting("Waiting for you to approve it there. Nothing else to do here: it finishes by itself a few seconds after you do."));
  } else if (Date.now() - (si.landed[kind] ?? 0) < DONE_MS) out.child(note("Signed in. Sandboxes pick it up within a minute.", t.done));
  else if (f.state === "failed") out.child(note(`The last sign-in failed: ${f.error ?? "no reason given"}`, t.ansi1));
  return out;
}
