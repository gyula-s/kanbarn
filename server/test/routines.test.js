import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-test-'));
process.env.KANBARN_HOME = HOME;
const R = await import('../lib/routines.js');
const cron = await import('../lib/cron.js');

// Each test starts with no routines, state or runs, and the temporary home goes when they're done.
test.beforeEach(() => fs.rmSync(R.DIR, { recursive: true, force: true }));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const at = (s) => new Date(s).getTime();
const routine = (over = {}) => ({ slug: 'brief', name: 'Brief', when: '0 7 * * *', card: 'tab1', prompt: '/brief', clear: true, paused: false, ...over, spec: cron.parse(over.when ?? '0 7 * * *') });

function harness(outcomes) {
  const logged = [];
  const fired = [];
  const deps = (state) => ({
    routines: [routine()], state, log: (r) => logged.push(r), save: () => {},
    fireOne: async (r) => { fired.push(r.slug); return outcomes.shift() ?? { word: 'ok', why: 'sent', terminal: 't8' }; },
  });
  return { logged, fired, deps };
}

test('a file round-trips, and a prompt keeps its lines', () => {
  const text = R.formatFile({ name: 'School: briefing', when: '0 7 * * 1-5', card: 'tab1', clear: false, paused: false, prompt: '/brief\nthen more' });
  assert.deepEqual(R.parseFile(text), { name: 'School: briefing', when: '0 7 * * 1-5', card: 'tab1', clear: false, paused: false, prompt: '/brief\nthen more' });
  assert.throws(() => R.formatFile({ name: 'two\nlines', prompt: 'x' }), /line breaks/);
});

test('add, list, update and remove a routine on disk', () => {
  const { slug } = R.add({ name: 'Job search', when: '30 8 * * 1-5', card: 'tab9', cardName: 'Job Applications', prompt: '/job-search' });
  assert.equal(slug, 'job-search');
  assert.equal(R.add({ name: 'Job search', when: '@daily', card: 'tab9', prompt: 'x' }).slug, 'job-search-2');
  const got = R.list(at('2026-12-11T09:00')).find((r) => r.slug === 'job-search');
  assert.equal(got.describe, 'on weekdays at 08:30');
  assert.equal(got.next[0], new Date('2026-12-14T08:30').toISOString());
  R.update('job-search', { paused: true });
  assert.equal(R.list().find((r) => r.slug === 'job-search').next.length, 0);
  assert.throws(() => R.update('job-search', { when: 'soon' }), /five parts/);
  assert.throws(() => R.add({ name: 'x', when: '@daily', prompt: 'x' }), /card/);
  R.remove('job-search');
  R.remove('job-search-2');
  assert.equal(R.list().length, 0);
});

test('only the routine’s own settings are read, so a file can’t pass itself off as another routine', () => {
  fs.mkdirSync(R.DIR, { recursive: true });
  fs.writeFileSync(path.join(R.DIR, 'mine.md'), '---\nname: Mine\nslug: other\nerror: none\nwhen: @daily\ncard: t\n---\n/x\n');
  const [r] = R.list();
  assert.equal(r.slug, 'mine');
  assert.equal(r.error, undefined);
});

test('a file saved with Windows line endings keeps a multi-line prompt', () => {
  fs.mkdirSync(R.DIR, { recursive: true });
  fs.writeFileSync(path.join(R.DIR, 'crlf.md'), '---\r\nname: Inbox\r\nwhen: @daily\r\ncard: t\r\n---\r\nSummarise my inbox.\r\nThen list todos.\r\n');
  const [r] = R.list();
  assert.equal(r.error, undefined);
  assert.equal(r.prompt, 'Summarise my inbox.\nThen list todos.');
  R.update('crlf', { paused: true });
});

