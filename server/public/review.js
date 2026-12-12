import hljs from '/vendor/hljs/es/highlight.min.js';
import { marked } from '/vendor/marked/marked.esm.js';
import DOMPurify from '/vendor/dompurify/purify.es.mjs';

const [, , owner, name, number] = location.pathname.split('/');
const repo = `${owner}/${name}`;
const API = `/api/review/${owner}/${name}/${number}`;
const $ = (sel, root = document) => root.querySelector(sel);
// Live before the PR loads, so you can go straight to GitHub.
$('#pr-gh').href = `https://github.com/${repo}/pull/${number}`;

let data = null;
// Ask panels and open composers survive a re-render; keyed by file, side and line.
const openAsks = new Set();
let rangeStart = null;

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || res.statusText);
  return out;
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

// GitHub's own rendered HTML, and Claude's markdown, both pass through DOMPurify.
function html(markup, className = 'md') {
  const node = el('div', { className });
  node.innerHTML = DOMPurify.sanitize(markup, { ADD_ATTR: ['target'] });
  node.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
  return node;
}
const markdown = (text) => html(marked.parse(text || ''));
// Check summaries come raw from third-party apps, unlike GitHub's sanitised HTML: no styling,
// forms or remote images, which would reach the app's server without GitHub's proxy.
function appMarkdown(text) {
  const node = el('div', { className: 'md' });
  node.innerHTML = DOMPurify.sanitize(marked.parse(text || ''), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'img', 'picture', 'video', 'audio', 'source'],
    FORBID_ATTR: ['style', 'background', 'poster', 'srcset'],
  });
  node.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
  return node;
}
// Links from checks are set by third-party apps, so only web addresses become links.
const webUrl = (u) => (/^https?:\/\//i.test(u ?? '') ? u : null);
// Claude's narrative uses `code` and **bold** inside plain sentences.
function inline(tag, text, className = '') {
  const node = el(tag, { className: `md ${className}` });
  node.innerHTML = DOMPurify.sanitize(marked.parseInline(text || ''));
  return node;
}

const ago = (iso) => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

function showError(message) {
  const box = $('#error');
  box.hidden = !message;
  box.textContent = message || '';
}

// Runs a write, then reloads the PR so the page shows what GitHub now holds. A `light` write
// (labels, people) redraws only the Conversation, so composers and edits elsewhere stay open.
async function act(fn, { light = false } = {}) {
  try {
    showError('');
    await fn();
    await load({ light });
    return true;
  } catch (err) {
    showError(err.message);
    return false;
  }
}

// --- Tone ------------------------------------------------------------------------

function tone() {
  const kind = $('#tone').value;
  return kind === 'custom' ? { kind, text: $('#tone-custom').value.trim() } : { kind };
}
$('#tone').value = localStorage.getItem('kb-tone') || 'default';
$('#tone-custom').value = localStorage.getItem('kb-tone-custom') || '';
$('#tone-custom').hidden = $('#tone').value !== 'custom';
$('#tone').addEventListener('change', () => {
  localStorage.setItem('kb-tone', $('#tone').value);
  $('#tone-custom').hidden = $('#tone').value !== 'custom';
  if (!$('#tone-custom').hidden) $('#tone-custom').focus();
});
$('#tone-custom').addEventListener('change', () => localStorage.setItem('kb-tone-custom', $('#tone-custom').value));

// --- Loading ---------------------------------------------------------------------

// Counts loads, so a poll that started before one can tell its answer is older.
let loads = 0;

async function load({ light = false } = {}) {
  const narrative = data?.narrative;
  const before = data;
  loads += 1;
  try {
    data = await api('GET', API);
    // A narrative stays valid until new commits land.
    if (narrative && narrative.sha === data.pr.headSha) data.narrative = narrative;
  } catch (err) {
    $('#pr-title').textContent = `${repo}#${number}`;
    showError(err.message);
    return;
  }
  document.title = `${data.pr.title} · #${data.pr.number}`;
  $('#stale').hidden = true;
  pollChanged = Date.now();
  renderHeader();
  measureHeader();
  if (light) {
    renderTimeline();
    renderSide();
    patchChecks(before);
    return schedulePoll();
  }
  renderFiles();
  renderConversation();
  renderCommits();
  renderChecks();
  if (data.narrative) renderNarrative();
  if (data.diffError) showError(`The diff couldn't be loaded: ${data.diffError}`);
  schedulePoll();
}

// Sticky file headers sit just under the (sticky) top bar and tabs, whose height varies.
function measureHeader() {
  const bar = $('.review-top').offsetHeight;
  document.documentElement.style.setProperty('--bar', `${bar}px`);
  document.documentElement.style.setProperty('--top', `${bar + $('.tabs').offsetHeight}px`);
}
window.addEventListener('resize', measureHeader);

const stateLabel = (pr) => (pr.state === 'OPEN' ? (pr.isDraft ? 'Draft' : 'Open') : pr.state === 'MERGED' ? 'Merged' : 'Closed');
const drafts = () => data.threads.flatMap((t) => t.comments).filter((c) => c.draft).length;

function renderHeader() {
  const { pr } = data;
  $('#pr-title').replaceChildren(`${pr.title} `, el('span', { className: 'pr-num', textContent: `#${pr.number}` }));
  $('#edit-title').hidden = !pr.can.update;
  $('#pr-gh').href = pr.url;
  const st = $('#pr-state');
  st.textContent = stateLabel(pr);
  st.className = `pill state-${stateLabel(pr).toLowerCase()}`;
  const commits = `${data.commitCount} commit${data.commitCount === 1 ? '' : 's'}`;
  $('#pr-sub').replaceChildren(
    el('span', { className: 'pr-author', textContent: pr.author }), pr.state === 'MERGED' ? ` merged ${commits} into ` : ` wants to merge ${commits} into `,
    el('code', { textContent: pr.base }), ' from ', el('code', { textContent: pr.crossRepo && pr.headRepo ? `${pr.headRepo.split('/')[0]}:${pr.head}` : pr.head }),
    el('span', { className: 'adds', textContent: `+${pr.additions}` }), el('span', { className: 'dels', textContent: `−${pr.deletions}` }),
    el('span', { className: 'pr-repo', textContent: repo }),
  );
  const n = drafts();
  $('#finish').replaceChildren('Finish review', n ? el('span', { className: 'finish-n', textContent: n }) : '');
  $('#finish').disabled = pr.state !== 'OPEN';
  const viewed = data.files.filter((f) => f.viewed).length;
  $('#viewed-count').replaceChildren(
    el('span', { className: 'viewed-bar' }, el('span', { style: `width:${data.files.length ? (viewed / data.files.length) * 100 : 0}%` })),
    `${viewed} of ${data.files.length} viewed`,
  );
  $('#files-count').textContent = data.files.length;
  const comments = data.timeline.filter((t) => t.kind === 'comment' || (t.kind === 'review' && t.bodyHTML)).length;
  $('#conv-count').textContent = data.timelineHidden ? `${comments}+` : comments || '';
  $('#commits-count').textContent = data.commitCount;
}

$('#edit-title').addEventListener('click', () => {
  const form = $('#title-form');
  form.title.value = data.pr.title;
  form.hidden = false;
  $('.pr-title-row').hidden = true;
  form.title.focus();
  form.title.select();
});
const closeTitle = () => { $('#title-form').hidden = true; $('.pr-title-row').hidden = false; measureHeader(); $('#edit-title').focus(); };
$('#title-cancel').addEventListener('click', closeTitle);
$('#title-form').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTitle(); });
$('#title-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = e.currentTarget.title.value.trim();
  if (!title || title === data.pr.title) return closeTitle();
  if (await act(() => api('PATCH', `${API}/pr`, { prId: data.pr.id, title }))) closeTitle();
});

// --- Files tab ---------------------------------------------------------------------

const EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', cs: 'csharp', swift: 'swift',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  json: 'json', yml: 'yaml', yaml: 'yaml', md: 'markdown', sh: 'bash', zsh: 'bash', sql: 'sql', toml: 'ini', ini: 'ini',
  php: 'php', tf: 'ini', graphql: 'graphql', dockerfile: 'dockerfile',
};
function langFor(path) {
  const base = path.split('/').pop().toLowerCase();
  const lang = base === 'dockerfile' ? 'dockerfile' : EXT[base.split('.').pop()];
  return lang && hljs.getLanguage(lang) ? lang : null;
}
function codeCell(text, lang) {
  const code = el('code');
  if (lang) code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
  else code.textContent = text;
  return code;
}

const fileId = (path) => `f-${path.replace(/[^A-Za-z0-9]/g, '_')}`;
const anchorOf = (l) => (l.type === 'del' ? { side: 'LEFT', line: l.oldLine } : { side: 'RIGHT', line: l.newLine });
const askKey = (path, side, line) => `${path}|${side}|${line}`;

function renderTree() {
  const filter = $('#file-filter').value.toLowerCase();
  const hideViewed = $('#hide-viewed').checked;
  const item = (f) => {
    if (filter && !f.path.toLowerCase().includes(filter)) return null;
    if (hideViewed && f.viewed) return null;
    const open = data.threads.filter((t) => t.path === f.path && !t.resolved).length;
    return el('a', { className: `tree-item${f.viewed ? ' viewed' : ''}`, href: `#${fileId(f.path)}`, title: f.path },
      el('span', { className: `st st-${f.status}`, textContent: f.status[0].toUpperCase() }),
      el('span', { className: 'tree-path', textContent: f.path }),
      open ? el('span', { className: 'tree-note', textContent: `${open} open` }) : null,
      f.viewed ? el('span', { className: 'tree-note', textContent: '✓' }) : null);
  };
  const areas = data.narrative?.areas;
  if (!areas) return $('#tree').replaceChildren(...data.files.map(item).filter(Boolean));
  const byPath = new Map(data.files.map((f) => [f.path, f]));
  $('#tree').replaceChildren(...areas.map((a) => el('div', { className: 'tree-area' },
    el('div', { className: 'tree-area-title', textContent: a.title }),
    ...a.files.map((p) => byPath.get(p)).filter(Boolean).map(item).filter(Boolean))));
}

