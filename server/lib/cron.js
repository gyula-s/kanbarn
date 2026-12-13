// Five-field cron (minute hour day-of-month month day-of-week), read on this computer's clock: what a routine's
// `when` means, its next times, and the same in words. Ranges, steps, lists and names (mon, jan) work, as do @hourly,
// @daily, @weekly, @weekdays and @monthly. As in cron, a day matches when either the day of the month or the day of
// the week does, if both are given. On a daylight-saving change a time that doesn't exist that day (02:30 when the
// clocks go forward) doesn't run, and one that happens twice runs both times, as the clock shows it.

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], base: 1 },
  { name: 'day of the week', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], base: 0 },
];

const SHORTHANDS = {
  '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0',
  '@weekdays': '0 9 * * 1-5', '@monthly': '0 0 1 * *',
};

function value(text, f) {
  const lower = text.toLowerCase();
  const i = f.names?.indexOf(lower) ?? -1;
  const n = i >= 0 ? i + f.base : /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(n >= f.min && n <= f.max)) throw new Error(`"${text}" isn't a ${f.name} (${f.min}–${f.max})`);
  return n;
}

function field(text, f) {
  const out = new Set();
  for (const part of text.split(',')) {
    const m = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/i.exec(part);
    if (!m) throw new Error(`"${part}" isn't a ${f.name}`);
    const step = m[2] ? Number(m[2]) : 1;
    if (!(step >= 1)) throw new Error(`"/${m[2]}" isn't a step`);
    let lo = f.min;
    let hi = f.max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-');
      lo = value(a, f);
      hi = b === undefined ? (m[2] ? f.max : lo) : value(b, f);
      if (hi < lo) throw new Error(`"${m[1]}" runs backwards`);
    }
    for (let n = lo; n <= hi; n += step) out.add(n);
  }
  return out;
}

/** The schedule a cron line means, or an Error saying what's wrong with it. */
export function parse(expr) {
  const text = String(expr ?? '').trim();
  const parts = (SHORTHANDS[text.toLowerCase()] ?? text).split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new Error('A schedule has five parts: minute hour day month weekday (such as "0 7 * * 1-5")');
  const [minute, hour, dom, month, dow] = parts.map((p, i) => field(p, FIELDS[i]));
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return { text, parts, minute, hour, dom, month, dow, domAll: parts[2] === '*', dowAll: parts[4] === '*' };
}

function dayMatches(s, d) {
  const dom = s.dom.has(d.getDate());
  const dow = s.dow.has(d.getDay());
  if (s.domAll && s.dowAll) return true;
  if (s.domAll) return dow;
  if (s.dowAll) return dom;
  return dom || dow;
}

/** Whether the schedule fires in the minute `date` falls in. */
export function matches(s, date) {
  return s.minute.has(date.getMinutes()) && s.hour.has(date.getHours()) && s.month.has(date.getMonth() + 1) && dayMatches(s, date);
}

/** The next `count` times it fires after `from` (a Date or ms), within about four years. */
export function next(s, from, count = 1) {
  const out = [];
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const stop = d.getTime() + 4 * 366 * 86_400_000;
  while (out.length < count && d.getTime() < stop) {
    if (!s.month.has(d.getMonth() + 1) || !dayMatches(s, d)) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!s.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (s.minute.has(d.getMinutes())) out.push(new Date(d));
    d.setTime(d.getTime() + 60_000);
  }
  return out;
}

/** The latest time it fired after `after` and at or before `upTo` (Dates or ms), or null. */
export function lastBetween(s, after, upTo) {
  const end = new Date(upTo).getTime();
  const stop = new Date(after).getTime();
  // Routines look back minutes, not months: a plain walk is quick enough. It steps in real minutes, not on the
  // clock's face, so a daylight-saving change can neither skip a minute nor land after `upTo`.
  let t = end - (end % 60_000);
  for (let i = 0; i < 7 * 24 * 60 && t > stop; i++, t -= 60_000) {
    const d = new Date(t);
    if (matches(s, d)) return d;
  }
  return null;
}

const pad = (n) => String(n).padStart(2, '0');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const sorted = (set) => [...set].sort((a, b) => a - b);
const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

function days(s) {
  const dow = sorted(s.dow);
  const weekdays = dow.join() === '1,2,3,4,5';
  const onDow = s.dowAll ? null : weekdays ? 'on weekdays' : dow.join() === '0,6' ? 'at weekends' : `on ${list(dow.map((d) => DAYS[d]))}`;
  const onDom = s.domAll ? null : `on day ${list(sorted(s.dom).map(String))} of the month`;
  const when = [onDom, onDow].filter(Boolean).join(' and ') || 'every day';
  const months = s.parts[3] === '*' ? '' : ` in ${list(sorted(s.month).map((m) => MONTHS[m - 1]))}`;
  return `${when}${months}`;
}

// "every 2 hours" for 0-23/2, else null.
function stepOf(set, field) {
  const v = sorted(set);
  if (v.length < 3) return null;
  const step = v[1] - v[0];
  return v.every((x, i) => i === 0 || x - v[i - 1] === step) ? { from: v[0], to: v.at(-1), step, all: v[0] === 0 && field.max - v.at(-1) < step } : null;
}

/** The schedule in words: "every day at 07:00", "on weekdays at 08:30 and 17:00", "every 2 hours, 07:00 to 19:00". */
export function describe(s) {
  const mins = sorted(s.minute);
  const hours = sorted(s.hour);
  const d = days(s);
  if (mins.length === 60 && hours.length === 24) return `every minute, ${d}`;
  if (mins.length === 1 && hours.length === 24) return `every hour at :${pad(mins[0])}, ${d}`;
  if (mins.length === 1 && hours.length <= 4) return `${d} at ${list(hours.map((h) => `${pad(h)}:${pad(mins[0])}`))}`;
  const hs = stepOf(s.hour, FIELDS[1]);
  if (mins.length === 1 && hs) {
    const span = hs.all && hs.from === 0 ? '' : `, ${pad(hs.from)}:${pad(mins[0])} to ${pad(hs.to)}:${pad(mins[0])}`;
    return `every ${hs.step === 1 ? 'hour' : `${hs.step} hours`}${span}, ${d}`;
  }
  const ms = stepOf(s.minute, FIELDS[0]);
  if (ms?.all && hours.length === 24) return `every ${ms.step} minutes, ${d}`;
  return `${s.parts.join(' ')} (${d})`;
}
