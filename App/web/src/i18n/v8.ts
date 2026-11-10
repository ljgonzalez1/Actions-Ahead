import type { LinePriority } from '@plan/config';
import { v8Messages, type Messages } from '@plan/i18n';

export const eventLabels = (locale: string) => v8Messages(locale).events;

export function priorityLabel(messages: Messages, locale: string, level: LinePriority | ''): string {
  const words = v8Messages(locale).priority;
  if (!level) return words.inherit;
  if (level === 'very_high' || level === 'low') return words[level];
  return messages.priority.names[level];
}
