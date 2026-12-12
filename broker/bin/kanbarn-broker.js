#!/usr/bin/env node
// kanbarn-broker: the standalone broker. `kanbarn-broker serve` runs it; the rest signs it in and manages sandboxes.
import readline from 'node:readline/promises';
import * as aws from '../lib/aws.js';
import * as claude from '../lib/claude-auth.js';
import * as codex from '../lib/codex-auth.js';
import * as github from '../lib/github.js';
import * as sandboxes from '../lib/sandboxes.js';

const USAGE = `kanbarn-broker serve                                  run the broker (127.0.0.1:7710; KANBARN_PORT changes it)
kanbarn-broker status [--json]                        the broker's sign-ins
kanbarn-broker login claude|codex|github              sign the broker in (runs in a container, never the host's own login)
kanbarn-broker logout claude|codex|github
kanbarn-broker sandbox create --dir <folder> [--agent claude|codex] [--aws-profile <name>] [--json]
kanbarn-broker sandbox ls [--json]
kanbarn-broker sandbox rm <id>`;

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
    return out(made, (m) => `Sandbox ${m.id} is herdr-core machine ${m.machine}. Start its assistant with: ${m.argv.join(' ')}`);
  }
  if (sub === 'ls') {
    return out(await sandboxes.list(), (list) => list.map((s) => `${s.id}  ${s.state.padEnd(8)} ${s.machine}  ${s.agent}${s.awsProfile ? ` aws:${s.awsProfile}` : ''}  ${s.dir}`).join('\n') || 'No sandboxes.');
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
  } else if (cmd === 'status') await status();
  else if (cmd === 'login') await login(rest[0]);
  else if (cmd === 'logout') { await SIGN_INS[rest[0]]?.logout(); console.log('Signed out.'); }
  else if (cmd === 'sandbox') await sandbox(rest[0]);
  else { console.log(USAGE); process.exitCode = cmd ? 1 : 0; }
  if (cmd !== 'serve') process.exit(process.exitCode ?? 0);
} catch (err) {
  console.error(`kanbarn-broker: ${err.message}`);
  process.exit(1);
}
