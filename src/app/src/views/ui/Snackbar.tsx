import { createPortal } from 'react-dom';
import { useStore } from '../../app/store.ts';
import { hideSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { IconButton } from './IconButton.tsx';

/** Short notice at the bottom, with an optional action (Undo) */
export function Snackbar() {
  const { m } = useI18n();
  const snack = useStore((s) => s.snack);
  if (!snack) return null;
  // Outside the app root: it stays usable while a dialog makes the rest of the page inert
  return createPortal(
    <div className={`snack-host ${document.querySelector('.bnav') ? 'snack-above-nav' : ''}`}>
      <div key={snack.id} role={snack.tone === 'error' ? 'alert' : 'status'} className={`snack ${snack.tone === 'error' ? 'snack-error' : ''}`}>
        <p className="snack-text">{snack.message}</p>
        {snack.action && (
          <button
            type="button"
            className="btn btn-text snack-action"
            onClick={() => {
              snack.action?.run();
              hideSnack();
            }}
          >
            {snack.action.label}
          </button>
        )}
        <IconButton icon="close" label={m.common.close} onClick={hideSnack} className="snack-close" />
      </div>
    </div>,
    document.body,
  );
}
