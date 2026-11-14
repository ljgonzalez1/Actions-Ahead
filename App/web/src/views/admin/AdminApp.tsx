import { ADMIN_UI } from '@plan/config';
import { accountMessages } from '@plan/i18n';
import { useRef, useState, type KeyboardEvent } from 'react';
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
import { AvatarPhoto } from '../ui/Avatar.tsx';
import { AccountsPanel } from './AccountsPanel.tsx';
import { IpsPanel } from './IpsPanel.tsx';
import { LogPanel } from './LogPanel.tsx';
import { MailPanel } from './MailPanel.tsx';
import { BackupPanel } from './BackupPanel.tsx';
import { TrimPanel } from './TrimPanel.tsx';
import { BackupPanel } from './BackupPanel.tsx';
import { SmtpPanel } from './SmtpPanel.tsx';

/**
 * The administration (the account from .env has no plan of its own): accounts and requests for
 * accounts, the activity log, the addresses that make requests and the trimming of the database.
 */

type AdminView = 'accounts' | 'log' | 'ips' | 'database' | 'smtp';
const VIEWS: readonly AdminView[] = ['accounts', 'smtp', 'log', 'ips', 'database'];
const VIEW_ICONS: Record<AdminView, IconName> = { accounts: 'group', smtp: 'mail', log: 'history', ips: 'network', database: 'broom' };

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
  const { m, locale } = useI18n();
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
        {session?.profile.avatarVersion
          ? <button type="button" className="icon-btn" aria-label={m.session.account} aria-haspopup="menu" onClick={(e) => setAccount(e.currentTarget)}><AvatarPhoto version={session.profile.avatarVersion} small /></button>
          : <IconButton icon="manageAccounts" label={m.session.account} aria-haspopup="menu" onClick={(e) => setAccount(e.currentTarget)} />}
      </header>

      <nav className="admin-nav" aria-label={m.accounts.adminTitle}>
        <ScrollRow role="tablist" aria-label={m.accounts.adminTitle} className="admin-tabs" onKeyDown={onKey}>
          {VIEWS.map((v, i) => (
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
              <Icon name={VIEW_ICONS[v]} />
              <span className="admin-tab-label">{v === 'smtp' ? 'SMTP' : m.accounts.views[v]}</span>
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
        {view === 'accounts' && <AccountsPanel />}
        {view === 'smtp' && <SmtpPanel />}
        {view === 'log' && <LogPanel />}
        {view === 'ips' && <IpsPanel />}
        {view === 'database' && <><BackupPanel /><TrimPanel /></>}
      </main>

      {account && (
        <Menu anchor={account} align="end" label={m.session.account} title={session ? m.session.signedInAs({ name: session.username }) : undefined} onClose={() => setAccount(null)} items={adminAccountItems()} />
      )}
    </div>
  );
}
