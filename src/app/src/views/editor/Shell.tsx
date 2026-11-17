import type { Issue } from '@plan/core';
import { useEffect, useState, type ReactNode } from 'react';
import { useHoldLeave } from '../../app/leave.ts';
import { registerSaveTarget } from '../../app/shortcuts.ts';
import { closeEditor, confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { IssueList } from '../dialogs/IssueList.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { PracticeHint } from '../tutorial/Practice.tsx';

export interface EditorTab {
  id: string;
  label: string;
  icon: IconName;
  errors?: number;
  /** Items in the section (files…), shown as a quiet number */
  count?: number;
}

interface Props {
  title: string;
  icon: IconName;
  tabs: EditorTab[];
  tab: string;
  onTab: (id: string) => void;
  dirty: boolean;
  busy: boolean;
  checking: boolean;
  issues: Issue[];
  blocking: number;
  onSave: () => void;
  saveLabel?: string;
  extraActions?: ReactNode;
  children: ReactNode;
  /** Replaces the section tabs (the stages of the guided mode) */
  header?: ReactNode;
  /** A bar above the content (the mode switch) */
  toolbar?: ReactNode;
  /** How to close (default: the editor of the store) */
  onClose?: () => void;
  /** «Save» stays enabled with conflicts; `onSave` takes the person to the first one */
  saveLeadsToErrors?: boolean;
}

/**
 * Frame of the editors: blurred background, sections as tabs (they scroll sideways on phones),
 * the live check (conflicts and warnings, each one explained) and the save button.
 */
export function EditorShell({ title, icon, tabs, tab, onTab, dirty, busy, checking, issues, blocking, onSave, saveLabel, extraActions, children, header, toolbar, onClose, saveLeadsToErrors = false }: Props) {
  const closeIt = onClose ?? closeEditor;
  const { m } = useI18n();
  const [showIssues, setShowIssues] = useState(false);
  // Unsaved changes, or a save waiting for the server: leaving asks first (REQ_CLOSE)
  useHoldLeave(dirty || busy, 'edit');
  // REQ_SHORTCUTS_IMPLEMENT: Ctrl+S saves with the same checks as the button (never twice while it saves)
  useEffect(
    () =>
      registerSaveTarget({
        save: onSave,
        canSave: () =>
          busy
            ? { ok: false, reason: m.areas.diagram.commands.saving }
            : checking
              ? { ok: false, reason: m.editor.checking }
              : blocking && !saveLeadsToErrors
                ? { ok: false, reason: m.editor.fixFirst }
                : !dirty
                  ? { ok: false, reason: m.areas.diagram.commands.noChanges }
                  : { ok: true },
      }),
    [onSave, busy, checking, blocking, dirty, m, saveLeadsToErrors],
  );
  const close = () => {
    if (!dirty || busy) {
      if (!busy) closeIt();
      return;
    }
    confirmAction({ title: m.editor.discard, message: m.editor.discardHint, confirm: m.common.close, danger: true, onConfirm: closeIt });
  };
  const status = checking ? (
    <span className="check-status" role="status">
      <Busy /> {m.editor.checking}
    </span>
  ) : blocking ? (
    <button type="button" className="check-status is-error" aria-expanded={showIssues} onClick={() => setShowIssues((v) => !v)}>
      <Icon name="error" /> {m.editor.conflicts({ n: blocking })}
    </button>
  ) : issues.length ? (
    <button type="button" className="check-status is-warn" aria-expanded={showIssues} onClick={() => setShowIssues((v) => !v)}>
      <Icon name="warning" /> {m.editor.warnings({ n: issues.length })}
    </button>
  ) : dirty ? (
    <span className="check-status is-ok" role="status">
      <Icon name="checkCircle" /> {m.editor.valid}
    </span>
  ) : null;

  return (
    <Modal
      title={title}
      icon={icon}
      size="xl"
      fullOnPhone
      onClose={close}
      locked={busy}
      className="editor"
      bodyClassName="editor-body"
      header={
        header ?? (
          <div className="editor-tabs scroll-x" role="tablist" aria-label={title}>
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" id={`ed-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="ed-panel" className="editor-tab" onClick={() => onTab(t.id)}>
                <Icon name={t.icon} />
                <span>{t.label}</span>
                {t.errors ? (
                  <span className="badge-count badge-inline" aria-label={m.editor.conflicts({ n: t.errors })}>
                    {t.errors}
                  </span>
                ) : t.count ? (
                  <span className="editor-count" aria-hidden="true">
                    {t.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        )
      }
      actions={
        <div className="editor-actions">
          <div className="editor-status">{status}</div>
          {extraActions}
          <button type="button" className="btn btn-text" onClick={close} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-filled" onClick={onSave} disabled={busy || (!saveLeadsToErrors && (checking || blocking > 0)) || !dirty} title={blocking ? m.editor.fixFirst : undefined}>
            {busy ? <Busy /> : <Icon name="check" />}
            {saveLabel ?? m.common.save}
          </button>
        </div>
      }
    >
      {(showIssues || blocking > 0) && issues.length > 0 && (
        <div className={`editor-issues ${blocking ? 'is-error' : 'is-warn'}`} aria-live="polite">
          {blocking > 0 && <p className="text-strong">{m.editor.fixFirst}</p>}
          <IssueList issues={issues} showLinks={false} />
        </div>
      )}
      <PracticeHint />
      {toolbar}
      <div id="ed-panel" role={header ? 'region' : 'tabpanel'} aria-labelledby={header ? undefined : `ed-tab-${tab}`} aria-label={header ? title : undefined} className="editor-panel">
        {children}
      </div>
    </Modal>
  );
}
