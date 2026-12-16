// A project's settings file, .kanbarn.yml at the root of its checkout: reading it, with a line number for anything
// wrong, and changing one setting in it. People comment and lay this file out themselves, so a change rewrites only the
// text of that setting, then reads the result back: if anything else came out different, nothing is saved.
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';

export const FILE_NAME = '.kanbarn.yml';
const CARD_KEYS = ['vscode'];
const RUN_KEYS = ['enabled', 'command', 'links'];
const MAX_COMMAND = 2000;
const MAX_LINKS = 20;
const MAX_WARNINGS = 10;
// Control characters, and the invisible or direction-changing ones that make a command read as something it isn't.
const HIDDEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// In a command also the blank ones and odd spaces; a name may have them, since emoji are made with some.
const BLANK = /[\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;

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

const scalar = (v) => YAML.stringify(v, { lineWidth: 0 }).trimEnd();
const flow = (v) => YAML.stringify(v, { collectionStyle: 'flow', lineWidth: 0 }).trimEnd();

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
const plainer = (e) => (/Nested mappings are not allowed/.test(e.message) ? 'Put quotes around a value that has a colon and a space in it, and each setting on a line of its own'
  : e.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, ''));

/** What's wrong with a command, or null. */
export function commandProblem(v) {
  if (typeof v !== 'string' || !v.trim()) return 'command needs the command that starts it, such as npm run dev';
  if (v.length > MAX_COMMAND) return `command is longer than ${MAX_COMMAND} characters: put it in a script`;
  if (HIDDEN.test(v) || BLANK.test(v)) return 'command has hidden characters in it';
  return null;
}

/** What's wrong with a link, or null. Only web addresses: anything else would open a file or another program. */
export function linkProblem(name, url) {
  if (!String(name).trim()) return 'a link needs a name';
  if (String(name).length > 40 || HIDDEN.test(name)) return 'a link name is too long, or has hidden characters';
  let u = null;
  try { u = new URL(String(url)); } catch { /* said below */ }
  if (!u || !['http:', 'https:'].includes(u.protocol)) return `${name} needs an address that starts with http:// or https://`;
  return null;
}

/**
 * The file's text as {error, warnings, run, card}. `error` is for a file that can't be read at all; a section with something
 * wrong has its own `error` and the rest still works. Each is {line, message}.
 */
