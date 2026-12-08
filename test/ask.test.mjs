import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.mjs';
import { loadDemo, readDemoFile } from '../src/demo.mjs';
import { ask, explain, amountsIn } from '../src/ask.mjs';
import { monthTotals } from '../src/queries.mjs';
import { buildRequest, AllowlistError } from '../src/ai/allowlist.mjs';
import { AiUnavailableError } from '../src/ai/errors.mjs';
import { listLog } from '../src/ai/log.mjs';
import { startTestApp, DEMO_TODAY } from './support/app.mjs';

const FALLBACK = JSON.parse(readFileSync(new URL('../config/ask-functions.json', import.meta.url), 'utf8')).fallback;
const TEMPLATE = 'You spent $225.35 on eating out in November 2026.';
const QUESTION = 'How much did I spend on eating out in November?';
const EATING_OUT = { function: 'spendingByCategory', args: { category: 'eating-out', month: '2026-11' } };

function demoDb() {
  const db = openDb();
  loadDemo(db, readDemoFile());
  return db;
}

/** A stand-in for Claude. `replies` is a list of answers (or Errors) handed out one call at a time. */
function fakeProvider(...replies) {
  const provider = {
    name: 'claude',
    calls: [],
    status: () => 'unknown',
    async complete(request) {
      provider.calls.push(request);
      const reply = replies[Math.min(provider.calls.length - 1, replies.length - 1)];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return provider;
}
const words = (text) => ({ text });
const on = { privateMode: true, today: DEMO_TODAY };
const off = { privateMode: false, today: DEMO_TODAY };

// ---- Private mode on -------------------------------------------------------------------------

test('Private mode on: one call, and the answer is the template filled from local numbers', async () => {
  const db = demoDb();
  const provider = fakeProvider(EATING_OUT);
  const result = await ask(db, QUESTION, { provider, ...on });
  assert.deepEqual(result, { text: TEMPLATE, functionName: 'spendingByCategory', resultText: TEMPLATE, source: 'template' });
  assert.equal(provider.calls.length, 1);
});

test('what Claude is sent is exactly the allowlisted ask request, and it is logged', async () => {
  const db = demoDb();
  const provider = fakeProvider(EATING_OUT);
  await ask(db, QUESTION, { provider, ...on });
  const expected = buildRequest('ask', { question: QUESTION, month: '2026-12' }, { privateMode: true });
  assert.deepEqual(provider.calls[0], { system: expected.system, prompt: expected.prompt, schema: expected.schema });
  const [entry, ...rest] = listLog(db);
  assert.equal(rest.length, 0);
  assert.equal(entry.feature, 'ask');
  assert.equal(entry.privateMode, true);
  assert.deepEqual(entry.sent, expected.sent);
  assert.deepEqual(entry.received, EATING_OUT);
});

test('{ function: "none" } gives the fallback sentence and looks nothing up', async () => {
  const db = demoDb();
  const result = await ask(db, 'What is the meaning of life?', { provider: fakeProvider({ function: 'none', args: {} }), ...on });
  assert.deepEqual(result, { text: FALLBACK, functionName: null, resultText: null, source: 'fallback' });
});

test('an unknown function name gives the fallback and runs nothing', async () => {
  const db = demoDb();
  const before = db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n;
  for (const name of ['dropTables', '', 'constructor', '__proto__', 5, null]) {
    const result = await ask(db, QUESTION, { provider: fakeProvider({ function: name, args: {} }), ...on });
    assert.deepEqual(result, { text: FALLBACK, functionName: null, resultText: null, source: 'fallback' }, String(name));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'transactions'").get().n, 1);
});

test('bad arguments also give the fallback', async () => {
  const db = demoDb();
  const bad = [
    { function: 'spendingByCategory', args: { category: "x'; DROP TABLE transactions; --", month: '2026-11' } },
    { function: 'spendingByCategory', args: { category: 'eating-out', month: '2027-06' } },
    { function: 'spendingByCategory', args: { category: 'eating-out' } },
    { function: 'spendingByCategory', args: { category: 'eating-out', month: '2026-11', extra: 1 } },
    { function: 'spendingByCategory', args: [] },
    { function: 'spendingByCategory' },
    { function: 'spendingByCategory', args: 'eating-out' },
  ];
  for (const answer of bad) {
    const result = await ask(db, QUESTION, { provider: fakeProvider(answer), ...on });
    assert.equal(result.source, 'fallback', JSON.stringify(answer));
    assert.equal(result.text, FALLBACK);
  }
});

test('answers in the wrong shape give the fallback', async () => {
  const db = demoDb();
  for (const answer of [{}, { args: {} }, 'spendingByCategory', { results: [] }]) {
    assert.equal((await ask(db, QUESTION, { provider: fakeProvider(answer), ...on })).source, 'fallback', JSON.stringify(answer));
  }
});

test('a function with no arguments works', async () => {
  const db = demoDb();
  const result = await ask(db, 'What can I spend?', { provider: fakeProvider({ function: 'safeToSpend', args: {} }), ...on });
  assert.equal(result.source, 'template');
  assert.match(result.text, /^You can safely spend \$1,445\.22 until December 18, 2026\.$/);
});

// ---- Private mode off ------------------------------------------------------------------------

test('Private mode off: a second ask-followup call, and Claude\'s wording is used when its numbers check out', async () => {
  const db = demoDb();
  const friendly = 'You spent $225.35 on eating out in November. That is a fair amount!';
  const provider = fakeProvider(EATING_OUT, words(friendly));
  const result = await ask(db, QUESTION, { provider, ...off });
  assert.deepEqual(result, { text: friendly, functionName: 'spendingByCategory', resultText: TEMPLATE, source: 'claude' });
  assert.equal(provider.calls.length, 2);

  const expected = buildRequest('ask-followup', {
    question: QUESTION, functionName: 'spendingByCategory', resultText: TEMPLATE, monthTotals: monthTotals(db, DEMO_TODAY),
  }, { privateMode: false });
  assert.deepEqual(provider.calls[1], { system: expected.system, prompt: expected.prompt, schema: expected.schema });
  const log = listLog(db);
  assert.deepEqual(log.map((e) => e.feature), ['ask-followup', 'ask']);
  assert.equal(log[0].privateMode, false);
  assert.deepEqual(log[0].sent, expected.sent);
});

test('a follow-up with an amount the code did not supply is replaced by the template', async () => {
  const db = demoDb();
  const result = await ask(db, QUESTION, { provider: fakeProvider(EATING_OUT, words('You spent $999.00 on eating out in November 2026.')), ...off });
  assert.deepEqual(result, { text: TEMPLATE, functionName: 'spendingByCategory', resultText: TEMPLATE, source: 'template' });
});

test('rounding, extra figures and spelled-out amounts are caught too', async () => {
  const db = demoDb();
  for (const text of [
    'Around $225 on eating out.',
    'You spent $225.35 and $5.00 more on the side.',
    'You spent 225.35 dollars, which is 12% of your month.',
    'You spent $225.35 in November, down 30 percent.',
    '-$225.35 on eating out.',
  ]) {
    const result = await ask(db, QUESTION, { provider: fakeProvider(EATING_OUT, words(text)), ...off });
    assert.equal(result.source, 'template', text);
    assert.equal(result.text, TEMPLATE);
  }
});

test('numbers written in words are caught too', async () => {
  const db = demoDb();
  for (const text of [
    'You spent about two hundred dollars on eating out.',
    'Eating out was a third of your spending in November.',
    'That is roughly half of what you spent on food.',
    'You spent twice as much as in October.',
    'That is twenty percent more than usual.',
    'Around a dozen meals out in November 2026.',
    'Your eating out went up by a quarter.',
    'You spent Two Hundred dollars.',
  ]) {
    const result = await ask(db, QUESTION, { provider: fakeProvider(EATING_OUT, words(text)), ...off });
    assert.equal(result.source, 'template', text);
    assert.equal(result.text, TEMPLATE);
    const explained = await explain(db, { functionName: 'spendingByCategory', resultText: TEMPLATE }, { provider: fakeProvider(words(text)), privateMode: false });
    assert.equal(explained.source, 'fallback', `explain: ${text}`);
  }
});

test('ordinary words that contain a number word are fine', async () => {
  const db = demoDb();
  const text = 'You spent $225.35 on eating out in November 2026. Someone often finds that eating out adds up; the tone here is just a heads-up.';
  const result = await ask(db, QUESTION, { provider: fakeProvider(EATING_OUT, words(text)), ...off });
  assert.equal(result.source, 'claude');
});

test('an amount the student typed in the question is not a number the code worked out', async () => {
  const db = demoDb();
  const question = 'Did I spend $300 on eating out in November?';
  for (const text of ['Yes, you spent $300 on eating out in November.', 'You spent $300.00 on eating out.']) {
    const result = await ask(db, question, { provider: fakeProvider(EATING_OUT, words(text)), ...off });
    assert.deepEqual(result, { text: TEMPLATE, functionName: 'spendingByCategory', resultText: TEMPLATE, source: 'template' }, text);
  }
});

test('a monthly total the code supplied may be mentioned', async () => {
  const db = demoDb();
  const total = monthTotals(db, DEMO_TODAY).at(-2).total; // a real monthly total the follow-up was given
  assert.match(total, /^\$[\d,]+\.\d{2}$/);
  const text = `You spent $225.35 on eating out in November, out of ${total} overall.`;
  const result = await ask(db, QUESTION, { provider: fakeProvider(EATING_OUT, words(text)), ...off });
  assert.equal(result.source, 'claude', total);
  assert.equal(result.text, text);
});

test('a follow-up that fails or comes back empty falls back to the template', async () => {
  const db = demoDb();
  for (const second of [new AiUnavailableError('offline'), new Error('bug'), {}, { text: '' }, { text: 5 }, words('x'.repeat(601))]) {
    const result = await ask(db, QUESTION, { provider: fakeProvider(EATING_OUT, second), ...off });
    assert.deepEqual(result, { text: TEMPLATE, functionName: 'spendingByCategory', resultText: TEMPLATE, source: 'template' });
  }
});

test('no follow-up is sent for the fallback', async () => {
  const db = demoDb();
  const provider = fakeProvider({ function: 'none', args: {} });
  await ask(db, 'hi', { provider, ...off });
  assert.equal(provider.calls.length, 1);
});

// ---- Claude unavailable ----------------------------------------------------------------------

test('when Claude cannot be reached the question fails with AiUnavailableError, and the failure is logged', async () => {
  const db = demoDb();
  for (const error of [new AiUnavailableError('offline'), new Error('bug')]) {
    await assert.rejects(ask(db, QUESTION, { provider: fakeProvider(error), ...on }), AiUnavailableError);
  }
  assert.deepEqual(listLog(db)[0].received, { error: 'Error' });
  assert.deepEqual(listLog(db)[1].received, { error: 'AiUnavailableError' });
});

test('no provider, or one that is off, means no call', async () => {
  const db = demoDb();
  await assert.rejects(ask(db, QUESTION, { provider: null, ...on }), AiUnavailableError);
  const offProvider = { ...fakeProvider(EATING_OUT), status: () => 'off' };
  await assert.rejects(ask(db, QUESTION, { provider: offProvider, ...on }), AiUnavailableError);
  assert.equal(offProvider.calls.length, 0);
});

test('a question the allowlist refuses never reaches Claude', async () => {
  const db = demoDb();
  const provider = fakeProvider(EATING_OUT);
  await assert.rejects(ask(db, '', { provider, ...on }), AllowlistError);
  await assert.rejects(ask(db, 'x'.repeat(301), { provider, ...on }), AllowlistError);
  assert.equal(provider.calls.length, 0);
});

test('Private mode is treated as on unless it is exactly false', async () => {
  const db = demoDb();
  for (const privateMode of [undefined, null, 0, '', 'false']) {
    const provider = fakeProvider(EATING_OUT, words('You spent $225.35.'));
    await ask(db, QUESTION, { provider, privateMode, today: DEMO_TODAY });
    assert.equal(provider.calls.length, 1, String(privateMode));
  }
});

// ---- Explain ---------------------------------------------------------------------------------

test('with Private mode off, explain sends one result and returns Claude\'s words', async () => {
  const db = demoDb();
  const explanation = 'That is the total of every eating out purchase you logged in November 2026.';
  const provider = fakeProvider(words(explanation));
  const result = await explain(db, { functionName: 'spendingByCategory', resultText: TEMPLATE }, { provider, privateMode: false });
  assert.deepEqual(result, { text: explanation, source: 'claude' });
  const expected = buildRequest('explain', { functionName: 'spendingByCategory', resultText: TEMPLATE }, { privateMode: false });
  assert.deepEqual(provider.calls, [{ system: expected.system, prompt: expected.prompt, schema: expected.schema }]);
  const [entry] = listLog(db);
  assert.equal(entry.feature, 'explain');
  assert.equal(entry.privateMode, false);
  assert.deepEqual(entry.sent, expected.sent);
});

test('an explanation with a number the code did not supply is not shown', async () => {
  const db = demoDb();
  for (const text of ['Your $999.00 is a lot.', 'That is about 12% of a typical month.', 'You spent $225 here.']) {
    const result = await explain(db, { functionName: 'spendingByCategory', resultText: TEMPLATE }, { provider: fakeProvider(words(text)), privateMode: false });
    assert.equal(result.source, 'fallback', text);
    assert.equal(result.text.includes('999'), false);
    assert.equal(amountsIn(result.text).length, 0);
  }
});

test('explain fails cleanly when Claude is down, and refuses what the allowlist refuses', async () => {
  const db = demoDb();
  await assert.rejects(explain(db, { functionName: 'spendingByCategory', resultText: TEMPLATE }, { provider: fakeProvider(new AiUnavailableError('offline')), privateMode: false }), AiUnavailableError);
  await assert.rejects(explain(db, { functionName: 'spendingByCategory', resultText: TEMPLATE }, { provider: null }), AiUnavailableError);
  const provider = fakeProvider(words('hi'));
  await assert.rejects(explain(db, { functionName: 'dropTables', resultText: TEMPLATE }, { provider, privateMode: false }), AllowlistError);
  await assert.rejects(explain(db, { functionName: 'spendingByCategory', resultText: '', extra: 1 }, { provider, privateMode: false }), AllowlistError);
  assert.equal(provider.calls.length, 0);
});

test('with Private mode on, or not said, explain sends nothing and logs nothing', async () => {
  const db = demoDb();
  const provider = fakeProvider(words('hi'));
  for (const options of [{ provider, privateMode: true }, { provider }, { provider, privateMode: 'false' }]) {
    await assert.rejects(explain(db, { functionName: 'spendingByCategory', resultText: TEMPLATE }, options), AllowlistError);
  }
  assert.equal(provider.calls.length, 0);
  assert.deepEqual(listLog(db), []);
});

// ---- helpers ---------------------------------------------------------------------------------

test('amountsIn finds every $ amount', () => {
  assert.deepEqual(amountsIn('You spent $225.35 and $1,445.22, not -$5.00 or $12.'), ['$225.35', '$1,445.22', '-$5.00', '$12']);
  assert.deepEqual(amountsIn('No money here, just 3 days.'), []);
  assert.deepEqual(amountsIn(''), []);
});

test('monthTotals is the last six months of spending as formatted strings, oldest first', () => {
  const db = demoDb();
  const totals = monthTotals(db, DEMO_TODAY);
  assert.ok(totals.length >= 2 && totals.length <= 6);
  assert.deepEqual(totals.map((t) => t.month), [...totals.map((t) => t.month)].sort());
  assert.equal(totals.at(-1).month, '2026-12');
  for (const t of totals) assert.match(t.total, /^-?\$[\d,]+\.\d{2}$/);
  const sum = db.prepare("SELECT -SUM(amount_cents) AS c FROM transactions WHERE kind = 'spend' AND substr(date, 1, 7) = '2026-11'").get().c;
  assert.equal(totals.find((t) => t.month === '2026-11').total, `$${(sum / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
  assert.deepEqual(monthTotals(openDb(), DEMO_TODAY), []);
});

// ---- over HTTP -------------------------------------------------------------------------------

test('POST /api/ai/ask answers from local numbers; Private mode is on by default so Claude is called once', async () => {
  const provider = fakeProvider(EATING_OUT);
  const app = await startTestApp({ demo: true, ai: provider });
  try {
    const res = await app.post('/api/ai/ask', { question: QUESTION });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { text: TEMPLATE, functionName: 'spendingByCategory', resultText: TEMPLATE, source: 'template' });
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0].prompt.includes('$'), false);
    assert.equal(provider.calls[0].system.includes('$'), false);
  } finally {
    await app.close();
  }
});

test('with Private mode turned off the API makes the follow-up call', async () => {
  const provider = fakeProvider(EATING_OUT, words('You spent $225.35 on eating out in November.'));
  const app = await startTestApp({ demo: true, ai: provider });
  try {
    await app.patch('/api/settings', { privateMode: false, confirmed: true });
    const res = await app.post('/api/ai/ask', { question: QUESTION });
    assert.equal(res.json.source, 'claude');
    assert.equal(provider.calls.length, 2);
  } finally {
    await app.close();
  }
});

test('the Ask endpoint says so plainly when the AI is off', async () => {
  for (const ai of [null, fakeProvider(new AiUnavailableError('offline'))]) {
    const app = await startTestApp({ demo: true, ai });
    try {
      const res = await app.post('/api/ai/ask', { question: QUESTION });
      assert.equal(res.status, 503);
      assert.match(res.json.error, /AI helper/);
      assert.equal(res.text.includes('offline'), false);
    } finally {
      await app.close();
    }
  }
});

test('ask and explain refuse bodies with anything extra', async () => {
  const app = await startTestApp({ demo: true, ai: fakeProvider(EATING_OUT) });
  try {
    for (const body of [{}, { question: '' }, { question: 5 }, { question: QUESTION, amountCents: 5 }, { question: 'x'.repeat(301) }]) {
      assert.equal((await app.post('/api/ai/ask', body)).status, 400, JSON.stringify(body));
    }
    for (const body of [{}, { functionName: 'safeToSpend' }, { functionName: 'dropTables', resultText: 'x' }, { functionName: 'safeToSpend', resultText: 'x', note: 'n' }]) {
      assert.equal((await app.post('/api/ai/explain', body)).status, 400, JSON.stringify(body));
    }
  } finally {
    await app.close();
  }
});

test('POST /api/ai/explain is refused with Private mode on, so nothing reaches Claude', async () => {
  const provider = fakeProvider(words('That is every eating out purchase in November 2026.'));
  const app = await startTestApp({ demo: true, ai: provider });
  try {
    const res = await app.post('/api/ai/explain', { functionName: 'spendingByCategory', resultText: TEMPLATE });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /Private mode/);
    assert.equal(provider.calls.length, 0);
    assert.deepEqual(listLog(app.db), []);
  } finally {
    await app.close();
  }
});

test('POST /api/ai/explain works with Private mode off, and GET /api/ai/log lists what was sent, newest first', async () => {
  const provider = fakeProvider(EATING_OUT, words('That is every eating out purchase in November 2026.'));
  const app = await startTestApp({ demo: true, ai: provider });
  try {
    await app.patch('/api/settings', { privateMode: false, confirmed: true });
    await app.post('/api/ai/ask', { question: QUESTION });
    const res = await app.post('/api/ai/explain', { functionName: 'spendingByCategory', resultText: TEMPLATE });
    assert.deepEqual(res.json, { text: 'That is every eating out purchase in November 2026.', source: 'claude' });

    const log = await app.get('/api/ai/log');
    assert.equal(log.status, 200);
    assert.deepEqual(log.json.map((e) => e.feature), ['explain', 'ask-followup', 'ask']);
    assert.deepEqual(Object.keys(log.json[0]).sort(), ['at', 'feature', 'id', 'privateMode', 'provider', 'received', 'sent']);
    assert.equal(log.json[0].privateMode, false);
    assert.equal(log.json[0].provider, 'claude');
    assert.deepEqual(Object.keys(log.json[0].sent).sort(), ['prompt', 'schema', 'system']);
  } finally {
    await app.close();
  }
});

test('GET /api/ai/log is empty to begin with', async () => {
  const app = await startTestApp({ demo: true, ai: null });
  try {
    assert.deepEqual((await app.get('/api/ai/log')).json, []);
  } finally {
    await app.close();
  }
});
