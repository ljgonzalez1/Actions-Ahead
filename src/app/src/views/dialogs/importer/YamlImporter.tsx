import { useId, useMemo, useState, useSyncExternalStore, type DragEvent } from 'react';
import { listAllChanges, preparePastedYaml, YAML_ACCEPT, type SelectionProblem } from '../../../app/importer.ts';
import type { ImportSession, ImportState } from '../../../app/importSession.ts';
import type { ErrorInfo } from '../../../app/types.ts';
import { useI18n } from '../../../i18n/index.ts';
import { pickFiles } from '../../../lib/files.ts';
import { Icon } from '../../ui/Icon.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { Busy } from '../../ui/Lottie.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { IssueList } from '../IssueList.tsx';
import { ReplaceWarning } from '../ReplaceWarning.tsx';
import { ChangeCounters, ChangeList, CompactChanges, ManifestList } from './ChangeList.tsx';
import { IssuePanel } from './IssuePanel.tsx';
import { SaveYamlGuide } from './SaveYamlGuide.tsx';
import { errorSentence } from '../errorSentence.ts';
import { FORMAT_VERSION } from '@plan/config';

/** The start of a file (keys are English in every language, so it is not translated) */
const PASTE_PLACEHOLDER = `format: ${FORMAT_VERSION}\nplan:\n  title: …`;

/** The state of an import session, drawn again on every change */
export function useImportState(session: ImportSession): ImportState {
  return useSyncExternalStore(session.subscribe, session.getState);
}

function SelectionProblems({ problems, onDismiss }: { problems: readonly SelectionProblem[]; onDismiss: () => void }) {
  const { m, fmt } = useI18n();
  const t = m.areas.flows.importer.selection;
  if (!problems.length) return null;
  return (
    <div className="callout callout-warn" role="alert">
      <Icon name="warning" />
      <div className="min-w-0 flex-1 stack-xs">
        <p className="text-strong">{t.title}</p>
        <ul className="stack-xs">
          {problems.map((p, i) => (
            <li key={i}>
              {p.code === 'upload-extension'
                ? t.extension({ name: p.params.name })
                : p.code === 'upload-name-collision'
                  ? t.collision({ name: p.params.name, other: p.params.other })
                  : p.code === 'upload-too-large'
                    ? t.tooLarge({ name: p.params.file, max: fmt.bytes(p.params.max) })
                    : t.empty({ name: p.params.name })}
            </li>
          ))}
        </ul>
      </div>
      <IconButton icon="close" label={m.common.close} onClick={onDismiss} />
    </div>
  );
}

