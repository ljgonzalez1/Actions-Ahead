import type { ApiErrorBody, ApiErrorCode, Issue, IssueParams } from '@plan/core';

/**
 * Application error: a stable code (the interface words it in the user's language), values for
 * the sentence, an English message (tools and logs) and optional layers: `detail` for
 * developers, `llm` for an assistant that fixes the file, and the `issues` of a rejected change.
 * Anything that is not an AppError is reported as a generic error (no internals leak).
 */
export class AppError extends Error {
  override name = 'AppError';
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly extra: { params?: IssueParams; detail?: string; llm?: string; issues?: Issue[]; retryAfterS?: number } = {},
  ) {
    super(message);
  }

  toBody(): ApiErrorBody {
    const { retryAfterS: _ignored, ...rest } = this.extra;
    return { error: { code: this.code, message: this.message, ...rest } };
  }
}

type Extra = AppError['extra'];

export const badRequest = (code: ApiErrorCode, message: string, extra?: Extra) => new AppError(400, code, message, extra);
export const invalidBody = (field: string) => new AppError(400, 'invalid-body', `Invalid request (${field})`, { params: { field } });
export const unauthorized = () => new AppError(401, 'unauthorized', 'Your session has ended: sign in again');
export const forbidden = () => new AppError(403, 'forbidden', 'You do not have access to this');
export const notFound = (code: ApiErrorCode = 'not-found', message = 'Not found') => new AppError(404, code, message);
export const conflict = (code: ApiErrorCode, message: string, extra?: Extra) => new AppError(409, code, message, extra);
export const tooLarge = (code: ApiErrorCode, max: number) => new AppError(413, code, `Too large (at most ${max} bytes)`, { params: { max } });
export const unprocessable = (code: ApiErrorCode, message: string, extra?: Extra) => new AppError(422, code, message, extra);
export const tooMany = (retryAfterS: number) => new AppError(429, 'rate-limited', 'Too many attempts', { params: { retryMs: retryAfterS * 1000 }, retryAfterS });
export const unavailable = (code: ApiErrorCode, message: string, extra?: Extra) => new AppError(503, code, message, extra);

export const GENERIC_ERROR: ApiErrorBody = {
  error: { code: 'server-error', message: 'Something went wrong on the server. Try again; if it happens again, check the server log.' },
};
