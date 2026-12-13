#!/usr/bin/env node
// kanbarn: Kanbarn's local server. `kanbarn serve` runs it (the board starts it for you); the rest signs the broker
// in for sandboxes and manages them.
import readline from 'node:readline/promises';
import * as aws from '../lib/aws.js';
import * as claude from '../lib/claude-auth.js';
import * as codex from '../lib/codex-auth.js';
import * as github from '../lib/github.js';
import * as sandboxes from '../lib/sandboxes.js';

const USAGE = `kanbarn serve                    run the server: the PR reviewer and the broker, on 127.0.0.1:7710
kanbarn url [/review/o/r/123]    a link that opens the reviewer in your browser, signed in
kanbarn status [--json]          the broker's sign-ins, which sandboxes use
kanbarn usage [--json]           your Claude and ChatGPT plan usage (5-hour and 7-day windows)
kanbarn login claude|codex|github
                                 sign the broker in (in a container, never your own login)
kanbarn logout claude|codex|github
kanbarn signins [--json]         the sign-ins as the running server has them, with any sign-in in progress
kanbarn signin claude|codex|github start|cancel|logout
kanbarn signin claude code <code>
                                 drive a sign-in in the running server (what the board's Sign-ins dialog does)
kanbarn sandbox create --dir <folder> [--agent claude|codex] [--aws-profile <name>] [--json]
kanbarn sandbox ls [--json]
kanbarn sandbox router           start the router that opens sandbox servers at http://<sandbox>-<port>.localhost:8800
kanbarn sandbox rm <id>`;

async function usage() {
  const [{ cachedUsage }, claudeUsage, codexUsage] = await Promise.all([
    import('../lib/usage-cache.js'), import('../lib/usage.js'), import('../lib/codex-usage.js'),
  ]);
  const u = await cachedUsage({ claude: claudeUsage.getUsage, chatgpt: codexUsage.getUsage });
  const line = (x) => (x.windows ? Object.entries(x.windows).map(([k, w]) => `${k} ${Math.round(w.utilization)}%`).join('  ') : x.state)
    + (x.windows && x.state !== 'ok' ? ` (${x.state}, last known)` : '');
  out(u, (v) => `Claude: ${line(v.claude)}\nChatGPT: ${line(v.chatgpt)}`);
}

// Asks the running server, with the token only you can read; the board's Sign-ins dialog works through this.
async function api(method, p, body) {
  const fs = await import('node:fs');
  const { DATA_DIR, PORT } = await import('../lib/paths.js');
  let token;
  try { token = fs.readFileSync(`${DATA_DIR}/web-token`, 'utf8').trim(); } catch { throw new Error("Kanbarn's server hasn't run yet"); }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${PORT}${p}`, {
      method, signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error("Kanbarn's server isn't running"); }
  const value = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(value.error || `HTTP ${res.status}`);
  return value;
}

async function signin(kind, action, value) {
  if (!['start', 'cancel', 'logout', 'code'].includes(action)) throw new Error('Say start, cancel, logout or code');
  out(await api('POST', `/api/signins/${kind}/${action}`, action === 'code' ? { code: value } : {}), (v) => JSON.stringify(v));
}

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const json = rest.includes('--json');
const out = (value, text) => console.log(json ? JSON.stringify(value, null, 2) : text(value));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SIGN_INS = {
  claude: { login: () => claude.startLogin(), state: () => claude.flowState(), logout: () => claude.logout(), pasteCode: true },
  codex: { login: () => codex.startLogin(), state: () => codex.flowState(), logout: () => codex.logout() },
  github: { login: () => github.startFlow('login'), state: () => github.flowState(), logout: () => github.logout() },
};

async function login(kind) {
  const s = SIGN_INS[kind];
  if (!s) throw new Error(`Sign in to which: ${Object.keys(SIGN_INS).join(', ')}`);
  await s.login();
  let shown = false;
  for (;;) {
    const v = s.state();
    if (!shown && v.url) {
      console.log(`Open ${v.url}${v.code ? `\nand enter the code ${v.code}` : ''}`);
      shown = true;
      if (s.pasteCode) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        claude.submitCode(await rl.question('Paste the code the page shows: '));
        rl.close();
      }
    }
    if (v.state !== 'pending') {
      if (v.state !== 'done') throw new Error(v.error || `Sign-in ${v.state}`);
      console.log('Signed in.');
      return;
    }
    await sleep(500);
  }
}

async function status() {
  const [gh, profiles] = await Promise.all([github.status(), aws.status()]);
  const value = { claude: claude.status(), codex: codex.status(), github: gh, aws: profiles };
  out(value, (v) => [
    `Claude   ${v.claude.signedIn ? `${v.claude.email ?? 'signed in'}${v.claude.refreshError ? ` (${v.claude.refreshError})` : ''}` : 'not signed in'}`,
    `ChatGPT  ${v.codex.signedIn ? `${v.codex.email ?? 'signed in'}${v.codex.expired ? ' (expired)' : ''}` : 'not signed in'}`,
    `GitHub   ${v.github.signedIn ? `${v.github.login ?? 'signed in'}${v.github.error ? ` (${v.github.error})` : ''}` : 'not signed in'}`,
    `AWS      ${v.aws.installed ? `${v.aws.profiles.length} profile(s) on this machine` : 'aws CLI not installed'}`,
  ].join('\n'));
}

async function sandbox(sub) {
  if (sub === 'create') {
    const made = await sandboxes.create({ dir: flag('dir'), agent: flag('agent') ?? 'claude', awsProfile: flag('aws-profile') ?? null });
    return out(made, (m) => `Sandbox ${m.id} is herdr-core machine ${m.machine}. Start its assistant with: ${m.argv.join(' ')}`
      + `\nIts servers open in your browser at ${m.url}${m.warning ? `\n${m.warning}` : ''}`);
  }
  if (sub === 'ls') {
    return out(await sandboxes.list(), (list) => list.map((s) => `${s.id}  ${s.state.padEnd(8)} ${s.machine}  ${s.agent}${s.awsProfile ? ` aws:${s.awsProfile}` : ''}  ${s.dir}${s.url ? `  ${s.url}` : ''}`).join('\n') || 'No sandboxes.');
  }
  if (sub === 'router') {
    const warning = await sandboxes.ensureRouting();
    if (warning) throw new Error(warning);
    return sandbox('ls');
  }
  if (sub === 'rm') {
    await sandboxes.remove(rest[1]);
    return console.log(`Removed sandbox ${rest[1]}.`);
  }
  throw new Error(USAGE);
}

try {
  if (cmd === 'serve') {
    (await import('../lib/server.js')).serve();
  } else if (cmd === 'url') console.log((await import('../lib/web.js')).pageUrl(rest[0] || '/reviews'));
  else if (cmd === 'usage') await usage();
  else if (cmd === 'status') await status();
  else if (cmd === 'signins') out(await api('GET', '/api/signins'), (v) => JSON.stringify(v, null, 2));
  else if (cmd === 'signin') await signin(rest[0], rest[1], rest[2]);
  else if (cmd === 'login') await login(rest[0]);
  else if (cmd === 'logout') { await SIGN_INS[rest[0]]?.logout(); console.log('Signed out.'); }
  else if (cmd === 'sandbox') await sandbox(rest[0]);
  else { console.log(USAGE); process.exitCode = cmd ? 1 : 0; }
  if (cmd !== 'serve') process.exit(process.exitCode ?? 0);
} catch (err) {
  console.error(`kanbarn: ${err.message}`);
  process.exit(1);
}
