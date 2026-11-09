import type { Messages } from '@plan/i18n';

/**
 * Name of an entry of the activity log («login», «plan-upload», «step-checked»…) in the current
 * language. Unknown actions (written by a newer server) are shown as they are.
 */
export function activityLabel(m: Messages, action: string): string {
  const known: Readonly<Record<string, string>> = m.activity.actions;
  if (known[action]) return known[action];
  if (action.startsWith('step-')) return m.activity.step;
  return action;
}
