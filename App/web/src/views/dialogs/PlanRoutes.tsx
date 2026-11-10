import { CLIENT_FILES, FORMAT_VERSION, REMOVE_LINES_CONFIRMATION, REPLACE_CONFIRMATIONS, type UploadConfirmation } from '@plan/config';
import { pathToString, type ChangeKind, type UploadChangePage } from '@plan/core';
import { importMessages } from '@plan/i18n';
import { api } from '../../app/api.ts';
import { newOpId } from '../../app/ops.ts';
import { useRef, useState } from 'react';
import { applyYaml, chooseYaml, planHasContent, previewYaml, previewYamlParts } from '../../app/files.ts';
import { useStore } from '../../app/store.ts';
import type { Dialog, ErrorInfo, PlanRoute } from '../../app/types.ts';
import { closeDialog, errorInfo, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { issueWhere } from '../../lib/issues.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { IssueList } from './IssueList.tsx';

function ImportProblem({ problem }: { problem?: ErrorInfo }) {
  const { m } = useI18n();
  const [selected, setSelected] = useState<NonNullable<ErrorInfo['issues']>[number] | null>(null);
  const [limit, setLimit] = useState(SHOWN_WARNINGS);
  if (!problem) return null;
  return <div className="callout callout-error" role="alert">
    <p>{problem.code === 'unknown' ? problem.message : m.errors[problem.code](problem.params)}</p>
    {problem.issues && <IssueList issues={problem.issues} max={limit} onDetails={setSelected} />}
    {(problem.issues?.length ?? 0) > limit && <button type="button" className="btn btn-text" onClick={() => setLimit((count) => count + SHOWN_WARNINGS)}>{m.common.more}</button>}
    {selected && problem.issues?.includes(selected) && <div tabIndex={0} role="status">
      <p>{[selected.file, issueWhere(selected), pathToString(selected.path)].filter(Boolean).join(' · ')}</p>
      <p>{m.issues[selected.code](selected.params)}</p>
    </div>}
  </div>;
}

const SHOWN_WARNINGS = 40;

/** What the current plan has, to tell what a replacement would probably delete */
function useContent() {
  const lines = useStore((s) => s.data?.document.lines.length ?? 0);
  const steps = useStore((s) => s.data?.definition.tasks.length ?? 0);
  const files = useStore((s) => s.attachments.length);
  return { lines, steps, files, any: lines > 0 || steps > 0 || files > 0 };
}

/** The warning of a replacement (APP_REEMPLAZO_ADVERTENCIA), also on the way through an assistant */
export function ReplaceWarning({ lines, steps, files }: { lines: number; steps: number; files: number }) {
  const { m } = useI18n();
  return (
    <div className="callout callout-error replace-warning" role="note">
      <Icon name="warning" />
      <div>
        <p className="text-strong">{m.routes.warning}</p>
        <p>{m.routes.has({ lines, steps, files })}</p>
        <p className="note">{m.routes.backupNote}</p>
      </div>
    </div>
  );
}

/**
 * The two routes of a whole plan (APP_RUTAS_REEMPLAZAR_MODIFICAR): «Replace the whole plan via AI
 * or YAML» and «Modify the current plan via AI or YAML», each with both ways.
 */
export function RoutesDialog({ via }: { via: 'ai' | 'yaml' }) {
  const { m, locale } = useI18n();
  const content = useContent();
  const [paste, setPaste] = useState('');
  const [problem, setProblem] = useState<ErrorInfo>();
  const busy = useStore((state) => !!state.working);
  const max = useStore((state) => state.config?.yamlMaxBytes ?? CLIENT_FILES.yamlMaxBytes);
  const sendText = async (route: PlanRoute) => {
    setProblem(undefined);
    try {
      const bytes = new Blob([paste]);
      if (bytes.size > max) {
        setProblem({ code: 'upload-too-large', message: '', params: { max } });
        return;
      }
      const file = new File([bytes], 'tasks.yaml', { type: 'application/yaml' });
      await previewYaml(route, [file], false);
    } catch (error) { setProblem(errorInfo(error)); }
  };
  const go = (route: PlanRoute, how: 'ai' | 'yaml') => {
    if (how === 'ai') openDialog({ kind: 'assistant', route });
    else {
      closeDialog();
      void chooseYaml(route);
    }
  };
  const card = (route: PlanRoute) => (
    <section className={`route-card route-${route}`} aria-labelledby={`route-${route}`}>
      <h3 id={`route-${route}`} className="route-title">
        <Icon name={route === 'replace' ? 'swapHoriz' : 'editNote'} />
        {route === 'replace' ? m.routes.replace : m.routes.modify}
      </h3>
      <p className="note">{route === 'replace' ? m.routes.replaceHint : m.routes.modifyHint}</p>
      {route === 'replace' && (content.any ? <ReplaceWarning {...content} /> : <p className="callout callout-outline">{m.routes.emptyNote}</p>)}
      <div className="route-actions">
        {via === 'ai' && <button type="button" className="btn btn-filled" onClick={() => go(route, 'ai')}>
          <Icon name="smartToy" />
          {m.routes.withAi}
        </button>}
        {via === 'yaml' && <button type="button" className="btn btn-filled" onClick={() => go(route, 'yaml')}>
          <Icon name="uploadFile" />
          {m.routes.withYaml}
        </button>}
        {via === 'yaml' && paste.trim() && <button type="button" className="btn btn-tonal" onClick={() => void sendText(route)} disabled={busy}>{m.yamlFiles.check}</button>}
      </div>
    </section>
  );
  return (
    <Modal title={via === 'yaml' ? m.settings.uploadYaml : via === 'ai' ? m.docs.title : m.routes.title} icon={via === 'yaml' ? 'uploadFile' : 'smartToy'} size="md" fullOnPhone locked={busy} onClose={() => { if (window.confirm(m.leave.unsaved)) closeDialog(); }}>
      <div className="stack">
        <p>{m.routes.intro}</p>
        {via === 'yaml' && <>
          <p className="note">{importMessages(locale).saveYaml}</p>
          <label className="field">
            <span>{m.settings.uploadYaml}</span>
            <textarea value={paste} onChange={(event) => setPaste(event.target.value)} placeholder={`format: ${FORMAT_VERSION}`} rows={6} spellCheck={false} />
          </label>
        </>}
        <ImportProblem problem={problem} />
        {card('modify')}
        {card('replace')}
      </div>
    </Modal>
  );
}

/** The files chosen, in the order they will be combined, before anything is sent (APP_YAML_ADJUNTOS) */
export function YamlFilesDialog({ d }: { d: Extract<Dialog, { kind: 'yamlFiles' }> }) {
  const { m, fmt } = useI18n();
  const busy = useStore((s) => !!s.working);
  const total = d.files.reduce((n, f) => n + f.size, 0);
  return (
    <Modal
      title={m.yamlFiles.title}
      icon="uploadFile"
      size="md"
      onClose={() => { if (window.confirm(m.leave.unsaved)) closeDialog(); }}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" disabled={busy} onClick={() => void chooseYaml(d.route)}>
            {m.yamlFiles.other}
          </button>
          <button type="button" className="btn btn-filled" data-autofocus disabled={busy} onClick={() => void previewYaml(d.route, d.files)}>
            {busy ? <Busy /> : <Icon name="check" />}
            {m.yamlFiles.check}
          </button>
        </>
      }
    >
      <div className="stack">
        <ImportProblem problem={d.problem} />
        <p className="text-strong">{d.route === 'replace' ? m.routes.replace : m.routes.modify}</p>
        <p>{d.files.length > 1 ? m.yamlFiles.parts({ n: d.files.length }) : m.yamlFiles.one}</p>
        <ol className="file-names" aria-label={m.yamlFiles.title}>
          {d.files.map((f) => (
            <li key={f.name}>
              <Icon name="description" />
              <span className="file-name">{f.name}</span>
              <span className="note">{fmt.bytes(f.size)}</span>
            </li>
          ))}
        </ol>
        <p className="note">
          {m.yamlFiles.total({ bytes: total })} · {m.yamlFiles.partsHint}
        </p>
      </div>
    </Modal>
  );
}

