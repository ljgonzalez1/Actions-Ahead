// @vitest-environment jsdom
import { ERROR_REPORTS } from '@plan/config';
import type { ErrorMailLimitView } from '@plan/core';
import { act, createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buttonByText, click, flush, installMatchMedia, loadLanguage, mount, type, type Mounted } from './dom.ts';

/**
 * Administration → E-mail: the daily limit of error e-mails. It shows the value of the server until
 * one is saved, checks what is typed, saves it, restores the value of the server, and warns when
 * the administrator has no address to receive them.
 */

const api = vi.hoisted(() => ({ errorMailLimit: vi.fn(), saveErrorMailLimit: vi.fn() }));
vi.mock('../../src/app/servicesApi.ts', async (orig) => {
  const real = await orig<typeof import('../../src/app/servicesApi.ts')>();
  return { ...real, servicesApi: { ...real.servicesApi, ...api } };
});

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;

const limit = (patch: Partial<ErrorMailLimitView> = {}): ErrorMailLimitView => ({ dailyMax: 10, source: 'env', envDailyMax: 10, sentToday: 2, day: '2026-11-13', ...patch });

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  store = await import('../../src/app/store.ts');
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  api.errorMailLimit.mockReset();
  api.saveErrorMailLimit.mockReset();
});

async function render(email: string) {
  await act(async () => store.update({ session: { ...(store.getState().session ?? ({} as never)), profile: { ...(store.getState().session?.profile ?? ({} as never)), email } } as never }));
  const { ErrorMails } = await import('../../src/views/admin/MailPanel.tsx');
  view = await mount(createElement(ErrorMails));
  await flush();
  return view;
}

describe('the limit of error e-mails', () => {
  it('shows the value of the server and today’s count; saves a new value and can go back to the server’s', async () => {
    api.errorMailLimit.mockResolvedValue(limit());
    api.saveErrorMailLimit.mockImplementation(async ({ dailyMax }: { dailyMax: number | null }) => (dailyMax === null ? limit() : limit({ dailyMax, source: 'admin' })));
    const v = await render('boss@example.org');
    const t = i18n.t().areas.admin.mail.errorMails;
    expect(v.container.textContent).toContain(t.title);
    expect(v.container.textContent).toContain(t.fromEnv({ n: 10 }));
    expect(v.container.textContent).toContain(t.sentToday({ n: 2, max: 10 }));
    expect(v.container.textContent).not.toContain(t.noAddress);
    const input = v.container.querySelector('input');
    expect(input?.value).toBe('10');
    // Nothing changed: nothing to save
    expect(buttonByText(t.save, v.container)?.disabled).toBe(true);
    await type(input, '25');
    await click(buttonByText(t.save, v.container));
    await flush();
    expect(api.saveErrorMailLimit).toHaveBeenCalledWith({ dailyMax: 25 });
    expect(v.container.textContent).toContain(t.fromAdmin({ n: 10 }));
    expect(store.getState().snack?.message).toBe(t.saved);
    await click(buttonByText(t.restore, v.container));
    await flush();
    expect(api.saveErrorMailLimit).toHaveBeenLastCalledWith({ dailyMax: null });
    expect(buttonByText(t.restore, v.container)).toBeNull();
    expect(v.container.querySelector('input')?.value).toBe('10');
  });

  it('refuses what is not a whole number in range, without asking the server', async () => {
    api.errorMailLimit.mockResolvedValue(limit());
    const v = await render('boss@example.org');
    const t = i18n.t().areas.admin.mail.errorMails;
    for (const bad of ['-1', 'ten', '2.5', String(ERROR_REPORTS.dailyMaxMax + 1)]) {
      await type(v.container.querySelector('input'), bad);
      await click(buttonByText(t.save, v.container));
      expect(v.container.textContent).toContain(t.invalid({ min: ERROR_REPORTS.dailyMaxMin, max: ERROR_REPORTS.dailyMaxMax }));
    }
    expect(api.saveErrorMailLimit).not.toHaveBeenCalled();
    // 0 is valid: no e-mails at all
    api.saveErrorMailLimit.mockResolvedValue(limit({ dailyMax: 0, source: 'admin' }));
    await type(v.container.querySelector('input'), '0');
    await click(buttonByText(t.save, v.container));
    await flush();
    expect(api.saveErrorMailLimit).toHaveBeenCalledWith({ dailyMax: 0 });
  });

  it('warns when the administrator has no address, and says when the limit cannot be loaded', async () => {
    api.errorMailLimit.mockResolvedValue(limit());
    let v = await render('');
    const t = i18n.t().areas.admin.mail.errorMails;
    expect(v.container.textContent).toContain(t.noAddress);
    await v.unmount();
    view = null;
    api.errorMailLimit.mockRejectedValue(new Error('offline'));
    v = await render('boss@example.org');
    expect(v.container.querySelector('[role="alert"]')?.textContent).toContain(t.loadFailed);
  });
});
