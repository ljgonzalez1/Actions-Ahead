import type { LocaleCode } from '@plan/config';
import type { Fmt } from '../../src/types.ts';
import { core } from './core.ts';
import { server } from './server.ts';
import { services } from './services.ts';
import { docx } from './docx.ts';
import { offline } from './offline.ts';
import { diagram } from './diagram.ts';
import { views } from './views.ts';
import { flows } from './flows.ts';
import { editor } from './editor.ts';
import { admin } from './admin.ts';
import { backup } from './backup.ts';
import { practice } from './practice.ts';

/**
 * Messages added, one file per area (so areas can be written in parallel without touching the
 * large messages file of each locale). Every locale file spreads them as ``.
 */
export function areaMessages(locale: LocaleCode, f: Fmt) {
  return {
    core: core[locale](f),
    server: server[locale](f),
    services: services[locale](f),
    docx: docx[locale](f),
    offline: offline[locale](f),
    diagram: diagram[locale](f),
    views: views[locale](f),
    flows: flows[locale](f),
    editor: editor[locale](f),
    admin: admin[locale](f),
    backup: backup[locale](f),
    practice: practice[locale](f),
  };
}
