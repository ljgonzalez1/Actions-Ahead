import { APP_VERSION, DOCX_GENERATION, FORMAT_VERSION, UI_TIMING } from '@plan/config';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * REQ_TIMEOUT_INCREASE and «Extend the time limit for generating the Word document» in the browser: a slow answer
 * that exceeds the reference limit but ends within the adjusted one arrives; one that exceeds the adjusted limit is
 * reported as «took too long» (a recoverable error, never a hung screen).
 */

type Api = typeof import('../src/app/api.ts');
let api: Api['api'];
let ApiError: Api['ApiError'];

beforeAll(async () => {
  (globalThis as unknown as { window: typeof globalThis }).window = globalThis;
  const mod = await import('../src/app/api.ts');
  api = mod.api;
  ApiError = mod.ApiError;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The API answers after `delayMs` of the fake clock (or never, when the request is aborted first) */
function slowApi(delayMs: number, body: BodyInit, type: string): void {
  vi.stubGlobal('fetch', (_url: string, init: RequestInit = {}) => {
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response(body, { status: 200, headers: { 'Content-Type': type, 'Content-Disposition': 'attachment; filename="assistant-create.docx"' } })), delayMs);
      init.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  });
}

async function outcomeOf<T>(p: Promise<T>, advanceMs: number): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const settled = p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await vi.advanceTimersByTimeAsync(advanceMs);
  return settled;
}

describe(`ordinary requests (20 s → ${FORMAT_VERSION} 26 s)`, () => {
  it('an answer after 21 s arrives', async () => {
    vi.useFakeTimers();
    slowApi(21_000, JSON.stringify({ version: APP_VERSION }), 'application/json');
    const r = await outcomeOf(api.config(), 21_000);
    expect(r.ok).toBe(true);
  });

  it('an answer after 27 s is given up at 26 s with a recoverable error', async () => {
    vi.useFakeTimers();
    slowApi(27_000, '{}', 'application/json');
    const r = await outcomeOf(api.config(), UI_TIMING.requestTimeoutMs + 1);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBeInstanceOf(ApiError);
    expect((r.error as InstanceType<typeof ApiError>).code).toBe('unavailable');
    expect((r.error as InstanceType<typeof ApiError>).network).toBe(true);
  });
});

describe('the DOCX for an assistant (20 s → 65 s of generation, 69 s in the browser)', () => {
  it('a document generated in 66 s (far beyond the reference and beyond the ordinary 26 s) arrives', async () => {
    vi.useFakeTimers();
    slowApi(66_000, new Blob(['PK']), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const r = await outcomeOf(api.assistantDoc('create', 'Organise the move'), 66_000);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.fileName).toBe('assistant-create.docx');
  });

  it('a document that takes longer than 69 s is given up with a recoverable error', async () => {
    vi.useFakeTimers();
    slowApi(75_000, new Blob(['PK']), 'application/octet-stream');
    const r = await outcomeOf(api.assistantDoc('update', 'Change dates'), DOCX_GENERATION.clientTimeoutMs + 1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect((r.error as InstanceType<typeof ApiError>).code).toBe('unavailable');
  });
});
