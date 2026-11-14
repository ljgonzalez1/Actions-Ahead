import type { Issue } from '@plan/core';
import { useEffect, useState, type ReactNode } from 'react';
import { setEditorMode, useEditorMode } from '../../app/editorMode.ts';
import { canSaveEditor, nextEditorPosition, previousEditorPosition } from './editorFlow.ts';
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
  dirty: boolean;
  busy: boolean;
  checking: boolean;
  issues: Issue[];
  blocking: number;
  onSave: () => void;
  saveLabel?: string;
  extraActions?: ReactNode;
  /** Human-readable summary built from the same draft as both modes. */
  summary?: ReactNode;
  /** Errors on raw, unfinished input not yet representable as an edit operation. */
  draftErrors?: number;
  onClose?: () => void;
  children: ReactNode;
}

/**
 * Frame of the editors: blurred background, sections as tabs (they scroll sideways on phones),
 * the live check (conflicts and warnings, each one explained) and the save button.
 */
export function EditorShell({ title, icon, tabs, tab, onTab, dirty, busy, checking, issues, blocking, onSave, saveLabel, extraActions, summary, draftErrors = 0, onClose = closeEditor, children }: Props) {
  const { m, locale } = useI18n();
  const [showIssues, setShowIssues] = useState(false);
  const [review, setReview] = useState(false);
  const mode = useEditorMode();
  const guided = mode === 'simple';
  const index = Math.max(0, tabs.findIndex((item) => item.id === tab));
  const current = tabs[index];
  const currentErrors = current?.errors ?? 0;
  const strings = editorLabels(locale);
  // A tab can disappear (e.g. decision options when changing the step type).
  useEffect(() => { if (!tabs.some((item) => item.id === tab)) onTab(tabs[0]?.id ?? 'basics'); }, [tabs.map((item) => item.id).join('|'), tab, onTab]);
  // Unsaved changes, or a save waiting for the server: leaving asks first (APP_CIERRE)
  useHoldLeave(dirty || busy, 'edit');
  const close = () => {
    if (!dirty || busy) {
      if (!busy) onClose();
      return;
    }
    confirmAction({ title: m.editor.discard, message: m.editor.discardHint, confirm: m.common.close, danger: true, onConfirm: onClose });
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
        <div className="stack-sm editor-mode-header">
          <label className="check-row editor-mode-setting">
            <input type="checkbox" checked={!guided} onChange={(event) => { setReview(false); setEditorMode(event.target.checked ? 'advanced' : 'simple'); }} />
            <span>{strings.advanced}</span>
            <span className="muted small">{strings.savedDevice}</span>
          </label>
          <div className="editor-tabs scroll-x" role="tablist" aria-label={title}>
            {tabs.map((t, i) => (
              <button key={t.id} type="button" role="tab" id={`ed-tab-${t.id}`} aria-selected={!review && tab === t.id} aria-controls="ed-panel"
                className={`editor-tab ${guided && i < index ? 'is-done' : ''}`}
                onClick={() => { setReview(false); onTab(t.id); }}>
                {guided && <span aria-hidden="true">{i + 1}.</span>}
                <Icon name={t.icon} />
                <span>{t.label}</span>
                {t.errors ? <span className="badge-count badge-inline" aria-label={m.editor.conflicts({ n: t.errors })}>{t.errors}</span>
                  : t.count ? <span className="editor-count" aria-hidden="true">{t.count}</span> : null}
              </button>
            ))}
            {guided && <button type="button" role="tab" id="ed-tab-review" aria-selected={review} aria-controls="ed-panel"
              className="editor-tab" onClick={() => setReview(true)}><Icon name="checklist" />{strings.review}</button>}
          </div>
          {guided && <p className="field-hint" role="status">{review ? strings.review : `${strings.stage} ${index + 1}/${tabs.length}: ${current?.label ?? ''}`}</p>}
        </div>
      }
      actions={
        <div className="editor-actions">
          <div className="editor-status">{status}</div>
          {extraActions}
          {guided && <button type="button" className="btn btn-text" disabled={busy || (!review && index === 0)}
            onClick={() => { const next = previousEditorPosition(tabs, { tab, review }); setReview(next.review); onTab(next.tab); }}>
            <Icon name="chevronLeft" />{m.common.back}
          </button>}
          {guided && !review && <button type="button" className="btn btn-outlined" disabled={busy || checking || currentErrors > 0}
            onClick={() => { const next = nextEditorPosition(tabs, { tab, review }, checking); setReview(next.review); onTab(next.tab); }}>
            {index + 1 < tabs.length ? m.common.next : strings.review}<Icon name="chevronRight" />
          </button>}
          <button type="button" className="btn btn-text" onClick={close} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="button" data-hotkey-save className="btn btn-filled" onClick={onSave} disabled={!canSaveEditor({ busy, checking, blocking, draftErrors, dirty, mode, review })} title={blocking ? m.editor.fixFirst : undefined}>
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
      {draftErrors > 0 && <p className="field-error" role="alert">{strings.unfinished} ({draftErrors})</p>}
      <div id="ed-panel" role="tabpanel" aria-labelledby={`ed-tab-${review ? 'review' : tab}`} className="editor-panel">
        {guided && review ? <section className="stack" aria-label={strings.review}>
          <h3>{strings.review}</h3>
          <p className="field-hint">{strings.reviewHint}</p>
          {summary}
          <ul className="issue-list">{tabs.filter((item) => (item.errors ?? 0) > 0).map((item) =>
            <li key={item.id}><button type="button" className="btn btn-text" onClick={() => { setReview(false); onTab(item.id); }}>{item.label}: {item.errors}</button></li>)}</ul>
          {!dirty && <p className="field-hint">{strings.noChanges}</p>}
        </section> : children}
      </div>
    </Modal>
  );
}

function editorLabels(locale: string) {
  // The application language, not the browser language, controls the editor prompts.
  const lang = locale.toLowerCase();
  if (lang.startsWith('es')) return { advanced: 'Activar modo avanzado', savedDevice: 'Se guarda solo en este dispositivo', stage: 'Etapa', review: 'Resumen antes de guardar', reviewHint: 'Revisa los cambios y los errores. Puedes volver a cualquier etapa sin perder lo escrito.', unfinished: 'Hay campos incompletos o inválidos', noChanges: 'No hay cambios pendientes.' };
  if (lang.startsWith('fr')) return { advanced: 'Activer le mode avancé', savedDevice: 'Enregistré uniquement sur cet appareil', stage: 'Étape', review: 'Vérifier avant d’enregistrer', reviewHint: 'Vérifiez vos modifications. Vous pouvez revenir à chaque étape sans les perdre.', unfinished: 'Des champs sont incomplets ou invalides', noChanges: 'Aucune modification.' };
  return { advanced: 'Enable advanced mode', savedDevice: 'Saved on this device only', stage: 'Step', review: 'Review before saving', reviewHint: 'Review your changes. You can return to any step without losing input.', unfinished: 'Some fields are incomplete or invalid', noChanges: 'No pending changes.' };
}
