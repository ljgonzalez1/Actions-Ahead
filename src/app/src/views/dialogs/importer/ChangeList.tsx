import { YAML_IMPORT } from '@plan/config';
import type { ChangeItem, ChangeKind } from '@plan/core';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CHANGES_PAGE, flowsApi, type ManifestInfo, type ManifestItem } from '../../../app/flowsApi.ts';
import { buildChangeRows, CHANGE_KINDS, computeVirtualWindow, countChangesByKind, createPagedList, moveActiveRow, scrollToReveal, type ChangeRow } from '../../../app/importer.ts';
import { useI18n } from '../../../i18n/index.ts';
import type { IconName } from '../../../lib/icons.ts';
import { Icon } from '../../ui/Icon.tsx';

export const CHANGE_ICON: Record<ChangeKind, { icon: IconName; tone: string }> = {
  create: { icon: 'add', tone: 'text-done' },
  delete: { icon: 'remove', tone: 'text-error' },
  change: { icon: 'refresh', tone: 'text-primary' },
  connect: { icon: 'merge', tone: 'text-primary' },
  disconnect: { icon: 'callSplit', tone: 'text-warn' },
  state: { icon: 'checkCircle', tone: 'text-warn' },
  info: { icon: 'info', tone: 'text-muted' },
};

/** The counters by kind, over the total (AP2_CAMBIOS_EXTENDER); with `onToggle` they filter the whole list */
export function ChangeCounters({ items, active, onToggle }: { items: readonly ChangeItem[]; active?: ReadonlySet<ChangeKind> | null; onToggle?: (k: ChangeKind) => void }) {
  const { m } = useI18n();
  const counts = countChangesByKind(items);
  const kinds = CHANGE_KINDS.filter((k) => counts[k] > 0);
  if (!kinds.length) return null;
  return (
    <div className="chip-row change-counters" role={onToggle ? 'group' : undefined} aria-label={m.areas.flows.importer.countersLabel}>
      {kinds.map((k) =>
        onToggle ? (
          <button key={k} type="button" className="tag tag-toggle" aria-pressed={active?.has(k) ?? false} onClick={() => onToggle(k)}>
            <Icon name={CHANGE_ICON[k].icon} className={CHANGE_ICON[k].tone} />
            {m.upload.kinds[k]}: {m.common.count({ n: counts[k] })}
          </button>
        ) : (
          <span key={k} className="tag">
            <Icon name={CHANGE_ICON[k].icon} className={CHANGE_ICON[k].tone} />
            {m.upload.kinds[k]}: {m.common.count({ n: counts[k] })}
          </span>
        ),
      )}
    </div>
  );
}

function RowText({ row }: { row: ChangeRow }) {
  const { m } = useI18n();
  if (row.type === 'group')
    return (
      <>
        <Icon name="layers" className="text-muted" />
        <span className="change-group-label">{m.areas.flows.importer.groupHeading({ target: m.areas.flows.importer.targets[row.target], label: row.label, count: row.count })}</span>
      </>
    );
  return (
    <>
      <Icon name={CHANGE_ICON[row.item.kind].icon} className={CHANGE_ICON[row.item.kind].tone} />
      <span className="change-text">{m.changes[row.item.code](row.item.params)}</span>
    </>
  );
}

