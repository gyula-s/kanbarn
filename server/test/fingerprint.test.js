// The running server's code, by content: what the doctor compares to say the server needs a restart.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { codeFingerprint } from '../lib/fingerprint.js';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-test-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
for (const d of ['lib', 'bin']) fs.mkdirSync(path.join(DIR, d));
fs.writeFileSync(path.join(DIR, 'lib', 'a.js'), 'export const a = 1;\n');
fs.writeFileSync(path.join(DIR, 'bin', 'kanbarn.js'), 'import "../lib/a.js";\n');

test('touching the files, as switching branches and back does, changes nothing', () => {
  const before = codeFingerprint(DIR);
  const later = new Date(Date.now() + 60_000);
  for (const f of ['lib/a.js', 'bin/kanbarn.js']) fs.utimesSync(path.join(DIR, f), later, later);
  assert.equal(codeFingerprint(DIR), before);
});

test('an edit, a new file or a removed one changes it', () => {
  const seen = new Set([codeFingerprint(DIR)]);
  fs.writeFileSync(path.join(DIR, 'lib', 'a.js'), 'export const a = 2;\n');
  seen.add(codeFingerprint(DIR));
  fs.writeFileSync(path.join(DIR, 'lib', 'b.js'), '');
  seen.add(codeFingerprint(DIR));
  fs.rmSync(path.join(DIR, 'lib', 'b.js'));
  fs.writeFileSync(path.join(DIR, 'bin', 'kanbarn.js'), 'import "../lib/a.js"; // changed\n');
  seen.add(codeFingerprint(DIR));
  assert.equal(seen.size, 4);
});

test("this server's own code has one", () => {
  assert.match(codeFingerprint(), /^[0-9a-f]{16}$/);
});
