import { API_TOKENS, HOUR_CYCLES, localeLabel, SETTINGS_FOLDERS, type HourCyclePref, type SettingsFolder } from '@plan/config';
import type { AuditEntry, TokenCreated, TokenInfo } from '@plan/core';
import { useEffect, useState, type ReactNode } from 'react';
import { createToken, listTokens, revokeToken, setPrefs, toggleFolder } from '../../app/account.ts';
import { startPractice } from '../../app/practice.ts';
import { api } from '../../app/api.ts';
import { exportDiagramPng } from '../../app/exporter.ts';
import { downloadYaml, restoreBackup } from '../../app/files.ts';
import { currentPushStatus, disablePush, enablePush, pushHelpPlace } from '../../app/push.ts';
import { install, installMode } from '../../app/pwa.ts';
import { logout } from '../../app/session.ts';
import { getState, useStore } from '../../app/store.ts';
import { closeSection, confirmAction, openDialog } from '../../app/ui.ts';
import { BUILD_ID } from '../../config.ts';
import { Flag } from '../../i18n/flags.tsx';
import { hourExample, useI18n } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import { activityLabel } from '../../lib/activity.ts';
import { dayTime } from '../../lib/format.ts';
import type { IconName } from '../../lib/icons.ts';
import { Segmented, TextField } from '../ui/Field.tsx';
import { SizesPanel } from '../ui/SizeSteps.tsx';
import { Folder } from '../ui/Folder.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { useCompact } from '../shell/useCompact.ts';
import { ShortcutSettings } from './ShortcutSettings.tsx';
import { EditorModeSetting } from '../editor/EditorModeSetting.tsx';
import { AppearancePicker } from '../dialogs/AppearancePicker.tsx';

const FOLDER_ICONS: Record<SettingsFolder, IconName> = {
  appearance: 'palette',
  language: 'language',
  notifications: 'notifications',
  plan: 'route',
  shortcuts: 'keyboard',
  files: 'attachFile',
  apps: 'install',
  account: 'person',
  about: 'info',
};

function Row({ icon, label, hint, onClick, danger, disabled, trailing }: { icon: IconName; label: string; hint?: string | null; onClick?: () => void; danger?: boolean; disabled?: boolean; trailing?: ReactNode }) {
  return (
    <button type="button" className={`list-row ${danger ? 'is-danger' : ''}`} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
      <span className="min-w-0 flex-1">
        <span className="list-title">{label}</span>
        {hint && <span className="list-sub">{hint}</span>}
      </span>
      {trailing}
    </button>
  );
}

function Toggle({ icon, label, hint, checked, onChange, disabled }: { icon: IconName; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="list-row" onClick={() => onChange(!checked)} disabled={disabled}>
      <Icon name={icon} />
      <span className="min-w-0 flex-1">
        <span className="list-title">{label}</span>
        {hint && <span className="list-sub">{hint}</span>}
      </span>
      <span className="switch" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </button>
  );
}

/**
 * Notifications with the app closed (REQ_PUSH_SUBSCRIPTION): the state of this device — on, off,
 * blocked, needs the installed app, or not possible in this browser — with its own button (the
 * permission is asked only from it) and, when the permission is blocked, where to change it.
 */
