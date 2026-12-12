// The Reviews page: PRs waiting for your review, your own open ones, and a box to open any PR in the reviewer.
const $ = (sel) => document.querySelector(sel);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

// "owner/repo" and the number from a PR link (any page of it) or owner/repo#123.
function parsePr(text) {
  const t = text.trim();
  const m = /github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(t) ?? /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(t);
  return m && ![m[1], m[2]].some((p) => p === '.' || p === '..') ? `/review/${m[1]}/${m[2]}/${m[3]}` : null;
}

async function list(target, url, byline) {
  try {
    const res = await fetch(url);
    const items = await res.json();
    if (!res.ok) throw new Error(items.error || res.statusText);
    target.replaceChildren(items.length
      ? el('ul', {}, ...items.map((p) => el('li', {}, el('a', { href: `/review/${p.repo}/${p.number}` },
        el('span', { className: 'title', textContent: p.title }, p.draft ? el('span', { className: 'draft', textContent: 'draft' }) : null),
        el('span', { className: 'when', textContent: ago(p.updatedAt) }),
        el('span', { className: 'meta', textContent: `${p.repo}#${p.number}${byline ? ` · by ${p.author}` : ''}` })))))
      : el('div', { className: 'empty', textContent: 'Nothing here.' }));
  } catch (err) {
    target.replaceChildren(el('div', { className: 'error', textContent: err.message }));
  }
}

$('#open').addEventListener('submit', (e) => {
  e.preventDefault();
  const href = parsePr($('#pr').value);
  $('#open-error').hidden = Boolean(href);
  if (href) location.href = href;
  else $('#open-error').textContent = 'That isn’t a PR link or owner/repo#123.';
});

list($('#waiting'), '/api/reviews', true);
list($('#mine'), '/api/reviews/mine', false);
