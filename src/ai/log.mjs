// "What was sent": every request made to an AI service, in every mode, kept on this computer.

/** Writes one entry. `sent` and `received` are stored as JSON text. */
export function logRequest(db, { provider, feature, privateMode, sent, received }) {
  const sentText = JSON.stringify(sent);
  const receivedText = JSON.stringify(received ?? null);
  if (sentText === undefined) throw new TypeError('Nothing to log: `sent` is empty.');
  db.prepare('INSERT INTO ai_log (at, provider, feature, private_mode, sent, received) VALUES (?, ?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), provider, feature, privateMode ? 1 : 0, sentText, receivedText);
}

/** Newest first. */
export function listLog(db, limit = 100) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit must be a whole number from 1 to 1000');
  return db.prepare('SELECT id, at, provider, feature, private_mode, sent, received FROM ai_log ORDER BY id DESC LIMIT ?').all(limit).map((r) => ({
    id: r.id,
    at: r.at,
    provider: r.provider,
    feature: r.feature,
    privateMode: r.private_mode === 1,
    sent: JSON.parse(r.sent),
    received: JSON.parse(r.received),
  }));
}
