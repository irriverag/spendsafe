// The only way a request to an AI service gets built. Each feature lists the exact fields it may
// carry; anything else (an amount, a date, a balance, an account name, a note) is refused.
// With Private mode on, a request holds only the student's question or store names, plus the
// category and function lists from config/. Nothing here talks to the network.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (...parts) => JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8'));
const categories = readJson('config', 'categories.json');
const askConfig = readJson('config', 'ask-functions.json');

const CATEGORY_LIST = categories.spending.map(({ id, name }) => ({ id, name }));
const FUNCTION_NAMES = askConfig.functions.map((f) => f.name);

// What Claude is told about each function: its name, what it does and its arguments.
// The answer templates and the fallback sentence stay on this computer.
const FUNCTION_LIST = askConfig.functions.map(({ name, description, params }) => ({
  name,
  description,
  params: Object.fromEntries(Object.entries(params).map(([key, p]) => {
    const { pattern, ...rest } = p; // a regular expression is not something Claude needs to see
    return [key, key.startsWith('month') ? { ...rest, format: 'YYYY-MM' } : rest];
  })),
}));

export class AllowlistError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AllowlistError';
  }
}

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const text = (max) => z.string().trim().min(1).max(max);
const functionName = z.enum(FUNCTION_NAMES);

// The keys each feature may carry. z.strictObject refuses every other key.
const INPUTS = {
  categorize: z.strictObject({ stores: z.array(text(100)).min(1).max(25) }),
  ask: z.strictObject({ question: text(300), month }),
  'ask-followup': z.strictObject({
    question: text(300),
    functionName,
    resultText: text(600),
    monthTotals: z.array(z.strictObject({ month, total: z.string().regex(/^-?\$[\d,]+\.\d{2}$/) })).max(12).optional(),
  }),
  explain: z.strictObject({ functionName, resultText: text(600) }),
};

const SCHEMAS = {
  categorize: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: { store: { type: 'string' }, categoryId: { type: 'string', enum: CATEGORY_LIST.map((c) => c.id) } },
          required: ['store', 'categoryId'],
          additionalProperties: false,
        },
      },
    },
    required: ['results'],
    additionalProperties: false,
  },
  ask: {
    type: 'object',
    properties: { function: { type: 'string', enum: [...FUNCTION_NAMES, 'none'] }, args: { type: 'object' } },
    required: ['function', 'args'],
    additionalProperties: false,
  },
  words: {
    type: 'object',
    properties: { text: { type: 'string', maxLength: 600 } },
    required: ['text'],
    additionalProperties: false,
  },
};

const NO_NEW_NUMBERS = 'Never add, change, round or work out a number: use only the numbers that are in the text you are given.';
const NO_ADVICE = 'Do not give investment advice or recommend any financial product.';

const SYSTEM = {
  categorize: () => [
    'You sort store names into a student budgeting app\'s categories.',
    'You see only store names. Reply only with JSON matching the schema, one result per store, in order.',
    `Categories: ${JSON.stringify(CATEGORY_LIST)}`,
  ].join('\n'),

  ask: ({ month: current }) => [
    'You turn a student\'s question about their own spending into one function call for a budgeting app.',
    'You never see their data. Reply only with JSON matching the schema.',
    'Use "none" with empty args when no function fits.',
    `Today's month is ${current}. "Last month" means the month before it. Months are written YYYY-MM and can't be in the future.`,
    `Category ids: ${JSON.stringify(CATEGORY_LIST)}`,
    `Functions: ${JSON.stringify(FUNCTION_LIST)}`,
  ].join('\n'),

  'ask-followup': () => [
    'A budgeting app looked up an answer to a student\'s question. Say that answer in a friendly sentence or two.',
    NO_NEW_NUMBERS,
    NO_ADVICE,
    'Reply only with JSON matching the schema.',
  ].join('\n'),

  explain: () => [
    'A student wants to understand one result from their budgeting app. Explain what it means in two or three plain sentences, with no jargon.',
    NO_NEW_NUMBERS,
    NO_ADVICE,
    'Reply only with JSON matching the schema.',
  ].join('\n'),
};

/**
 * feature: 'categorize' | 'ask' | 'ask-followup' | 'explain'
 * Returns what to send ({ system, prompt, schema }) and `sent`, the same three things, which is
 * exactly what gets written to the What was sent log.
 */
export function buildRequest(feature, input, options) {
  if (!Object.hasOwn(INPUTS, feature)) throw new AllowlistError('Unknown AI feature.');
  if (!options || typeof options.privateMode !== 'boolean') throw new AllowlistError('Say whether Private mode is on.');
  if (feature === 'ask-followup' && options.privateMode) throw new AllowlistError('Follow-ups are only sent when Private mode is off.');
  // A result holds amounts and dates, which never go out while Private mode is on.
  if (feature === 'explain' && options.privateMode) throw new AllowlistError('Explain with Claude is only available when Private mode is off.');

  const parsed = INPUTS[feature].safeParse(input);
  if (!parsed.success) {
    // Name the fields that were wrong, never the values, which could be private.
    const fields = [...new Set(parsed.error.issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : [i.path.join('.') || 'input'])))];
    throw new AllowlistError(`The ${feature} request was refused. Not allowed or not valid: ${fields.join(', ')}.`);
  }
  const data = parsed.data;

  const system = SYSTEM[feature](data);
  const schema = feature === 'categorize' ? SCHEMAS.categorize : feature === 'ask' ? SCHEMAS.ask : SCHEMAS.words;
  const prompt = feature === 'categorize' ? JSON.stringify(data.stores) : feature === 'ask' ? data.question : JSON.stringify(data);
  return { system, prompt, schema, sent: { system, prompt, schema } };
}
