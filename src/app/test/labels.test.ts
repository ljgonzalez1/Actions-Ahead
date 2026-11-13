import { countdown, formatCountdown } from '@plan/core';
import { cleanNotes, cleanProfileText } from '@plan/core/policy';
import { localeSync } from '@plan/i18n/all';
import { describe, expect, it } from 'vitest';
import { activityLabel } from '../src/lib/activity.ts';

const ch = (...codes: number[]): string => String.fromCodePoint(...codes);

describe('activity log labels', () => {
  const en = localeSync('en_US').m;
  const es = localeSync('es_CL').m;

  it('names known actions in the language of the interface', () => {
    expect(activityLabel(en, 'login')).toBe('Signed in');
    expect(activityLabel(es, 'admin-approve')).toBe(es.activity.actions['admin-approve']);
    expect(activityLabel(es, 'admin-approve')).not.toBe(activityLabel(en, 'admin-approve'));
  });

  it('groups the progress of steps under one name', () => {
    expect(activityLabel(en, 'step-checked')).toBe(en.activity.step);
    expect(activityLabel(es, 'step-option-chosen')).toBe(es.activity.step);
  });

  it('shows unknown actions (from a newer server) as they are', () => {
    expect(activityLabel(en, 'something-new')).toBe('something-new');
  });
});

describe('countdowns (D:HH:MM)', () => {
  const now = new Date(2026, 10, 6, 10, 0, 0);

  it('counts days, hours and minutes until a moment', () => {
    const c = countdown(new Date(2026, 10, 7, 12, 30, 0), now);
    expect(formatCountdown(c)).toBe('1:02:30');
    expect(c.past).toBe(false);
  });

  it('rounds the last seconds up while counting down', () => {
    expect(formatCountdown(countdown(new Date(2026, 10, 6, 10, 0, 20), now))).toBe('0:00:01');
  });

  it('tells when the moment already passed', () => {
    const c = countdown(new Date(2026, 10, 6, 7, 45, 0), now);
    expect(c.past).toBe(true);
    expect(formatCountdown(c)).toBe('0:02:15');
  });
});

describe('texts of accounts (shared with the server)', () => {
  it('cleans profile fields: spaces collapsed, invisible characters removed', () => {
    expect(cleanProfileText(`  Ana${ch(0x200b)}   María  `)).toBe('Ana María');
  });

  it('keeps the line breaks of notes and removes controls and direction overrides', () => {
    expect(cleanNotes(`Hola,\r\nsoy Ana${ch(0x202e)}.\n\n\n\n\nGracias${ch(7)}`)).toBe('Hola,\nsoy Ana.\n\n\nGracias');
  });

  it('cuts notes at the maximum', () => {
    expect(cleanNotes('x'.repeat(50), 10)).toBe('x'.repeat(10));
  });
});
