import { h, api, clear, startPage, showError } from './app.js';

const SOURCES = [
  ['paycheck', 'A paycheck (job or work-study)'],
  ['family', 'Support from family'],
  ['aid-refund', 'A semester refund (financial aid)'],
];
const SCHEDULES = [
  ['biweekly', 'Every 2 weeks'],
  ['weekly', 'Every week'],
  ['semimonthly', 'Twice a month (1st and 15th)'],
  ['monthly', 'Once a month'],
  ['none', 'No set schedule'],
];

const $ = (id) => document.getElementById(id);
const form = $('setup-form');

// Enter in a box would otherwise send all six questions at once. Only "Finish setup" does that.
form.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.matches('input, select')) event.preventDefault();
});

// If setup is already done there is nothing to do here.
const state = await startPage({ needsSetup: false });
if (state.setupDone) location.replace('/');

function sourceBlock([id, label]) {
  const schedule = h('select', { id: `${id}-schedule` }, SCHEDULES.map(([value, text]) => h('option', { value, text })));
  const last = h('input', { id: `${id}-last`, type: 'date' });
  const amount = h('input', { id: `${id}-amount`, inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00' });
  const lastRow = h('div', {}, h('label', { for: `${id}-last`, text: 'Date of your last payday' }), last);
  const details = h('div', { hidden: true },
    h('label', { for: `${id}-schedule`, text: 'How often?' }), schedule,
    lastRow,
    h('label', { for: `${id}-amount`, text: 'Usual amount' }), amount,
    h('p', { class: 'hint', text: 'With no set schedule, you add each payment yourself when you know it is coming.' }));
  const check = h('input', { type: 'checkbox', id: `${id}-on`, on: { change: () => { details.hidden = !check.checked; } } });
  schedule.addEventListener('change', () => { lastRow.hidden = schedule.value === 'none'; });
  return { id, check, schedule, last, amount, node: h('div', {}, h('label', { class: 'choice', for: `${id}-on` }, check, label), details) };
}

const blocks = SOURCES.map(sourceBlock);
clear($('income-sources'), blocks.map((b) => b.node));

function syncHousing() {
  $('meal-plan-box').hidden = form.elements.housing.value !== 'dorm';
}
for (const radio of form.elements.housing) radio.addEventListener('change', syncHousing);
syncHousing();

function syncCard() {
  $('card-box').hidden = form.elements.card.value !== 'yes';
}
for (const radio of form.elements.card) radio.addEventListener('change', syncCard);
syncCard();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = {
    housing: form.elements.housing.value,
    hasCreditCard: form.elements.card.value === 'yes',
    income: blocks.filter((b) => b.check.checked).map((b) => {
      const entry = { source: b.id, schedule: b.schedule.value };
      if (b.schedule.value !== 'none' && b.last.value) entry.lastPaid = b.last.value;
      if (b.amount.value.trim()) entry.amount = b.amount.value.trim();
      return entry;
    }),
  };
  const name = $('name').value.trim();
  if (name) body.studentName = name;
  for (const field of ['checking', 'cash', 'savings', 'keepAside']) {
    const value = form.elements[field].value.trim();
    if (value) body[field] = value;
  }
  if (body.housing === 'dorm') {
    body.mealPlan = $('meal-plan').value;
    if (body.mealPlan !== 'none' && $('meal-balance').value.trim()) body.mealPlanBalance = $('meal-balance').value.trim();
  }
  if (body.hasCreditCard && $('card-owed').value.trim()) body.cardOwed = $('card-owed').value.trim();
  try {
    await api('POST', '/api/setup', body);
    location.href = '/';
  } catch (error) {
    showError($('setup-error'), error);
    $('setup-error').scrollIntoView({ block: 'center' });
  }
});

$('demo-button').addEventListener('click', async () => {
  try {
    try {
      await api('POST', '/api/demo/load', {});
    } catch (error) {
      if (error.status !== 409 || !confirm('This replaces what is on this computer with made-up demo data. Continue?')) throw error;
      await api('POST', '/api/demo/load', { confirm: true });
    }
    location.href = '/';
  } catch (error) {
    showError($('setup-error'), error);
  }
});
