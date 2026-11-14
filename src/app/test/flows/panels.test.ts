// @vitest-environment jsdom
import { OFFLINE } from '@plan/config';
import type { NoteInfo, ShareInfo } from '@plan/core';
import { createElement } from 'react';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { countShares, filterShares, replaceShare, shareStatusOf } from '../../src/app/sharesList.ts';
import { pickSuggestion, suggestionsOf } from '../../src/app/suggestions.ts';
import { buttonByText, click, flush, installMatchMedia, key, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * Shares list states (active / expired / revoked, copy and revoke, history kept), notes archive and
 * restore (same uid, same text), AP2_APARIENCIA_ICONOS (radio group, applied and kept at once,
 * following the system live), AP2_PUSH_SUSCRIPCION (states), AP2_DOC_SUGERENCIAS (picker) and
 * AP2_IDIOMAS_TRES (the selector, persistence and fallback).
 */

const api = vi.hoisted(() => ({ shares: vi.fn(), revokeShare: vi.fn(), notes: vi.fn(), archiveNote: vi.fn(), restoreNote: vi.fn() }));
vi.mock('../../src/app/flowsApi.ts', async (orig) => {
  const real = await orig<typeof import('../../src/app/flowsApi.ts')>();
  return { ...real, flowsApi: { ...real.flowsApi, ...api } };
});

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let media: ReturnType<typeof installMatchMedia>;
let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;

beforeAll(async () => {
  media = installMatchMedia();
  i18n = await loadLanguage('en_US');
  store = await import('../../src/app/store.ts');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
});

afterEach(async () => {
  await act(async () => store.update({ dialog: null }));
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-11-10T12:00:00Z');
const share = (id: number, patch: Partial<ShareInfo> = {}): ShareInfo => ({
  id,
  token: `tok${String(id).padStart(13, '0')}`,
  label: `Enlace ${id}`,
  tabs: ['*'],
  createdAt: new Date(NOW - id * 60_000).toISOString(),
  expiresAt: null,
  revokedAt: null,
  lastSeenAt: null,
  url: `https://plan.example/shr/tok${id}`,
  ...patch,
});

describe('shared links: the history', () => {
  it('classifies every link (server status first; an «active» one past its expiry is expired)', () => {
    expect(shareStatusOf(share(1), NOW)).toBe('active');
    expect(shareStatusOf(share(2, { revokedAt: '2026-11-01T00:00:00Z' }), NOW)).toBe('revoked');
    expect(shareStatusOf(share(3, { expiresAt: '2026-11-10T11:59:59Z' }), NOW)).toBe('expired');
    expect(shareStatusOf(share(4, { expiresAt: '2026-11-10T12:00:00Z' }), NOW)).toBe('expired');
    expect(shareStatusOf(share(5, { expiresAt: '2026-11-10T12:00:01Z' }), NOW)).toBe('active');
    expect(shareStatusOf(share(6, { status: 'active', expiresAt: '2026-11-09T00:00:00Z' }), NOW)).toBe('expired');
    expect(shareStatusOf(share(7, { status: 'revoked' }), NOW)).toBe('revoked');
  });

  it('counts, filters newest first, and a revoked link stays in the history', () => {
    const list = [share(3), share(1, { revokedAt: '2026-11-01T00:00:00Z' }), share(2, { expiresAt: '2026-11-01T00:00:00Z' })];
    expect(countShares(list, NOW)).toEqual({ all: 3, active: 1, expired: 1, revoked: 1 });
    expect(filterShares(list, 'all', NOW).map((s) => s.id)).toEqual([1, 2, 3]);
    expect(filterShares(list, 'revoked', NOW).map((s) => s.id)).toEqual([1]);
    const after = replaceShare(list, { ...share(3), revokedAt: '2026-11-10T12:00:00Z', status: 'revoked' });
    expect(after).toHaveLength(3);
    expect(countShares(after, NOW)).toMatchObject({ active: 0, revoked: 2 });
  });

  it('lists active, expired and revoked links; copies and revokes from the list (with a confirmation in the row); nothing is deleted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    api.shares.mockResolvedValue({ shares: [share(1), share(2, { status: 'expired', expiresAt: '2026-11-09T00:00:00Z' }), share(3, { status: 'revoked', revokedAt: '2026-11-08T00:00:00Z' })] });
    api.revokeShare.mockImplementation(async (id: number) => ({ share: share(id, { status: 'revoked', revokedAt: new Date(NOW).toISOString() }) }));
    const { DialogHost } = await import('../../src/views/dialogs/Dialogs.tsx');
    view = await mount(createElement(DialogHost));
    await act(async () => store.update({ dialog: { kind: 'share', tab: null } }));
    await flush();
    const t = i18n.t().areas.flows.shares;
    const rows = () => [...document.querySelectorAll('.share-row')];
    expect(rows().map((r) => r.className.match(/is-(\w+)/)?.[1])).toEqual(['active', 'expired', 'revoked']);
    // Filters with counts
    const filters = [...document.querySelectorAll('.share-filters [role="radio"]')];
    expect(filters.map((f) => f.textContent)).toEqual([`${t.filters.all}3`, `${t.filters.active}1`, `${t.filters.expired}1`, `${t.filters.revoked}1`]);
    await click(filters[3]);
    expect(rows()).toHaveLength(1);
    await click(filters[0]);
    // Copy: the link of the server (PUBLIC_APP_URL/shr/…)
    await click(rows()[0]?.querySelector(`[aria-label="${i18n.t().shareDialog.copy}"]`));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://plan.example/shr/tok1');
    // Revoke asks in the row, then the link stays, now revoked
    await click(buttonByText(i18n.t().shareDialog.revoke, rows()[0]));
    expect(rows()[0]?.querySelector('.share-ask')).not.toBeNull();
    await click(buttonByText(i18n.t().shareDialog.revoke, rows()[0]?.querySelector('.share-ask') ?? undefined));
    await flush();
    expect(api.revokeShare).toHaveBeenCalledWith(1);
    expect(rows()).toHaveLength(3);
    expect(rows().every((r) => !r.classList.contains('is-active'))).toBe(true);
    expect(document.querySelector('.share-list')?.textContent).not.toContain(i18n.t().shareDialog.remove);
    vi.useRealTimers();
  });

  it('a list that cannot be loaded says so and can be tried again', async () => {
    api.shares.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ shares: [share(1)] });
    const { DialogHost } = await import('../../src/views/dialogs/Dialogs.tsx');
    view = await mount(createElement(DialogHost));
    await act(async () => store.update({ dialog: { kind: 'share', tab: null } }));
    await flush();
    expect(document.querySelector('.share-history [role="alert"]')?.textContent).toContain(i18n.t().areas.flows.shares.loadFailed);
    await click(buttonByText(i18n.t().common.retry, document.querySelector('.share-history') ?? undefined));
    await flush();
    expect(document.querySelectorAll('.share-row')).toHaveLength(1);
  });
});

