import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestApp, rawRequest } from './support/app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let app;
before(async () => { app = await startTestApp({ demo: true }); });
after(async () => { await app.close(); });

test('listens on 127.0.0.1 only', () => {
  assert.equal(app.server.address().address, '127.0.0.1');
});

test('rejects a foreign Host header', async () => {
  for (const host of ['evil.example', `evil.example:${app.port}`, `127.0.0.1.evil.example:${app.port}`, `localhost.evil.example:${app.port}`, '127.0.0.1:1']) {
    const res = await rawRequest({ port: app.port, headers: { Host: host } });
    assert.equal(res.status, 403, host);
  }
});

test('accepts 127.0.0.1 and localhost with the real port', async () => {
  for (const host of [`127.0.0.1:${app.port}`, `localhost:${app.port}`]) {
    const res = await rawRequest({ port: app.port, headers: { Host: host } });
    assert.equal(res.status, 200, host);
  }
});

test('a rejected Host gets no data', async () => {
  const res = await rawRequest({ port: app.port, headers: { Host: 'evil.example' } });
  assert.equal(res.text.includes('safeToSpend'), false);
});

test('rejects form posts', async () => {
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
    const res = await app.api('POST', '/api/transactions', 'kind=spend', { 'Content-Type': type });
    assert.equal(res.status, 415, type);
  }
});

test('a post with no content type is rejected too', async () => {
  const res = await rawRequest({ port: app.port, method: 'POST', path: '/api/demo/load', headers: { Host: `127.0.0.1:${app.port}` } });
  assert.equal(res.status, 415);
});

test('a delete needs the JSON content type as well', async () => {
  const res = await rawRequest({ port: app.port, method: 'DELETE', path: '/api/transactions/demo-0001', headers: { Host: `127.0.0.1:${app.port}` } });
  assert.equal(res.status, 415);
});

test('accepts JSON with a charset', async () => {
  const res = await app.api('POST', '/api/settings-check', {}, { 'Content-Type': 'application/json; charset=utf-8' });
  assert.equal(res.status, 404);
});

test('sends a strict CSP', async () => {
  const res = await app.get('/api/state');
  const csp = res.headers.get('content-security-policy');
  assert.ok(csp.includes("default-src 'self'"));
  assert.equal(/https?:/.test(csp), false);
  for (const part of ["script-src 'self'", "style-src 'self'", "connect-src 'self'", "frame-ancestors 'none'"]) assert.ok(csp.includes(part), part);
});

test('API responses are not cached and not sniffed', async () => {
  const res = await app.get('/api/state');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('unknown API paths are a JSON 404', async () => {
  const res = await app.get('/api/nothing-here');
  assert.equal(res.status, 404);
  assert.equal(typeof res.json.error, 'string');
});

test('broken JSON is a plain 400, not a stack trace', async () => {
  const res = await app.api('POST', '/api/transactions', '{ nope');
  assert.equal(res.status, 400);
  assert.equal(res.text.includes(' at '), false);
});

test('card payment is a transfer, not spending', async () => {
  const before = (await app.get('/api/state')).json;
  const res = await app.post('/api/transactions', { kind: 'transfer', accountId: 'checking', transferAccountId: 'card', amount: '50', date: '2026-12-14' });
  assert.equal(res.status, 201);
  const after = (await app.get('/api/state')).json;
  assert.deepEqual(after.budgets, before.budgets);
  assert.equal(after.balances.checking, before.balances.checking - 5000);
  assert.equal(after.balances.card, before.balances.card + 5000);
});

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(mjs|js|html|css)$/.test(name)) out.push(full);
  }
  return out;
}
function withoutComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

