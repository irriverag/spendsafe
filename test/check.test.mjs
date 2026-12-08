import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from '../src/check.mjs';
import { AiUnavailableError } from '../src/ai/errors.mjs';

const OK = 'OK: Spendsafe is ready';
const AI_ON = 'AI: Claude Code signed in';
const AI_OFF = 'AI: off (sign in to Claude Code to turn on AI features)';

function fakeProvider(reply) {
  const provider = {
    name: 'claude',
    calls: [],
    status: () => 'unknown',
    async complete(request) {
      provider.calls.push(request);
      if (typeof reply === 'function') return reply(request);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return provider;
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'spendsafe-check-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A port nothing is listening on (asked for, then given back). */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function run(options) {
  const lines = [];
  const code = await check({ print: (line) => lines.push(line), port: await freePort(), ...options });
  return { code, lines };
}

test('with a provider that throws, check reports AI off and still exits 0', async () => {
  const { dir, cleanup } = scratch();
  try {
    const provider = fakeProvider(new AiUnavailableError('signed out'));
    const { code, lines } = await run({ dataDir: join(dir, 'data'), provider });
    assert.deepEqual(lines, [OK, AI_OFF]);
    assert.equal(code, 0);
    assert.equal(provider.calls.length, 1);
  } finally {
    cleanup();
  }
});

test('any other failure inside the provider also means AI off', async () => {
  const { dir, cleanup } = scratch();
  try {
    const { code, lines } = await run({ dataDir: join(dir, 'data'), provider: fakeProvider(new Error('bug')) });
    assert.deepEqual(lines, [OK, AI_OFF]);
    assert.equal(code, 0);
  } finally {
    cleanup();
  }
});

test('with a provider that answers, check reports Claude Code signed in, after one tiny made-up request', async () => {
  const { dir, cleanup } = scratch();
  try {
    const provider = fakeProvider({ results: [{ store: 'Corner Cafe', categoryId: 'coffee-snacks' }] });
    const { code, lines } = await run({ dataDir: join(dir, 'data'), provider });
    assert.deepEqual(lines, [OK, AI_ON]);
    assert.equal(code, 0);
    assert.equal(provider.calls.length, 1);
    const sent = JSON.stringify(provider.calls[0]);
    assert.equal(sent.includes('$'), false, 'no amounts');
    assert.equal(JSON.parse(provider.calls[0].prompt).length, 1, 'one store name and nothing else');
  } finally {
    cleanup();
  }
});

test('an answer that is not a JSON object means AI off', async () => {
  const { dir, cleanup } = scratch();
  try {
    for (const reply of [null, 5, 'yes', [1]]) {
      const { lines } = await run({ dataDir: join(dir, 'data'), provider: fakeProvider(reply) });
      assert.deepEqual(lines, [OK, AI_OFF], String(reply));
    }
  } finally {
    cleanup();
  }
});

test('a provider that never answers is given up on after the time limit', async () => {
  const { dir, cleanup } = scratch();
  try {
    const provider = fakeProvider(() => new Promise(() => {}));
    const started = Date.now();
    const { code, lines } = await run({ dataDir: join(dir, 'data'), provider, aiTimeoutMs: 50 });
    assert.deepEqual(lines, [OK, AI_OFF]);
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 5000);
  } finally {
    cleanup();
  }
});

test('check creates data/ if it is missing, and leaves what is already in it alone', async () => {
  const { dir, cleanup } = scratch();
  try {
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, 'keep.txt'), 'untouched');
    await run({ dataDir, provider: fakeProvider(new Error('x')) });
    assert.deepEqual(readdirSync(dataDir), ['keep.txt'], 'the probe file is removed again');
    assert.equal(readFileSync(join(dataDir, 'keep.txt'), 'utf8'), 'untouched');

    const fresh = join(dir, 'new', 'data');
    const { code } = await run({ dataDir: fresh, provider: fakeProvider(new Error('x')) });
    assert.equal(code, 0);
    assert.deepEqual(readdirSync(fresh), []);
  } finally {
    cleanup();
  }
});

test('if data/ cannot be written, check fails with exit 1 and does not go on to the AI check', async () => {
  const { dir, cleanup } = scratch();
  try {
    const dataDir = join(dir, 'data');
    writeFileSync(dataDir, 'a file is where the folder should be');
    const provider = fakeProvider({});
    const { code, lines } = await run({ dataDir, provider });
    assert.equal(code, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^FAIL: .*data folder/);
    assert.equal(provider.calls.length, 0);
  } finally {
    cleanup();
  }
});

test('if the port is taken, check fails with exit 1 and says Spendsafe may already be running', async () => {
  const { dir, cleanup } = scratch();
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  try {
    const port = blocker.address().port;
    const provider = fakeProvider({});
    const lines = [];
    const code = await check({ print: (l) => lines.push(l), port, dataDir: join(dir, 'data'), provider });
    assert.equal(code, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`^FAIL: Port ${port} is already in use\\. Is Spendsafe already running\\?`));
    assert.equal(provider.calls.length, 0);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
    cleanup();
  }
});

test('start.cmd and the npm scripts are the ones the setup steps use', () => {
  const cmd = readFileSync(new URL('../start.cmd', import.meta.url), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(cmd.filter((l) => !/^@?echo off$/i.test(l)), [
    'cd /d "%~dp0"',
    'start "" http://127.0.0.1:4380',
    'node --no-warnings src\\server.mjs',
  ]);
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts.check, 'node --no-warnings src/check.mjs');
  assert.equal(scripts.start, 'node --no-warnings src/server.mjs');
});
