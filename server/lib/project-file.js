// A project's settings file, .kanbarn.yml at the root of its checkout: reading it, with a line number for anything
// wrong, and changing one setting in it. People comment and lay this file out themselves, so a change rewrites only the
// text of that setting, then reads the result back: if anything else came out different, nothing is saved.
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';

export const FILE_NAME = '.kanbarn.yml';
export const CARD_KEYS = ['github', 'pr', 'review', 'vscode', 'your_turn', 'quiet']; // what a card can show: buttons, then what its agent is up to
const RUN_KEYS = ['enabled', 'command', 'links'];
const ACTION_KEYS = ['command', 'confirm', 'sandbox'];
const MAX_COMMAND = 2000;
const MAX_LINKS = 20;
const MAX_ACTIONS = 20;
const MAX_CONFIRM = 300;
const MAX_WARNINGS = 10;
// Control characters, and the invisible or direction-changing ones that make a command read as something it isn't.
const HIDDEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// In a command also the blank ones and odd spaces; a name may have them, since emoji are made with some.
const BLANK = /[\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;

// What joins two emoji into one, such as a woman and a laptop.
const JOINER = /(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})/gu;

const HEADER = `# Kanbarn: what this project's cards show and do. Commit it, and every checkout that has it gets the same.
# Every section is optional. Change it here, or with the Project button on an open session in Kanbarn.
`;
const RUN_NOTE = `
# The dev server: gives the card Start and Stop, and a button for each link.
# Links on localhost light up while it runs. With enabled: false it's all hidden, and these settings are kept.
`;
const CARD_NOTE = `
# What this project's cards show. These win over Herdr's Settings > Look; one left out follows it.
`;

const ACTIONS_NOTE = `
# Commands: a button each, for one that finishes, such as the tests or a release. With confirm: it asks that first, every
# time. With sandbox: false it's only on this computer.
`;

const scalar = (v) => YAML.stringify(v, { lineWidth: 0 }).trimEnd();

// A map from a list of [name, value], in that order: an object puts names that are numbers first.
function ordered(pairs) {
  const doc = new YAML.Document(new YAML.YAMLMap());
  for (const [k, v] of pairs) doc.contents.items.push(doc.createPair(k, v));
  return doc.contents;
}

function open(text) {
  const lines = new YAML.LineCounter();
  const doc = YAML.parseDocument(text, { lineCounter: lines });
  return { doc, lineOf: (node) => (node?.range ? lines.linePos(node.range[0]).line : null) };
}

