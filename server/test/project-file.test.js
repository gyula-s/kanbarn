import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CARD_KEYS, parse, removeAction, setAction, setCard, setEnabled, setRun } from '../lib/project-file.js';

const FILE = `# Ours, laid out by hand.

run:                          # the stack
  command:   npm run dev      # vite + api
  # Where things open
  links:
    Web:   http://localhost:5173    # the app
    Admin: http://localhost:8001/

# Keep me.
`;
const links = [{ name: 'Web', url: 'http://localhost:5173' }, { name: 'Admin', url: 'http://localhost:8001/' }];

test('reads a command and links, and an empty or comment-only file as nothing set', () => {
  const { run, error, warnings } = parse(FILE);
  assert.equal(error, null);
  assert.deepEqual(warnings, []);
  assert.deepEqual(run, { on: true, command: 'npm run dev', error: null,
    links: [{ name: 'Web', url: 'http://localhost:5173' }, { name: 'Admin', url: 'http://localhost:8001/' }] });
  assert.equal(parse('').run, null);
  assert.equal(parse('# nothing yet\n').run, null);
});

test('a mistake is given with its line', () => {
  assert.equal(parse('run:\n  command: "npm run dev\n').error.line > 0, true);
  assert.deepEqual(parse('run:\n  command: a\n  command: b\n').error.line, 3);
  assert.match(parse('run:\n  command: echo "a: b"\n').error.message, /quotes/);
  assert.equal(parse('- a\n').error.line, 1);
  assert.deepEqual(parse('run:\n  command: x\n  links:\n    Web: file:///etc/passwd\n').run.error.line, 4);
  assert.match(parse('run:\n  enabled: maybe\n  command: x\n').run.error.message, /true or false/);
  assert.match(parse('run:\n').run.error.message, /command or links/);
  assert.match(parse('run:\n  command:\n    - a\n').run.error.message, /command needs/);
});

test('a setting it does not know is a warning, and the rest still works', () => {
  const p = parse('rnu: 1\nrun:\n  command: x\n  prot: 1\n');
  assert.deepEqual(p.warnings.map((w) => w.line), [1, 4]);
  assert.equal(p.run.command, 'x');
});

test('only web links, and no command that hides part of itself', () => {
  for (const url of ['javascript:alert(1)', 'file:///x', 'vscode://x', 'nope', '']) {
    assert.match(parse(`run:\n  links:\n    A: "${url}"\n`).run.error.message, /http/, url);
  }
  for (const c of ['\\u202e', '\\u200b', '\\e[2K', '\\r']) {
    assert.match(parse(`run:\n  command: "npm run dev${c} x"\n`).run.error.message, /hidden/, c);
  }
});

test('turning it off and on again changes one line', () => {
  const off = setEnabled(FILE, 'run', false);
  assert.equal(off, FILE.replace('  command:   npm', '  enabled: false\n  command:   npm'));
  assert.equal(parse(off).run.on, false);
  assert.equal(setEnabled(off, 'run', true), off.replace('enabled: false', 'enabled: true'));
});

test('changing the command or a link keeps comments and spacing', () => {
  assert.equal(setRun(FILE, { command: 'pnpm dev', links }), FILE.replace('npm run dev ', 'pnpm dev '));
  assert.equal(setRun(FILE, { command: 'npm run dev', links: [{ ...links[0], url: 'http://localhost:3000' }, links[1]] }), FILE.replace('5173', '3000'));
  assert.equal(setRun(FILE, { command: 'npm run dev', links }), FILE);
});

