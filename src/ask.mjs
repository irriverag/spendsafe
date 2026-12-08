// "Ask your money" and "Explain with Claude".
// Claude only ever picks a function from config/ask-functions.json and its arguments; local code
// validates them, runs the SQL and fills the sentence. With Private mode on, that sentence is the
// answer and Claude never sees a result. With it off, Claude may reword the answer, but only
// wording that adds no number the code did not supply is used. The AI never produces a number
// the student reads.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { AiUnavailableError, buildRequest, logRequest } from './ai/index.mjs';
import { monthOf, todayLocal } from './dates.mjs';
import { QueryError, monthTotals, runQuery } from './queries.mjs';
import { fillTemplate } from './templates.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config', 'ask-functions.json'), 'utf8'));
const FUNCTION_NAMES = new Set(config.functions.map((f) => f.name));
const FALLBACK = config.fallback;

const askAnswer = z.object({ function: z.string(), args: z.record(z.string(), z.unknown()).default({}) });
const wordsAnswer = z.object({ text: z.string().trim().min(1).max(600) });

const EXPLAIN_REFUSED = 'Claude\'s explanation was left out because it used numbers this computer did not work out.';

// ---- Numbers in Claude's wording ---------------------------------------------------------------

const AMOUNT = /-?\$\s?\d[\d,]*(?:\.\d+)?/g;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const canonical = (token) => token.replace(/[\s$,]/g, '');

/** Every dollar amount in a string, as written: "You spent $225.35 and $12." → ["$225.35", "$12"]. */
export function amountsIn(text) {
  return String(text ?? '').match(AMOUNT) ?? [];
}

/** Numbers that are not part of a dollar amount (percentages, counts, years). */
const looseNumbersIn = (text) => (String(text ?? '').replace(AMOUNT, ' ').match(NUMBER) ?? []).map(canonical);
const allNumbersIn = (text) => (String(text ?? '').match(NUMBER) ?? []).map(canonical);

/**
 * True when every dollar amount in `text` is one the code supplied, and so is every other number.
 * Rounded, summed or invented figures all fail, and the caller then uses the template instead.
 * `supplied` is the text the code worked out and gave Claude (the result and the monthly totals).
 */
function numbersAreSupplied(text, supplied) {
  const allowedAmounts = new Set(supplied.flatMap(amountsIn).map(canonical));
  const allowedNumbers = new Set(supplied.flatMap(allNumbersIn));
  return amountsIn(text).every((a) => allowedAmounts.has(canonical(a)))
    && looseNumbersIn(text).every((n) => allowedNumbers.has(n))
    && !NUMBER_WORD.test(text);
}

// A figure written out ("two hundred dollars", "a third of", "twice as much", "20 percent") is
// still a number. The templates never use these words, so any of them means Claude added one.
// "one" is left out: it is mostly a pronoun ("one of your biggest categories").
const NUMBER_WORD = new RegExp(`\\b(?:${[
  'zero', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundreds?', 'thousands?', 'millions?', 'dozens?', 'half', 'halves', 'halved', 'thirds?', 'quarters?',
  'fourths?', 'fifths?', 'tenths?', 'percent(?:age)?', 'twice', 'double[sd]?', 'triple[sd]?', 'quadruple[sd]?',
].join('|')})\\b`, 'i');

// ---- Talking to Claude -------------------------------------------------------------------------

const isUsable = (provider) => Boolean(provider) && provider.status() !== 'off';

/** One logged call. Every failure becomes AiUnavailableError so callers deal with one thing. */
async function callClaude(db, provider, feature, request, privateMode) {
  const record = (received) => logRequest(db, { provider: provider.name, feature, privateMode, sent: request.sent, received });
  let answer;
  try {
    answer = await provider.complete({ system: request.system, prompt: request.prompt, schema: request.schema });
  } catch (error) {
    record({ error: error?.name ?? 'Error' });
    throw error instanceof AiUnavailableError ? error : new AiUnavailableError('Claude is not available right now.', { cause: error });
  }
  record(answer);
  return answer;
}

const unavailable = () => new AiUnavailableError('The AI helper is off.');

// ---- Ask ---------------------------------------------------------------------------------------

/**
 * Returns { text, functionName, resultText, source } with source 'template', 'claude' or 'fallback'.
 * Throws AiUnavailableError when Claude cannot be asked, and AllowlistError for a question the
 * allowlist refuses (nothing is sent in either case).
 */
export async function ask(db, question, { provider = null, privateMode = true, today = todayLocal() } = {}) {
  if (!isUsable(provider)) throw unavailable();
  const isPrivate = privateMode !== false;

  const request = buildRequest('ask', { question, month: monthOf(today) }, { privateMode: isPrivate });
  const parsed = askAnswer.safeParse(await callClaude(db, provider, 'ask', request, isPrivate));
  const nothing = { text: FALLBACK, functionName: null, resultText: null, source: 'fallback' };
  if (!parsed.success || !FUNCTION_NAMES.has(parsed.data.function)) return nothing;

  const functionName = parsed.data.function;
  let resultText;
  try {
    resultText = fillTemplate(functionName, runQuery(db, functionName, parsed.data.args, today));
  } catch (error) {
    if (error instanceof QueryError) return nothing;
    throw error;
  }
  const template = { text: resultText, functionName, resultText, source: 'template' };
  if (isPrivate) return template;

  // Private mode is off: Claude may say it more naturally, using only numbers we gave it.
  try {
    const totals = monthTotals(db, today);
    const followUp = buildRequest('ask-followup', { question, functionName, resultText, monthTotals: totals }, { privateMode: false });
    const words = wordsAnswer.safeParse(await callClaude(db, provider, 'ask-followup', followUp, false));
    // Month labels like "2026-12" are not listed here: they would make a bare "12" look supplied.
    // Neither is the student's question: a "$300" typed there is not a number this computer worked out.
    const supplied = [resultText, ...totals.map((t) => t.total)];
    if (words.success && numbersAreSupplied(words.data.text, supplied)) return { ...template, text: words.data.text, source: 'claude' };
  } catch {
    // Any trouble with the follow-up just means the plain answer is used.
  }
  return template;
}

// ---- Explain -----------------------------------------------------------------------------------

/**
 * "Explain with Claude": with Private mode off, sends one result the student chose (a function name
 * and its sentence) and returns { text, source: 'claude' }. With Private mode on (or not said) the
 * allowlist refuses it, because a result holds amounts and dates. An explanation with numbers the
 * code did not supply is replaced by a short notice with source 'fallback'.
 */
export async function explain(db, { functionName, resultText } = {}, { provider = null, privateMode = true } = {}) {
  if (!isUsable(provider)) throw unavailable();
  const isPrivate = privateMode !== false;
  const request = buildRequest('explain', { functionName, resultText }, { privateMode: isPrivate });
  const words = wordsAnswer.safeParse(await callClaude(db, provider, 'explain', request, isPrivate));
  if (!words.success) return { text: EXPLAIN_REFUSED, source: 'fallback' };
  if (!numbersAreSupplied(words.data.text, [resultText])) return { text: EXPLAIN_REFUSED, source: 'fallback' };
  return { text: words.data.text, source: 'claude' };
}
