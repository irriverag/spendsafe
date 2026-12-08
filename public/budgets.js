import { h, clear, api, startPage, loadState, formatMoney, formatDate, showError, flash, announceChange } from './app.js';

const $ = (id) => document.getElementById(id);
let state;

const SCHEDULES = [
  ['biweekly', 'Every 2 weeks'], ['weekly', 'Every week'], ['semimonthly', 'Twice a month (1st and 15th)'], ['monthly', 'Once a month'],
];

const input = (id, props = {}) => h('input', { id, autocomplete: 'off', ...props });
const field = (label, control) => h('div', {}, h('label', { for: control.id, text: label }), control);

function accountSelect(id, types) {
  const accounts = state.accounts.filter((a) => !types || types.includes(a.type));
  return h('select', { id }, accounts.map((a) => h('option', { value: a.id, text: a.name })));
}

/** Sends a form's values; on success clears the form and redraws, on failure shows the plain message. */
function wire(formId, errorId, path, collect) {
  $(formId).addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api('POST', path, collect());
      $(formId).reset();
      clear($(errorId));
      flash('Saved.');
      announceChange();
    } catch (error) {
      showError($(errorId), error);
    }
  });
}

function buildForms() {
  clear($('bill-fields'),
    field('What is it?', input('bill-name', { required: true, maxlength: '120', placeholder: 'Phone bill' })),
    field('Amount', input('bill-amount', { required: true, inputmode: 'decimal', placeholder: '35.00' })),
    field('Due date', input('bill-due', { type: 'date', required: true })));
  wire('bill-form', 'bill-error', '/api/bills', () => ({
    name: $('bill-name').value, amount: $('bill-amount').value, dueDate: $('bill-due').value,
  }));

  clear($('expected-fields'),
    field('Date it arrives', input('exp-date', { type: 'date', required: true })),
    field('Amount', input('exp-amount', { required: true, inputmode: 'decimal', placeholder: '120.00' })),
    field('What is it? (optional)', input('exp-note', { maxlength: '200', placeholder: 'Spring aid refund' })));
  wire('expected-form', 'expected-error', '/api/expected-income', () => ({
    date: $('exp-date').value, amount: $('exp-amount').value, note: $('exp-note').value,
    accountId: state.accounts.find((a) => a.type === 'checking')?.id ?? null,
  }));

  clear($('source-fields'),
    field('What is it called?', input('src-name', { required: true, maxlength: '80', placeholder: 'Work-study paycheck' })),
    field('How often?', h('select', { id: 'src-schedule' }, SCHEDULES.map(([value, text]) => h('option', { value, text })))),
    field('Date of your last payday', input('src-last', { type: 'date', required: true })),
    field('Usual amount (optional)', input('src-amount', { inputmode: 'decimal', placeholder: '280.00' })));
  wire('source-form', 'source-error', '/api/income-sources', () => {
    const body = {
      name: $('src-name').value, schedule: $('src-schedule').value, lastPaid: $('src-last').value, categoryId: 'paycheck',
      accountId: state.accounts.find((a) => a.type === 'checking')?.id ?? null,
    };
    if ($('src-amount').value.trim()) body.typical = $('src-amount').value;
    return body;
  });

  const cards = state.accounts.filter((a) => a.type === 'credit_card');
  $('statement-card').hidden = cards.length === 0;
  if (cards.length) {
    clear($('statement-fields'),
      field('Which card?', accountSelect('st-account', ['credit_card'])),
      field('Statement balance', input('st-balance', { required: true, inputmode: 'decimal', placeholder: '214.09' })),
      field('Due date', input('st-due', { type: 'date', required: true })),
      field('Closing date (optional)', input('st-close', { type: 'date' })));
    wire('statement-form', 'statement-error', '/api/card-statements', () => {
      const body = { accountId: $('st-account').value, balance: $('st-balance').value, dueDate: $('st-due').value };
      if ($('st-close').value) body.closeDate = $('st-close').value;
      return body;
    });
  }
}

function renderLimits() {
  const budgets = new Map(state.budgets.map((b) => [b.categoryId, b]));
  clear($('limits-body'), state.categories.spending.map((c) => {
    const budget = budgets.get(c.id);
    const box = h('input', { id: `limit-${c.id}`, inputmode: 'decimal', autocomplete: 'off', placeholder: 'No limit', 'aria-label': `${c.name} monthly limit`,
      value: budget ? `${Math.floor(budget.limitCents / 100)}.${String(budget.limitCents % 100).padStart(2, '0')}` : '' });
    const form = h('form', { class: 'row', on: { submit: async (event) => {
      event.preventDefault();
      if (!box.value.trim()) return;
      try {
        await api('POST', '/api/budgets', { categoryId: c.id, limit: box.value });
        flash(`${c.name} limit saved.`);
        announceChange();
      } catch (error) {
        flash(error.message);
      }
    } } }, box, h('button', { type: 'submit', text: 'Save' }));
    return h('tr', {}, h('td', { text: c.name }), h('td', { class: 'num', text: budget ? formatMoney(budget.spentCents) : '' }), h('td', {}, form));
  }));
}

function renderBills() {
  const unpaid = state.bills.filter((b) => !b.paid);
  clear($('bills-list'), unpaid.length === 0
    ? h('p', { class: 'muted', text: 'No unpaid bills.' })
    : h('ul', { class: 'plain' }, unpaid.map((b) => h('li', { class: 'row spread' },
      h('span', {}, h('strong', { text: b.name }), h('div', { class: 'hint', text: `Due ${formatDate(b.dueDate, { year: true })}` })),
      h('span', { class: 'row' }, h('span', { text: formatMoney(b.amountCents) }),
        h('button', { type: 'button', class: 'link', text: 'Mark paid', on: { click: async () => {
          try {
            await api('PATCH', `/api/bills/${b.id}`, { paid: true });
            flash('Marked as paid.');
            announceChange();
          } catch (error) {
            flash(error.message);
          }
        } } }))))));
}

async function render() {
  try {
    state = await loadState();
    renderLimits();
    renderBills();
  } catch (error) {
    showError($('page-error'), error);
  }
}

state = await startPage();
if (state.setupDone) {
  buildForms();
  document.addEventListener('spendsafe:changed', render);
  await render();
}
