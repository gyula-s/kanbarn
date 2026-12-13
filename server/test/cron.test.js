import assert from 'node:assert/strict';
import test from 'node:test';
import { describe, lastBetween, matches, next, parse } from '../lib/cron.js';

const at = (s) => new Date(s); // local time, as cron reads it

test('parses ranges, steps, lists and names', () => {
  const s = parse('*/15 7-20/2 * jan,mar mon-fri');
  assert.deepEqual([...s.minute], [0, 15, 30, 45]);
  assert.deepEqual([...s.hour], [7, 9, 11, 13, 15, 17, 19]);
  assert.deepEqual([...s.month], [1, 3]);
  assert.deepEqual([...s.dow], [1, 2, 3, 4, 5]);
});

test('7 is Sunday, and shorthands expand', () => {
  assert.deepEqual([...parse('0 0 * * 7').dow], [0]);
  assert.equal(parse('@daily').parts.join(' '), '0 0 * * *');
});

test('refuses what is not a schedule, saying why', () => {
  assert.throws(() => parse('0 7 * *'), /five parts/);
  assert.throws(() => parse('60 7 * * *'), /minute/);
  assert.throws(() => parse('0 7 * * 5-1'), /backwards/);
  assert.throws(() => parse('0 7 * * fun'), /day of the week/);
});

test('a day matches on either the day of the month or the weekday when both are given', () => {
  const s = parse('0 9 1 * mon');
  assert.ok(matches(s, at('2026-12-01T09:00'))); // a Tuesday, the 1st
  assert.ok(matches(s, at('2026-12-07T09:00'))); // a Monday
  assert.ok(!matches(s, at('2026-12-08T09:00')));
});

test('next skips to the following matching times', () => {
  const s = parse('30 8 * * 1-5');
  const got = next(s, at('2026-12-11T09:00'), 2); // a Friday, after the run
  assert.deepEqual(got.map((d) => d.toString()), [at('2026-12-14T08:30').toString(), at('2026-12-15T08:30').toString()]);
});

test('lastBetween finds the latest due minute in a window', () => {
  const s = parse('0 7-20/2 * * *');
  assert.equal(lastBetween(s, at('2026-12-13T08:50'), at('2026-12-13T09:05')).toString(), at('2026-12-13T09:00').toString());
  assert.equal(lastBetween(s, at('2026-12-13T09:00'), at('2026-12-13T09:05')), null); // 09:00 itself is not after
});

test('describes common schedules in words', () => {
  assert.equal(describe(parse('0 7 * * *')), 'every day at 07:00');
  assert.equal(describe(parse('30 8 * * 1-5')), 'on weekdays at 08:30');
  assert.equal(describe(parse('0 7-20/2 * * *')), 'every 2 hours, 07:00 to 19:00, every day');
  assert.equal(describe(parse('0 * * * *')), 'every hour at :00, every day');
  assert.equal(describe(parse('*/10 * * * *')), 'every 10 minutes, every day');
  assert.equal(describe(parse('0 9 * * sat,sun')), 'at weekends at 09:00');
});
