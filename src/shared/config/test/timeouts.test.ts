import { describe, expect, it } from 'vitest';
import {
  DOCX_GENERATION,
  DOCX_TIMEOUT_FACTOR,
  GATEWAY_TIMEOUTS,
  HEALTHCHECK_TIMEOUT,
  LAYER_MARGIN_MS,
  MAIL_WAIT,
  OPS,
  REFERENCE_TIMEOUTS_MS,
  SECOND_MS,
  TIMEOUT_FACTOR,
  TIMEOUTS_MS,
  dockerDuration,
  nginxTime,
  scaleTimeoutMs,
} from '../src/index.ts';

describe('scaleTimeoutMs', () => {
  it('multiplies by the timeout factor and rounds to whole milliseconds', () => {
    expect(scaleTimeoutMs(10_000)).toBe(13_000);
    expect(scaleTimeoutMs(1500)).toBe(1950);
    expect(scaleTimeoutMs(1, 1.5)).toBe(2);
    expect(scaleTimeoutMs(0)).toBe(0);
  });

  it('rejects negative, infinite and non-numeric references and factors', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => scaleTimeoutMs(bad)).toThrow(RangeError);
    for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => scaleTimeoutMs(1000, bad)).toThrow(RangeError);
  });

  it('derives every default of the inventory from its reference', () => {
    expect(Object.keys(TIMEOUTS_MS).sort()).toEqual(Object.keys(REFERENCE_TIMEOUTS_MS).sort());
    for (const [name, reference] of Object.entries(REFERENCE_TIMEOUTS_MS)) {
      expect(TIMEOUTS_MS[name as keyof typeof TIMEOUTS_MS], name).toBe(Math.round(reference * TIMEOUT_FACTOR));
    }
  });
});

describe('time syntaxes', () => {
  it('writes nginx times in seconds when they are whole, otherwise in milliseconds', () => {
    expect(nginxTime(13_000)).toBe('13s');
    expect(nginxTime(19_500)).toBe('19500ms');
    expect(nginxTime(0)).toBe('0s');
    expect(() => nginxTime(1.5)).toThrow(RangeError);
    expect(() => nginxTime(-1000)).toThrow(RangeError);
  });

  it('writes Docker durations in seconds with at most three decimals', () => {
    expect(dockerDuration(6500)).toBe('6.5s');
    expect(dockerDuration(1234.5678)).toBe('1.235s');
    expect(dockerDuration(0)).toBe('0s');
    expect(() => dockerDuration(-1)).toThrow(RangeError);
    expect(() => dockerDuration(Number.NaN)).toThrow(RangeError);
  });

  it('gives the gateway and the health checks the derived defaults', () => {
    expect(GATEWAY_TIMEOUTS.proxy).toBe(nginxTime(TIMEOUTS_MS.gatewayProxy));
    expect(GATEWAY_TIMEOUTS.docx).toBe(nginxTime(DOCX_GENERATION.gatewayTimeoutMs));
    expect(GATEWAY_TIMEOUTS.mail).toBe(nginxTime(MAIL_WAIT.gatewayTimeoutMs));
    expect(HEALTHCHECK_TIMEOUT).toBe('6.5s');
  });
});

describe('the layers of one operation', () => {
  it('lets the API answer before the gateway cuts, and the gateway before the browser gives up', () => {
    expect(OPS.earlyReplyMs).toBeLessThan(TIMEOUTS_MS.gatewayProxy);
    expect(TIMEOUTS_MS.gatewayProxy).toBeLessThan(TIMEOUTS_MS.clientRequest);
    expect(OPS.abandonLockMs).toBeLessThan(OPS.askTimeoutMs);
  });

  it('stacks the Word generation one layer margin at a time', () => {
    expect(DOCX_GENERATION.timeoutMs).toBe(Math.round(Math.round(REFERENCE_TIMEOUTS_MS.clientRequest * TIMEOUT_FACTOR) * DOCX_TIMEOUT_FACTOR));
    expect(DOCX_GENERATION.gatewayTimeoutMs - DOCX_GENERATION.timeoutMs).toBe(LAYER_MARGIN_MS);
    expect(DOCX_GENERATION.clientTimeoutMs - DOCX_GENERATION.gatewayTimeoutMs).toBe(LAYER_MARGIN_MS);
    expect(DOCX_GENERATION.timeoutMs).toBe(65 * SECOND_MS);
  });

  it('stacks the administration e-mails the same way', () => {
    expect(MAIL_WAIT.gatewayTimeoutMs - MAIL_WAIT.apiMs).toBe(LAYER_MARGIN_MS);
    expect(MAIL_WAIT.clientTimeoutMs - MAIL_WAIT.gatewayTimeoutMs).toBe(LAYER_MARGIN_MS);
    expect(MAIL_WAIT.gatewayTimeoutMs).toBeGreaterThan(TIMEOUTS_MS.gatewayProxy);
  });
});