// A key as it can be shown: it's the repo's text, so no control characters and not too much of it.
function shown(key) {
  const text = String(key?.value ?? key).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

// The parser's own words, but for the mistake a command makes easily: an unquoted `echo "Error: x"`.
const TOO_DEEP = 'This has too many levels in it to read';
function plainer(e) {
  if (/call stack/i.test(e.message)) return TOO_DEEP;
  if (/Nested mappings are not allowed/.test(e.message)) return 'Put quotes around a value that has a colon and a space in it, and each setting on a line of its own';
  if (e.code === 'MULTIPLE_DOCS') return 'This should be one file of settings: take out the line with only ---';
  return e.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
}

// Where a mistake is. A quote that's never closed is noticed at the end of the file, but it's where it opens that counts.
function lineOfError(e, doc, text, lineOf) {
  let opened = null;
  if (e.code === 'MISSING_CHAR' && /quote/.test(e.message)) {
    YAML.visit(doc, { Scalar(_key, n) {
      const quote = { QUOTE_DOUBLE: '"', QUOTE_SINGLE: "'" }[n.type];
      if (quote && (n.range[1] - n.range[0] < 2 || text[n.range[1] - 1] !== quote)) opened ??= n;
    } });
  }
  return (opened && lineOf(opened)) ?? e.linePos?.[0]?.line ?? null;
}

/** What's wrong with a command, or null. */
export function commandProblem(v, such = 'npm run dev') {
  if (typeof v !== 'string' || !v.trim()) return `command needs the command that starts it, such as ${such}`;
  if (v.length > MAX_COMMAND) return `command is longer than ${MAX_COMMAND} characters: put it in a script`;
  if (HIDDEN.test(v) || BLANK.test(v)) return 'command has hidden characters in it';
  return null;
}

/** What's wrong with an action ({name, command, confirm, sandbox}), or null. */
export function actionProblem({ name, command, confirm = null, sandbox = true }) {
  if (!String(name).trim()) return 'a command needs a name for its button';
  if (String(name).length > 40 || HIDDEN.test(String(name).replace(JOINER, ''))) return 'a name is too long, or has hidden characters';
  if (String(name).trim().startsWith('-')) return "a name can't start with a -"; // it would read as an option of `kanbarn project run`
  const problem = commandProblem(command, 'npm test');
  if (problem) return `${name}: ${problem}`;
  if (confirm !== null && (typeof confirm !== 'string' || !confirm.trim())) return `${name}: confirm is the text to ask with, such as Uploads it to the store`;
  if (confirm !== null && (confirm.length > MAX_CONFIRM || HIDDEN.test(confirm.replace(JOINER, '')))) return `${name}: confirm is too long, or has hidden characters`;
  if (typeof sandbox !== 'boolean') return `${name}: sandbox is true or false`;
  return null;
}

/** What's wrong with a link, or null. Only web addresses: anything else would open a file or another program. */
export function linkProblem(name, url) {
  if (!String(name).trim()) return 'a link needs a name';
  if (String(name).length > 40 || HIDDEN.test(String(name).replace(JOINER, ''))) return 'a link name is too long, or has hidden characters';
  let u = null;
  try { u = new URL(String(url)); } catch { /* said below */ }
  if (!u || !['http:', 'https:'].includes(u.protocol)) return `${name} needs an address that starts with http:// or https://`;
  return null;
}

/**
 * The file's text as {error, warnings, run, actions, card}. `error` is for a file that can't be read at all; a section with something
 * wrong has its own `error` and the rest still works. Each is {line, message}.
 */
export function parse(text) {
  const out = { error: null, warnings: [], run: null, actions: null, card: null };
  try { return readAll(text, out); } catch (e) {
    if (e instanceof RangeError) return { ...out, error: { line: null, message: TOO_DEEP } };
    throw e;
  }
}

function readAll(text, out) {
  const { doc, lineOf } = open(text);
  if (doc.errors.length) {
    const e = doc.errors[0];
    return { ...out, error: { line: lineOfError(e, doc, text, lineOf), message: plainer(e) } };
  }
  if (doc.contents === null || (YAML.isScalar(doc.contents) && doc.contents.value === null)) return out;
  if (!YAML.isMap(doc.contents)) return { ...out, error: { line: lineOf(doc.contents), message: 'This should be sections, such as run:' } };
  // In one pass: looking each one up from the start of the document makes a file full of them take forever.
  let lost = null;
  const anchors = new Set();
  YAML.visit(doc, (_key, node) => {
    if (YAML.isAlias(node) && !anchors.has(node.source)) { lost = node; return YAML.visit.BREAK; }
    if (node?.anchor) anchors.add(node.anchor);
    return undefined;
  });
  if (lost) return { ...out, error: { line: lineOf(lost), message: `*${shown(lost.source)} stands for something this file doesn't have before it` } };
  for (const { key } of doc.contents.items) {
    if (!Object.hasOwn(SECTIONS, String(key?.value))) out.warnings.push({ line: lineOf(key), message: `${shown(key)} isn't a section Kanbarn knows` });
  }
  for (const [name, read] of Object.entries(SECTIONS)) {
    const pair = pairOf(doc.contents, name);
    if (pair) out[name] = read(doc, pair, lineOf, out.warnings);
  }
  const more = out.warnings.length - MAX_WARNINGS;
  if (more > 0) out.warnings.splice(MAX_WARNINGS, more, { line: null, message: `and ${more} more like these` });
  return out;
}

// Compared as text: a key such as 3000 or true isn't text to YAML.
const pairOf = (map, key) => map.items.find((p) => String(p.key?.value) === key) ?? null;
const resolve = (doc, node) => (YAML.isAlias(node) ? node.resolve(doc) : node);

// What the cards show: each true, false, or null where the file leaves it to Herdr's settings.
function readCard(doc, pair, lineOf, warnings) {
  const card = { ...Object.fromEntries(CARD_KEYS.map((k) => [k, null])), error: null };
  const map = resolve(doc, pair.value);
  if (map === null || (YAML.isScalar(map) && map.value === null)) return card;
  if (!YAML.isMap(map)) return { ...card, error: { line: lineOf(pair.key), message: 'card: needs settings under it, such as vscode: false' } };
  for (const { key, value } of map.items) {
    if (!CARD_KEYS.includes(key?.value)) { warnings.push({ line: lineOf(key), message: `${shown(key)} isn't a setting of card (it has ${CARD_KEYS.join(', ')})` }); continue; }
    const v = resolve(doc, value)?.value;
    if (typeof v === 'boolean') card[key.value] = v;
    else card.error ??= { line: lineOf(key), message: `card: ${key.value} is true or false` };
  }
  return card;
}

function readRun(doc, pair, lineOf, warnings) {
  const run = { on: true, command: null, links: [], error: null };
  const bad = (node, message) => { run.error ??= { line: lineOf(node) ?? lineOf(pair.key), message: `run: ${message}` }; };
  const map = resolve(doc, pair.value);
  if (!YAML.isMap(map)) { bad(pair.key, 'needs a command or links under it'); return run; }
  for (const { key } of map.items) {
    if (!RUN_KEYS.includes(key?.value)) warnings.push({ line: lineOf(key), message: `${shown(key)} isn't a setting of run (it has ${RUN_KEYS.join(', ')})` });
  }
  const enabled = pairOf(map, 'enabled');
  if (enabled) {
    const v = resolve(doc, enabled.value)?.value;
    if (typeof v === 'boolean') run.on = v;
    else bad(enabled.key, 'enabled is true or false');
  }
  const command = pairOf(map, 'command');
  if (command) {
    const v = resolve(doc, command.value)?.value;
    const problem = commandProblem(v);
    if (problem) bad(command.key, problem);
    else run.command = v.trim();
  }
  const links = pairOf(map, 'links');
  if (links) {
    const l = resolve(doc, links.value);
    if (l === null || (YAML.isScalar(l) && l.value === null)) { /* none, perhaps only comments */ }
    else if (!YAML.isMap(l)) bad(links.key, 'links is a list of names and addresses, such as Web: http://localhost:5173');
    else if (l.items.length > MAX_LINKS) bad(links.key, `has more than ${MAX_LINKS} links`);
    else {
      for (const { key, value } of l.items) {
        const name = String(key?.value ?? '');
        const url = resolve(doc, value)?.value;
        const problem = linkProblem(name, url);
        if (problem) bad(key, problem);
        else if (run.links.some((x) => x.name === name)) bad(key, `has two links called ${name}`);
        else run.links.push({ name, url: url.trim() }); // as written, so saving the form leaves it be
      }
    }
  }
  if (!run.error && !run.command && !run.links.length) bad(pair.key, 'needs a command or links under it');
  return run;
}

// The commands with a button: {list, error}. One with a mistake in it is left out, and the rest still work.
function readActions(doc, pair, lineOf, warnings) {
  const actions = { list: [], error: null };
  const bad = (node, message) => { actions.error ??= { line: lineOf(node) ?? lineOf(pair.key), message: `actions: ${message}` }; };
  const map = resolve(doc, pair.value);
  if (map === null || (YAML.isScalar(map) && map.value === null)) return actions;
  if (!YAML.isMap(map)) { bad(pair.key, 'needs names under it, each with a command'); return actions; }
  if (map.items.length > MAX_ACTIONS) { bad(pair.key, `has more than ${MAX_ACTIONS} commands`); return actions; }
  for (const { key, value } of map.items) {
    const name = String(key?.value ?? '');
    const of = resolve(doc, value);
    if (!YAML.isMap(of)) { bad(key, `${shown(key)} needs a command: under it`); continue; }
    const a = { name, command: null, confirm: null, sandbox: true };
    for (const item of of.items) {
      if (!ACTION_KEYS.includes(item.key?.value)) warnings.push({ line: lineOf(item.key), message: `${shown(item.key)} isn't a setting of a command (it has ${ACTION_KEYS.join(', ')})` });
      else a[item.key.value] = resolve(doc, item.value)?.value ?? undefined; // written with nothing after it
    }
    if (of.items.some((i) => i.key?.value === 'confirm') && a.confirm === undefined) a.confirm = '';
    if (a.sandbox === undefined) a.sandbox = '';
    const problem = actionProblem(a);
    const at = /: (confirm|sandbox|command) /.exec(problem ?? '')?.[1];
    if (problem) bad((at && pairOf(of, at)?.key) || key, problem);
    else if (actions.list.some((x) => x.name === name.trim())) bad(key, `has two commands called ${name.trim()}`);
    else actions.list.push({ name: name.trim(), command: a.command.trim(), confirm: a.confirm?.trim() ?? null, sandbox: a.sandbox });
  }
  return actions;
}

const SECTIONS = { run: readRun, actions: readActions, card: readCard };

// ---- changing it ------------------------------------------------------------------------------------------------

const BY_HAND = "Kanbarn can't make that change without disturbing the rest of the file: change it by hand";
const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
const nextLine = (text, at) => { const i = text.indexOf('\n', at); return i < 0 ? text.length : i + 1; };
const splice = (text, from, to, put) => text.slice(0, from) + put + text.slice(to);
// The end of a pair's own text; a block scalar's already includes its line break.
const endOf = (pair) => pair.value?.range?.[1] ?? pair.key.range[1];

// Adds whole lines at `at`, which is a line's start or the end of a file without a last line break.
function insertLines(text, at, body) {
  const eol = eolOf(text);
  const before = at > 0 && text[at - 1] !== '\n' ? eol : '';
  return splice(text, at, at, before + body.replaceAll('\n', eol));
}

const mapAt = (doc, path) => path.reduce((node, key) => (YAML.isMap(node) ? pairOf(node, key)?.value : null), doc.contents);

// Each change takes and returns the whole text, and reads it again, since the one before moved everything after it.
function put(text, path, key, value, { first = false } = {}) {
  const { doc } = open(text);
  const parent = path.length ? pairAt(doc, path) : null;
  const map = path.length ? parent?.value : doc.contents;
  const under = parent && nextLine(text, parent.key.range[1]); // the line after the one that names the section
  // There, but with nothing in it (or only comments): the lines go in under its name.
  if (parent && isEmpty(text, map)) {
    const indent = text.slice(lineStart(text, parent.key.range[0]), parent.key.range[0]);
    if (!/^ *$/.test(indent)) throw new Error(BY_HAND);
    return insertLines(text, under, `${indented(`${indent}  `, { [key]: value })}\n`);
  }
  if (!YAML.isMap(map)) throw new Error(BY_HAND);
  const pair = pairOf(map, key);
  if (map.flow) {
    if (pair) pair.value = doc.createNode(value);
    else map.items.push(doc.createPair(key, value));
    return rewrite(text, map);
  }
  if (pair) {
    if (isEmpty(text, pair.value)) {
      const gap = /^[ \t]*:/.exec(text.slice(pair.key.range[1]));
      if (!gap) throw new Error(BY_HAND);
      const at = pair.key.range[1] + gap[0].length;
      return splice(text, at, at, ` ${scalar(value)}`);
    }
    if (!YAML.isScalar(pair.value)) throw new Error(BY_HAND);
    const [from, to] = pair.value.range;
    // One written over several lines, unless it's read as several too, or has a comment where it starts.
    const block = String(pair.value.type).startsWith('BLOCK');
    if (block && (pair.value.value.trim().includes('\n') || text.slice(from, nextLine(text, from)).includes('#'))) throw new Error(BY_HAND);
    return splice(text, from, to, scalar(value) + (block && text[to - 1] === '\n' ? eolOf(text) : ''));
  }
  const start = map.range[0];
  const indent = text.slice(lineStart(text, start), start);
  if (!/^ *$/.test(indent)) throw new Error(BY_HAND);
  const body = `${indented(indent, { [key]: value })}\n`;
  // Above any comment, which is about the setting that comes after it.
  if (first) return insertLines(text, under ?? lineStart(text, start), body);
  return insertLines(text, pastComments(text, afterPair(text, map.items.at(-1)), indent.length), body);
}

// The start of the line after a setting.
function afterPair(text, pair) {
  const end = endOf(pair);
  return end > 0 && text[end - 1] === '\n' ? end : nextLine(text, end);
}

// Past the comments after a setting that are indented deeper than `indent`: they belong in it, such as a link that's
// commented out.
function pastComments(text, from, indent) {
  let past = from;
  for (let at = from; at < text.length;) {
    const next = nextLine(text, at);
    const line = text.slice(at, next);
    const comment = /^( *)#/.exec(line);
    if (comment && comment[1].length > indent) past = next;
    else if (line.trim()) break;
    at = next;
  }
  return past;
}

const pairAt = (doc, path) => {
  const map = mapAt(doc, path.slice(0, -1));
  return YAML.isMap(map) ? pairOf(map, path.at(-1)) : null;
};
// No value written at all, which isn't the same as `null` or `~`.
const isEmpty = (text, node) => !node || (YAML.isScalar(node) && node.value === null && !node.anchor && !node.tag && node.range[0] === node.range[1]);
const indented = (indent, v) => indent + scalar(v).replaceAll('\n', `\n${indent}`);

// A { } is written again as a whole, so only one on a single line: over several it may have comments, and a layout.
function rewrite(text, map) {
  if (text.slice(map.range[0], map.range[1]).includes('\n')) throw new Error(BY_HAND);
  map.comment = map.commentBefore = null; // those are outside it, and stay
  const doc = new YAML.Document();
  doc.contents = map;
  try { return splice(text, map.range[0], map.range[1], doc.toString({ collectionStyle: 'flow', lineWidth: 0 }).trimEnd()); } catch { throw new Error(BY_HAND); }
}

function drop(text, path, key) {
  const { doc } = open(text);
  const map = mapAt(doc, path);
  const pair = YAML.isMap(map) ? pairOf(map, key) : null;
  if (!pair) return text;
  if (map.flow) {
    map.items.splice(map.items.indexOf(pair), 1);
    return rewrite(text, map);
  }
  return splice(text, lineStart(text, pair.key.range[0]), afterPair(text, pair), '');
}

function rename(text, path, from, to) {
  const { doc } = open(text);
  const map = mapAt(doc, path);
  const pair = pairOf(map, from);
  if (map.flow) { pair.key = doc.createNode(to); return rewrite(text, map); }
  return splice(text, pair.key.range[0], pair.key.range[1], scalar({ [to]: 0 }).replace(/: 0$/, ''));
}

// Adds a link after the one called `after`, or first of all.
function insertLink(text, after, name, url) {
  const { doc } = open(text);
  const links = pairAt(doc, ['run', 'links']);
  const map = links.value;
  const at = after === null ? 0 : map.items.indexOf(pairOf(map, after)) + 1;
  if (map.flow) { map.items.splice(at, 0, doc.createPair(name, url)); return rewrite(text, map); }
  const indent = text.slice(lineStart(text, map.range[0]), map.range[0]);
  if (!/^ *$/.test(indent)) throw new Error(BY_HAND);
  return insertLines(text, at ? afterPair(text, map.items[at - 1]) : nextLine(text, links.key.range[1]), `${indented(indent, { [name]: url })}\n`);
}

// Which old link each new one is: the same name, or between two of those the same address, or else the one in its place.
// So a changed link keeps its line and the comment above it. Both are [[name, url]]; gives [[new, old or null]].
function matchLinks(was, want) {
  const by = [(a, b) => a[0] === b[0], (a, b) => a[1] === b[1], () => true];
  const match = (a, b, level) => {
    if (!b.length || !a.length || level === by.length) return b.map((x) => [x, null]);
    const out = [];
    let i = 0, j = 0;
    for (let k = 0; k < b.length; k++) {
      const n = a.findIndex((x, at) => at >= i && by[level](x, b[k]));
      if (n < 0) continue;
      out.push(...match(a.slice(i, n), b.slice(j, k), level + 1), [b[k], a[n]]);
      i = n + 1; j = k + 1;
    }
    return [...out, ...match(a.slice(i), b.slice(j), level + 1)];
  };
  return match(was, want, 0);
}

// Comments on lines of their own in a setting that holds others, or just after it and meant for it.
function hasNotes(text, pair) {
  const indent = pair.key.range[0] - lineStart(text, pair.key.range[0]);
  return text.slice(nextLine(text, pair.key.range[1]), pastComments(text, afterPair(text, pair), indent)).split('\n').some((l) => /^\s*#/.test(l));
}

// The file as plain values. The library gives up on an alias whose anchor went, and on very many of them.
function data(text) {
  try { return open(text).doc.toJS() ?? {}; } catch { throw new Error(BY_HAND); }
}

// Reads the changed text back: it has to say exactly what was asked for, and nothing else may have moved.
function checked(before, after, change) {
  const want = unshared(data(before));
  change(want);
  const now = parse(after);
  if (now.error || !isDeepStrictEqual(unshared(data(after)), want)) throw new Error(BY_HAND);
  // A mistake that was there already, perhaps in another section, doesn't stop this change.
  const old = parse(before);
  for (const name of Object.keys(SECTIONS)) {
    const problem = now[name]?.error;
    if (problem && problem.message !== old[name]?.error?.message) throw new Error(problem.message);
  }
  return after;
}

// What an alias stands for is one object in two places; changing it here must not change it there.
function unshared(v, inside = []) {
  if (!v || typeof v !== 'object') return v;
  if (inside.includes(v)) throw new Error(BY_HAND); // it holds itself
  const below = (x) => unshared(x, [...inside, v]);
  return Array.isArray(v) ? v.map(below) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, below(x)]));
}

