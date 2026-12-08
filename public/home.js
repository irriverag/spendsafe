import { h, clear, api, startPage, loadState, formatMoney, formatDate, categoryName, showError, flash, announceChange } from './app.js';

const $ = (id) => document.getElementById(id);
let state;

function renderSafe() {
  const s = state.safeToSpend;
  const until = s.noIncomeExpected ? 'over the next 30 days' : `until ${formatDate(s.horizonDate)}`;
  $('safe-until').textContent = until;
  $('safe-amount').textContent = formatMoney(s.amountCents);

  const note = $('safe-note');
  if (s.amountCents < 0) {
    note.hidden = false;
    clear(note,
      `Bills due before ${formatDate(s.horizonDate)} are ${formatMoney(-s.amountCents)} more than you have right now. `,
      'Some things to try: move money in from savings, add money you expect, or see which bills can wait. ',
      h('a', { href: '/budgets.html', text: 'Open bills and expected money' }));
  } else if (s.noIncomeExpected) {
    note.hidden = false;
    clear(note, 'No money is expected, so this has to last. ', h('a', { href: '/budgets.html', text: 'Add money you expect' }));
  } else {
    note.hidden = true;
  }

  const card = $('card-unbilled');
  card.hidden = s.unbilledCardCents <= 0;
  card.textContent = `Card spending not on a bill yet: ${formatMoney(s.unbilledCardCents)}`;
  card.title = 'You have spent this on your card, but it is not on a statement yet. It becomes a bill once the statement arrives.';

  const bills = s.bills.map((b) => h('li', { text: `${b.name}, due ${formatDate(b.dueDate)}: ${formatMoney(b.amountCents)}` }));
  clear($('safe-breakdown'),
    h('p', { text: 'Safe to spend is what is left of your checking account and cash after the bills you know about, until your next money arrives.' }),
    h('table', {},
      h('tbody', {},
        row('In checking and cash', formatMoney(s.spendableCents), 'Savings, your meal plan and credit cards are not counted.'),
        row(`Bills to pay before ${formatDate(s.horizonDate)}`, takeAway(s.billsCents), bills.length ? '' : 'None right now.'),
        row('Kept aside', takeAway(s.keepAsideCents), 'The cushion you chose in setup. Change it in Settings.'),
        row('Safe to spend', formatMoney(s.amountCents), ''))),
    bills.length ? h('ul', { class: 'plain' }, bills) : null);
}

const takeAway = (cents) => (cents === 0 ? formatMoney(0) : `-${formatMoney(cents)}`);

function row(label, value, explain) {
  return h('tr', {}, h('td', {}, label, explain ? h('div', { class: 'hint', text: explain }) : null), h('td', { class: 'num', text: value }));
}

function renderBudgets() {
  const box = $('budget-list');
  if (state.budgets.length === 0) {
    clear(box, h('p', { class: 'muted' }, 'No budgets yet. ', h('a', { href: '/budgets.html', text: 'Set a monthly limit' }), ' for the things you spend on most.'));
    return;
  }
  clear(box, h('ul', { class: 'plain' }, state.budgets.map((b) => {
    const over = b.spentCents > b.limitCents;
    return h('li', {},
      h('div', { class: 'row spread' }, h('strong', { text: categoryName(state, b.categoryId) }), h('span', { text: `${formatMoney(b.spentCents)} of ${formatMoney(b.limitCents)}` })),
      h('progress', { class: over ? 'over' : '', max: b.limitCents, value: Math.min(b.spentCents, b.limitCents), 'aria-label': `${categoryName(state, b.categoryId)} budget used` }),
      h('div', { class: 'hint', text: over
        ? `${formatMoney(b.spentCents - b.limitCents)} over this month. You can raise the limit or ease off here for a bit.`
        : `${formatMoney(b.limitCents - b.spentCents)} left this month.` }));
  })));
}

function renderBills() {
  const box = $('bill-list');
  const today = state.today;
  const items = [
    ...state.bills.filter((b) => !b.paid).map((b) => ({ ...b, kind: 'bill' })),
    // A statement shows until it is paid off (by transfers to the card), even once its due date has passed.
    ...state.cardStatements.filter((s) => s.amountDueCents > 0).map((s) => ({ id: `s${s.id}`, name: `${state.accounts.find((a) => a.id === s.accountId)?.name ?? 'Card'} statement`, amountCents: s.amountDueCents, dueDate: s.dueDate, kind: 'statement' })),
  ].sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0)).slice(0, 8);
  const next = state.nextIncome;
  clear(box,
    next ? h('p', { class: 'muted', text: `Next money: ${next.name}, ${formatDate(next.date)}` }) : null,
    items.length === 0 ? h('p', { class: 'muted' }, 'Nothing due soon. ', h('a', { href: '/budgets.html', text: 'Add a bill' })) : h('ul', { class: 'plain' }, items.map((item) => h('li', { class: 'row spread' },
      h('span', {}, h('strong', { text: item.name }), h('div', { class: 'hint', text: item.dueDate < today ? `Was due ${formatDate(item.dueDate)}` : `Due ${formatDate(item.dueDate)}` })),
      h('span', { class: 'row' }, h('span', { text: formatMoney(item.amountCents) }),
        item.kind === 'bill' ? h('button', { type: 'button', class: 'link', text: 'Mark paid', on: { click: () => markPaid(item.id) } }) : null)))));
}

async function markPaid(id) {
  try {
    await api('PATCH', `/api/bills/${id}`, { paid: true });
    flash('Marked as paid.');
    announceChange();
  } catch (error) {
    flash(error.message);
  }
}

function renderAsk() {
  const off = state.ai === 'off';
  const note = $('ai-note');
  note.hidden = !off;
  note.textContent = 'The AI helper is off. Sign in to Claude Code to turn it on. Everything else keeps working.';
  $('ask-input').disabled = off;
  $('ask-button').disabled = off;
}

async function ask(event) {
  event.preventDefault();
  const question = $('ask-input').value.trim();
  if (!question) return;
  const box = $('ask-answer');
  clear(box, h('p', { class: 'muted', text: 'Looking that up...' }));
  try {
    const answer = await api('POST', '/api/ai/ask', { question });
    clear(box,
      h('p', { text: answer.text }),
      // Explaining sends the answer itself (amounts, dates), so it is only offered with Private mode off.
      answer.source === 'template' && answer.functionName && !state.settings.privateMode
        ? h('button', { type: 'button', class: 'link', text: 'Explain with Claude', on: { click: () => explain(answer) } })
        : null,
      h('p', { class: 'hint', text: answer.source === 'fallback' ? 'The numbers always come from this computer, never from the AI.' : 'These numbers were worked out on this computer.' }));
  } catch (error) {
    showError(box, error);
    state = await loadState();
    renderAsk();
  }
}

async function explain(answer) {
  const box = $('ask-answer');
  try {
    const more = await api('POST', '/api/ai/explain', { functionName: answer.functionName, resultText: answer.resultText });
    box.append(h('p', { class: 'note', text: more.text }));
  } catch (error) {
    flash(error.message);
  }
}

async function render() {
  try {
    state = await loadState();
    renderSafe();
    renderBudgets();
    renderBills();
    renderAsk();
  } catch (error) {
    showError($('page-error'), error);
  }
}

state = await startPage();
if (state.setupDone) {
  $('ask-form').addEventListener('submit', ask);
  document.addEventListener('spendsafe:changed', render);
  await render();
}
