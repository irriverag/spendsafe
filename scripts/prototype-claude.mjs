// Day-1 prototype: one Claude call the way Spendsafe will make it.
// - Uses the Claude Code sign-in already on this machine (no API key).
// - No tools: Claude can only answer with JSON. The script prints the tool list
//   Claude actually received, so you can confirm it is empty.
// - Runs from an empty temporary folder, so even a tool that slipped through
//   would find nothing to read.
// - Sends only what Private mode allows: the question, the month, category
//   names and the function list. No amounts, dates of transactions or accounts.
//
// Usage (in the repo folder, after `npm install`):
//   npm run prototype:claude
//   npm run prototype:claude -- "how much did I spend on coffee last month?"

import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const categories = JSON.parse(readFileSync(join(root, 'config', 'categories.json'), 'utf8'));
const ask = JSON.parse(readFileSync(join(root, 'config', 'ask-functions.json'), 'utf8'));

// Built-in Claude Code tools to remove, in case `tools: []` alone doesn't.
const BUILT_IN_TOOLS = [
  'Bash', 'BashOutput', 'KillShell', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
  'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'ExitPlanMode',
];

const callSchema = {
  type: 'object',
  properties: {
    function: { type: 'string', enum: [...ask.functions.map((f) => f.name), 'none'] },
    args: { type: 'object' },
  },
  required: ['function', 'args'],
  additionalProperties: false,
};

const categorizeSchema = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          categoryId: { type: 'string', enum: categories.spending.map((c) => c.id) },
        },
        required: ['store', 'categoryId'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
};

async function callClaude({ system, prompt, schema, label }) {
  const cwd = mkdtempSync(join(tmpdir(), 'spendsafe-ai-'));
  const started = performance.now();
  let tools = '(no init message seen)';
  let answer;
  try {
    for await (const message of query({
      prompt,
      options: {
        systemPrompt: system,
        tools: [],
        disallowedTools: BUILT_IN_TOOLS,
        maxTurns: 1,
        settingSources: [],
        cwd,
        outputFormat: { type: 'json_schema', schema },
      },
    })) {
      if (message.type === 'system' && message.subtype === 'init') {
        tools = JSON.stringify(message.tools ?? []);
      }
      if (message.type === 'result') {
        if (message.subtype !== 'success') throw new Error(`Claude call failed: ${message.subtype}`);
        answer = message.structured_output ?? JSON.parse(message.result);
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`\n[${label}] ${seconds}s`);
  console.log(`  tools Claude received: ${tools}   <- should be []`);
  console.log(`  answer: ${JSON.stringify(answer)}`);
  return { answer, seconds };
}

const today = new Date();
const month = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;

// 1. Ask your money: question in, function call out.
const functionList = ask.functions.map(({ name, description, params }) => ({ name, description, params }));
const askSystem = [
  'You turn a student\'s question about their own spending into one function call for a budgeting app.',
  'You never see their data. Reply only with JSON matching the schema.',
  'Use "none" with empty args when no function fits.',
  `Today's month is ${month}. "Last month" means the month before it.`,
  `Category ids: ${JSON.stringify(categories.spending.map(({ id, name }) => ({ id, name })))}`,
  `Functions: ${JSON.stringify(functionList)}`,
].join('\n');

const questions = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      'How much did I spend on food last month?',
      'can i afford to go out this weekend',
      'what is the capital of france',
    ];

const times = [];
for (const q of questions) {
  const { answer, seconds } = await callClaude({ system: askSystem, prompt: q, schema: callSchema, label: `ask: "${q}"` });
  const known = answer.function === 'none' || ask.functions.some((f) => f.name === answer.function);
  console.log(`  function is ${known ? 'valid' : 'NOT in the list'}`);
  times.push(Number(seconds));
}

// 2. Auto-categorize: a batch of store names in, category ids out.
const stores = ['Bean There Coffee', 'Hilltop Grocery', 'Greyline Bus', 'StreamFlix', 'Pharmacy Plus'];
const { seconds } = await callClaude({
  system: [
    'You sort store names into a student budgeting app\'s categories.',
    'You see only store names. Reply only with JSON matching the schema, one result per store, in order.',
    `Categories: ${JSON.stringify(categories.spending.map(({ id, name }) => ({ id, name })))}`,
  ].join('\n'),
  prompt: JSON.stringify(stores),
  schema: categorizeSchema,
  label: `categorize ${stores.length} stores in one call`,
});
times.push(Number(seconds));

const avg = (times.reduce((a, b) => a + b, 0) / times.length).toFixed(1);
console.log(`\nAverage per call: ${avg}s.`);
console.log('If any "tools Claude received" line is not [], stop and fix that before day 5.');
console.log('If calls take more than ~5s, auto-categorize should always batch stores like call 2 does.');
