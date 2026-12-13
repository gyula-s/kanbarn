import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.KANBARN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-test-'));
const R = await import('../lib/routines.js');
const cron = await import('../lib/cron.js');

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
  assert.equal(state.routines.brief.terminal, 't8');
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
  assert.match(h.logged[0].why, /half an hour/);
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

// A fake hc: `terminals` as hc get prints them.
function fakeHc(terminals) {
  const sent = [];
  const run = async (args) => {
    if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: terminals.map((t) => ({ address: t.address, state: t.state, agent: t.status?.app ?? 'sh' })) }) };
    if (args[0] === 'get') { const t = terminals.find((x) => x.address === args[1]); return t ? { code: 0, stdout: JSON.stringify(t) } : { code: 1, stdout: '' }; }
    if (args[0] === 'send') { sent.push(args.slice(1)); return { code: 0, stdout: '' }; }
    return { code: 1, stdout: '' };
  };
  return { run, sent };
}
const term = (address, tab, app, state = 'idle') => ({ address, state: 'live', labels: { 'herdr.tab': tab }, status: app ? { app, state } : undefined });

test('fire clears and types into the card’s agent', async () => {
  const hc = fakeHc([term('t3', 'other', 'claude-code'), term('t8', 'tab1', 'claude-code', 'done')]);
  const out = await R.fire(routine(), { run: hc.run, wait: async () => {} });
  assert.equal(out.word, 'ok');
  assert.deepEqual(hc.sent, [['t8', '/clear'], ['t8', '/brief']]);
});

test('fire uses /new for Codex and skips clearing when asked', async () => {
  const hc = fakeHc([term('t8', 'tab1', 'codex')]);
  await R.fire(routine(), { run: hc.run, wait: async () => {} });
  assert.deepEqual(hc.sent[0], ['t8', '/new']);
  const hc2 = fakeHc([term('t8', 'tab1', 'codex')]);
  await R.fire(routine({ clear: false }), { run: hc2.run, wait: async () => {} });
  assert.deepEqual(hc2.sent, [['t8', '/brief']]);
});

test('fire waits for a busy agent and says why it can’t run', async () => {
  assert.equal((await R.fire(routine(), { run: fakeHc([term('t8', 'tab1', 'claude-code', 'working')]).run })).word, 'busy');
  assert.match((await R.fire(routine(), { run: fakeHc([term('t8', 'tab1', 'claude-code', 'blocked')]).run })).why, /waiting on you/);
  assert.match((await R.fire(routine(), { run: fakeHc([term('t8', 'tab1', null)]).run })).why, /No assistant/);
  assert.match((await R.fire(routine({ cardName: 'Nora' }), { run: fakeHc([]).run })).why, /Nora.*ended/);
});
