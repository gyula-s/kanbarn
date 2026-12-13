// The `kanbarn` command as the board runs it: through a pipe.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'kanbarn.js');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-test-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

test('output past 64 KiB reaches a pipe whole', async () => {
  const dir = path.join(HOME, 'routines');
  fs.mkdirSync(dir, { recursive: true });
  const long = 'Check the job boards for new roles. '.repeat(100);
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(dir, `r${i}.md`), `---\nname: R${i}\nwhen: @daily\ncard: t${i}\n---\n${long}\n`);
  const out = await new Promise((resolve, reject) => {
    execFile(process.execPath, [BIN, 'routines', '--json'], { env: { ...process.env, KANBARN_HOME: HOME }, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
  assert.ok(out.length > 64 * 1024, `only ${out.length} bytes: make the fixture bigger`);
  assert.equal(JSON.parse(out).length, 40);
});
