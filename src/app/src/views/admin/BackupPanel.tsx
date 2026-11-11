import type { BackupIncident, BackupRestorePreview, BackupStatus, BackupTask } from '@plan/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { availableActions, backupApi, healthTone, missingObjectsFailure, pollDelayMs, restoreRequest, targetConfirmed, type BackupAction } from '../../app/backup.ts';
import { changeFailed, confirmAction, errorText, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

/**
 * The PostgreSQL backup (AP2_BACKUP_SYNC, AP2_BACKUP_RESTAURAR, AP2_BACKUP_RECLONAR,
 * AP2_BACKUP_ALERTAS, AP2_BACKUP_TOGGLE): its state at a glance, the last good copy and what is
 * waiting, a stalled batch with what to do, the running task with its progress, and the actions.
 * Deleting or recreating the backup tables asks for the name of the backup database; a restore
 * shows the point and what is lost and asks for an explicit confirmation. If the state cannot be
 * read, the rest of the administration keeps working and the panel offers to try again.
 */

const HEALTH_ICON: Record<BackupStatus['health'], IconName> = {
  unavailable: 'cloudOff',
  disabled: 'pause',
  rebuilding: 'refresh',
  'up-to-date': 'checkCircle',
  pending: 'schedule',
  blocked: 'warning',
  recovered: 'checkCircle',
};

type DialogState = { kind: 'target'; action: 'enable' | 'reclone' } | { kind: 'restore'; preview: BackupRestorePreview } | null;

function useBackupStatus() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  const load = useCallback(async (): Promise<BackupStatus | null> => {
    try {
      const s = await backupApi.status();
      if (!alive.current) return s;
      setStatus(s);
      setFailed(false);
      return s;
    } catch {
      if (alive.current) setFailed(true);
      return null;
    }
  }, []);
  // Asks again often while something moves (a clone, a restore, changes waiting), rarely at rest
  useEffect(() => {
    alive.current = true;
    let last: BackupStatus | null = null;
    const loop = async () => {
      last = (await load()) ?? last;
      if (alive.current) timer.current = window.setTimeout(() => void loop(), pollDelayMs(last));
    };
    void loop();
    return () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [load]);
  return { status, failed, load, setStatus };
}

function TaskCard({ task }: { task: BackupTask }) {
  const { m, fmt } = useI18n();
  const b = m.v8.backup;
  const phase = task.progress?.phase && task.progress.phase in b.task.phase ? b.task.phase[task.progress.phase as keyof typeof b.task.phase] : null;
  const running = task.status === 'pending' || task.status === 'running';
  return (
    <div className={`callout ${task.status === 'failed' ? 'callout-error' : task.status === 'done' ? 'callout-ok' : 'callout-info'}`} role="status" aria-live="polite">
      {running ? <Busy /> : <Icon name={task.status === 'failed' ? 'error' : task.status === 'done' ? 'checkCircle' : 'info'} />}
      <div className="stack-tight min-w-0">
        <p className="text-strong">
          {b.task.kind[task.kind]} · {b.task.status[task.status]}
        </p>
        {running && phase && (
          <p>
            {phase}
            {task.progress?.table ? ` · ${task.progress.table}` : ''}
            {task.progress?.total ? ` · ${b.task.progress({ done: task.progress.done ?? 0, total: task.progress.total })}` : ''}
          </p>
        )}
        {task.status === 'done' && task.kind === 'restore' && task.result && (
          <p>{b.task.restored({ date: String((task.result['point'] as { at?: string } | undefined)?.at ?? task.finishedAt ?? task.requestedAt), n: Number(task.result['discardedTransactions'] ?? 0) })}</p>
        )}
        {task.status === 'done' && task.kind === 'restore' && Number(task.result?.['missingObjects'] ?? 0) > 0 && <p>{b.task.missingObjects({ n: Number(task.result?.['missingObjects'] ?? 0) })}</p>}
        {task.status === 'failed' && (
          <>
            <p>{task.kind === 'restore' ? b.task.failedRestore : b.task.failedClone}</p>
            {task.error && <p>{b.incident.code[task.error.code as keyof typeof b.incident.code] ?? b.incident.code.unknown}</p>}
            {task.error && <p className="small mono">{b.incident.diagnostic({ id: task.error.diagnosticId })}</p>}
          </>
        )}
        {task.finishedAt && <p className="small muted">{fmt.dateTime(task.finishedAt)}</p>}
      </div>
    </div>
  );
}

function IncidentCard({ incident }: { incident: BackupIncident }) {
  const { m } = useI18n();
  const b = m.v8.backup;
  const operation = incident.operation && incident.operation in b.operation ? b.operation[incident.operation as keyof typeof b.operation] : null;
  return (
    <div className={`callout ${incident.confirmed ? 'callout-error' : 'callout-warn'}`} role="alert">
      <Icon name="warning" />
      <div className="stack-tight min-w-0">
        <p className="text-strong">{b.incident.title}</p>
        <p>{b.incident.code[incident.code as keyof typeof b.incident.code] ?? b.incident.code.unknown}</p>
        <ul className="bullet-list small">
          <li>{b.incident.since({ date: incident.startedAt })}</li>
          {incident.lastSuccessAt && <li>{b.incident.lastSuccess({ date: incident.lastSuccessAt })}</li>}
          {incident.table && <li>{operation ? b.incident.where({ table: incident.table, operation }) : b.incident.table({ table: incident.table })}</li>}
          {incident.column && <li>{b.incident.column({ column: incident.column })}</li>}
          {incident.record && <li>{b.incident.record({ record: incident.record })}</li>}
          <li>{b.incident.attempts({ n: incident.attempts })}</li>
          <li className="mono">{b.incident.diagnostic({ id: incident.diagnosticId })}</li>
        </ul>
        <p>{b.incident.advice[incident.kind]}</p>
      </div>
    </div>
  );
}

/** Enable or reclone: the administrator types the name of the backup database */
function TargetDialog({ action, status, onClose, onDone }: { action: 'enable' | 'reclone'; status: BackupStatus; onClose: () => void; onDone: (s: BackupStatus) => void }) {
  const { m } = useI18n();
  const b = m.v8.backup;
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = targetConfirmed(typed, status.targetName);
  const run = async () => {
    if (!ok) {
      setError(b.nameMismatch);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = action === 'enable' ? await backupApi.enable(typed) : await backupApi.reclone(typed);
      onDone(r.status);
      showSnack(action === 'enable' ? b.done.enabled : b.done.recloning);
      onClose();
    } catch (e) {
      // The dialog stays open with what was typed
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={action === 'enable' ? b.enableTitle : b.recloneTitle}
      icon="refresh"
      tone="danger"
      onClose={onClose}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
            {b.actions.cancel}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void run()} disabled={busy || !ok}>
            {busy && <Busy />}
            {action === 'enable' ? b.actions.enable : b.actions.reclone}
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <p>{action === 'enable' ? b.enableText : b.recloneText}</p>
        {status.target && <p className="text-strong">{b.target({ name: status.target })}</p>}
        <TextField label={b.confirmName({ name: status.targetName ?? '' })} value={typed} onChange={setTyped} autoComplete="off" spellCheck={false} maxLength={63} error={error} autoFocus />
      </form>
    </Modal>
  );
}

/** Restore: the point, what is lost, and an explicit confirmation */
function RestoreDialog({ preview, status, onClose, onDone }: { preview: BackupRestorePreview; status: BackupStatus; onClose: () => void; onDone: (s: BackupStatus) => void }) {
  const { m } = useI18n();
  const b = m.v8.backup;
  const [ack, setAck] = useState(false);
  const offerMissing = missingObjectsFailure(status);
  const [allowMissing, setAllowMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await backupApi.restore(restoreRequest(preview, offerMissing && allowMissing));
      onDone(r.status);
      showSnack(b.done.restoring);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={b.restoreTitle}
      icon="history"
      tone="danger"
      onClose={onClose}
      locked={busy}
      size="md"
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={onClose} disabled={busy} data-autofocus>
            {b.actions.cancel}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void run()} disabled={busy || !ack || !preview.allowed}>
            {busy && <Busy />}
            {b.restoreConfirm}
          </button>
        </>
      }
    >
      <div className="stack">
        {preview.point.at && <p className="text-strong">{b.restorePoint({ date: preview.point.at })}</p>}
        <div className={`callout ${preview.lost.transactions > 0 ? 'callout-warn' : 'callout-info'}`} role="note">
          <Icon name={preview.lost.transactions > 0 ? 'warning' : 'info'} />
          <div className="stack-tight">
            <p>{b.restoreLoss({ n: preview.lost.transactions })}</p>
            {preview.lost.since && <p className="small">{b.restoreLossFrom({ date: preview.lost.since })}</p>}
          </div>
        </div>
        <p className="small">{b.restoreDuring}</p>
        {!preview.allowed && preview.reason && <p className="callout callout-info">{b.restoreBlocked[preview.reason as keyof typeof b.restoreBlocked] ?? b.restoreBlocked.busy}</p>}
        <label className="check-row confirm-row">
          <input type="checkbox" checked={ack} disabled={busy} onChange={(e) => setAck(e.target.checked)} />
          <span>{b.restoreAck}</span>
        </label>
        {offerMissing && (
          <label className="check-row">
            <input type="checkbox" checked={allowMissing} disabled={busy} onChange={(e) => setAllowMissing(e.target.checked)} />
            <span>{b.restoreAllowMissing}</span>
          </label>
        )}
        {error && (
          <p className="field-error" role="alert">
            <Icon name="error" />
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function BackupPanel() {
  const { m, fmt } = useI18n();
  const b = m.v8.backup;
  const { status, failed, load, setStatus } = useBackupStatus();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState<BackupAction | 'discard' | null>(null);

  const act = async (what: BackupAction | 'discard', fn: () => Promise<{ status: BackupStatus }>, done: string) => {
    setBusy(what);
    try {
      setStatus((await fn()).status);
      showSnack(done);
    } catch (e) {
      changeFailed(e, b.title);
      void load();
    } finally {
      setBusy(null);
    }
  };
  const openRestore = async () => {
    setBusy('restore');
    try {
      setDialog({ kind: 'restore', preview: await backupApi.preview() });
    } catch (e) {
      changeFailed(e, b.restoreTitle);
    } finally {
      setBusy(null);
    }
  };
  const onAction = (a: BackupAction) => {
    if (a === 'enable' || a === 'reclone') setDialog({ kind: 'target', action: a });
    else if (a === 'restore') void openRestore();
    else if (a === 'retry') void act('retry', backupApi.retry, b.done.retrying);
    else
      confirmAction({
        title: b.disableTitle,
        message: b.disableText,
        confirm: b.actions.disable,
        danger: true,
        onConfirm: () => act('disable', backupApi.disable, b.done.disabled),
      });
  };
  const discard = () =>
    confirmAction({
      title: b.discardTitle,
      message: b.discardText,
      confirm: b.actions.discard,
      danger: true,
      onConfirm: () => act('discard', backupApi.discardReturnPoint, b.done.discarded),
    });

  const ACTION_ICON: Record<BackupAction, IconName> = { enable: 'play', disable: 'pause', reclone: 'refresh', retry: 'refresh', restore: 'history' };
  const actions = status ? availableActions(status) : [];
  const recovered = status && !status.incident && status.lastIncident?.resolution === 'recovered' && status.health === 'recovered' ? status.lastIncident : null;

  return (
    <section className="admin-panel stack" aria-labelledby="admin-backup-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-backup-title" className="admin-panel-title">
            {b.title}
          </h2>
          <p className="muted small">{b.hint}</p>
        </div>
        <IconButton icon="refresh" label={m.common.reload} onClick={() => void load()} />
      </div>

      {failed && (
        <div className="callout callout-warn" role="alert">
          <Icon name="cloudOff" />
          <div className="stack-tight">
            <p>{b.loadFailed}</p>
            <div className="row-wrap">
              <button type="button" className="btn btn-tonal" onClick={() => void load()}>
                {b.reload}
              </button>
            </div>
          </div>
        </div>
      )}

      {!status && !failed && (
        <p className="admin-empty" role="status">
          <Busy /> {m.common.loading}
        </p>
      )}

      {status && !status.configured && (
        <div className="callout callout-info" role="note">
          <Icon name="info" />
          <p>{b.unavailable}</p>
        </div>
      )}

      {status?.configured && (
        <>
          <div className="card stack" aria-live="polite">
            <p className="row-wrap">
              <span className={`tag tag-status tag-${healthTone(status.health)}`}>
                <Icon name={HEALTH_ICON[status.health]} />
                {b.health[status.health]}
              </span>
              <span className="small">{b.healthHint[status.health]}</span>
            </p>
            <ul className="bullet-list small">
              {status.target && <li>{b.target({ name: status.target })}</li>}
              <li>{status.lastCopy.at && status.mode !== 'disabled' ? b.lastCopy({ date: status.lastCopy.at }) : b.noCopy}</li>
              {status.mode !== 'disabled' && (
                <li>
                  {status.pending.transactions > 0 ? b.pending({ n: status.pending.transactions }) : b.nothingPending}
                  {status.pending.oldestAt && status.pending.transactions > 0 ? ` · ${b.oldestPending({ date: status.pending.oldestAt })}` : ''}
                </li>
              )}
              <li>{b.timing({ n: Math.round(status.settings.debounceMs / 1000), h: status.settings.alertIntervalH })}</li>
            </ul>
            {!status.worker.alive && status.mode !== 'disabled' && (
              <p className="callout callout-warn" role="status">
                <Icon name="warning" />
                {b.workerDown}
              </p>
            )}
            {status.maintenance.active && (
              <p className="callout callout-warn" role="status">
                <Icon name="lock" />
                {b.maintenance}
              </p>
            )}
          </div>

          {status.incident && <IncidentCard incident={status.incident} />}
          {recovered?.resolvedAt && (
            <p className="callout callout-ok" role="status">
              <Icon name="checkCircle" />
              {b.incident.recovered({ date: recovered.resolvedAt })}
            </p>
          )}
          {status.task && <TaskCard task={status.task} />}

          {actions.length > 0 && (
            <div className="row-wrap">
              {actions.map((a) => (
                <button key={a} type="button" className={`btn ${a === 'restore' || a === 'disable' ? 'btn-tonal' : 'btn-filled'}`} onClick={() => onAction(a)} disabled={busy !== null}>
                  {busy === a ? <Busy /> : <Icon name={ACTION_ICON[a]} />}
                  {b.actions[a]}
                </button>
              ))}
            </div>
          )}
          {status.mode === 'available' && !status.restore.allowed && status.restore.reason && <p className="muted small">{b.restoreBlocked[status.restore.reason as keyof typeof b.restoreBlocked] ?? b.restoreBlocked.busy}</p>}

          {status.returnPoint.exists && (
            <div className="card stack">
              <p className="small">
                {b.returnPoint}
                {status.returnPoint.createdAt ? ` (${fmt.dateTime(status.returnPoint.createdAt)})` : ''}
              </p>
              <div className="row-wrap">
                <button type="button" className="btn btn-text" onClick={discard} disabled={busy !== null}>
                  {busy === 'discard' ? <Busy /> : <Icon name="del" />}
                  {b.actions.discard}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {dialog?.kind === 'target' && status && <TargetDialog action={dialog.action} status={status} onClose={() => setDialog(null)} onDone={setStatus} />}
      {dialog?.kind === 'restore' && status && <RestoreDialog preview={dialog.preview} status={status} onClose={() => setDialog(null)} onDone={setStatus} />}
    </section>
  );
}
