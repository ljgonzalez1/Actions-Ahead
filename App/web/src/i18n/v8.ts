import type { LinePriority } from '@plan/config';
import type { Messages } from '@plan/i18n';
import type { EventStatus } from '@plan/core';

/** Status labels come from the loaded locale, not a separate language fallback. */
export function eventLabels(messages: Messages): Record<EventStatus, string> {
  return messages.status.events;
}

export function priorityLabel(messages: Messages, _locale: string, level: LinePriority | ''): string {
  if (!level) return messages.priority.choices.inherit;
  if (level === 'very_high' || level === 'low') return messages.priority.choices[level];
  return messages.priority.names[level];
}
