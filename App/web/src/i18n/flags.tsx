import type { ReactNode } from 'react';

/**
 * Small national flags (simplified, drawn in SVG: no images to download, they work offline) and
 * a globe for «other languages». All flags use a 3:2 box (30 × 20).
 */

type Country = 'ES' | 'MX' | 'AR' | 'CL' | 'CA' | 'GB' | 'GB-ENG' | 'IN' | 'BR' | 'PT' | 'FR' | 'IT';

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

/** Rays around a centre (sun of Argentina, wheel of India) */
function rays(cx: number, cy: number, r1: number, r2: number, n: number): string {
  let d = '';
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n;
    d += `M${(cx + r1 * Math.cos(a)).toFixed(2)} ${(cy + r1 * Math.sin(a)).toFixed(2)}L${(cx + r2 * Math.cos(a)).toFixed(2)} ${(cy + r2 * Math.sin(a)).toFixed(2)}`;
  }
  return d;
}

/** Maple leaf in a 100 × 100 box (simplified) */
const MAPLE =
  '50,2 56,14 63,11 60,36 73,22 76,29 90,26 85,41 93,45 70,63 73,72 53,69 54,92 46,92 47,69 27,72 30,63 7,45 15,41 10,26 24,29 27,22 40,36 37,11 44,14';
const MAPLE_SIZE = 11;

const FLAGS: Record<Country, ReactNode> = {
  ES: (
    <>
      <rect width={W} height={H} fill="#AA151B" />
      <rect y={H / 4} width={W} height={H / 2} fill="#F1BF00" />
    </>
  ),
  MX: (
    <>
      <rect width={THIRD} height={H} fill="#006847" />
      <rect x={THIRD} width={THIRD} height={H} fill="#FFFFFF" />
      <rect x={2 * THIRD} width={THIRD} height={H} fill="#CE1126" />
      <circle cx={W / 2} cy={9.4} r={2.4} fill="#8C5A2B" />
      <path d="M12.4 11.2 Q15 14.4 17.6 11.2" fill="none" stroke="#006847" strokeWidth={0.9} strokeLinecap="round" />
    </>
  ),
  AR: (
    <>
      <rect width={W} height={H} fill="#74ACDF" />
      <rect y={H / 3} width={W} height={H / 3} fill="#FFFFFF" />
      <path d={rays(W / 2, H / 2, 2.1, 3.1, 16)} stroke="#F6B40E" strokeWidth={0.55} strokeLinecap="round" />
      <circle cx={W / 2} cy={H / 2} r={1.9} fill="#F6B40E" stroke="#85340A" strokeWidth={0.25} />
    </>
  ),
  CL: (
    <>
      <rect width={W} height={H / 2} fill="#FFFFFF" />
      <rect y={H / 2} width={W} height={H / 2} fill="#D52B1E" />
      <rect width={H / 2} height={H / 2} fill="#0039A6" />
      <polygon points={star(H / 4, H / 4, 2.9, 1.15)} fill="#FFFFFF" />
    </>
  ),
  CA: (
    <>
      <rect width={W} height={H} fill="#FFFFFF" />
      <rect width={W / 4} height={H} fill="#D80621" />
      <rect x={(3 * W) / 4} width={W / 4} height={H} fill="#D80621" />
      <polygon points={MAPLE} fill="#D80621" transform={`translate(${W / 2 - MAPLE_SIZE / 2} ${H / 2 - MAPLE_SIZE / 2 + 0.4}) scale(${MAPLE_SIZE / 100})`} />
    </>
  ),
  'GB-ENG': (
    <>
      <rect width={W} height={H} fill="#FFFFFF" />
      <path d={`M${W / 2} 0V${H}M0 ${H / 2}H${W}`} stroke="#CE1126" strokeWidth={3.6} />
    </>
  ),
  GB: (
    <>
      <rect width={W} height={H} fill="#012169" />
      <path d={`M0 0L${W} ${H}M${W} 0L0 ${H}`} stroke="#FFFFFF" strokeWidth={4} />
      <path d={`M0 0L${W} ${H}M${W} 0L0 ${H}`} stroke="#C8102E" strokeWidth={1.3} />
      <path d={`M${W / 2} 0V${H}M0 ${H / 2}H${W}`} stroke="#FFFFFF" strokeWidth={6} />
      <path d={`M${W / 2} 0V${H}M0 ${H / 2}H${W}`} stroke="#C8102E" strokeWidth={3.4} />
    </>
  ),
  IN: (
    <>
      <rect width={W} height={H / 3} fill="#FF9933" />
      <rect y={H / 3} width={W} height={H / 3} fill="#FFFFFF" />
      <rect y={(2 * H) / 3} width={W} height={H / 3} fill="#138808" />
      <circle cx={W / 2} cy={H / 2} r={2.75} fill="none" stroke="#000080" strokeWidth={0.45} />
      <path d={rays(W / 2, H / 2, 0.4, 2.6, 24)} stroke="#000080" strokeWidth={0.22} />
      <circle cx={W / 2} cy={H / 2} r={0.55} fill="#000080" />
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
  IT: (
    <>
      <rect width={THIRD} height={H} fill="#009246" />
      <rect x={THIRD} width={THIRD} height={H} fill="#FFFFFF" />
      <rect x={2 * THIRD} width={THIRD} height={H} fill="#CE2B37" />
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