/** The files chosen or the pasted text (two ways, each keeps what it has) */
function InputPart({ session, s }: { session: ImportSession; s: ImportState }) {
  const { m, fmt } = useI18n();
  const t = m.areas.flows.importer;
  const textId = useId();
  const [over, setOver] = useState(false);
  const busy = s.stage === 'checking' || s.stage === 'applying';
  const pasted = useMemo(() => (s.mode === 'text' && s.text ? preparePastedYaml(s.text) : null), [s.mode, s.text]);
  const ready = session.readyInput();
  const choose = async () => {
    const files = await pickFiles(YAML_ACCEPT, { multiple: true });
    if (files.length) session.addFiles(files);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) session.addFiles(files);
  };
  const total = s.files.reduce((n, f) => n + f.sizeBytes, 0);
  return (
    <div className="stack-sm">
      <div className="seg import-mode" role="tablist" aria-label={t.modeLabel}>
        {(['files', 'text'] as const).map((mode) => (
          <button key={mode} type="button" role="tab" aria-selected={s.mode === mode} aria-controls={`${textId}-${mode}`} disabled={busy} onClick={() => session.setMode(mode)}>
            <Icon name={mode === 'files' ? 'uploadFile' : 'clipboard'} />
            <span>{mode === 'files' ? t.filesTab : t.textTab}</span>
          </button>
        ))}
      </div>
      {s.mode === 'files' ? (
        <div id={`${textId}-files`} role="tabpanel" className="stack-sm">
          <div className={`drop-zone ${over ? 'is-over' : ''}`} onDragOver={(e) => (e.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)} onDrop={onDrop}>
            <Icon name="uploadFile" size="1.75rem" />
            <button type="button" className="btn btn-tonal" disabled={busy} onClick={() => void choose()}>
              <Icon name="add" />
              {s.files.length ? t.chooseMore : t.choose}
            </button>
            <p className="note">{t.dropHint}</p>
          </div>
          <SelectionProblems problems={s.selection} onDismiss={session.dismissSelection} />
          {s.files.length > 0 && (
            <>
              <ul className="file-names import-files" aria-label={t.filesLabel}>
                {s.files.map((f) => (
                  <li key={f.id}>
                    <Icon name="description" />
                    <span className="file-name">
                      {f.name}
                      {f.renamed && <span className="file-renamed">{t.renamed({ from: f.originalName })}</span>}
                    </span>
                    <span className="note">{fmt.bytes(f.sizeBytes)}</span>
                    <IconButton icon="close" label={t.remove({ name: f.name })} disabled={busy} onClick={() => session.removeFile(f.id)} />
                  </li>
                ))}
              </ul>
              <p className="note">
                {t.filesTotal({ n: s.files.length, bytes: fmt.bytes(total) })}
                {s.files.length > 1 ? ` · ${m.yamlFiles.partsHint}` : ''}
              </p>
            </>
          )}
          {!ready.ok && ready.reason === 'names' && ready.problem && (
            <p className="callout callout-warn" role="alert">
              <Icon name="warning" />
              <span>{errorSentence(m, { code: ready.problem.code as ErrorInfo['code'], params: ready.problem.params })}</span>
            </p>
          )}
        </div>
      ) : (
        <div id={`${textId}-text`} role="tabpanel" className="stack-sm">
          <div className="field">
            <label htmlFor={textId} className="field-label">
              {t.pasteLabel}
            </label>
            <div className="field-box">
              <textarea id={textId} className="import-paste" rows={8} spellCheck={false} autoCapitalize="none" autoCorrect="off" value={s.text} disabled={busy} placeholder={PASTE_PLACEHOLDER} onChange={(e) => session.setText(e.target.value)} />
            </div>
            <p className="field-hint">{t.pasteHint}</p>
          </div>
          {pasted && pasted.notes.length > 0 && (
            <p className="callout callout-info" role="status">
              <Icon name="info" />
              <span>{pasted.notes.map((n) => t.cleaned[n.kind]({ line: n.line })).join(' ')}</span>
            </p>
          )}
        </div>
      )}
      <SaveYamlGuide />
    </div>
  );
}

