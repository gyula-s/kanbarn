// When each working Claude last wrote to its session's log, and the tool it's waiting for. Its spinner turns even when
// nothing happens, so the log is what tells. Only times, tool names and ids are used from it.
import fs from 'node:fs';
import path from 'node:path';
import { sessionOf, tailLines } from './folders.js';

// A subagent writes to a log of its own, beside the session's, while the session's own stands still.
function lastWrite(log) {
  const dir = path.join(log.replace(/\.jsonl$/, ''), 'subagents');
  let files = [];
  try { files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f)); } catch { /* it has had none */ }
  return Math.max(...[log, ...files].map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }));
}

/** The last tool a log says was started and hasn't answered, or null. */
export function pendingTool(log) {
  const answered = new Set();
  for (const e of tailLines(log, 64 * 1024)) {
    if (e.isSidechain || !Array.isArray(e.message?.content)) continue;
    for (const c of [...e.message.content].reverse()) {
      if (c?.type === 'tool_result') answered.add(c.tool_use_id);
      else if (c?.type === 'tool_use' && !answered.has(c.id)) return String(c.name);
    }
  }
  return null;
}

/** For each of these terminals whose Claude has a log: {at: ms of its last write, tool}. */
export async function quiet(addresses) {
  const found = await Promise.all(addresses.map(async (a) => {
    try {
      const { log } = await sessionOf(a);
      return [a, log && { at: Math.round(lastWrite(log)), tool: pendingTool(log) }];
    } catch { return [a, null]; } // not known: the card only says how long it's been working
  }));
  return Object.fromEntries(found.filter(([, q]) => q));
}
