// What code the server runs, by content: the doctor compares the running server's fingerprint with the files now, so
// an edit counts, and switching branches and back (which only touches the files' dates) doesn't.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function codeFingerprint(server = SERVER) {
  const hash = crypto.createHash('sha256');
  for (const dir of ['lib', 'bin']) {
    for (const f of fs.readdirSync(path.join(server, dir)).filter((f) => f.endsWith('.js')).sort()) {
      hash.update(`${dir}/${f}\0`).update(fs.readFileSync(path.join(server, dir, f))).update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}
