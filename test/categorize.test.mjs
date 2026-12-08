import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { loadDemo, readDemoFile } from '../src/demo.mjs';
import { storeKey, suggestCategory, learnRule } from '../src/categorize.mjs';
import { buildRequest } from '../src/ai/allowlist.mjs';
import { listLog } from '../src/ai/log.mjs';
import { AiUnavailableError } from '../src/ai/errors.mjs';
import { startTestApp } from './support/app.mjs';

/** A stand-in for Claude that records what it was sent. */
function fakeProvider(reply, { status = 'unknown' } = {}) {
  const provider = {
    name: 'claude',
    calls: [],
    status: () => status,
    async complete(request) {
      provider.calls.push(request);
      if (typeof reply === 'function') return reply(request);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return provider;
}
const answer = (categoryId) => ({ results: [{ store: 'x', categoryId }] });
const priv = { privateMode: true };

test('storeKey', () => {
  assert.equal(storeKey('  Bean  There COFFEE '), 'bean there coffee');
  assert.equal(storeKey('Joe\'s\tCoffee'), 'joe\'s coffee');
  assert.equal(storeKey('   '), '');
});

test('a saved rule answers without calling the provider', async () => {
  const db = openDb();
  learnRule(db, 'Joe\'s Coffee', 'coffee-snacks');
  const provider = fakeProvider(answer('groceries'));
  assert.deepEqual(await suggestCategory(db, 'JOE\'S  coffee', { provider, ...priv }), { categoryId: 'coffee-snacks', source: 'rule' });
  assert.equal(provider.calls.length, 0);
  assert.equal(listLog(db).length, 0, 'a rule hit sends nothing, so it logs nothing');
});

test('a new store goes to Claude and comes back as a category', async () => {
  const db = openDb();
  const provider = fakeProvider(answer('coffee-snacks'));
  assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider, ...priv }), { categoryId: 'coffee-snacks', source: 'ai' });
  assert.equal(provider.calls.length, 1);
});

test('what Claude is sent is exactly the allowlisted request', async () => {
  const db = openDb();
  const provider = fakeProvider(answer('coffee-snacks'));
  await suggestCategory(db, '  Bean There Coffee ', { provider, ...priv });
  const expected = buildRequest('categorize', { stores: ['Bean There Coffee'] }, priv);
  assert.deepEqual(provider.calls[0], { system: expected.system, prompt: expected.prompt, schema: expected.schema });
});

test('a provider answer with an unknown category id gives no suggestion', async () => {
  const db = openDb();
  for (const bad of ['not-a-category', 'paycheck', '', null, 5]) {
    const provider = fakeProvider(answer(bad));
    assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider, ...priv }), { categoryId: null, source: 'none' }, String(bad));
  }
});

test('answers in the wrong shape give no suggestion', async () => {
  const db = openDb();
  for (const bad of [{}, { results: [] }, { results: 'groceries' }, { results: [{ store: 'x' }] }, { category: 'groceries' }, { results: [null] }]) {
    assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider: fakeProvider(bad), ...priv }), { categoryId: null, source: 'none' }, JSON.stringify(bad));
  }
});

test('a provider that throws AiUnavailableError gives no suggestion', async () => {
  const db = openDb();
  const provider = fakeProvider(new AiUnavailableError('offline'));
  assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider, ...priv }), { categoryId: null, source: 'none' });
});

test('any other failure inside the provider is also just no suggestion', async () => {
  const db = openDb();
  assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider: fakeProvider(new Error('bug')), ...priv }), { categoryId: null, source: 'none' });
});

test('no provider, or one that is off, means no call and no suggestion', async () => {
  const db = openDb();
  assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider: null, ...priv }), { categoryId: null, source: 'none' });
  const off = fakeProvider(answer('groceries'), { status: 'off' });
  assert.deepEqual(await suggestCategory(db, 'Bean There Coffee', { provider: off, ...priv }), { categoryId: null, source: 'none' });
  assert.equal(off.calls.length, 0);
});

test('an empty or oversized store name never reaches Claude', async () => {
  const db = openDb();
  const provider = fakeProvider(answer('groceries'));
  for (const store of ['', '   ', 'x'.repeat(101), undefined]) {
    assert.deepEqual(await suggestCategory(db, store, { provider, ...priv }), { categoryId: null, source: 'none' });
  }
  assert.equal(provider.calls.length, 0);
});

