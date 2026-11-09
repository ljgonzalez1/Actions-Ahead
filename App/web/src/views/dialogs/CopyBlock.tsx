import { useState } from 'react';
import { showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from '../ui/Icon.tsx';

/** A block of text that can be shown and copied (technical details, text for an assistant) */
export function CopyBlock({ label, text, icon, copiedMessage }: { label: string; text: string; icon: IconName; copiedMessage?: string }) {
  const { m } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="copy-block">
      <div className="copy-head">
        <button type="button" className="copy-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Icon name={icon} />
          <span className="flex-1">{label}</span>
          <Icon name={open ? 'expandLess' : 'expandMore'} />
        </button>
        <button type="button" className="btn btn-text btn-sm" onClick={async () => showSnack((await copyText(text)) ? (copiedMessage ?? m.common.copied) : m.common.unknownError)}>
          <Icon name="contentCopy" />
          {m.common.copy}
        </button>
      </div>
      {open && <pre className="pre">{text}</pre>}
    </div>
  );
}
