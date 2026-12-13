// Routines: a command or prompt typed into a card's session on a schedule, like a person would. Each is a Markdown file
// in ~/.kanbarn/routines, a few settings on top and the prompt below, so it can be edited by hand or by an agent too:
//
//   ---
//   name: School briefing
//   when: 0 7-20/2 * * *
//   card: tbc1f9850fa94f7f83381ac9eed7281301
//   ---
//   /school-briefing
//
// `card` is the Herdr tab the card is; the session's terminal is found through its `herdr.tab` label, so a card
// keeps its routine for as long as it lives. Kanbarn's server checks every 20 seconds (it outlives the window). When a
// routine is due and its agent is free, it types /clear (Codex: /new), unless `clear: false`, then the prompt. A busy
// agent gets half an hour to come free. Times missed while the server wasn't running are recorded, not caught up.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as cron from './cron.js';
import { DATA_DIR, childEnv } from './paths.js';

export const DIR = path.join(DATA_DIR, 'routines');
const STATE = path.join(DIR, '.state.json');
const RUNS = path.join(DIR, '.runs.jsonl');
export const TICK_MS = 20_000;
export const LATE_MS = 10 * 60_000; // later than this after its time, a run counts as missed
export const WAIT_MS = 30 * 60_000; // how long a due run waits for a busy agent
const LOOKBACK_MS = 24 * 3_600_000;
const KEEP_RUNS = 500;
const AGENTS = { 'claude-code': '/clear', codex: '/new' };
const FREE = new Set(['idle', 'done']);

// ---- files ------------------------------------------------------------------------------------------------------

const KEYS = ['name', 'when', 'card', 'cardName', 'clear', 'paused'];

/** A routine file's text as {name, when, card, cardName, clear, paused, prompt}. */
export function parseFile(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('No settings block (--- lines) at the top');
  const out = { clear: true, paused: false };
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(line);
    // Only the routine's own settings: a hand-written `slug:` or `error:` mustn't stand in for what Kanbarn works out.
    if (!kv || !KEYS.includes(kv[1])) continue;
    const v = kv[2].replace(/^"(.*)"$/, '$1');
    out[kv[1]] = kv[1] === 'clear' || kv[1] === 'paused' ? v === 'true' : v;
  }
  // A file saved with Windows line endings keeps its lines, not a \r in each: that would read as a control character.
  out.prompt = m[2].replace(/\r\n?/g, '\n').trim();
  return out;
}

/** The file's text for a routine; a value that can't sit on one line is refused. */
export function formatFile(r) {
  const lines = ['---'];
  for (const k of KEYS) {
    const v = r[k];
    if (v === undefined || v === null || v === '') continue;
    if (/[\r\n]/.test(String(v))) throw new Error(`${k} can't have line breaks`);
    lines.push(`${k}: ${v}`);
  }
  lines.push('---', String(r.prompt ?? '').trim(), '');
  return lines.join('\n');
}

const fileOf = (slug) => path.join(DIR, `${slug}.md`);
const validSlug = (slug) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug ?? '');

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Every routine, each with `error` when its file or schedule is broken. */
export function load() {
  let names = [];
  try { names = fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).sort(); } catch { /* none yet */ }
  return names.map((f) => {
    const slug = f.slice(0, -3);
    try {
      const r = { ...parseFile(fs.readFileSync(path.join(DIR, f), 'utf8')), slug };
      const problems = [];
      if (!r.name) r.name = slug;
      try { r.spec = cron.parse(r.when); } catch (e) { problems.push(`when: ${e.message}`); }
      if (!r.card) problems.push('card: which card it runs in is missing');
      const bad = promptProblem(r.prompt);
      if (bad) problems.push(bad);
      return problems.length ? { ...r, error: problems.join('; ') } : r;
    } catch (e) {
      return { slug, name: slug, error: e.message };
    }
  });
}

