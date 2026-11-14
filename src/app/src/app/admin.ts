import type { AdminUser } from '@plan/core';
import { t } from '../i18n/index.ts';
import { saveBlob } from '../lib/files.ts';
import { api } from './api.ts';
import { getState, update } from './store.ts';
import type { AdminState } from './types.ts';
import { changeFailed, errorText, showError, showSnack } from './ui.ts';

/**
 * The administrator: accounts and requests for accounts (approve, freeze, delete with
 * everything they own), the activity log, the addresses that make requests and the trimming
 * of the database. Every change waits for the server's confirmation before it shows.
 */

const empty = (): AdminState => ({ users: [], audit: null, auditKeep: null, ips: null, trim: null, loading: false });

function patch(p: Partial<AdminState>): void {
  update((s) => ({ admin: { ...(s.admin ?? empty()), ...p } }));
}

export async function loadAdmin(): Promise<void> {
  patch({ loading: true });
  try {
    const r = await api.users();
    patch({ users: r.users });
  } catch (e) {
    showError(e, t().accounts.adminTitle);
  } finally {
    patch({ loading: false });
  }
}

function replaceUser(u: AdminUser): void {
  const users = getState().admin?.users ?? [];
  patch({ users: users.some((x) => x.id === u.id) ? users.map((x) => (x.id === u.id ? u : x)) : [...users, u] });
}

/** A change made from a form: the error comes back as a text the form shows (null = done) */
async function formAct<T>(fn: () => Promise<T>, done: (r: T) => void): Promise<string | null> {
  try {
    done(await fn());
    return null;
  } catch (e) {
    return errorText(e);
  }
}

/** A change made with one button: an error opens the error dialog */
async function act<T>(fn: () => Promise<T>, done: (r: T) => void, title: string): Promise<boolean> {
  try {
    done(await fn());
    return true;
  } catch (e) {
    changeFailed(e, title);
    return false;
  }
}

export const createUser = (body: Record<string, unknown>) =>
  formAct(
    () => api.createUser(body),
    (r) => {
      replaceUser(r.user);
      showSnack(t().admin.created({ name: r.user.username }));
    },
  );

export const updateUser = (id: number, body: Record<string, unknown>) =>
  formAct(
    () => api.updateUser(id, body),
    (r) => {
      replaceUser(r.user);
      showSnack(t().common.saved);
    },
  );

export const setUserPassword = (id: number, name: string, password: string) => formAct(() => api.setUserPassword(id, password), () => showSnack(t().admin.passwordSet({ name })));

export const setApiAccess = (u: AdminUser, allowed: boolean) =>
  act(
    () => api.updateUser(u.id, { apiAccess: allowed }),
    (r) => {
      replaceUser(r.user);
      showSnack(allowed ? t().accounts.appsAllowed({ name: u.username }) : t().accounts.appsBlocked({ name: u.username }));
    },
    t().accounts.apps,
  );

export const approveUser = (id: number) =>
  act(
    () => api.approveUser(id),
    (r) => {
      replaceUser(r.user);
      showSnack(t().accounts.approved({ name: r.user.username }));
    },
    t().accounts.approve,
  );

export const freezeUser = (id: number, frozen: boolean) =>
  act(
    () => api.freezeUser(id, frozen),
    (r) => {
      replaceUser(r.user);
      showSnack(frozen ? t().accounts.frozen({ name: r.user.username }) : t().accounts.unfrozen({ name: r.user.username }));
    },
    frozen ? t().accounts.freeze : t().accounts.unfreeze,
  );

/** Deletes an account with everything it owns (or rejects a request for one) */
export const deleteUser = (u: AdminUser) =>
  formAct(
    () => api.deleteUser(u.id),
    () => {
      patch({ users: (getState().admin?.users ?? []).filter((x) => x.id !== u.id) });
      showSnack(u.status === 'pending' ? t().accounts.rejected({ name: u.username }) : t().admin.deleted({ name: u.username }));
    },
  );

/** AP2_ADMIN_YAML: the plan of an account as YAML (with its private sections when asked) */
export async function downloadUserYaml(u: AdminUser, withPrivate = false): Promise<boolean> {
  try {
    const r = await api.adminUserYaml(u.id, withPrivate);
    saveBlob(r.blob, r.fileName);
    showSnack(t().areas.admin.planYamlDone({ name: u.username }));
    return true;
  } catch (e) {
    showError(e, t().areas.admin.planYaml);
    return false;
  }
}

export async function loadAudit(): Promise<void> {
  try {
    const r = await api.audit();
    patch({ audit: r.entries, auditKeep: r.keep });
  } catch (e) {
    showError(e, t().accounts.views.log);
  }
}

export async function loadIps(): Promise<void> {
  try {
    patch({ ips: (await api.ips()).rows });
  } catch (e) {
    showError(e, t().accounts.views.ips);
  }
}

export async function previewTrim(): Promise<void> {
  try {
    patch({ trim: await api.trimPreview() });
  } catch (e) {
    showError(e, t().trim.title);
  }
}

export const clearTrim = (): void => patch({ trim: null });

export async function applyTrim(): Promise<boolean> {
  const p = getState().admin?.trim;
  if (!p) return false;
  return act(
    () => api.trimApply(p.token),
    (r) => {
      const n = Object.values(r.removed).reduce((a, b) => a + b, 0);
      showSnack(t().trim.done({ n, bytes: r.bytes }));
      patch({ trim: null });
    },
    t().trim.title,
  );
}
