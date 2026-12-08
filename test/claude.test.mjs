import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { createClaudeProvider } from '../src/ai/claude.mjs';
import { AiUnavailableError, getProvider } from '../src/ai/index.mjs';

const request = { system: 'You sort stores.', prompt: '["Corner Market"]', schema: { type: 'object', properties: { results: { type: 'array' } }, required: ['results'] } };
const init = (tools = ['StructuredOutput']) => ({ type: 'system', subtype: 'init', tools });
const success = (extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { results: [{ store: 'Corner Market', categoryId: 'groceries' }] }, ...extra });

/** A fake of the SDK's query(): records its input and yields the messages it is given. */
function fakeQuery(messages, onCall = () => {}) {
  const calls = [];
  const fn = (input) => {
    calls.push(input);
    onCall(input);
    return (async function* () { for (const m of messages) yield m; })();
  };
  fn.calls = calls;
  return fn;
}

test('Claude is called with every tool off, one turn, no settings, JSON schema output', async () => {
  let cwdDuringCall;
  let cwdEmptyDuringCall;
  const queryFn = fakeQuery([init(), success()], ({ options }) => {
    cwdDuringCall = options.cwd;
    cwdEmptyDuringCall = existsSync(options.cwd) && readdirSync(options.cwd).length === 0;
  });
  await createClaudeProvider({ queryFn }).complete(request);
  const { prompt, options } = queryFn.calls[0];
  assert.equal(prompt, request.prompt);
  assert.equal(options.systemPrompt, request.system);
  assert.deepEqual(options.tools, []);
  assert.equal(options.maxTurns, 1);
  assert.deepEqual(options.settingSources, []);
  assert.equal(options.outputFormat.type, 'json_schema');
  assert.deepEqual(options.outputFormat.schema, request.schema);
  assert.equal(options.persistSession, false);
  for (const tool of ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit']) assert.ok(options.disallowedTools.includes(tool), tool);
  assert.ok(options.abortController instanceof AbortController);
  assert.equal(cwdEmptyDuringCall, true, 'cwd is an empty folder during the call');
  assert.equal(existsSync(cwdDuringCall), false, 'cwd is gone after the call');
});

test('a success returns the structured object', async () => {
  const answer = await createClaudeProvider({ queryFn: fakeQuery([init(), success()]) }).complete(request);
  assert.deepEqual(answer, { results: [{ store: 'Corner Market', categoryId: 'groceries' }] });
});

test('without structured_output it falls back to parsing the result text', async () => {
  const queryFn = fakeQuery([init(), success({ structured_output: undefined, result: '{"results":[]}' })]);
  assert.deepEqual(await createClaudeProvider({ queryFn }).complete(request), { results: [] });
});

test('the tools Claude received must be nothing but StructuredOutput', async () => {
  for (const tools of [[], ['StructuredOutput']]) {
    await createClaudeProvider({ queryFn: fakeQuery([init(tools), success()]) }).complete(request);
  }
  for (const tools of [['Bash'], ['StructuredOutput', 'Read'], ['WebFetch', 'StructuredOutput']]) {
    const provider = createClaudeProvider({ queryFn: fakeQuery([init(tools), success()]) });
    await assert.rejects(provider.complete(request), AiUnavailableError, JSON.stringify(tools));
    assert.equal(provider.status(), 'off');
  }
});

test('a call whose tool list never arrives is refused', async () => {
  const provider = createClaudeProvider({ queryFn: fakeQuery([success()]) });
  await assert.rejects(provider.complete(request), AiUnavailableError);
});

test('signed out: an error result is AiUnavailableError, not a crash', async () => {
  const signedOut = { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' };
  const provider = createClaudeProvider({ queryFn: fakeQuery([init(), signedOut]) });
  await assert.rejects(provider.complete(request), AiUnavailableError);
  assert.equal(provider.status(), 'off');
});

test('error_max_turns and other non-success results are rejected', async () => {
  for (const subtype of ['error_max_turns', 'error_during_execution', 'error_max_structured_output_retries']) {
    const provider = createClaudeProvider({ queryFn: fakeQuery([init(), { type: 'result', subtype, is_error: true }]) });
    await assert.rejects(provider.complete(request), AiUnavailableError, subtype);
    assert.equal(provider.status(), 'off');
  }
});

test('an answer that is not a JSON object is rejected', async () => {
  for (const bad of [{ structured_output: undefined, result: 'Sure! Here you go.' }, { structured_output: undefined, result: '[1,2]' }, { structured_output: undefined, result: '"text"' }, { structured_output: undefined, result: '' }, { structured_output: [1], result: '' }]) {
    const provider = createClaudeProvider({ queryFn: fakeQuery([init(), success(bad)]) });
    await assert.rejects(provider.complete(request), AiUnavailableError, JSON.stringify(bad));
  }
});

test('a call that never answers is cut off after the timeout', async () => {
  let options;
  const queryFn = (input) => {
    options = input.options;
    return (async function* () { await new Promise(() => {}); })();
  };
  const provider = createClaudeProvider({ queryFn, timeoutMs: 50 });
  const started = Date.now();
  await assert.rejects(provider.complete(request), AiUnavailableError);
  assert.ok(Date.now() - started < 1000);
  assert.equal(provider.status(), 'off');
  assert.equal(options.abortController.signal.aborted, true);
  assert.equal(existsSync(options.cwd), false, 'the temporary folder is removed even after a timeout');
});

test('an error thrown by the SDK is AiUnavailableError and the folder is still removed', async () => {
  let cwd;
  const queryFn = ({ options }) => {
    cwd = options.cwd;
    return (async function* () { throw new Error('process exited with code 1'); })();
  };
  const provider = createClaudeProvider({ queryFn });
  await assert.rejects(provider.complete(request), AiUnavailableError);
  assert.equal(existsSync(cwd), false);
});

test('the error never carries the prompt', async () => {
  const queryFn = () => (async function* () { throw new Error('boom'); })();
  const provider = createClaudeProvider({ queryFn });
  await assert.rejects(provider.complete({ ...request, prompt: '["My Secret Store"]' }), (error) => error instanceof AiUnavailableError && !error.message.includes('My Secret Store'));
});

test('status goes unknown, ready, off, and tries again after a minute', async () => {
  let now = 1_000_000;
  let fail = false;
  const queryFn = (input) => (fail ? fakeQuery([init(), { type: 'result', subtype: 'error_max_turns', is_error: true }])(input) : fakeQuery([init(), success()])(input));
  const provider = createClaudeProvider({ queryFn, now: () => now, retryAfterMs: 60_000 });
  assert.equal(provider.name, 'claude');
  assert.equal(provider.status(), 'unknown');
  await provider.complete(request);
  assert.equal(provider.status(), 'ready');
  fail = true;
  await assert.rejects(provider.complete(request), AiUnavailableError);
  assert.equal(provider.status(), 'off');
  now += 59_000;
  assert.equal(provider.status(), 'off');
  now += 2_000;
  assert.equal(provider.status(), 'unknown');
  fail = false;
  await provider.complete(request);
  assert.equal(provider.status(), 'ready');
});

test('two calls at once use two different empty folders', async () => {
  const cwds = [];
  const queryFn = fakeQuery([init(), success()], ({ options }) => cwds.push(options.cwd));
  const provider = createClaudeProvider({ queryFn });
  await Promise.all([provider.complete(request), provider.complete(request)]);
  assert.equal(new Set(cwds).size, 2);
});

test('a malformed request is a programming error, not an AI outage', async () => {
  const provider = createClaudeProvider({ queryFn: fakeQuery([init(), success()]) });
  await assert.rejects(provider.complete({ prompt: 'x', schema: {} }), TypeError);
  await assert.rejects(provider.complete(undefined), TypeError);
  assert.equal(provider.status(), 'unknown');
});

test('getProvider gives the Claude provider without calling Claude', () => {
  const provider = getProvider();
  assert.equal(provider.name, 'claude');
  assert.equal(typeof provider.complete, 'function');
  assert.equal(provider.status(), 'unknown');
  assert.equal(getProvider(), provider);
});
