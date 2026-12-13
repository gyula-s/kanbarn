// The browser side: the PR reviewer and the Reviews page. It acts as you, through your own `gh` and `claude`, so every
// route needs a cookie only your browser holds. Sandboxes can reach this port (that's how they reach the broker), but
// not that cookie. The board opens pages with `?token=`, which is swapped for the cookie and dropped from the address.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { codeFingerprint } from './fingerprint.js';
import { rest } from './gh.js';
import { DATA_DIR, PORT } from './paths.js';
import * as review from './review.js';
import * as signins from './signins.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_FILE = path.join(DATA_DIR, 'web-token');
const COOKIE = 'kanbarn_auth';
const STARTED = new Date().toISOString();
const CODE = codeFingerprint();

function loadToken() {
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600, flag: 'wx' });
  return token;
}

export const TOKEN = loadToken();
export const pageUrl = (p = '/reviews') => `http://127.0.0.1:${PORT}${p}?token=${TOKEN}`;

const matches = (value) =>
  typeof value === 'string' && value.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(value), Buffer.from(TOKEN));

function cookieToken(req) {
  const pair = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  return pair?.slice(COOKIE.length + 1);
}

// Another site open in the browser must not be able to drive the API through localhost.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function auth(req, res, next) {
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Cross-origin request refused' });
  if (matches(req.query.token)) {
    res.setHeader('Set-Cookie', `${COOKIE}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
    return res.redirect(req.path);
  }
  if (matches(cookieToken(req))) return next();
  // The `kanbarn` command (and so the board) sends the token itself; it's read from a file only you can read.
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (matches(bearer)) return next();
  res.status(401).type('text').send("Open this from Kanbarn's board: its Reviews button, or a card's Review button. (Or run `kanbarn url`.)");
}

const route = (fn) => async (req, res) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
};

// Your own open PRs, for the Reviews page beside the ones waiting for you.
async function mine() {
  const q = encodeURIComponent('is:pr is:open author:@me archived:false');
  const res = await rest(`search/issues?q=${q}&sort=updated&per_page=50`);
  return res.items.map((i) => ({
    repo: i.repository_url.split('/').slice(-2).join('/'), number: i.number, title: i.title,
    author: i.user?.login, updatedAt: i.updated_at, draft: Boolean(i.draft),
  }));
}

export function mount(app) {
  app.use(auth);
  app.use(express.json());
  const pub = (p) => path.join(ROOT, 'public', p);
  const mod = (p) => path.join(ROOT, 'node_modules', p);
  app.get('/', (req, res) => res.redirect('/reviews'));
  app.get('/reviews', (req, res) => res.sendFile(pub('reviews.html')));
  app.get('/review/:owner/:name/:number', (req, res) => res.sendFile(pub('review.html')));
  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  app.use('/vendor/hljs', express.static(mod('@highlightjs/cdn-assets')));
  app.use('/vendor/marked', express.static(mod('marked/lib')));
  app.use('/vendor/dompurify', express.static(mod('dompurify/dist')));
  app.use('/vendor/plex-sans', express.static(mod('@fontsource/ibm-plex-sans')));
  app.use('/vendor/plex-mono', express.static(mod('@fontsource/ibm-plex-mono')));
  review.routes(app, route);
  // For `kanbarn doctor`: which checkout this server runs, and since when (it keeps the code it started with).
  app.get('/api/health', route(() => ({ startedAt: STARTED, code: CODE, root: path.dirname(ROOT), pid: process.pid })));
  app.get('/api/reviews/mine', route(() => mine()));
  app.get('/api/signins', route(() => signins.all()));
  app.post('/api/signins/:kind/start', route((req) => signins.start(req.params.kind)));
  app.post('/api/signins/:kind/code', route((req) => signins.code(req.params.kind, req.body?.code)));
  app.post('/api/signins/:kind/cancel', route((req) => signins.cancel(req.params.kind)));
  app.post('/api/signins/:kind/logout', route((req) => signins.logout(req.params.kind)));
}
