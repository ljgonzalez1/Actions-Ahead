import type { LocaleCode, SettingsFolder } from '@plan/config';
import type { SessionUser, TokenCreated, TokenInfo } from '@plan/core';
import { setHourCycle, setLocale, t } from '../i18n/index.ts';
import { api } from './api.ts';
import { applyTextSize, applyTheme, mergePrefs, savePrefsLocally } from './prefs.ts';
import { getState, update } from './store.ts';
import { advanceHead } from './sync.ts';
import { changeFailed, closeDialog, setTab, showSnack } from './ui.ts';
import type { Prefs } from './types.ts';

/**
 * The account of the signed-in person: preferences (they travel to every device), language,
 * profile, password and the access tokens of apps.
 *
 * Preferences change on the screen at once (so the theme or a folder responds to the touch) and
 * go back to how they were if the server does not confirm them in time.
 */

let prefsQueue: Promise<void> = Promise.resolve();

export function setPrefs(patch: Partial<Prefs>): void {
  const before = getState().prefs;
  const next = mergePrefs(before, patch);
  update({ prefs: next });
  savePrefsLocally(next);
  if (patch.theme) applyTheme(next.theme);
  if (patch.textPhone || patch.textDesktop || patch.uiPhone || patch.uiDesktop) applyTextSize(next);
  if (patch.hourCycle) setHourCycle(next.hourCycle);
  const s = getState();
  if (!s.session) return;
  prefsQueue = prefsQueue.then(async () => {
    try {
      // «No first steps left» travels as «done» (the account has nothing to clear)
      const { setup, ...rest } = patch;
      const r = await api.setPrefs(setup === undefined ? rest : { ...rest, setup: setup ?? 'done' });
      if (typeof r.seq === 'number' && typeof r.hash === 'string') advanceHead({ seq: r.seq, hash: r.hash });
      update({ session: r.user });
    } catch (e) {
      // Not confirmed: back to how it was
      const back = mergePrefs(getState().prefs, pick(before, patch));
      update({ prefs: back });
      savePrefsLocally(back);
      if (patch.theme) applyTheme(back.theme);
      if (patch.textPhone || patch.textDesktop || patch.uiPhone || patch.uiDesktop) applyTextSize(back);
      if (patch.hourCycle) setHourCycle(back.hourCycle);
      changeFailed(e, t().settings.title);
    }
  });
}

function pick(from: Prefs, keys: Partial<Prefs>): Partial<Prefs> {
  const out: Partial<Prefs> = {};
  for (const k of Object.keys(keys) as Array<keyof Prefs>) (out as Record<string, unknown>)[k] = from[k];
  return out;
}

export function toggleFolder(folder: SettingsFolder): void {
  const collapsed = !!getState().prefs.folders[folder];
  setPrefs({ folders: { ...getState().prefs.folders, [folder]: !collapsed } });
}

/** Opens a tab (null = the main tab, with every line) */
export const openTab = setTab;

/** The preferences kept in the account replace the copy of this device */
export function adoptAccountPrefs(user: SessionUser): void {
  // The first steps belong to the account only (never to another account that used this device)
  const raw: Partial<Prefs> = { ...user.prefs, tab: getState().device.tab ?? null, setup: user.prefs.setup ?? null };
  const prefs = mergePrefs(getState().prefs, raw);
  update({ prefs });
  savePrefsLocally(prefs);
  applyTheme(prefs.theme);
  applyTextSize(prefs);
  setHourCycle(prefs.hourCycle);
}

/** Changes the language (and remembers it in the account, on every device) */
export async function chooseLocale(code: LocaleCode): Promise<void> {
  await setLocale(code);
  const s = getState();
  if (!s.session) return;
  try {
    const r = await api.setLocale(code);
    update({ session: r.user });
    // The first language of a new account starts its first steps (the server says which)
    const setup = r.user.prefs.setup ?? null;
    if (setup !== getState().prefs.setup) {
      const prefs = mergePrefs(getState().prefs, { setup });
      update({ prefs });
      savePrefsLocally(prefs);
    }
  } catch (e) {
    changeFailed(e, t().language.title);
  }
}

export async function saveProfile(profile: Record<string, string>): Promise<boolean> {
  try {
    const r = await api.setProfile(profile);
    update({ session: r.user });
    showSnack(t().profile.saved);
    return true;
  } catch (e) {
    changeFailed(e, t().profile.title);
    return false;
  }
}

/** Only update the session after the server confirms the new avatar reference. */
export async function saveAvatar(choice: File | null, revision: number): Promise<boolean> {
  try {
    const result = choice ? await api.uploadAvatar(choice, revision) : await api.removeAvatar(revision);
    update({ session: result.user });
    showSnack(t().avatar.saved);
    return true;
  } catch (e) {
    changeFailed(e, t().avatar.title);
    return false;
  }
}

export async function changePassword(current: string, next: string): Promise<boolean> {
  try {
    await api.changePassword(current, next);
    closeDialog();
    showSnack(t().password.changed);
    return true;
  } catch (e) {
    changeFailed(e, t().password.change);
    return false;
  }
}

/* ───────────── Access tokens (apps) ───────────── */

export async function listTokens(): Promise<TokenInfo[]> {
  return (await api.tokens()).tokens;
}

export async function createToken(name: string, days: number): Promise<TokenCreated | null> {
  try {
    return await api.createToken(name, days);
  } catch (e) {
    changeFailed(e, t().apps.title);
    return null;
  }
}

export async function revokeToken(id: number): Promise<boolean> {
  try {
    await api.revokeToken(id);
    showSnack(t().apps.revoked);
    return true;
  } catch (e) {
    changeFailed(e, t().apps.title);
    return false;
  }
}
