import { mapDatabaseError } from '@voxlead/database';
import type { ApiErrorBody } from '@voxlead/shared-types';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import { HttpError, messageFor } from './errors.js';

interface ZodLikeError {
  name: string;
  issues: Array<{ path: PropertyKey[]; message: string; code: string }>;
}

function isZodError(error: unknown): error is ZodLikeError {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'ZodError' &&
    Array.isArray((error as { issues?: unknown }).issues)
  );
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new HttpError(404, 'ROUTE_NOT_FOUND', messageFor('ROUTE_NOT_FOUND')));
};

/**
 * Converts every error into the standard error envelope. Internal details
 * (stack traces, SQL, driver messages) are logged — never returned.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, req, res, _next) => {
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = messageFor(code);
    let details: unknown;

    const bodyParserType = (error as { type?: unknown })?.type;

    if (error instanceof HttpError) {
      ({ status, code } = error);
      message = error.message;
      details = error.details;
    } else if (isZodError(error)) {
      status = 422;
      code = 'VALIDATION_FAILED';
      message = messageFor(code);
      details = error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message }));
    } else if (bodyParserType === 'entity.parse.failed') {
      status = 400;
      code = 'INVALID_JSON';
      message = messageFor(code);
    } else if (bodyParserType === 'entity.too.large') {
      status = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = messageFor(code);
    } else {
      const mapped = mapDatabaseError(error);
      if (mapped) {
        ({ status, code } = mapped);
        message = messageFor(code);
      } else if ((error as { code?: unknown })?.code === 'ECONNREFUSED') {
        status = 503;
        code = 'DATABASE_UNAVAILABLE';
        message = messageFor(code);
      }
    }

    if (status >= 500) {
      logger.error({ err: error, requestId: req.requestId }, 'request failed');
    } else {
      logger.debug({ code, status, requestId: req.requestId }, 'request rejected');
    }

    const body: ApiErrorBody = { error: { code, message, requestId: req.requestId } };
    if (details !== undefined) body.error.details = details;
    res.status(status).json(body);
  };
}
