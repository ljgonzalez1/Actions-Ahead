import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { APP_VERSION, FALLBACK_LOCALE, LOCALES } from '@plan/config';
import { localeSync } from '@plan/i18n/all';
import type { Plugin, ResolvedConfig } from 'vite';
import { serviceWorkerSource, siteFiles } from './sw-source.ts';

/**
 * Build outputs besides the app: the service worker (sw-source.ts), version.json and seo.json
 * (texts of every language for the page metadata, made from the messages files).
 */

function listFiles(dir: string, base = dir): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out = out.concat(listFiles(full, base));
    else out.push(relative(base, full).split('\\').join('/'));
  }
  return out;
}

/** Texts of every language used by the site server for the metadata of the page */
function seoTexts(): string {
  const locales: Record<string, unknown> = {};
  for (const l of LOCALES) {
    const { m } = localeSync(l.code);
    locales[l.code] = {
      bcp47: l.bcp47,
      language: l.language,
      name: m.app.name,
      tagline: m.app.tagline,
      title: m.seo.title,
      description: m.seo.description,
      keywords: m.seo.keywords,
      hostTitle: m.seo.hostTitle,
      hostBody: m.seo.hostBody({ host: '{host}' }),
      calendar: m.nav.calendar,
      noscript: m.seo.noscript,
    };
  }
  return `${JSON.stringify({ fallback: FALLBACK_LOCALE, locales }, null, 1)}\n`;
}

export function pwaPlugin(build: string): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'action-plan-pwa',
    apply: 'build',
    configResolved(c) {
      config = c;
    },
    generateBundle(_opts, bundle) {
      const fromPublic = config.publicDir ? listFiles(config.publicDir) : [];
      const files = siteFiles(Object.keys(bundle), fromPublic);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: serviceWorkerSource(build, files) });
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify({ build, version: APP_VERSION })}\n` });
      this.emitFile({ type: 'asset', fileName: 'seo.json', source: seoTexts() });
    },
  };
}
