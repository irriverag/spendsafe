import { h, clear, api, startPage, loadState, showError, flash, announceChange } from './app.js';

const $ = (id) => document.getElementById(id);
let state;

const FEATURES = { categorize: 'Pick a category', ask: 'Ask your money', 'ask-followup': 'Ask your money (follow-up)', explain: 'Explain' };

function typedCents(cents) {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function renderPrivate() {
  const on = state.settings.privateMode;
  $('private-mode').checked = on;
  $('private-mode').nextSibling.textContent = on ? ' Private mode is on' : ' Private mode is off';
  $('private-hint').textContent = on
    ? 'Claude only sees your questions and store names.'
    : 'Claude also sees the answer to each question and your monthly totals. Account numbers, notes and your full history are still never sent.';
}

async function renderSent() {
  const box = $('sent-list');
  try {
    const log = await api('GET', '/api/ai/log');
    if (log.length === 0) {
      clear(box, h('p', { class: 'muted', text: 'Nothing has been sent to Claude yet.' }));
      return;
    }
    clear(box, h('ul', { class: 'plain' }, log.map((entry) => h('li', {},
      h('details', {},
        h('summary', { text: `${new Date(entry.at).toLocaleString()}: ${FEATURES[entry.feature] ?? entry.feature}, Private mode ${entry.privateMode ? 'on' : 'off'}` }),
        h('p', { class: 'hint', text: 'Sent' }),
        h('pre', { text: JSON.stringify(entry.sent, null, 2) }),
        h('p', { class: 'hint', text: 'Received' }),
        h('pre', { text: JSON.stringify(entry.received, null, 2) }))))));
  } catch {
    clear(box, h('p', { class: 'muted', text: 'The list of requests is not available right now.' }));
  }
}

async function render() {
  try {
    state = await loadState();
    $('keep-aside').value = typedCents(state.settings.keepAsideCents);
    renderPrivate();
    await renderSent();
  } catch (error) {
    showError($('page-error'), error);
  }
}

async function setPrivateMode(privateMode, confirmed) {
  try {
    await api('PATCH', '/api/settings', confirmed ? { privateMode, confirmed: true } : { privateMode });
    flash(privateMode ? 'Private mode is on.' : 'Private mode is off.');
  } catch (error) {
    flash(error.message);
  }
  announceChange();
}

function wireEvents() {
  $('keep-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api('PATCH', '/api/settings', { keepAside: $('keep-aside').value });
      flash('Saved.');
      announceChange();
    } catch (error) {
      flash(error.message);
    }
  });

  $('private-mode').addEventListener('change', () => {
    if ($('private-mode').checked) {
      setPrivateMode(true, false);
    } else {
      $('private-mode').checked = true; // stays on until the student confirms in the dialog
      $('private-dialog').showModal();
    }
  });
  $('private-keep').addEventListener('click', () => $('private-dialog').close());
  $('private-off').addEventListener('click', async () => {
    $('private-dialog').close();
    await setPrivateMode(false, true);
  });

  $('restore-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      if (!confirm('Replace everything on this computer with this backup?')) return;
      await api('POST', '/api/restore', backup);
      flash('Backup restored.');
      announceChange();
    } catch (error) {
      showError($('data-message'), error instanceof SyntaxError ? new Error('That file is not a Spendsafe backup, so nothing was changed.') : error);
    }
  });

  $('demo-load').addEventListener('click', async () => {
    if (!confirm('This replaces what is on this computer with made-up demo data. Continue?')) return;
    try {
      await api('POST', '/api/demo/load', { confirm: true });
      location.href = '/';
    } catch (error) {
      showError($('data-message'), error);
    }
  });

  $('delete-all').addEventListener('click', async () => {
    if (!confirm('Delete everything Spendsafe has saved on this computer? This cannot be undone. You might want to download a backup first.')) return;
    try {
      await api('POST', '/api/data/delete-all', { confirm: true });
      location.href = '/setup.html';
    } catch (error) {
      showError($('data-message'), error);
    }
  });
}

state = await startPage();
if (state.setupDone) {
  wireEvents();
  document.addEventListener('spendsafe:changed', render);
  await render();
}
