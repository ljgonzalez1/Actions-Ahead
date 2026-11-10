import type { Issue } from '@plan/core';
import { useState, type ReactNode } from 'react';
import { useHoldLeave } from '../../app/leave.ts';
import { closeEditor, confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { IssueList } from '../dialogs/IssueList.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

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
  guided?: boolean;
  modeControl?: ReactNode;
  dirty: boolean;
  busy: boolean;
  checking: boolean;
  issues: Issue[];
  blocking: number;
  onSave: () => void;
  onDismiss?: () => void;
  saveLabel?: string;
  extraActions?: ReactNode;
  children: ReactNode;
}

/**
 * Frame of the editors: blurred background, sections as tabs (they scroll sideways on phones),
 * the live check (conflicts and warnings, each one explained) and the save button.
 */
export function EditorShell({ title, icon, tabs, tab, onTab, guided, modeControl, dirty, busy, checking, issues, blocking, onSave, onDismiss, saveLabel, extraActions, children }: Props) {
  const { m, fmt } = useI18n();
  const [showIssues, setShowIssues] = useState(false);
  const index = tabs.findIndex((item) => item.id === tab);
  const section = tabs[index];
  const goTo = (position: number) => {
    const target = tabs[position];
    if (target) onTab(target.id);
  };
  // Unsaved changes, or a save waiting for the server: leaving asks first (APP_CIERRE)
  useHoldLeave(dirty || busy, 'edit');
  const close = () => {
    if (onDismiss) {
      if (!busy) onDismiss();
      return;
    }
    if (!dirty || busy) {
      if (!busy) closeEditor();
      return;
    }
    confirmAction({ title: m.editor.discard, message: m.editor.discardHint, confirm: m.common.close, danger: true, onConfirm: closeEditor });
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
      header={<>
        {guided ? (
          <div className="editor-guide">
            <button type="button" className="btn btn-text" disabled={index <= 0 || busy} onClick={() => goTo(index - 1)}>{m.common.back}</button>
            <p role="status" className="editor-guide-step">{section?.label} <span>{fmt.number(index + 1)} / {fmt.number(tabs.length)}</span></p>
            <button type="button" className="btn btn-text" disabled={index >= tabs.length - 1 || busy} onClick={() => goTo(index + 1)}>{m.common.next}</button>
          </div>
        ) : (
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
        )}
        {modeControl}
      </>}
      actions={
        <div className="editor-actions">
          <div className="editor-status">{status}</div>
          {extraActions}
          <button type="button" className="btn btn-text" onClick={close} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="button" data-hotkey-save className="btn btn-filled" onClick={onSave} disabled={busy || checking || blocking > 0 || !dirty} title={blocking ? m.editor.fixFirst : undefined}>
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
      <div id="ed-panel" role={guided ? 'region' : 'tabpanel'} aria-label={guided ? section?.label : undefined} aria-labelledby={guided ? undefined : `ed-tab-${tab}`} className="editor-panel">
        {children}
      </div>
    </Modal>
  );
}
