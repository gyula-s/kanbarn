// The sandbox image, built from docker/ and tagged by its content, so an edit there rebuilds it.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DOCKER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docker');

export function sandboxImage() {
  const hash = crypto.createHash('sha256');
  for (const name of fs.readdirSync(DOCKER_DIR).sort()) {
    hash.update(name).update(fs.readFileSync(path.join(DOCKER_DIR, name)));
  }
  return `kanbarn-sandbox:${hash.digest('hex').slice(0, 12)}`;
}

const docker = (args, timeout, stdio) =>
  new Promise((resolve) => {
    const child = execFile('docker', args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err) => resolve(!err));
    if (stdio) child.stderr.pipe(process.stderr);
  });

let building = null;

// `verbose` shows the build's progress, for the command line.
export async function ensureImage({ verbose = false } = {}) {
  const image = sandboxImage();
  if (await docker(['image', 'inspect', image], 15_000)) return image;
  if (verbose) console.error(`Building ${image} (first run, or docker/ changed)…`);
  building ??= docker(['build', '--progress', 'plain', '-t', image, DOCKER_DIR], 20 * 60_000, verbose).finally(() => (building = null));
  if (!(await building)) throw Object.assign(new Error('Building the sandbox image failed'), { status: 500 });
  return image;
}