function orderedFiles() {
  const areas = data.narrative?.areas;
  if (!areas) return data.files;
  const byPath = new Map(data.files.map((f) => [f.path, f]));
  const seen = new Set();
  const out = [];
  for (const p of areas.flatMap((a) => a.files)) {
    if (byPath.has(p) && !seen.has(p)) { seen.add(p); out.push(byPath.get(p)); }
  }
  return out.concat(data.files.filter((f) => !seen.has(f.path)));
}

function renderFiles() {
  renderTree();
  const hideViewed = $('#hide-viewed').checked;
  $('#files').replaceChildren(...orderedFiles().filter((f) => !(hideViewed && f.viewed)).map(renderFile));
  if (!data.files.length && !data.diffError) $('#files').append(el('p', { className: 'hint', textContent: 'No changed files.' }));
}

function renderFile(f) {
  const threads = data.threads.filter((t) => t.path === f.path);
  const lang = langFor(f.path);
  const viewed = el('input', { type: 'checkbox', checked: f.viewed });
  viewed.addEventListener('change', () => toggleViewed(f, viewed.checked));
  const outdated = threads.filter((t) => t.line == null && ($('#show-resolved').checked || !t.resolved));

  const head = el('header', { className: 'file-head' },
    el('button', { className: 'ghost fold', textContent: f.viewed ? '▸' : '▾', title: 'Collapse' }),
    el('span', { className: 'file-path', textContent: f.oldPath && f.status === 'renamed' ? `${f.oldPath} → ${f.path}` : f.path }),
    f.status === 'modified' ? null : el('span', { className: `st st-${f.status}`, textContent: f.status }),
    f.additions ? el('span', { className: 'adds', textContent: `+${f.additions}` }) : null,
    f.deletions ? el('span', { className: 'dels', textContent: `−${f.deletions}` }) : null,
    el('span', { className: 'spacer' }),
    el('label', { className: 'viewed-box' }, viewed, ' Viewed'));
  const fold = head.querySelector('.fold');
  fold.onclick = () => {
    body.hidden = !body.hidden;
    fold.textContent = body.hidden ? '▸' : '▾';
  };

  const body = el('div', { className: 'file-body', hidden: f.viewed });
  if (outdated.length) {
    body.append(el('details', { className: 'outdated' },
      el('summary', { textContent: `${outdated.length} outdated thread${outdated.length > 1 ? 's' : ''} (the lines changed since)` }),
      ...outdated.map((t) => renderThread(t))));
  }
  if (f.binary) body.append(el('p', { className: 'hint pad', textContent: 'Binary file' }));
  else if (f.tooLarge) body.append(el('p', { className: 'hint pad', textContent: 'GitHub doesn’t show diffs this large' }));
  else if (!f.hunks.length) body.append(el('p', { className: 'hint pad', textContent: 'No content changes' }));
  else body.append(renderTable(f, threads, lang));
  return el('section', { className: 'file', id: fileId(f.path) }, head, body);
}

function renderTable(f, threads, lang) {
  // A fixed layout takes column widths from the first row, which is a full-width hunk row.
  const table = el('table', { className: 'diff' },
    el('colgroup', {}, el('col', { className: 'acts' }), el('col', { className: 'ln' }), el('col', { className: 'ln' }), el('col')));
  const showResolved = $('#show-resolved').checked;
  f.hunks.forEach((h, hi) => {
    table.append(el('tr', { className: 'hunk' }, el('td', { colSpan: 4, textContent: `@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@ ${h.header || ''}` })));
    for (const l of h.lines) {
      const a = anchorOf(l);
      const row = el('tr', { className: `line ${l.type}` },
        el('td', { className: 'acts' },
          el('span', { className: 'line-acts' },
            el('button', { className: 'line-act', textContent: '+', title: 'Comment (Shift-click a second line for a range)', onclick: (e) => openComposer(f, h, hi, l, row, e.shiftKey) }),
            el('button', { className: 'line-act ask', textContent: '?', title: 'Ask Claude about this line', onclick: () => toggleAsk(f, l, row) }))),
        el('td', { className: 'ln', textContent: l.oldLine ?? '' }),
        el('td', { className: 'ln', textContent: l.newLine ?? '' }),
        el('td', { className: 'code' },
          el('span', { className: 'sign', textContent: l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' ' }),
          codeCell(l.text, lang)));
      Object.assign(row.dataset, { side: a.side, line: a.line, hunk: hi });
      table.append(row);
      for (const t of threads) {
        if (t.line === a.line && t.side === a.side && (showResolved || !t.resolved || t.comments.some((c) => c.draft))) {
          table.append(el('tr', { className: 'thread-row' }, el('td', { colSpan: 4 }, renderThread(t))));
        }
      }
      if (openAsks.has(askKey(f.path, a.side, a.line))) table.append(askRow(f, l));
    }
  });
  return table;
}

async function toggleViewed(f, viewed) {
  f.viewed = viewed;
  renderHeader();
  const section = document.getElementById(fileId(f.path));
  section.querySelector('.file-body').hidden = viewed;
  section.querySelector('.fold').textContent = viewed ? '▸' : '▾';
  if (viewed) section.nextElementSibling?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  renderTree();
  try {
    await api('POST', `${API}/viewed`, { prId: data.pr.id, path: f.path, viewed });
  } catch (err) {
    showError(err.message);
  }
}

// --- Threads and comments -------------------------------------------------------------

function renderThread(t) {
  const hasDraft = t.comments.some((c) => c.draft);
  const first = t.comments[0];
  const resolve = el('button', {
    type: 'button', className: 'ghost', textContent: t.resolved ? 'Unresolve' : 'Resolve',
    onclick: (e) => { e.preventDefault(); act(() => api('POST', `${API}/thread/${t.id}/resolve`, { resolved: !t.resolved })); },
  });
  const summary = el('summary', {},
    el('span', { className: `thread-state${t.resolved ? ' resolved' : ''}`, textContent: t.resolved ? 'Resolved' : 'Open' }),
    t.outdated ? el('span', { textContent: 'Outdated' }) : null,
    hasDraft ? el('span', { className: 'tag draft', textContent: 'Draft' }) : null,
    el('span', { textContent: first?.author ?? '' }),
    el('span', { textContent: `${t.comments.length} comment${t.comments.length === 1 ? '' : 's'}` }),
    t.line == null && t.originalLine ? el('span', { textContent: `was line ${t.originalLine}` }) : null);
  const reply = el('form', { className: 'reply' },
    el('textarea', { name: 'body', rows: 1, placeholder: 'Reply (added to your review)' }),
    el('button', { className: 'ghost', textContent: 'Reply' }),
    hasDraft && t.comments.length === 1 ? null : resolve);
  reply.addEventListener('submit', (e) => {
    e.preventDefault();
    const body = reply.body.value;
    if (!body.trim()) return;
    act(async () => {
      const res = await api('POST', `${API}/reply`, { prId: data.pr.id, pendingReviewId: data.pendingReviewId, threadId: t.id, body });
      data.pendingReviewId = res.pendingReviewId;
    });
  });
  return el('details', { className: `thread${t.resolved ? ' is-resolved' : ''}`, open: !t.resolved || hasDraft },
    summary, ...t.comments.map(renderComment), reply);
}

// GitHub's picture when there is one, else the first letter.
function avatar(name, url, size = 22) {
  if (!url) return el('span', { className: 'avatar', textContent: (name || '?')[0].toUpperCase(), style: `width:${size}px;height:${size}px` });
  return el('img', { className: 'avatar', src: url, alt: '', width: size, height: size, loading: 'lazy', referrerPolicy: 'no-referrer' });
}

// One floating popover for pickers and reactions. It lives outside the page's re-rendered
// parts, and `onClose` runs once however it closes (outside click, Escape or its anchor).
const pop = el('div', { className: 'popover', hidden: true });
document.body.append(pop);
let popAnchor = null;
let popClose = null;

function openPopover(anchor, children, className = '', onClose = null) {
  if (popAnchor === anchor) return closePopover();
  closePopover();
  pop.className = `popover ${className}`;
  pop.replaceChildren(...children.filter(Boolean));
  pop.hidden = false;
  popAnchor = anchor;
  popClose = onClose;
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8));
  const below = r.bottom + 6 + pop.offsetHeight <= window.innerHeight;
  pop.style.left = `${left + window.scrollX}px`;
  pop.style.top = `${(below ? r.bottom + 6 : Math.max(8, r.top - 6 - pop.offsetHeight)) + window.scrollY}px`;
  pop.querySelector('input, button')?.focus();
}

function closePopover() {
  if (!popAnchor) return;
  const done = popClose;
  popAnchor = null;
  popClose = null;
  pop.hidden = true;
  done?.();
}

document.addEventListener('mousedown', (e) => {
  if (popAnchor && !pop.contains(e.target) && !popAnchor.contains(e.target)) closePopover();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !popAnchor) return;
  const anchor = popAnchor;
  closePopover();
  anchor.focus();
});

