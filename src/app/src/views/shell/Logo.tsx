/** The mark of the app: three lines that meet at a station */
export function Logo({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={`logo ${className}`} aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="18" className="logo-bg" />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="5">
        <path className="logo-l1" d="M18 13v25l14 14" />
        <path className="logo-l2" d="M32 13v39" />
        <path className="logo-l3" d="M46 13v25L32 52" />
      </g>
      <circle className="logo-station" cx="32" cy="52" r="6.5" />
    </svg>
  );
}
