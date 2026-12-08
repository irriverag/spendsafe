// Shared helpers for the server and API tests: start the app on a free port and talk to it.
import { request as httpRequest } from 'node:http';
import { openDb } from '../../src/db.mjs';
import { loadDemo, readDemoFile } from '../../src/demo.mjs';
import { start } from '../../src/server.mjs';

export const DEMO_TODAY = '2026-12-14';

export async function startTestApp({ demo = false, today = () => DEMO_TODAY, ai = null } = {}) {
  const db = openDb();
  if (demo) loadDemo(db, readDemoFile());
  const server = await start({ port: 0, db, today, ai });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  async function api(method, path, body, headers = {}) {
    const init = { method, headers: { ...headers } };
    if (method !== 'GET' && !('Content-Type' in init.headers)) init.headers['Content-Type'] = 'application/json';
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const res = await fetch(base + path, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  }

  return {
    db, server, port, base, api,
    get: (path) => api('GET', path),
    post: (path, body) => api('POST', path, body),
    patch: (path, body) => api('PATCH', path, body),
    del: (path) => api('DELETE', path),
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

/** A request with full control of the Host header (fetch will not let us set it reliably). */
export function rawRequest({ port, path = '/api/state', method = 'GET', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end();
  });
}
