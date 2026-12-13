// Spike: a read-only chat view of a Claude Code session, drawn from its transcript (~/.claude/projects/<folder>/*.jsonl)
// in a pane beside the terminal. The session keeps running in the terminal; this only reads what it writes.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { agents, exec, panes, theme } from "herdr";

const POLL_MS = 1500;
const FIRST_BYTES = 1_500_000; // how much of a long transcript the first read takes
const KEEP = 300; // items kept on screen
const RESULT_LINES = 40;
const MONO = "JetBrains Mono";
const spinner = (color) => svg("mods/kanbarn/spinner.svg").size(12).flex_none().text_color(color).spin(900);

// Prints the newest transcript's path and size, then either its tail (a new file, or one that shrank) or what came
// after `offset`. Runs where the session runs, so a sandbox's own home is read.
const READ = `d="$HOME/.claude/projects/$1"
f=$(ls -t "$d"/*.jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 0
n=$(wc -c < "$f" | tr -d ' ')
if [ "$f" != "$2" ] || [ "$3" -gt "$n" ]; then printf '%s\\n%s\\nR\\n' "$f" "$n"; tail -c ${FIRST_BYTES} "$f"
else printf '%s\\n%s\\nA\\n' "$f" "$n"; tail -c +$(( $3 + 1 )) "$f"; fi`;

const projectName = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

function utf8Length(s) {
  let n = 0;
  for (const ch of s) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
  return n;
}

