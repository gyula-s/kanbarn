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
kanbarn sandbox rm <id>
kanbarn doctor [--json] [--quick] check every part Kanbarn leans on, with the fix for anything wrong
kanbarn fix update|install|server [--bg] [--json]
                                 get Kanbarn's latest version and put it in use, or only run the installer, or only
                                 restart the server (both: kanbarn fix install server);
                                 --bg returns at once, and kanbarn fix status says how it went
kanbarn routines [ls] [--json]   the routines: a command or prompt typed into a card's session on a schedule
kanbarn routines add --name <n> --when "<cron>" --card <tab id> --prompt <text> [--card-name <n>] [--clear on|off]
kanbarn routines edit <slug> [--name …] [--when …] [--card …] [--card-name …] [--prompt …] [--clear on|off] [--paused on|off]
kanbarn routines run|rm <slug>   run one now (if its assistant is free), or delete it
kanbarn routines when "<cron>"   what a schedule means, and its next times
kanbarn folders <terminal>...    where the Claude in each terminal is now, if it left the folder it was started in
kanbarn agents <terminal>...     that, what any agent said last, and whether a command a Claude started still runs
kanbarn quiet <terminal>...      when the Claude in each terminal last wrote to its log, and the tool it's waiting for
kanbarn project [show] [--dir <folder>] [--machine <sandbox machine>] [--json]
                                 what a checkout's .kanbarn.yml sets, and whether its dev server is running
kanbarn project start [--allow <id>] [--replace] | stop | output
                                 the dev server; --allow lets the command "show" gave that id run, for this repo
kanbarn project turn run on|off
kanbarn project set-card github|pr|review|vscode|your_turn|quiet on|off|default
                                 whether its cards show that; default follows Herdr's Settings > Look
kanbarn project set-run '{"command": "npm run dev", "links": [{"name": "Web", "url": "http://localhost:5173"}]}'
kanbarn project run <name> [--allow <id>] [--confirmed] | halt <name> [--force] | output <name>
                                 one of the project's other commands (actions); --confirmed says yes to what it asks,
                                 halt is Ctrl+C and lets it clean up, and --force ends it at once
