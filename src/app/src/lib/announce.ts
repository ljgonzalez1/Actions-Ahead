/** Announcements for screen readers (a live region) */
let region: HTMLElement | null = null;

export function announce(message: string): void {
  if (!region) {
    region = document.createElement('div');
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    region.className = 'sr-only';
    document.body.appendChild(region);
  }
  region.textContent = '';
  const r = region;
  requestAnimationFrame(() => {
    r.textContent = message;
  });
}