function renderComment(c) {
  const node = el('div', { className: 'comment' },
    avatar(c.author, c.avatar),
    el('div', { className: 'comment-main' },
      el('div', { className: 'comment-head' },
        el('b', { textContent: c.author }),
        c.draft ? el('span', { className: 'tag draft', textContent: 'Draft' }) : null,
        el('span', { className: 'hint', textContent: ago(c.createdAt) }),
        el('span', { className: 'spacer' }),
        c.draft ? el('button', { className: 'ghost small', textContent: 'Edit', onclick: () => editComment(c, node) }) : null,
        c.draft ? el('button', { className: 'ghost small danger', textContent: 'Remove', onclick: () => act(() => api('DELETE', `${API}/comment/${c.id}`)) }) : null),
      html(c.bodyHTML, 'md gh-body')));
  return node;
}

// Swaps `node` for a markdown editor; Cancel puts it back.
function editInPlace(node, value, { rows = 4, save = 'Save', onSave }) {
  const form = el('form', { className: 'composer' },
    el('textarea', { name: 'body', rows, value: value ?? '' }),
    el('div', { className: 'composer-actions' },
      el('span', { className: 'spacer' }),
      el('button', { type: 'button', textContent: 'Cancel', onclick: () => form.replaceWith(node) }),
      el('button', { className: 'primary', textContent: save })));
  form.addEventListener('submit', (e) => { e.preventDefault(); act(() => onSave(form.body.value)); });
  node.replaceWith(form);
  form.body.focus();
}

const editComment = (c, node) => editInPlace(node, c.body, { onSave: (body) => api('PATCH', `${API}/comment/${c.id}`, { body }) });

// A range is two clicks in the same hunk and side: click one line's +, then Shift-click another's.
function openComposer(f, h, hi, l, row, shift) {
  const a = anchorOf(l);
  let start = null;
  if (shift && rangeStart && rangeStart.path === f.path && rangeStart.hunk === hi && rangeStart.side === a.side && rangeStart.line !== a.line) {
    start = Math.min(rangeStart.line, a.line);
  }
  const end = start ? Math.max(rangeStart.line, a.line) : a.line;
  rangeStart = { path: f.path, hunk: hi, ...a };
  document.querySelectorAll('.composer-row').forEach((r) => r.remove());
  document.querySelectorAll('tr.selected').forEach((r) => r.classList.remove('selected'));
  const rows = [...row.closest('table').querySelectorAll(`tr.line[data-hunk="${hi}"][data-side="${a.side}"]`)]
    .filter((r) => Number(r.dataset.line) >= (start ?? end) && Number(r.dataset.line) <= end);
  rows.forEach((r) => r.classList.add('selected'));
  const lastRow = rows[rows.length - 1] || row;
  const selected = h.lines.filter((x) => { const y = anchorOf(x); return y.side === a.side && y.line >= (start ?? end) && y.line <= end; });

  const textarea = el('textarea', { name: 'body', rows: 4, placeholder: 'Comment in markdown. Added to your review; posts when you finish it.' });
  const form = el('form', { className: 'composer' },
    el('div', { className: 'hint', textContent: start ? `Lines ${start}–${end}` : `Line ${end}` }),
    textarea,
    el('div', { className: 'composer-actions' },
      a.side === 'RIGHT' ? el('button', {
        type: 'button', className: 'ghost', textContent: '± Suggestion', title: 'Propose replacement code for these lines',
        onclick: () => {
          textarea.setRangeText(`\`\`\`suggestion\n${selected.map((x) => x.text).join('\n')}\n\`\`\`\n`, textarea.selectionStart, textarea.selectionEnd, 'end');
          textarea.focus();
        },
      }) : null,
      el('span', { className: 'spacer' }),
      el('button', { type: 'button', textContent: 'Cancel', onclick: () => { form.closest('tr').remove(); rows.forEach((r) => r.classList.remove('selected')); } }),
      el('button', { className: 'primary', textContent: 'Add to review' })));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!textarea.value.trim()) return;
    act(async () => {
      const res = await api('POST', `${API}/comment`, {
        prId: data.pr.id, pendingReviewId: data.pendingReviewId, path: f.path, side: a.side, line: end, startLine: start, body: textarea.value,
      });
      data.pendingReviewId = res.pendingReviewId;
      rangeStart = null;
    });
  });
  lastRow.after(el('tr', { className: 'composer-row' }, el('td', { colSpan: 4 }, form)));
  textarea.focus();
}

// --- Ask Claude -------------------------------------------------------------------------

// Each line's conversation stays in this browser, so reopening its ? brings it back.
const askStoreKey = (path, side, line) => `kb-ask:${repo}#${number}:${path}:${side}:${line}`;
const loadAsk = (k) => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } };

function toggleAsk(f, l, row) {
  const a = anchorOf(l);
  const key = askKey(f.path, a.side, a.line);
  if (openAsks.has(key)) {
    openAsks.delete(key);
    let r = row.nextElementSibling;
    while (r && !r.classList.contains('line')) {
      const n = r.nextElementSibling;
      if (r.classList.contains('ask-row')) r.remove();
      r = n;
    }
    return;
  }
  openAsks.add(key);
  const ask = askRow(f, l);
  row.after(ask);
  ask.querySelector('textarea').focus();
}

function askRow(f, l) {
  const a = anchorOf(l);
  const storeKey = askStoreKey(f.path, a.side, a.line);
  let history = loadAsk(storeKey);
  const log = el('div', { className: 'ask-log' });
  const turn = (role, text) => el('div', { className: `ask-turn ${role}` },
    el('div', { className: 'ask-who', textContent: role === 'user' ? 'You' : 'Claude' }),
    role === 'user' ? el('div', { className: 'md', textContent: text }) : markdown(text));
  const draw = () => log.replaceChildren(...history.map((h) => turn(h.role, h.text)));
  draw();

  const textarea = el('textarea', { rows: 2, placeholder: 'Ask about this line, e.g. "why is this needed?" (Enter to ask)' });
  const askBtn = el('button', { className: 'primary', textContent: 'Ask' });
  const form = el('form', { className: 'ask-form' }, textarea,
    el('div', { className: 'composer-actions' },
      el('span', { className: 'hint', textContent: 'Private: Claude reads the diff and file, nothing is posted.' }),
      el('span', { className: 'spacer' }),
      el('button', { type: 'button', className: 'ghost', textContent: 'Clear', onclick: () => { history = []; localStorage.removeItem(storeKey); draw(); } }),
      askBtn));
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const question = textarea.value.trim();
    if (!question || askBtn.disabled) return;
    const selection = String(document.getSelection() || '').slice(0, 30_000);
    textarea.value = '';
    askBtn.disabled = true;
    log.append(turn('user', question));
    const answer = el('div', { className: 'md streaming', textContent: '…' });
    log.append(el('div', { className: 'ask-turn assistant' }, el('div', { className: 'ask-who', textContent: 'Claude' }), answer));
    let text = '';
    try {
      const res = await fetch(`${API}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: f.path, line: a.line, side: a.side, question, history, selection, headSha: data.pr.headSha, title: data.pr.title, tone: tone() }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const msg = JSON.parse(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          if (msg.error) throw new Error(msg.error);
          if (msg.delta) text += msg.delta;
          if (msg.done) text = msg.text;
        }
        if (text) answer.replaceChildren(...markdown(text).childNodes);
      }
      history = [...history, { role: 'user', text: question }, { role: 'assistant', text }].slice(-16);
      localStorage.setItem(storeKey, JSON.stringify(history));
      draw();
    } catch (err) {
      log.lastChild.replaceWith(el('div', { className: 'error', textContent: `Claude couldn't answer: ${err.message}` }));
      textarea.value = question;
    }
    askBtn.disabled = false;
  });
  return el('tr', { className: 'ask-row' }, el('td', { colSpan: 4 }, el('div', { className: 'ask' }, log, form)));
}

// --- Narrative ----------------------------------------------------------------------------

async function generateNarrative(regenerate = false) {
  const box = $('#narrative');
  box.replaceChildren(el('span', { className: 'hint', textContent: 'Claude is reading the PR… (this can take a minute or two)' }));
  try {
    data.narrative = { ...(await api('POST', `${API}/narrative`, { tone: tone(), regenerate })), sha: data.pr.headSha };
    renderNarrative();
    renderFiles();
  } catch (err) {
    box.replaceChildren(el('p', { className: 'error', textContent: err.message }),
      el('button', { textContent: 'Try again', onclick: () => generateNarrative(true) }));
  }
}

function renderNarrative() {
  const n = data.narrative;
  const jump = (p) => el('a', { href: `#${fileId(p)}`, className: 'area-file', textContent: p });
  $('#narrative').replaceChildren(
    el('div', { className: 'narrative-head' }, el('h2', { textContent: 'Narrative' }), el('span', { className: 'spacer' }),
      el('button', { className: 'ghost small', textContent: 'Regenerate', onclick: () => generateNarrative(true) })),
    ...(n.summary ? [inline('p', n.summary, 'summary')] : []),
    el('div', { className: 'areas' }, ...n.areas.map((a, i) => el('div', { className: 'area' },
      el('div', { className: 'area-title' }, el('span', { className: 'area-num', textContent: i + 1 }), a.title), inline('p', a.description),
      el('div', { className: 'area-files' }, ...a.files.map(jump))))),
    ...(n.scrutiny.length ? [el('div', { className: 'scrutiny' }, el('h3', { textContent: 'Worth scrutinising' }),
      el('ul', {}, ...n.scrutiny.map((s) => inline('li', s))))] : []));
}

$('#narrative-btn').addEventListener('click', () => generateNarrative());

// --- Conversation tab ------------------------------------------------------------------------

