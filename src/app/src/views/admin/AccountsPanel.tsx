import { localeLabel } from '@plan/config';
import type { AccountStatus } from '@plan/config';
import type { AdminUser } from '@plan/core';
import { useDeferredValue, useMemo, useState } from 'react';
import { approveUser, downloadUserYaml, freezeUser, loadAdmin, setApiAccess } from '../../app/admin.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { dayTime } from '../../lib/format.ts';
import type { IconName } from '../../lib/icons.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { AvatarImage } from '../auth/AvatarPicker.tsx';
import { AccountForm, DeleteForm, PasswordForm } from './AccountForms.tsx';

/**
 * Accounts and requests for accounts. Requests come first (oldest first: they have waited
 * longest), then active and frozen accounts by name.
 */

type Filter = 'all' | AccountStatus;
const FILTERS: readonly Filter[] = ['all', 'pending', 'active', 'frozen'];
const STATUS_ORDER: Record<AccountStatus, number> = { pending: 0, active: 1, frozen: 2 };
const STATUS_ICONS: Record<AccountStatus, IconName> = { pending: 'hourglass', active: 'checkCircle', frozen: 'snowflake' };

type Form = { kind: 'create' } | { kind: 'edit'; user: AdminUser } | { kind: 'password'; user: AdminUser } | { kind: 'delete'; user: AdminUser };

export const fullName = (u: AdminUser): string => [u.profile.firstNames, u.profile.lastNames].filter(Boolean).join(' ');

function initials(u: AdminUser): string {
  const first = u.profile.firstNames?.trim()[0];
  const last = u.profile.lastNames?.trim()[0];
  return (first && last ? `${first}${last}` : (u.username[0] ?? '?')).toLocaleUpperCase();
}