const CHANGE_ICON: Record<ChangeKind, { icon: IconName; tone: string }> = {
  create: { icon: 'add', tone: 'text-done' },
  delete: { icon: 'remove', tone: 'text-error' },
  change: { icon: 'refresh', tone: 'text-primary' },
  connect: { icon: 'merge', tone: 'text-primary' },
  disconnect: { icon: 'callSplit', tone: 'text-warn' },
  state: { icon: 'checkCircle', tone: 'text-warn' },
  info: { icon: 'info', tone: 'text-muted' },
};

function DetailedChanges({ token, count, onExpired }: { token: string; count: number; onExpired: () => void }) {
  const { m, locale, fmt } = useI18n();
  const copy = importMessages(locale);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<UploadChangePage>();
  const [problem, setProblem] = useState<ErrorInfo>();
  const list = useRef<HTMLDivElement>(null);
  const readPage = async (offset: number) => {
    setBusy(true);
    setProblem(undefined);
    try {
      setPage(await api.uploadDetails(token, offset));
      list.current?.scrollTo(0, 0);
    } catch (error) {
      setProblem(errorInfo(error));
    } finally {
      setBusy(false);
    }
  };
  const renderValue = (value: unknown) => value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return <>
    <div className="chip-row">
      <button type="button" className="btn btn-tonal" aria-expanded={visible} disabled={busy} onClick={() => {
        setVisible(!visible);
        if (!visible && !page) void readPage(0);
      }}>{visible ? m.common.less : copy.viewAll} ({fmt.number(count)})</button>
    </div>
    {visible && <div className="stack" aria-busy={busy}>
      <ImportProblem problem={problem} />
      {problem?.code === 'upload-token' && <button type="button" className="btn btn-text" onClick={onExpired}>{m.yamlFiles.check}</button>}
      {busy && <p role="status">{m.common.loading}</p>}
      {page && <>
        <div className="upload-diff-panel scroll-area" ref={list} tabIndex={0} aria-label={m.upload.preview}>
          {page.items.map((item, index) => <details className="details" key={`${page.offset}:${index}`}>
            <summary>{m.upload.kinds[item.kind]} · {copy.targets[item.target]} · {item.label}</summary>
            <dl className="upload-diff-values">
              {item.fields.map(({ name, before, after }) => <div key={name}>
                <dt>{name}</dt>
                <dd><span>{copy.before}</span><pre>{renderValue(before)}</pre></dd>
                <dd><span>{copy.after}</span><pre>{renderValue(after)}</pre></dd>
              </div>)}
            </dl>
          </details>)}
        </div>
        <div className="chip-row">
          <button type="button" className="btn btn-text" disabled={busy || page.previous === null} onClick={() => void readPage(page.previous ?? 0)}>{m.common.previous}</button>
          <span role="status">{fmt.number(page.offset + 1)}–{fmt.number(page.offset + page.items.length)} / {fmt.number(count)}</span>
          <button type="button" className="btn btn-text" disabled={busy || page.next === null} onClick={() => void readPage(page.next ?? 0)}>{m.common.next}</button>
        </div>
      </>}
    </div>}
  </>;
}

