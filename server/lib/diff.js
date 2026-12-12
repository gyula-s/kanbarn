// Parses a unified diff (GitHub's `application/vnd.github.diff`) into files and hunks.
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

const unquote = (p) => (p.startsWith('"') ? JSON.parse(p) : p);
const strip = (p) => (p === '/dev/null' ? null : unquote(p).replace(/^[ab]\//, ''));

export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      // Paths come from the ---/+++ or rename lines; this is the fallback when neither exists.
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(raw);
      file = { path: m?.[2] ?? raw, oldPath: m?.[1] ?? null, status: 'modified', binary: false, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (raw.startsWith('new file mode')) file.status = 'added';
      else if (raw.startsWith('deleted file mode')) file.status = 'deleted';
      else if (raw.startsWith('rename from ')) { file.status = 'renamed'; file.oldPath = raw.slice(12); }
      else if (raw.startsWith('rename to ')) file.path = raw.slice(10);
      else if (raw.startsWith('Binary files ')) file.binary = true;
      else if (raw.startsWith('--- ')) file.oldPath = strip(raw.slice(4));
      else if (raw.startsWith('+++ ')) {
        const p = strip(raw.slice(4));
        if (p) file.path = p;
      }
    }
    const h = HUNK.exec(raw);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[3]);
      hunk = { oldStart: oldNo, oldCount: Number(h[2] ?? 1), newStart: newNo, newCount: Number(h[4] ?? 1), header: h[5], lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const mark = raw[0];
    const body = raw.slice(1);
    if (mark === '+') hunk.lines.push({ type: 'add', text: body, newLine: newNo++ });
    else if (mark === '-') hunk.lines.push({ type: 'del', text: body, oldLine: oldNo++ });
    else if (mark === ' ') hunk.lines.push({ type: 'context', text: body, oldLine: oldNo++, newLine: newNo++ });
    // "\ No newline at end of file" and the trailing empty line carry no content.
  }
  for (const f of files) {
    if (f.status === 'deleted' && f.oldPath) f.path = f.oldPath;
    f.additions = f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.type === 'add').length, 0);
    f.deletions = f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.type === 'del').length, 0);
  }
  return files;
}
