import type { ReactNode } from 'react';
import type { FlagCode } from '@plan/config';

/**
 * Small flags of the language selector (simplified, drawn in SVG: no images to download, they work
 * offline) and a globe for «other languages». All flags use a 3:2 box (30 × 20). v0.8.1 draws the
 * flags its selector shows (Spain, the United Kingdom, Portugal, France) and the United States.
 */

type Country = FlagCode;

const W = 30;
const H = 20;
const THIRD = W / 3;

/** Points of a five-pointed star centred at (cx, cy) */
function star(cx: number, cy: number, outer: number, inner: number): string {
  const POINTS = 5;
  const pts: string[] = [];
  for (let i = 0; i < POINTS * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = -Math.PI / 2 + (i * Math.PI) / POINTS;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

/** Stripes of the flag of the United States */
const US_STRIPES = 13;
const US_CANTON = { w: 12, h: (7 * H) / US_STRIPES };

const FLAGS: Record<Country, ReactNode> = {
  ES: (
    <>
      <rect width={W} height={H} fill="#AA151B" />
      <rect y={H / 4} width={W} height={H / 2} fill="#F1BF00" />
    </>
  ),
  // The United Kingdom: the Union Flag (the crosses of Saint George, Saint Andrew and Saint Patrick),
  // drawn on its 2:1 grid of 60 × 30 and scaled into the 3:2 box like the other flags
  GB: (
    <g transform={`scale(${W / 60} ${H / 30})`}>
      <defs>
        <clipPath id="flag-gb-quarters">
          <path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" />
        </clipPath>
      </defs>
      <rect width={60} height={30} fill="#012169" />
      <path d="M0,0 L60,30 M60,0 L0,30" stroke="#FFFFFF" strokeWidth={6} />
      <path d="M0,0 L60,30 M60,0 L0,30" clipPath="url(#flag-gb-quarters)" stroke="#C8102E" strokeWidth={4} />
      <path d="M30,0 v30 M0,15 h60" stroke="#FFFFFF" strokeWidth={10} />
      <path d="M30,0 v30 M0,15 h60" stroke="#C8102E" strokeWidth={6} />
    </g>
  ),
  US: (
    <>
      <rect width={W} height={H} fill="#FFFFFF" />
      {Array.from({ length: Math.ceil(US_STRIPES / 2) }, (_, i) => (
        <rect key={i} y={(2 * i * H) / US_STRIPES} width={W} height={H / US_STRIPES} fill="#B22234" />
      ))}
      <rect width={US_CANTON.w} height={US_CANTON.h} fill="#3C3B6E" />
      <polygon points={star(US_CANTON.w / 2, US_CANTON.h / 2, 3, 1.2)} fill="#FFFFFF" />
    </>
  ),
  PT: (
    <>
      <rect width={W} height={H} fill="#FF0000" />
      <rect width={12} height={H} fill="#006600" />
      <circle cx={12} cy={H / 2} r={4} fill="none" stroke="#FFE900" strokeWidth={1.1} />
      <path d="M10 7.6h4v3.6a2 2 0 0 1-4 0z" fill="#FFFFFF" stroke="#FF0000" strokeWidth={0.7} />
    </>
  ),
  FR: (
    <>
      <rect width={THIRD} height={H} fill="#0055A4" />
      <rect x={THIRD} width={THIRD} height={H} fill="#FFFFFF" />
      <rect x={2 * THIRD} width={THIRD} height={H} fill="#EF4135" />
    </>
  ),
};

export function isFlagCountry(c: string): c is Country {
  return c in FLAGS;
}

/** A flag (decorative unless a label is given) */
export function Flag({ country, label, className = '' }: { country: string; label?: string; className?: string }) {
  if (!isFlagCountry(country)) return null;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`flag ${className}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      <defs>
        <clipPath id={`flag-clip-${country}`}>
          <rect width={W} height={H} rx={3} />
        </clipPath>
      </defs>
      <g clipPath={`url(#flag-clip-${country})`}>{FLAGS[country]}</g>
      <rect width={W} height={H} rx={3} fill="none" stroke="currentColor" strokeOpacity={0.18} strokeWidth={0.6} />
    </svg>
  );
}

/** The globe of «other languages» (and the language button) */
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