kanbarn project set-action '{"name": "Run tests", "command": "npm test", "confirm": null, "sandbox": true}'
kanbarn project rm-action <name> add a command with a button (or change it, with "was": the one it was), or take it out`;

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

// The routine's fields from --flags; one left out stays as it was.
function routineFields() {
  const onOff = (v) => (v === undefined ? undefined : ['on', 'true', 'yes'].includes(v));
  return {
    name: flag('name'), when: flag('when'), card: flag('card'), cardName: flag('card-name'), prompt: flag('prompt'),
    clear: onOff(flag('clear')), paused: onOff(flag('paused')),
  };
}

async function routinesCmd(sub = 'ls') {
  const R = await import('../lib/routines.js');
  const ago = (iso) => (iso ? new Date(iso).toLocaleString() : '');
  if (sub === 'ls' || sub === '--json') {
    return out(R.list(), (list) => list.map((r) => `${r.slug}  ${r.error ? `BROKEN: ${r.error}` : `${r.paused ? 'paused  ' : ''}${r.describe}`}`
      + `\n    in ${r.cardName || r.card}: ${r.prompt?.split('\n')[0] ?? ''}`
      + (r.next[0] ? `\n    next ${ago(r.next[0])}` : '')
      + (r.last ? `\n    last ${r.last.word} ${ago(r.last.at)}: ${r.last.why}` : '')).join('\n') || `No routines. Add one on the board, or put a file in ${R.DIR}.`);
  }
  if (sub === 'add') return out(R.add(routineFields()), (v) => `Added ${v.slug}.`);
  if (sub === 'edit') return out(R.update(rest[1], routineFields()), (v) => `Saved ${v.slug}.`);
  if (sub === 'rm') { R.remove(rest[1]); return out({ ok: true }, () => `Deleted ${rest[1]}.`); }
  if (sub === 'run') return out(await R.runNow(rest[1]), (v) => `${v.word}: ${v.why}`);
  if (sub === 'when') return out(R.when(rest[1]), (v) => (v.ok ? `${v.describe}\n${v.next.map(ago).join('\n')}` : v.error));
  throw new Error(USAGE);
}

async function projectCmd(sub = 'show') {
  const P = await import('../lib/project.js');
  // Said, rather than quietly acting on the current folder of this computer instead.
  for (const n of ['dir', 'machine', 'allow']) {
    const i = rest.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`));
    if (i >= 0 && (rest[i].includes('=') || !rest[i + 1] || rest[i + 1].startsWith('--'))) throw new Error(`Give --${n} its value after a space`);
  }
  const dir = flag('dir') ?? process.cwd();
  const machine = flag('machine') ?? null;
  // What the board asks, for all its cards at once: [{dir, machine}] in, the same order out.
  if (sub === 'cards') return out(await P.view(JSON.parse(rest[1])), (v) => JSON.stringify(v, null, 2));
  if (sub === 'show' || sub.startsWith('--')) {
    return out((await P.view([{ dir, machine }]))[0], (v) => {
      if (!v) return "Kanbarn can't see that folder from here.";
      const at = (p) => `${p.line ? `line ${p.line}: ` : ''}${p.message}`;
      const r = v.run;
      const quoted = (a) => (/^[\w./:@-]+$/.test(a) ? a : process.platform === 'win32' ? `"${a}"` : `'${a.replaceAll("'", "'\\''")}'`);
      const to = `--dir ${quoted(dir)}${machine ? ` --machine ${quoted(machine)}` : ''}`;
      if (v.gone) return `${v.root} isn't there any more, but its dev server still runs: kanbarn project stop ${to}`;
      return [v.file + (v.exists ? '' : ' (not there yet)'), v.error && `BROKEN ${at(v.error)}`, ...v.warnings.map((w) => `warning: ${at(w)}`), v.server.why,
        r && `run: ${r.error ? `BROKEN ${at(r.error)}` : `${r.on ? 'on' : 'off'}, ${v.server.state}`}`,
        r?.command && `  ${r.command}${r.approved ? '' : `\n  not allowed yet; to allow and start it: kanbarn project start ${to} --allow ${r.approval}`}`,
        ...(r?.links ?? []).map((l) => `  ${l.name}: ${l.opens.url ?? l.opens.why}`),
        v.actions?.error && `actions: BROKEN ${at(v.actions.error)}`,
        ...(v.actions?.list ?? []).map((a) => `${a.name}: ${a.here ? a.state : 'only on this computer'}${a.exit ? ` (exit code ${a.exit})` : ''}${a.gone ? ", and not in the file any more" : ''}\n  ${a.command}`
          + (a.gone || a.approved || !a.here ? '' : `\n  not allowed yet; to allow and run it: kanbarn project run ${quoted(a.name)} ${to} --allow ${a.approval}${a.confirm ? ' --confirmed' : ''}`)),
        v.card && `card: ${v.card.error ? `BROKEN ${at(v.card.error)}` : Object.keys(v.card).filter((k) => k !== 'error').map((k) => `${k} ${{ true: 'on', false: 'off' }[v.card[k]] ?? 'default'}`).join(', ')}`].filter(Boolean).join('\n');
    });
  }
  if (sub === 'start') return out(await P.start(dir, machine, { allow: flag('allow') ?? null, replace: rest.includes('--replace') }), (v) => `Running: hc read ${v.address}`);
  if (sub === 'stop') return out(await P.stop(dir, machine), () => 'Stopped.');
  if (sub === 'look') return out(await P.look(dir, machine), (v) => JSON.stringify(v, null, 2)); // what the board's dialog asks
  const name = rest[1]?.startsWith('--') ? null : rest[1] ?? null;
  if (sub === 'output') return out(await P.output(dir, machine, name), (v) => v.join('\n'));
  if (sub === 'run' && name) return out(await P.runAction(dir, machine, name, { allow: flag('allow') ?? null, confirmed: rest.includes('--confirmed') }), (v) => `Running: hc read ${v.address}`);
  if (sub === 'halt' && name) return out(await P.stopAction(dir, machine, name, { force: rest.includes('--force') }), (v) => (v.state === 'stopping' ? 'Asked it to stop; it may still be cleaning up.' : 'Stopped.'));
  if (sub === 'watched') return out(await P.watched(JSON.parse(rest[1])), (v) => JSON.stringify(v, null, 2)); // what the title bar asks, to say how they ended
  if (sub === 'set-action') return out(P.saveAction(dir, machine, JSON.parse(rest[1])), (v) => `Saved ${v.file}.`);
  if (sub === 'rm-action' && name) return out(P.dropAction(dir, machine, name), (v) => `Saved ${v.file}.`);
  if (sub === 'turn' && ['on', 'off'].includes(rest[2])) return out(P.turn(dir, machine, rest[1], rest[2] === 'on'), (v) => `Saved ${v.file}.`);
  const states = { on: true, off: false, default: null };
  if (sub === 'set-card' && Object.hasOwn(states, rest[2] ?? '')) return out(P.saveCard(dir, machine, rest[1], states[rest[2]]), (v) => `Saved ${v.file}.`);
  if (sub === 'set-run') return out(P.saveRun(dir, machine, JSON.parse(rest[1])), (v) => `Saved ${v.file}.`);
  throw new Error(USAGE);
}

