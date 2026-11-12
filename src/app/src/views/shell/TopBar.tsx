import { useState } from 'react';
import { evaluationOf } from '../../app/plan.ts';
import { softReload, updateSite } from '../../app/pwa.ts';
import { useStore } from '../../app/store.ts';
import { openDialog, openEditor } from '../../app/ui.ts';
import { checkNow } from '../../app/sync.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { openSearch } from '../search/searchState.ts';
import { LottieIcon } from '../ui/LottieIcon.tsx';
import { Menu } from '../ui/Menu.tsx';
import { addItems } from './menus.ts';
import { TabBar } from './TabBar.tsx';

/** Connection with the server: live, checking or without connection (tap: check for changes now) */
function ConnStatus() {
  const { m } = useI18n();
  const conn = useStore((s) => s.conn);
  const busy = useStore((s) => Object.keys(s.busy).length);
  const label = conn === 'offline' ? m.topbar.offline : busy ? m.topbar.saving : m.sync.live;
  return (
    <button type="button" className={`icon-btn conn conn-${conn} ${busy ? 'conn-busy' : ''}`} aria-label={`${label}. ${m.sync.checkNow}`} title={`${label} · ${m.sync.checkNow}`} onClick={() => void checkNow()}>
      <svg viewBox="0 0 24 24" className="conn-icon" aria-hidden="true">
        <circle className="conn-ring" cx="12" cy="12" r="9" />
        <circle className="conn-dot" cx="12" cy="12" r="4" />
      </svg>
    </button>
  );
}

/** Top bar: the plan, its tabs, add, connection, warnings and (phones) the menu */
/** The menu button of phones: bars that turn into a cross while the menu is open (frames of the «menu» animation) */
const MENU_OPEN = [0, 20] as const;
const MENU_CLOSE = [20, 40] as const;

export function TopBar({ compact, onMenu, menuOpen = false }: { compact: boolean; onMenu: () => void; menuOpen?: boolean }) {
  const { m } = useI18n();
  const title = useStore((s) => s.data?.definition.title ?? m.app.name);
  const subtitle = useStore((s) => s.data?.definition.subtitle ?? null);
  const progress = useStore((s) => evaluationOf(s)?.progress ?? null);
  const warnings = useStore((s) => (s.data?.issues ?? []).filter((i) => i.severity === 'warning').length);
  const updateReady = useStore((s) => s.updateReady);
  const [menu, setMenu] = useState<HTMLElement | null>(null);

  return (
    <header className="topbar-wrap">
      <div className="topbar glass-strong">
        {compact && (
          <button type="button" className="icon-btn" aria-label={m.nav.openMenu} title={m.nav.openMenu} aria-expanded={menuOpen} onClick={onMenu} data-menu="">
            <LottieIcon name="menu" icon="menu" segment={menuOpen ? MENU_OPEN : MENU_CLOSE} play={menuOpen} />
          </button>
        )}
        <button type="button" className="topbar-title" onClick={() => openEditor({ kind: 'plan' })} title={m.editor.plan} aria-label={`${title}. ${m.editor.plan}`}>
          <span className="topbar-name">{title}</span>
          <span className="topbar-sub">{subtitle ?? (progress ? m.topbar.progress(progress) : '')}</span>
        </button>
        {!compact && <TabBar />}
        <div className="topbar-actions">
          {!compact && (
            <button type="button" className="btn btn-filled topbar-add" aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget)}>
              <Icon name="add" />
              <span className="topbar-add-label">{m.nav.add}</span>
            </button>
          )}
          {/* v0.8.1 views (AP2_BUSCADOR_UI): the search of the plan (also Ctrl+Shift+F) */}
          <IconButton icon="search" label={m.areas.views.search.open} onClick={openSearch} />
          {updateReady && <IconButton icon="refresh" label={`${m.pwa.updateReady} ${m.pwa.updateNow}`} tone="tonal" onClick={() => void updateSite()} />}
          {compact && <IconButton icon="refresh" label={m.nav.reload} onClick={softReload} />}
          <ConnStatus />
          {warnings > 0 && <IconButton icon="warning" label={`${m.panels.warnings} (${warnings})`} badge={warnings} onClick={() => openDialog({ kind: 'issues' })} />}
        </div>
      </div>
      {compact && <TabBar />}
      {menu && <Menu anchor={menu} align="end" label={m.nav.add} items={addItems()} onClose={() => setMenu(null)} />}
    </header>
  );
}
