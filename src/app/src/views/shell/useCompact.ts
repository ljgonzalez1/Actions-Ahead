import { COMPACT_QUERY as QUERY } from '@plan/config';
import { useEffect, useState } from 'react';

/** Phones (and short landscape screens) use the compact layout: bottom navigation and sheets */
export function useCompact(): boolean {
  const [compact, setCompact] = useState(() => window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setCompact(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return compact;
}

export const isCompactNow = (): boolean => window.matchMedia(QUERY).matches;