export function initChat(view, cx, p) {
  view.chat = {
    terminal: p.terminal, cwd: p.cwd, machine: p.machine ?? null,
    file: null, offset: 0, rest: "", items: [], tools: new Map(), open: new Set(), seq: 0,
    error: null, busy: false, scroll: ScrollHandle.new(), follow: true,
  };
  const poll = (cx) => {
    const c = view.chat;
    if (c.busy) return;
    c.busy = true;
    cx.spawn(async (cx) => {
      try {
        const cwd = panes().find((x) => x.terminal === c.terminal)?.cwd ?? c.cwd;
        if (!cwd) throw new Error("This session's folder isn't known yet.");
        const r = await exec("sh", ["-c", READ, "sh", projectName(cwd), c.file ?? "", String(c.offset)], { on: c.machine, timeout: 10_000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't read the transcript");
        if (!r.stdout) { c.error = "No Claude transcript for this folder yet."; return; }
        const [file, size, mode] = r.stdout.split("\n", 3);
        let body = r.stdout.slice(file.length + size.length + mode.length + 3);
        if (mode === "R") {
          Object.assign(c, { file, items: [], tools: new Map(), rest: "" });
          if (Number(size) > FIRST_BYTES) body = body.slice(body.indexOf("\n") + 1);
        }
        const text = c.rest + body;
        const end = text.lastIndexOf("\n");
        c.rest = end < 0 ? text : text.slice(end + 1);
        c.offset = Number(size) - utf8Length(c.rest);
        const before = c.items.length;
        for (const line of (end < 0 ? "" : text.slice(0, end)).split("\n")) if (line) take(c, line);
        if (c.items.length > KEEP) c.items.splice(0, c.items.length - KEEP);
        c.error = null;
        if (c.follow && c.items.length !== before) c.scroll.scroll_to_item(c.items.length - 1);
      } catch (e) {
        c.error = String(e.message ?? e);
      } finally {
        c.busy = false;
        cx.notify();
      }
    });
  };
  poll(cx);
  cx.timer.every(POLL_MS, (cx) => {
    const s = view.chat.scroll;
    view.chat.follow = s.offset().y + s.viewport_size().height >= s.content_size().height - 40;
    poll(cx);
  });
}

// One transcript line into the items shown.
function take(c, line) {
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const key = () => `i${c.seq++}`;
  if (d.type === "system" && d.subtype === "compact_boundary") { c.items.push({ key: key(), kind: "divider", text: "Conversation compacted" }); return; }
  if ((d.type !== "user" && d.type !== "assistant") || d.isMeta || d.isSidechain) return;
  const content = d.message?.content;
  if (d.type === "user") {
    if (d.isCompactSummary) { c.items.push({ key: key(), kind: "fold", title: "Summary of the earlier conversation", body: text(content) }); return; }
    if (typeof content === "string") { userText(c, key, content); return; }
    for (const x of content ?? []) {
      if (x.type === "text") userText(c, key, x.text);
      else if (x.type === "image") c.items.push({ key: key(), kind: "note", text: "🖼 image" });
      else if (x.type === "tool_result") {
        const tool = c.tools.get(x.tool_use_id);
        if (tool) { tool.result = text(x.content); tool.error = Boolean(x.is_error); tool.done = true; }
      }
    }
    return;
  }
  for (const x of content ?? []) {
    if (x.type === "text" && x.text.trim()) c.items.push({ key: key(), kind: "text", text: x.text });
    else if (x.type === "thinking" && x.thinking?.trim()) c.items.push({ key: key(), kind: "fold", title: "Thinking", body: x.thinking });
    else if (x.type === "tool_use") {
      const tool = { key: key(), kind: "tool", name: x.name, input: x.input ?? {}, result: null, error: false, done: false };
      c.tools.set(x.id, tool);
      c.items.push(tool);
    }
  }
}

function text(content) {
  if (typeof content === "string") return content;
  return (content ?? []).map((x) => x.type === "text" ? x.text : x.type === "image" ? "[image]" : "").join("\n");
}

function userText(c, key, raw) {
  let s = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  const cmd = s.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (cmd) {
    const args = s.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
    c.items.push({ key: key(), kind: "note", text: `${cmd[1].trim()}${args ? ` ${args}` : ""}` });
    return;
  }
  const out = s.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/);
  if (out) { if (out[1].trim()) c.items.push({ key: key(), kind: "note", text: out[1].trim() }); return; }
  if (/^<(task-notification|local-command-caveat|bash-)/.test(s)) return;
  if (s) c.items.push({ key: key(), kind: "user", text: s });
}

// What a tool call is about, in one line.
function summary(name, i) {
  const first = (v) => String(v ?? "").split("\n")[0];
  if (name === "Bash") return i.description ?? first(i.command);
  if (i.file_path) return i.file_path;
  if (i.pattern) return i.pattern;
  if (i.url) return i.url;
  if (i.query) return i.query;
  if (i.description) return i.description;
  const v = Object.values(i).find((x) => typeof x === "string");
  return first(v);
}

function detail(name, i) {
  if (name === "Bash") return `$ ${i.command}`;
  if (name === "Edit") return `${i.file_path}\n${(i.old_string ?? "").split("\n").map((l) => `- ${l}`).join("\n")}\n${(i.new_string ?? "").split("\n").map((l) => `+ ${l}`).join("\n")}`;
  if (name === "Write") return `${i.file_path}\n${i.content ?? ""}`;
  return JSON.stringify(i, null, 2);
}

const clip = (s, n = RESULT_LINES) => {
  const lines = String(s ?? "").split("\n");
  return lines.length > n ? `${lines.slice(0, n).join("\n")}\n… ${lines.length - n} more lines` : lines.join("\n");
};

export function chatPane(view) {
  const t = theme();
  const c = view.chat;
  const working = agents().find((a) => a.address === c.terminal)?.status === "working";
  const toggle = (k) => (_e, cx) => { c.open.has(k) ? c.open.delete(k) : c.open.add(k); cx.notify(); };
  const mono = (s, color = t.muted) => div().font_family(MONO).text_size(11).text_color(color).child(s);
  const block = (s, color) => div().mt(4).p(8).rounded(6).bg(t.raised).border(1).border_color(t.border).child(mono(s, color));

  const item = (x) => {
    if (x.kind === "user") {
      return v_flex().gap(4).p(10).rounded(8).bg(t.raised).border(1).border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.dim).child("You"))
        .child(TextView.markdown(x.key, x.text.replace(/\n/g, "  \n")).raw_html(false).selectable(true).text_size(13).text_color(t.foreground));
    }
    if (x.kind === "text") return TextView.markdown(x.key, x.text).raw_html(false).selectable(true).text_size(13).text_color(t.foreground);
    if (x.kind === "divider") return h_flex().gap(8).items_center().py(4).child(div().flex_1().h(1).bg(t.border)).child(div().text_size(11).text_color(t.dim).child(x.text)).child(div().flex_1().h(1).bg(t.border));
    if (x.kind === "note") return mono(clip(x.text, 6), t.dim);
    const open = c.open.has(x.key);
    if (x.kind === "fold") {
      return v_flex()
        .child(h_flex().id(`h-${x.key}`).gap(6).items_center().cursor_pointer().on_click(toggle(x.key))
          .child(div().w(10).text_size(10).text_color(t.dim).child(open ? "▾" : "▸"))
          .child(div().text_size(12).italic().text_color(t.dim).child(x.title)))
        .when(open, (el) => el.child(block(clip(x.body, 200))));
    }
    const dot = !x.done ? spinner(t.working) : div().w(7).h(7).rounded(4).flex_none().bg(x.error ? t.blocked : t.done);
    return v_flex()
      .child(h_flex().id(`h-${x.key}`).gap(8).items_center().px(8).py(5).rounded(6).border(1).border_color(t.border)
        .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(toggle(x.key))
        .child(dot)
        .child(div().flex_none().font_family(MONO).text_size(11.5).font_semibold().text_color(t.foreground).child(x.name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(summary(x.name, x.input)))
        .child(div().text_size(10).text_color(t.dim).child(open ? "▾" : "▸")))
      .when(open, (el) => el.child(block(clip(detail(x.name, x.input), 80)))
        .when(x.result != null, (el) => el.child(block(clip(x.result) || "(no output)", x.error ? t.blocked : t.muted))));
  };

  return v_flex().size_full().bg(t.background)
    .child(h_flex().flex_none().h(34).px(12).gap(8).items_center().border_b(1).border_color(t.border).bg(t.chrome)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Chat"))
      .child(div().text_size(11).text_color(t.dim).child("read-only · type in the terminal"))
      .child(div().flex_1())
      .when(Boolean(c.file), (el) => el.child(div().max_w(220).truncate().font_family(MONO).text_size(10.5).text_color(t.dim).child(c.file.split("/").pop()))))
    .child(v_flex().id("chat-scroll").flex_1().min_h(0).overflow_y_scroll().track_scroll(c.scroll).px(16).py(12).gap(10)
      .when(Boolean(c.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(c.error)))
      .when(!c.error && !c.items.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("Reading the transcript…")))
      .children(c.items.map(item))
      .when(working, (el) => el.child(h_flex().gap(6).items_center().child(spinner(t.working)).child(div().text_size(12).text_color(t.muted).child("Working…")))));
}
