// Kanbarn's local server, on loopback only. Two sides, each with its own lock:
// - /broker/*: the broker's sign-ins (Claude, ChatGPT, GitHub) and AWS credentials for sandboxes, each asking with
//   its own key (Docker Desktop's host.docker.internal reaches this port from containers);
// - everything else: the PR reviewer in your browser, behind a cookie only your browser holds (web.js).
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import * as aws from './aws.js';
import * as claude from './claude-auth.js';
import * as codex from './codex-auth.js';
import * as github from './github.js';
import * as routines from './routines.js';
import { HOST, PORT, sandboxKey } from './paths.js';
import * as sandboxes from './sandboxes.js';
import * as web from './web.js';

// The sandbox a request comes from, or null if its key doesn't match a live record.
function authenticate(req) {
  const id = String(req.headers['x-kanbarn-sandbox'] || '');
  const key = String(req.headers.authorization || '').replace(/^Bearer /, '');
  const record = sandboxes.get(id);
  if (!record) return null;
  const expected = sandboxKey(id);
  const ok = key.length === expected.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(expected));
  return ok ? record : null;
}

const ROUTES = {
  async claude() {
    return (await claude.vend()) ?? [404, 'The broker is not signed in to Claude'];
  },
  async codex() {
    return (await codex.vend()) ?? [404, 'The broker is not signed in to ChatGPT'];
  },
  async github() {
    const token = github.token();
    if (!token) return [404, 'The broker is not signed in to GitHub'];
    const { login, name, email } = await github.status();
    return { token, login, name, email };
  },
  // In the AWS CLI's credential_process format, for sandboxes started with a profile.
  async aws(record) {
    if (!record.awsProfile) return [404, 'This sandbox was started without AWS credentials'];
    return aws.credentials(record.awsProfile);
  },
};

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function broker(req, res) {
  const m = /^\/broker\/(\w+)$/.exec(req.path);
  const route = m && req.method === 'GET' && Object.hasOwn(ROUTES, m[1]) ? ROUTES[m[1]] : null;
  if (!route) return send(res, 404, { error: 'Not found' });
  const record = authenticate(req);
  if (!record) return send(res, 401, { error: 'unauthorised' });
  try {
    const out = await route(record);
    if (Array.isArray(out)) return send(res, out[0], { error: out[1] });
    send(res, 200, out);
  } catch (err) {
    send(res, err.status || 500, { error: err.message });
  }
}

export function serve() {
  const app = express();
  app.disable('x-powered-by');
  // Ahead of the browser's cookie check: sandboxes have no cookie, only their key.
  app.all(/^\/broker(\/|$)/, broker);
  web.mount(app);
  const server = http.createServer(app);
  server.listen(PORT, HOST, () => {
    console.log(`Kanbarn listening on http://${HOST}:${PORT}`);
    // Sandbox servers in the browser, for sandboxes made before this start; a new sandbox starts the router itself, so
    // nobody without one gets its container. Best effort: Docker may not be running yet.
    sandboxes.list().then((all) => all.length && sandboxes.ensureRouting()).then((warning) => warning && console.log(warning), () => {});
    // Only the copy that holds the port runs routines, so two never type the same one.
    routines.start();
  });
  server.requestTimeout = 5 * 60_000;
  // Another copy already serving (started from another Herdr window, say) is fine; anything else on the port isn't.
  server.on('error', async (err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    const ours = await fetch(`http://${HOST}:${PORT}/broker/claude`, { signal: AbortSignal.timeout(3000) })
      .then(async (r) => r.status === 401 && (await r.json()).error === 'unauthorised').catch(() => false);
    console.log(ours ? `Kanbarn is already running on http://${HOST}:${PORT}` : `Port ${PORT} is taken by something else.`);
    process.exit(ours ? 0 : 1);
  });
  return server;
}
