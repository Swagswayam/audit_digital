'use strict';

/**
 * Every failure this API can produce is one of these codes, and each code maps
 * to exactly one HTTP status. Clients switch on `error.code` rather than
 * parsing prose, so messages can be reworded without breaking anyone.
 */
const ERROR_CODES = Object.freeze({
  MISSING_URL: 400,
  INVALID_URL: 400,
  UNSUPPORTED_PROTOCOL: 400,
  URL_TOO_LONG: 400,
  BLOCKED_HOST: 403,
  DNS_FAILURE: 502,
  CONNECTION_FAILED: 502,
  TLS_ERROR: 502,
  TOO_MANY_REDIRECTS: 502,
  INVALID_REDIRECT: 502,
  TIMEOUT: 504,
  UNSUPPORTED_CONTENT_TYPE: 415,
  RESPONSE_TOO_LARGE: 413,
  EMPTY_RESPONSE: 502,
  RATE_LIMITED: 429,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  PAYLOAD_INVALID: 400,
  INTERNAL_ERROR: 500,
});

/**
 * An error that is safe to surface to the client verbatim.
 *
 * Anything thrown that is *not* an AppError is treated as a bug: the error
 * handler logs it and returns a generic INTERNAL_ERROR, so stack traces and
 * internal paths never reach the response body.
 */
class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code
   * @param {string} message human-readable and safe to display
   * @param {Record<string, unknown>} [details] extra structured context
   */
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.code = Object.prototype.hasOwnProperty.call(ERROR_CODES, code)
      ? code
      : 'INTERNAL_ERROR';
    this.status = ERROR_CODES[this.code];
    this.expected = true;
    if (details !== undefined) this.details = details;
    if (Error.captureStackTrace) Error.captureStackTrace(this, AppError);
  }

  /** Wire shape for the `error` member of an error envelope. */
  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

module.exports = { AppError, ERROR_CODES };