const REVIEW_STATE = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'commented', DISMISSED: 'dismissed', REQUESTED: 'awaiting review' };
const REVIEW_ICON = { APPROVED: '✓', CHANGES_REQUESTED: '±', COMMENTED: '💬', DISMISSED: '–', REQUESTED: '●' };
const EMOJI = { THUMBS_UP: '👍', THUMBS_DOWN: '👎', LAUGH: '😄', HOORAY: '🎉', CONFUSED: '😕', HEART: '❤️', ROCKET: '🚀', EYES: '👀' };
const code = (t) => el('code', { textContent: t ?? '' });
const when = (iso) => el('span', { className: 'hint', textContent: ago(iso), title: new Date(iso).toLocaleString() });

const labelColor = (c) => (/^[0-9a-f]{6}$/i.test(c ?? '') ? c : '8b949e');

// GitHub's label colours, with dark or light text to match.
function labelChip(l) {
  const hex = labelColor(l?.color);
  const n = parseInt(hex, 16);
  const light = (((n >> 16) * 299) + (((n >> 8) & 255) * 587) + ((n & 255) * 114)) / 1000 > 150;
  return el('span', { className: 'label', textContent: l?.name ?? '', title: l?.description || '', style: `background:#${hex};color:${light ? '#1f2328' : '#fff'}` });
}

// A reaction updates its own bar rather than reloading the page, so nothing else is redrawn.
function reactionBar(subjectId, list = []) {
  let busy = false;
  const toggle = async (content, on) => {
    if (busy) return;
    busy = true;
    try {
      showError('');
      await api('POST', `${API}/react`, { subjectId, content, on });
    } catch (err) {
      return showError(err.message);
    } finally {
      busy = false;
    }
    const r = list.find((x) => x.content === content);
    if (r) { r.count += on ? 1 : -1; r.mine = on; } else if (on) list.push({ content, count: 1, mine: true });
    const next = list.filter((x) => x.count > 0);
    list.splice(0, list.length, ...next);
    bar.replaceWith(reactionBar(subjectId, list));
  };
  const add = el('button', {
    type: 'button', className: 'reaction add', textContent: '☺', title: 'Add a reaction',
    onclick: (e) => openPopover(e.currentTarget, Object.entries(EMOJI).map(([k, v]) => el('button', {
      type: 'button', className: `react-pick${list.some((r) => r.content === k && r.mine) ? ' mine' : ''}`, textContent: v, title: k.toLowerCase().replace('_', ' '),
      onclick: () => { closePopover(); toggle(k, !list.some((r) => r.content === k && r.mine)); },
    })), 'react-pop'),
  });
  const bar = el('div', { className: 'reactions' },
    ...list.map((r) => el('button', { type: 'button', className: `reaction${r.mine ? ' mine' : ''}`, title: r.mine ? 'Remove your reaction' : 'React', onclick: () => toggle(r.content, !r.mine) }, `${EMOJI[r.content] ?? '?'} ${r.count}`)),
    add);
  return bar;
}

// Deletes take two clicks, like everywhere else here.
// The second click disarms it and ignores clicks until `fn` settles, so a third can't fire it again.
function armed(button, label, armedLabel, fn) {
  let timer = null;
  const disarm = () => { clearTimeout(timer); button.classList.remove('armed'); button.textContent = label; };
  button.addEventListener('click', async () => {
    if (button.ariaDisabled === 'true') return;
    if (!button.classList.contains('armed')) {
      button.classList.add('armed');
      button.textContent = armedLabel;
      timer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    // Not `disabled`: inside a modal that would drop focus to <body>.
    button.ariaDisabled = 'true';
    try { await fn(); } finally { button.ariaDisabled = 'false'; }
  });
  return button;
}

// A comment box like GitHub's: a header bar, the rendered body, reactions. `edit` saves new markdown.
function commentCard(c, { verb = 'commented', edit = null, remove = null, empty = 'No description provided.' } = {}) {
  const body = el('div', { className: 'tl-card-body' },
    c.bodyHTML ? html(c.bodyHTML, 'md gh-body') : el('p', { className: 'hint', textContent: empty }),
    c.id && c.reactions ? reactionBar(c.id, c.reactions) : null);
  const startEdit = () => editInPlace(body, c.body, { rows: 8, save: 'Update comment', onSave: edit });
  const head = el('div', { className: 'tl-head' },
    el('b', { textContent: c.author }), ` ${verb} `, when(c.at),
    el('span', { className: 'spacer' }),
    edit ? el('button', { type: 'button', className: 'ghost small', textContent: 'Edit', onclick: startEdit }) : null,
    remove ? armed(el('button', { type: 'button', className: 'ghost small danger', textContent: 'Delete' }), 'Delete', 'Click again to delete', () => act(remove)) : null);
  return el('div', { className: 'tl-comment' }, avatar(c.author, c.avatar, 36), el('div', { className: 'tl-card' }, head, body));
}

const EVENT = {
  'force-pushed': (e) => ['force-pushed the branch from ', code(e.from), ' to ', code(e.to)],
  labeled: (e) => ['added ', labelChip(e.label)],
  unlabeled: (e) => ['removed ', labelChip(e.label)],
  'review-requested': (e) => [`requested a review from ${e.target || 'someone'}`],
  'review-request-removed': (e) => [`removed the review request for ${e.target || 'someone'}`],
  assigned: (e) => [e.target === e.actor ? 'self-assigned this' : `assigned ${e.target}`],
  unassigned: (e) => [e.target === e.actor ? 'removed their assignment' : `unassigned ${e.target}`],
  merged: (e) => ['merged commit ', code(e.sha), ' into ', code(e.into)],
  closed: () => ['closed this'],
  reopened: () => ['reopened this'],
  ready: () => ['marked this pull request as ready for review'],
  draft: () => ['marked this pull request as draft'],
  renamed: (e) => ['changed the title ', el('del', { textContent: e.from }), ' ', el('b', { textContent: e.to })],
  'branch-deleted': () => ['deleted the branch'],
  'branch-restored': () => ['restored the branch'],
  'auto-merge-on': () => ['enabled auto-merge'],
  'auto-merge-off': () => ['disabled auto-merge'],
  'review-dismissed': (e) => ['dismissed a review', e.message ? `: ${e.message}` : ''],
  'base-changed': (e) => ['changed the base branch from ', code(e.from), ' to ', code(e.to)],
};

const eventRow = (icon, tone, who, pic, parts, at) => el('div', { className: 'tl-event' },
  el('span', { className: `tl-icon ${tone}`, textContent: icon }),
  pic !== undefined ? avatar(who, pic, 20) : null,
  el('span', { className: 'tl-text' }, el('b', { textContent: who }), ' ', ...parts, ' ', at ? when(at) : null));

function timelineNode(t) {
  if (t.kind === 'comment') {
    return commentCard(t, {
      edit: t.canEdit ? (body) => api('PATCH', `${API}/issue-comment/${t.id}`, { body }) : null,
      remove: t.canDelete ? () => api('DELETE', `${API}/issue-comment/${t.id}`) : null,
    });
  }
  if (t.kind === 'review') {
    const tone = { APPROVED: 'ok', CHANGES_REQUESTED: 'bad', DISMISSED: '' }[t.state] ?? '';
    const words = { APPROVED: 'approved these changes', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'reviewed', DISMISSED: 'reviewed (dismissed)' }[t.state] ?? 'reviewed';
    const row = eventRow(REVIEW_ICON[t.state] ?? '•', tone, t.author, t.avatar,
      [words, t.comments ? ` · ${t.comments} comment${t.comments === 1 ? '' : 's'}` : ''], t.at);
    return t.bodyHTML ? el('div', { className: 'tl-review' }, row, commentCard(t, { verb: 'left a review' })) : row;
  }
  if (t.kind === 'commits') {
    return el('div', { className: 'tl-commits' },
      eventRow('⎇', '', t.actor, t.avatar, [`added ${t.list.length} commit${t.list.length === 1 ? '' : 's'}`], t.at),
      ...t.list.map((c) => el('div', { className: 'tl-commit' },
        el('span', { className: 'tl-commit-dot' }),
        el('span', { className: 'tl-commit-msg', textContent: c.headline, title: c.headline }),
        checkIcon(data.commits.find((x) => x.oid === c.oid)?.checks),
        el('a', { className: 'sha', href: webUrl(c.url), target: '_blank', rel: 'noopener', textContent: c.sha }))));
  }
  const tone = { merged: 'merged', closed: 'bad', reopened: 'ok', ready: 'ok', 'branch-deleted': '', 'review-dismissed': '' }[t.type] ?? '';
  const icon = { merged: '⇵', closed: '✕', reopened: '↺', labeled: '◆', unlabeled: '◇', renamed: '✎', 'force-pushed': '↟', 'branch-deleted': '⌫' }[t.type] ?? '•';
  return eventRow(icon, tone, t.actor, t.avatar, (EVENT[t.type] ?? (() => [t.type]))(t), t.at);
}

function renderTimeline() {
  const items = [];
  for (const t of data.timeline) {
    const prev = items[items.length - 1];
    // A run of commits reads as one push; the "closed" that comes with a merge is left out.
    if (t.kind === 'commit') {
      if (prev?.kind === 'commits') prev.list.push(t);
      else items.push({ kind: 'commits', at: t.at, actor: t.actor, avatar: t.avatar, list: [t] });
      continue;
    }
    if (t.type === 'closed' && prev?.type === 'merged') continue;
    items.push(t);
  }
  const hidden = data.timelineHidden
    ? el('p', { className: 'hint tl-hidden' }, `${data.timelineHidden} earlier item${data.timelineHidden === 1 ? ' isn’t' : 's aren’t'} shown. `,
      el('a', { href: `https://github.com/${repo}/pull/${number}`, target: '_blank', rel: 'noopener', textContent: 'See them on GitHub ↗' }))
    : null;
  $('#timeline').replaceChildren(...[hidden, ...items.map(timelineNode)].filter(Boolean));
}

function renderConversation() {
  const { pr } = data;
  const body = commentCard({ id: pr.id, author: pr.author, avatar: pr.avatar, at: pr.createdAt, body: pr.body, bodyHTML: pr.bodyHTML, reactions: pr.reactions },
    { verb: 'opened this', edit: pr.can.update ? (text) => api('PATCH', `${API}/pr`, { prId: pr.id, body: text }) : null });
  $('#pr-body').replaceChildren(...body.childNodes);
  renderTimeline();
  renderSide();
  renderMergeBox();
  renderCloseButton();
}

// --- Sidebar: reviewers, assignees, labels ----------------------------------------------------

const PICKER = {
  labels: { title: 'Apply labels', options: 'labels', key: (o) => o.name, current: () => data.pr.labels.map((l) => l.name) },
  assignees: { title: 'Assign people', options: 'users', key: (o) => o.login, current: () => data.pr.assignees.map((a) => a.login) },
  reviewers: { title: 'Request reviews', options: 'users', key: (o) => o.login, current: () => data.reviewers.filter((r) => r.state === 'REQUESTED' && !r.team).map((r) => r.name) },
};

// Choices are applied when the picker closes, as on GitHub, so several toggles are one change.
async function openPicker(kind, anchor) {
  if (popAnchor === anchor) return closePopover();
  // A second click while the options load would open a second picker over the first.
  if (anchor.ariaBusy === 'true') return;
  const p = PICKER[kind];
  let options;
  anchor.ariaBusy = 'true';
  try {
    options = await api('GET', `${API}/options/${p.options}`);
  } catch (err) {
    showError(err.message);
    return;
  } finally {
    anchor.ariaBusy = 'false';
  }
  if (kind === 'reviewers') options = options.filter((o) => o.login !== data.pr.author);
  const current = new Set(p.current());
  const chosen = new Set(current);
  const filter = el('input', { type: 'search', placeholder: kind === 'labels' ? 'Filter labels' : 'Filter people', ariaLabel: 'Filter' });
  const list = el('div', { className: 'picker-list', role: 'menu', ariaLabel: p.title });
  const item = (o) => {
    const k = p.key(o);
    const button = el('button', { type: 'button', className: 'picker-item', role: 'menuitemcheckbox' },
      el('span', { className: 'picker-check' }),
      kind === 'labels' ? el('span', { className: 'label-dot', style: `background:#${labelColor(o.color)}` }) : avatar(o.login, o.avatar, 18),
      el('span', { className: 'picker-main' }, el('span', { textContent: k }), o.description ? el('span', { className: 'hint', textContent: o.description }) : null));
    // Updated in place, so the button keeps focus for the keyboard.
    const sync = () => {
      button.classList.toggle('on', chosen.has(k));
      button.ariaChecked = String(chosen.has(k));
      button.firstChild.textContent = chosen.has(k) ? '✓' : '';
    };
    button.addEventListener('click', () => { if (chosen.has(k)) chosen.delete(k); else chosen.add(k); sync(); });
    sync();
    return button;
  };
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = options.filter((o) => p.key(o).toLowerCase().includes(q));
    list.replaceChildren(...(shown.length ? shown.map(item) : [el('p', { className: 'hint pad', textContent: 'Nothing matches' })]));
  };
  filter.addEventListener('input', draw);
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); list.querySelector('button')?.click(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); }
  });
  list.addEventListener('keydown', (e) => {
    const buttons = [...list.querySelectorAll('button')];
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' && i >= 0) { e.preventDefault(); buttons[Math.min(i + 1, buttons.length - 1)].focus(); }
    if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); (i ? buttons[i - 1] : filter).focus(); }
  });
  draw();
  openPopover(anchor, [el('div', { className: 'picker-title', textContent: p.title }), filter, list], 'picker', () => {
    const add = [...chosen].filter((x) => !current.has(x));
    const remove = [...current].filter((x) => !chosen.has(x));
    if (add.length || remove.length) act(() => api('POST', `${API}/lists/${kind}`, { add, remove }), { light: true });
  });
}

