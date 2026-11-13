import type { LocaleInfo } from '@plan/config';
import { useId, type ReactNode } from 'react';

/**
 * Offline SVG flags for the language selector. All flags use a 3:2 box (30 × 20).
 */

type Country = LocaleInfo['flag'];

const W = 30;
const H = 20;
const FLAGS: Record<Country, ReactNode> = {
  ES: (
    <>
      <rect width={W} height={H} fill="#AA151B" />
      <rect y={H / 4} width={W} height={H / 2} fill="#F1BF00" />
    </>
  ),
  'GB-ENG': (
    <>
      <rect width={W} height={H} fill="#FFFFFF" />
      <path d={`M${W / 2} 0V${H}M0 ${H / 2}H${W}`} stroke="#CE1126" strokeWidth={3.6} />
    </>
  ),
  BR: (
    <>
      <rect width={W} height={H} fill="#009C3B" />
      <polygon points="15,2 28,10 15,18 2,10" fill="#FFDF00" />
      <circle cx={W / 2} cy={H / 2} r={4.6} fill="#002776" />
      <path d="M10.6 9.1 Q15 7.6 19.5 11" fill="none" stroke="#FFFFFF" strokeWidth={0.9} />
    </>
  ),
};

/** A flag (decorative unless a label is given) */
export function Flag({ country, label, className = '' }: { country: Country; label?: string; className?: string }) {
  const clipId = useId();
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`flag ${className}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      <defs>
        <clipPath id={clipId}>
          <rect width={W} height={H} rx={3} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>{FLAGS[country]}</g>
      <rect width={W} height={H} rx={3} fill="none" stroke="currentColor" strokeOpacity={0.18} strokeWidth={0.6} />
    </svg>
  );
}

/** The globe for the language button */
export function Globe({ className = '', label }: { className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`globe ${className}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
        <circle cx={12} cy={12} r={9} />
        <ellipse cx={12} cy={12} rx={4} ry={9} />
        <path d="M3.6 8.5h16.8M3.6 15.5h16.8M12 3v18" />
      </g>
    </svg>
  );
}
