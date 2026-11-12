import { useId, useMemo, useState } from 'react';
import { appAddress, GUIDE_IDS, GUIDE_PICTURES, GUIDES_WITH_COPY, guessInstallGuide, type GuideId } from '../../../app/installGuide.ts';
import { install, installer } from '../../../app/pwa.ts';
import { useStore } from '../../../app/store.ts';
import { closeDialog, showSnack } from '../../../app/ui.ts';
import { useI18n } from '../../../i18n/index.ts';
import { copyText } from '../../../lib/files.ts';
import { Icon } from '../../ui/Icon.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { GuideIcon } from './GuideIcon.tsx';

/**
 * The install guide (AP2_PWA_GUIA_NAVEGADORES, AP2_PWA_GUIA_APPLE), shown when the browser's own
 * window cannot be opened: the steps of the browser detected, with the picture of each control and
 * its name in words; a picker when the detection is not sure (or to correct it); the address to
 * copy and open in Safari or another browser when this one cannot install. If an install event
 * arrives meanwhile, «Install now» opens the browser's window in the same tap.
 */
export function InstallDialog({ reason }: { reason?: 'installed' | 'unavailable' | 'error' }) {
  const { m } = useI18n();
  const t = m.areas.flows.install;
  const id = useId();
  const guess = useMemo(() => guessInstallGuide(navigator.userAgent, navigator.maxTouchPoints ?? 0), []);
  const [guide, setGuide] = useState<GuideId>(guess.guide);
  // Re-rendered when an install event arrives (the store mirrors it)
  const promptReady = useStore((s) => s.installPrompt);
  const installed = reason === 'installed' || installer.state === 'installed';
  const g = t.guides[guide];
  const address = appAddress(location, import.meta.env.BASE_URL || '/');
  const copy = async () => showSnack((await copyText(address)) ? t.copied : m.common.unknownError, undefined, 'neutral');
  return (
    <Modal
      title={t.title}
      icon="install"
      size="md"
      fullOnPhone
      onClose={closeDialog}
      actions={
        <>
          {promptReady && !installed && (
            <button type="button" className="btn btn-filled" onClick={() => install()}>
              <Icon name="install" />
              {t.installNow}
            </button>
          )}
          <button type="button" className={`btn ${promptReady && !installed ? 'btn-text' : 'btn-filled'}`} onClick={closeDialog} data-autofocus>
            {m.common.done}
          </button>
        </>
      }
    >
      {installed ? (
        <p className="callout callout-ok" role="status">
          <Icon name="checkCircle" />
          <span>{t.installedHere}</span>
        </p>
      ) : (
        <div className="stack install-guide">
          <p className={reason === 'error' ? 'callout callout-warn' : 'note'} role={reason === 'error' ? 'alert' : undefined}>
            {reason === 'error' && <Icon name="warning" />}
            <span>{reason === 'error' ? t.error : t.unavailable}</span>
          </p>
          <div className="field">
            <label htmlFor={`${id}-browser`} className="field-label">
              {guess.sure ? t.browserDetected : t.browserPick}
            </label>
            <div className="field-box field-select">
              <select id={`${id}-browser`} value={guide} onChange={(e) => setGuide(e.target.value as GuideId)}>
                {GUIDE_IDS.map((gid) => (
                  <option key={gid} value={gid}>
                    {t.guides[gid].name}
                  </option>
                ))}
              </select>
              <Icon name="expandMore" className="field-chevron" />
            </div>
            {!guess.sure && <p className="field-hint">{t.notSure}</p>}
          </div>
          <ol className="guide-steps" aria-label={t.stepsLabel({ name: g.name })}>
            {g.steps.map((step, i) => (
              <li key={i} className="guide-step">
                <span className="guide-step-n" aria-hidden="true">
                  {i + 1}
                </span>
                <GuideIcon name={GUIDE_PICTURES[guide][i] ?? 'info'} />
                <span className="guide-step-text">{step}</span>
              </li>
            ))}
          </ol>
          {GUIDES_WITH_COPY.has(guide) && (
            <div className="stack-xs">
              <p className="share-link small">{address}</p>
              <button type="button" className="btn btn-tonal self-start" onClick={() => void copy()}>
                <Icon name="contentCopy" />
                {t.copyAddress}
              </button>
            </div>
          )}
          <p className="note">{t.shortcutNote}</p>
        </div>
      )}
    </Modal>
  );
}
