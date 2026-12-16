import { h, clear, api, startPage, loadState, formatAmount, formatDate, formatMoney, categoryName, accountName, showError, flash, announceChange } from './app.js';

const $ = (id) => document.getElementById(id);
let state;

function amountText(t) {
  const unit = state.accounts.find((a) => a.id === t.accountId)?.unit ?? 'usd';
  if (t.kind === 'spend') return `-${formatAmount(Math.abs(t.amountCents), unit)}`;
  if (t.kind === 'income') return `+${formatAmount(t.amountCents, unit)}`;
  return formatAmount(t.amountCents, unit);
}

async function render() {
  try {
    state = await loadState();
    const month = $('month').value;
    const list = await api('GET', `/api/transactions?month=${month}`);
    // Swipes are not money, so only accounts kept in dollars count toward "Spent in total".
    const inDollars = (t) => (state.accounts.find((a) => a.id === t.accountId)?.unit ?? 'usd') === 'usd';
    const spent = list.filter((t) => t.kind === 'spend' && inDollars(t)).reduce((sum, t) => sum - t.amountCents, 0);
    $('tx-summary').textContent = list.length
      ? `${list.length} item${list.length === 1 ? '' : 's'} this month. Spent in total: ${formatMoney(spent)}.`
      : '';
    $('tx-empty').hidden = list.length > 0;
    clear($('tx-body'), list.map((t) => h('tr', {},
      h('td', { text: formatDate(t.date) }),
      h('td', {}, t.store || (t.kind === 'transfer' ? 'Transfer' : '(no name)'), t.recurringId ? h('div', { class: 'hint', text: 'Repeats' }) : null, t.note ? h('div', { class: 'hint', text: t.note }) : null),
      h('td', { text: t.kind === 'transfer' ? '' : categoryName(state, t.categoryId) }),
      h('td', { text: t.kind === 'transfer' ? `${accountName(state, t.accountId)} to ${accountName(state, t.transferAccountId)}` : accountName(state, t.accountId) }),
      h('td', { class: 'num', text: amountText(t) }),
      h('td', { class: 'row' },
        h('button', { type: 'button', class: 'link', text: 'Edit', on: { click: () => document.dispatchEvent(new CustomEvent('spendsafe:edit', { detail: t })) } }),
        h('button', { type: 'button', class: 'link', text: 'Delete', on: { click: () => remove(t) } })))));
  } catch (error) {
    showError($('page-error'), error);
  }
}

async function remove(t) {
  if (!confirm(`Delete "${t.store || 'this item'}" for ${amountText(t)}? This cannot be undone.`)) return;
  try {
    await api('DELETE', `/api/transactions/${t.id}`);
    flash('Deleted.');
    announceChange();
  } catch (error) {
    flash(error.message);
  }
}

state = await startPage();
if (state.setupDone) {
  $('month').value = state.today.slice(0, 7);
  $('month').addEventListener('change', () => { if ($('month').value) render(); });
  document.addEventListener('spendsafe:changed', render);
  await render();
}
