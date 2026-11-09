import { useState } from 'react';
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

/** A thumbnail that turns into the icon of its kind when it cannot be loaded (never a broken picture) */
export function ThumbImg({ src, icon, iconSize, width, height }: Props) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <Icon name={icon} size={iconSize} />;
  return <img src={src} alt="" width={width} height={height} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)} />;
}
