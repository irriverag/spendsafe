import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.mjs';
import { readDemoFile } from '../src/demo.mjs';
import { buildRequest, AllowlistError } from '../src/ai/allowlist.mjs';
import { logRequest, listLog } from '../src/ai/log.mjs';

const priv = { privateMode: true };
const open = { privateMode: false };
const demo = readDemoFile();
const categories = JSON.parse(readFileSync(new URL('../config/categories.json', import.meta.url), 'utf8'));
const askConfig = JSON.parse(readFileSync(new URL('../config/ask-functions.json', import.meta.url), 'utf8'));

// ---- what may go in ------------------------------------------------------------------------

test('categorize rejects a transaction object', () => assert.throws(() => buildRequest('categorize', { stores: ['A'], amountCents: 500 }, priv), AllowlistError));
test('ask-followup needs Private mode off', () => assert.throws(() => buildRequest('ask-followup', { question: 'q', functionName: 'safeToSpend', resultText: 'x' }, priv), AllowlistError));

test('private requests carry no demo secrets', () => {
  const notes = [...new Set(demo.transactions.map((t) => t.note).filter(Boolean))];
  const accountNames = demo.accounts.map((a) => a.name.toLowerCase());
  // Only spends are ever sent to be categorized; a transfer's store ("Move to savings") never is.
  for (const t of demo.transactions.filter((tx) => tx.kind === 'spend')) {
    for (const request of [
      buildRequest('categorize', { stores: [t.store] }, priv),
      buildRequest('ask', { question: 'how much on food?', month: '2026-12' }, priv),
    ]) {
      const sent = JSON.stringify(request.sent);
      const lower = sent.toLowerCase();
      for (const note of notes) assert.equal(sent.includes(note), false, `note "${note}"`);
      for (const name of accountNames) assert.equal(lower.includes(name), false, `account "${name}"`);
      assert.equal(sent.includes('$'), false, 'dollar sign');
      assert.equal(sent.includes(String(Math.abs(t.amountCents))), false, `amount ${t.amountCents}`);
    }
  }
});

test('every feature refuses a key it does not list', () => {
  const extras = { note: 'with roommate', accountName: 'Checking', amountCents: 599, date: '2026-12-01', balance: 10000, transactions: [] };
  const base = {
    categorize: { stores: ['Corner Market'] },
    ask: { question: 'q', month: '2026-12' },
    'ask-followup': { question: 'q', functionName: 'safeToSpend', resultText: 'You can safely spend $5.00.' },
    explain: { functionName: 'safeToSpend', resultText: 'You can safely spend $5.00.' },
  };
  for (const [feature, input] of Object.entries(base)) {
    assert.doesNotThrow(() => buildRequest(feature, input, open), feature);
    for (const [key, value] of Object.entries(extras)) {
      assert.throws(() => buildRequest(feature, { ...input, [key]: value }, open), AllowlistError, `${feature} + ${key}`);
    }
  }
});

test('ask cannot carry a result, and categorize cannot carry a question', () => {
  assert.throws(() => buildRequest('ask', { question: 'q', month: '2026-12', resultText: 'You spent $5.00' }, open), AllowlistError);
  assert.throws(() => buildRequest('categorize', { stores: ['A'], question: 'q' }, open), AllowlistError);
});

test('an unknown feature is refused', () => {
  assert.throws(() => buildRequest('summarize', { stores: ['A'] }, priv), AllowlistError);
  assert.throws(() => buildRequest(undefined, {}, priv), AllowlistError);
});

