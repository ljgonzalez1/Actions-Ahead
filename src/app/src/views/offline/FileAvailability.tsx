import { OFFLINE } from '@plan/config';
import { useEffect, useState } from 'react';
import { keptFileKey } from '../../app/endpoint.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';

/** Whether the file of a step is kept on this device (the service worker's cache of files) */
export async function isFileKept(uid: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(`${OFFLINE.cachePrefix}-files`);
    // The service worker keeps every file under one key, whatever the address of the API (AP2_API_CADENA)
    return !!(await cache.match(keptFileKey(uid)));
  } catch {
    return false;
  }
}

/**
 * Offline, each file of a step says whether it can be opened (AP2_OFFLINE_ABRIR: «si hay adjuntos no
 * descargados, conservar sus referencias y mostrar un estado específico para cada adjunto»): kept on
 * this device, or not downloaded (it opens once the connection is back). Online it shows nothing.
 */
export function FileAvailability({ uid }: { uid: string }) {
  const { m } = useI18n();
  const offline = useStore((s) => s.conn === 'offline' || s.offline.source === 'local');
  const [kept, setKept] = useState<boolean | null>(null);
  useEffect(() => {
    if (!offline) return;
    let alive = true;
    void isFileKept(uid).then((v) => {
      if (alive) setKept(v);
    });
    return () => {
      alive = false;
    };
  }, [offline, uid]);
  if (!offline || kept === null) return null;
  return <span className={`file-availability ${kept ? 'is-kept' : 'is-missing'}`}>{kept ? m.areas.offline.fileKept : m.areas.offline.fileNotKept}</span>;
}
