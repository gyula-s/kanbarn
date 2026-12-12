// Hands the broker's sign-ins (Claude, ChatGPT, GitHub) and this machine's AWS credentials to sandboxes.
// Every route needs a sandbox's own key; there is nothing here for anyone else, and it listens on loopback
// only (Docker Desktop's host.docker.internal reaches it from containers).
import crypto from 'node:crypto';
import http from 'node:http';
import * as aws from './aws.js';
import * as claude from './claude-auth.js';
import * as codex from './codex-auth.js';
import * as github from './github.js';
import { HOST, PORT, sandboxKey } from './paths.js';
import * as sandboxes from './sandboxes.js';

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

export function serve() {
  const server = http.createServer(async (req, res) => {
    const m = /^\/broker\/(\w+)$/.exec(req.url.split('?')[0]);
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
  });
  server.requestTimeout = 60_000;
  server.listen(PORT, HOST, () => console.log(`Broker listening on http://${HOST}:${PORT}`));
  return server;
}
