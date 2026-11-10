import { LANGUAGE_CHOICES, localeLabel, LOCALES, MORE_LOCALES, OTHER_LANGUAGES, type LocaleCode } from '@plan/config';
import type { Issue } from '@plan/core';
import { bcp47 } from '@plan/i18n';
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { chooseLocale, setPrefs } from '../../app/account.ts';
import { setArchived } from '../../app/edits.ts';
import { useHoldLeave } from '../../app/leave.ts';
import { usePlan } from '../../app/plan.ts';
import { checkWithValue, confirmLateToggle, nextArchiveOffer, setValue } from '../../app/progress.ts';
import { hardReload, installMode } from '../../app/pwa.ts';
import { none, useStore } from '../../app/store.ts';
import type { Dialog, ErrorInfo, Theme } from '../../app/types.ts';
import { continueSetup } from '../../app/setup.ts';
import { closeDialog, showSnack, toggleSection } from '../../app/ui.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { Flag, Globe } from '../../i18n/flags.tsx';
import { t, useI18n } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import { issuesAsText } from '../../lib/issues.ts';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { SizesPanel } from '../ui/SizeSteps.tsx';
import { AssistantDialog } from './AssistantDialog.tsx';
import { RoutesDialog, UploadDialog, YamlFilesDialog } from './PlanRoutes.tsx';
import { CopyBlock } from './CopyBlock.tsx';
import { DeleteLineDialog, DeleteStepDialog } from './DeleteDialogs.tsx';
import { IssueList } from './IssueList.tsx';
import { PasswordDialog } from './PasswordDialog.tsx';
import { ProfileDialog } from './ProfileDialog.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { LineTabsDialog, TabDialog, TabLinesDialog } from './TabDialog.tsx';

const Viewer = lazy(() => import('../attachments/Viewer.tsx'));
const AddWizard = lazy(() => import('../wizard/AddWizard.tsx'));
const SizesDialog = lazy(() => import('../sizes/SizesDialog.tsx'));
const Tutorial = lazy(() => import('../tutorial/Tutorial.tsx'));

const SHOWN_ISSUES = 8;

/** Shows the active dialog */
export function DialogHost() {
  const dialog = useStore((s) => s.dialog);
  if (!dialog) return null;
  // A dialog that fails closes itself (the rest of the screen keeps working)
  return (
    <ErrorBoundary scope="window" onClose={closeDialog} resetKey={dialog}>
      <DialogBody dialog={dialog} />
    </ErrorBoundary>
  );
}

function DialogBody({ dialog }: { dialog: Dialog }) {
  switch (dialog.kind) {
    case 'error':
      return <ErrorDialog title={dialog.title} error={dialog.error} />;
    case 'confirm':
      return <ConfirmDialog d={dialog} />;
    case 'conflict':
      return <ConflictDialog />;
    case 'late':
      return <LateDialog d={dialog} />;
    case 'archive':
      return <ArchiveDialog d={dialog} />;
    case 'upload':
      return <UploadDialog key={dialog.preview.token} d={dialog} />;
    case 'yamlFiles':
      return <YamlFilesDialog d={dialog} />;
    case 'routes':
      return <RoutesDialog via={dialog.via} />;
    case 'assistant':
      return <AssistantDialog route={dialog.route} />;
    case 'input':
      return <InputDialog nodeId={dialog.nodeId} />;
    case 'language':
      return <LanguageDialog first={dialog.first} />;
    case 'password':
      return <PasswordDialog />;
    case 'profile':
      return <ProfileDialog required={dialog.required} />;
    case 'install':
      return <InstallDialog />;
    case 'issues':
      return <IssuesDialog />;
    case 'deleteStep':
      return <DeleteStepDialog uid={dialog.uid} />;
    case 'deleteLine':
      return <DeleteLineDialog uid={dialog.uid} />;
    case 'tab':
      return <TabDialog uid={dialog.uid} />;
    case 'lineTabs':
      return <LineTabsDialog lineUid={dialog.lineUid} />;
    case 'storage':
      return <StorageDialog />;
    case 'reload':
      return <ReloadDialog />;
    case 'appearance':
      return <AppearanceDialog />;
    case 'tabLines':
      return <TabLinesDialog tabUid={dialog.tabUid} />;
    case 'share':
      return <ShareDialog tab={dialog.tab} />;
    case 'viewer':
      return (
        <Suspense fallback={<Loading />}>
          <Viewer uid={dialog.uid} list={dialog.list} />
        </Suspense>
      );
    case 'wizard':
      return (
        <Suspense fallback={<Loading />}>
          <AddWizard mode={dialog.mode} line={dialog.line} date={dialog.date} time={dialog.time} />
        </Suspense>
      );
    case 'sizes':
      return (
        <Suspense fallback={<Loading />}>
          <SizesDialog first={dialog.first} />
        </Suspense>
      );
    case 'tutorial':
      return (
        <Suspense fallback={null}>
          <Tutorial first={dialog.first} />
        </Suspense>
      );
  }
}

