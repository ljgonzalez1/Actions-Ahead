import { t } from '../i18n/index.ts';
import { diagramPng, pngName, type PngSource } from '../lib/exportPng.ts';
import { getState } from './store.ts';
import { showSnack } from './ui.ts';

/**
 * Exporting the diagram as a PNG (APP_EXPORTAR). The diagram on the screen registers how to get
 * its whole drawing; the picture is offered to share (phones) or downloaded.
 */

let source: (() => Promise<PngSource>) | null = null;

export const setDiagramSource = (fn: (() => Promise<PngSource>) | null): void => {
  source = fn;
};

export async function exportDiagramPng(): Promise<void> {
  const m = t();
  if (!source) {
    showSnack(m.exportPng.noDiagram, undefined, 'warn');
    return;
  }
  try {
    const blob = await diagramPng(await source());
    const name = pngName(getState().data?.definition.title ?? m.app.name);
    const file = new File([blob], name, { type: 'image/png' });
    // Phones: the share sheet (to send it); otherwise (or if it is closed without choosing) a download
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (window.matchMedia('(pointer: coarse)').matches && nav.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    showSnack(m.exportPng.done({ name }));
  } catch (e) {
    console.warn('[plan] PNG export failed', e);
    showSnack(m.exportPng.failed, undefined, 'error');
  }
}