/** The first changes, in the dialog itself (compact) */
export function CompactChanges({ items }: { items: readonly ChangeItem[] }) {
  const { m } = useI18n();
  const rows = useMemo(
    () =>
      buildChangeRows(items)
        .filter((r) => r.type === 'item')
        .slice(0, YAML_IMPORT.compactChanges),
    [items],
  );
  if (!rows.length) return <p className="note">{m.changes.nothing({})}</p>;
  return (
    <ul className="change-list" aria-label={m.upload.preview}>
      {rows.map((r) => (
        <li key={r.key}>
          <RowText row={r} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Every change of a preview (AP2_CAMBIOS_EXTENDER): the total, counters by kind that also filter,
 * changes of the same element grouped, and a virtualised list where every row stays reachable by
 * scrolling and by keyboard (Home/End/PageUp/PageDown/arrows), with «first» and «last» buttons.
 * Only the rows in view are drawn, so thousands of changes cost the same as a few.
 */
export function ChangeList({ items, complete, rowPx = YAML_IMPORT.changeRowPx, initialViewportPx = 360 }: { items: readonly ChangeItem[]; complete: boolean; rowPx?: number; initialViewportPx?: number }) {
  const { m } = useI18n();
  const t = m.areas.flows.importer;
  const id = useId();
  const [kinds, setKinds] = useState<ReadonlySet<ChangeKind> | null>(null);
  const rows = useMemo(() => buildChangeRows(items, kinds), [items, kinds]);
  const box = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportPx, setViewportPx] = useState(initialViewportPx);
  const [active, setActive] = useState(0);
  const total = rows.length;
  const changes = rows.filter((r) => r.type === 'item').length;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setViewportPx(el.clientHeight || initialViewportPx);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [initialViewportPx]);

  // A filter that leaves fewer rows keeps the active one inside the list
  useEffect(() => {
    if (active > total - 1) setActive(Math.max(0, total - 1));
  }, [active, total]);

  const win = computeVirtualWindow({ scrollTop, viewportPx, rowPx, total });
  const reveal = (index: number) => {
    const el = box.current;
    if (!el) return;
    const top = scrollToReveal(index, { scrollTop: el.scrollTop, viewportPx: el.clientHeight || viewportPx, rowPx });
    if (top !== null) {
      el.scrollTop = top;
      setScrollTop(top);
    }
  };
  const go = (index: number) => {
    setActive(index);
    reveal(index);
  };
  const toggle = (k: ChangeKind) => {
    setKinds((cur) => {
      const next = new Set(cur ?? []);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next.size ? next : null;
    });
    setActive(0);
    if (box.current) box.current.scrollTop = 0;
    setScrollTop(0);
  };
  const pageRows = Math.max(1, Math.floor(viewportPx / rowPx) - 1);
  const optionId = (i: number) => `${id}-row-${i}`;

  return (
    <div className="change-all stack-sm">
      <div className="change-all-head">
        <p className="text-strong" aria-live="polite">
          {kinds ? t.shownOf({ n: changes, total: items.length }) : t.total({ n: items.length })}
        </p>
        <div className="chip-row">
          <button type="button" className="btn btn-text btn-sm" onClick={() => go(0)} disabled={!total}>
            <Icon name="arrowUp" />
            {t.first}
          </button>
          <button type="button" className="btn btn-text btn-sm" onClick={() => go(total - 1)} disabled={!total}>
            <Icon name="arrowDown" />
            {t.last}
          </button>
        </div>
      </div>
      <ChangeCounters items={items} active={kinds} onToggle={toggle} />
      {!complete && <p className="note">{t.partialList}</p>}
      <div
        ref={box}
        className="change-virtual scroll-area"
        role="listbox"
        tabIndex={0}
        aria-label={t.listLabel({ n: items.length })}
        aria-activedescendant={total ? optionId(active) : undefined}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          const next = moveActiveRow(e.key, active, total, pageRows);
          if (next === null) return;
          e.preventDefault();
          go(next);
        }}
      >
        <div style={{ height: win.totalPx, position: 'relative' }}>
          <ul style={{ transform: `translateY(${win.offsetPx}px)` }} className="change-virtual-rows">
            {rows.slice(win.start, win.end).map((r, i) => {
              const index = win.start + i;
              return (
                <li
                  key={r.key}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  aria-setsize={total}
                  aria-posinset={index + 1}
                  className={`change-row ${r.type === 'group' ? 'change-row-group' : ''} ${r.type === 'item' && r.grouped ? 'change-row-grouped' : ''} ${index === active ? 'is-active' : ''}`}
                  style={{ height: rowPx }}
                  title={r.type === 'item' ? m.changes[r.item.code](r.item.params) : undefined}
                  onClick={() => setActive(index)}
                >
                  <RowText row={r} />
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <p className="note">{t.keysHint}</p>
    </div>
  );
}

const MANIFEST_KIND: Record<ManifestItem['op'], ChangeKind> = { create: 'create', update: 'change', move: 'change', delete: 'delete' };

/** The sentence of one element of the manifest: what happens to it, and which fields change */
function manifestText(m: ReturnType<typeof useI18n>['m'], it: ManifestItem): string {
  const t = m.areas.flows.importer;
  const p = { kind: t.targets[it.kind], title: it.title || it.id || it.uid, fields: it.fields.join(', ') };
  return it.op === 'update' && !it.fields.length ? t.manifest.updateNoFields(p) : t.manifest[it.op](p);
}

/**
 * Every change of a staged preview (AP2_CAMBIOS_EXTENDER), as the server's manifest lists them: one
 * row per element (by uid, so the changes of an element are together), read by pages while
 * scrolling. The total, the first and the last rows are reachable at once, whatever the size.
 */
export function ManifestList({
  token,
  manifest,
  counts,
  rowPx = YAML_IMPORT.changeRowPx,
  initialViewportPx = 360,
  load,
}: {
  token: string;
  manifest: ManifestInfo;
  counts: Record<ChangeKind, number>;
  rowPx?: number;
  initialViewportPx?: number;
  load?: (offset: number, limit: number) => Promise<{ items: readonly ManifestItem[] }>;
}) {
  const { m } = useI18n();
  const t = m.areas.flows.importer;
  const id = useId();
  const list = useMemo(() => createPagedList<ManifestItem>({ total: manifest.total, first: manifest.items, pageSize: CHANGES_PAGE, load: load ?? ((o, l) => flowsApi.uploadChanges(token, o, l)) }), [manifest, token, load]);
  useSyncExternalStore(list.subscribe, list.version);
  const box = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportPx, setViewportPx] = useState(initialViewportPx);
  const [active, setActive] = useState(0);
  const total = list.total;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setViewportPx(el.clientHeight || initialViewportPx);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [initialViewportPx]);
  const win = computeVirtualWindow({ scrollTop, viewportPx, rowPx, total });
  // The rows in view are asked for (the active one too: End jumps there before scrolling arrives)
  useEffect(() => {
    list.ensure(win.start, win.end);
    list.ensure(active, active + 1);
  }, [list, win.start, win.end, active]);
  const go = (index: number) => {
    setActive(index);
    const el = box.current;
    if (!el) return;
    const top = scrollToReveal(index, { scrollTop: el.scrollTop, viewportPx: el.clientHeight || viewportPx, rowPx });
    if (top !== null) {
      el.scrollTop = top;
      setScrollTop(top);
    }
  };
  const pageRows = Math.max(1, Math.floor(viewportPx / rowPx) - 1);
  const optionId = (i: number) => `${id}-m-${i}`;
  const kinds = CHANGE_KINDS.filter((k) => counts[k] > 0);
  return (
    <div className="change-all stack-sm">
      <div className="change-all-head">
        <p className="text-strong" aria-live="polite">
          {t.total({ n: total })}
        </p>
        <div className="chip-row">
          <button type="button" className="btn btn-text btn-sm" onClick={() => go(0)} disabled={!total}>
            <Icon name="arrowUp" />
            {t.first}
          </button>
          <button type="button" className="btn btn-text btn-sm" onClick={() => go(total - 1)} disabled={!total}>
            <Icon name="arrowDown" />
            {t.last}
          </button>
        </div>
      </div>
      {kinds.length > 0 && (
        <div className="chip-row change-counters" aria-label={t.countersLabel}>
          {kinds.map((k) => (
            <span key={k} className="tag">
              <Icon name={CHANGE_ICON[k].icon} className={CHANGE_ICON[k].tone} />
              {m.upload.kinds[k]}: {m.common.count({ n: counts[k] })}
            </span>
          ))}
        </div>
      )}
      {list.failed() && (
        <p className="callout callout-warn" role="alert">
          <Icon name="warning" />
          <span className="flex-1">{t.pageFailed}</span>
          <button type="button" className="btn btn-text btn-sm" onClick={() => list.retry()}>
            {m.common.retry}
          </button>
        </p>
      )}
      <div
        ref={box}
        className="change-virtual scroll-area"
        role="listbox"
        tabIndex={0}
        aria-label={t.listLabel({ n: total })}
        aria-activedescendant={total ? optionId(active) : undefined}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          const next = moveActiveRow(e.key, active, total, pageRows);
          if (next === null) return;
          e.preventDefault();
          go(next);
        }}
      >
        <div style={{ height: win.totalPx, position: 'relative' }}>
          <ul style={{ transform: `translateY(${win.offsetPx}px)` }} className="change-virtual-rows">
            {Array.from({ length: win.end - win.start }, (_, i) => {
              const index = win.start + i;
              const it = list.get(index);
              const text = it ? manifestText(m, it) : t.loadingRow;
              const kind = it ? MANIFEST_KIND[it.op] : 'info';
              return (
                <li
                  key={index}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  aria-setsize={total}
                  aria-posinset={index + 1}
                  aria-busy={!it || undefined}
                  className={`change-row ${index === active ? 'is-active' : ''} ${it ? '' : 'is-loading'}`}
                  style={{ height: rowPx }}
                  title={text}
                  onClick={() => setActive(index)}
                >
                  <Icon name={it?.op === 'move' ? 'swapHoriz' : CHANGE_ICON[kind].icon} className={CHANGE_ICON[kind].tone} />
                  <span className="change-text">{text}</span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <p className="note">{t.keysHint}</p>
    </div>
  );
}