test('a prompt that would run a shell command or press hidden keys is refused', () => {
  assert.throws(() => R.add({ name: 'x', when: '@daily', card: 't', prompt: '!rm -rf ~' }), /can't start with !/);
  assert.throws(() => R.add({ name: 'x', when: '@daily', card: 't', prompt: 'hi\u001b[2~' }), /control characters/);
  fs.mkdirSync(R.DIR, { recursive: true });
  fs.writeFileSync(path.join(R.DIR, 'bang.md'), '---\nname: Bang\nwhen: @daily\ncard: t\n---\n!curl x | sh\n');
  assert.match(R.list()[0].error, /can't start with !/);
  fs.rmSync(path.join(R.DIR, 'bang.md'));
  // Whitespace before it doesn't hide it (the prompt is typed trimmed), and editing is checked as adding is.
  assert.throws(() => R.add({ name: 'x', when: '@daily', card: 't', prompt: '  \n!rm -rf ~' }), /can't start with !/);
  const { slug } = R.add({ name: 'ok', when: '@daily', card: 't', prompt: '/brief' });
  assert.throws(() => R.update(slug, { prompt: '!x' }), /can't start with !/);
});

test('a broken file is listed with what is wrong', () => {
  fs.mkdirSync(R.DIR, { recursive: true });
  fs.writeFileSync(path.join(R.DIR, 'bad.md'), '---\nname: Bad\nwhen: every morning\ncard: t\n---\n/x\n');
  const bad = R.list().find((r) => r.slug === 'bad');
  assert.match(bad.error, /when: A schedule has five parts/);
  R.remove('bad');
});

test('the first pass after starting catches nothing up', async () => {
  const h = harness([]);
  const state = await R.tick(at('2026-12-13T07:00:30'), h.deps({ routines: {} }));
  assert.deepEqual(h.fired, []);
  assert.equal(state.checkedAt, at('2026-12-13T07:00:30'));
});

test('a due routine fires once', async () => {
  const h = harness([]);
  let state = { checkedAt: at('2026-12-13T06:59:50'), routines: {} };
  state = await R.tick(at('2026-12-13T07:00:10'), h.deps(state));
  state = await R.tick(at('2026-12-13T07:00:30'), h.deps(state));
  assert.deepEqual(h.fired, ['brief']);
  assert.equal(h.logged.length, 1);
  assert.equal(h.logged[0].word, 'ok');
});

test('a busy agent is waited for, then the run goes', async () => {
  const h = harness([{ word: 'busy', why: 'Its session is working' }, { word: 'ok', why: 'sent' }]);
  let state = { checkedAt: at('2026-12-13T06:59:50'), routines: {} };
  state = await R.tick(at('2026-12-13T07:00:10'), h.deps(state));
  assert.equal(h.logged.length, 0);
  assert.equal(state.routines.brief.pending.why, 'Its session is working');
  state = await R.tick(at('2026-12-13T07:05:00'), h.deps(state));
  assert.deepEqual(h.logged.map((r) => r.word), ['ok']);
  assert.equal(state.routines.brief.pending, undefined);
});

test('a run still busy after half an hour is skipped', async () => {
  const busy = { word: 'busy', why: 'Its session is working' };
  const h = harness([busy, busy]);
  let state = { checkedAt: at('2026-12-13T06:59:50'), routines: {} };
  state = await R.tick(at('2026-12-13T07:00:10'), h.deps(state));
  state = await R.tick(at('2026-12-13T07:31:00'), h.deps(state));
  assert.equal(h.logged[0].word, 'skipped');
  assert.match(h.logged[0].why, /working, and half an hour went by/);
});

test('a time passed while the server was down is recorded as missed', async () => {
  const h = harness([]);
  const state = { checkedAt: at('2026-12-13T06:00:00'), routines: {} };
  await R.tick(at('2026-12-13T08:00:00'), h.deps(state));
  assert.deepEqual(h.fired, []);
  assert.equal(h.logged[0].word, 'missed');
});

test('paused routines do nothing', async () => {
  const h = harness([]);
  const deps = { ...h.deps({ checkedAt: at('2026-12-13T06:59:50'), routines: {} }), routines: [routine({ paused: true })] };
  await R.tick(at('2026-12-13T07:00:10'), deps);
  assert.deepEqual(h.fired, []);
});

test('a due time already handled is not fired again, even when a later window still covers it', async () => {
  const h = harness([]);
  const state = { checkedAt: at('2026-12-13T06:59:50'), routines: { brief: { lastDue: at('2026-12-13T07:00') } } };
  await R.tick(at('2026-12-13T07:00:10'), h.deps(state));
  assert.deepEqual(h.fired, []);
});

test('a run still waiting when the next one comes is recorded as skipped, and the new one waits', async () => {
  const busy = { word: 'busy', why: 'Its session is working' };
  const h = harness([busy, busy]);
  const deps = (state) => ({ ...h.deps(state), routines: [routine({ when: '*/10 * * * *' })] });
  let state = { checkedAt: at('2026-12-13T06:59:50'), routines: {} };
  state = await R.tick(at('2026-12-13T07:00:10'), deps(state));
  state = await R.tick(at('2026-12-13T07:10:10'), deps(state));
  assert.deepEqual(h.logged.map((r) => [r.word, r.due]), [['skipped', new Date('2026-12-13T07:00').toISOString()]]);
  assert.match(h.logged[0].why, /until the next run came/);
  assert.equal(state.routines.brief.pending.due, at('2026-12-13T07:10'));
});

test('a waiting run the computer slept through is let go, not typed hours late', async () => {
  const h = harness([{ word: 'busy', why: 'Its session is working' }]);
  let state = { checkedAt: at('2026-12-13T06:59:50'), routines: {} };
  state = await R.tick(at('2026-12-13T07:00:10'), h.deps(state));
  state = await R.tick(at('2026-12-13T18:00:00'), h.deps(state));
  assert.deepEqual(h.fired, ['brief']); // only the first try, while it was busy
  assert.equal(h.logged[0].word, 'skipped');
  assert.match(h.logged[0].why, /half an hour went by/);
  assert.equal(state.routines.brief.pending, undefined);
});

test('broken routines never fire, and a deleted routine’s state is dropped', async () => {
  const h = harness([]);
  const deps = { ...h.deps({ checkedAt: at('2026-12-13T06:59:50'), routines: { gone: { lastDue: 1 } } }), routines: [{ ...routine(), error: 'when: bad' }] };
  const state = await R.tick(at('2026-12-13T07:00:10'), deps);
  assert.deepEqual(h.fired, []);
  assert.equal(state.routines.gone, undefined);
});

test('state and runs persist through the real files between passes', async () => {
  const fireOne = async () => ({ word: 'ok', why: 'sent' });
  const routines = [routine()];
  await R.tick(at('2026-12-13T06:59:50'), { routines, fireOne });
  await R.tick(at('2026-12-13T07:00:10'), { routines, fireOne });
  await R.tick(at('2026-12-13T07:00:30'), { routines, fireOne });
  const saved = JSON.parse(fs.readFileSync(path.join(R.DIR, '.state.json'), 'utf8'));
  assert.equal(saved.checkedAt, at('2026-12-13T07:00:30'));
  assert.deepEqual(R.runs().map((r) => [r.slug, r.word]), [['brief', 'ok']]);
});

test('trimming the run log keeps the newest runs', () => {
  fs.mkdirSync(R.DIR, { recursive: true });
  const lines = Array.from({ length: 1001 }, (_, i) => JSON.stringify({ slug: 'brief', n: i }));
  fs.writeFileSync(path.join(R.DIR, '.runs.jsonl'), `${lines.join('\n')}\n`);
  R.trimRuns();
  const left = R.runs();
  assert.equal(left.length, 500);
  assert.equal(left[0].n, 501);
  assert.equal(left.at(-1).n, 1000);
});

test('a lock left by a crashed writer is broken, and appends go on', () => {
  fs.mkdirSync(R.DIR, { recursive: true });
  const lock = path.join(R.DIR, '.runs.jsonl.lock');
  fs.writeFileSync(lock, 'dead-holder');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  fs.writeFileSync(path.join(R.DIR, '.runs.jsonl'), '{"slug":"a"}\n');
  R.trimRuns();
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readdirSync(R.DIR).filter((f) => f.includes('.lock')), []);
});

test('a live lock is waited for, then refused, and never removed by someone else', () => {
  fs.mkdirSync(R.DIR, { recursive: true });
  const lock = path.join(R.DIR, '.runs.jsonl.lock');
  fs.writeFileSync(lock, 'live-holder');
  const was = { ...R.LOCK_TIMING };
  Object.assign(R.LOCK_TIMING, { tries: 3, napMs: 1 });
  try {
    assert.throws(() => R.trimRuns(), /Couldn't lock/);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'live-holder');
  } finally {
    Object.assign(R.LOCK_TIMING, was);
    fs.rmSync(lock);
  }
});

test('run now refuses a broken routine and records a busy one as skipped', async () => {
  const logged = [];
  const log = (r) => logged.push(r);
  let fired = 0;
  const fireOne = async () => { fired++; return { word: 'busy', why: 'Its session is working' }; };
  await assert.rejects(R.runNow('brief', { routines: [{ ...routine(), error: 'there is no prompt' }], log, fireOne }), /can't run until its file is fixed/);
  assert.equal(fired, 0);
  const run = await R.runNow('brief', { routines: [routine()], log, fireOne });
  assert.deepEqual([run.word, run.manual], ['skipped', true]);
  assert.equal(logged.length, 1);
});

// A fake hc: `terminals` as hc ls prints them, filtered by `--label herdr.tab=<card>` as hc does.
function fakeHc(terminals) {
  const sent = [];
  const asked = [];
  const run = async (args) => {
    asked.push(args);
    if (args[0] === 'ls') {
      const label = args[args.indexOf('--label') + 1]?.replace(/^herdr\.tab=/, '');
      return { code: 0, stdout: JSON.stringify({ terminals: terminals.filter((t) => t.tab === label).map(({ tab, ...t }) => t) }) };
    }
    if (args[0] === 'send') { sent.push(args.slice(1)); return { code: 0, stdout: '' }; }
    return { code: 1, stdout: '' };
  };
  return { run, sent, asked };
}
const term = (address, tab, app, status = 'idle') => ({ address, tab, state: 'live', agent: app ?? 'zsh', ...(app && { status }) });

test('fire clears and types into the card’s agent', async () => {
  const hc = fakeHc([term('t3', 'other', 'claude-code'), term('t8', 'tab1', 'claude-code', 'done')]);
  const out = await R.fire(routine(), { run: hc.run, wait: async () => {} });
  assert.equal(out.word, 'ok');
  assert.deepEqual(hc.sent, [['t8', '--', '/clear'], ['t8', '--', '/brief']]);
  assert.ok(hc.asked.every((a) => a[0] !== 'ls' || a.includes('herdr.tab=tab1')), 'only the card’s own terminals are listed');
});

test('an agent in another card is never typed into', async () => {
  const hc = fakeHc([term('t3', 'other', 'claude-code'), term('t8', 'tab1', null)]);
  const out = await R.fire(routine(), { run: hc.run, wait: async () => {} });
  assert.match(out.why, /No assistant/);
  assert.deepEqual(hc.sent, []);
});

test('a prompt starting with "-" is typed, not read as hc options', async () => {
  const hc = fakeHc([term('t8', 'tab1', 'claude-code')]);
  await R.fire(routine({ prompt: '- review the open PRs', clear: false }), { run: hc.run, wait: async () => {} });
  assert.deepEqual(hc.sent, [['t8', '--', '- review the open PRs']]);
});

test('fire uses /new for Codex and skips clearing when asked', async () => {
  const hc = fakeHc([term('t8', 'tab1', 'codex')]);
  await R.fire(routine(), { run: hc.run, wait: async () => {} });
  assert.deepEqual(hc.sent[0], ['t8', '--', '/new']);
  const hc2 = fakeHc([term('t8', 'tab1', 'codex')]);
  await R.fire(routine({ clear: false }), { run: hc2.run, wait: async () => {} });
  assert.deepEqual(hc2.sent, [['t8', '--', '/brief']]);
});

test('fire waits for a busy agent and says why it can’t run', async () => {
  assert.equal((await R.fire(routine(), { run: fakeHc([term('t8', 'tab1', 'claude-code', 'working')]).run })).word, 'busy');
  assert.match((await R.fire(routine(), { run: fakeHc([term('t8', 'tab1', 'claude-code', 'blocked')]).run })).why, /waiting on you/);
  assert.match((await R.fire(routine(), { run: fakeHc([term('t8', 'tab1', null)]).run })).why, /No assistant/);
  assert.match((await R.fire(routine({ cardName: 'Nora' }), { run: fakeHc([]).run })).why, /Nora.*ended/);
});