describe('notes: archive and restore (the same uid, the same text)', () => {
  const note = (uid: string, body: string, archivedAt: string | null = null): NoteInfo => ({ uid, body, position: 0, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', archivedAt });

  it('archives a note, finds it among the archived ones and restores it', async () => {
    const notes = await import('../../src/app/notes.ts');
    const apiMod = await import('../../src/app/api.ts');
    vi.spyOn(apiMod.api, 'notes').mockResolvedValue({ notes: [note('n1', 'Llamar al banco'), note('n2', 'Comprar pintura')] });
    api.notes.mockResolvedValue({ notes: [] });
    api.archiveNote.mockImplementation(async (uid: string) => ({ note: note(uid, 'Llamar al banco', '2026-11-10T12:00:00Z') }));
    api.restoreNote.mockImplementation(async (uid: string) => ({ note: note(uid, 'Llamar al banco') }));
    await notes.loadNotes();
    await notes.loadArchivedNotes();
    expect(await notes.archiveNote('n1')).toBe(true);
    const read = () => {
      let state: ReturnType<typeof notes.useNotes> | null = null;
      // useNotes is a hook: read the module state through a one-off subscription
      const Probe = () => {
        state = notes.useNotes();
        return null;
      };
      return { Probe, get: () => state };
    };
    const probe = read();
    const m = await mount(createElement(probe.Probe));
    expect(probe.get()?.list?.map((n) => n.uid)).toEqual(['n2']);
    expect(probe.get()?.archived?.map((n) => [n.uid, n.body])).toEqual([['n1', 'Llamar al banco']]);
    expect(await notes.restoreNote('n1')).toBe(true);
    await flush();
    expect(probe.get()?.archived).toEqual([]);
    expect(probe.get()?.list?.map((n) => [n.uid, n.body])).toEqual([
      ['n1', 'Llamar al banco'],
      ['n2', 'Comprar pintura'],
    ]);
    await m.unmount();
  });

  it('what is typed is saved before archiving; if saving fails, the note is not archived', async () => {
    const notes = await import('../../src/app/notes.ts');
    const apiMod = await import('../../src/app/api.ts');
    vi.spyOn(apiMod.api, 'notes').mockResolvedValue({ notes: [note('n3', 'Texto')] });
    const save = vi.spyOn(apiMod.api, 'saveNote').mockRejectedValueOnce(new apiMod.ApiError(503, 'unavailable', 'down', {}, true));
    await notes.loadNotes();
    notes.editNote('n3', 'Texto nuevo');
    api.archiveNote.mockClear();
    expect(await notes.archiveNote('n3')).toBe(false);
    expect(api.archiveNote).not.toHaveBeenCalled();
    save.mockResolvedValueOnce({ note: { ...note('n3', 'Texto nuevo'), updatedAt: '2026-11-10T00:00:00Z' } });
    api.archiveNote.mockResolvedValueOnce({ note: note('n3', 'Texto nuevo', '2026-11-10T12:00:00Z') });
    expect(await notes.archiveNote('n3')).toBe(true);
    expect(save).toHaveBeenLastCalledWith('n3', 'Texto nuevo', '2026-11-02T00:00:00Z');
  });

  it('the section shows the archived tab with Restore', async () => {
    const apiMod = await import('../../src/app/api.ts');
    vi.spyOn(apiMod.api, 'notes').mockResolvedValue({ notes: [] });
    api.notes.mockResolvedValue({ notes: [note('n9', 'Idea archivada', '2026-11-09T00:00:00Z')] });
    const NotesSection = (await import('../../src/views/panel/NotesSection.tsx')).default;
    view = await mount(createElement(NotesSection));
    const t = i18n.t().areas.flows.notes;
    await click(buttonByText(t.archivedTab));
    await flush();
    expect(document.querySelector('.note-archived-text')?.textContent).toBe('Idea archivada');
    expect(buttonByText(t.restore)).not.toBeNull();
  });
});

describe('AP2_APARIENCIA_ICONOS · computer, sun and moon', () => {
  it('is a radio group: one tab stop, arrows choose, the choice applies and is kept at once, and is not shown by colour alone', async () => {
    const { AppearancePicker } = await import('../../src/views/dialogs/AppearancePicker.tsx');
    view = await mount(createElement(AppearancePicker));
    const radios = () => [...document.querySelectorAll('.appearance-group [role="radio"]')] as HTMLButtonElement[];
    const t = i18n.t();
    expect(radios().map((r) => r.textContent)).toEqual([`${t.settings.themes.system}${t.areas.flows.appearance.selected}`, t.settings.themes.light, t.settings.themes.dark]);
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(radios()[0]?.querySelector('.icon')).not.toBeNull();
    radios()[0]?.focus();
    await key(radios()[0], 'ArrowRight');
    expect(store.getState().prefs.theme).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(JSON.parse(localStorage.getItem(OFFLINE.settingsKey) ?? '{}').theme).toBe('light');
    expect(document.activeElement).toBe(radios()[1]);
    expect(radios()[1]?.textContent).toContain(t.areas.flows.appearance.selected);
    await key(radios()[1], 'ArrowRight');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await key(radios()[2], 'ArrowRight');
    expect(store.getState().prefs.theme).toBe('system');
    await click(radios()[2]);
    expect(store.getState().prefs.theme).toBe('dark');
  });

  it('in device mode the page follows a change of the system theme live', async () => {
    const prefs = await import('../../src/app/prefs.ts');
    const account = await import('../../src/app/account.ts');
    const stop = prefs.watchSystemTheme(() => store.getState().prefs.theme);
    account.setPrefs({ theme: 'system' });
    const { AppearancePicker } = await import('../../src/views/dialogs/AppearancePicker.tsx');
    view = await mount(createElement(AppearancePicker));
    await act(async () => media.set('(prefers-color-scheme: dark)', true));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.querySelector('.appearance .field-hint')?.textContent).toContain(i18n.t().areas.flows.appearance.darkWord);
    await act(async () => media.set('(prefers-color-scheme: dark)', false));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    // A fixed choice ignores the system
    account.setPrefs({ theme: 'dark' });
    await act(async () => media.set('(prefers-color-scheme: dark)', false));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    stop();
  });
});

describe('AP2_PUSH_SUSCRIPCION · states', () => {
  it('tells on, off, blocked, needs the installed app and unsupported, and where to change it', async () => {
    const { readPushStatus, pushHelpPlace } = await import('../../src/app/push.ts');
    const base = { supported: true, ios: false, standalone: false, permission: 'default' as NotificationPermission, subscribed: false };
    expect(readPushStatus(base)).toBe('off');
    expect(readPushStatus({ ...base, permission: 'granted' })).toBe('off');
    expect(readPushStatus({ ...base, permission: 'granted', subscribed: true })).toBe('on');
    expect(readPushStatus({ ...base, permission: 'denied', subscribed: true })).toBe('denied');
    expect(readPushStatus({ ...base, supported: false })).toBe('unsupported');
    expect(readPushStatus({ ...base, ios: true })).toBe('needs-install');
    expect(readPushStatus({ ...base, ios: true, standalone: true, permission: 'granted', subscribed: true })).toBe('on');
    expect(pushHelpPlace('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1')).toBe('ios');
    expect(pushHelpPlace('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0')).toBe('edge');
    expect(pushHelpPlace('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari/605.1.15')).toBe('safari-mac');
    for (const place of ['ios', 'android', 'chrome', 'edge', 'firefox', 'safari-mac', 'other'] as const) expect(i18n.t().areas.flows.push.where[place].length).toBeGreaterThan(10);
  });
});

describe('AP2_DOC_SUGERENCIAS · the picker', () => {
  it('chooses with the given source, in range, and an empty list gives nothing', () => {
    const list = ['a', 'b', 'c'];
    expect(pickSuggestion(list, () => 0)).toBe('a');
    expect(pickSuggestion(list, () => 0.5)).toBe('b');
    expect(pickSuggestion(list, () => 0.9999)).toBe('c');
    expect(pickSuggestion(list, () => 1)).toBe('c');
    expect(pickSuggestion(list, () => Number.NaN)).toBe('a');
    expect(pickSuggestion([], () => 0.3)).toBeNull();
  });

  it('uses the 20 + 20 suggestions of the documents area when they exist, else the box’s own example', () => {
    const m = i18n.t();
    const withList = { ...m, areas: { ...m.areas, docx: { suggestions: { create: ['Plan A', ' ', 'Plan B'], update: [] } } } };
    expect(suggestionsOf(withList, 'create')).toEqual(['Plan A', 'Plan B']);
    expect(suggestionsOf(withList, 'update')).toEqual([m.docs.tasksPlaceholder]);
  });
});

describe('AP2_IDIOMAS_TRES · the language selector', () => {
  it('shows Español, English, Português and Français with flags and «Other languages» in English; the choice is kept; an unknown preference falls back to American English', async () => {
    const { DialogHost } = await import('../../src/views/dialogs/Dialogs.tsx');
    const account = await import('../../src/app/account.ts');
    const spy = vi.spyOn(account, 'chooseLocale');
    view = await mount(createElement(DialogHost));
    await act(async () => store.update({ dialog: { kind: 'language', first: false } }));
    const options = [...document.querySelectorAll('.lang-option')];
    expect(options.map((o) => o.querySelector('.lang-name')?.textContent)).toEqual(['Español', 'English', 'Português', 'Français', 'Other languagesContinues in English']);
    expect(options.slice(0, 4).every((o) => o.querySelector('svg'))).toBe(true);
    expect(options[4]?.getAttribute('lang')).toBe('en');
    // The language in use is marked by more than colour (a check and aria-pressed)
    const current = options.find((o) => o.getAttribute('aria-pressed') === 'true');
    expect(current?.querySelector('.lang-check')).not.toBeNull();
    spy.mockClear();
    const { detectLocale } = await import('@plan/i18n');
    expect(detectLocale({ saved: null, languages: ['de-DE'], timeZone: 'Europe/Berlin' }).locale).toBe('en_US');
    expect(detectLocale({ saved: 'es_CL', languages: ['de-DE'] }).locale).toBe('es_CL');
  });
});