function refuseBroken(text) {
  const { error } = parse(text);
  if (error) throw new Error(`${FILE_NAME} line ${error.line}: ${error.message}. Fix that first`);
}

/** Turns a section on or off; its other settings stay. */
export function setEnabled(text, section, on) {
  if (section !== 'run') throw new Error(`No section called ${section}`);
  refuseBroken(text);
  if (!parse(text)[section]) throw new Error(`${FILE_NAME} has no ${section} section yet`);
  return checked(text, put(text, [section], 'enabled', on, { first: true }), (v) => { v[section] = { ...v[section], enabled: on }; });
}

/** Sets the dev server's command and links ([{name, url}]), making the section, or the file, when there's none. */
export function setRun(text, { command = '', links = [] }) {
  const cmd = String(command).trim();
  const problem = (cmd && commandProblem(cmd)) || (!cmd && !links.length && 'Give it a command, a link, or both')
    || links.map((l) => linkProblem(l.name, l.url)).find(Boolean);
  if (problem) throw new Error(problem);
  const list = links.map((l) => [l.name.trim(), l.url.trim()]);
  const want = Object.fromEntries(list);
  if (Object.keys(want).length !== links.length) throw new Error('Two links have the same name');
  const run = { ...(cmd && { command: cmd }), ...(links.length && { links: want }) };
  refuseBroken(text);

  const { doc } = open(text);
  const has = YAML.isMap(doc.contents) && pairOf(doc.contents, 'run');
  if (!has) {
    const section = `${RUN_NOTE}${scalar({ run: ordered([...(cmd ? [['command', cmd]] : []), ...(list.length ? [['links', ordered(list)]] : [])]) })}\n`;
    const after = text.trim() ? insertLines(text, text.length, section) : HEADER + section;
    return checked(text, after, (v) => { v.run = run; });
  }
  if (!isEmpty(text, has.value) && !YAML.isMap(has.value)) throw new Error(BY_HAND);
  const was = data(text).run ?? {};
  const before = parse(text).run;
  let out = text;
  // Everything is added before anything is dropped, so the section, or its links, never goes empty on the way.
  if (cmd && String(was.command ?? '').trim() !== cmd) out = put(out, ['run'], 'command', cmd);
  const at = pairAt(doc, ['run', 'links']);
  let keeps = false; // a links: with nothing but comments left in it
  if (list.length && YAML.isMap(at?.value)) {
    const had = at.value.items.map((p) => [String(p.key?.value), was.links[String(p.key?.value)]]);
    const matched = matchLinks(had, list);
    const gone = had.filter((h) => !matched.some(([, old]) => old === h)).map(([name]) => name);
    // One that only moves, or whose name another gets, makes way first; the comments around it can't follow.
    const moved = gone.filter((name) => Object.hasOwn(want, name));
    const noted = (name) => { const p = pairOf(at.value, name); return !at.value.flow && text.slice(endOf(p), afterPair(text, p)).includes('#'); };
    if (moved.length && (hasNotes(text, at) || moved.some(noted))) throw new Error(BY_HAND);
    for (const name of moved) out = drop(out, ['run', 'links'], name);
    for (const [[name, url], old] of matched) {
      if (!old) continue;
      if (old[0] !== name) out = rename(out, ['run', 'links'], old[0], name);
      if (old[1] !== url) out = put(out, ['run', 'links'], name, url);
    }
    matched.forEach(([[name, url], old], i) => { if (!old) out = insertLink(out, i ? matched[i - 1][0][0] : null, name, url); });
    for (const name of gone.filter((g) => !moved.includes(g))) out = drop(out, ['run', 'links'], name);
  } else if (list.length && at) {
    for (const [name, url] of list) out = put(out, ['run', 'links'], name, url);
  } else if (list.length) out = put(out, ['run'], 'links', ordered(list));
  else if (at && !at.value?.flow && hasNotes(text, at)) {
    keeps = true;
    for (const { name } of before.links) out = drop(out, ['run', 'links'], name);
  } else if (at?.value?.flow && /\n\s*#/.test(text.slice(...at.value.range))) throw new Error(BY_HAND);
  else out = drop(out, ['run'], 'links');
  if (!cmd) out = drop(out, ['run'], 'command');
  const got = parse(out).run?.links.map((l) => [l.name, l.url]);
  if (!isDeepStrictEqual(got, list)) throw new Error(BY_HAND);
  return checked(text, out, (v) => {
    v.run ??= {};
    delete v.run.command;
    delete v.run.links;
    // A command only spaced differently was left alone.
    if (keeps) v.run.links = null;
    Object.assign(v.run, run, cmd && String(was.command ?? '').trim() === cmd ? { command: was.command } : {});
  });
}

/** Sets what the cards show: true, false, or null to leave it to Herdr's settings again. */
export function setCard(text, key, value) {
  if (!CARD_KEYS.includes(key) || ![true, false, null].includes(value)) throw new Error(`A card has ${CARD_KEYS.join(', ')}: on, off or default`);
  refuseBroken(text);
  const { doc } = open(text);
  const pair = YAML.isMap(doc.contents) ? pairOf(doc.contents, 'card') : null;
  const was = data(text).card ?? null;
  if (value === null) {
    if (!was || !Object.hasOwn(was, key)) return text;
    const from = lineStart(text, pair.key.range[0]);
    const ours = text.slice(from, afterPair(text, pair));
    // Somebody's comments in the section stay, and the section with them.
    const noted = ours.split('\n').some((l) => l.includes('#') && !new RegExp(`^\\s*["']?${key}["']?\\s*:`).test(l));
    const rest = Object.keys(was).length > 1;
    if (rest || noted) return checked(text, drop(text, ['card'], key), (v) => { if (rest || pair.value.flow) delete v.card[key]; else v.card = null; });
    // The section goes with its last setting, and so does the comment Kanbarn gave it.
    const out = drop(text, [], 'card').replace(CARD_NOTE.replaceAll('\n', eolOf(text)), '');
    return checked(text, out, (v) => { delete v.card; });
  }
  if (pair) return checked(text, put(text, ['card'], key, value), (v) => { v.card = { ...v.card, [key]: value }; });
  const section = `${CARD_NOTE}${scalar({ card: { [key]: value } })}\n`;
  return checked(text, text.trim() ? insertLines(text, text.length, section) : HEADER + section, (v) => { v.card = { [key]: value }; });
}

// An action as it's written: only what isn't left out.
const written = ({ command, confirm, sandbox }) => ({ command, ...(confirm !== null && { confirm }), ...(sandbox === false && { sandbox }) });
const keyed = (map, name) => map.items.find((p) => String(p.key?.value ?? '').trim() === name) ?? null;

/** Adds a command, or changes the one called `was`: {name, command, confirm: text or null, sandbox}. */
export function setAction(text, was, { name = '', command = '', confirm = null, sandbox = true }) {
  const want = { name: String(name).trim(), command: String(command).trim(), confirm: String(confirm ?? '').trim() || null, sandbox };
  const problem = actionProblem(want);
  if (problem) throw new Error(problem);
  refuseBroken(text);
  const now = parse(text).actions;
  if (want.name !== was && now?.list.some((a) => a.name === want.name)) throw new Error(`There's a command called ${want.name} already`);
  const { doc } = open(text);
  const pair = YAML.isMap(doc.contents) ? pairOf(doc.contents, 'actions') : null;
  if (was === null) {
    const put1 = (v) => { v.actions = { ...v.actions, [want.name]: written(want) }; };
    if (pair) return checked(text, put(text, ['actions'], want.name, written(want)), put1);
    const section = `${ACTIONS_NOTE}${scalar({ actions: { [want.name]: written(want) } })}\n`;
    return checked(text, text.trim() ? insertLines(text, text.length, section) : HEADER + section, put1);
  }
  const old = now?.list.find((a) => a.name === was);
  if (!old || !YAML.isMap(pair?.value)) throw new Error(`There's no command called ${was} in ${FILE_NAME}`);
  const key = String(keyed(pair.value, was).key.value); // as written, perhaps with spaces around it
  let out = text;
  for (const k of ACTION_KEYS) {
    if (want[k] === old[k]) continue;
    out = written(want)[k] === undefined ? drop(out, ['actions', key], k) : put(out, ['actions', key], k, want[k]);
  }
  if (want.name !== was) out = rename(out, ['actions'], key, want.name);
  return checked(text, out, (v) => {
    const a = { ...v.actions[key] };
    for (const k of ACTION_KEYS) {
      if (want[k] === old[k]) continue;
      if (written(want)[k] === undefined) delete a[k]; else a[k] = want[k];
    }
    delete v.actions[key];
    v.actions[want.name === was ? key : want.name] = a;
  });
}

/** Takes a command out; the section, and the comment Kanbarn gave it, go with the last one. */
export function removeAction(text, name) {
  refuseBroken(text);
  const { doc } = open(text);
  const pair = YAML.isMap(doc.contents) ? pairOf(doc.contents, 'actions') : null;
  const at = YAML.isMap(pair?.value) ? keyed(pair.value, name) : null;
  if (!at) throw new Error(`There's no command called ${name} in ${FILE_NAME}`);
  const key = String(at.key.value);
  if (pair.value.items.length > 1 || pair.value.flow) return checked(text, drop(text, ['actions'], key), (v) => { delete v.actions[key]; });
  if (hasNotes(text, pair)) return checked(text, drop(text, ['actions'], key), (v) => { v.actions = null; });
  return checked(text, drop(text, [], 'actions').replace(ACTIONS_NOTE.replaceAll('\n', eolOf(text)), ''), (v) => { delete v.actions; });
}