function renderSide() {
  const { pr } = data;
  const gear = (kind) => (data.canWrite ? el('button', { type: 'button', className: 'ghost gear', textContent: '⚙', title: `Edit ${kind}`, ariaHasPopup: 'true', onclick: (e) => openPicker(kind, e.currentTarget) }) : null);
  for (const [kind, title] of [['reviewers', 'Reviewers'], ['assignees', 'Assignees'], ['labels', 'Labels']]) {
    $(`.side-box[data-list="${kind}"] h3`).replaceChildren(...[el('span', { textContent: title }), gear(kind)].filter(Boolean));
  }
  $('#reviewers').replaceChildren(...(data.reviewers.length ? data.reviewers.map((r) => el('div', { className: 'person' },
    r.team ? el('span', { className: 'avatar', textContent: '⛬', title: 'A team', style: 'width:20px;height:20px' }) : avatar(r.name, r.avatar, 20),
    el('span', { className: 'person-name', textContent: r.name }),
    r.team && data.canWrite ? el('button', { type: 'button', className: 'ghost small', textContent: '×', title: 'Remove the review request', onclick: () => act(() => api('POST', `${API}/lists/reviewers`, { removeTeams: [r.team] }), { light: true }) }) : null,
    el('span', { className: `rv-icon rv-${r.state.toLowerCase()}`, title: REVIEW_STATE[r.state] || r.state, textContent: REVIEW_ICON[r.state] || '' })))
    : [el('span', { className: 'hint', textContent: 'No reviews' })]));
  $('#assignees').replaceChildren(...(pr.assignees.length
    ? pr.assignees.map((a) => el('div', { className: 'person' }, avatar(a.login, a.avatar, 20), el('span', { className: 'person-name', textContent: a.login })))
    : [data.canWrite
      ? el('span', { className: 'hint' }, 'No one — ', el('button', { type: 'button', className: 'linkish', textContent: 'assign yourself', onclick: () => act(() => api('POST', `${API}/lists/assignees`, { add: [data.viewer] }), { light: true }) }))
      : el('span', { className: 'hint', textContent: 'No one assigned' })]));
  $('#labels').replaceChildren(pr.labels.length ? el('div', { className: 'label-list' }, ...pr.labels.map(labelChip)) : el('span', { className: 'hint', textContent: 'None yet' }));
  const draft = $('#draft-box');
  draft.replaceChildren(...(pr.state === 'OPEN' && !pr.isDraft && pr.can.update
    ? [el('span', { className: 'hint' }, 'Still in progress? ', el('button', { type: 'button', className: 'linkish', textContent: 'Convert to draft', onclick: () => act(() => api('POST', `${API}/draft`, { prId: pr.id })) }))]
    : []));
  draft.hidden = !draft.childNodes.length;
}

// --- Merge box --------------------------------------------------------------------------------

const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const RUNNING = ['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED'];
const SKIPPED = ['SKIPPED', 'NEUTRAL', 'STALE'];
const checkTone = (state) => (FAILED.includes(state) ? 'bad' : RUNNING.includes(state) ? 'run' : SKIPPED.includes(state) ? 'skip' : state ? 'ok' : '');
const CHECK_GLYPH = { bad: '✕', run: '●', skip: '⊘', ok: '✓', merged: '⇵' };
function checkIcon(state, big = false) {
  if (!state) return null;
  const tone = checkTone(state);
  return el('span', { className: `ck ck-${tone}${big ? ' big' : ''}`, textContent: CHECK_GLYPH[tone] ?? '•', title: String(state).toLowerCase().replace(/_/g, ' ') });
}
const allJobs = () => data.checks?.runs.flatMap((run) => run.jobs.map((job) => ({ run, job }))) ?? [];
const pendingChecks = () => allJobs().some(({ job }) => RUNNING.includes(job.state));

let mergeConfirm = null;

function mergeSection(tone, title, detail, ...extra) {
  return el('div', { className: `mb-section mb-${tone}` },
    el('span', { className: `mb-icon ck ck-${tone}`, textContent: CHECK_GLYPH[tone] ?? '•' }),
    el('div', { className: 'mb-text' }, el('b', { textContent: title }), detail ? el('span', { className: 'hint', textContent: detail }) : null),
    ...extra);
}

// The poll redraws this part on its own, so the rest of the merge box keeps focus and edits.
function renderMergeChecks() {
  const node = $('#mb-checks');
  if (!node) return;
  const jobs = allJobs();
  if (!jobs.length) return node.replaceChildren();
  const count = (tone) => jobs.filter(({ job }) => checkTone(job.state) === tone).length;
  const [bad, run, ok, skip] = ['bad', 'run', 'ok', 'skip'].map(count);
  const tone = bad ? 'bad' : run ? 'run' : 'ok';
  const title = bad ? 'Some checks were not successful' : run ? 'Some checks haven’t completed yet' : 'All checks have passed';
  const detail = [bad && `${bad} failing`, run && `${run} in progress`, ok && `${ok} successful`, skip && `${skip} skipped`].filter(Boolean).join(', ');
  const open = node.querySelector('details')?.open ?? Boolean(bad);
  node.replaceChildren(el('details', { className: 'mb-checks', open },
    el('summary', {}, mergeSection(tone, title, detail)),
    el('div', { className: 'mb-check-list' }, ...jobs
      .sort((a, b) => ['bad', 'run', 'ok', 'skip'].indexOf(checkTone(a.job.state)) - ['bad', 'run', 'ok', 'skip'].indexOf(checkTone(b.job.state)))
      .map(({ run, job }) => el('div', { className: 'mb-check' },
        checkIcon(job.state),
        el('span', { className: 'mb-check-name', textContent: run.name && run.name !== job.name ? `${run.name} / ${job.name}` : job.name }),
        job.required ? el('span', { className: 'tag required', textContent: 'Required' }) : null,
        el('button', { type: 'button', className: 'linkish', textContent: 'Details', onclick: () => { selectJob(jobKey(job)); showTab('checks'); } }))))));
}