function PushControl() {
  const { m } = useI18n();
  const t = m.areas.flows.push;
  // The store changes when this device subscribes or unsubscribes; the permission is read again on every render
  useStore((s) => s.pushEnabled);
  const [busy, setBusy] = useState(false);
  const status = currentPushStatus();
  const place = pushHelpPlace(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const icon: IconName = status === 'on' ? 'notifications' : status === 'denied' ? 'block' : status === 'off' ? 'notificationsOutline' : 'notificationsOff';
  return (
    <div className={`push-control card push-${status}`} aria-live="polite">
      <div className="push-head">
        <Icon name={icon} />
        <div className="min-w-0 flex-1">
          <p className="list-title">{t.states[status]}</p>
          <p className="list-sub">{t.explain[status]}</p>
        </div>
      </div>
      {status === 'denied' && <p className="field-hint">{t.where[place]}</p>}
      <div className="chip-row">
        {status === 'off' && (
          <button type="button" className="btn btn-filled" disabled={busy} onClick={() => void run(enablePush)}>
            {busy ? <Busy /> : <Icon name="notifications" />}
            {t.enable}
          </button>
        )}
        {status === 'on' && (
          <>
            <button type="button" className="btn btn-tonal" disabled={busy} onClick={() => void run(async () => void (await api.pushTest().catch(() => undefined)))}>
              <Icon name="notifications" />
              {m.settings.pushTest}
            </button>
            <button type="button" className="btn btn-text" disabled={busy} onClick={() => void run(disablePush)}>
              {busy ? <Busy /> : <Icon name="notificationsOff" />}
              {t.disable}
            </button>
          </>
        )}
        {status === 'needs-install' && (
          <button type="button" className="btn btn-tonal" onClick={() => install()}>
            <Icon name="install" />
            {m.settings.installApp}
          </button>
        )}
      </div>
    </div>
  );
}

/** Rows of the history drawn at a time */
const ACTIVITY_PAGE = 40;

/** What the account did, newest first (text only): all it keeps (REQ_LOG_ROLLING), drawn in pages */
function Activity() {
  const { m } = useI18n();
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  const [shown, setShown] = useState(ACTIVITY_PAGE);
  useEffect(() => {
    let alive = true;
    void api
      .activity()
      .then((r) => alive && setItems(r.entries))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, []);
  if (!items) return <Busy />;
  if (!items.length) return <p className="muted small">{m.settings.noHistory}</p>;
  return (
    <>
      <ul className="activity-list">
        {items.slice(0, shown).map((e) => (
          <li key={e.id}>
            <span className="activity-action">{activityLabel(m, e.action)}</span>
            {e.detail && <span className="activity-detail">{e.detail}</span>}
            <time className="muted small">{dayTime(e.at)}</time>
          </li>
        ))}
      </ul>
      {shown < items.length && (
        <button type="button" className="btn btn-text btn-sm self-start" onClick={() => setShown((n) => n + ACTIVITY_PAGE)}>
          <Icon name="expandMore" />
          {m.accounts.showMore({ n: Math.min(ACTIVITY_PAGE, items.length - shown) })}
        </button>
      )}
    </>
  );
}

/** Access tokens of apps (phones, tablets, computers) when the administrator allows it */
function Apps() {
  const { m } = useI18n();
  const allowed = useStore((s) => s.session?.apiAccess ?? false);
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<TokenCreated | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!allowed) return;
    void listTokens()
      .then(setTokens)
      .catch(() => setTokens([]));
  }, [allowed]);
  if (!allowed) return <p className="muted small">{m.apps.notAllowed}</p>;
  return (
    <div className="stack-sm">
      <p className="note">{m.apps.hint}</p>
      {created && (
        <div className="callout callout-ok stack-sm" role="status">
          <p className="text-strong">{m.apps.created}</p>
          <code className="token-value">{created.token}</code>
          <button type="button" className="btn btn-tonal btn-sm self-start" onClick={async () => void (await copyText(created.token))}>
            <Icon name="contentCopy" />
            {m.common.copy}
          </button>
          <p className="field-hint">{m.apps.once}</p>
        </div>
      )}
      <form
        className="inline-add"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          setBusy(true);
          const r = await createToken(name.trim(), API_TOKENS.defaultDays);
          setBusy(false);
          if (r) {
            setCreated(r);
            setName('');
            setTokens(await listTokens());
          }
        }}
      >
        <TextField label={m.apps.name} value={name} onChange={setName} maxLength={API_TOKENS.nameMax} />
        <button type="submit" className="btn btn-tonal" disabled={busy || !name.trim()}>
          {busy ? <Busy /> : <Icon name="add" />}
          {m.apps.create}
        </button>
      </form>
      <ul className="card card-list">
        {(tokens ?? []).map((tk) => (
          <li key={tk.id} className="list-row">
            <Icon name="key" />
            <span className="min-w-0 flex-1">
              <span className="list-title">{tk.name}</span>
              <span className="list-sub">
                {tk.prefix}… · {m.apps.lastUsed({ when: tk.lastUsedAt ? dayTime(tk.lastUsedAt) : m.admin.never })}
              </span>
            </span>
            <button
              type="button"
              className="btn btn-text btn-sm text-error"
              onClick={() =>
                confirmAction({
                  title: m.apps.revokeTitle({ name: tk.name }),
                  message: m.apps.revokeHint,
                  confirm: m.apps.revoke,
                  danger: true,
                  onConfirm: async () => {
                    if (await revokeToken(tk.id)) setTokens(await listTokens());
                  },
                })
              }
            >
              {m.apps.revoke}
            </button>
          </li>
        ))}
        {tokens && !tokens.length && <li className="muted small list-row">{m.apps.none}</li>}
      </ul>
    </div>
  );
}