/**
 * Preview of an upload: what changes, and its confirmation (a major change: up to 30 s). Replacing
 * a plan with content takes two distinct confirmations (APP_REEMPLAZO_DOBLE_CONFIRMACION): a box to
 * tick here, then a second screen; the API refuses the replacement without both.
 */
export function UploadDialog({ d }: { d: Extract<Dialog, { kind: 'upload' }> }) {
  const { m, locale } = useI18n();
  const copy = importMessages(locale);
  const busy = useStore((s) => !!s.working);
  const title = useStore((s) => s.data?.definition.title ?? '');
  const [understood, setUnderstood] = useState(false);
  const [removeConfirmed, setRemoveConfirmed] = useState(false);
  const [second, setSecond] = useState(false);
  const [failed, setFailed] = useState(false);
  const opId = useRef<string | null>(null);
  const p = d.preview;
  const s = p.summary;
  const replacing = d.route === 'replace';
  const confirmBoth = replacing && !!p.replace?.confirm;
  const counts = (Object.entries(s.counts) as Array<[ChangeKind, number]>).filter(([, n]) => n > 0);
  const warnings = p.issues.filter((i) => i.severity === 'warning');
  const previewAgain = () => void previewYamlParts(d.route, d.files).catch((error) => openDialog({ ...d, problem: errorInfo(error) }));
  const apply = (confirmations: UploadConfirmation[]) => {
    opId.current ??= newOpId();
    void applyYaml(d.route, d.files, p.token, confirmations, opId.current).then((result) => {
      setFailed(result !== 'done');
      if (result === 'failed') opId.current = null;
    });
  };

  if (second)
    return (
      <Modal
        title={m.upload.confirm2Title}
        icon="warning"
        tone="danger"
        onClose={() => setSecond(false)}
        locked={busy}
        actions={
          <>
            <button type="button" className="btn btn-text" data-autofocus disabled={busy} onClick={() => setSecond(false)}>
              {m.common.back}
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => apply([...REPLACE_CONFIRMATIONS])}>
              {busy ? <Busy /> : <Icon name="swapHoriz" />}
              {failed ? m.common.retry : m.upload.confirm2Yes}
            </button>
          </>
        }
      >
        <ImportProblem problem={d.problem} />
        <p className="text-strong">{m.upload.confirm2({ title })}</p>
        {p.replace && <p>{m.routes.has(p.replace)}</p>}
      </Modal>
    );

  return (
    <Modal
      title={replacing ? m.routes.replace : m.routes.modify}
      icon={replacing ? 'swapHoriz' : 'upload'}
      tone={confirmBoth ? 'danger' : 'default'}
      size="lg"
      onClose={() => { if (window.confirm(m.leave.unsaved)) closeDialog(); }}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={() => { if (window.confirm(m.leave.unsaved)) closeDialog(); }} disabled={busy}>
            {m.common.cancel}
          </button>
          {confirmBoth ? (
            <button type="button" className="btn btn-danger" disabled={busy || !understood} onClick={() => setSecond(true)}>
              <Icon name="swapHoriz" />
              {m.upload.replaceApply}
            </button>
          ) : (
            <button type="button" className="btn btn-filled" data-autofocus disabled={busy || (p.removedLines > 0 && !removeConfirmed)} onClick={() => apply(removeConfirmed ? [REMOVE_LINES_CONFIRMATION] : [])}>
              {busy ? <Busy /> : <Icon name="check" />}
              {failed ? m.common.retry : m.upload.apply}
            </button>
          )}
        </>
      }
    >
      <div className="stack">
        <ImportProblem problem={d.problem} />
        {failed && d.problem?.code === 'upload-token' && <button type="button" className="btn btn-tonal" onClick={previewAgain}>{m.yamlFiles.check}</button>}
        <ul className="file-names compact" aria-label={m.upload.files}>
          {p.files.map((name) => (
            <li key={name}>
              <Icon name="description" />
              <span className="file-name">{name}</span>
            </li>
          ))}
        </ul>
        <p className="text-strong">{m.upload.stats(p.stats)}</p>
        <p>{replacing ? m.upload.modeReplace : p.mode === 'lines' ? copy.partial : m.upload.modeModify}</p>
        {confirmBoth && p.replace && (
          <>
            <ReplaceWarning lines={p.replace.lines} steps={p.replace.steps} files={p.replace.files} />
            <label className="check-row confirm-row">
              <input type="checkbox" checked={understood} disabled={busy} onChange={(e) => setUnderstood(e.target.checked)} data-autofocus />
              <span>{m.upload.confirm1}</span>
            </label>
          </>
        )}
        <h3 className="sub-title">{m.upload.preview}</h3>
        {counts.length > 0 && (
          <div className="chip-row">
            {counts.map(([k, n]) => (
              <span key={k} className="tag">
                <Icon name={CHANGE_ICON[k].icon} className={CHANGE_ICON[k].tone} />
                {m.upload.kinds[k]}: {m.common.count({ n })}
              </span>
            ))}
          </div>
        )}
        <ul className="change-list scroll-area" aria-label={m.upload.preview}>
          {s.items.map((it, i) => (
            <li key={i}>
              <Icon name={CHANGE_ICON[it.kind].icon} className={CHANGE_ICON[it.kind].tone} />
              <span>{m.changes[it.code](it.params)}</span>
            </li>
          ))}
        </ul>
        {p.detailCount > 0 && <DetailedChanges token={p.token} count={p.detailCount} onExpired={previewAgain} />}
        {p.removedLines > 0 && <label className="check-row confirm-row">
          <input type="checkbox" checked={removeConfirmed} disabled={busy} onChange={(event) => setRemoveConfirmed(event.target.checked)} />
          <span>{copy.removeLines}</span>
        </label>}
        {p.filesLost > 0 && (
          <p className="callout callout-error">
            <Icon name="attachFile" />
            {m.upload.filesLost({ n: p.filesLost })}
          </p>
        )}
        {s.lostProgress > 0 && (
          <p className="callout callout-warn">
            <Icon name="warning" />
            {m.upload.lostProgress({ n: s.lostProgress })}
          </p>
        )}
        {warnings.length > 0 && (
          <details className="details">
            <summary>
              {m.upload.warnings} ({m.common.count({ n: warnings.length })})
            </summary>
            <IssueList issues={warnings} max={SHOWN_WARNINGS} onShow={() => undefined} />
          </details>
        )}
        <p className="note">{m.upload.makesBackup}</p>
      </div>
    </Modal>
  );
}

/** For the entries of an empty plan: a new plan needs no route (nothing to lose) */
export function newPlanRoute(): PlanRoute {
  return planHasContent() ? 'modify' : 'replace';
}
