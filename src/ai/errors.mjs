/** Claude (or another AI service) can't be used right now: signed out, offline, too slow or refused. */
export class AiUnavailableError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'AiUnavailableError';
  }
}
