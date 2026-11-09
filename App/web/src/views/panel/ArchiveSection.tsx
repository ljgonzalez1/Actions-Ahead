import type { CompiledPlan, Evaluation } from '@plan/core';
import { useState } from 'react';
import { setArchived, setCancelled } from '../../app/edits.ts';
import { useStore } from '../../app/store.ts';
import { openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { Icon } from '../ui/Icon.tsx';

/** «Archive» section: the archived lines (they can come back to the diagram, or be deleted) */
export function ArchiveSection({ plan, ev }: { plan: CompiledPlan; ev: Evaluation }) {
  const { m } = useI18n();
  const busy = useStore((s) => s.busy);
  const [open, setOpen] = useState<string | null>(null);
  const archived = plan.lanes.filter((l) => !l.synthetic && l.archived);

  if (!archived.length)
    return (
      <div className="empty-state">
        <Icon name="archive" size="3rem" />
        <p>{m.panels.noArchived}</p>
      </div>
    );

  return (
    <ul className="stack pb-6">
      {archived.map((l) => {
        const le = ev.lanes[l.id];
        const steps = plan.topo.filter((id) => plan.nodes[id]?.lane === l.id && plan.nodes[id]?.kind !== 'note');
        const done = steps.filter((id) => ev.nodes[id]?.done).length;
        return (
          <li key={l.uid} className="card" style={cssVars({ lc: laneVar(l.id) })}>
            <div className="lane-group-head">
              <span className="line-badge">{l.id.slice(0, 6)}</span>
              <h3>{l.name}</h3>
              {le && <span className={`tag tag-${le.status}`}>{m.lineStatus[le.status]}</span>}
            </div>
            <p className="muted small">{m.topbar.progress({ done, total: steps.length })}</p>
            <div className="chip-row mt-2">
              <button type="button" className="btn btn-tonal btn-sm" disabled={!!busy[l.uid]} onClick={() => void setArchived(l.uid, false)}>
                <Icon name="unarchive" />
                {m.panels.restore}
              </button>
              {l.cancelled && (
                <button type="button" className="btn btn-outlined btn-sm" disabled={!!busy[l.uid]} onClick={() => void setCancelled(l.uid, false)}>
                  <Icon name="refresh" />
                  {m.diagram.uncancelLine}
                </button>
              )}
              <button type="button" className="btn btn-text btn-sm text-error" disabled={!!busy[l.uid]} onClick={() => openDialog({ kind: 'deleteLine', uid: l.uid })}>
                <Icon name="del" />
                {m.common.delete}
              </button>
              <button type="button" className="btn btn-text btn-sm" aria-expanded={open === l.uid} onClick={() => setOpen(open === l.uid ? null : l.uid)}>
                {open === l.uid ? m.common.hide : m.common.show}
              </button>
            </div>
            {open === l.uid && (
              <ul className="archive-steps">
                {steps.map((id) => {
                  const n = plan.nodes[id];
                  const ne = ev.nodes[id];
                  if (!n || !ne) return null;
                  return (
                    <li key={n.uid}>
                      <Icon name={ne.done ? 'checkCircle' : 'radio'} className={ne.done ? 'text-lane' : 'text-muted'} />
                      <span className="flex-1">{n.title}</span>
                      <span className="muted small">{m.status[ne.status]}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
