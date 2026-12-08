import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestApp } from './support/app.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PAGES = ['index.html', 'setup.html', 'transactions.html', 'budgets.html', 'settings.html'];
const html = (page) => readFileSync(join(PUBLIC, page), 'utf8');

let empty;
let demo;
before(async () => {
  empty = await startTestApp();
  demo = await startTestApp({ demo: true });
});
after(async () => {
  await empty.close();
  await demo.close();
});

test('GET / goes to setup until setup is done', async () => {
  const res = await fetch(`${empty.base}/`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/setup.html');
});

test('with the demo loaded GET / is the home page', async () => {
  const res = await fetch(`${demo.base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /Spendsafe/);
});

test('GET / is the home page once setup has been done by hand', async () => {
  const app = await startTestApp();
  try {
    await app.post('/api/setup', { housing: 'apartment', hasCreditCard: false, income: [] });
    assert.equal((await fetch(`${app.base}/`, { redirect: 'manual' })).status, 200);
  } finally {
    await app.close();
  }
});

test('the setup page itself is always reachable', async () => {
  assert.equal((await fetch(`${demo.base}/setup.html`)).status, 200);
  assert.equal((await fetch(`${empty.base}/setup.html`)).status, 200);
});

for (const page of PAGES) {
  test(`${page}: no inline script, no style attribute, no http`, () => {
    const text = html(page);
    assert.equal(/<script(?![^>]*\bsrc=)/i.test(text), false, 'inline <script>');
    assert.equal(/\sstyle\s*=/i.test(text), false, 'style= attribute');
    assert.equal(/<style[\s>]/i.test(text), false, '<style> element');
    assert.equal(/\son[a-z]+\s*=/i.test(text), false, 'inline event handler');
    assert.equal(/http/i.test(text), false, 'mentions http');
  });

  test(`${page}: basics (language, viewport, title, one h1, stylesheet, script)`, () => {
    const text = html(page);
    assert.match(text, /<html lang="en">/);
    assert.match(text, /<meta name="viewport"/);
    assert.match(text, /<title>[^<]+<\/title>/);
    assert.equal((text.match(/<h1[\s>]/g) ?? []).length, 1);
    assert.match(text, /<link rel="stylesheet" href="\/app\.css">/);
    assert.match(text, /<script type="module" src="\/[\w-]+\.js"><\/script>/);
  });

  test(`${page}: everything it links to exists and is served`, async () => {
    const text = html(page);
    const targets = [...text.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)].map((m) => m[1]);
    assert.ok(targets.length >= 3);
    for (const target of targets) {
      if (target.startsWith('/api/')) continue;
      assert.equal(existsSync(join(PUBLIC, target)), true, target);
      assert.equal((await fetch(demo.base + target)).status, 200, target);
    }
  });

  test(`${page}: is served with the strict CSP`, async () => {
    const res = await fetch(`${demo.base}/${page === 'index.html' ? '' : page}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  });
}

test('every page script is valid JavaScript', () => {
  const files = readdirSync(PUBLIC).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 6);
  for (const file of files) execFileSync(process.execPath, ['--check', join(PUBLIC, file)], { stdio: 'pipe' });
});

test('page scripts only import files from this app', () => {
  for (const file of readdirSync(PUBLIC).filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(join(PUBLIC, file), 'utf8');
    for (const m of text.matchAll(/from\s+'([^']+)'/g)) {
      assert.match(m[1], /^\.\/[\w-]+\.js$/, `${file} imports ${m[1]}`);
      assert.equal(existsSync(join(PUBLIC, m[1])), true, `${file} imports missing ${m[1]}`);
    }
  }
});

test('page scripts never build markup from text (no innerHTML, no eval)', () => {
  for (const file of readdirSync(PUBLIC).filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(join(PUBLIC, file), 'utf8');
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(text), false, file);
  }
});

test('the navigation on every page but setup reaches the other pages', () => {
  for (const page of PAGES.filter((p) => p !== 'setup.html')) {
    const text = html(page);
    for (const href of ['/', '/transactions.html', '/budgets.html', '/settings.html']) assert.ok(text.includes(`href="${href}"`), `${page} -> ${href}`);
    assert.ok(text.includes('id="quick-add-open"'), `${page} has the quick-add button`);
  }
});

test('the home page has the pieces the spec lists', () => {
  const text = html('index.html');
  for (const id of ['safe-amount', 'safe-breakdown', 'card-unbilled', 'budget-list', 'bill-list', 'ask-form', 'ai-note']) {
    assert.ok(text.includes(`id="${id}"`), id);
  }
});
