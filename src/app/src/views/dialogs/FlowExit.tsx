import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createExitGuard, type ExitGuard, type ExitTrigger } from '../../app/importer.ts';
import { registerBackHandler, useHoldLeave } from '../../app/leave.ts';
import { closeDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Modal } from '../ui/Modal.tsx';

/**
 * AP2_SUBIDA_SALIR for a dialog that creates or updates a plan: every way of closing it before
 * sending — the close button, «Cancel», Escape, a tap outside, «back» — asks the same question,
 * even when nothing was written or attached; one question per attempt; staying gives the focus back
 * to where it was and keeps everything; a completed import closes its own flow.
 */
export function useFlowExit(opts: { busy: boolean }) {
  const [asking, setAsking] = useState(false);
  const busyRef = useRef(opts.busy);
  busyRef.current = opts.busy;
  /** Where the focus was when the question opened (it goes back there when the person stays) */
  const lastFocus = useRef<HTMLElement | null>(null);
  const guard: ExitGuard = useMemo(() => createExitGuard({ close: closeDialog, onChange: (s) => setAsking(s.asking) }), []);
  // Closing or reloading the page warns too, and «back» reaches this dialog first (leave.ts)
  useHoldLeave(true, 'edit');
  const request = useCallback(
    (trigger: ExitTrigger) => {
      // While something is being sent the dialog stays (it cannot be left halfway)
      if (busyRef.current) return;
      if (!guard.state.asking) {
        const active = document.activeElement;
        lastFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
      }
      guard.request(trigger);
    },
    [guard],
  );
  useEffect(
    () =>
      registerBackHandler(() => {
        request('back');
        return true;
      }),
    [request],
  );
  const stay = useCallback(() => {
    guard.stay();
    const el = lastFocus.current;
    // After the question's own focus return, so the person continues where they were
    window.setTimeout(() => {
      if (el?.isConnected) el.focus({ preventScroll: true });
    }, 0);
  }, [guard]);
  /** The flow ended well: it closes without asking */
  const complete = useCallback(() => {
    guard.complete();
    closeDialog();
  }, [guard]);
  return { asking, request, stay, leave: guard.leave, complete };
}

/** «Leave without sending?», on top of the dialog: «Stay» has the focus (the safe answer) */
export function LeaveQuestion({ onStay, onLeave, draftKept }: { onStay: () => void; onLeave: () => void; draftKept: boolean }) {
  const { m } = useI18n();
  const t = m.areas.flows.leave;
  return (
    <Modal
      title={t.title}
      icon="warning"
      onClose={onStay}
      className="leave-question"
      actions={
        <>
          <button type="button" className="btn btn-filled" data-autofocus onClick={onStay}>
            <Icon name="arrowBack" />
            {t.stay}
          </button>
          <button type="button" className="btn btn-text text-error" onClick={onLeave}>
            {t.leave}
          </button>
        </>
      }
    >
      <p>{draftKept ? t.bodyDraft : t.body}</p>
    </Modal>
  );
}
