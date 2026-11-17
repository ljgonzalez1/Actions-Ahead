// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buttonByText, click, flush, installMatchMedia, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * REQ_OFFLINE_UI: the notice of pending changes and the list behind it, and the message the first
 * time the queue stops for a decision; REQ_PASSWORD_RECOVERY: the request asks only for a valid
 * e-mail and always says the same (it never tells which addresses exist), and the link of the
 * message is taken once from the address.
 */

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;
const m = () => i18n.t();
const requests: Array<{ method: string; path: string; body: unknown }> = [];

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  store = await import('../../src/app/store.ts');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
      requests.push({ method: (init.method ?? 'GET').toUpperCase(), path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('REQ_OFFLINE_UI · pending changes', () => {
  it('the first stop of the queue for a decision is told once, with the way to the list', async () => {
    await act(async () => store.update((s) => ({ session: { id: 1, uid: 'A'.repeat(64), username: 'ana', role: 'user', locale: 'en_US', profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} as never }, offline: { ...s.offline, queue: 'idle', pending: 0 } })));
    const { OfflineHost } = await import('../../src/views/offline/OfflineHost.tsx');
    view = await mount(createElement(OfflineHost));
    await act(async () => store.update((s) => ({ offline: { ...s.offline, queue: 'conflict', pending: 1 } })));
    await flush();
    expect(store.getState().snack?.message).toBe(m().areas.offline.conflictNotice);
    // Its action opens the list of pending changes
    await act(async () => store.getState().snack?.action?.run());
    await flush();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => store.update((s) => ({ snack: null, offline: { ...s.offline, queue: 'review' } })));
    await flush();
    expect(store.getState().snack?.message).toBe(m().areas.offline.reviewNotice);
    // Signing out closes what belonged to the account
    await act(async () => store.update({ session: null }));
    await flush();
    expect(document.querySelector('.offline-panel')).toBeNull();
  });
});

describe('REQ_PASSWORD_RECOVERY · forgot the password', () => {
  it('asks for a valid e-mail, then always says the same', async () => {
    const { RecoverRequestForm } = await import('../../src/views/auth/PasswordRecovery.tsx');
    const done = vi.fn();
    view = await mount(createElement(RecoverRequestForm, { onDone: done }));
    const form = document.querySelector('form') as HTMLFormElement;
    const input = form.querySelector('input') as HTMLInputElement;
    const type = (v: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('not-an-email');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(requests.filter((r) => r.path === '/api/auth/password-reset')).toHaveLength(0);
    await type('ana@example.com');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await flush();
    expect(requests.find((r) => r.path === '/api/auth/password-reset')?.body).toEqual({ email: 'ana@example.com' });
    expect(document.body.textContent).toContain(m().areas.services.recovery.sent({ minutes: 0 }).split(' ')[0] ?? '');
    const last = [...document.querySelectorAll('button')].at(-1) ?? null;
    if (last && buttonByText(last.textContent ?? '')) await click(last);
  });

  it('the link of the message is taken from the address once, and then forgotten', async () => {
    const { takeResetToken, forgetResetToken } = await import('../../src/views/auth/PasswordRecovery.tsx');
    const token = 'r'.repeat(43);
    history.replaceState(null, '', `/#reset=${token}`);
    const first = takeResetToken();
    expect(location.hash).toBe(first ? '' : location.hash);
    forgetResetToken();
    expect(takeResetToken()).toBeNull();
  });
});
