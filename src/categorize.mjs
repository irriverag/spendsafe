// Auto-categorize: guess a spending category from a store name.
// Saved rules answer first and send nothing anywhere. Only a store name nobody has taught the app
// goes to Claude, and only as a store name: buildRequest() refuses anything else.
// Claude's answer is checked against the real category list before it is used, and the
// student always confirms it, so a wrong or missing answer costs nothing.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { buildRequest, logRequest } from './ai/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const categories = JSON.parse(readFileSync(join(ROOT, 'config', 'categories.json'), 'utf8'));
const SPENDING_IDS = new Set(categories.spending.map((c) => c.id));

const MAX_STORE = 100;
const NONE = Object.freeze({ categoryId: null, source: 'none' });

const answerShape = z.object({
  results: z.array(z.object({ store: z.string(), categoryId: z.string() })).min(1),
});

/** The form of a store name that rules are saved under: trimmed, one space between words, lower case. */
export function storeKey(store) {
  return String(store ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Remember that this store is this category. The latest choice wins. */
export function learnRule(db, store, categoryId) {
  const key = storeKey(store);
  if (key === '' || key.length > MAX_STORE) throw new RangeError('Enter a store name of up to 100 letters.');
  if (!SPENDING_IDS.has(categoryId)) throw new RangeError('Choose one of the spending categories.');
  db.prepare('INSERT OR REPLACE INTO category_rules (store_key, category_id) VALUES (?, ?)').run(key, categoryId);
}

/**
 * Returns { categoryId, source } where source is 'rule', 'ai' or 'none'.
 * Never throws because of the AI: if Claude is off, offline or confused, the answer is 'none'.
 * Private mode is treated as on unless it is exactly `false`.
 */
export async function suggestCategory(db, store, { provider = null, privateMode = true } = {}) {
  if (typeof store !== 'string') return NONE;
  const key = storeKey(store);
  if (key === '' || key.length > MAX_STORE) return NONE;

  const rule = db.prepare('SELECT category_id FROM category_rules WHERE store_key = ?').get(key);
  if (rule && SPENDING_IDS.has(rule.category_id)) return { categoryId: rule.category_id, source: 'rule' };

  if (!provider || provider.status() === 'off') return NONE;

  const isPrivate = privateMode !== false;
  const request = buildRequest('categorize', { stores: [store.trim().replace(/\s+/g, ' ')] },{ privateMode: isPrivate });
  const record = (received) => logRequest(db, { provider: provider.name, feature: 'categorize', privateMode: isPrivate, sent: request.sent, received });

  let answer;
  try {
    answer = await provider.complete({ system: request.system, prompt: request.prompt, schema: request.schema });
  } catch (error) {
    record({ error: error?.name ?? 'Error' });
    return NONE;
  }
  record(answer);

  const parsed = answerShape.safeParse(answer);
  const categoryId = parsed.success ? parsed.data.results[0].categoryId : null;
  return categoryId !== null && SPENDING_IDS.has(categoryId) ? { categoryId, source: 'ai' } : NONE;
}
