import { useState } from 'react';
import { useStore } from '../../app/store.ts';
import type { View } from '../../app/types.ts';
import { closeSection, setView } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from '../ui/Icon.tsx';
import { Menu } from '../ui/Menu.tsx';
import { addItems } from './menus.ts';
import { VIEW_ICONS } from './Sidebar.tsx';

/**
 * Phones: the four views around the big «add» button in the middle (v0.8.3: the Kanban and the board by
 * line are two views of their own). The other sections, the next steps included, are in the menu.
 */
export function BottomNav() {
  const { m } = useI18n();
  const view = useStore((s) => s.device.view);
  const section = useStore((s) => s.section);
  const [add, setAdd] = useState<HTMLElement | null>(null);

  const item = (key: string, icon: IconName, label: string, selected: boolean, onClick: () => void, badge?: number) => (
    <li key={key}>
      <button type="button" className="bnav-item" aria-current={selected ? 'page' : undefined} onClick={onClick} data-section={key}>
        <span className="bnav-pill">
          <Icon name={icon} />
          {badge ? <span className="badge-count badge-small">{badge}</span> : null}
        </span>
        <span className="bnav-label">{label}</span>
      </button>
    </li>
  );
  const go = (v: View) => () => {
    closeSection();
    setView(v);
  };

  return (
    <nav className="bnav glass-strong" aria-label={m.nav.views}>
      <ul>
        {item('diagram', VIEW_ICONS.diagram, m.nav.diagram, view === 'diagram' && !section, go('diagram'))}
        {item('kanban', VIEW_ICONS.kanban, m.nav.kanban, view === 'kanban' && !section, go('kanban'))}
        <li>
          <button type="button" className="bnav-fab" aria-label={m.nav.add} aria-haspopup="menu" onClick={(e) => setAdd(e.currentTarget)}>
            <Icon name="add" />
          </button>
        </li>
        {item('board', VIEW_ICONS.board, m.nav.board, view === 'board' && !section, go('board'))}
        {item('calendar', VIEW_ICONS.calendar, m.nav.calendar, view === 'calendar' && !section, go('calendar'))}
      </ul>
      {add && <Menu anchor={add} label={m.nav.add} items={addItems()} onClose={() => setAdd(null)} />}
    </nav>
  );
}
