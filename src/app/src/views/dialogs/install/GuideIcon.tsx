import type { ReactNode } from 'react';
import type { GuidePicture } from '../../../app/installGuide.ts';

/**
 * The pictures of the install guides, drawn here (no images downloaded, they work offline and follow
 * the theme with currentColor): the controls a person looks for in each browser — ⋮, …, ≡, the
 * Share square of Safari, «Add to Home Screen», the install icon of the address bar, Safari, the
 * File menu and the Dock. Decorative: each step says the same in words.
 */
const PATHS: Record<GuidePicture, ReactNode> = {
  kebab: (
    <>
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </>
  ),
  dots: (
    <>
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </>
  ),
  hamburger: <path d="M4 6h16M4 12h16M4 18h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
  'share-ios': (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 9H6.5A1.5 1.5 0 0 0 5 10.5v9A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 17.5 9H16" />
      <path d="M12 3v12M8.5 6.5 12 3l3.5 3.5" />
    </g>
  ),
  'add-home': (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M12 8v8M8 12h8" />
    </g>
  ),
  'install-bar': (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 7v6M9.5 10.5 12 13l2.5-2.5" />
    </g>
  ),
  confirm: (
    <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="7" width="18" height="10" rx="5" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </g>
  ),
  copy: (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </g>
  ),
  safari: (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z" fill="currentColor" fillOpacity="0.35" />
    </g>
  ),
  'menu-file': (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 8h18M6 6h3M11 6h3" />
      <path d="M6 11h7M6 14h9M6 17h5" />
    </g>
  ),
  dock: (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <rect x="2" y="14" width="20" height="6" rx="3" />
      <rect x="5" y="15.5" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="10.5" y="15.5" width="3" height="3" rx="0.8" />
      <rect x="16" y="15.5" width="3" height="3" rx="0.8" />
      <path d="M12 4v7M9.5 8.5 12 11l2.5-2.5" strokeLinecap="round" />
    </g>
  ),
  'open-browser': (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </g>
  ),
  info: (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.01" />
    </g>
  ),
};

export function GuideIcon({ name }: { name: GuidePicture }) {
  return (
    <svg className="guide-icon" viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
