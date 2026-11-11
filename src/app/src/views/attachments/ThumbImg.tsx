import type { StorageFailure } from '@plan/core';
import { useEffect, useRef, useState } from 'react';
import { probeStoredFile, retryDelayMs, shouldRetry, withRetryParam } from '../../lib/storageRecovery.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from '../ui/Icon.tsx';

interface Props {
  src: string;
  /** Shown instead when the picture cannot be loaded (a file missing from storage, no connection…) */
  icon: IconName;
  iconSize?: string;
  width?: number;
  height?: number;
}

/**
 * A thumbnail that turns into the icon of its kind when it cannot be loaded (never a broken
 * picture). AP2_S3_RECUPERAR: a temporary failure is tried again a couple of times (backoff with
 * jitter, a new address so no cached failure is reused) and once more when the device is back
 * online; a missing or denied file keeps its icon.
 */
export function ThumbImg({ src, icon, iconSize, width, height }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<{ src: string; failure: StorageFailure } | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setAttempt(0);
    setFailed(null);
  }, [src]);
  useEffect(() => () => (timer.current !== null ? clearTimeout(timer.current) : undefined), []);
  // Back online: a picture that failed for a passing reason is tried again
  useEffect(() => {
    if (!failed || failed.failure !== 'temporary') return;
    const again = () => {
      setFailed(null);
      setAttempt((a) => a + 1);
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [failed]);

  const onError = async () => {
    const failure = await probeStoredFile(src);
    if (shouldRetry(failure, attempt)) {
      timer.current = window.setTimeout(() => setAttempt((a) => a + 1), retryDelayMs(attempt));
      return;
    }
    setFailed({ src, failure });
  };

  if (failed?.src === src) return <Icon name={icon} size={iconSize} />;
  return <img key={attempt} src={withRetryParam(src, attempt)} alt="" width={width} height={height} loading="lazy" decoding="async" draggable={false} onError={() => void onError()} />;
}
