// The Spendsafe server: Express on 127.0.0.1 only, plain pages from public/, JSON API under /api.

import express from 'express';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { todayLocal } from './dates.mjs';
import { createApi, errorHandler, isSetupDone } from './api.mjs';
import { postDueRecurring } from './recurring.mjs';
import { getProvider } from './ai/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');

export const PORT = 4380;
const HOST = '127.0.0.1';

// The app may load things from itself and nowhere else.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  next();
}

/** Blocks DNS rebinding: only 127.0.0.1:<port> and localhost:<port> are accepted Host values. */
function hostCheck(port) {
  return (req, res, next) => {
    const actualPort = port || req.socket.localPort;
    const host = req.headers.host;
    if (host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}`) return next();
    return res.status(403).type('text/plain').send('Forbidden');
  };
}

/** Anything that changes data must be JSON, which a web page on another site cannot send without our say-so. */
function jsonOnly(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type === 'application/json') return next();
  return res.status(415).json({ error: 'Send JSON with Content-Type: application/json.' });
}

export function createApp({ db, port = 0, ai = null, today = () => todayLocal() }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(hostCheck(port));
  app.use(jsonOnly);
  app.use(express.json({ limit: '25mb' }));
  app.use('/api', createApi({ db, ai, today }));
  // Until the first-run questions are answered, the home page is the setup page.
  app.get(['/', '/index.html'], (req, res, next) => (isSetupDone(db) ? next() : res.redirect('/setup.html')));
  app.use(express.static(PUBLIC_DIR));
  app.use(errorHandler);
  return app;
}

export function start({ port = PORT, db = openDb(join(ROOT, 'data', 'spendsafe.db')), today, ai = null } = {}) {
  const todayFn = today ?? todayLocal;
  const app = createApp({ db, port, ai, today });
  // Missed due dates post now, and again every hour while the app stays open.
  // A failure here must never stop the app or take the server down; the next hour (or restart) tries again.
  const postNow = () => {
    try {
      postDueRecurring(db, todayFn());
    } catch (error) {
      console.error(`Could not add today's repeating bills: ${error.message}`);
    }
  };
  postNow();
  return new Promise((resolveStart, reject) => {
    const server = app.listen(port, HOST);
    const timer = setInterval(postNow, 60 * 60 * 1000);
    timer.unref();
    server.once('close', () => clearInterval(timer));
    server.once('listening', () => resolveStart(server));
    server.once('error', (error) => {
      clearInterval(timer);
      reject(error);
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Run for real: the AI helper is Claude, and it fails closed if Claude is signed out or offline.
  start({ ai: getProvider() }).then(
    () => console.log(`Spendsafe is running on ${HOST}:${PORT}. Press Ctrl+C to stop.`),
    (error) => {
      console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is Spendsafe already running?` : error.message);
      process.exit(1);
    },
  );
}
