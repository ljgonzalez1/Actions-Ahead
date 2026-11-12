import { HotkeySettings } from '../shell/Hotkeys.tsx';
import { setEditorMode, useEditorMode } from '../../app/editorMode.ts';
import { API_TOKENS, HOUR_CYCLES, localeLabel, SETTINGS_FOLDERS, type HourCyclePref, type SettingsFolder } from '@plan/config';
import type { AuditEntry, TokenCreated, TokenInfo } from '@plan/core';
import { useEffect, useState, type ReactNode } from 'react';
import { createToken, listTokens, revokeToken, setPrefs, toggleFolder } from '../../app/account.ts';
import { api } from '../../app/api.ts';
import { exportDiagramPng } from '../../app/exporter.ts';
import { downloadYaml, restoreBackup } from '../../app/files.ts';
import { disablePush, enablePush, pushSupported } from '../../app/push.ts';
import { install, installMode } from '../../app/pwa.ts';
import { logout } from '../../app/session.ts';
import { getState, useStore } from '../../app/store.ts';
import type { Theme } from '../../app/types.ts';
import { confirmAction, openDialog } from '../../app/ui.ts';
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

const FOLDER_ICONS: Record<SettingsFolder, IconName> = {
  appearance: 'palette',
  language: 'language',
  notifications: 'notifications',
  plan: 'route',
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

/** What the account did, newest first (text only) */
function Activity() {
  const { m } = useI18n();
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  useEffect(() => {
    let alive = true;
    void api
      .activity()
      .then((r) => alive && setItems(r.entries.slice(0, 40)))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, []);
  if (!items) return <Busy />;
  if (!items.length) return <p className="muted small">{m.settings.noHistory}</p>;
  return (
    <ul className="activity-list">
      {items.map((e) => (
        <li key={e.id}>
          <span className="activity-action">{activityLabel(m, e.action)}</span>
          {e.detail && <span className="activity-detail">{e.detail}</span>}
          <time className="muted small">{dayTime(e.at)}</time>
        </li>
      ))}
    </ul>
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
  const editorMode = useEditorMode();
  const pushEnabled = useStore((s) => s.pushEnabled);
  const session = useStore((s) => s.session);
  const storage = useStore((s) => s.storage);
  const backup = useStore((s) => s.meta?.backup ?? null);
  const lang = localeLabel(locale);
  const open = (f: SettingsFolder) => !prefs.folders[f];
  const content: Record<SettingsFolder, ReactNode> = {
    appearance: (
      <div className="stack-sm">
        <Segmented
          label={m.settings.theme}
          value={prefs.theme}
          onChange={(v: Theme) => setPrefs({ theme: v })}
          options={[
            { value: 'system', label: m.settings.themes.system, icon: 'tune' },
            { value: 'light', label: m.settings.themes.light, icon: 'lightMode' },
            { value: 'dark', label: m.settings.themes.dark, icon: 'darkMode' },
          ]}
        />
        <p className="field-hint">{m.settings.themeHint}</p>
        <SizesPanel />
        <div className="card card-list">
          <Toggle icon="celebration" label={m.settings.celebrate} checked={prefs.celebrate} onChange={(v) => setPrefs({ celebrate: v })} />
        </div>
        <p className="field-hint">{m.settings.motion}</p>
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
      <div className="card card-list">
        {pushSupported() ? (
          <Toggle icon="notifications" label={pushEnabled ? m.settings.pushOn : m.settings.pushOff} hint={m.settings.pushEnable} checked={pushEnabled} onChange={(v) => void (v ? enablePush() : disablePush())} />
        ) : (
          <Row icon="notificationsOff" label={m.settings.pushUnsupported} />
        )}
        {pushEnabled && <Row icon="notifications" label={m.settings.pushTest} onClick={() => void api.pushTest()} />}
        <Toggle icon="schedule" label={m.settings.localReminders} hint={m.settings.localRemindersHint} checked={prefs.localReminders} onChange={(v) => setPrefs({ localReminders: v })} />
      </div>
    ),
    plan: (
      <div className="card card-list">
        <label className="list-row check-row">
          <Icon name="editNote" />
          <span className="min-w-0 flex-1">
            <span className="list-title">{locale.startsWith('es') ? 'Activar modo avanzado de edición' : locale.startsWith('fr') ? 'Activer le mode d’édition avancé' : 'Enable advanced editing mode'}</span>
            <span className="list-sub">{locale.startsWith('es') ? 'Desactivado por defecto. Solo se guarda en este dispositivo; puedes alternar sin perder el borrador.' : locale.startsWith('fr') ? 'Désactivé par défaut. Préférence locale; le brouillon est conservé.' : 'Off by default. This device only; switching preserves your draft.'}</span>
          </span>
          <input type="checkbox" checked={editorMode === 'advanced'} onChange={(event) => setEditorMode(event.target.checked ? 'advanced' : 'simple')} />
        </label>
        <HotkeySettings />
        <Row icon="download" label={m.settings.downloadYaml} hint={m.settings.downloadYamlHint} onClick={() => void downloadYaml()} />
        <Row icon="uploadFile" label={m.settings.uploadYaml} hint={m.settings.uploadYamlHint} onClick={() => openDialog({ kind: 'routes', via: 'yaml' })} />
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
          <Row icon="install" label={m.settings.installApp} hint={installMode() === 'installed' ? m.install.installed : null} onClick={() => void install()} />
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
        <Row icon="info" label={m.settings.version({ v: BUILD_ID })} hint={m.app.tagline} />
      </div>
    ),
  };
  return (
    <div className="stack settings">
      {SETTINGS_FOLDERS.map((f) =>
        content[f] ? (
          <Folder key={f} title={m.settings.folders[f]} icon={FOLDER_ICONS[f]} open={open(f)} onToggle={() => toggleFolder(f)}>
            {content[f]}
          </Folder>
        ) : null,
      )}
    </div>
  );
}
