import { ADMIN_UI } from '@plan/config';
import type { Messages } from '@plan/i18n';
import { useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { Logo } from '../shell/Logo.tsx';
import { adminAccountItems } from '../shell/menus.ts';
import { Icon } from '../ui/Icon.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { LanguageButton } from '../ui/LanguageButton.tsx';
import { Menu } from '../ui/Menu.tsx';
import { AccountsPanel } from './AccountsPanel.tsx';
import { BackupPanel } from './BackupPanel.tsx';
import { IpsPanel } from './IpsPanel.tsx';
import { LogPanel } from './LogPanel.tsx';
import { MailPanel } from './MailPanel.tsx';
import { MessagesPanel } from './MessagesPanel.tsx';
import { NetworkPanel } from './NetworkPanel.tsx';
import { ProfilePanel } from './ProfilePanel.tsx';
import { StoragePanel } from './StoragePanel.tsx';
import { TrimPanel } from './TrimPanel.tsx';

/**
 * The administration (the account from .env has no plan of its own): accounts and requests for
 * accounts, messages to people, the mail server, the file storage, the activity log, the addresses
 * that make requests, the trimming of the database and the own profile.
 *
 * Each section is one entry of PANELS (its id, icon, name and component): a new section (the
 * backup of the database, for example) is one more entry, nothing else changes.
 */

interface AdminPanel {
  id: string;
  icon: IconName;
  label: (m: Messages) => string;
  Panel: ComponentType;
}

const PANELS: readonly AdminPanel[] = [
  { id: 'accounts', icon: 'group', label: (m) => m.accounts.views.accounts, Panel: AccountsPanel },
  { id: 'messages', icon: 'editNote', label: (m) => m.areas.admin.views.messages, Panel: MessagesPanel },
  { id: 'mail', icon: 'mail', label: (m) => m.areas.admin.views.mail, Panel: MailPanel },
  { id: 'storage', icon: 'cloud', label: (m) => m.areas.admin.views.storage, Panel: StoragePanel },
  { id: 'network', icon: 'globe', label: (m) => m.areas.admin.views.network, Panel: NetworkPanel },
  { id: 'log', icon: 'history', label: (m) => m.accounts.views.log, Panel: LogPanel },
  { id: 'ips', icon: 'network', label: (m) => m.accounts.views.ips, Panel: IpsPanel },
  { id: 'database', icon: 'broom', label: (m) => m.accounts.views.database, Panel: TrimPanel },
  { id: 'backup', icon: 'shield', label: (m) => m.areas.backup.tab, Panel: BackupPanel },
  { id: 'profile', icon: 'idCard', label: (m) => m.areas.admin.views.profile, Panel: ProfilePanel },
];
type AdminView = string;
const VIEWS: readonly AdminView[] = PANELS.map((p) => p.id);

function readView(): AdminView {
  try {
    const v = localStorage.getItem(ADMIN_UI.viewKey);
    return VIEWS.find((x) => x === v) ?? 'accounts';
  } catch {
    return 'accounts';
  }
}

function saveView(v: AdminView): void {
  try {
    localStorage.setItem(ADMIN_UI.viewKey, v);
  } catch {
    /* private mode: the section is simply not remembered */
  }
}

export default function AdminApp() {
  const { m } = useI18n();
  const session = useStore((s) => s.session);
  const pending = useStore((s) => s.admin?.users.filter((u) => u.status === 'pending').length ?? 0);
  const [view, setView] = useState<AdminView>(readView);
  const [account, setAccount] = useState<HTMLElement | null>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  const choose = (v: AdminView) => {
    setView(v);
    saveView(v);
  };
  // Tabs: arrows, Home and End move between them (and choose)
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = VIEWS.indexOf(view);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? VIEWS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const v = VIEWS[(next + VIEWS.length) % VIEWS.length]!;
    choose(v);
    tabs.current[VIEWS.indexOf(v)]?.focus();
  };

  return (
    <div className="admin">
      <a href="#admin-main" className="skip-link">
        {m.nav.skipToContent}
      </a>
      <header className="admin-top">
        <Logo className="admin-logo" />
        <div className="admin-heading">
          <p className="admin-app">{m.app.name}</p>
          <h1 className="admin-title">{m.accounts.adminTitle}</h1>
        </div>
        <LanguageButton />
        <IconButton icon="manageAccounts" label={m.session.account} aria-haspopup="menu" onClick={(e) => setAccount(e.currentTarget)} />
      </header>

      <nav className="admin-nav" aria-label={m.accounts.adminTitle}>
        <ScrollRow role="tablist" aria-label={m.accounts.adminTitle} className="admin-tabs" onKeyDown={onKey}>
          {PANELS.map(({ id: v, icon, label }, i) => (
            <button
              key={v}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`admin-tab-${v}`}
              aria-controls="admin-main"
              aria-selected={view === v}
              tabIndex={view === v ? 0 : -1}
              className="admin-tab"
              onClick={() => choose(v)}
            >
              <Icon name={icon} />
              <span className="admin-tab-label">{label(m)}</span>
              {v === 'accounts' && pending > 0 && (
                <span className="badge" aria-label={m.accounts.pendingCount({ n: pending })}>
                  {pending}
                </span>
              )}
            </button>
          ))}
        </ScrollRow>
      </nav>

      <main id="admin-main" className="admin-main" role="tabpanel" aria-labelledby={`admin-tab-${view}`} tabIndex={-1}>
        {PANELS.filter((p) => p.id === view).map(({ id, Panel }) => (
          <Panel key={id} />
        ))}
      </main>

      {account && (
        <Menu anchor={account} align="end" label={m.session.account} title={session ? m.session.signedInAs({ name: session.username }) : undefined} onClose={() => setAccount(null)} items={adminAccountItems()} />
      )}
    </div>
  );
}
