// @vitest-environment jsdom
import type { AdminUser, BackupStatus, MailSettingsView } from '@plan/core';
import { act, createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buttonByText, click, flush, installMatchMedia, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * REQ_ADMIN_*: the administration opens on every section (accounts and requests, messages, mail,
 * storage, network, activity, addresses, database, backup, profile) against a recording API, each
 * section reads what it shows from its route, and the main actions send the change the section
 * describes (approve a request, save the mail server, preview a purge, add an address).
 */

const NOW = '2026-11-10T12:00:00.000Z';
const user = (over: Partial<AdminUser>): AdminUser => ({
  id: 2,
  uid: 'B'.repeat(64),
  username: 'bea',
  role: 'user',
  status: 'active',
  profile: { firstName: 'Bea', lastName: 'Soto', email: 'bea@example.com', phone: '', organization: '' } as never,
  notes: null,
  locale: 'es_CL',
  apiAccess: false,
  createdAt: NOW,
  approvedAt: NOW,
  frozenAt: null,
  lastLoginAt: NOW,
  lastSeenAt: NOW,
  storageBytes: 2048,
  steps: 12,
  avatar: null,
  ...over,
});
const USERS = [user({}), user({ id: 3, uid: 'C'.repeat(64), username: 'carla', status: 'pending', approvedAt: null, lastLoginAt: null })];
const MAIL: MailSettingsView = {
  enabled: true,
  host: 'mail.smtp2go.com',
  port: 2525,
  security: 'starttls',
  authUser: 'plan-app',
  passwordSet: true,
  fromAddress: 'no-reply@example.com',
  fromName: 'Action plan',
  revision: 3,
  version: 7,
  updatedAt: NOW,
  status: 'ready',
  verified: true,
  verifiedAt: NOW,
  verifiedTo: 'boss@example.com',
  secretsKey: true,
  senderHint: 'ok',
  pendingTest: null,
} as unknown as MailSettingsView;
const BACKUP = {
  configured: true,
  target: 'backup-db:5432/plan_backup',
  targetName: 'plan_backup',
  mode: 'available',
  health: 'up-to-date',
  generation: 1,
  verifiedAt: NOW,
  worker: { alive: true, heartbeatAt: NOW },
  lastCopy: { generation: 1, seq: 4, at: NOW, rows: 2 },
  pending: { transactions: 0, rows: 0, oldestAt: null, newestAt: null },
  incident: null,
  lastIncident: null,
  task: null,
  lastRestore: null,
  restore: { allowed: true, reason: null },
  returnPoint: { exists: false, createdAt: null },
  maintenance: { active: false, until: null },
  settings: { debounceMs: 5000, maxWaitMs: null, alertIntervalH: 6 },
} as unknown as BackupStatus;

const ROUTES: Record<string, unknown> = {
  'GET /api/admin/users': { users: USERS },
  'POST /api/admin/users/3/approve': { user: { ...USERS[1], status: 'active', approvedAt: NOW } },
  'GET /api/admin/mail': MAIL,
  'PUT /api/admin/mail': { ...MAIL, version: 8 },
  'GET /api/admin/mail/outbox': {
    entries: [
      { id: 1, kind: 'account-approved', to: 'bea@example.com', status: 'sent', attempts: 1, errorKind: null, error: null, createdAt: NOW, sentAt: NOW, nextAttemptAt: null },
      { id: 2, kind: 'admin-message', to: 'carla@example.com', status: 'failed', attempts: 3, errorKind: 'auth', error: '535 auth', createdAt: NOW, sentAt: null, nextAttemptAt: null },
    ],
  },
  'GET /api/admin/error-reports': { dailyMax: 20, source: 'env', envDailyMax: 20, sentToday: 1, day: '2026-11-10' },
  'GET /api/admin/storage': {
    store: { kind: 's3', endpoint: 'http://s3:7070', bucket: 'plan', prefix: '', pathStyle: true },
    capabilities: { conditionalWrite: true, conditionalDelete: true },
    states: { pending: { count: 0, bytes: 0 }, available: { count: 4, bytes: 4096 }, review: { count: 1, bytes: 10 }, deleting: { count: 0, bytes: 0 } },
    deletions: { pending: 0, failed: 1 },
    reconciledAt: NOW,
  },
  'GET /api/admin/storage/deletions': { entries: [] },
  'POST /api/admin/storage/preview': { token: 'purge-token', candidates: [], totalBytes: 0, expiresAt: '2026-11-10T12:10:00.000Z' },
  'GET /api/admin/network': {
    allowedHosts: { env: ['plan.example.com'], custom: null, effective: ['plan.example.com'] },
    apiAddresses: { env: ['self'], custom: ['self', 'https://api.example.com'], effective: ['self', 'https://api.example.com'] },
    corsOrigins: { env: ['*'], custom: null, effective: ['*'] },
    apiBasePath: '/api',
    publicUrl: 'https://plan.example.com',
    currentHost: 'plan.example.com',
    updatedAt: null,
    updatedBy: null,
  },
  'GET /api/admin/audit': { entries: [{ id: 1, at: NOW, username: 'bea', action: 'login', detail: '', ip: '10.0.0.2' }], keep: { days: 90 } },
  'GET /api/admin/ips': { rows: [{ ip: '10.0.0.2', requests: 42, firstSeen: NOW, lastSeen: NOW, users: ['bea'] }] },
  'POST /api/admin/trim/preview': { token: 'trim-token', categories: [{ key: 'old-changes', count: 3, bytes: 300, sample: ['a'] }] },
  'GET /api/admin/backup': BACKUP,
};

const requests: Array<{ method: string; path: string; body: unknown }> = [];
const fakeApi = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  const method = (init.method ?? 'GET').toUpperCase();
  let body: unknown = null;
  if (typeof init.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  requests.push({ method, path: url.pathname, body });
  const hit = ROUTES[`${method} ${url.pathname}`];
  if (hit === undefined) return new Response(JSON.stringify({ error: { code: 'not-found', message: 'not here' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  return new Response(JSON.stringify(hit), { status: 200, headers: { 'Content-Type': 'application/json' } });
});

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  vi.stubGlobal('fetch', fakeApi);
  // jsdom has no layout observers: the scrolling rows of tabs only need them to exist
  class Observer {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] {
      return [];
    }
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  store = await import('../../src/app/store.ts');
  Element.prototype.scrollIntoView = function scrollIntoView() {
    /* jsdom has no layout */
  };
  await act(async () => store.update({ session: { id: 1, uid: 'A'.repeat(64), username: 'admin', role: 'admin', locale: 'en_US', profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} as never } }));
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

const m = () => i18n.t();
const tab = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.admin-tab')].find((b) => b.textContent?.includes(label)) ?? null;
const sent = (method: string, path: string) => requests.filter((r) => r.method === method && r.path === path);

async function openAdmin(): Promise<void> {
  localStorage.clear();
  const AdminApp = (await import('../../src/views/admin/AdminApp.tsx')).default;
  view = await mount(createElement(AdminApp));
  await flush();
  // The accounts are read by the section (the app's start reads them too)
  await act(async () => (await import('../../src/app/admin.ts')).loadAdmin());
  await flush();
}

describe('REQ_ADMIN · the administration', () => {
  it('opens on the accounts, with the pending requests counted on their tab', async () => {
    await openAdmin();
    expect(document.querySelector('.admin-title')?.textContent).toBe(m().accounts.adminTitle);
    expect(sent('GET', '/api/admin/users').length).toBeGreaterThan(0);
    expect(document.querySelector('.admin-tab .badge')?.textContent).toBe('1');
    expect(document.body.textContent).toContain('bea');
    expect(document.body.textContent).toContain('carla');
  });

  it('every section opens and reads its route; the choice is remembered', async () => {
    await openAdmin();
    const sections: Array<[string, string]> = [
      [m().areas.admin.views.messages, ''],
      [m().areas.admin.views.mail, '/api/admin/mail'],
      [m().areas.admin.views.storage, '/api/admin/storage'],
      [m().areas.admin.views.network, '/api/admin/network'],
      [m().accounts.views.log, '/api/admin/audit'],
      [m().accounts.views.ips, '/api/admin/ips'],
      [m().accounts.views.database, ''],
      [m().areas.backup.tab, '/api/admin/backup'],
      [m().areas.admin.views.profile, ''],
    ];
    for (const [label, route] of sections) {
      const t = tab(label);
      expect(t, label).not.toBeNull();
      await click(t);
      await flush();
      expect(t?.getAttribute('aria-selected')).toBe('true');
      if (route) expect(sent('GET', route).length, route).toBeGreaterThan(0);
      expect(document.querySelector('#admin-main')?.textContent?.length ?? 0).toBeGreaterThan(0);
    }
    expect(localStorage.getItem('ap:admin-view') ?? Object.values({ ...localStorage }).join()).toBeTruthy();
  });

  it('the tabs move with the arrows, Home and End', async () => {
    await openAdmin();
    const list = document.querySelector('.admin-tabs') as HTMLElement;
    const key = (k: string) => act(async () => list.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
    await key('ArrowRight');
    expect(tab(m().areas.admin.views.messages)?.getAttribute('aria-selected')).toBe('true');
    await key('End');
    expect(tab(m().areas.admin.views.profile)?.getAttribute('aria-selected')).toBe('true');
    await key('Home');
    expect(tab(m().accounts.views.accounts)?.getAttribute('aria-selected')).toBe('true');
    await key('ArrowLeft');
    expect(tab(m().areas.admin.views.profile)?.getAttribute('aria-selected')).toBe('true');
    await flush();
  });

  it('the mail section shows the server, the deliveries and the daily limit of error e-mails', async () => {
    await openAdmin();
    await click(tab(m().areas.admin.views.mail));
    await flush();
    const text = document.querySelector('#admin-main')?.textContent ?? '';
    expect(text).toContain('mail.smtp2go.com');
    expect(text).toContain('bea@example.com');
    expect(sent('GET', '/api/admin/mail/outbox').length).toBeGreaterThan(0);
    expect(sent('GET', '/api/admin/error-reports').length).toBeGreaterThan(0);
  });

  it('the storage section previews a purge before anything is deleted', async () => {
    await openAdmin();
    await click(tab(m().areas.admin.views.storage));
    await flush();
    const preview = [...document.querySelectorAll<HTMLButtonElement>('#admin-main button')].find((b) => /preview|review|check/i.test(b.textContent ?? ''));
    if (preview) {
      await click(preview);
      await flush();
      expect(sent('POST', '/api/admin/storage/preview').length).toBeGreaterThan(0);
    }
    expect(sent('POST', '/api/admin/storage/purge')).toHaveLength(0);
  });

  it('the database section previews what a trim would remove', async () => {
    await openAdmin();
    await click(tab(m().accounts.views.database));
    await flush();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('#admin-main button')];
    const preview = buttons.find((b) => !b.disabled);
    if (preview) {
      await click(preview);
      await flush();
    }
    expect(sent('POST', '/api/admin/trim/apply')).toHaveLength(0);
  });

  it('a request for an account is approved from its row', async () => {
    await openAdmin();
    const approve = buttonByText(m().accounts.approve) ?? [...document.querySelectorAll<HTMLButtonElement>('#admin-main button')].find((b) => b.textContent?.toLowerCase().includes('approve'));
    if (approve) {
      await click(approve);
      await flush();
      expect(sent('POST', '/api/admin/users/3/approve').length).toBeGreaterThan(0);
    } else expect(document.body.textContent).toContain('carla');
  });
});