// What a routine may type. `!` would run as a shell command in Claude Code with no model or permission step in
// between, and control characters could press keys the prompt doesn't show.
function promptProblem(prompt) {
  const p = String(prompt ?? '').trim();
  if (!p) return 'Say what to type: a command such as /school-briefing, or a prompt';
  if (p.startsWith('!')) return "A routine can't start with ! (that runs a shell command in Claude Code)";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(p)) return "A routine can't contain control characters";
  return null;
}

function check(r) {
  if (!String(r.name ?? '').trim()) throw new Error('Give it a name');
  const bad = promptProblem(r.prompt);
  if (bad) throw new Error(bad);
  if (!r.card) throw new Error('Pick the card it runs in');
  cron.parse(r.when);
}

function slugFor(name) {
  const base = String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'routine';
  let slug = base;
  for (let i = 2; fs.existsSync(fileOf(slug)); i++) slug = `${base}-${i}`;
  return slug;
}

export function add(fields) {
  const r = { clear: true, paused: false, ...fields };
  check(r);
  const slug = slugFor(r.name);
  writeAtomic(fileOf(slug), formatFile(r));
  return { slug };
}

export function update(slug, fields) {
  if (!validSlug(slug) || !fs.existsSync(fileOf(slug))) throw new Error(`No routine called ${slug}`);
  const was = parseFile(fs.readFileSync(fileOf(slug), 'utf8'));
  const r = { ...was, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) };
  check(r);
  writeAtomic(fileOf(slug), formatFile(r));
  return { slug };
}

export function remove(slug) {
  if (!validSlug(slug)) throw new Error(`No routine called ${slug}`);
  fs.rmSync(fileOf(slug), { force: true });
}

// ---- state and runs ---------------------------------------------------------------------------------------------

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { routines: {} }; }
}

