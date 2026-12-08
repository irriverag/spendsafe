// `npm run check`: is this computer ready to run Spendsafe?
// 1. Can data/ be written?  2. Is the port free?  Either failing is a real problem (exit 1).
// 3. Is Claude Code signed in?  Only reported: AI being off is fine, everything else still works.
// The AI test is one tiny made-up request (a store name) and touches nothing in data/.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRequest, createClaudeProvider } from './ai/index.mjs';
import { PORT } from './server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const AI_TIMEOUT_MS = 20_000;

/** Writes and removes a probe file. Never reads, lists or opens anything already in the folder. */
function dataFolderProblem(dataDir) {
  try {
    mkdirSync(dataDir, { recursive: true });
    const probe = join(dataDir, `.write-test-${process.pid}`);
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
    return null;
  } catch (error) {
    return error.code ?? error.message;
  }
}

function portProblem(port) {
  return new Promise((resolveProblem) => {
    const probe = createServer();
    probe.once('error', (error) => resolveProblem(error.code ?? error.message));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolveProblem(null)));
  });
}

/** True when the provider answers one tiny request with a JSON object within the time limit. */
async function aiWorks(provider, timeoutMs) {
  const request = buildRequest('categorize', { stores: ['Corner Cafe'] }, { privateMode: true });
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), timeoutMs); });
  try {
    const answer = await Promise.race([provider.complete({ system: request.system, prompt: request.prompt, schema: request.schema }), timeout]);
    return typeof answer === 'object' && answer !== null && !Array.isArray(answer);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Prints the result with `print` and returns the exit code: 0 unless data/ or the port fails. */
export async function check({
  dataDir = join(ROOT, 'data'),
  port = PORT,
  provider = createClaudeProvider({ timeoutMs: AI_TIMEOUT_MS }),
  aiTimeoutMs = AI_TIMEOUT_MS,
  print = console.log,
} = {}) {
  if (dataFolderProblem(dataDir)) {
    print('FAIL: Spendsafe cannot save to its data folder. Check that the Spendsafe folder is not read-only and that a file is not named "data".');
    return 1;
  }
  if (await portProblem(port)) {
    print(`FAIL: Port ${port} is already in use. Is Spendsafe already running? Close it and try again.`);
    return 1;
  }
  print('OK: Spendsafe is ready');
  print((await aiWorks(provider, aiTimeoutMs)) ? 'AI: Claude Code signed in' : 'AI: off (sign in to Claude Code to turn on AI features)');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  check().then((code) => process.exit(code));
}
