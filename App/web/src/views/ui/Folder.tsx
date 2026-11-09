import { useId, type ReactNode } from 'react';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from './Icon.tsx';

interface Props {
  title: string;
  icon: IconName;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  /** Short text next to the title (a count, a state) */
  aside?: ReactNode;
}

/**
 * An expandable «folder» of settings. The content keeps its place in the page and only its
 * height animates (a grid row from 0fr to 1fr: smooth, without measuring anything).
 */
export function Folder({ title, icon, open, onToggle, children, aside }: Props) {
  const id = useId();
  return (
    <section className={`folder ${open ? 'folder-open' : ''}`}>
      <h3 className="folder-title">
        <button type="button" className="folder-head" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <span className="folder-icon" aria-hidden="true">
            <Icon name={open ? 'folderOpen' : 'folder'} />
          </span>
          <span className="folder-glyph" aria-hidden="true">
            <Icon name={icon} />
          </span>
          <span className="folder-name">{title}</span>
          {aside && <span className="folder-aside">{aside}</span>}
          <Icon name="expandMore" className="folder-chevron" />
        </button>
      </h3>
      <div id={id} className="folder-body" role="region" aria-label={title}>
        <div className="folder-inner" inert={!open}>
          {children}
        </div>
      </div>
    </section>
  );
}