function renderMergeBox() {
  const { pr } = data;
  const box = $('#merge-box');
  mergeConfirm = null;
  const deleteBranch = pr.can.deleteBranch
    ? armed(el('button', { type: 'button', textContent: 'Delete branch' }), 'Delete branch', 'Click again to delete', () => act(() => api('POST', `${API}/delete-branch`)))
    : null;
  if (pr.state === 'MERGED') {
    box.replaceChildren(mergeSection('merged', 'Pull request successfully merged and closed',
      pr.branchExists ? `The ${pr.head} branch can be safely deleted.` : `The ${pr.head} branch has been deleted.`, deleteBranch));
    return;
  }
  if (pr.state === 'CLOSED') {
    box.replaceChildren(mergeSection('bad', 'This pull request is closed', pr.branchExists ? '' : `The ${pr.head} branch has been deleted.`, deleteBranch));
    return;
  }
  const sections = [];
  if (pr.reviewDecision === 'APPROVED') sections.push(mergeSection('ok', 'Changes approved', 'The required reviews are in.'));
  if (pr.reviewDecision === 'CHANGES_REQUESTED') sections.push(mergeSection('bad', 'Changes requested', 'A reviewer asked for changes.'));
  if (pr.reviewDecision === 'REVIEW_REQUIRED') sections.push(mergeSection('bad', 'Review required', 'At least one approving review is needed.'));
  sections.push(el('div', { id: 'mb-checks' }));
  const update = pr.can.updateBranch ? el('div', { className: 'mb-update' },
    el('button', { type: 'button', textContent: 'Update branch', title: 'Merge the base branch into this one', onclick: () => act(() => api('POST', `${API}/update-branch`, { prId: pr.id, headSha: pr.headSha })) }),
    el('button', { type: 'button', className: 'ghost small', textContent: 'Update with rebase', onclick: () => act(() => api('POST', `${API}/update-branch`, { prId: pr.id, headSha: pr.headSha, rebase: true })) })) : null;
  if (pr.isDraft) {
    sections.push(mergeSection('skip', 'This pull request is still a work in progress', 'Draft pull requests can’t be merged.',
      pr.can.update ? el('button', { type: 'button', textContent: 'Ready for review', onclick: () => act(() => api('POST', `${API}/ready`, { prId: pr.id })) }) : null));
  } else if (pr.mergeable === 'CONFLICTING') {
    sections.push(mergeSection('bad', 'This branch has conflicts that must be resolved', 'Resolve them in the session, then push.'));
  } else if (pr.mergeState === 'BEHIND') {
    sections.push(mergeSection('run', 'This branch is out of date with the base branch', `Merge the latest ${pr.base} into it, or rebase it.`, update));
  } else if (pr.mergeState === 'BLOCKED') {
    sections.push(mergeSection('bad', 'Merging is blocked', 'A branch rule isn’t satisfied yet.', update));
  } else if (pr.mergeable === 'UNKNOWN') {
    sections.push(mergeSection('run', 'Checking for the ability to merge', 'GitHub is still working it out. Reload in a moment.'));
  } else {
    sections.push(mergeSection('ok', 'No conflicts with the base branch', 'Merging can be performed automatically.', update));
  }
  box.replaceChildren(...sections, ...(pr.isDraft ? [] : [mergeActions()]));
  renderMergeChecks();
}

const METHOD_LABEL = { SQUASH: 'Squash and merge', MERGE: 'Create a merge commit', REBASE: 'Rebase and merge' };

function mergeActions() {
  const { pr } = data;
  if (pr.autoMerge) {
    return el('div', { className: 'mb-actions' },
      el('span', {}, el('b', { textContent: 'Auto-merge is on' }), el('span', { className: 'hint', textContent: ` · ${METHOD_LABEL[pr.autoMerge.method] ?? pr.autoMerge.method}, set by ${pr.autoMerge.by}. It merges when the requirements are met.` })),
      el('span', { className: 'spacer' }),
      pr.can.disableAutoMerge ? el('button', { type: 'button', textContent: 'Disable auto-merge', onclick: () => act(() => api('POST', `${API}/auto-merge`, { prId: pr.id, enable: false })) }) : null);
  }
  if (!data.mergeMethods.length) return el('div', { className: 'mb-actions hint', textContent: 'This repo allows no merge method you can use.' });
  const method = el('select', { ariaLabel: 'Merge method' }, ...data.mergeMethods.map((mth) => el('option', { value: mth, textContent: METHOD_LABEL[mth] })));
  method.value = localStorage.getItem(`kb-merge:${repo}`) || data.mergeMethods[0];
  if (!data.mergeMethods.includes(method.value)) method.value = data.mergeMethods[0];
  const blocked = mergeBlocked();
  const go = el('button', { type: 'button', id: 'mb-go', className: 'primary', textContent: METHOD_LABEL[method.value], disabled: blocked });
  method.addEventListener('change', () => { go.textContent = METHOD_LABEL[method.value]; localStorage.setItem(`kb-merge:${repo}`, method.value); });
  go.addEventListener('click', () => confirmMerge(method.value, false));
  const auto = pr.autoMergeAllowed && pr.can.enableAutoMerge
    ? el('button', { type: 'button', textContent: 'Enable auto-merge', title: 'Merge on its own once reviews and checks pass', onclick: () => confirmMerge(method.value, true) })
    : null;
  return el('div', { className: 'mb-actions' }, method, go, auto,
    el('span', { id: 'mb-wait', className: 'hint', hidden: !blocked, textContent: auto ? 'Can’t merge yet; auto-merge can wait for it.' : 'Can’t merge yet.' }));
}

const requiredPending = () => allJobs().some(({ job }) => job.required && !['ok', 'skip'].includes(checkTone(job.state)));
function mergeBlocked() {
  const { pr } = data;
  return pr.mergeable === 'CONFLICTING' || ['BLOCKED', 'BEHIND', 'DIRTY', 'UNKNOWN'].includes(pr.mergeState) || requiredPending();
}

// Merging can't be undone, so it asks first, with the commit message GitHub would write.
function confirmMerge(method, auto) {
  const { pr } = data;
  const defaults = data.mergeDefaults[method];
  const headline = defaults ? el('input', { name: 'headline', value: defaults.headline, ariaLabel: 'Commit title' }) : null;
  const body = defaults ? el('textarea', { name: 'body', rows: 6, value: defaults.body, ariaLabel: 'Commit message' }) : null;
  const form = el('form', { className: 'mb-confirm' },
    headline, body,
    method === 'REBASE' ? el('p', { className: 'hint', textContent: `The ${data.commitCount} commit${data.commitCount === 1 ? '' : 's'} will be rebased onto ${pr.base} and added one by one.` }) : null,
    el('div', { className: 'composer-actions' },
      el('button', { className: 'primary', textContent: auto ? 'Confirm auto-merge' : `Confirm ${METHOD_LABEL[method].toLowerCase()}` }),
      el('button', { type: 'button', textContent: 'Cancel', onclick: () => { mergeConfirm = null; renderMergeBox(); } })));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const msg = defaults && (headline.value !== defaults.headline || body.value !== defaults.body) ? { headline: headline.value, body: body.value } : {};
    form.querySelector('.primary').disabled = true;
    localStorage.setItem(`kb-merge:${repo}`, method);
    act(() => api('POST', `${API}/${auto ? 'auto-merge' : 'merge'}`, { prId: pr.id, method, headSha: pr.headSha, enable: true, ...msg }))
      .then((ok) => { mergeConfirm = null; if (!ok) renderMergeBox(); });
  });
  mergeConfirm = form;
  $('#merge-box .mb-actions').replaceWith(form);
  (headline ?? form.querySelector('.primary')).focus();
}

function renderCloseButton() {
  const { pr } = data;
  const btn = $('#close-pr');
  const close = pr.state === 'OPEN' ? pr.can.close : pr.state === 'CLOSED' && pr.can.reopen;
  btn.hidden = !close;
  const label = () => {
    const withText = $('#issue-comment').body.value.trim();
    btn.textContent = pr.state === 'OPEN' ? (withText ? 'Close with comment' : 'Close pull request') : (withText ? 'Reopen with comment' : 'Reopen pull request');
  };
  label();
  $('#issue-comment').body.oninput = label;
  btn.onclick = () => {
    const form = $('#issue-comment');
    const text = form.body.value;
    let posted = false;
    act(async () => {
      // Cleared once posted, so retrying a failed close doesn't post the comment again.
      if (text.trim()) {
        await api('POST', `${API}/issue-comment`, { prId: pr.id, body: text });
        posted = true;
        form.reset();
        form.body.dispatchEvent(new Event('input'));
      }
      await api('POST', `${API}/${pr.state === 'OPEN' ? 'close' : 'reopen'}`, { prId: pr.id });
    }).then((ok) => { if (!ok && posted) load({ light: true }); });
  };
}

$('#issue-comment').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  if (!form.body.value.trim()) return;
  act(() => api('POST', `${API}/issue-comment`, { prId: data.pr.id, body: form.body.value })).then((ok) => {
    if (ok) { form.reset(); form.body.dispatchEvent(new Event('input')); }
  });
});

// --- Commits tab -------------------------------------------------------------------------------

