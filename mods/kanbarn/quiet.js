// Which working Claudes have gone quiet, from what `kanbarn quiet` read of their logs.
export const QUIET_MS = 5 * 60_000; // a working Claude that writes nothing for this long is worth a look; few answers or commands take that long

/**
 * `list`: the working sessions. `got`: address -> {at: its last write, tool}. `woke`: when the computer last woke.
 * `told`: address -> the last write it was already notified about. Gives `quiet` (address -> {since, tool}), the new
 * `told`, and `news`: the sessions to notify about.
 */
export function goneQuiet(list, got, { now, woke = 0, told = {} }) {
  const out = { quiet: {}, told: {}, news: [] };
  for (const s of list) {
    const a = s.agent.address, q = got[a];
    if (!q) continue;
    if (told[a] === q.at) out.told[a] = q.at; // also when it isn't quiet long enough again after a sleep
    const since = Math.max(q.at, s.agent.since ?? 0, woke);
    if (now - since < QUIET_MS) continue;
    out.quiet[a] = { since, tool: q.tool };
    if (out.told[a] !== q.at) out.news.push(s);
    out.told[a] = q.at;
  }
  return out;
}

/** What a working session's card has to say of it, or null: what was read before its agent's latest turn is old. */
export const quietNow = (quiet, s) => {
  const q = quiet?.[s.agent?.address];
  return q && q.since >= (s.agent.since ?? 0) ? q : null;
};
