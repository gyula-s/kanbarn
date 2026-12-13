// The broker's sign-ins, as one place to read and change them: Claude, ChatGPT (Codex) and GitHub, each signed in
// through a flow that lives in the server (a login in a throwaway container), plus this computer's AWS profiles.
import * as aws from './aws.js';
import * as claude from './claude-auth.js';
import * as codex from './codex-auth.js';
import * as github from './github.js';
import { HttpError } from './paths.js';

const KINDS = {
  claude: { start: () => claude.startLogin(), flow: () => claude.flowState(), cancel: () => claude.cancelLogin(), logout: () => claude.logout() },
  codex: { start: () => codex.startLogin(), flow: () => codex.flowState(), cancel: () => codex.cancelLogin(), logout: () => codex.logout() },
  github: { start: () => github.startFlow('login'), flow: () => github.flowState(), cancel: () => github.cancelFlow(), logout: () => github.logout() },
};

function kindOf(kind) {
  if (!Object.hasOwn(KINDS, kind)) throw new HttpError(400, `Sign in to which: ${Object.keys(KINDS).join(', ')}`);
  return KINDS[kind];
}

export async function all() {
  const [gh, profiles] = await Promise.all([github.status(), aws.status()]);
  return {
    claude: { ...claude.status(), flow: claude.flowState() },
    codex: { ...codex.status(), flow: codex.flowState() },
    github: { ...gh, flow: github.flowState() },
    aws: profiles,
  };
}

export const start = (kind) => kindOf(kind).start();
export const cancel = (kind) => kindOf(kind).cancel();
export const code = (kind, value) => {
  if (kind !== 'claude') throw new HttpError(400, 'Only Claude asks for a code');
  return claude.submitCode(value);
};
export async function logout(kind) {
  kindOf(kind).cancel();
  await kindOf(kind).logout();
  return { ok: true };
}