function matches(u: AdminUser, q: string): boolean {
  if (!q) return true;
  const text = [u.username, u.profile.firstNames, u.profile.lastNames, u.profile.email, u.profile.phone].filter(Boolean).join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => text.includes(w));
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function AccountCard({ u, onForm }: { u: AdminUser; onForm: (f: Form) => void }) {
  const { m, fmt } = useI18n();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const name = fullName(u);
  const run = async (fn: () => Promise<boolean>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  const freeze = () =>
    confirmAction({
      title: m.accounts.freezeTitle({ name: u.username }),
      message: m.accounts.freezeHint,
      confirm: m.accounts.freeze,
      danger: true,
      onConfirm: () => run(() => freezeUser(u.id, true)),
    });
  const items: MenuItem[] = [
    { icon: 'edit', label: m.common.edit, onSelect: () => onForm({ kind: 'edit', user: u }) },
    { icon: 'key', label: m.admin.setPassword, onSelect: () => onForm({ kind: 'password', user: u }), disabled: u.status === 'pending' },
    { icon: 'install', label: u.apiAccess ? m.accounts.appsBlock : m.accounts.appsAllow, onSelect: () => void run(() => setApiAccess(u, !u.apiAccess)), disabled: u.status === 'pending' },
    { icon: 'download', label: m.areas.admin.planYaml, onSelect: () => void run(() => downloadUserYaml(u)), disabled: u.status === 'pending' },
    { icon: 'lock', label: m.areas.admin.planYamlPrivate, onSelect: () => void run(() => downloadUserYaml(u, true)), disabled: u.status === 'pending' },
    u.status === 'frozen'
      ? { icon: 'play', label: m.accounts.unfreeze, onSelect: () => void run(() => freezeUser(u.id, false)) }
      : { icon: 'snowflake', label: m.accounts.freeze, onSelect: freeze, disabled: u.status === 'pending' },
    { icon: 'del', label: u.status === 'pending' ? m.accounts.reject : m.admin.delete, danger: true, divider: true, onSelect: () => onForm({ kind: 'delete', user: u }) },
  ];

  return (
    <li className={`account-card status-${u.status}`} aria-busy={busy || undefined}>
      <div className="account-head">
        <AvatarImage url={u.avatar?.url ?? null} initials={initials(u)} alt={m.areas.services.avatar.alt({ name: name || u.username })} />
        <div className="account-names">
          <p className="account-name">{name || u.username}</p>
          <p className="account-user">
            <Icon name="person" />
            {u.username}
          </p>
        </div>
        <span className={`tag tag-status tag-${u.status}`}>
          <Icon name={STATUS_ICONS[u.status]} />
          {m.accounts.status[u.status]}
        </span>
      </div>

      <dl className="account-meta">
        {u.profile.email && (
          <Meta label={m.profile.email}>
            <a href={`mailto:${encodeURIComponent(u.profile.email).replace(/%40/g, '@')}`}>{u.profile.email}</a>
          </Meta>
        )}
        {u.profile.phone && <Meta label={m.profile.phone}>{u.profile.phone}</Meta>}
        {u.profile.birthDate && <Meta label={m.profile.birthDate}>{fmt.date(u.profile.birthDate)}</Meta>}
        <Meta label={u.status === 'pending' ? m.accounts.requestedAt : m.admin.createdAt}>{dayTime(u.createdAt)}</Meta>
        {u.status !== 'pending' && <Meta label={m.admin.lastLogin}>{u.lastLoginAt ? dayTime(u.lastLoginAt) : m.admin.never}</Meta>}
        {u.status !== 'pending' && u.lastSeenAt && <Meta label={m.accounts.lastSeen}>{dayTime(u.lastSeenAt)}</Meta>}
        {u.status === 'frozen' && u.frozenAt && <Meta label={m.accounts.frozenAt}>{dayTime(u.frozenAt)}</Meta>}
        {u.status !== 'pending' && <Meta label={m.accounts.plan}>{m.accounts.stepsCount({ n: u.steps })}</Meta>}
        {u.status !== 'pending' && <Meta label={m.admin.storage}>{fmt.bytes(u.storageBytes)}</Meta>}
        <Meta label={m.admin.language}>{u.locale ? localeLabel(u.locale).name : m.admin.notChosen}</Meta>
        {u.status !== 'pending' && <Meta label={m.accounts.apps}>{u.apiAccess ? m.common.yes : m.common.no}</Meta>}
      </dl>

      {u.notes && (
        <div className="account-notes">
          <p className="field-label">
            <Icon name="note" />
            {u.status === 'pending' ? m.accounts.requestNotes : m.accounts.notes}
          </p>
          <p className="pre-line">{u.notes}</p>
        </div>
      )}

      <div className="account-actions">
        {u.status === 'pending' && (
          <>
            <button type="button" className="btn btn-filled" disabled={busy} onClick={() => void run(() => approveUser(u.id))}>
              {busy ? <Busy /> : <Icon name="personCheck" />}
              {m.accounts.approve}
            </button>
            <button type="button" className="btn btn-text text-error" disabled={busy} onClick={() => onForm({ kind: 'delete', user: u })}>
              <Icon name="block" />
              {m.accounts.reject}
            </button>
          </>
        )}
        {u.status === 'active' && (
          <>
            <button type="button" className="btn btn-tonal btn-sm hide-phone" disabled={busy} onClick={() => onForm({ kind: 'edit', user: u })}>
              <Icon name="edit" />
              {m.common.edit}
            </button>
            <button type="button" className="btn btn-text btn-sm hide-phone" disabled={busy} onClick={() => onForm({ kind: 'password', user: u })}>
              <Icon name="key" />
              {m.admin.setPassword}
            </button>
          </>
        )}
        {u.status === 'frozen' && (
          <button type="button" className="btn btn-tonal btn-sm" disabled={busy} onClick={() => void run(() => freezeUser(u.id, false))}>
            {busy ? <Busy /> : <Icon name="play" />}
            {m.accounts.unfreeze}
          </button>
        )}
        <span className="flex-1" />
        <IconButton icon="moreVert" label={m.chips.value({ label: m.common.moreActions, value: u.username })} aria-haspopup="menu" disabled={busy} onClick={(e) => setMenu(e.currentTarget)} />
      </div>
      {menu && <Menu anchor={menu} align="end" label={u.username} title={name || u.username} onClose={() => setMenu(null)} items={items} />}
    </li>
  );
}

export function AccountsPanel() {
  const { m } = useI18n();
  const admin = useStore((s) => s.admin);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [form, setForm] = useState<Form | null>(null);
  const q = useDeferredValue(query.trim().toLowerCase());
  const all = useMemo(() => admin?.users ?? [], [admin?.users]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: all.length, pending: 0, active: 0, frozen: 0 };
    for (const u of all) c[u.status]++;
    return c;
  }, [all]);
  const users = useMemo(
    () =>
      all
        .filter((u) => (filter === 'all' || u.status === filter) && matches(u, q))
        .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.status === 'pending' ? a.createdAt.localeCompare(b.createdAt) : a.username.localeCompare(b.username))),
    [all, filter, q],
  );

  return (
    <section className="admin-panel stack" aria-labelledby="admin-accounts-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-accounts-title" className="admin-panel-title">
            {m.accounts.views.accounts}
          </h2>
          <p className="muted small">{m.accounts.accountsHint}</p>
        </div>
        <button type="button" className="btn btn-filled" onClick={() => setForm({ kind: 'create' })}>
          <Icon name="personAdd" />
          <span className="hide-phone">{m.admin.newUser}</span>
          <span className="sr-only show-phone-sr">{m.admin.newUser}</span>
        </button>
        <IconButton icon="refresh" label={m.common.reload} onClick={() => void loadAdmin()} disabled={admin?.loading} />
      </div>

      {counts.pending > 0 && filter !== 'pending' && (
        <button type="button" className="callout callout-info callout-button" onClick={() => setFilter('pending')}>
          <Icon name="hourglass" />
          <span className="flex-1">{m.accounts.pendingCount({ n: counts.pending })}</span>
          <Icon name="chevronRight" />
        </button>
      )}

      <div className="admin-toolbar">
        <TextField label={m.admin.search} type="search" value={query} onChange={setQuery} icon="search" className="flex-1" spellCheck={false} />
        <div className="chip-row" role="group" aria-label={m.accounts.filter}>
          {FILTERS.map((f) => (
            <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? m.common.all : m.accounts.statusPlural[f]}
              <span className="chip-count">{counts[f]}</span>
            </button>
          ))}
        </div>
      </div>

      {admin?.loading && !all.length ? (
        <p className="admin-empty" role="status">
          <Busy /> {m.common.loading}
        </p>
      ) : !all.length ? (
        <div className="empty-state">
          <Lottie name="empty" size={6} />
          <p>{m.admin.empty}</p>
        </div>
      ) : !users.length ? (
        <p className="admin-empty">{m.admin.noMatches}</p>
      ) : (
        <ul className="account-list" aria-live="polite">
          {users.map((u) => (
            <AccountCard key={u.id} u={u} onForm={setForm} />
          ))}
        </ul>
      )}

      {form?.kind === 'create' && <AccountForm user={null} onClose={() => setForm(null)} />}
      {form?.kind === 'edit' && <AccountForm user={form.user} onClose={() => setForm(null)} />}
      {form?.kind === 'password' && <PasswordForm user={form.user} onClose={() => setForm(null)} />}
      {form?.kind === 'delete' && <DeleteForm user={form.user} onClose={() => setForm(null)} />}
    </section>
  );
}
