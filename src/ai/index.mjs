// The one door to AI. Only this folder talks to an AI service.

import { createClaudeProvider } from './claude.mjs';

export { AiUnavailableError } from './errors.mjs';
export { buildRequest, AllowlistError } from './allowlist.mjs';
export { logRequest, listLog } from './log.mjs';
export { createClaudeProvider };

let provider = null;

/** The AI provider to use, or null for none. Claude only, until the optional Codex provider (Task 12). */
export function getProvider() {
  provider ??= createClaudeProvider();
  return provider;
}
