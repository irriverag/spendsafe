// Quick-add: amount, store, category, optional note. Opens from the Add button or the N key.
// The amount box is focused on open and Enter saves. The date is left to the server (today,
// local time) unless the student picks another day.

import { h, clear, api, flash, announceChange } from './app.js';

const KINDS = [['spend', 'Spend'], ['income', 'Income'], ['transfer', 'Transfer']];
const LAST_ACCOUNT = 'spendsafe.lastAccount';

let dialog;
let els;
let state;
let editing = null;
let recent = { spend: [], income: [] };
let recentAccount;
let categoryTouched = false;
let suggestSeq = 0;
let suggestedFor = '';

const currentKind = () => dialog.querySelector('input[name="kind"]:checked').value;
const isTyping = (el) => el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);

export function installQuickAdd() {
  if (dialog) return;
  build();
  document.getElementById('quick-add-open')?.addEventListener('click', () => openQuickAdd());
  document.addEventListener('keydown', (event) => {
    if (event.key.toLowerCase() !== 'n' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTyping(event.target) || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    openQuickAdd();
  });
  document.addEventListener('spendsafe:edit', (event) => openQuickAdd({ transaction: event.detail }));
}

function build() {
  els = {
    title: h('h2', { id: 'qa-title', text: 'Add' }),
    amount: h('input', { id: 'qa-amount', name: 'amount', inputmode: 'decimal', autocomplete: 'off', required: true, placeholder: '12.50' }),
    store: h('input', { id: 'qa-store', name: 'store', autocomplete: 'off', placeholder: 'Where did it go?' }),
    category: h('select', { id: 'qa-category' }),
    hint: h('p', { class: 'hint', id: 'qa-hint' }),
    account: h('select', { id: 'qa-account' }),
    to: h('select', { id: 'qa-to' }),
    date: h('input', { id: 'qa-date', type: 'date' }),
    note: h('input', { id: 'qa-note', maxlength: '500', autocomplete: 'off' }),
    message: h('div', { id: 'qa-message', 'aria-live': 'polite' }),
    amountLabel: h('label', { for: 'qa-amount', text: 'Amount' }),
    storeLabel: h('label', { for: 'qa-store', text: 'Store' }),
    accountLabel: h('label', { for: 'qa-account', text: 'Account' }),
  };
  els.categoryRow = h('div', {}, h('label', { for: 'qa-category', text: 'Category' }), els.category, els.hint);
  els.toRow = h('div', { hidden: true }, h('label', { for: 'qa-to', text: 'To account' }), els.to);

  const kinds = h('fieldset', {}, h('legend', { text: 'What is it?' }),
    h('div', { class: 'row' }, KINDS.map(([value, label]) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name: 'kind', value, checked: value === 'spend', on: { change: onKindChange } }), label))));

  const form = h('form', { method: 'dialog', id: 'qa-form', on: { submit: onSubmit } },
    els.title, kinds,
    els.amountLabel, els.amount,
    els.storeLabel, els.store,
    els.categoryRow,
    els.accountLabel, els.account,
    els.toRow,
    h('label', { for: 'qa-date', text: 'Date' }), els.date, h('p', { class: 'hint', text: 'Leave empty for today.' }),
    h('label', { for: 'qa-note', text: 'Note (optional, stays on this computer)' }), els.note,
    els.message,
    h('div', { class: 'row' },
      h('button', { type: 'submit', class: 'primary', text: 'Save' }),
      h('button', { type: 'button', text: 'Cancel', on: { click: () => dialog.close() } })));

  dialog = h('dialog', { id: 'quick-add', 'aria-labelledby': 'qa-title' }, form);
  document.body.append(dialog);

  // On leaving the box, not while typing: a half-typed name must never be sent to Claude.
  els.store.addEventListener('change', suggest);
  els.category.addEventListener('change', () => {
    categoryTouched = true;
    els.hint.textContent = '';
  });
}

async function openQuickAdd({ transaction = null } = {}) {
  editing = transaction;
  try {
    state = await api('GET', '/api/state');
    const thisMonth = state.today.slice(0, 7);
    const [y, m] = thisMonth.split('-').map(Number);
    const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    const lists = await Promise.all([thisMonth, previous].map((mo) => api('GET', `/api/transactions?month=${mo}`)));
    recent = { spend: [], income: [] };
    for (const t of lists.flat()) {
      if (t.kind === 'transfer' || !t.categoryId) continue;
      if (!recent[t.kind].includes(t.categoryId)) recent[t.kind].push(t.categoryId);
    }
    recentAccount = lists.flat().find((t) => t.kind !== 'transfer')?.accountId;
  } catch (error) {
    flash(error.message);
    return;
  }
  reset();
  if (!dialog.open) dialog.showModal();
  els.amount.focus();
}

