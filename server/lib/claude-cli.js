// One-shot `claude -p` calls for the reviewer, on your own Claude login. No tools, MCP
// servers, skills or settings, so a prompt built from PR text can only produce text.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { childEnv } from './paths.js';

// An empty working directory, so no CLAUDE.md is picked up.
const CWD = path.join(DATA_DIR, 'claude-scratch');
const MAX_OUTPUT = 1024 * 1024;

// Resolves with the final text. `onDelta` receives text as it streams; aborting `signal`
// (e.g. the browser went away) kills the process.
export function ask({ prompt, system, model = 'opus', timeoutMs = 120_000, onDelta, signal }) {
  fs.mkdirSync(CWD, { recursive: true });
  const args = ['-p', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--setting-sources', '', '--system-prompt', system, '--model', model,
    '--output-format', 'stream-json', '--include-partial-messages', '--verbose'];
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: CWD, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs });
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort);
    let buf = '';
    let text = '';
    let result = null;
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_OUTPUT) return child.kill();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        const delta = ev.type === 'stream_event' && ev.event?.delta?.type === 'text_delta' ? ev.event.delta.text : null;
        if (delta) {
          text += delta;
          onDelta?.(delta);
        }
        if (ev.type === 'result') result = ev;
      }
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code, sig) => {
      signal?.removeEventListener('abort', onAbort);
      if (result && !result.is_error) return resolve(result.result ?? text);
      if (signal?.aborted) return reject(new Error('Cancelled'));
      if (sig) return reject(new Error('Claude took too long to answer'));
      reject(new Error(result?.result || stderr.trim().split('\n').pop() || `claude exited with code ${code}`));
    });
    child.stdin.end(prompt);
  });
}