function renderCommits() {
  const days = new Map();
  for (const c of data.commits) {
    const day = new Date(c.at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(c);
  }
  const row = (c) => {
    const body = c.body ? el('pre', { className: 'commit-body', textContent: c.body, hidden: true }) : null;
    const copy = el('button', { type: 'button', className: 'sha', textContent: c.sha, title: 'Copy the full SHA' });
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(c.oid);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Copy failed';
      }
      setTimeout(() => { copy.textContent = c.sha; }, 1500);
    });
    return el('div', { className: 'commit' },
      el('div', { className: 'commit-main' },
        el('div', { className: 'commit-title' },
          el('span', { textContent: c.headline }),
          body ? el('button', { type: 'button', className: 'ghost small more-msg', textContent: '…', title: 'Show the full message', ariaExpanded: 'false',
            onclick: (e) => { body.hidden = !body.hidden; e.currentTarget.ariaExpanded = String(!body.hidden); } }) : null),
        el('div', { className: 'commit-meta' },
          ...c.authors.map((a) => avatar(a.name, a.avatar, 18)),
          el('span', { textContent: `${c.authors.map((a) => a.name).join(' and ')} committed ` }), when(c.at)),
        body),
      checkIcon(c.checks),
      copy,
      webUrl(c.url) ? el('a', { className: 'ghost-link', href: webUrl(c.url), target: '_blank', rel: 'noopener', textContent: '↗', title: 'This commit on GitHub' }) : null);
  };
  $('#commits').replaceChildren(...[
    ...[...days].map(([day, list]) => el('section', { className: 'commit-day' },
      el('h3', { textContent: `Commits on ${day}` }), el('div', { className: 'commit-list' }, ...list.map(row)))),
    data.commitCount > data.commits.length ? el('p', { className: 'hint', textContent: `Showing the first ${data.commits.length} of ${data.commitCount} commits.` }) : null,
    data.commits.length ? null : el('p', { className: 'hint', textContent: 'No commits.' })].filter(Boolean));
}

// --- Checks tab --------------------------------------------------------------------------------

const jobKey = (j) => String(j.id ?? j.name);
let selectedJob = null;
const openSteps = new Set();
// Logs and details by job, the last few only; a running job's are fetched again when it changes.
const jobLogs = new Map();
const logLoads = new Map();
const jobDetails = new Map();
const LOG_KEEP = 6;
const keep = (map, key, value) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > LOG_KEEP) map.delete(map.keys().next().value);
  return value;
};

const seconds = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000)) : null);
function duration(x) {
  const s = seconds(x.startedAt, x.completedAt ?? (RUNNING.includes(x.state) && x.startedAt ? new Date().toISOString() : null));
  if (s == null) return '';
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function selectJob(key) {
  selectedJob = key;
  document.querySelectorAll('#check-list .job').forEach((b) => b.classList.toggle('on', b.dataset.key === key));
  renderJob();
}

// Rebuilt only when the selected job's own data changed (or it's running), so an open log
// keeps its place.
let shownJob = null;
let shownKey = null;
let shownDetail = null;
let jobRenders = 0;

function renderChecks() {
  const jobs = allJobs();
  $('#checks-count').textContent = jobs.length || '';
  if (!jobs.length) {
    $('#check-list').replaceChildren(el('p', { className: 'hint pad', textContent: 'No checks ran on the latest commit.' }));
    $('#check-detail').replaceChildren();
    return;
  }
  if (!jobs.some(({ job }) => jobKey(job) === selectedJob)) {
    selectedJob = jobKey((jobs.find(({ job }) => checkTone(job.state) === 'bad') ?? jobs[0]).job);
  }
  const focused = document.activeElement?.closest?.('#check-list .job')?.dataset.key;
  $('#check-list').replaceChildren(...data.checks.runs.map((run) => el('section', { className: 'run' },
    el('div', { className: 'run-name' }, el('span', { textContent: run.name }), run.event ? el('span', { className: 'hint', textContent: `on: ${run.event}` }) : null),
    ...run.jobs.map((job) => {
      const b = el('button', { type: 'button', className: `job${jobKey(job) === selectedJob ? ' on' : ''}`, onclick: () => selectJob(jobKey(job)) },
        checkIcon(job.state) ?? el('span', { className: 'ck' }), el('span', { className: 'job-name', textContent: job.name }), el('span', { className: 'hint', textContent: duration(job) }));
      b.dataset.key = jobKey(job);
      return b;
    }))));
  if (focused) document.querySelector(`#check-list .job[data-key="${CSS.escape(focused)}"]`)?.focus();
  const found = allJobs().find(({ job }) => jobKey(job) === selectedJob);
  if (JSON.stringify(found) !== shownJob || RUNNING.includes(found?.job.state)) renderJob();
}

// A check run's summary, annotations and steps, fetched when it's opened.
async function detailFor(job) {
  const key = `${jobKey(job)}:${job.state}:${job.completedAt ?? ''}`;
  const hit = jobDetails.get(key);
  if (hit && (!RUNNING.includes(job.state) || Date.now() - hit.at < POLL_MS)) return hit.value;
  const value = api('GET', `${API}/check/${job.id}${job.actions ? '?actions=1' : ''}`);
  keep(jobDetails, key, { value, at: Date.now() });
  value.catch(() => jobDetails.delete(key));
  return value;
}

async function checkAction(fn) {
  // A re-run takes a few seconds to show as queued, so keep polling for a while after one.
  pollUntil = Date.now() + 90_000;
  await act(fn);
}

async function renderJob() {
  const found = allJobs().find(({ job }) => jobKey(job) === selectedJob);
  const sameJob = Boolean(found) && shownKey === jobKey(found.job);
  const seq = ++jobRenders;
  const jobBefore = shownJob;
  shownJob = JSON.stringify(found);
  shownKey = found ? jobKey(found.job) : null;
  if (!found) return;
  const { run } = found;
  let job = { ...found.job };
  const running = RUNNING.includes(job.state);
  const runFailed = run.jobs.some((j) => checkTone(j.state) === 'bad');
  const runRunning = run.jobs.some((j) => RUNNING.includes(j.state));
  const can = data.canRunActions && job.actions;
  const actions = el('div', { className: 'job-actions' },
    can && run.id && runRunning ? el('button', { type: 'button', textContent: 'Cancel run', onclick: () => checkAction(() => api('POST', `${API}/cancel`, { run: run.id })) }) : null,
    can && !runRunning && runFailed ? el('button', { type: 'button', className: 'primary', textContent: 'Re-run failed jobs', onclick: () => checkAction(() => api('POST', `${API}/rerun`, { run: run.id, failedOnly: true })) }) : null,
    can && !runRunning ? el('button', { type: 'button', textContent: 'Re-run all jobs', onclick: () => checkAction(() => api('POST', `${API}/rerun`, { run: run.id })) }) : null,
    can && !running ? el('button', { type: 'button', className: 'ghost', textContent: 'Re-run this job', onclick: () => checkAction(() => api('POST', `${API}/rerun`, { job: job.id })) }) : null,
    webUrl(job.url) ? el('a', { className: 'ghost-link', href: webUrl(job.url), target: '_blank', rel: 'noopener', textContent: 'Details ↗', title: job.actions ? 'This job on GitHub' : 'The check’s own page' }) : null);
  const words = String(job.state ?? '').toLowerCase().replace(/_/g, ' ');
  const head = el('header', { className: 'job-head' },
    checkIcon(job.state, true),
    el('div', { className: 'job-title' },
      el('h2', { textContent: job.name }),
      el('div', { className: 'hint', textContent: [words, duration(job), run.number ? `${run.name} #${run.number}` : run.name !== job.name ? run.name : '', job.required ? 'required' : ''].filter(Boolean).join(' · ') })),
    el('span', { className: 'spacer' }),
    actions);
  const parts = [head];
  if (job.description) parts.push(el('p', { className: 'job-desc', textContent: job.description }));
  if (job.checkRun) {
    // Redrawing the same job keeps what's shown until the new details arrive.
    if (!sameJob) $('#check-detail').replaceChildren(...parts, el('p', { className: 'hint', textContent: 'Loading…' }));
    let detail;
    try {
      detail = await detailFor(job);
    } catch (err) {
      // A failed refresh of the job already shown keeps it, as a failed poll does.
      if (seq === jobRenders && !sameJob) $('#check-detail').replaceChildren(...parts, el('p', { className: 'hint', textContent: `Couldn’t load the details: ${err.message}` }));
      return;
    }
    // A later render (another job, or newer data) owns the panel now.
    if (seq !== jobRenders) return;
    // A running job is asked again each poll; unchanged, its open logs are left alone.
    if (sameJob && jobBefore === shownJob && JSON.stringify(detail) === shownDetail) return;
    shownDetail = JSON.stringify(detail);
    job = { ...job, ...detail };
  }
  job.steps ??= [];
  job.annotations ??= [];
  if (!job.actions && (job.title || job.summary)) {
    parts.push(el('section', { className: 'job-summary' }, job.title ? el('h3', { textContent: job.title }) : null, job.summary ? appMarkdown(job.summary) : null));
  }
  if (job.annotations.length) {
    parts.push(el('section', { className: 'annotations' },
      el('h3', { textContent: `Annotations · ${job.annotations.length}` }),
      ...job.annotations.map((a) => el('div', { className: `annotation an-${String(a.level).toLowerCase()}` },
        el('b', { textContent: a.title || String(a.level).toLowerCase() }),
        a.path ? el('span', { className: 'hint', textContent: `${a.path}${a.line ? `:${a.line}` : ''}` }) : null,
        el('pre', { textContent: a.message })))));
  }
  if (job.actions) parts.push(renderSteps(job));
  else if (!job.title && !job.summary && !job.description) parts.push(el('p', { className: 'hint', textContent: 'This check reports no details here. Its own page has them.' }));
  $('#check-detail').replaceChildren(...parts);
}

function renderSteps(job) {
  const steps = job.steps;
  if (!steps.length) return el('p', { className: 'hint', textContent: RUNNING.includes(job.state) ? 'Waiting for the job to start…' : 'This job has no steps.' });
  const failing = steps.find((st) => checkTone(st.state) === 'bad');
  return el('section', { className: 'steps' }, ...steps.map((st) => {
    const key = `${jobKey(job)}:${st.number}`;
    const log = el('div', { className: 'log' });
    const details = el('details', { className: 'step', open: openSteps.has(key) || (failing === st && !openSteps.has(`${jobKey(job)}:seen`)) },
      el('summary', {}, checkIcon(st.state) ?? el('span', { className: 'ck' }), el('span', { className: 'step-name', textContent: st.name }), el('span', { className: 'hint', textContent: duration(st) })),
      log);
    const fill = () => fillStepLog(job, st, log);
    details.addEventListener('toggle', () => {
      openSteps.add(`${jobKey(job)}:seen`);
      if (details.open) { openSteps.add(key); fill(); } else openSteps.delete(key);
    });
    if (details.open) fill();
    return details;
  }));
}

// Steps open at once share one download.
async function logFor(job) {
  const key = jobKey(job);
  const done = !RUNNING.includes(job.state);
  const hit = jobLogs.get(key);
  if (hit && (hit.done || Date.now() - hit.at < 10_000)) return hit;
  if (logLoads.has(key)) return logLoads.get(key);
  const loading = api('GET', `${API}/job/${job.id}/log${done ? '?done=1' : ''}`)
    .then((res) => keep(jobLogs, key, { ...res, done, at: Date.now() }))
    .finally(() => logLoads.delete(key));
  logLoads.set(key, loading);
  return loading;
}

const STEP_START = /^(?:##\[group\]Run |Post job cleanup\.$|Cleaning up orphan processes$)/;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?/;

// Lines go to steps by their timestamps, as GitHub does. A step's last second can overlap the
// next one's first, so a step's opening line (`Run …`, `Post job cleanup.`) moves on early.
function splitLog(text, steps) {
  // Skipped steps print nothing, but their times can share a second with the next step.
  const timed = steps.filter((st) => st.startedAt && st.state !== 'SKIPPED');
  const out = new Map(timed.map((st) => [st.number, []]));
  let i = 0;
  for (const raw of text.split('\n')) {
    const m = STAMP.exec(raw);
    const line = m ? raw.slice(m[0].length) : raw;
    if (m && timed.length) {
      const t = Date.parse(m[1]);
      // An opening line starts one step, not every step that began in the same second.
      let opens = STEP_START.test(line);
      while (i + 1 < timed.length) {
        const end = Date.parse(timed[i].completedAt ?? timed[i].startedAt) + 999;
        const nextStart = Date.parse(timed[i + 1].startedAt);
        if (t > end) i += 1;
        else if (opens && t >= nextStart) { i += 1; opens = false; }
        else break;
      }
    }
    if (timed.length) out.get(timed[i].number).push(line);
  }
  return out;
}

const LOG_LINES_MAX = 5000;
async function fillStepLog(job, step, node) {
  if (node.dataset.filled) return;
  node.replaceChildren(el('span', { className: 'hint', textContent: 'Loading the log…' }));
  let log;
  try {
    log = await logFor(job);
  } catch (err) {
    node.replaceChildren(el('span', { className: 'hint', textContent: RUNNING.includes(job.state) ? 'GitHub shows the log once the job finishes.' : `Couldn’t load the log: ${err.message}` }));
    return;
  }
  const lines = splitLog(log.text, job.steps).get(step.number) ?? [];
  const shown = lines.length > LOG_LINES_MAX ? lines.slice(-LOG_LINES_MAX) : lines;
  let n = lines.length - shown.length;
  const root = el('div', { className: 'log-lines' });
  let target = root;
  for (const line of shown) {
    n += 1;
    if (line.startsWith('##[group]')) {
      const groupKey = `${jobKey(job)}:${step.number}:${n}`;
      const group = el('details', { className: 'log-group', open: openSteps.has(groupKey) }, el('summary', {}, el('span', { className: 'log-n', textContent: n }), line.slice(9)));
      group.addEventListener('toggle', () => { if (group.open) openSteps.add(groupKey); else openSteps.delete(groupKey); });
      root.append(group);
      target = group;
      continue;
    }
    if (line.startsWith('##[endgroup]')) { target = root; continue; }
    const kind = /^##\[(error|warning|notice|debug|command)\]/.exec(line)?.[1];
    target.append(el('div', { className: `log-line${kind ? ` log-${kind}` : ''}` },
      el('span', { className: 'log-n', textContent: n }), kind ? line.slice(kind.length + 4) : line));
  }
  node.replaceChildren(...[
    log.truncated || lines.length > shown.length ? el('p', { className: 'hint', textContent: 'The log is long; only its end is shown. Details ↗ has all of it.' }) : null,
    shown.length ? root : el('span', { className: 'hint', textContent: 'No output.' })].filter(Boolean));
  node.dataset.filled = '1';
}

// --- Live checks --------------------------------------------------------------------------------

const POLL_MS = 10_000;
// A status that never reports would poll forever: half an hour with nothing running and no
// change stops it. Time spent hidden doesn't count.
const POLL_IDLE_MS = 30 * 60_000;
let pollTimer = null;
let pollUntil = 0;
let pollChanged = 0;

function schedulePoll() {
  clearTimeout(pollTimer);
  const running = allJobs().some(({ job }) => job.state === 'IN_PROGRESS');
  if ((!pendingChecks() || (!running && Date.now() - pollChanged > POLL_IDLE_MS)) && Date.now() > pollUntil) return;
  pollTimer = setTimeout(pollChecks, POLL_MS);
}

// Redraws what changed since `before` in place, so focus, open logs and a half-written merge
// message stay put.
function patchChecks(before) {
  const { pr } = data;
  const mergeMoved = before.pr.mergeable !== pr.mergeable || before.pr.mergeState !== pr.mergeState;
  const checksMoved = JSON.stringify(data.checks) !== JSON.stringify(before.checks);
  if (checksMoved || mergeMoved) pollChanged = Date.now();
  if (checksMoved) renderChecks();
  // A running job's steps move on without the rollup changing.
  else if (allJobs().some(({ job }) => jobKey(job) === selectedJob && RUNNING.includes(job.state))) renderJob();
  // GitHub says BLOCKED until required checks pass, so the box's message can change too.
  if (mergeMoved && !mergeConfirm) renderMergeBox();
  else if (checksMoved) {
    renderMergeChecks();
    const go = $('#mb-go');
    if (go) { go.disabled = mergeBlocked(); $('#mb-wait').hidden = !go.disabled; }
  }
}

async function pollChecks() {
  if (document.hidden || !data) return schedulePoll();
  const at = loads;
  try {
    const res = await api('GET', `${API}/checks`);
    // A load that ran meanwhile has fresher data than this answer.
    if (at !== loads) return schedulePoll();
    if (res.headSha !== data.pr.headSha) {
      $('#stale').hidden = false;
      return;
    }
    const before = { checks: data.checks, pr: { ...data.pr } };
    data.checks = res.checks;
    data.pr.mergeable = res.mergeable;
    data.pr.mergeState = res.mergeState;
    patchChecks(before);
  } catch {
    // A failed poll keeps what's shown; the next one tries again.
  }
  schedulePoll();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && data) { pollChanged = Date.now(); schedulePoll(); } });