test('no outside hosts in code', () => {
  const aiDir = join(ROOT, 'src', 'ai') + sep;
  const found = [];
  for (const base of ['src', 'public']) {
    const dir = join(ROOT, base);
    if (!existsSync(dir)) continue;
    for (const file of sourceFiles(dir)) {
      if (file.startsWith(aiDir)) continue;
      for (const m of withoutComments(readFileSync(file, 'utf8')).matchAll(/https?:\/\/([^\s'"`)<>/:]+)/g)) {
        const host = m[1];
        if (host === '127.0.0.1' || host === 'localhost' || host === 'www.w3.org') continue; // this app itself, XML namespaces
        found.push(`${relative(ROOT, file)}: ${m[0]}`);
      }
    }
  }
  assert.deepEqual(found, []);
});

test('the outside-hosts scan would catch a real URL', () => {
  const sample = "fetch('https://api.example.com/x'); // see https://docs.example.com";
  const hits = [...withoutComments(sample).matchAll(/https?:\/\/([^\s'"`)<>/:]+)/g)].map((m) => m[1]);
  assert.deepEqual(hits, ['api.example.com']);
});

test('start() still listens when posting repeating bills fails at startup', async (t) => {
  const { openDb } = await import('../src/db.mjs');
  const { start } = await import('../src/server.mjs');
  const db = openDb();
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('checking', 'Checking', 'checking', 'usd', 0, '2026-01-01')").run();
  db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES ('r1', 'Gym', -2000, NULL, 'checking', 'monthly', '2026-01-01')").run();
  const errors = t.mock.method(console, 'error', () => {});
  // The first call (the startup post) gets an impossible date, so posting throws; every later call is a real day.
  let calls = 0;
  const today = () => (calls++ === 0 ? '2026-02-30' : '2026-12-14');
  const server = await start({ port: 0, db, today });
  try {
    assert.equal(calls, 1);
    assert.equal(errors.mock.callCount(), 1);
    assert.equal(errors.mock.calls[0].arguments[0], "Could not add today's repeating bills: Not a real calendar date: 2026-02-30");
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 0);
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(res.status, 200);
  } finally {
    await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
  }
});

test('start() posts due recurring items before the first request', async () => {
  const { openDb } = await import('../src/db.mjs');
  const { start } = await import('../src/server.mjs');
  const db = openDb();
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('checking', 'Checking', 'checking', 'usd', 0, '2026-12-01')").run();
  db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES ('r1', 'Gym', -2000, NULL, 'checking', 'monthly', '2026-12-01')").run();
  const server = await start({ port: 0, db, today: () => '2026-12-14' });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 1);
  } finally {
    await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
  }
});

test('the hourly timer posts what became due, using the day it runs on', async (t) => {
  const { openDb } = await import('../src/db.mjs');
  const { start } = await import('../src/server.mjs');
  const db = openDb();
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('checking', 'Checking', 'checking', 'usd', 0, '2026-12-01')").run();
  db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES ('r1', 'Gym', -2000, NULL, 'checking', 'monthly', '2026-12-15')").run();
  const posted = () => db.prepare('SELECT date, amount_cents, store FROM transactions ORDER BY date').all().map((r) => ({ ...r }));
  // Only setInterval is mocked, so the real server still listens; the timer must exist before start() runs.
  t.mock.timers.enable({ apis: ['setInterval'] });
  let day = '2026-12-14';
  const server = await start({ port: 0, db, today: () => day });
  try {
    assert.deepEqual(posted(), []); // nothing due at startup
    day = '2026-12-15'; // midnight passes while the app is open
    t.mock.timers.tick(60 * 60 * 1000 - 1);
    assert.deepEqual(posted(), []);
    t.mock.timers.tick(1);
    assert.deepEqual(posted(), [{ date: '2026-12-15', amount_cents: -2000, store: 'Gym' }]);
    t.mock.timers.tick(60 * 60 * 1000); // the next hour adds nothing twice
    assert.deepEqual(posted(), [{ date: '2026-12-15', amount_cents: -2000, store: 'Gym' }]);
  } finally {
    await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
  }
});