/** What the server says the file changes, with the confirmations it needs */
function PreviewPart({ session, s }: { session: ImportSession; s: ImportState }) {
  const { m } = useI18n();
  const t = m.areas.flows.importer;
  const p = s.preview;
  const [all, setAll] = useState(false);
  const changes = useMemo(() => (p ? listAllChanges(p) : { items: [], complete: true }), [p]);
  if (!p) return null;
  const busy = s.stage === 'applying';
  const replacing = s.route === 'replace';
  const confirmBoth = replacing && !!p.replace?.confirm;
  const warnings = p.issues.filter((i) => i.severity === 'warning');
  const deletions = p.deletions ?? [];
  // The whole list: the manifest of the server (every element, paged) or, from an older server, the summary
  const total = p.manifest?.total ?? changes.items.length;
  return (
    <div className="stack-sm import-preview">
      <ul className="file-names compact" aria-label={m.upload.files}>
        {p.files.map((name) => (
          <li key={name}>
            <Icon name="description" />
            <span className="file-name">{name}</span>
          </li>
        ))}
      </ul>
      <p className="text-strong">{m.upload.stats(p.stats)}</p>
      <p>{replacing ? m.upload.modeReplace : p.mode === 'update' ? t.modeUpdate : m.upload.modeModify}</p>
      {confirmBoth && p.replace && (
        <>
          <ReplaceWarning lines={p.replace.lines} steps={p.replace.steps} files={p.replace.files} />
          <label className="check-row confirm-row">
            <input type="checkbox" checked={s.understood} disabled={busy} onChange={(e) => session.setUnderstood(e.target.checked)} />
            <span>{m.upload.confirm1}</span>
          </label>
        </>
      )}
      {deletions.length > 0 ? (
        <section className="callout callout-error import-deletions" aria-labelledby="import-deletions">
          <Icon name="del" />
          <div className="min-w-0 flex-1 stack-xs">
            <p id="import-deletions" className="text-strong">
              {t.deletions.title({ n: deletions.length })}
            </p>
            <p>{t.deletions.intro}</p>
            <ul className="stack-xs import-deletion-list">
              {deletions.map((d) => (
                <li key={`${d.kind}:${d.uid}`}>
                  <span className="text-strong">{t.deletions.item({ kind: t.deletions.kinds[d.kind], title: d.name || d.id || d.uid })}</span>
                  {[d.steps.length ? t.deletions.steps({ n: d.steps.length }) : '', d.moved.length ? t.deletions.moved({ n: d.moved.length }) : '', d.detached.length ? t.deletions.detached({ n: d.detached.length }) : ''].filter(Boolean).map((c) => (
                    <span key={c} className="import-consequence">
                      {' · '}
                      {c}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
            <label className="check-row confirm-row">
              <input type="checkbox" checked={s.deletesConfirmed} disabled={busy} onChange={(e) => session.setDeletesConfirmed(e.target.checked)} />
              <span>{t.deletions.confirm({ n: deletions.length })}</span>
            </label>
          </div>
        </section>
      ) : p.mode === 'update' ? (
        <p className="note">{t.deletions.none}</p>
      ) : null}
      <h3 className="sub-title">{m.upload.preview}</h3>
      {all ? (
        <>
          {p.manifest ? <ManifestList token={p.token} manifest={p.manifest} counts={p.summary.counts} /> : <ChangeList items={changes.items} complete={changes.complete} />}
          <button type="button" className="btn btn-text self-start" onClick={() => setAll(false)}>
            <Icon name="expandLess" />
            {t.viewLess({ n: total })}
          </button>
        </>
      ) : (
        <>
          <ChangeCounters items={changes.items} />
          <CompactChanges items={changes.items} />
          {total > 0 && (
            <button type="button" className="btn btn-tonal self-start" onClick={() => setAll(true)}>
              <Icon name="list" />
              {t.viewAll({ n: total })}
            </button>
          )}
        </>
      )}
      {p.filesLost > 0 && (
        <p className="callout callout-error">
          <Icon name="attachFile" />
          {m.upload.filesLost({ n: p.filesLost })}
        </p>
      )}
      {p.summary.lostProgress > 0 && (
        <p className="callout callout-warn">
          <Icon name="warning" />
          {m.upload.lostProgress({ n: p.summary.lostProgress })}
        </p>
      )}
      {warnings.length > 0 && (
        <details className="details">
          <summary>
            {m.upload.warnings} ({m.common.count({ n: warnings.length })})
          </summary>
          <IssueList issues={warnings} max={40} showLinks={false} />
        </details>
      )}
      {s.applyError && (
        <p className="callout callout-error" role="alert">
          <Icon name="error" />
          <span>{errorSentence(m, s.applyError)}</span>
        </p>
      )}
      <p className="note">{m.upload.makesBackup}</p>
    </div>
  );
}

/**
 * The importer of YAML used by the AI flow and by the direct upload of Options: the files or the
 * pasted text, the guide to save an assistant's answer, the problems of a refused file (kept in the
 * dialog with the files) and the preview with its confirmations. The buttons that check and apply
 * live in the footer of each dialog (ImportActions).
 */
export function YamlImporter({ session, planTitle }: { session: ImportSession; planTitle: string }) {
  const { m } = useI18n();
  const s = useImportState(session);
  return (
    <div className="stack yaml-importer">
      {s.stale && (
        <p className="callout callout-warn" role="alert">
          <Icon name="refresh" />
          <span>{m.areas.flows.importer.stale}</span>
        </p>
      )}
      {s.stage === 'preview' || s.stage === 'applying' ? <PreviewPart session={session} s={s} /> : <InputPart session={session} s={s} />}
      {s.error && s.stage !== 'preview' && (
        <IssuePanel error={s.error} shown={s.issuesShown} focused={s.focused} excerpt={s.excerpt} onShowMore={session.showMoreIssues} onFocus={(i) => void session.focusIssue(i)} onCloseDetail={session.closeIssue} />
      )}
      {s.second && s.preview && <ReplaceSecondConfirm session={session} s={s} planTitle={planTitle} />}
      {s.stage === 'checking' && (
        <p className="callout callout-info" role="status">
          <Busy />
          <span>{s.progress !== null && s.progress < 1 ? m.areas.flows.importer.sending({ pct: Math.round(s.progress * 100) }) : m.upload.checking}</span>
        </p>
      )}
    </div>
  );
}

/**
 * The second confirmation of a replacement of a plan with content (REQ_REPLACE_DOUBLE_CONFIRMATION),
 * on top of the import dialog: «Back» returns to the preview as it was.
 */
function ReplaceSecondConfirm({ session, s, planTitle }: { session: ImportSession; s: ImportState; planTitle: string }) {
  const { m } = useI18n();
  const busy = s.stage === 'applying';
  return (
    <Modal
      title={m.upload.confirm2Title}
      icon="warning"
      tone="danger"
      onClose={session.cancelSecond}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" data-autofocus disabled={busy} onClick={session.cancelSecond}>
            {m.common.back}
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void session.apply()}>
            {busy ? <Busy /> : <Icon name="swapHoriz" />}
            {m.upload.confirm2Yes}
          </button>
        </>
      }
    >
      <p className="text-strong">{m.upload.confirm2({ title: planTitle })}</p>
      {s.preview?.replace && <p>{m.routes.has(s.preview.replace)}</p>}
    </Modal>
  );
}

/** The footer of an import: back to the files, check, apply (or the first of the two confirmations of a replacement) */
export function ImportActions({ session, onCancel }: { session: ImportSession; onCancel: () => void }) {
  const { m } = useI18n();
  const t = m.areas.flows.importer;
  const s = useImportState(session);
  const busy = s.stage === 'checking' || s.stage === 'applying';
  const ready = session.readyInput();
  const p = s.preview;
  if (s.stage === 'preview' || s.stage === 'applying') {
    const confirmBoth = s.route === 'replace' && !!p?.replace?.confirm;
    const deletes = (p?.deletions?.length ?? 0) > 0;
    const needsDeletes = deletes && !s.deletesConfirmed;
    return (
      <>
        <button type="button" className="btn btn-text" disabled={busy} onClick={onCancel}>
          {m.common.cancel}
        </button>
        <button type="button" className="btn btn-text" disabled={busy} onClick={session.backToInput}>
          <Icon name="arrowBack" />
          {t.changeFiles}
        </button>
        {confirmBoth ? (
          <button type="button" className="btn btn-danger" disabled={busy || !s.understood || needsDeletes} onClick={session.askSecond}>
            <Icon name="swapHoriz" />
            {m.upload.replaceApply}
          </button>
        ) : (
          <button type="button" className={`btn ${deletes ? 'btn-danger' : 'btn-filled'}`} disabled={busy || needsDeletes} onClick={() => void session.apply()}>
            {s.stage === 'applying' ? <Busy /> : <Icon name="check" />}
            {s.stage === 'applying' ? m.upload.applying : m.upload.apply}
          </button>
        )}
      </>
    );
  }
  return (
    <>
      <button type="button" className="btn btn-text" disabled={busy} onClick={onCancel}>
        {m.common.cancel}
      </button>
      <button type="button" className="btn btn-filled" disabled={busy || !ready.ok} onClick={() => void session.check()}>
        {s.stage === 'checking' ? <Busy /> : <Icon name="check" />}
        {s.stage === 'checking' ? m.upload.checking : s.stale ? t.checkAgain : t.check}
      </button>
    </>
  );
}