test('values are checked, not just keys', () => {
  const bad = [
    ['categorize', { stores: [] }], ['categorize', { stores: 'Corner Market' }], ['categorize', { stores: [5] }], ['categorize', { stores: [''] }],
    ['categorize', { stores: ['x'.repeat(101)] }], ['categorize', { stores: Array.from({ length: 26 }, (_, i) => `S${i}`) }],
    ['ask', { question: '', month: '2026-12' }], ['ask', { question: 'q', month: 'December' }], ['ask', { question: 'q' }], ['ask', { question: 'x'.repeat(301), month: '2026-12' }],
    ['explain', { functionName: 'dropTables', resultText: 'x' }], ['explain', { functionName: 'safeToSpend', resultText: '' }], ['explain', { functionName: 'safeToSpend', resultText: 'x'.repeat(601) }],
  ];
  for (const [feature, input] of bad) assert.throws(() => buildRequest(feature, input, open), AllowlistError, `${feature} ${JSON.stringify(input).slice(0, 60)}`);
  assert.throws(() => buildRequest('categorize', null, priv), AllowlistError);
  assert.throws(() => buildRequest('categorize', { stores: ['A'] }, undefined), AllowlistError);
  assert.throws(() => buildRequest('categorize', { stores: ['A'] }, { privateMode: 'yes' }), AllowlistError);
});

test('the error never repeats what was rejected', () => {
  try {
    buildRequest('categorize', { stores: ['A'], note: 'my secret note' }, priv);
    assert.fail('should have thrown');
  } catch (error) {
    assert.equal(error.message.includes('my secret note'), false);
  }
});

test('the input is not changed', () => {
  const input = { stores: ['  Corner Market  '] };
  buildRequest('categorize', input, priv);
  assert.deepEqual(input, { stores: ['  Corner Market  '] });
});

// ---- what goes out -------------------------------------------------------------------------

test('categorize: store names and the category list, nothing else', () => {
  const r = buildRequest('categorize', { stores: ['  Bean There Coffee ', 'Hilltop Grocery'] }, priv);
  assert.deepEqual(JSON.parse(r.prompt), ['Bean There Coffee', 'Hilltop Grocery']);
  for (const c of categories.spending) assert.ok(r.system.includes(c.id) && r.system.includes(c.name), c.id);
  assert.deepEqual(r.schema.properties.results.items.properties.categoryId.enum, categories.spending.map((c) => c.id));
  assert.deepEqual(r.sent, { system: r.system, prompt: r.prompt, schema: r.schema });
});

test('ask: the question, the month, the category list and the function list', () => {
  const r = buildRequest('ask', { question: 'How much did I spend on food last month?', month: '2026-12' }, priv);
  assert.equal(r.prompt, 'How much did I spend on food last month?');
  assert.ok(r.system.includes('2026-12'));
  const inJson = (s) => JSON.stringify(s).slice(1, -1); // the lists are sent as JSON, so quotes are escaped
  for (const f of askConfig.functions) assert.ok(r.system.includes(f.name) && r.system.includes(inJson(f.description)), f.name);
  for (const c of categories.spending) assert.ok(r.system.includes(c.id), c.id);
  assert.deepEqual(r.schema.properties.function.enum, [...askConfig.functions.map((f) => f.name), 'none']);
  assert.deepEqual(r.sent, { system: r.system, prompt: r.prompt, schema: r.schema });
});

test('ask: the answer templates stay on this computer', () => {
  const r = buildRequest('ask', { question: 'q', month: '2026-12' }, priv);
  for (const f of askConfig.functions) {
    for (const key of ['template', 'emptyTemplate', 'overTemplate', 'noIncomeTemplate', 'negativeTemplate']) {
      if (f[key]) assert.equal(r.system.includes(f[key]), false, `${f.name}.${key}`);
    }
  }
  assert.equal(r.system.includes(askConfig.fallback), false);
});

test('ask: the month format is told in words, not as a pattern', () => {
  const r = buildRequest('ask', { question: 'q', month: '2026-12' }, priv);
  assert.ok(r.system.includes('YYYY-MM'));
  assert.equal(r.system.includes('\\d'), false);
});

test('ask-followup (Private mode off): question, function, result text and monthly totals', () => {
  const input = {
    question: 'How much on food?', functionName: 'spendingByCategory', resultText: 'You spent $214.50 on groceries in November 2026.',
    monthTotals: [{ month: '2026-10', total: '$801.10' }, { month: '2026-11', total: '$841.03' }],
  };
  const r = buildRequest('ask-followup', input, open);
  const prompt = JSON.parse(r.prompt);
  assert.deepEqual(prompt, input);
  assert.deepEqual(r.schema.required, ['text']);
  assert.equal(r.system.toLowerCase().includes('never'), true);
  assert.deepEqual(r.sent, { system: r.system, prompt: r.prompt, schema: r.schema });
});

