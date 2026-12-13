// Daylight saving, on a clock that changes: New York springs forward on 8 March 2026 (02:00 → 03:00) and falls back
// on 1 November 2026 (02:00 → 01:00). Its own file, since node --test runs each file in its own process.
process.env.TZ = 'America/New_York';
const { default: assert } = await import('node:assert/strict');
const { default: test } = await import('node:test');
const { lastBetween, next, parse } = await import('../lib/cron.js');

const at = (s) => new Date(s); // local, New York

test('the zone is in force', () => {
  assert.equal(at('2026-03-08T12:00').getTimezoneOffset(), 240);
});

test('looking back across the spring change never lands after now', () => {
  const s = parse('30 3 * * *');
  const got = lastBetween(s, at('2026-03-08T01:59:50'), at('2026-03-08T03:00:10'));
  assert.equal(got, null); // 03:30 is still to come
});

test('looking back across the spring change finds the time before it', () => {
  const got = lastBetween(parse('30 1 * * *'), at('2026-03-08T00:00'), at('2026-03-08T04:00'));
  assert.equal(got?.getTime(), at('2026-03-08T01:30').getTime());
});

test('a time that doesn’t exist that day is skipped, and the next day keeps it', () => {
  const got = next(parse('30 2 * * *'), at('2026-03-07T12:00'), 2);
  assert.deepEqual(got.map((d) => d.getTime()), [at('2026-03-09T02:30').getTime(), at('2026-03-10T02:30').getTime()]);
});

test('a time that happens twice in the fall is found both times', () => {
  const s = parse('30 1 * * *');
  const first = lastBetween(s, at('2026-11-01T00:00'), new Date(at('2026-11-01T01:45').getTime())); // 01:30 EDT
  const second = lastBetween(s, first, new Date(first.getTime() + 75 * 60_000)); // an hour later on the clock: 01:30 EST
  assert.ok(first && second);
  assert.equal(second.getTime() - first.getTime(), 3_600_000);
});

test('the hour that happens twice in the fall runs twice', () => {
  const got = next(parse('30 1 * * *'), at('2026-10-31T12:00'), 3);
  assert.equal(got[1].getTime() - got[0].getTime(), 3_600_000); // 01:30 EDT, then 01:30 EST
  assert.equal(got[2].getTime(), at('2026-11-02T01:30').getTime());
});
