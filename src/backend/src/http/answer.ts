import type { ApiErrorBody } from '@plan/core';
import type { FastifyError, FastifyRequest } from 'fastify';
import { AppError, GENERIC_ERROR } from '../services/errors.ts';
import { asMaintenanceError } from '../services/maintenance.ts';

/** The answer of an error (the error handler, and the kept answer of a change that failed) */
export function errorAnswer(raw: unknown, req: FastifyRequest): { status: number; body: ApiErrorBody } {
  const err = asMaintenanceError(raw) ?? raw;
  if (err instanceof AppError) return { status: err.status, body: err.toBody() };
  const body = (code: ApiErrorBody['error']['code'], message: string, params?: Record<string, string | number>): ApiErrorBody => ({ error: { code, message, ...(params ? { params } : {}) } });
  const e = (typeof err === 'object' && err !== null ? err : {}) as Partial<FastifyError>;
  switch (e.code) {
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return { status: 413, body: body('upload-too-large', 'Too large', { max: Number(req.routeOptions.bodyLimit ?? 0) }) };
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return { status: 415, body: body('invalid-body', 'Unsupported content type', { field: 'content-type' }) };
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
      return { status: 400, body: body('invalid-body', 'Invalid JSON', { field: 'json' }) };
  }
  if (e.validation) return { status: 400, body: body('invalid-body', 'Invalid request', { field: 'validation' }) };
  const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
  if (status >= 400 && status < 500) return { status, body: body(status === 404 ? 'not-found' : 'invalid-body', status === 404 ? 'Not found' : 'Invalid request') };
  // Logged (and e-mailed when it matters) by the error handler, with the same reference
  return { status: 500, body: { error: { ...GENERIC_ERROR.error, detail: `Reference: ${req.id}` } } };
}