function Loading() {
  const { m } = useI18n();
  return (
    <div className="modal-layer" role="status">
      <div className="modal-backdrop" />
      <div className="loading-chip">
        <Busy />
        {m.common.loading}
      </div>
    </div>
  );
}

/** An error in layers: for people (in their language), for an assistant (LLM) and technical */
export function ErrorDialog({ title, error }: { title: string; error: ErrorInfo }) {
  const { m } = useI18n();
  const text = error.code === 'unknown' ? m.common.unknownError : m.errors[error.code](error.params);
  const issues = error.issues ?? [];
  const technical = [`${error.code}: ${error.message}`, error.detail, issues.length ? issuesAsText(issues) : ''].filter(Boolean).join('\n');
  const english = issues.some((i) => i.code === 'format-english');
  return (
    <Modal
      title={title}
      icon="error"
      tone="danger"
      onClose={closeDialog}
      size={issues.length ? 'md' : 'sm'}
      actions={
        <button type="button" className="btn btn-filled" data-autofocus onClick={closeDialog}>
          {m.common.ok}
        </button>
      }
    >
      <div className="stack">
        <p className="text-strong">{text}</p>
        {english && (
          <p className="callout callout-warn">
            <Icon name="language" />
            {m.upload.englishHint}
          </p>
        )}
        {issues.length > 0 && (
          <>
            <p>{m.upload.rejectedHint}</p>
            <IssueList issues={issues.filter((i) => i.code !== 'format-english')} max={SHOWN_ISSUES} onShow={() => closeDialog()} />
          </>
        )}
        {error.llm && <CopyBlock label={m.upload.copyForAssistant} text={error.llm} icon="smartToy" copiedMessage={m.upload.copied} />}
        <CopyBlock label={m.common.details} text={technical} icon="clipboard" />
      </div>
    </Modal>
  );
}

