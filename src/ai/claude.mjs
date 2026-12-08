// Claude through the Agent SDK, on the student's own Claude Code sign-in (no API key).
// Every call: no tools, one turn, no settings files, an empty temporary working folder that is
// deleted afterwards, an answer in a JSON schema, and a time limit. If anything about the call
// looks wrong, it fails closed: the AI turns off and the rest of the app carries on.

import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiUnavailableError } from './errors.mjs';

// Every built-in tool, listed again as disallowed in case `tools: []` alone is not enough.
const BUILT_IN_TOOLS = [
  'Bash', 'BashOutput', 'KillShell', 'KillBash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'NotebookRead',
  'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'Task', 'TaskOutput', 'TaskStop', 'Agent', 'TodoWrite', 'AskUserQuestion',
  'Skill', 'SlashCommand', 'ExitPlanMode', 'EnterPlanMode', 'EnterWorktree', 'ExitWorktree', 'Monitor',
  'CronCreate', 'CronDelete', 'CronList', 'ListMcpResources', 'ReadMcpResource',
];

// The only "tool" Claude may be given: the SDK's own way to hand back the JSON answer.
const ANSWER_TOOL = 'StructuredOutput';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseAnswer(message) {
  if (message.structured_output !== undefined) return message.structured_output;
  try {
    return JSON.parse(message.result);
  } catch {
    return undefined;
  }
}

export function createClaudeProvider({ queryFn = query, timeoutMs = 30000, now = Date.now, retryAfterMs = 60000 } = {}) {
  let outcome = 'none'; // 'none' | 'ok' | 'failed'
  let failedAt = 0;

  async function run({ system, prompt, schema }, cwd, controller) {
    let toolsChecked = false;
    let answer;
    const stream = queryFn({
      prompt,
      options: {
        systemPrompt: system,
        tools: [],
        disallowedTools: BUILT_IN_TOOLS,
        maxTurns: 1,
        settingSources: [],
        cwd,
        persistSession: false, // keep store names and questions out of Claude Code's saved sessions
        abortController: controller,
        outputFormat: { type: 'json_schema', schema },
      },
    });
    for await (const message of stream) {
      if (message.type === 'system' && message.subtype === 'init') {
        if (!Array.isArray(message.tools) || message.tools.some((tool) => tool !== ANSWER_TOOL)) {
          throw new AiUnavailableError('Claude was offered tools, so the call was stopped.');
        }
        toolsChecked = true;
      }
      if (message.type === 'result') {
        if (message.subtype !== 'success' || message.is_error) {
          throw new AiUnavailableError('Claude could not answer. It may be signed out or offline.');
        }
        answer = parseAnswer(message);
      }
    }
    if (!toolsChecked) throw new AiUnavailableError('Claude did not report its tools, so the answer was not used.');
    if (!isPlainObject(answer)) throw new AiUnavailableError('Claude did not return a JSON answer.');
    return answer;
  }

  async function complete(request) {
    if (!request || typeof request.system !== 'string' || typeof request.prompt !== 'string' || !isPlainObject(request.schema)) {
      throw new TypeError('complete() needs { system, prompt, schema }.');
    }
    const cwd = mkdtempSync(join(tmpdir(), 'spendsafe-ai-'));
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new AiUnavailableError('Claude did not answer in time.'));
        }, timeoutMs);
      });
      const answer = await Promise.race([run(request, cwd, controller), timeout]);
      outcome = 'ok';
      return answer;
    } catch (error) {
      controller.abort();
      outcome = 'failed';
      failedAt = now();
      throw error instanceof AiUnavailableError ? error : new AiUnavailableError('Claude is not available right now.', { cause: error });
    } finally {
      clearTimeout(timer);
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  return {
    name: 'claude',
    /** 'off' for a minute after a failure, so the pages grey out and then try again. */
    status() {
      if (outcome === 'failed') return now() - failedAt < retryAfterMs ? 'off' : 'unknown';
      return outcome === 'ok' ? 'ready' : 'unknown';
    },
    complete,
  };
}