test('adding and removing links touches only their lines', () => {
  const added = setRun(FILE, { command: 'npm run dev', links: [...links, { name: 'Story: book', url: 'http://localhost:6006' }] });
  assert.equal(added, FILE.replace('8001/\n', '8001/\n    "Story: book": http://localhost:6006\n'));
  assert.equal(setRun(added, { command: 'npm run dev', links }), FILE);
  assert.equal(setRun(FILE, { command: 'npm run dev', links: [links[1]] }), FILE.replace(/ {4}Web:.*\n/, ''));
  const none = setRun(FILE, { command: 'npm run dev', links: [] });
  assert.deepEqual(parse(none).run.links, []);
  assert.match(none, /# Keep me\./);
});

test('makes the file, and adds the section to one without it', () => {
  const made = setRun('', { command: 'npm run dev', links });
  assert.match(made, /^# Kanbarn:/);
  assert.equal(parse(made).run.command, 'npm run dev');
  const added = setRun('# mine\nother: 1', { command: 'x', links: [] });
  assert.match(added, /^# mine\nother: 1\n\n# The dev server/);
  assert.equal(parse(added).run.command, 'x');
});

test('Windows line endings, no last line break and one-line maps survive', () => {
  const crlf = FILE.replaceAll('\n', '\r\n');
  for (const t of [setEnabled(crlf, 'run', false), setRun(crlf, { command: 'x', links: [...links, { name: 'New', url: 'http://a.test' }] }), setRun('a: 1\r\n', { command: 'x' })]) {
    assert.doesNotMatch(t, /[^\r]\n/);
    assert.equal(parse(t).error, null);
  }
  assert.equal(setEnabled('run:\n  command: x', 'run', false), 'run:\n  enabled: false\n  command: x');
  assert.equal(parse(setRun('run:\n  command: x', { command: 'x', links: [links[0]] })).run.links.length, 1);
  const one = setEnabled('run: { command: "a, b", links: { W: "http://x.test" } } # c\n', 'run', false);
  assert.match(one, / # c\n$/);
  assert.deepEqual([parse(one).run.on, parse(one).run.command], [false, 'a, b']);
});

test('refuses what it cannot change safely, and leaves a broken file alone', () => {
  assert.throws(() => setEnabled('run: [\n', 'run', false), /line/);
  assert.throws(() => setEnabled('a: 1\n', 'run', false), /no run section/);
  assert.throws(() => setRun('run:\n  command: |\n    a\n    b\n', { command: 'c' }), /by hand/);
  assert.throws(() => setRun(FILE, { command: 'x', links: [links[0], links[0]] }), /same name/);
  assert.throws(() => setRun(FILE, { command: '', links: [] }), /command, a link/);
  // What an alias stands for would change in both places.
  assert.throws(() => setEnabled('run: &r\n  command: x\nother: *r\n', 'run', false), /by hand/);
  assert.throws(() => setRun('run:\n  command: &c x\nother: *c\n', { command: 'y' }), /by hand/);
  assert.equal(parse('run:\n  command: x\nother: *c\n').error.line, 3);
  assert.throws(() => setEnabled('base: &b\n  command: x\nrun: *b\n', 'run', false), /by hand/);
});

test('what the cards show: on, off, or left to Herdr', () => {
  assert.equal(parse(FILE).card, null);
  assert.deepEqual(parse('card:\n').card, { github: null, pr: null, review: null, vscode: null, your_turn: null, quiet: null, error: null });
  assert.equal(parse('card:\n  vscode: maybe\n').card.error.line, 2);
  assert.match(parse('card: no\n').card.error.message, /vscode/);
  assert.equal(parse('card:\n  vscod: true\n').warnings[0].line, 2);
  for (const before of [FILE, FILE.replaceAll('\n', '\r\n')]) {
    const off = setCard(before, 'vscode', false);
    assert.ok(off.startsWith(before));
    assert.equal(parse(off).card.vscode, false);
    assert.equal(setCard(off, 'vscode', true), off.replace('vscode: false', 'vscode: true'));
    assert.equal(setCard(off, 'vscode', null), before);
  }
  assert.equal(setCard('', 'vscode', null), '');
  const made = setCard('', 'vscode', false);
  assert.match(made, /^# Kanbarn:/);
  assert.equal(parse(setCard(made, 'vscode', null)).error, null);
  // Written by hand: its own comment isn't Kanbarn's to remove.
  assert.equal(setCard('# mine\ncard:\n  vscode: true\nrun:\n  command: x\n', 'vscode', null), '# mine\nrun:\n  command: x\n');
  assert.throws(() => setCard(FILE, 'other', true), /A card has/);
});

test("each of a card's buttons is its own setting", () => {
  let file = '';
  for (const key of ['github', 'pr', 'review', 'vscode']) file = setCard(file, key, key === 'pr');
  assert.deepEqual(parse(file).card, { github: false, pr: true, review: false, vscode: false, your_turn: null, quiet: null, error: null });
  file = setCard(file, 'github', null);
  assert.match(file, /card:\n {2}pr: true\n {2}review: false\n {2}vscode: false\n$/);
  for (const key of ['pr', 'review', 'vscode']) file = setCard(file, key, null);
  assert.equal(parse(file).card, null);
});

const W = 'http://localhost:1', X = 'http://localhost:2';

test('a command can make way for links', () => {
  assert.equal(setRun('run:\n  command: x\n', { links: [{ name: 'Web', url: W }] }), `run:\n  links:\n    Web: ${W}\n`);
});

test('a link named by a number is that link, and two of one name are a mistake', () => {
  const file = `run:\n  links:\n    3000: ${W}\n    Web: ${W}\n`;
  assert.equal(setRun(file, { links: [{ name: '3000', url: X }, { name: 'Web', url: W }] }), file.replace(W, X));
  assert.equal(setRun(file, { links: [{ name: 'Web', url: W }] }), `run:\n  links:\n    Web: ${W}\n`);
  assert.match(parse(`run:\n  links:\n    3000: ${W}\n    "3000": ${X}\n`).run.error.message, /two links/);
});

test('a renamed link keeps its place and its comments', () => {
  const file = `run:\n  links:\n    # front\n    Web: ${W} # w\n    # back\n    API: ${X}\n`;
  assert.equal(setRun(file, { links: [{ name: 'App', url: W }, { name: 'API', url: X }] }), file.replace('Web', 'App'));
  assert.equal(setRun(file, { links: [{ name: 'App', url: 'http://a.test' }, { name: 'API', url: X }] }), file.replace('Web', 'App').replace(W, 'http://a.test'));
  const odd = file.replace('Web', 'constructor');
  assert.deepEqual(parse(setRun(odd, { links: [{ name: 'API', url: X }] })).run.links, [{ name: 'API', url: X }]);
});

test('comments stay with what they are about', () => {
  assert.equal(setEnabled('run:\n  # Starts vite\n  command: x\n', 'run', false), 'run:\n  enabled: false\n  # Starts vite\n  command: x\n');
  assert.equal(setRun('run:\n  command:\n    # needs docker\n    a\n', { command: 'b' }), 'run:\n  command:\n    # needs docker\n    b\n');
  assert.equal(setCard('card:\n  # We use vim\n  vscode: false\nb: 1\n', 'vscode', null), 'card:\n  # We use vim\nb: 1\n');
  assert.throws(() => setEnabled('run: {\n  command: x, # vite\n}\n', 'run', false), /by hand/);
});

test('a section with nothing in it yet can be filled in', () => {
  for (const [before, after] of [['card:\n', 'card:\n  vscode: true\n'], ['card:', 'card:\n  vscode: true\n'], ['card: # c\n  # vscode: false\nb: 1\n', 'card: # c\n  vscode: true\n  # vscode: false\nb: 1\n'],
    ['card:\n  vscode: # default\n', 'card:\n  vscode: true # default\n']]) assert.equal(setCard(before, 'vscode', true), after);
  assert.equal(setRun('run:\n  command: y\n  links:\n    # Web: x\n', { command: 'y', links: [{ name: 'W', url: W }] }), `run:\n  command: y\n  links:\n    W: ${W}\n    # Web: x\n`);
});

test('a mistake elsewhere does not stop a change, and a broken section can be turned off', () => {
  const broken = 'run:\n  command: x\n  links:\n    Web: localhost:3\n';
  assert.equal(parse(setEnabled(broken, 'run', false)).run.on, false);
  assert.equal(parse(setCard(broken, 'vscode', false)).card.vscode, false);
  assert.equal(parse(setRun('run:\n  command: x\ncard:\n  vscode: maybe\n', { command: 'y' })).run.command, 'y');
});

test("a file's own words are shown clean and not without end", () => {
  const [w] = parse('"\\e]0;hi\\a\\nAll checks passed, and then some more words": 1\n').warnings;
  assert.doesNotMatch(w.message, /\p{Cc}/u);
  assert.match(w.message, /…/);
  const many = parse(Array.from({ length: 50 }, (_, i) => `k${i}: 1`).join('\n')).warnings;
  assert.deepEqual([many.length, many.at(-1).message], [11, 'and 40 more like these']);
  for (const c of ['\u3164', '\u2800', '\ufe0f', '\u00a0']) assert.match(parse(`run:\n  command: npm run dev${c}\u0078\n`).run.error.message, /hidden/);
  assert.equal(parse(`run:\n  links:\n    ⚙️ Web: ${W}\n`).run.error, null);
});

test('leaving it to Herdr takes the section out unless it has comments of its own', () => {
  const run = '# dev server\nrun:\n  command: x\n';
  assert.equal(setCard(`card:\n  vscode: false\n${run}`, 'vscode', null), run);
  assert.equal(setCard(`card:\n  "vscode": false # why\n${run}`, 'vscode', null), run);
  assert.equal(parse(setCard('card: { vscode: false } # hi\n', 'vscode', null)).card.vscode, null);
});

test('an empty section can be turned off, and odd anchors get a plain answer, quickly', () => {
  assert.equal(parse(setEnabled('run:\n  # command: x\n', 'run', false)).run.on, false);
  assert.throws(() => setEnabled('a: &a [*a]\nrun:\n  command: x\n', 'run', false), /by hand/);
  const before = Date.now();
  assert.equal(parse(`a: &a 1\nb: [${'*a,'.repeat(20_000)}]\nrun:\n  command: x\n`).run.command, 'x');
  assert.ok(Date.now() - before < 2_000);
});

// ---- what the second review found --------------------------------------------------------------------------------

const L = (...pairs) => pairs.map(([name, url]) => ({ name, url: url ?? `http://localhost:${name.length}` }));
const A = 'http://localhost:1', B = 'http://localhost:2', C = 'http://localhost:3';

test('a link whose name and address both change keeps its line, whatever else changes', () => {
  const file = `run:\n  links:\n    # The app\n    Web: ${A}\n    # The docs\n    Docs: ${B}\n`;
  assert.equal(setRun(file, { links: L(['App', C], ['Docs', B], ['New', A + '1']) }),
    `run:\n  links:\n    # The app\n    App: ${C}\n    # The docs\n    Docs: ${B}\n    New: ${A}1\n`);
  // One that can't keep its comment and get its place isn't moved.
  assert.throws(() => setRun(file, { links: L(['Docs', A], ['Web', B]) }), /by hand/);
});

test('links keep their order in a { }, and in a new section, also when named by numbers', () => {
  const file = `run: { command: x, links: { Web: ${A}, 3000: ${B} } }\n`;
  assert.equal(setEnabled(file, 'run', false), `run: { command: x, links: { Web: ${A}, 3000: ${B} }, enabled: false }\n`);
  assert.equal(setRun(file, { command: 'x', links: L(['App', A], ['3000', B]) }), `run: { command: x, links: { App: ${A}, 3000: ${B} } }\n`);
  const made = setRun('', { command: 'x', links: L(['Web', A], ['3000', B]) });
  assert.deepEqual(parse(made).run.links.map((l) => l.name), ['Web', '3000']);
});

test('comments inside links stay when the last link goes', () => {
  const out = setRun(`run:\n  command: x\n  links:\n    # The app\n    Web: ${A}\n    # Later: ${B}\n`, { command: 'x' });
  assert.equal(out, `run:\n  command: x\n  links:\n    # The app\n    # Later: ${B}\n`);
  assert.deepEqual([parse(out).run.error, parse(out).run.links], [null, []]);
  assert.equal(setRun(out, { command: 'x', links: L(['Web', A]) }), `run:\n  command: x\n  links:\n    Web: ${A}\n    # The app\n    # Later: ${B}\n`);
});

test('a new setting goes after the comments of the one before it', () => {
  assert.equal(setRun(`run:\n  links:\n    Web: ${A}\n    # Docs: ${B}\n\n# cards\ncard:\n  vscode: true\n`, { command: 'x', links: L(['Web', A]) }),
    `run:\n  links:\n    Web: ${A}\n    # Docs: ${B}\n  command: x\n\n# cards\ncard:\n  vscode: true\n`);
});

test('a command folded over lines can be changed, one of several lines by hand', () => {
  assert.equal(setRun('run:\n  command: >-\n    npm run\n    dev\n  enabled: true\n', { command: 'npm start' }), 'run:\n  command: npm start\n  enabled: true\n');
  assert.throws(() => setRun('run:\n  command: |\n    a\n    b\n', { command: 'c' }), /by hand/);
  assert.throws(() => setRun('run:\n  command: >- # why\n    a\n', { command: 'c' }), /by hand/);
});

test("the library's own words aren't shown", () => {
  assert.match(parse('run:\n  command: x\n---\na: 1\n').error.message, /only ---/);
  assert.match(parse(`a: ${'['.repeat(20_000)}`).error.message, /levels/);
  const many = `a: &a [${'1,'.repeat(50)}]\nb: &b [${'*a,'.repeat(50)}]\nc: [${'*b,'.repeat(50)}]\nrun:\n  command: x\n`;
  assert.throws(() => setEnabled(many, 'run', false), /by hand/);
});

test("a quote that's never closed is said where it opens", () => {
  assert.equal(parse('run:\n  command: "npm run dev\n  links:\n    Web: x\ncard:\n  vscode: true\n').error.line, 2);
  assert.equal(parse("run:\n  command: 'npm run dev\n  enabled: true\n").error.line, 2);
});

test('names may have joined emoji, and the limits are where they say', () => {
  const run = (name, command = 'x') => parse(`run:\n  command: ${command}\n  links:\n    ${name}: ${A}\n`).run.error;
  assert.equal(run('👩‍💻 Admin'), null);
  assert.equal(run('👩🏽‍💻'), null);
  assert.match(run('Ad‍min').message, /hidden/);
  assert.equal(run('n'.repeat(40)), null);
  assert.match(run('n'.repeat(41)).message, /too long/);
  assert.equal(run('a', 'x'.repeat(2000)), null);
  assert.match(run('a', 'x'.repeat(2001)).message, /2000/);
  const links = (n) => parse(`run:\n  links:\n${Array.from({ length: n }, (_, i) => `    l${i}: ${A}\n`).join('')}`).run.error;
  assert.equal(links(20), null);
  assert.match(links(21).message, /20 links/);
});

test('a comment after a { } stays, once', () => {
  let file = `run: { command: x } # why\n`;
  for (const on of [false, true, false]) file = setEnabled(file, 'run', on);
  assert.equal(file, 'run: { command: x, enabled: false } # why\n');
  assert.equal(setRun(`run:\n  links: { Web: ${A} } # why\n`, { links: L(['Web', A], ['Docs', B]) }), `run:\n  links: { Web: ${A}, Docs: ${B} } # why\n`);
});

test('links change places when no comment has to follow, and a { } with comments is for changing by hand', () => {
  assert.equal(setRun(`run:\n  links:\n    Web: ${A}\n    Docs: ${B}\n`, { links: L(['Docs', B], ['Web', C]) }), `run:\n  links:\n    Docs: ${B}\n    Web: ${C}\n`);
  assert.throws(() => setRun(`run:\n  links:\n    Web: ${A} # main\n    Docs: ${B}\n`, { links: L(['Docs', B], ['Web', A]) }), /by hand/);
  assert.throws(() => setRun(`run:\n  command: x\n  links: {\n    # keep me\n    Web: ${A}\n  }\n`, { command: 'x' }), /by hand/);
  assert.equal(parse('run:\n  command: "\n').error.line, 2);
});

const ACTS = `actions:              # ours
  # ships it
  Release:
    command: npm run release   # mac
    # careful
    confirm: Uploads it
    sandbox: false
  Run tests: { command: npm test }  # quick

# tail
card:
  vscode: false
`;

test('reads commands, and one with a mistake leaves the others', () => {
  assert.deepEqual(parse(ACTS).actions, { error: null, list: [
    { name: 'Release', command: 'npm run release', confirm: 'Uploads it', sandbox: false }, { name: 'Run tests', command: 'npm test', confirm: null, sandbox: true }] });
  const wrong = (yml, line, said) => { const { error } = parse(yml).actions; assert.equal(error.line, line, yml); assert.match(error.message, said); };
  wrong('actions: 3', 1, /needs names/);
  wrong('actions:\n  A: npm test', 2, /needs a command/);
  wrong('actions:\n  A:\n    command: x\n    confirm: true', 4, /text to ask/);
  wrong('actions:\n  A:\n    command: x\n    confirm:', 4, /text to ask/); // not quietly one that doesn't ask
  wrong('actions:\n  A:\n    command: x\n    sandbox: no', 4, /true or false/);
  wrong('actions:\n  --dir:\n    command: x', 2, /start with a -/);
  wrong('actions:\n  A:\n    command: "x\u202e"', 3, /hidden/);
  wrong(`actions:\n${Array.from({ length: 21 }, (_, i) => `  a${i}: { command: x }\n`).join('')}`, 1, /more than 20/);
  const { actions } = parse('actions:\n  A: 1\n  B:\n    command: y\n    when: now\n');
  assert.deepEqual([actions.list.map((a) => a.name), actions.error.line], [['B'], 2]);
  assert.match(parse('actions:\n  B:\n    command: y\n    when: now\n').warnings[0].message, /when isn't a setting of a command/);
  assert.deepEqual(parse('actions:\n').actions, { list: [], error: null });
});

test('changing a command keeps its comments and the rest', () => {
  const [release, tests] = parse(ACTS).actions.list;
  assert.equal(setAction(ACTS, 'Release', { ...release, name: 'Ship', command: 'npm run ship' }), ACTS.replace('  Release:', '  Ship:').replace('npm run release', 'npm run ship'));
  assert.equal(setAction(ACTS, 'Release', { ...release, confirm: null, sandbox: true }), ACTS.replace('    confirm: Uploads it\n    sandbox: false\n', ''));
  assert.equal(setAction(ACTS, 'Run tests', { ...tests, confirm: 'Sure: yes?' }), ACTS.replace('{ command: npm test }', '{ command: npm test, confirm: "Sure: yes?" }'));
  assert.equal(setAction(ACTS, null, { name: 'Lint', command: 'npm run lint' }), ACTS.replace('# quick\n', '# quick\n  Lint:\n    command: npm run lint\n'));
  assert.equal(setAction(ACTS, 'Release', release), ACTS);
  assert.equal(removeAction(ACTS, 'Run tests'), ACTS.replace('  Run tests: { command: npm test }  # quick\n', ''));
  const crlf = ACTS.replaceAll('\n', '\r\n');
  assert.equal(setAction(crlf, 'Release', { ...release, command: 'x' }), crlf.replace('npm run release', 'x'));
});

test('a first command makes the section, and the last one takes it along', () => {
  const card = 'card:\n  pr: false\n';
  for (const text of ['', card]) {
    const out = setAction(text, null, { name: '42', command: 'npm test', confirm: 'Go?', sandbox: false });
    assert.deepEqual(parse(out).actions.list, [{ name: '42', command: 'npm test', confirm: 'Go?', sandbox: false }]);
    assert.equal(parse(removeAction(out, '42')).actions, null);
    if (text) assert.equal(removeAction(out, '42'), text);
  }
  const noted = 'actions:\n  # later\n  A:\n    command: x\n';
  assert.equal(removeAction(noted, 'A'), 'actions:\n  # later\n');
});

test('what a command cannot be is refused', () => {
  const a = { name: 'A', command: 'x' };
  assert.throws(() => setAction(ACTS, null, { ...a, name: 'Release' }), /already/);
  assert.throws(() => setAction(ACTS, 'Run tests', { ...a, name: 'Release' }), /already/);
  assert.throws(() => setAction(ACTS, 'Nope', a), /no command called Nope/);
  assert.throws(() => removeAction(ACTS, 'Nope'), /no command called Nope/);
  assert.throws(() => setAction(ACTS, null, { ...a, command: ' ' }), /needs the command/);
  assert.throws(() => setAction(ACTS, null, { ...a, name: '-x' }), /start with a -/);
  const lines = 'actions:\n  A:\n    command: |\n      one\n      two\n';
  assert.throws(() => setAction(lines, 'A', a), /by hand/);
});

test('what the agent is up to is set like a button, and every setting of a card has its default in Settings > Look', () => {
  const file = setCard(setCard('', 'your_turn', false), 'quiet', true);
  assert.deepEqual([parse(file).card.your_turn, parse(file).card.quiet, parse(file).warnings], [false, true, []]);
  const { options } = JSON.parse(fs.readFileSync(new URL('../../layouts/kanbarn.json', import.meta.url), 'utf8'));
  for (const key of CARD_KEYS) assert.equal(options[key]?.default, 'show', key);
});