export function parse(text) {
  const out = { error: null, warnings: [], run: null, card: null };
  const { doc, lineOf } = open(text);
  if (doc.errors.length) {
    const e = doc.errors[0];
    return { ...out, error: { line: e.linePos?.[0]?.line ?? null, message: plainer(e) } };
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
  const card = { vscode: null, error: null };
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
    if (!YAML.isMap(l)) bad(links.key, 'links is a list of names and addresses, such as Web: http://localhost:5173');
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

const SECTIONS = { run: readRun, card: readCard };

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
  if (map.flow) return rewrite(text, map, { ...map.toJS(doc), [key]: value });
  const pair = pairOf(map, key);
  if (pair) {
    if (isEmpty(text, pair.value)) {
      const gap = /^[ \t]*:/.exec(text.slice(pair.key.range[1]));
      if (!gap) throw new Error(BY_HAND);
      const at = pair.key.range[1] + gap[0].length;
      return splice(text, at, at, ` ${scalar(value)}`);
    }
    if (!YAML.isScalar(pair.value) || String(pair.value.type).startsWith('BLOCK')) throw new Error(BY_HAND);
    return splice(text, pair.value.range[0], pair.value.range[1], scalar(value));
  }
  const start = map.range[0];
  const indent = text.slice(lineStart(text, start), start);
  if (!/^ *$/.test(indent)) throw new Error(BY_HAND);
  const body = `${indented(indent, { [key]: value })}\n`;
  // Above any comment, which is about the setting that comes after it.
  if (first) return insertLines(text, under ?? lineStart(text, start), body);
  const end = endOf(map.items.at(-1));
  return insertLines(text, end > 0 && text[end - 1] === '\n' ? end : nextLine(text, end), body);
}

const pairAt = (doc, path) => {
  const map = mapAt(doc, path.slice(0, -1));
  return YAML.isMap(map) ? pairOf(map, path.at(-1)) : null;
};
// No value written at all, which isn't the same as `null` or `~`.
const isEmpty = (text, node) => !node || (YAML.isScalar(node) && node.value === null && !node.anchor && !node.tag && node.range[0] === node.range[1]);
const indented = (indent, v) => indent + scalar(v).replaceAll('\n', `\n${indent}`);

// A { } is written again as a whole, so only one on a single line: over several it may have comments, and a layout.
function rewrite(text, map, value) {
  if (text.slice(map.range[0], map.range[1]).includes('\n')) throw new Error(BY_HAND);
  return splice(text, map.range[0], map.range[1], flow(value));
}

function drop(text, path, key) {
  const { doc } = open(text);
  const map = mapAt(doc, path);
  const pair = YAML.isMap(map) ? pairOf(map, key) : null;
  if (!pair) return text;
  if (map.flow) {
    const rest = map.toJS(doc);
    delete rest[key];
    return rewrite(text, map, rest);
  }
  const end = endOf(pair);
  return splice(text, lineStart(text, pair.key.range[0]), end > 0 && text[end - 1] === '\n' ? end : nextLine(text, end), '');
}

// Null in a { }, which is written again anyway.
function rename(text, path, from, to) {
  const { doc } = open(text);
  const map = mapAt(doc, path);
  const key = YAML.isMap(map) && !map.flow ? pairOf(map, from)?.key : null;
  return key?.range ? splice(text, key.range[0], key.range[1], scalar({ [to]: 0 }).replace(/: 0$/, '')) : null;
}

// Reads the changed text back: it has to say exactly what was asked for, and nothing else may have moved.
function checked(before, after, change) {
  const was = open(before).doc.toJS() ?? {};
  const want = unshared(was);
  change(want);
  const now = parse(after);
  let got;
  // Reading it fails when what an alias stands for went.
  try { got = open(after).doc.toJS() ?? {}; } catch { throw new Error(BY_HAND); }
  if (now.error || !isDeepStrictEqual(unshared(got), want)) throw new Error(BY_HAND);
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
  const want = Object.fromEntries(links.map((l) => [l.name.trim(), l.url.trim()]));
  if (Object.keys(want).length !== links.length) throw new Error('Two links have the same name');
  const run = { ...(cmd && { command: cmd }), ...(links.length && { links: want }) };
  refuseBroken(text);

  const { doc } = open(text);
  const has = YAML.isMap(doc.contents) && pairOf(doc.contents, 'run');
  if (!has) {
    const section = `${RUN_NOTE}${scalar({ run })}\n`;
    const after = text.trim() ? insertLines(text, text.length, section) : HEADER + section;
    return checked(text, after, (v) => { v.run = run; });
  }
  if (!isEmpty(text, has.value) && !YAML.isMap(has.value)) throw new Error(BY_HAND);
  const was = has.value?.toJS?.(doc) ?? {};
  let out = text;
  // Everything is added before anything is dropped, so the section, or its links, never goes empty on the way.
  if (cmd && String(was.command ?? '').trim() !== cmd) out = put(out, ['run'], 'command', cmd);
  const had = was.links ?? {};
  if (links.length && !pairAt(doc, ['run', 'links'])) out = put(out, ['run'], 'links', want);
  else if (links.length) {
    const gone = Object.keys(had).filter((name) => !Object.hasOwn(want, name));
    const same = Object.keys(had).length === links.length;
    for (const [i, [name, url]] of Object.entries(want).entries()) {
      if (Object.hasOwn(had, name)) { if (had[name] !== url) out = put(out, ['run', 'links'], name, url); continue; }
      // One with a new name keeps its place, and the comment above it.
      const old = gone.find((g) => had[g] === url) ?? (same && gone.find((g) => Object.keys(had)[i] === g)) ?? null;
      const renamed = old && rename(out, ['run', 'links'], old, name);
      if (renamed) { out = renamed; gone.splice(gone.indexOf(old), 1); }
      if (!renamed || had[old] !== url) out = put(out, ['run', 'links'], name, url);
    }
    for (const name of gone) out = drop(out, ['run', 'links'], name);
  }
  if (!links.length) out = drop(out, ['run'], 'links');
  if (!cmd) out = drop(out, ['run'], 'command');
  return checked(text, out, (v) => {
    v.run ??= {};
    delete v.run.command;
    delete v.run.links;
    // A command only spaced differently was left alone.
    Object.assign(v.run, run, cmd && String(was.command ?? '').trim() === cmd ? { command: was.command } : {});
  });
}

/** Sets what the cards show: true, false, or null to leave it to Herdr's settings again. */
export function setCard(text, key, value) {
  if (!CARD_KEYS.includes(key) || ![true, false, null].includes(value)) throw new Error(`A card has ${CARD_KEYS.join(', ')}: on, off or default`);
  refuseBroken(text);
  const { doc } = open(text);
  const pair = YAML.isMap(doc.contents) ? pairOf(doc.contents, 'card') : null;
  const was = pair ? pair.value?.toJS?.(doc) ?? null : null;
  if (value === null) {
    if (!was || !Object.hasOwn(was, key)) return text;
    const from = lineStart(text, pair.key.range[0]);
    const end = endOf(pair);
    const ours = text.slice(from, text[end - 1] === '\n' ? end : nextLine(text, end));
    // Somebody's comments in the section stay, and the section with them.
    const noted = ours.split('\n').some((l) => l.includes('#') && !/^\s*["']?vscode["']?\s*:/.test(l));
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
