import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * APP_CIERRE, APP_CASOS_BORDE: the warnings before leaving switch on while something would be lost
 * (an edit, a confirmation, a draft, a change waiting for the server) and off as soon as it is not;
 * «back» asks before discarding a dialog, and a draft never blocks moving inside the app.
 */

const winListeners = new Map<string, Array<(e: Event) => void>>();
const historyCalls: string[] = [];
let historyState: unknown = null;
let confirmAnswer = false;
let confirms = 0;

let leave: typeof import('../src/app/leave.ts');
let store: typeof import('../src/app/store.ts');

const fire = (type: string, e: Event = new Event(type)) => {
  for (const fn of winListeners.get(type) ?? []) fn(e);
  return e;
};

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] = globalThis;
  g['addEventListener'] = (type: string, fn: (e: Event) => void) => winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
  g['confirm'] = () => {
    confirms++;
    return confirmAnswer;
  };
  g['document'] = { documentElement: {}, cookie: '', querySelector: () => null, addEventListener: () => undefined, visibilityState: 'visible' };
  g['history'] = {
    get state() {
      return historyState;
    },
    pushState: (s: unknown) => {
      historyState = s;
      historyCalls.push('push');
    },
    back: () => {
      historyState = null;
      historyCalls.push('back');
      // The browser answers «back» with popstate
      setTimeout(() => fire('popstate'), 0);
    },
  };
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  const i18n = await import('../src/i18n/index.ts');
  await i18n.initLocale();
  store = await import('../src/app/store.ts');
  leave = await import('../src/app/leave.ts');
  leave.installLeaveGuard();
});

const unloadBlocked = () => {
  const e = new Event('beforeunload', { cancelable: true });
  fire('beforeunload', e);
  return e.defaultPrevented;
};

describe('warnings before leaving', () => {
  it('are off while nothing would be lost', () => {
    expect(leave.leaveRisk()).toBeNull();
    expect(unloadBlocked()).toBe(false);
  });

  it('switch on with an edit (closing the page and «back» ask) and off once it is saved or discarded', async () => {
    const release = leave.holdLeave('edit');
    expect(leave.leaveRisk()).toBe('edit');
    expect(unloadBlocked()).toBe(true);
    expect(historyCalls.at(-1)).toBe('push');
    release();
    expect(leave.leaveRisk()).toBeNull();
    expect(unloadBlocked()).toBe(false);
    // The step added to the history is taken back quietly
    expect(historyCalls.at(-1)).toBe('back');
    await new Promise((r) => setTimeout(r, 5));
    expect(confirms).toBe(0);
  });

  it('a draft (a note) asks only when closing the page, never when moving inside the app', () => {
    const before = historyCalls.length;
    const release = leave.holdLeave('draft');
    expect(leave.leaveRisk()).toBe('edit');
    expect(unloadBlocked()).toBe(true);
    expect(historyCalls.length).toBe(before);
    release();
    expect(unloadBlocked()).toBe(false);
  });

  it('«back» with a confirmation open asks: staying keeps it, accepting discards it', () => {
    store.update({ dialog: { kind: 'tutorial', first: false } });
    const release = leave.holdLeave('confirm');
    confirmAnswer = false;
    fire('popstate');
    expect(confirms).toBe(1);
    // Stayed: the dialog is still open and «back» is guarded again
    expect(store.getState().dialog).not.toBeNull();
    expect(historyCalls.at(-1)).toBe('push');
    expect(leave.leaveRisk()).toBe('confirm');
    confirmAnswer = true;
    fire('popstate');
    expect(confirms).toBe(2);
    expect(store.getState().dialog).toBeNull();
    expect(leave.leaveRisk()).toBeNull();
    release();
  });

  it('a change waiting for the server holds the page too', () => {
    store.update({ working: 'Guardando' });
    expect(leave.leaveRisk()).toBe('wait');
    expect(unloadBlocked()).toBe(true);
    store.update({ working: null, busy: { abc: 'edit' } });
    expect(leave.leaveRisk()).toBe('wait');
    store.update({ busy: {} });
    expect(leave.leaveRisk()).toBeNull();
  });
});
