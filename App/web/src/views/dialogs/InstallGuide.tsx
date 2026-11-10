import { installMessages } from '@plan/i18n';
import { useState } from 'react';
import { INSTALL_GUIDES, installGuide, installMode, type InstallGuide as Guide } from '../../app/pwa.ts';
import { closeDialog, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import type { IconName } from '../../lib/icons.ts';
import { SelectField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Modal } from '../ui/Modal.tsx';

const labels: Record<Guide, string> = {
  'ios-safari': 'Safari · iPhone / iPad', 'ios-other': 'Chrome / Edge / Firefox · iPhone / iPad',
  'mac-safari': 'Safari · Mac', 'chrome-desktop': 'Chrome · PC / Mac', 'chrome-android': 'Chrome · Android',
  'edge-desktop': 'Edge · PC / Mac', 'edge-android': 'Edge · Android', 'firefox-android': 'Firefox · Android',
  'firefox-windows': 'Firefox · Windows', other: 'Web',
};

export function InstallGuide() {
  const { m, locale } = useI18n();
  const copy = installMessages(locale);
  const [guide, setGuide] = useState<Guide>(() => installGuide());
  const ios = guide === 'ios-safari' || guide === 'ios-other';
  const steps: Record<Guide, [IconName, string][]> = {
    'ios-safari': [['share', copy.share], ['install', copy.home], ['check', copy.webApp], ['checkCircle', copy.add]],
    'ios-other': [['share', copy.share], ['install', copy.home], ['check', copy.webApp], ['checkCircle', copy.add]],
    'mac-safari': [['share', copy.dock]], 'chrome-desktop': [['moreVert', copy.chromium]],
    'chrome-android': [['moreVert', copy.chromeAndroid]], 'edge-desktop': [['install', copy.edge]],
    'edge-android': [['moreVert', copy.edgeAndroid]], 'firefox-android': [['moreVert', copy.firefoxAndroid]],
    'firefox-windows': [['install', copy.firefoxWindows]], other: [['globe', copy.other]],
  };
  return <Modal title={m.install.title} icon="install" onClose={closeDialog}
    actions={<button type="button" className="btn btn-filled" onClick={closeDialog}>{m.common.done}</button>}>
    {installMode() === 'installed' ? <p>{m.install.installed}</p> : <div className="stack">
      <SelectField label={copy.browser} value={guide} onChange={setGuide}
        options={INSTALL_GUIDES.map((value) => ({ value, label: labels[value] }))} />
      <ol className="steps-list">{steps[guide].map(([icon, step]) => <li key={step}><Icon name={icon} />{step}</li>)}</ol>
      {guide === 'ios-safari' && <p className="note">{copy.editActions}</p>}
      {guide === 'ios-other' && <p className="note"><Icon name="globe" /> {copy.safari}</p>}
      {(ios || guide === 'other') && <button type="button" className="btn btn-tonal self-start" onClick={async () =>
        showSnack((await copyText(new URL('/', location.href).href)) ? m.install.addressCopied : m.common.unknownError)}>
        <Icon name="contentCopy" />{m.install.copyAddress}
      </button>}
    </div>}
  </Modal>;
}
