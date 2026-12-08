// Shared helpers for every page. Plain DOM, no libraries, nothing from the internet.
// Everything that comes from the student (store names, notes) goes in as text, never as markup.

import { installQuickAdd } from './quickadd.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** h('p', { class: 'muted', text: 'Hi' }, child, 'text'): builds an element safely. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'on') for (const [name, handler] of Object.entries(value)) el.addEventListener(name, handler);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(method, path, body) {
  const options = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) options.body = JSON.stringify(body);
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error('Could not reach Spendsafe. Is it still running on this computer?');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(data?.error ?? `Something went wrong (${res.status}).`);
    error.status = res.status;
    throw error;
  }
  return data;
}

export function formatMoney(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** Cents for most accounts, whole swipes for a meal plan counted in swipes. */
export function formatAmount(cents, unit = 'usd') {
  return unit === 'swipes' ? `${cents} swipe${Math.abs(cents) === 1 ? '' : 's'}` : formatMoney(cents);
}

export function formatDate(date, { year = false } = {}) {
  const [y, m, d] = date.split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(d)}${year ? `, ${y}` : ''}`;
}

export function formatMonth(month) {
  const [y, m] = month.split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

export function categoryName(state, id) {
  if (!id) return 'No category';
  const all = [...state.categories.spending, ...state.categories.income];
  return all.find((c) => c.id === id)?.name ?? id;
}

export const accountName = (state, id) => state.accounts.find((a) => a.id === id)?.name ?? 'Unknown account';

/** Short message under the page that fades on its own. */
export function flash(message) {
  let el = document.getElementById('flash');
  if (!el) {
    el = h('div', { id: 'flash', role: 'status' });
    document.body.append(el);
  }
  el.textContent = message;
  el.hidden = false;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => { el.hidden = true; }, 3500);
}

export function showError(container, error) {
  clear(container, h('p', { class: 'error', role: 'alert', text: error.message ?? String(error) }));
}

/** Tells every page something changed, so it can redraw. */
export const announceChange = () => document.dispatchEvent(new CustomEvent('spendsafe:changed'));

/**
 * Every page starts here: mark the current page in the menu, load the state, send a brand-new
 * install to setup, and turn on quick-add (the Add button and the N key).
 */
export async function startPage({ needsSetup = true } = {}) {
  for (const link of document.querySelectorAll('.site-header nav a')) {
    if (link.getAttribute('href') === location.pathname || (location.pathname === '/index.html' && link.getAttribute('href') === '/')) {
      link.setAttribute('aria-current', 'page');
    }
  }
  const state = await api('GET', '/api/state');
  if (needsSetup && !state.setupDone) {
    location.replace('/setup.html');
    return state;
  }
  if (needsSetup) installQuickAdd();
  return state;
}

export const loadState = () => api('GET', '/api/state');