function ConfirmDialog({ d }: { d: Extract<Dialog, { kind: 'confirm' }> }) {
  const { m } = useI18n();
  const [busy, setBusy] = useState(false);
  // A question waiting for its answer: leaving asks first (APP_CIERRE)
  useHoldLeave(true, 'confirm');
  return (
    <Modal
      title={d.title}
      icon={d.danger ? 'warning' : 'info'}
      tone={d.danger ? 'danger' : 'default'}
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy} data-autofocus>
            {m.common.cancel}
          </button>
          <button
            type="button"
            className={`btn ${d.danger ? 'btn-danger' : 'btn-filled'}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                closeDialog();
                await d.onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {d.confirm}
          </button>
        </>
      }
    >
      <p>{d.message}</p>
    </Modal>
  );
}

/** A change collided with one made on another device: accepting reloads with the latest version */
function ConflictDialog() {
  const { m } = useI18n();
  return (
    <Modal
      title={m.conflict.title}
      icon="swapHoriz"
      tone="danger"
      onClose={() => location.reload()}
      locked
      actions={
        <button type="button" className="btn btn-filled" data-autofocus onClick={() => location.reload()}>
          <Icon name="refresh" />
          {m.conflict.reload}
        </button>
      }
    >
      <p>{m.conflict.body}</p>
    </Modal>
  );
}

/** Checking a step whose time ran out (more than 48 h after its start/end, or its hard deadline) */
function LateDialog({ d }: { d: Extract<Dialog, { kind: 'late' }> }) {
  const { m, fmt } = useI18n();
  const [busy, setBusy] = useState(false);
  const since = new Date(d.since);
  return (
    <Modal
      title={m.late.title}
      icon="hourglass"
      tone="danger"
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" data-autofocus onClick={closeDialog} disabled={busy}>
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-filled"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              closeDialog();
              await confirmLateToggle(d.nodeId);
            }}
          >
            <Icon name="check" />
            {m.late.confirm}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="text-strong">{d.title}</p>
        <p>{d.reason === 'deadline' ? m.late.bodyDeadline({ date: fmt.dateTime(since) }) : m.late.body({ date: fmt.dateTime(since) })}</p>
        <p className="note">{m.late.reopen}</p>
      </div>
    </Modal>
  );
}

/** A completed line that nothing depends on: archive it? (asked right after the celebration) */
function ArchiveDialog({ d }: { d: Extract<Dialog, { kind: 'archive' }> }) {
  const { m } = useI18n();
  const [busy, setBusy] = useState(false);
  const keep = () => {
    closeDialog();
    nextArchiveOffer();
  };
  return (
    <Modal
      title={m.archivePrompt.title}
      icon="archive"
      onClose={keep}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={keep} disabled={busy}>
            {m.archivePrompt.keep}
          </button>
          <button
            type="button"
            className="btn btn-filled"
            data-autofocus
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await setArchived(d.lineUid, true);
              closeDialog();
              nextArchiveOffer();
            }}
          >
            {busy ? <Busy /> : <Icon name="archive" />}
            {m.archivePrompt.archive}
          </button>
        </>
      }
    >
      <div className="stack archive-prompt">
        <Lottie name="done" size={5} />
        <p className="text-strong">{m.archivePrompt.body({ name: d.name })}</p>
        <p className="note">{m.archivePrompt.hint}</p>
      </div>
    </Modal>
  );
}

/** Steps that ask for a date when they are checked */
function InputDialog({ nodeId }: { nodeId: string }) {
  const { m } = useI18n();
  const plan = usePlan();
  const node = plan?.nodes[nodeId];
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  if (!node?.input) return null;
  const save = () => {
    if (!day) return;
    closeDialog();
    const v = time ? `${day} ${time}` : day;
    if (node.checkable) void checkWithValue(nodeId, v);
    else void setValue(nodeId, v);
  };
  return (
    <Modal
      title={node.title}
      icon="calendar"
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog}>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-filled" disabled={!day} onClick={save}>
            {m.sheet.valueSave}
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="text-strong">{node.input.label}</p>
        <div className="grid-2">
          <label className="field">
            <span className="field-label">{m.editor.date}</span>
            <span className="field-box">
              <input type="date" data-autofocus required value={day} onChange={(e) => setDay(e.target.value)} />
            </span>
          </label>
          <label className="field">
            <span className="field-label">
              {m.editor.time} ({m.common.optional})
            </span>
            <span className="field-box">
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </span>
          </label>
        </div>
        <p className="field-hint">{node.input.help ?? m.sheet.inputHelp}</p>
      </form>
    </Modal>
  );
}

/**
 * The language (APP_IDIOMAS): Español, English and Português with the flags of Spain, the United
 * Kingdom and Portugal, and «Other languages» — written in English — with a globe, which keeps its
 * mechanism (the fallback locale). The other locales of the app are folded below. The language in
 * use is always marked.
 */
function LanguageDialog({ first }: { first: boolean }) {
  const { m, locale } = useI18n();
  const [busy, setBusy] = useState<LocaleCode | null>(null);
  const pick = async (code: LocaleCode) => {
    setBusy(code);
    await chooseLocale(code);
    setBusy(null);
    closeDialog();
    showSnack(t().language.saved({ name: localeLabel(code).name }));
    // A new account goes on with its first steps (the sizes, then the tutorial)
    if (first) continueSetup();
  };
  const option = (code: LocaleCode, name: ReactNode, flag: ReactNode, lang: string) => (
    <li key={code}>
      <button type="button" className="lang-option" lang={lang} aria-pressed={locale === code} aria-busy={busy === code} disabled={!!busy} onClick={() => void pick(code)}>
        {flag}
        <span className="lang-name">{name}</span>
        {locale === code && <Icon name="check" className="lang-check" />}
      </button>
    </li>
  );
  return (
    <Modal title={m.language.title} icon="language" size="md" onClose={closeDialog} locked={first}>
      <p className="mb-3">{m.language.subtitle}</p>
      <ul className="lang-grid" aria-label={m.a11y.languageList}>
        {LANGUAGE_CHOICES.map((c) => option(c.code, c.name, <Flag country={c.flag} className="lang-flag" />, bcp47(c.code)))}
        {option(
          OTHER_LANGUAGES.code,
          <>
            {OTHER_LANGUAGES.name}
            <small>{OTHER_LANGUAGES.hint}</small>
          </>,
          <Globe className="lang-flag lang-globe" />,
          'en',
        )}
      </ul>
      <details className="lang-more" open={MORE_LOCALES.includes(locale)}>
        <summary>
          <span className="flex-1">{m.language.more}</span>
          <Icon name="expandMore" className="lang-more-chevron" />
        </summary>
        <ul className="lang-grid" aria-label={m.language.more}>
          {MORE_LOCALES.map((code) => {
            const info = LOCALES.find((l) => l.code === code);
            return info ? option(code, info.name, <Flag country={info.country} className="lang-flag" />, info.bcp47) : null;
          })}
        </ul>
      </details>
    </Modal>
  );
}

function InstallDialog() {
  const { m } = useI18n();
  const mode = installMode();
  return (
    <Modal
      title={m.install.title}
      icon="install"
      onClose={closeDialog}
      actions={
        <button type="button" className="btn btn-filled" onClick={closeDialog}>
          {m.common.done}
        </button>
      }
    >
      {mode === 'ios-other' ? (
        <div className="stack">
          <p>{m.install.iosOther}</p>
          <button type="button" className="btn btn-tonal self-start" onClick={async () => showSnack((await copyText(location.origin)) ? m.install.addressCopied : m.common.unknownError)}>
            <Icon name="contentCopy" />
            {m.install.copyAddress}
          </button>
        </div>
      ) : mode === 'ios-safari' ? (
        <ol className="steps-list">
          {m.install.iosSteps.map((s, i) => (
            <li key={i}>
              {i === 0 && <Icon name="share" />}
              {s}
            </li>
          ))}
        </ol>
      ) : mode === 'mac-safari' ? (
        <p>{m.install.macSafari}</p>
      ) : mode === 'unsupported' ? (
        <p>{m.install.unsupported}</p>
      ) : mode === 'installed' ? (
        <p>{m.install.installed}</p>
      ) : (
        <p>{m.install.manual}</p>
      )}
    </Modal>
  );
}

/** Warnings of the current plan (things that may go wrong, like a deadline that may be missed) */
function IssuesDialog() {
  const { m } = useI18n();
  const all = useStore((s) => s.data?.issues ?? none<Issue>());
  const issues = useMemo(() => all.filter((i) => i.severity !== 'info'), [all]);
  return (
    <Modal
      title={m.panels.warnings}
      icon="warning"
      size="md"
      onClose={closeDialog}
      actions={
        <button type="button" className="btn btn-filled" onClick={closeDialog}>
          {m.common.close}
        </button>
      }
    >
      {issues.length ? <IssueList issues={issues} /> : <p>{m.editor.valid}</p>}
    </Modal>
  );
}

/** The space for files is (almost) used up: what to do */
function StorageDialog() {
  const { m, fmt } = useI18n();
  const storage = useStore((s) => s.storage);
  if (!storage) return null;
  const full = storage.used >= storage.quota;
  const share = Math.min(1, storage.used / Math.max(1, storage.quota));
  return (
    <Modal
      title={m.storage.title}
      icon="attachFile"
      tone={full ? 'danger' : 'default'}
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog}>
            {m.common.close}
          </button>
          <button
            type="button"
            className="btn btn-filled"
            onClick={() => {
              closeDialog();
              toggleSection('files');
            }}
          >
            {m.storage.manage}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="storage-meter" role="meter" aria-valuemin={0} aria-valuemax={storage.quota} aria-valuenow={storage.used} aria-label={m.storage.title}>
          <span style={{ transform: `scaleX(${share})` }} className={full ? 'full' : storage.used >= storage.warn ? 'warn' : ''} />
        </div>
        <p className="text-strong">{m.storage.usage({ used: fmt.bytes(storage.used), quota: fmt.bytes(storage.quota) })}</p>
        <p>{full ? m.storage.fullHint : m.storage.nearHint}</p>
      </div>
    </Modal>
  );
}

/** Erase everything this site keeps on the device and download it again (the session stays) */
function AppearanceDialog() {
  const { m } = useI18n();
  const theme = useStore((s) => s.prefs.theme);
  return (
    <Modal
      title={m.settings.appearanceMenu}
      icon="palette"
      onClose={closeDialog}
      actions={
        <button type="button" className="btn btn-filled" onClick={closeDialog} data-autofocus>
          <Icon name="check" />
          {m.common.close}
        </button>
      }
    >
      <div className="stack">
        <Segmented
          label={m.settings.theme}
          value={theme}
          onChange={(v: Theme) => setPrefs({ theme: v })}
          options={[
            { value: 'system', label: m.settings.themes.system, icon: 'tune' },
            { value: 'light', label: m.settings.themes.light, icon: 'lightMode' },
            { value: 'dark', label: m.settings.themes.dark, icon: 'darkMode' },
          ]}
        />
        <SizesPanel />
      </div>
    </Modal>
  );
}

function ReloadDialog() {
  const { m } = useI18n();
  return (
    <Modal
      title={m.reload.title}
      icon="refresh"
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog} data-autofocus>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-filled" onClick={() => void hardReload()}>
            <Icon name="refresh" />
            {m.reload.button}
          </button>
        </>
      }
    >
      <p>{m.reload.body}</p>
    </Modal>
  );
}
