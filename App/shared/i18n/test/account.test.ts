import { LOCALES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { accountMessages } from '../src/account.ts';

describe('account, profile photo and mail text', () => {
  it.each(LOCALES.map(({ code }) => code))('has usable messages for %s', (code) => {
    const { avatar, mail, resetBody } = accountMessages(code);
    expect(avatar.title).toBeTruthy();
    expect(avatar.tooLarge).toContain('3');
    expect(mail.codeEmail('912058')).toContain('912058');
    expect(Object.values(mail.delivery)).toHaveLength(6);
    expect(Object.values(mail.delivery).every(Boolean)).toBe(true);
    expect(resetBody(60)).toContain('60');
    if (!code.startsWith('en')) expect(mail.codeEmail('912058')).not.toBe(accountMessages('en_GB').mail.codeEmail('912058'));
  });
});
