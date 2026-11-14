import type { ComponentPropsWithRef } from 'react';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from './Icon.tsx';

interface Props extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  icon: IconName;
  /** Accessible name (required); also the tooltip */
  label: string;
  badge?: number | null;
  tone?: 'default' | 'filled' | 'tonal';
}

const BADGE_MAX = 99;

export function IconButton({ icon, label, badge, tone = 'default', className = '', type = 'button', ...rest }: Props) {
  const toneClass = tone === 'filled' ? 'icon-btn-filled' : tone === 'tonal' ? 'icon-btn-tonal' : '';
  return (
    <button type={type} className={`icon-btn ${toneClass} ${className}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
      {badge ? (
        <span className="badge-count" aria-hidden="true">
          {badge > BADGE_MAX ? `${BADGE_MAX}+` : badge}
        </span>
      ) : null}
    </button>
  );
}
