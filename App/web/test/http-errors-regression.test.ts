import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACK, OPS } from '@plan/config';
import {
  ApiError, ackTime, errorFrom, errorOf, isErrorBody, noteContact,
  offlineError, opTimes, readError, setAckTimes, setContactHandler, setOpTimes,
  setUnauthorizedHandler, timeoutError,
} from '../src/app/http.ts';

afterEach(() => {
  setAckTimes(ACK.minorMs, ACK.majorMs);
  setOpTimes(OPS.pollMs, OPS.pollWindowMs);
  setUnauthorizedHandler(() => undefined);
  setContactHandler(() => undefined);
});

describe('HTTP timeouts and the API error contract', () => {
  it('keeps minor, major, and operation poll limits distinct', () => {
    const before = { minor: ackTime('minor'), major: ackTime('major') };
    setAckTimes(1234, 5678);
    expect([ackTime('minor'), ackTime('major')]).toEqual([1234, 5678]);
    setOpTimes(900, 10000);
    expect(opTimes).toMatchObject({ pollMs: 900, pollWindowMs: 10000 });
    setOpTimes(0, -1);
    expect(opTimes).toMatchObject({ pollMs: 900, pollWindowMs: 10000 });
    expect(before.minor).toBeGreaterThan(0);
    expect(before.major).toBeGreaterThan(0);
  });

  it('represents offline and unconfirmed operations as connection failures', () => {
    expect(offlineError()).toMatchObject({ status: 0, code: 'unavailable', network: true });
    expect(timeoutError()).toMatchObject({ status: 504, code: 'ack-timeout', network: true });
    const e = new ApiError(409, 'plan-conflict', 'Different revision', { detail: 'Conflict' });
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ApiError');
    expect(e.message).toBe('Different revision');
  });

  it('validates typed server errors and does not mistake arbitrary JSON for an API error', () => {
    expect(isErrorBody(null)).toBe(false);
    expect(isErrorBody({ error: { code: 'plan-conflict' } })).toBe(true);
    expect(isErrorBody({ error: 'error' })).toBe(false);
    expect(errorOf(409, { error: { code: 'plan-conflict', message: 'conflict' } })).toMatchObject({ code: 'plan-conflict', message: 'conflict' });
    expect(errorOf(0, '<html>gateway error</html>')).toMatchObject({ code: 'server-error', status: 500 });
  });

  it('recognizes real API responses, reported connection failures, and invalid HTML pages', async () => {
    const contacted = vi.fn();
    setContactHandler(contacted);
    const typed = await readError(new Response(JSON.stringify({ error: { code: 'ack-timeout', message: 'late', params: {} } }), { status: 504, headers: { 'Content-Type': 'application/json' } }), '/api/plan');
    expect(typed).toMatchObject({ ours: true, error: { code: 'ack-timeout', network: true } });
    expect(contacted).toHaveBeenCalledTimes(1);
    const gateway = await readError(new Response('<html>Down</html>', { status: 503 }), '/api/plan');
    expect(gateway).toMatchObject({ ours: false, error: { code: 'unavailable', network: true } });
    const timeout = await readError(new Response('timeout', { status: 504 }), '/api/plan');
    expect(timeout).toMatchObject({ ours: false, error: { code: 'ack-timeout', network: true } });
    const other = await errorFrom(new Response('failure', { status: 422 }), '/api/plan');
    expect(other).toMatchObject({ code: 'server-error', network: false });
  });

  it('invalidates unauthorized sessions except for public login and recovery entry points', async () => {
    const invalid = vi.fn();
    setUnauthorizedHandler(invalid);
    await readError(new Response('', { status: 401 }), '/api/me');
    expect(invalid).toHaveBeenCalledTimes(1);
    await readError(new Response('', { status: 401 }), '/api/login');
    await readError(new Response('', { status: 401 }), '/api/register');
    await readError(new Response('', { status: 401 }), '/api/password');
    expect(invalid).toHaveBeenCalledTimes(1);
    const contacted = vi.fn();
    setContactHandler(contacted);
    noteContact();
    expect(contacted).toHaveBeenCalledTimes(1);
  });
});
