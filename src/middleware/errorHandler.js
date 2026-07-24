'use strict';

const config = require('../config');
const { AppError } = require('../lib/errors');

/**
 * Terminal error handling.
 *
 * Two rules: the response shape is always the same, and an unrecognised error
 * is a bug, so it is logged in full and reported as a bare INTERNAL_ERROR.
 * Nothing about the internals ever reaches the client.
 */

/** 404 for any unmatched route. Must be mounted after all real routes. */
function notFoundHandler(req, res, next) {
  next(
    new AppError('NOT_FOUND', `No route matches ${req.method} ${req.path}.`, {
      method: req.method,
      path: req.path,
    })
  );
}

// eslint-disable-next-line no-unused-vars -- Express identifies the handler by arity
function errorHandler(err, req, res, next) {
  const appError = toAppError(err);

  // An upstream site being slow or unreachable is a normal outcome, not an
  // incident: log it at warn without a stack. Only genuinely unexpected
  // errors - the ones that indicate a bug here - get the full treatment.
  const unexpected = !(err instanceof AppError);

  if (unexpected || appError.status >= 500) {
    console[unexpected ? 'error' : 'warn'](
      JSON.stringify({
        level: unexpected ? 'error' : 'warn',
        at: new Date().toISOString(),
        method: req.method,
        path: req.originalUrl,
        code: appError.code,
        message: err?.message,
        ...(unexpected && config.env !== 'production' ? { stack: err?.stack } : {}),
      })
    );
  }

  if (res.headersSent) return next(err);

  res.status(appError.status).json({ ok: false, error: appError.toJSON() });
}

/** Normalise anything thrown into an AppError we are happy to expose. */
function toAppError(err) {
  if (err instanceof AppError) return err;

  // Bad JSON body: express.json() throws a SyntaxError with a status.
  if (err instanceof SyntaxError && 'body' in err) {
    return new AppError('PAYLOAD_INVALID', 'Request body is not valid JSON.');
  }
  if (err?.type === 'entity.too.large') {
    return new AppError('PAYLOAD_INVALID', 'Request body is too large.');
  }

  return new AppError('INTERNAL_ERROR', 'Something went wrong while handling the request.');
}

/** Wrap an async route so a rejected promise reaches the error handler. */
function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

module.exports = { errorHandler, notFoundHandler, asyncHandler, toAppError };
