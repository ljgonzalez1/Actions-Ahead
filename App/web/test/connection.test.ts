import { CONNECTION } from '@plan/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * APP_PING_CONEXION, APP_AVISO_CONEXION, APP_CASOS_BORDE (disconnections): the small notices of a
 * lost and a recovered connection, from the light ping and the 30 s threshold, with a fake clock and
 * a fake network (the server side of GET /api/ping is checked in api/test).
 */

let online = true;
let pings = 0;
const docListeners = new Map<string, Array<() => void>>();
const doc = { visibilityState: 'visible' as 'visible' | 'hidden', querySelector: () => null, addEventListener: (type: string, fn: () => void) => docListeners.set(type, [...(docListeners.get(type) ?? []), fn]) };

let store: typeof import('../src/app/store.ts');
let conn: typeof import('../src/app/connection.ts');

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date('2026-11-08T12:00:00Z') });
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] = globalThis;
  g['addEventListener'] = () => undefined;
  g['document'] = doc;
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url) !== '/api/ping') throw new Error(`unexpected ${String(url)}`);
    pings++;
    if (!online) throw new TypeError('Failed to fetch');
    return new Response(null, { status: 204 });
  });
  store = await import('../src/app/store.ts');
  conn = await import('../src/app/connection.ts');
  conn.startConnectionMonitor();
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('connection notices', () => {
  it('stay quiet while the server answers the light ping', async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pings).toBeGreaterThanOrEqual(Math.floor(60_000 / CONNECTION.pingMs) - 1);
    expect(store.getState().connNotice).toBeNull();
    expect(conn.connectionLost()).toBe(false);
  });

  it('say the connection was lost only after 30 s without any answer', async () => {
    online = false;
    await vi.advanceTimersByTimeAsync(CONNECTION.lostAfterMs - CONNECTION.pingMs);
    expect(store.getState().connNotice).toBeNull();
    await vi.advanceTimersByTimeAsync(2 * CONNECTION.pingMs);
    expect(conn.connectionLost()).toBe(true);
    expect(store.getState()).toMatchObject({ connNotice: 'lost', conn: 'offline' });
  });

  it('say it was recovered at the first answer, and the notice goes away by itself', async () => {
    online = true;
    await vi.advanceTimersByTimeAsync(CONNECTION.pingMs + 10);
    expect(conn.connectionLost()).toBe(false);
    expect(store.getState().connNotice).toBe('recovered');
    expect(store.getState().conn).toBe('checking');
    await vi.advanceTimersByTimeAsync(CONNECTION.recoveredShowMs + 10);
    expect(store.getState().connNotice).toBeNull();
  });

  it('a hidden tab barely asks, and the 30 s count again from when it shows', async () => {
    doc.visibilityState = 'hidden';
    const before = pings;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    // About one ping every hiddenPingMs instead of every pingMs
    expect(pings - before).toBeLessThanOrEqual(Math.ceil((5 * 60_000) / CONNECTION.hiddenPingMs) + 1);
    online = false;
    doc.visibilityState = 'visible';
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    await vi.advanceTimersByTimeAsync(CONNECTION.pingMs);
    // Unanswered, but not 30 s since it shows: no notice yet
    expect(conn.connectionLost()).toBe(false);
    await vi.advanceTimersByTimeAsync(CONNECTION.lostAfterMs);
    expect(conn.connectionLost()).toBe(true);
    online = true;
    await vi.advanceTimersByTimeAsync(CONNECTION.pingMs + 10);
    expect(conn.connectionLost()).toBe(false);
  });
});
