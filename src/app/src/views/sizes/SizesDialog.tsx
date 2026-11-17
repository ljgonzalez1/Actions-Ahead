import type { InterfaceKind } from '@plan/config';
import { useState } from 'react';
import { continueSetup, finishSizes } from '../../app/setup.ts';
import { useStore } from '../../app/store.ts';
import { closeDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { useCompact } from '../shell/useCompact.ts';
import { Icon } from '../ui/Icon.tsx';
import { Modal } from '../ui/Modal.tsx';
import { SizeSteps, sizeValue, type SizeKind } from '../ui/SizeSteps.tsx';
import { ScreenPreview } from './ScreenPreview.tsx';

/**
 * The sizes of the text and of the interface, for phones and for computers, each with a preview of
 * how it looks on a small iPhone SE with Safari and on a PC of 1366 × 720 (REQ_PREVIEWS_SCREEN).
 * Step 1 is the text (REQ_SIGNUP_TEXT), step 2 the interface (REQ_SIGNUP_UI). A new account sees it
 * right after choosing its language; Settings opens it again at any time (REQ_REOPEN_SELECTION).
 * What is chosen is always marked (REQ_SELECTION_CURRENT) and applies at once.
 */
export default function SizesDialog({ first }: { first: boolean }) {
  const { m } = useI18n();
  const prefs = useStore((s) => s.prefs);
  const here: InterfaceKind = useCompact() ? 'phone' : 'desktop';
  const kinds: InterfaceKind[] = here === 'phone' ? ['phone', 'desktop'] : ['desktop', 'phone'];
  const [step, setStep] = useState<SizeKind>('text');
  const s = m.sizes;
  const n = step === 'text' ? 1 : 2;

  // Leaving (done, or closed) ends this first step: what is chosen stays, defaults included
  const leave = () => {
    if (first) finishSizes();
    closeDialog();
    if (first) continueSetup();
  };

  return (
    <Modal
      title={s.title}
      icon="textSize"
      size="xl"
      fullOnPhone
      onClose={leave}
      className="sizes-dialog"
      header={
        <p className="sizes-step">
          <span className="chip chip-static chip-xs">{s.step({ n, total: 2 })}</span>
          <span className="text-strong">{step === 'text' ? s.stepText : s.stepUi}</span>
        </p>
      }
      actions={
        step === 'text' ? (
          <>
            {first && (
              <button type="button" className="btn btn-text" onClick={leave}>
                {s.skip}
              </button>
            )}
            <button type="button" className="btn btn-filled" onClick={() => setStep('ui')} data-autofocus>
              {m.common.next}
              <Icon name="chevronRight" />
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-text" onClick={() => setStep('text')}>
              <Icon name="chevronLeft" />
              {m.common.back}
            </button>
            <button type="button" className="btn btn-filled" onClick={leave} data-autofocus>
              <Icon name="check" />
              {m.common.done}
            </button>
          </>
        )
      }
    >
      <p className="note">{step === 'text' ? s.stepTextHint : s.stepUiHint}</p>
      <div className="sizes-grid">
        {kinds.map((kind) => (
          <section key={kind} className={`sizes-kind ${kind === here ? 'is-here' : ''}`} aria-label={kind === 'phone' ? s.phone : s.desktop}>
            <h3 className="sizes-kind-title">
              <Icon name={kind === 'phone' ? 'smartphone' : 'computer'} />
              <span className="flex-1">{kind === 'phone' ? s.phone : s.desktop}</span>
              {kind === here && <span className="chip chip-static chip-xs">{m.settings.textThisScreen}</span>}
            </h3>
            <SizeSteps what={step} kind={kind} />
            <ScreenPreview kind={kind} text={sizeValue(prefs, 'text', kind)} ui={sizeValue(prefs, 'ui', kind)} />
          </section>
        ))}
      </div>
      <p className="field-hint">{s.previewNote}</p>
    </Modal>
  );
}
