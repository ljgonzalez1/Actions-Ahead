import { useState } from 'react';
import { retryStart } from '../../app/session.ts';
import { useStore } from '../../app/store.ts';
import type { OfflineProblem } from '../../app/types.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';

/**
 * Nothing to show at start (REQ_OFFLINE_OPEN, REQ_OFFLINE_CONNECTION): it says why — no copy on
 * this device yet, the browser deleted it, it cannot be read, it is from a newer version, the
 * server cannot be reached, a network portal answers instead, access denied, or no answer in time
 * — and offers to try again. It never replaces a copy on the screen (session.ts decides).
 */
export function StartScreen({ problem }: { problem: OfflineProblem | null }) {
  const { m } = useI18n();
  const s = m.areas.offline.start;
  const checking = useStore((st) => st.conn === 'checking');
  const [busy, setBusy] = useState(false);
  const p = s[problem ?? 'unreachable'];
  const retry = async () => {
    setBusy(true);
    try {
      await retryStart();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="center-screen">
      <div className="empty-card" role="alert" aria-live="assertive">
        <Icon name={problem === 'denied' ? 'lock' : problem === 'captive' ? 'network' : problem === 'corrupt' || problem === 'evicted' || problem === 'incompatible' ? 'warning' : 'cloudOff'} size="2.5rem" className="text-error" />
        <h1>{p.title}</h1>
        <p>{p.body}</p>
        {problem !== 'denied' && (
          <button type="button" className="btn btn-filled" onClick={() => void retry()} disabled={busy || checking} data-autofocus>
            {busy || checking ? <Busy /> : <Icon name="refresh" />}
            {s.retry}
          </button>
        )}
      </div>
    </div>
  );
}