test('monthly totals have to be formatted money, not raw numbers', () => {
  const base = { question: 'q', functionName: 'safeToSpend', resultText: 'x' };
  assert.throws(() => buildRequest('ask-followup', { ...base, monthTotals: [{ month: '2026-11', total: 84103 }] }, open), AllowlistError);
  assert.throws(() => buildRequest('ask-followup', { ...base, monthTotals: [{ month: '2026-11', total: '841.03' }] }, open), AllowlistError);
  assert.throws(() => buildRequest('ask-followup', { ...base, monthTotals: [{ month: '2026-11', total: '$841.03', note: 'x' }] }, open), AllowlistError);
});

test('explain is refused while Private mode is on: a result holds amounts and dates', () => {
  assert.throws(() => buildRequest('explain', { functionName: 'safeToSpend', resultText: 'You can safely spend $1,445.22 until December 18, 2026.' }, priv), AllowlistError);
});

test('with Private mode off, explain sends just that one result', () => {
  const r = buildRequest('explain', { functionName: 'safeToSpend', resultText: 'You can safely spend $1,445.22 until December 18, 2026.' }, open);
  assert.deepEqual(JSON.parse(r.prompt), { functionName: 'safeToSpend', resultText: 'You can safely spend $1,445.22 until December 18, 2026.' });
  assert.deepEqual(r.schema.required, ['text']);
});

test('the system text tells Claude not to give investment advice or invent numbers', () => {
  const explain = buildRequest('explain', { functionName: 'safeToSpend', resultText: 'x' }, open).system.toLowerCase();
  assert.ok(explain.includes('investment'));
  assert.ok(explain.includes('number'));
});

// ---- the log -------------------------------------------------------------------------------

test('the log keeps every request, newest first', () => {
  const db = openDb();
  const first = buildRequest('categorize', { stores: ['Corner Market'] }, priv);
  logRequest(db, { provider: 'claude', feature: 'categorize', privateMode: true, sent: first.sent, received: { results: [] } });
  logRequest(db, { provider: 'claude', feature: 'ask', privateMode: false, sent: { system: 's', prompt: 'p' }, received: { error: 'unavailable' } });
  const rows = listLog(db);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.feature), ['ask', 'categorize']);
  assert.deepEqual(rows[0].sent, { system: 's', prompt: 'p' });
  assert.deepEqual(rows[0].received, { error: 'unavailable' });
  assert.equal(rows[0].privateMode, false);
  assert.equal(rows[1].privateMode, true);
  assert.equal(rows[1].provider, 'claude');
  assert.deepEqual(rows[1].sent, first.sent);
  assert.match(rows[0].at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['at', 'feature', 'id', 'privateMode', 'provider', 'received', 'sent']);
});

test('listLog respects its limit', () => {
  const db = openDb();
  for (let i = 0; i < 5; i++) logRequest(db, { provider: 'claude', feature: 'ask', privateMode: true, sent: { i }, received: {} });
  assert.equal(listLog(db, 2).length, 2);
  assert.deepEqual(listLog(db, 2).map((r) => r.sent.i), [4, 3]);
  assert.equal(listLog(db).length, 5);
  assert.throws(() => listLog(db, 0), RangeError);
  assert.throws(() => listLog(db, 'all'), RangeError);
});

test('logging a request never throws away the one before it', () => {
  const db = openDb();
  logRequest(db, { provider: 'claude', feature: 'ask', privateMode: true, sent: { a: 1 }, received: {} });
  assert.throws(() => logRequest(db, { provider: 'claude', feature: 'ask', privateMode: true, sent: undefined, received: {} }));
  assert.equal(listLog(db).length, 1);
});
