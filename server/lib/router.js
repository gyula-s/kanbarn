// Browser access to servers inside sandboxes: http://<slug>-<port>.localhost:8800 reaches <port> in the sandbox called
// <slug>. Every sandbox joins one user-defined network under its slug (Docker's DNS only names containers on those, not
// on the default bridge), and one long-lived nginx on that network, published on loopback only, reads the Host header
// and forwards there. It resolves per request, so sandboxes and ports come and go without touching it. Browsers resolve
// *.localhost to 127.0.0.1 by themselves, and each sandbox gets its own origin, so cookies and storage stay apart.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { childEnv } from './paths.js';

export const NETWORK = 'kanbarn-sandboxes';
const NAME = 'kanbarn-router';
const IMAGE = 'nginx:alpine';
export const ROUTER_PORT = Number(process.env.KANBARN_ROUTER_PORT || 8800);

// The last "-digits" is the port, so a slug may itself end in digits. 127.0.0.11 is Docker's DNS.
const CONF = `map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
  listen 80 default_server;
  default_type text/plain;
  return 404 "Not a sandbox address. Use http://<sandbox>-<port>.localhost:${ROUTER_PORT}/\\n";
}
server {
  listen 80;
  server_name ~^(?<target>[a-z0-9][a-z0-9-]*)-(?<port>\\d+)\\.localhost$;
  resolver 127.0.0.11 valid=10s ipv6=off;
  location / {
    proxy_pass http://$target:$port;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto http;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
    proxy_buffering off;
    client_max_body_size 0;
  }
  error_page 502 504 = @down;
  location @down {
    default_type text/plain;
    return 502 "Nothing is answering on port $port in sandbox $target. Is the server running, and bound to 0.0.0.0 rather than localhost?\\n";
  }
}
`;
// The router is remade when its config changes, so it's told apart by this label.
const CONF_HASH = crypto.createHash('sha256').update(`${CONF}${ROUTER_PORT}`).digest('hex').slice(0, 12);

export const urlPattern = (slug) => `http://${slug}-<port>.localhost:${ROUTER_PORT}`;

const docker = (args, timeout = 30_000) => new Promise((resolve) =>
  execFile('docker', args, { env: childEnv, timeout }, (err, stdout, stderr) =>
    resolve({ ok: !err, stdout: String(stdout).trim(), stderr: String(stderr || err?.message || '').trim() })));

export async function ensureNetwork() {
  if ((await docker(['network', 'inspect', NETWORK])).ok) return;
  const made = await docker(['network', 'create', '--label', 'kanbarn=network', NETWORK]);
  // Another caller may have made it in the meantime.
  if (!made.ok && !(await docker(['network', 'inspect', NETWORK])).ok) throw new Error(`docker network create: ${made.stderr}`);
}

let pending = null;

// Starts the router if it isn't running. Returns null when it is up, or why not: a sandbox still works without it.
export function ensureRouter() {
  pending ??= start().finally(() => (pending = null));
  return pending;
}

async function start() {
  await ensureNetwork();
  const seen = await docker(['inspect', NAME, '--format', '{{.State.Running}} {{index .Config.Labels "kanbarn.config"}}']);
  if (seen.ok) {
    const [running, hash] = seen.stdout.split(' ');
    if (hash === CONF_HASH) {
      if (running === 'true') return null;
      const started = await docker(['start', NAME]);
      return started.ok ? null : `The sandbox router didn't start: ${started.stderr}`;
    }
    await docker(['rm', '-f', NAME]);
  }
  // The config goes in by environment, so the container needs no file from this machine and survives restarts.
  const run = await docker([
    'run', '-d', '--name', NAME, '--label', 'kanbarn=router', '--label', `kanbarn.config=${CONF_HASH}`,
    '--restart', 'unless-stopped', '--network', NETWORK, '-p', `127.0.0.1:${ROUTER_PORT}:80`,
    '-e', `ROUTER_CONF=${CONF}`, '--entrypoint', 'sh', IMAGE,
    '-c', 'printf "%s" "$ROUTER_CONF" > /etc/nginx/conf.d/default.conf && exec nginx -g "daemon off;"',
  ], 5 * 60_000);
  if (run.ok) return null;
  await docker(['rm', '-f', NAME]);
  return /port is already allocated|address already in use/i.test(run.stderr)
    ? `Port ${ROUTER_PORT} is taken, so sandbox servers can't be opened in your browser. Free it, or set KANBARN_ROUTER_PORT.`
    : `The sandbox router didn't start: ${run.stderr}`;
}

// Puts a running container on the network under `alias`, for sandboxes started before the network existed.
export async function connect(container, alias) {
  const on = await docker(['inspect', container, '--format', `{{if index .NetworkSettings.Networks "${NETWORK}"}}yes{{end}}`]);
  if (!on.ok) return false;
  if (on.stdout === 'yes') return true;
  return (await docker(['network', 'connect', '--alias', alias, NETWORK, container])).ok;
}