function reset() {
  categoryTouched = false;
  suggestedFor = '';
  suggestSeq += 1; // an answer still on its way belongs to the previous entry
  els.message.textContent = '';
  els.hint.textContent = '';
  const t = editing;
  els.title.textContent = t ? 'Edit' : 'Add';
  dialog.querySelector(`input[name="kind"][value="${t ? t.kind : 'spend'}"]`).checked = true;

  const accountOptions = (select) => clear(select, state.accounts.map((a) => h('option', { value: a.id, text: a.name })));
  accountOptions(els.account);
  accountOptions(els.to);
  const saved = localStorage.getItem(LAST_ACCOUNT);
  const firstChoice = [saved, recentAccount].find((id) => state.accounts.some((a) => a.id === id));
  els.account.value = t ? t.accountId : (firstChoice ?? state.accounts.find((a) => a.type === 'checking')?.id ?? state.accounts[0]?.id);
  els.to.value = t?.transferAccountId ?? state.accounts.find((a) => a.id !== els.account.value)?.id ?? '';

  const unit = state.accounts.find((a) => a.id === els.account.value)?.unit;
  els.amount.value = t ? typedAmount(Math.abs(t.amountCents), unit) : '';
  els.store.value = t?.store ?? '';
  els.note.value = t?.note ?? '';
  els.date.value = t?.date ?? '';
  // Start with no category: only the transaction being edited may bring one along, never the
  // last one saved (that would quietly file a new purchase, and teach a rule, under the wrong one).
  els.category.value = '';
  onKindChange();
  if (t?.categoryId) els.category.value = t.categoryId;
}

function typedAmount(cents, unit) {
  return unit === 'swipes' ? String(cents) : `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function onKindChange() {
  const kind = currentKind();
  els.categoryRow.hidden = kind === 'transfer';
  els.toRow.hidden = kind !== 'transfer';
  els.storeLabel.textContent = kind === 'income' ? 'Where from?' : kind === 'transfer' ? 'What for? (optional)' : 'Store';
  els.accountLabel.textContent = kind === 'transfer' ? 'From account' : 'Account';
  const keep = els.category.value;
  const list = kind === 'income' ? state.categories.income : state.categories.spending;
  const options = [h('option', { value: '', text: 'Pick a category' })];
  const recents = recent[kind === 'income' ? 'income' : 'spend'].filter((id) => list.some((c) => c.id === id)).slice(0, 5);
  if (recents.length) {
    options.push(h('optgroup', { label: 'Recent' }, recents.map((id) => h('option', { value: id, text: list.find((c) => c.id === id).name }))));
  }
  const groups = [...new Set(list.map((c) => c.group ?? 'Income'))];
  for (const group of groups) {
    options.push(h('optgroup', { label: group }, list.filter((c) => (c.group ?? 'Income') === group).map((c) => h('option', { value: c.id, text: c.name }))));
  }
  clear(els.category, options);
  if (list.some((c) => c.id === keep)) els.category.value = keep;
}

async function suggest() {
  const store = els.store.value.trim();
  if (currentKind() !== 'spend' || store.length < 2 || categoryTouched || store === suggestedFor) return;
  suggestedFor = store;
  const seq = ++suggestSeq;
  try {
    const answer = await api('POST', '/api/ai/categorize', { store });
    if (seq !== suggestSeq || categoryTouched || !answer.categoryId) return;
    els.category.value = answer.categoryId;
    els.hint.textContent = answer.source === 'rule' ? 'Same as last time.' : 'Suggested from the store name. Change it if it is not right.';
  } catch {
    // AI is off or there is no internet: the student just picks a category.
  }
}

async function onSubmit(event) {
  event.preventDefault();
  const kind = currentKind();
  const body = { kind, accountId: els.account.value, amount: els.amount.value, store: els.store.value, note: els.note.value };
  body.categoryId = kind === 'transfer' ? null : (els.category.value || null);
  body.transferAccountId = kind === 'transfer' ? els.to.value : null;
  if (els.date.value) body.date = els.date.value;
  try {
    if (editing) await api('PATCH', `/api/transactions/${editing.id}`, body);
    else await api('POST', '/api/transactions', body);
  } catch (error) {
    els.message.replaceChildren(h('p', { class: 'error', role: 'alert', text: error.message }));
    return;
  }
  localStorage.setItem(LAST_ACCOUNT, body.accountId);
  if (kind === 'spend' && body.store.trim() && body.categoryId) {
    api('POST', '/api/rules', { store: body.store, categoryId: body.categoryId }).catch(() => {});
  }
  dialog.close();
  flash(editing ? 'Saved your changes.' : 'Added.');
  announceChange();
}
