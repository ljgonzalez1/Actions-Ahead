import { TIMERS } from '@plan/config';
import { countdown, formatCountdown, stepTimers, type Countdown, type NodeEval } from '@plan/core';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from './Icon.tsx';

/** «D:HH:MM» (or only the days when it is far away) */
export const countdownLabel = (c: Countdown): string => (c.days > TIMERS.maxDaysDetailed ? `${c.days}d` : formatCountdown(c));

export const countdownText = (target: Date, now: Date): string => countdownLabel(countdown(target, now));

/**
 * The two countdowns of a step: until it starts and until it ends (D:HH:MM). Once a moment passed
 * it shows how long ago it was. «now» comes from the clock of the store (every minute).
 */
export function StepTimers({ ne, now, compact = false }: { ne: NodeEval; now: Date; compact?: boolean }) {
  const { m, fmt } = useI18n();
  const { start, end } = stepTimers(ne);
  if (ne.done || (!start && !end)) return null;
  const row = (kind: 'start' | 'end', at: Date) => {
    const c = countdown(at, now);
    const text = countdownText(at, now);
    const label = c.past ? (kind === 'start' ? m.timers.started : m.timers.ended) : kind === 'start' ? m.timers.startsIn : m.timers.endsIn;
    return (
      <div key={kind} className={`timer timer-${kind} ${c.past ? 'timer-past' : ''} ${!c.past && c.days === 0 ? 'timer-soon' : ''}`} title={fmt.dateTime(at)}>
        <Icon name={kind === 'start' ? 'hourglass' : 'timer'} />
        <span className="timer-label">{label}</span>
        <span className="timer-value" aria-label={m.timers.aria({ d: c.days, h: c.hours, m: c.minutes })}>
          {text}
        </span>
      </div>
    );
  };
  // Without an end of its own, the end is the end of its day: only one timer then
  const showEnd = end && (!start || end.getTime() !== start.getTime());
  return (
    <div className={`timers ${compact ? 'timers-compact' : ''}`}>
      {start && row('start', start)}
      {showEnd && end && row('end', end)}
    </div>
  );
}
