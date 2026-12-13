// A sandbox's settings as its sessions read them: herdr-core starts terminals with a clean environment, so sessions
// take them from the shell file the server mounts (docker/kanbarn-env.sh sources it).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kanbarn-test-'));
process.env.KANBARN_HOME = HOME;
const S = await import('../lib/sandboxes.js');
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

// Sources the script in an empty environment (plus `preset`, and PATH to find node) and returns what the shell has.
function source(script, preset = {}) {
  const file = path.join(HOME, 'session.sh');
  fs.writeFileSync(file, script);
  const env = { PATH: process.env.PATH, ...preset };
  const out = execFileSync('/bin/sh', ['-c', `. '${file}' && '${process.execPath}' -e 'process.stdout.write(JSON.stringify(process.env))'`], { env, encoding: 'utf8' });
  return JSON.parse(out);
}

test('every setting a sandbox gets reaches its sessions, whatever it is called', async () => {
  for (const record of [
    { agent: 'claude', slug: 'app' },
    { agent: 'codex', slug: 'app' },
  ]) {
    const env = await S.sandboxEnv('0123abcd', record);
    const got = source(S.sessionScript(env));
    for (const [k, v] of Object.entries(env)) {
      if (k === 'TERM') continue;
      assert.equal(got[k], v, `${record.agent}: ${k}`);
    }
  }
});

test('values are taken literally, newlines and quotes included', () => {
  const ran = path.join(HOME, 'ran');
  const nasty = `it's "q" $(touch '${ran}') \`touch '${ran}'\`\nsecond line\n`;
  const got = source(S.sessionScript({ KANBARN_NOTE_2: nasty }));
  assert.equal(got.KANBARN_NOTE_2, nasty);
  assert.equal(fs.existsSync(ran), false);
});

test("a session's own value is kept", () => {
  const got = source(S.sessionScript({ AWS_REGION: 'eu-west-2', KANBARN_SLUG: 'app' }), { AWS_REGION: 'us-east-1' });
  assert.equal(got.AWS_REGION, 'us-east-1');
  assert.equal(got.KANBARN_SLUG, 'app');
});

test("TERM is left to the terminal, even one that hasn't set it", () => {
  const got = source(S.sessionScript({ TERM: 'xterm-256color', KANBARN_SLUG: 'app' }));
  assert.equal(got.TERM, undefined);
  assert.equal(got.KANBARN_SLUG, 'app');
});

test('a name that is not a variable name is refused', () => {
  assert.throws(() => S.sessionScript({ 'X; rm -rf ~': '1' }), /Not a variable name/);
});