/** Runs, oldest first: {slug, at, due, word: ok|skipped|failed|missed, why, manual}. */
export function runs() {
  let text = '';
  try { text = fs.readFileSync(RUNS, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

// The runs file is appended to by the server and by `kanbarn routines run`, and rewritten when it's trimmed: a short
// lock keeps an append from landing in a file that's about to be replaced. The lock file holds its owner's token, so
// only the owner removes it. One older than staleMs is a crashed holder's: it's taken aside by renaming (which only
// one process can do), and put back if what was taken aside isn't the file that was judged stale. The waits are
// short, since they hold up the server's other work.
const LOCK = `${RUNS}.lock`;
export const LOCK_TIMING = { staleMs: 2000, napMs: 20, tries: 150 };
function locked(fn) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const token = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; ; i++) {
    try { fs.writeFileSync(LOCK, token, { flag: 'wx', mode: 0o600 }); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    breakIfStale(token);
    if (i >= LOCK_TIMING.tries) throw new Error("Couldn't lock the routines' run log");
    Atomics.wait(nap, 0, 0, LOCK_TIMING.napMs);
  }
  try { return fn(); } finally {
    try { if (fs.readFileSync(LOCK, 'utf8') === token) fs.rmSync(LOCK, { force: true }); } catch { /* already gone */ }
  }
}

function breakIfStale(token) {
  let stale;
  try {
    const st = fs.statSync(LOCK);
    if (Date.now() - st.mtimeMs <= LOCK_TIMING.staleMs) return;
    stale = st.ino;
  } catch { return; }
  const aside = `${LOCK}.${token}`;
  try { fs.renameSync(LOCK, aside); } catch { return; } // another process took it aside first
  try {
    // Between the look and the rename another process may have broken it and taken a fresh lock: that's a different
    // file, so it goes back.
    if (fs.statSync(aside).ino !== stale) fs.linkSync(aside, LOCK);
  } catch { /* the name is taken again: that holder waits its turn */ }
  fs.rmSync(aside, { force: true });
}

// Never throws: a run that was typed must be recorded as done, or the next pass would type it again. Without the
// lock it still appends, at worst losing the line to a trim at that moment.
function record(run) {
  const line = `${JSON.stringify(run)}\n`;
  try { locked(() => fs.appendFileSync(RUNS, line, { mode: 0o600 })); } catch (e) {
    try { fs.appendFileSync(RUNS, line, { mode: 0o600 }); } catch { console.error(`routines: couldn't record a run: ${e.message}`); }
  }
}

/** Keeps the last KEEP_RUNS runs once the log holds twice that. */
export function trimRuns() {
  locked(() => {
    const all = runs();
    if (all.length > KEEP_RUNS * 2) writeAtomic(RUNS, `${all.slice(-KEEP_RUNS).map((r) => JSON.stringify(r)).join('\n')}\n`);
  });
}

/** Every routine for the board: its schedule in words, next times, last runs and whether one is waiting. */
export function list(now = Date.now()) {
  const state = readState();
  const all = runs();
  return load().map((r) => {
    const st = state.routines?.[r.slug] ?? {};
    const mine = all.filter((x) => x.slug === r.slug);
    const { spec, ...rest } = r;
    return {
      ...rest,
      describe: spec ? cron.describe(spec) : null,
      next: spec && !r.paused ? cron.next(spec, now, 3).map((d) => d.toISOString()) : [],
      waiting: st.pending ? { due: st.pending.due, why: st.pending.why ?? null } : null,
      last: mine.at(-1) ?? null,
      runs: mine.slice(-8).reverse(),
    };
  });
}

/** What a schedule means, for a form that reads it back as it's typed. */
export function when(expr, now = Date.now()) {
  try {
    const s = cron.parse(expr);
    return { ok: true, describe: cron.describe(s), next: cron.next(s, now, 3).map((d) => d.toISOString()) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---- running one ------------------------------------------------------------------------------------------------

function hc(args, timeout = 15_000) {
  return new Promise((resolve) => {
    execFile('hc', args, { env: childEnv, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

/**
 * The card's agent terminal: {terminal, app, state} when an assistant runs there, {gone} when no terminal has the
 * card, {noAgent} when only a shell does. Only terminals labelled with the card are ever looked at.
 */
export async function findAgent(card, run = hc) {
  const r = await run(['ls', '--label', `herdr.tab=${card}`, '--json']);
  const ls = r.code === 0 ? json(r.stdout) : null;
  if (!ls) return { error: "Couldn't list Herdr's terminals (is herdr-core running?)" };
  const live = (ls.terminals ?? []).filter((t) => t.state === 'live');
  const agent = live.find((t) => AGENTS[t.agent]);
  if (agent) return { terminal: agent.address, app: agent.agent, state: agent.status };
  return live.length ? { noAgent: true } : { gone: true };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Types the routine into its card's agent if it's free: {word: ok|busy|skipped|failed, why, terminal}. `busy` means
 * try again later. `run` stands in for hc in tests.
 */
export async function fire(r, { run = hc, wait = pause } = {}) {
  const a = await findAgent(r.card, run);
  if (a.error) return { word: 'failed', why: a.error };
  if (a.gone) return { word: 'skipped', why: `Its card (${r.cardName || r.card}) has ended` };
  if (a.noAgent) return { word: 'skipped', why: 'No assistant is running in its card' };
  if (!FREE.has(a.state)) return { word: 'busy', why: a.state === 'blocked' ? 'Its session is waiting on you' : 'Its session is working', terminal: a.terminal };
  if (r.clear !== false) {
    // `--`: what follows is text to type, even when it starts with "-".
    const c = await run(['send', a.terminal, '--', AGENTS[a.app]], 120_000);
    if (c.code !== 0) return { word: 'failed', why: `Couldn't clear the conversation: ${(c.stderr || c.stdout).trim()}`, terminal: a.terminal };
    await wait(2000);
  }
  const s = await run(['send', a.terminal, '--', r.prompt], 120_000);
  if (s.code !== 0) return { word: 'failed', why: `Couldn't type the prompt: ${(s.stderr || s.stdout).trim()}`, terminal: a.terminal };
  return { word: 'ok', why: r.clear !== false ? `Cleared and sent to ${a.terminal}` : `Sent to ${a.terminal}`, terminal: a.terminal };
}

/** Runs one now, whatever its schedule; a busy agent isn't waited for, and a broken file isn't run at all. */
export async function runNow(slug, { routines = load(), log = record, fireOne = fire } = {}) {
  const r = routines.find((x) => x.slug === slug);
  if (!r) throw new Error(`No routine called ${slug}`);
  if (r.error) throw new Error(`It can't run until its file is fixed: ${r.error}`);
  const out = await fireOne(r);
  const run = { slug, at: new Date().toISOString(), due: null, word: out.word === 'busy' ? 'skipped' : out.word, why: out.why, manual: true };
  log(run);
  return run;
}

// ---- the schedule -----------------------------------------------------------------------------------------------

/**
 * One pass: what's newly due since the last pass is fired, or waits for a busy agent, or is recorded as missed when
 * it's long past (the server wasn't running). `deps` stand in for the clock, files and hc in tests.
 */
export async function tick(now = Date.now(), deps = {}) {
  const { routines = load(), state = readState(), log = record, fireOne = fire, save = (s) => writeAtomic(STATE, JSON.stringify(s, null, 2)) } = deps;
  state.routines ??= {};
  const since = Math.max(state.checkedAt ?? now, now - LOOKBACK_MS);
  for (const r of routines) {
    const st = (state.routines[r.slug] ??= {});
    if (r.error || r.paused) { delete st.pending; continue; }
    const due = cron.lastBetween(r.spec, since, now);
    if (due && due.getTime() > (st.lastDue ?? 0)) {
      st.lastDue = due.getTime();
      if (st.pending) log({ slug: r.slug, at: new Date(now).toISOString(), due: new Date(st.pending.due).toISOString(), word: 'skipped', why: `${st.pending.why ?? 'Its session was busy'} until the next run came` });
      if (now - due.getTime() > LATE_MS) {
        delete st.pending;
        log({ slug: r.slug, at: new Date(now).toISOString(), due: due.toISOString(), word: 'missed', why: "Kanbarn's server wasn't running then" });
      } else st.pending = { due: due.getTime() };
    }
    if (!st.pending) continue;
    // A run that waited past its half hour (the computer slept, say) is let go, never typed hours late.
    if (now - st.pending.due > WAIT_MS) {
      log({ slug: r.slug, at: new Date(now).toISOString(), due: new Date(st.pending.due).toISOString(), word: 'skipped', why: `${st.pending.why ?? 'It was waiting'}, and half an hour went by before it could run` });
      delete st.pending;
      continue;
    }
    const out = await fireOne(r);
    if (out.word === 'busy' && now - st.pending.due < WAIT_MS) { st.pending.why = out.why; continue; }
    log({ slug: r.slug, at: new Date(now).toISOString(), due: new Date(st.pending.due).toISOString(), word: out.word === 'busy' ? 'skipped' : out.word, why: out.word === 'busy' ? `${out.why} for half an hour` : out.why });
    delete st.pending;
  }
  for (const slug of Object.keys(state.routines)) if (!routines.some((r) => r.slug === slug)) delete state.routines[slug];
  state.checkedAt = now;
  save(state);
  return state;
}

/** The server's loop: a pass every 20 seconds, never two at once. */
export function start(logError = (e) => console.error(`routines: ${e.message}`)) {
  let busy = false;
  let passes = 0;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick();
      if (++passes % 180 === 0) trimRuns();
    } catch (e) { logError(e); }
    busy = false;
  };
  pass();
  return setInterval(pass, TICK_MS);
}
