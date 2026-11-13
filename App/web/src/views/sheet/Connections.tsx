import { navigationMessages } from '@plan/i18n';
import type { CompiledPlan, PlanNode } from '@plan/core';
import { useMemo, useState } from 'react';
import { directNeighbours, foldSearch, indexNodeLocations, nodeLocationLabel } from '../../app/nodeIndex.ts';
import { getState, useStore } from '../../app/store.ts';
import { openNode, openNodeByUid, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';

export function Connections({ plan, node }: { plan: CompiledPlan; node: PlanNode }) {
  const { m, locale } = useI18n();
  const labels = navigationMessages(locale);
  const share = useStore((state) => state.share);
  const tabs = useStore((state) => state.tabs);
  const lineTabs = useStore((state) => state.lineTabs);
  const locations = useMemo(() => indexNodeLocations(plan, { tabs, lineTabs }), [plan, tabs, lineTabs]);
  const [query, setQuery] = useState('');
  const { requirements, successors } = directNeighbours(plan, node.id, share?.hiddenLine);
  const term = foldSearch(query.trim());
  const groups = [
    { label: m.sheet.requirements, nodes: requirements },
    { label: labels.successors, nodes: successors },
  ];

  return <section className="sheet-section" aria-label={labels.connections}>
    {!share && <button type="button" className="btn btn-text btn-sm" onClick={async () => {
      const state = getState();
      if (state.share || state.session?.role !== 'user' || state.data?.plan.uid !== plan.uid || !state.data.plan.uidToId[node.uid]) return;
      const url = new URL('/', location.href);
      url.search = new URLSearchParams({ step: node.uid, plan: plan.uid, account: state.session.uid }).toString();
      const copied = await copyText(url.href);
      showSnack(copied ? m.common.copied : m.common.unknownError);
    }}><Icon name="link" /> {labels.copyStepLink}</button>}
    {(requirements.length > 0 || successors.length > 0) && <details className="stack-sm">
      <summary className="sheet-section-title">{labels.connections}</summary>
      <TextField label={labels.filterNeighbours} type="search" value={query} onChange={setQuery} maxLength={120} />
      {groups.map(({ label, nodes }) => nodes.length > 0 && <div key={label} className="stack-sm">
        <h4>{label}</h4>
        {nodes.map((candidate) => {
          const context = nodeLocationLabel(candidate, locations);
          if (term && !foldSearch(`${candidate.title} ${candidate.id} ${context}`).includes(term)) return null;
          return <button key={candidate.uid} type="button" className="btn btn-text text-left" onClick={() => {
            if (share) openNode(candidate.id, { zoom: true });
            else openNodeByUid(candidate.uid);
          }}><span>{candidate.title}{context && <small className="muted block">{context}</small>}</span></button>;
        })}
      </div>)}
    </details>}
  </section>;
}
