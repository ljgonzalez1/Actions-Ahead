import type { EventCategory } from '@plan/config';
import type { CompiledPlan, Evaluation } from '@plan/core';
import { navigateToKey } from '../../app/navigate.ts';
import { useI18n } from '../../i18n/index.ts';
import { CATEGORY_ICON, categoryClass, describeBlock, describeBlocking } from '../../lib/categories.ts';
import { short } from '../../lib/format.ts';
import { Icon } from './Icon.tsx';

/** The category of an event (core's classification) as a small labelled chip: the same in every view */
export function CategoryChip({ category, className = '' }: { category: EventCategory; className?: string }) {
  const { m } = useI18n();
  return (
    <span className={`cat-chip ${categoryClass(category)} ${className}`}>
      <Icon name={CATEGORY_ICON[category]} />
      {m.areas.core.categories[category]}
    </span>
  );
}

/** A coloured dot of a category (filters, legend), with no text of its own */
export function CategorySwatch({ category }: { category: EventCategory }) {
  return <span className={`cat-swatch ${categoryClass(category)}`} aria-hidden="true" />;
}

const SHOWN = 3;

/**
 * REQ_BLOCKING_UI (views part): what holds a step and what a blocking event holds, told apart (a
 * blocking event, an occupied XOR group, a manual block, a condition, pending requirements, a
 * discarded option, a «not before»), with how long when it is known, what would still be missing
 * afterwards, and a link to the step that controls it. Nothing when the step is free.
 */
export function BlockNote({ plan, ev, id, compact = false }: { plan: CompiledPlan; ev: Evaluation; id: string; compact?: boolean }) {
  const { m, fmt } = useI18n();
  const b = m.areas.views.block;
  const info = describeBlock(plan, ev, id);
  const holding = describeBlocking(plan, ev, id);
  if (!info && !holding) return null;
  const title = (k: string) => plan.nodes[k]?.title ?? k;
  const listOf = (items: readonly string[]) => (items.length > SHOWN ? b.andMore({ list: items.slice(0, SHOWN).join(', '), more: items.length - SHOWN }) : fmt.list(items));
  const names = (ids: readonly string[]) => listOf(ids.map(title));
  const until = info?.until ? short({ date: info.until, dateOnly: false }) : null;
  let text = '';
  if (info) {
    switch (info.kind) {
      case 'event':
        text = until ? b.eventUntil({ events: names(info.controllers), until }) : b.event({ events: names(info.controllers) });
        if (info.reason) text += ` · ${info.reason}`;
        break;
      case 'exclusive':
        text = info.controllers.length ? (until ? b.exclusiveUntil({ step: names(info.controllers), until }) : b.exclusive({ step: names(info.controllers) })) : b.exclusiveFree;
        break;
      case 'manual':
        text = info.reason ? b.manualWhy({ reason: info.reason }) : b.manual;
        break;
      case 'condition':
        text = b.condition;
        break;
      case 'requirements':
        text = b.requirements({ steps: names(info.remaining) });
        break;
      case 'discarded':
        text = b.discarded;
        break;
      case 'not-before':
        text = b.notBefore({ date: until ?? '' });
        break;
    }
  }
  const after = info && info.kind !== 'requirements' && info.remaining.length ? b.remaining({ steps: names(info.remaining) }) : '';
  return (
    <span className={`block-note block-${info?.kind ?? 'holding'} ${compact ? 'block-note-compact' : ''}`}>
      {info && (
        <span className="block-note-line">
          <Icon name={info.kind === 'event' || info.kind === 'exclusive' ? 'block' : info.kind === 'requirements' ? 'lock' : info.kind === 'not-before' ? 'schedule' : info.kind === 'discarded' ? 'route' : 'error'} />
          <span>{text}</span>
        </span>
      )}
      {after && <span className="block-note-line block-note-after">{after}</span>}
      {holding && (
        <span className="block-note-line block-note-holding">
          <Icon name="block" />
          <span>{holding.until ? b.holdingUntil({ what: listOf([...holding.lines, ...holding.steps]), until: short({ date: holding.until, dateOnly: false }) }) : b.holding({ what: listOf([...holding.lines, ...holding.steps]) })}</span>
        </span>
      )}
      {!compact && info && info.controllers.length > 0 && (
        <span className="block-note-links">
          {info.controllers.slice(0, SHOWN).map((k) => (
            <button
              key={k}
              type="button"
              className="link-btn"
              onClick={(e) => {
                e.stopPropagation();
                navigateToKey(k);
              }}
            >
              {b.goTo({ title: title(k) })}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
