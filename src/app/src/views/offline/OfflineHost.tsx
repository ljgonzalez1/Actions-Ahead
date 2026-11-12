import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { onQueueChange, queueEntries, discardEntries } from '../../app/offline/queue.ts';
import { reconcileQueue, resendAllOnCurrent, resendOnCurrent } from '../../app/offline/replay.ts';
import type { QueueEntry } from '../../app/offline/vault.ts';
import { planOf } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import { confirmAction, showOnDiagram, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Modal } from '../ui/Modal.tsx';
import { describeEntry, fieldOf, queueAsDraft, queueAsText, shortValue } from './pending.ts';
import './offline.css';

/**
 * Working without a connection, on the screen (AP2_OFFLINE_ABRIR, AP2_OFFLINE_COLA,
 * AP2_OFFLINE_CONFLICTO):
 *  · a small notice: «Sin conexión», how old the data is, how many changes wait on this device,
 *    and whether they are being sent, wait, need a decision or a review (tap: the list);
 *  · the list of the pending changes, in order, with the comparison of a conflict (before, the
 *    change, what the server has now, the reason) and what can be done: apply it on the current
 *    version, show the step, discard it (asked first), download or copy them as drafts. The rest of
 *    the app stays usable.
 */

const subscribe = (l: () => void): (() => void) => onQueueChange(l);
const useQueue = (): readonly QueueEntry[] => useSyncExternalStore(subscribe, queueEntries, queueEntries);

/** «6 h 12 min» (hours and minutes are written the same way in every language of the app) */
function duration(ms: number, num: (n: number) => string): string {
  const h = Math.floor(ms / 3_600_000);
  const min = Math.floor((ms % 3_600_000) / 60_000);
  return `${num(h)} h ${num(min)} min`;
}

/** «2 hours ago» from a time of the server, refreshed with the minute clock of the app */
function useAge(iso: string | null): string | null {
  const { fmt } = useI18n();
  const now = useStore((s) => s.nowMs);
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? fmt.relative(Math.min(0, at - now)) : null;
}

function OfflineNotice({ onOpen }: { onOpen: () => void }) {
  const { m } = useI18n();
  const o = m.areas.offline;
  const off = useStore((s) => s.offline);
  const conn = useStore((s) => s.conn);
  const signedIn = useStore((s) => s.session?.role === 'user');
  const age = useAge(off.copyAt);
  if (!signedIn) return null;
  const offline = conn === 'offline' || off.source === 'local';
  const queueText = off.refreshing
    ? o.banner.refreshing
    : off.queue === 'syncing'
      ? o.banner.syncing
      : off.queue === 'conflict'
        ? o.banner.conflict
        : off.queue === 'review'
          ? o.banner.review
          : off.queue === 'elsewhere'
            ? o.banner.elsewhere
            : off.pending && offline
              ? o.banner.waiting
              : null;
  if (!offline && !off.pending && off.storage !== 'memory') return null;
  const parts = [offline ? o.banner.offline : null, offline && age ? o.banner.saved({ age }) : null, off.pending ? o.banner.pending({ n: off.pending }) : null, queueText].filter((x): x is string => !!x);
  const tone = off.queue === 'conflict' || off.queue === 'review' ? 'offline-notice-attention' : offline ? 'offline-notice-off' : 'offline-notice-pending';
  return (
    <div className="offline-notice-slot">
      <button type="button" className={`offline-notice ${tone}`} onClick={onOpen} aria-label={`${parts.join(' · ')}. ${o.banner.open}`} aria-haspopup="dialog">
        <Icon name={offline ? 'cloudOff' : off.queue === 'syncing' ? 'refresh' : 'history'} size="0.95em" />
        <span className="offline-notice-text">{parts.join(' · ')}</span>
      </button>
      {off.storage === 'memory' && off.pending > 0 && (
        <p className="offline-notice-warn" role="alert">
          {o.banner.memoryOnly}
        </p>
      )}
    </div>
  );
}

