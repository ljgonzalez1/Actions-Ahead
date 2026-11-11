import { ICONS, type IconName } from '../../lib/icons.ts';

interface Props {
  name: IconName;
  className?: string;
  /** With a label the icon is meaningful and announced; without one it is decorative */
  label?: string;
  size?: string;
}

/** An icon of the interface (Font Awesome, inline SVG: it inherits the text color) */
export function Icon({ name, className = '', label, size }: Props) {
  const s = ICONS[name];
  return (
    <svg
      viewBox={`0 0 ${s.w} ${s.h}`}
      className={`icon ${className}`}
      style={size ? { width: size, height: size } : undefined}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <path d={s.d} />
    </svg>
  );
}

/** An icon inside another SVG (the diagram): centred in a square of `size` */
export function SvgIcon({ name, x, y, size, className }: { name: IconName; x: number; y: number; size: number; className?: string }) {
  const s = ICONS[name];
  return (
    <svg x={x} y={y} width={size} height={size} viewBox={`0 0 ${s.w} ${s.h}`} preserveAspectRatio="xMidYMid meet" className={className} aria-hidden="true" focusable="false">
      <path d={s.d} />
    </svg>
  );
}
