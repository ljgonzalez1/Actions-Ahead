import { groupPath } from '@plan/core';
import { useStore } from '../../app/store.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { useI18n } from '../../i18n/index.ts';

/** Lightweight hierarchy breadcrumb reused by calendar, Kanban and mobile board.
 * A group is a location, never a dependency; opening a step reveals collapsed ancestors. */
export function GroupPathBadge({ uid }: { uid: string }) {
  const { locale } = useI18n();
  const doc = useStore((s) => s.data?.document);
  if (!doc) return null;
  const path = groupPath(doc, uid);
  return path.length ? <span className="group-path-badge" title={path.map((g) => g.name).join(' › ')} aria-label={`${groupLabels(locale).path}: ${path.map((g) => g.name).join(' › ')}`}>
    {path.map((g) => g.name).join(' › ')}
  </span> : null;
}
