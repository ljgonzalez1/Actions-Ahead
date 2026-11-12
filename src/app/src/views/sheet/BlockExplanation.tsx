import type { BlockExplanation, CompiledPlan } from '@plan/core';
import { navigateToUid } from '../../app/navigate.ts';
import { useI18n } from '../../i18n/index.ts';
import { full } from '../../lib/format.ts';
import { Icon } from '../ui/Icon.tsx';

/**
 * AP2_EXPLICAR_BLOQUEOS: why a step cannot be done now and what to do, in order. The rule that
 * stops it, then the plan of `explainBlock` stage by stage: the actions of one stage can be done in
 * parallel, a later stage waits for the earlier ones, a stage that only needs time says so; every
 * step is a link (navigation by uid: its tab, its collapsed line, its groups). The alternatives
 * still open are listed; when nothing can make it possible, that is said instead of a plan.
 */
export function BlockExplanationView({ plan, explanation, compact = false, onNavigate }: { plan: CompiledPlan; explanation: BlockExplanation; compact?: boolean; onNavigate?: () => void }) {
  const { m } = useI18n();
  const x = m.areas.editor.explain;
  const core = m.areas.core;
  if (explanation.rule === null && !explanation.stages.length) return null;
  const go = (uid: string) => {
    onNavigate?.();
    navigateToUid(uid, { sheet: true });
  };
  const title = (key: string) => plan.nodes[key]?.title ?? key;
  return (
    <section className={`block-explain ${compact ? 'is-compact' : ''}`} aria-label={x.label}>
      {!compact && <h3 className="sheet-section-title">{x.label}</h3>}
      {explanation.rule && <p className="block-explain-rule">{x.rules[explanation.rule]({ title: title(explanation.target) })}</p>}
      {explanation.impossible ? (
        <p className="callout callout-error">
          <Icon name="dangerous" />
          {explanation.openAlternatives.length ? x.impossibleBut({ list: explanation.openAlternatives.join(' · ') }) : x.impossible}
        </p>
      ) : (
        <ol className="block-stages">
          {explanation.stages.map((st) => (
            <li key={st.index} className="block-stage">
              <p className="block-stage-head">
                <span className="block-stage-n" aria-hidden="true">
                  {st.index}
                </span>
                <span>{st.steps.length > 1 ? x.stageParallel({ n: st.index }) : st.waits ? x.stageWait({ n: st.index }) : x.stage({ n: st.index })}</span>
              </p>
              <ul className="block-stage-steps">
                {st.steps.map((s) => {
                  const target = s.node === explanation.target;
                  return (
                    <li key={s.node} className={target ? 'is-target' : ''}>
                      <button type="button" className="link-btn" onClick={() => go(s.uid)} disabled={!s.uid || target}>
                        {title(s.node)}
                      </button>
                      <span className="muted">
                        {' · '}
                        {core.resolutions[s.action]}
                        {s.alternatives.length > 0 && ` ${x.or} ${s.alternatives.map((a) => core.resolutions[a].toLocaleLowerCase()).join(` ${x.or} `)}`}
                      </span>
                      {s.reason !== 'pending' && s.reason !== 'locked' && <span className="block-cause">{core.causes[s.reason]}</span>}
                      {s.until && <span className="block-until">{x.until({ date: full({ date: s.until, dateOnly: false }) })}</span>}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {!explanation.impossible && explanation.openAlternatives.length > 1 && <p className="field-hint">{x.alternatives({ list: explanation.openAlternatives.join(' · ') })}</p>}
    </section>
  );
}