/**
 * Settings, in expandable folders (each one remembers whether it is open, in the account, so it
 * stays the same on every device).
 */
export default function SettingsSection() {
  const { m, locale, fmt } = useI18n();
  const prefs = useStore((s) => s.prefs);
  const session = useStore((s) => s.session);
  const storage = useStore((s) => s.storage);
  const backup = useStore((s) => s.meta?.backup ?? null);
  const lang = localeLabel(locale);
  const compact = useCompact();
  const open = (f: SettingsFolder) => !prefs.folders[f];
  const content: Record<SettingsFolder, ReactNode> = {
    appearance: (
      <div className="stack-sm">
        {/* REQ_APPEARANCE_ICONS: computer (this device), sun, moon */}
        <AppearancePicker />
        <SizesPanel />
        <div className="card card-list">
          <Toggle icon="celebration" label={m.settings.celebrate} checked={prefs.celebrate} onChange={(v) => setPrefs({ celebrate: v })} />
        </div>
        <p className="field-hint">{m.settings.motion}</p>
        <EditorModeSetting />
      </div>
    ),
    language: (
      <div className="stack-sm">
        <div className="card card-list">
          <Row icon="language" label={lang.name} hint={m.language.button} onClick={() => openDialog({ kind: 'language', first: false })} trailing={<Flag country={lang.flag} className="lang-flag-sm" />} />
        </div>
        <Segmented label={m.clock.title} value={prefs.hourCycle} onChange={(v: HourCyclePref) => setPrefs({ hourCycle: v })} options={HOUR_CYCLES.map((h) => ({ value: h, label: m.clock.options[h] }))} />
        <p className="field-hint">{m.clock.hint({ example: hourExample(prefs.hourCycle) })}</p>
      </div>
    ),
    notifications: (
      <div className="stack-sm">
        {/* REQ_PUSH_SUBSCRIPTION: an explicit button and the state of this device */}
        <PushControl />
        <div className="card card-list">
          <Toggle icon="schedule" label={m.settings.localReminders} hint={m.settings.localRemindersHint} checked={prefs.localReminders} onChange={(v) => setPrefs({ localReminders: v })} />
        </div>
      </div>
    ),
    plan: (
      <div className="card card-list">
        {/* The direct YAML operations (the AI flow is the robot button of the side bar) */}
        <Row icon="download" label={m.areas.flows.options.downloadYaml} hint={m.areas.flows.options.downloadYamlHint} onClick={() => void downloadYaml()} />
        <Row icon="lock" label={m.areas.flows.options.downloadPrivate} hint={m.areas.flows.options.downloadPrivateHint} onClick={() => void downloadYaml({ privateCopy: true })} />
        <Row icon="uploadFile" label={m.areas.flows.options.uploadYaml} hint={m.areas.flows.options.uploadYamlHint} onClick={() => openDialog({ kind: 'yamlImport' })} />
        <Row icon="share" label={m.shareDialog.menu} hint={m.shareDialog.hint} onClick={() => openDialog({ kind: 'share', tab: getState().prefs.tab })} />
        <Row icon="image" label={m.exportPng.button} hint={m.exportPng.hint} onClick={() => void exportDiagramPng()} />
        <Row
          icon="history"
          label={m.settings.rollback}
          hint={backup ? m.settings.backupInfo({ date: backup.createdAt, title: backup.title }) : m.settings.noBackup}
          disabled={!backup}
          onClick={() => confirmAction({ title: m.settings.rollback, message: `${m.settings.rollbackConfirm} ${m.settings.rollbackHint}`, confirm: m.settings.rollback, onConfirm: () => restoreBackup() })}
        />
      </div>
    ),
    // Owner's request: the keyboard shortcuts of this device, rebound here (REQ_SHORTCUTS_*)
    shortcuts: <ShortcutSettings compact={compact} />,
    files: storage ? (
      <div className="stack-sm">
        <div className="storage-meter" role="meter" aria-valuemin={0} aria-valuemax={storage.quota} aria-valuenow={storage.used} aria-label={m.storage.title}>
          <span style={{ transform: `scaleX(${Math.min(1, storage.used / Math.max(1, storage.quota))})` }} className={storage.used >= storage.quota ? 'full' : storage.used >= storage.warn ? 'warn' : ''} />
        </div>
        <p className="small">{m.storage.usage({ used: fmt.bytes(storage.used), quota: fmt.bytes(storage.quota) })}</p>
        <p className="field-hint">{m.storage.hint}</p>
      </div>
    ) : null,
    apps: (
      <div className="stack-sm">
        <div className="card card-list">
          {/* REQ_PWA_PROMPT: the browser's own window opens in this same tap; inside the installed app it only says so */}
          {installMode() === 'installed' ? (
            <Row icon="checkCircle" label={m.areas.flows.install.installedHere} />
          ) : (
            <Row icon="install" label={m.settings.installApp} hint={installMode() === 'prompt' ? m.areas.flows.install.readyHint : m.areas.flows.install.guideHint} onClick={() => install()} />
          )}
        </div>
        <Apps />
      </div>
    ),
    account: (
      <div className="stack-sm">
        <div className="card card-list">
          <Row icon="idCard" label={m.profile.title} hint={session ? `${session.username}${session.profile.email ? ` · ${session.profile.email}` : ''}` : null} onClick={() => openDialog({ kind: 'profile', required: false })} />
          <Row icon="key" label={m.password.change} onClick={() => openDialog({ kind: 'password' })} />
          <Row icon="refresh" label={m.reload.button} hint={m.reload.hint} onClick={() => openDialog({ kind: 'reload' })} />
          <Row icon="logout" label={m.session.logout} danger onClick={() => void logout()} />
        </div>
        <h4 className="section-label">{m.settings.history}</h4>
        <Activity />
      </div>
    ),
    about: (
      <div className="card card-list">
        <Row icon="school" label={m.tutorial.open} hint={m.tutorial.openHint} onClick={() => openDialog({ kind: 'tutorial', first: false })} />
        {session?.role === 'user' && <Row icon="route" label={m.areas.practice.settingsButton} hint={m.areas.practice.settingsHint} onClick={() => {
              startPractice();
              closeSection();
            }} />}
        <Row icon="info" label={m.settings.version({ v: BUILD_ID })} hint={m.app.tagline} />
      </div>
    ),
  };
  return (
    <div className="stack settings">
      {SETTINGS_FOLDERS.map((f) =>
        content[f] ? (
          <Folder key={f} title={f === 'shortcuts' ? m.areas.diagram.shortcuts.folder : m.settings.folders[f]} icon={FOLDER_ICONS[f]} open={open(f)} onToggle={() => toggleFolder(f)}>
            {content[f]}
          </Folder>
        ) : null,
      )}
    </div>
  );
}