async function fixCmd() {
  const F = await import('../lib/fix.js');
  const names = rest.filter((a) => !a.startsWith('--'));
  const line = (s) => ({ none: 'Nothing fixed yet.', running: `${s.what}…`, done: 'Fixed.', failed: `Failed: ${s.error}` })[s.state];
  if (names[0] === 'status') return out(F.status(), line);
  if (rest.includes('--bg')) return out(F.start(names), line);
  await F.fix(names);
  out(F.status(), line);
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
  else if (cmd === 'routines') await routinesCmd(rest[0]);
  else if (cmd === 'project') await projectCmd(rest[0]);
  else if (cmd === 'quiet') out(await (await import('../lib/quiet.js')).quiet(rest.filter((a) => !a.startsWith('--'))), (v) => Object.entries(v).map(([a, q]) => `${a}: ${new Date(q.at).toLocaleTimeString()}${q.tool ? `, waiting for ${q.tool}` : ''}`).join('\n'));
  else if (cmd === 'agents') out(await (await import('../lib/folders.js')).agents(rest.filter((a) => !a.startsWith('--'))), (v) => JSON.stringify(v, null, 2));
  else if (cmd === 'folders') out(await (await import('../lib/folders.js')).folders(rest.filter((a) => !a.startsWith('--'))), (v) => Object.entries(v).map(([a, f]) => `${a}: ${f.cwd}`).join('\n'));
  else if (cmd === 'fix') await fixCmd();
  else if (cmd === 'doctor') {
    const d = await import('../lib/doctor.js');
    const checks = await d.run({ quick: rest.includes('--quick') });
    out(checks, d.format);
    // The board reads --json and draws the failures itself; a terminal (or a script) gets an exit code.
    if (!json && checks.some((c) => c.level === 'fail')) process.exitCode = 1;
  }
  else { console.log(USAGE); process.exitCode = cmd ? 1 : 0; }
  // Exits once stdout has drained: piped output is written in pieces, and exiting at once cuts it off at 64 KiB.
  if (cmd !== 'serve') process.stdout.write('', () => process.exit(process.exitCode ?? 0));
} catch (err) {
  console.error(`kanbarn: ${err.message}`);
  process.exit(1);
}