test('every AI call is logged, with what was sent and what came back', async () => {
  const db = openDb();
  await suggestCategory(db, 'Bean There Coffee', { provider: fakeProvider(answer('coffee-snacks')), privateMode: true });
  await suggestCategory(db, 'Hilltop Grocery', { provider: fakeProvider(new AiUnavailableError('offline')), privateMode: false });
  const [failed, ok] = listLog(db);
  assert.equal(ok.feature, 'categorize');
  assert.equal(ok.provider, 'claude');
  assert.equal(ok.privateMode, true);
  assert.deepEqual(ok.received, answer('coffee-snacks'));
  assert.equal(JSON.parse(ok.sent.prompt)[0], 'Bean There Coffee');
  assert.equal(failed.privateMode, false);
  assert.deepEqual(failed.received, { error: 'AiUnavailableError' });
  assert.equal(JSON.parse(failed.sent.prompt)[0], 'Hilltop Grocery');
});

test('learnRule keeps the latest choice and rejects nonsense', async () => {
  const db = openDb();
  learnRule(db, 'Corner Market', 'groceries');
  learnRule(db, ' corner  MARKET ', 'coffee-snacks');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM category_rules').get().n, 1);
  assert.deepEqual(await suggestCategory(db, 'Corner Market', { provider: null, ...priv }), { categoryId: 'coffee-snacks', source: 'rule' });
  assert.throws(() => learnRule(db, 'Corner Market', 'not-a-category'), RangeError);
  assert.throws(() => learnRule(db, 'Corner Market', 'paycheck'), RangeError);
  assert.throws(() => learnRule(db, '   ', 'groceries'), RangeError);
});

// ---- over HTTP -------------------------------------------------------------------------------

test('POST /api/ai/categorize returns the suggestion', async () => {
  const provider = fakeProvider(answer('groceries'));
  const app = await startTestApp({ demo: true, ai: provider });
  try {
    const res = await app.post('/api/ai/categorize', { store: 'Hilltop Grocery' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { categoryId: 'groceries', source: 'ai' });
    const [entry] = listLog(app.db);
    assert.equal(entry.privateMode, true, 'Private mode is on in the demo and that is what was logged');
    const sent = JSON.stringify(provider.calls[0]);
    for (const t of readDemoFile().transactions.filter((tx) => tx.note)) assert.equal(sent.includes(t.note), false);
    assert.equal(sent.includes('$'), false);
  } finally {
    await app.close();
  }
});

test('the API still answers 200 when Claude is down, and when there is no provider at all', async () => {
  for (const ai of [fakeProvider(new AiUnavailableError('offline')), null]) {
    const app = await startTestApp({ demo: true, ai });
    try {
      const res = await app.post('/api/ai/categorize', { store: 'Hilltop Grocery' });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { categoryId: null, source: 'none' });
    } finally {
      await app.close();
    }
  }
});

test('categorize refuses a body with anything but a store', async () => {
  const app = await startTestApp({ demo: true, ai: fakeProvider(answer('groceries')) });
  try {
    for (const body of [{}, { store: '' }, { store: 5 }, { store: 'A', amountCents: 500 }, { store: 'A', note: 'x' }, { store: 'x'.repeat(101) }]) {
      assert.equal((await app.post('/api/ai/categorize', body)).status, 400, JSON.stringify(body));
    }
  } finally {
    await app.close();
  }
});

test('POST /api/rules teaches a rule that runs before Claude next time', async () => {
  const provider = fakeProvider(answer('groceries'));
  const app = await startTestApp({ demo: true, ai: provider });
  try {
    assert.equal((await app.post('/api/rules', { store: 'Joe\'s Coffee', categoryId: 'coffee-snacks' })).status, 201);
    const res = await app.post('/api/ai/categorize', { store: 'joe\'s coffee' });
    assert.deepEqual(res.json, { categoryId: 'coffee-snacks', source: 'rule' });
    assert.equal(provider.calls.length, 0);
    assert.equal((await app.post('/api/rules', { store: 'Joe\'s Coffee', categoryId: 'nope' })).status, 400);
    assert.equal((await app.post('/api/rules', { store: 'Joe\'s Coffee', categoryId: 'paycheck' })).status, 400);
    assert.equal((await app.post('/api/rules', { store: '  ', categoryId: 'groceries' })).status, 400);
    assert.equal((await app.post('/api/rules', { store: 'A', categoryId: 'groceries', extra: 1 })).status, 400);
  } finally {
    await app.close();
  }
});

test('turning Private mode off is what gets logged afterwards', async () => {
  const app = await startTestApp({ demo: true, ai: fakeProvider(answer('groceries')) });
  try {
    await app.patch('/api/settings', { privateMode: false, confirmed: true });
    await app.post('/api/ai/categorize', { store: 'Hilltop Grocery' });
    assert.equal(listLog(app.db)[0].privateMode, false);
  } finally {
    await app.close();
  }
});
