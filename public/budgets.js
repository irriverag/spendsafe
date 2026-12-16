import { h, clear, api, startPage, loadState, formatMoney, formatDate, accountName, showError, flash, announceChange } from './app.js';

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
      field('Closing date', input('st-close', { type: 'date', required: true })));
    wire('statement-form', 'statement-error', '/api/card-statements', () => ({
      accountId: $('st-account').value, balance: $('st-balance').value, dueDate: $('st-due').value, closeDate: $('st-close').value,
    }));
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

const PAY_TYPES = ['checking', 'cash', 'credit_card'];
const usdAccounts = () => state.accounts.filter((a) => a.unit === 'usd' && PAY_TYPES.includes(a.type));
const scheduleLabel = (value) => SCHEDULES.find(([v]) => v === value)?.[1] ?? value;

function buildRecurringForm() {
  clear($('recurring-fields'),
    field('What is it?', input('rec-name', { required: true, maxlength: '120', placeholder: 'Phone bill' })),
    field('Amount', input('rec-amount', { required: true, inputmode: 'decimal', placeholder: '35.00' })),
    field('How often?', h('select', { id: 'rec-schedule' }, SCHEDULES.map(([value, text]) => h('option', { value, text })))),
    field('Next due date', input('rec-start', { type: 'date', required: true, min: state.today, value: state.today })),
    field('Paid from', h('select', { id: 'rec-account' }, usdAccounts().map((a) => h('option', { value: a.id, text: a.name })))),
    field('Category', h('select', { id: 'rec-category' },
      h('option', { value: '', text: 'No category' }),
      state.categories.spending.map((c) => h('option', { value: c.id, text: c.name })))));
  $('recurring-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const body = {
        name: $('rec-name').value, amount: $('rec-amount').value, schedule: $('rec-schedule').value,
        startDate: $('rec-start').value, accountId: $('rec-account').value, categoryId: $('rec-category').value || null,
      };
      const wanted = body.name.trim().toLowerCase();
      // Only a bill due on or after the start date can be replaced (the API refuses the rest); otherwise keep both.
      const match = state.bills.find((b) => !b.paid && b.name.trim().toLowerCase() === wanted && body.startDate <= b.dueDate);
      if (match && confirm(`You already have a bill called "${match.name}" due ${formatDate(match.dueDate, { year: true })}. Replace it with this repeating bill? (Cancel keeps both.)`)) {
        body.replacesBillId = match.id;
      }
      await api('POST', '/api/recurring', body);
      $('recurring-form').reset();
      clear($('recurring-error'));
      flash('Saved.');
      announceChange();
    } catch (error) {
      showError($('recurring-error'), error);
    }
  });
}

/**
 * Keeps the add form current with the fresh state, so a page left open past midnight never offers yesterday.
 * Only the default moves: a date the student already typed stays until the form is reset.
 */
function refreshRecurringForm() {
  const start = $('rec-start');
  start.min = state.today;
  start.defaultValue = state.today;
  const account = $('rec-account');
  const chosen = account.value;
  clear(account, usdAccounts().map((a) => h('option', { value: a.id, text: a.name })));
  if ([...account.options].some((o) => o.value === chosen)) account.value = chosen;
}

function renderRecurring(items) {
  clear($('recurring-list'), items.length === 0
    ? h('p', { class: 'muted', text: 'No repeating bills yet.' })
    : h('ul', { class: 'plain' }, items.map((item) => {
      const box = h('input', { id: `rec-amt-${item.id}`, inputmode: 'decimal', autocomplete: 'off', placeholder: 'New amount', 'aria-label': `New amount for ${item.name}` });
      const form = h('form', { class: 'row', on: { submit: async (event) => {
        event.preventDefault();
        if (!box.value.trim()) return;
        try {
          await api('PATCH', `/api/recurring/${item.id}`, { amount: box.value });
          flash('Amount changed.');
          announceChange();
        } catch (error) {
          flash(error.message);
        }
      } } }, box, h('button', { type: 'submit', text: 'Change amount' }));
      return h('li', { class: 'row spread' },
        h('span', {}, h('strong', { text: item.name }),
          h('div', { class: 'hint', text: `${scheduleLabel(item.schedule)} · ${accountName(state, item.accountId)}` }),
          item.nextDueDate ? h('div', { class: 'hint', text: `Next: ${formatDate(item.nextDueDate, { year: true })}` }) : null),
        h('span', { class: 'row' }, h('span', { text: formatMoney(Math.abs(item.amountCents)) }), form,
          h('button', { type: 'button', class: 'link', text: 'Stop', on: { click: async () => {
            if (!confirm(`Stop repeating "${item.name}"? Transactions already added stay.`)) return;
            try {
              await api('DELETE', `/api/recurring/${item.id}`);
              flash('Stopped.');
              announceChange();
            } catch (error) {
              flash(error.message);
            }
          } } })));
    })));
}

async function render() {
  try {
    state = await loadState();
    renderLimits();
    renderBills();
    refreshRecurringForm();
    renderRecurring(await api('GET', '/api/recurring'));
  } catch (error) {
    showError($('page-error'), error);
  }
}

state = await startPage();
if (state.setupDone) {
  buildForms();
  buildRecurringForm();
  document.addEventListener('spendsafe:changed', render);
  await render();
}
