import { LOCALES } from '@plan/config';
import { localeSync } from '@plan/i18n/all';
import { describe, expect, it } from 'vitest';
import { eventLabels, priorityLabel } from '../src/i18n/v8.ts';

/** Regression: recovery, offline queue, event labels and new priorities use the selected locale. */
describe('v8 localized recovery and status text', () => {
  it.each(LOCALES.map(({ code }) => code))('%s provides all the new interface texts', (code) => {
    const { m } = localeSync(code);
    for (const value of Object.values(m.login.reset)) expect(value.trim().length).toBeGreaterThan(0);
    expect(m.login.reset.title).not.toBe('');
    expect(m.connection.pendingChanges).not.toBe('');
    expect(m.connection.reviewChanges).not.toBe('');
    const labels = eventLabels(m);
    expect(Object.keys(labels).sort()).toEqual(['cancelled', 'conflict', 'doing', 'done', 'failed', 'outside', 'todo', 'waiting'].sort());
    for (const value of Object.values(labels)) expect(value.trim().length).toBeGreaterThan(0);
    for (const choice of ['very_high', 'low', ''] as const) expect(priorityLabel(m, code, choice).trim()).not.toBe('');
  });

  it('does not fall back to English for any supported non-English locale', () => {
    const english = localeSync('en_GB').m;
    for (const { code } of LOCALES) {
      if (code.startsWith('en_')) continue;
      const { m } = localeSync(code);
      expect(m.login.reset.title).not.toBe(english.login.reset.title);
      expect(m.login.reset.requested).not.toBe(english.login.reset.requested);
      expect(m.connection.pendingChanges).not.toBe(english.connection.pendingChanges);
      expect(m.connection.reviewChanges).not.toBe(english.connection.reviewChanges);
      for (const status of Object.keys(eventLabels(m)) as (keyof typeof m.status.events)[]) {
        expect(eventLabels(m)[status]).not.toBe(eventLabels(english)[status]);
      }
      for (const choice of ['very_high', 'low', ''] as const) {
        expect(priorityLabel(m, code, choice)).not.toBe(priorityLabel(english, 'en_GB', choice));
      }
    }
  });

  it('uses Spanish and Portuguese for event statuses and priority choices', () => {
    for (const code of ['es_CL', 'pt_BR'] as const) {
      const { m } = localeSync(code);
      const english = localeSync('en_GB').m;
      for (const status of Object.keys(eventLabels(m)) as (keyof typeof m.status.events)[]) {
        expect(eventLabels(m)[status]).not.toBe(eventLabels(english)[status]);
      }
      for (const choice of ['very_high', 'low', ''] as const) {
        expect(priorityLabel(m, code, choice)).not.toBe(priorityLabel(english, 'en_GB', choice));
      }
    }
  });
});