function Diff({ e }: { e: QueueEntry }) {
  const { m } = useI18n();
  const p = m.areas.offline.panel;
  const c = e.conflict;
  const keys = [...new Set([...Object.keys(c?.local ?? {}), ...Object.keys(c?.base ?? {})])].filter((k) => !k.endsWith('.intent'));
  if (!c || !keys.length) return null;
  return (
    <table className="offline-diff">
      <thead>
        <tr>
          <th scope="col" />
          <th scope="col">{p.base}</th>
          <th scope="col">{p.local}</th>
          <th scope="col">{p.server}</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => (
          <tr key={k}>
            <th scope="row">{fieldOf(k)}</th>
            <td>{shortValue(c.base[k], p.empty_value)}</td>
            <td>{shortValue(c.local[k], p.empty_value)}</td>
            <td>{shortValue(c.server[k], p.empty_value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EntryRow({ e }: { e: QueueEntry }) {
  const { m, fmt } = useI18n();
  const o = m.areas.offline;
  const plan = useStore(planOf);
  const elapsed = useStore((s) => s.offline.reviewElapsedMs);
  const target = e.targets[0];
  const key = target ? plan?.uidToId[target] : undefined;
  const conflictReason = e.conflict ? ((o.panel.conflict as Record<string, string>)[e.conflict.code] ?? o.panel.conflict.unknown) : null;
  const review = e.review;
  const reviewReason = review ? (review === 'stale' ? o.panel.review.stale({ elapsed: elapsed !== null ? duration(elapsed, fmt.number) : '—' }) : o.panel.review[review]) : null;
  const resend = async () => {
    const r = await resendOnCurrent(e.opId);
    if (r === 'invalid') showSnack(o.panel.resendInvalid, undefined, 'warn');
  };
  const discard = () =>
    confirmAction({
      title: o.panel.discardTitle,
      message: o.panel.discardBody,
      confirm: o.panel.discard,
      danger: true,
      onConfirm: async () => {
        await discardEntries([e.opId]);
        void reconcileQueue();
      },
    });
  return (
    <li className={`offline-entry offline-entry-${e.status}`}>
      <div className="offline-entry-head">
        <span className={`offline-status offline-status-${e.status}`}>{o.panel.status[e.status]}</span>
        <span className="offline-entry-title">{describeEntry(e, plan, o)}</span>
      </div>
      <p className="offline-entry-meta">{o.panel.savedAt({ when: fmt.dateTime(e.createdAt) })}</p>
      {conflictReason && <p className="offline-entry-reason">{conflictReason}</p>}
      {reviewReason && <p className="offline-entry-reason">{reviewReason}</p>}
      {(e.status === 'conflict' || e.status === 'review') && <Diff e={e} />}
      {e.status !== 'sending' && (
        <div className="offline-entry-actions">
          {(e.status === 'conflict' || e.status === 'review') && (
            <button type="button" className="btn btn-tonal btn-sm" onClick={() => void resend()}>
              <Icon name="refresh" />
              {o.panel.resend}
            </button>
          )}
          {key && (
            <button type="button" className="btn btn-text btn-sm" onClick={() => showOnDiagram(key)}>
              <Icon name="myLocation" />
              {o.panel.open}
            </button>
          )}
          <button type="button" className="btn btn-text btn-sm text-error" onClick={discard}>
            <Icon name="del" />
            {o.panel.discard}
          </button>
        </div>
      )}
    </li>
  );
}

function PendingPanel({ onClose }: { onClose: () => void }) {
  const { m, fmt } = useI18n();
  const o = m.areas.offline;
  const entries = useQueue();
  const plan = useStore(planOf);
  const conn = useStore((s) => s.conn);
  const local = useStore((s) => s.offline.source === 'local');
  const blocked = entries.some((e) => e.status === 'conflict' || e.status === 'review');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(queueAsText(entries, plan, o, (iso) => fmt.dateTime(iso)));
      showSnack(o.panel.copied);
    } catch {
      showSnack(m.common.unknownError, undefined, 'error');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([queueAsDraft(entries)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `pending-changes.${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  const discardAll = () =>
    confirmAction({
      title: o.panel.discardAllTitle,
      message: o.panel.discardAllBody({ n: entries.length }),
      confirm: o.panel.discardAll,
      danger: true,
      onConfirm: () => discardEntries(entries.map((e) => e.opId)),
    });
  return (
    <Modal title={o.panel.title} icon="history" onClose={onClose} size="lg" fullOnPhone>
      <p className="offline-panel-intro">{o.panel.intro}</p>
      {entries.length === 0 ? (
        <p className="offline-panel-empty">{o.panel.empty}</p>
      ) : (
        <>
          <ol className="offline-entries">
            {entries.map((e) => (
              <EntryRow key={e.opId} e={e} />
            ))}
          </ol>
          <div className="offline-panel-actions">
            {blocked && entries.length > 1 && (
              <button type="button" className="btn btn-tonal" onClick={() => void resendAllOnCurrent()}>
                <Icon name="refresh" />
                {o.panel.resendAll}
              </button>
            )}
            {!blocked && conn !== 'offline' && !local && (
              <button type="button" className="btn btn-tonal" onClick={() => void reconcileQueue()}>
                <Icon name="upload" />
                {o.panel.sendNow}
              </button>
            )}
            <button type="button" className="btn btn-text" onClick={download}>
              <Icon name="download" />
              {o.panel.export}
            </button>
            <button type="button" className="btn btn-text" onClick={() => void copy()}>
              <Icon name="contentCopy" />
              {o.panel.copy}
            </button>
            <button type="button" className="btn btn-text text-error" onClick={discardAll}>
              <Icon name="del" />
              {o.panel.discardAll}
            </button>
          </div>
        </>
      )}
      <section className="offline-supported" aria-label={o.panel.supportedTitle}>
        <h3>{o.panel.supportedTitle}</h3>
        <p>
          <Icon name="checkCircle" /> {o.panel.supported}
        </p>
        <p>
          <Icon name="cloud" /> {o.panel.needsServer}
        </p>
      </section>
    </Modal>
  );
}

/** The notice, the list, and a short message when the queue stops for a decision */
export function OfflineHost() {
  const { m } = useI18n();
  const [open, setOpen] = useState(false);
  const queue = useStore((s) => s.offline.queue);
  const last = useRef(queue);
  useEffect(() => {
    if (queue === last.current) return;
    last.current = queue;
    // The first conflict or a review: told once, with the way to the list (the app stays usable)
    if (queue === 'conflict') showSnack(m.areas.offline.conflictNotice, { label: m.areas.offline.banner.open, run: () => setOpen(true) }, 'warn');
    else if (queue === 'review') showSnack(m.areas.offline.reviewNotice, { label: m.areas.offline.banner.open, run: () => setOpen(true) }, 'warn');
  }, [queue, m]);
  // Nothing of an account stays open once it signed out
  const signedIn = useStore((s) => s.session?.role === 'user');
  useEffect(() => {
    if (!signedIn) setOpen(false);
  }, [signedIn]);
  return (
    <>
      <OfflineNotice onOpen={() => setOpen(true)} />
      {open && getState().session && <PendingPanel onClose={() => setOpen(false)} />}
    </>
  );
}
