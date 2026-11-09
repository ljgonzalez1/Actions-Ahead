import { ADMIN_UI, DAY_MS, IP_STATS } from '@plan/config';
import type { IpRow } from '@plan/core';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { loadIps } from '../../app/admin.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { dayTime } from '../../lib/format.ts';
import { Segmented, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';

/**
 * The addresses (IP) that made requests: how many, the first and the last time, and the accounts
 * that used each one. On phones every row is a small card.
 */

type Sort = 'recent' | 'requests';

const SORTS: Record<Sort, (a: IpRow, b: IpRow) => number> = {
  recent: (a, b) => b.lastSeen.localeCompare(a.lastSeen),
  requests: (a, b) => b.requests - a.requests || b.lastSeen.localeCompare(a.lastSeen),
};

export function IpsPanel() {
  const { m, fmt } = useI18n();
  const rows = useStore((s) => s.admin?.ips ?? null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [shown, setShown] = useState<number>(ADMIN_UI.pageRows);
  const [loading, setLoading] = useState(false);
  const q = useDeferredValue(query.trim().toLowerCase());

  const refresh = async () => {
    setLoading(true);
    await loadIps();
    setLoading(false);
  };
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => setShown(ADMIN_UI.pageRows), [q, sort]);

  const list = useMemo(() => {
    const all = rows ?? [];
    const found = q ? all.filter((r) => `${r.ip} ${r.users.join(' ')}`.toLowerCase().includes(q)) : [...all];
    return found.sort(SORTS[sort]);
  }, [rows, q, sort]);

  return (
    <section className="admin-panel stack" aria-labelledby="admin-ips-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-ips-title" className="admin-panel-title">
            {m.accounts.views.ips}
          </h2>
          <p className="muted small">{m.accounts.ipsHint({ days: Math.round(IP_STATS.keepMs / DAY_MS) })}</p>
        </div>
        <IconButton icon="refresh" label={m.common.reload} onClick={() => void refresh()} disabled={loading} />
      </div>
      <div className="admin-toolbar">
        <TextField label={m.accounts.ipSearch} type="search" value={query} onChange={setQuery} icon="search" className="flex-1" spellCheck={false} />
        <Segmented
          label={m.accounts.sortBy}
          value={sort}
          onChange={setSort}
          options={[
            { value: 'recent', label: m.accounts.sortRecent, icon: 'schedule' },
            { value: 'requests', label: m.accounts.sortRequests, icon: 'bolt' },
          ]}
        />
      </div>
      {!rows ? (
        <p className="admin-empty" role="status">
          <Busy /> {m.common.loading}
        </p>
      ) : !list.length ? (
        <p className="admin-empty">{rows.length ? m.admin.noMatches : m.accounts.noIps}</p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="data-table ip-table">
              <caption className="sr-only">{m.accounts.views.ips}</caption>
              <thead>
                <tr>
                  <th scope="col">{m.accounts.ip}</th>
                  <th scope="col" className="num">
                    {m.accounts.requests}
                  </th>
                  <th scope="col">{m.accounts.firstSeen}</th>
                  <th scope="col">{m.accounts.lastSeen}</th>
                  <th scope="col">{m.accounts.views.accounts}</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, shown).map((r) => (
                  <tr key={r.ip}>
                    <th scope="row" className="mono" data-label={m.accounts.ip}>
                      {r.ip}
                    </th>
                    <td className="num" data-label={m.accounts.requests}>
                      {fmt.number(r.requests)}
                    </td>
                    <td data-label={m.accounts.firstSeen}>{dayTime(r.firstSeen)}</td>
                    <td data-label={m.accounts.lastSeen}>{dayTime(r.lastSeen)}</td>
                    <td data-label={m.accounts.views.accounts}>{r.users.length ? fmt.list(r.users) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown < list.length && (
            <button type="button" className="btn btn-tonal self-center" onClick={() => setShown((n) => n + ADMIN_UI.pageRows)}>
              <Icon name="expandMore" />
              {m.accounts.showMore({ n: Math.min(ADMIN_UI.pageRows, list.length - shown) })}
            </button>
          )}
        </>
      )}
    </section>
  );
}