$('#stale-reload').addEventListener('click', () => load());

// --- Finish review ---------------------------------------------------------------------------

$('#finish').addEventListener('click', () => {
  const n = drafts();
  const own = data.viewer === data.pr.author;
  $('#finish-drafts').textContent = n ? `${n} draft comment${n > 1 ? 's' : ''} will be posted with your review.` : 'No draft comments.';
  $('#discard').hidden = !data.pendingReviewId;
  $('#own-pr').hidden = !own;
  document.querySelectorAll('#finish-form input[value="APPROVE"], #finish-form input[value="REQUEST_CHANGES"]').forEach((i) => { i.disabled = own; });
  if (own) $('#finish-form').event.value = 'COMMENT';
  $('#finish-error').textContent = '';
  $('#finish-dialog').showModal();
});

$('#submit-review').addEventListener('click', async () => {
  const form = $('#finish-form');
  try {
    await api('POST', `${API}/submit`, { prId: data.pr.id, pendingReviewId: data.pendingReviewId, event: form.event.value, body: form.body.value });
    form.reset();
    $('#finish-dialog').close();
    await load();
  } catch (err) {
    $('#finish-error').textContent = err.message;
  }
});

armed($('#discard'), 'Discard drafts', 'Click again to discard', async () => {
  try {
    await api('POST', `${API}/discard`, { pendingReviewId: data.pendingReviewId });
    $('#finish-dialog').close();
    await load();
  } catch (err) {
    $('#finish-error').textContent = err.message;
  }
});

// --- Tabs and toggles --------------------------------------------------------------------------

const TABS = ['conversation', 'commits', 'checks', 'files'];
function showTab(tab) {
  if (!TABS.includes(tab)) tab = 'files';
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const t of TABS) $(`#${t}-tab`).hidden = t !== tab;
  localStorage.setItem('kb-review-tab', tab);
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
showTab(localStorage.getItem('kb-review-tab') || 'files');

$('#file-filter').addEventListener('input', renderTree);
for (const id of ['hide-viewed', 'show-resolved']) {
  const box = $(`#${id}`);
  box.checked = localStorage.getItem(`kb-${id}`) === '1';
  box.addEventListener('change', () => { localStorage.setItem(`kb-${id}`, box.checked ? '1' : '0'); renderFiles(); });
}
$('#reload').addEventListener('click', load);

load();
