import { LOCALES, type LocaleCode } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { localeSync } from '../src/all.ts';
import { findRegionalSlips, TYPOGRAPHY_RULES } from '../src/regional.ts';

/**
 * REQ_LANGUAGES_THREE, REQ_UI_LANGUAGES and the owner's request on regional variants: every locale is written
 * with the usage of its own region (en-US, en-GB, es-CL with tú, fr-CA, pt-BR), never with the forms of
 * the sister region, and never says which region it is. Every sentence of every locale is built, also
 * the messages of every area, so a string added later with a foreign form fails here.
 */

/** Placeholders that are numbers or dates (the rest are texts) */
const NUMBERS = new Set([
  'n',
  'd',
  'm',
  'days',
  'minutes',
  'count',
  'max',
  'min',
  'total',
  'done',
  'pct',
  'bytes',
  'used',
  'quota',
  'w',
  'h',
  'line',
  'col',
  'lines',
  'steps',
  'more',
  'skipped',
  'attempt',
  'offsetH',
  'retryMs',
  'depth',
  'part',
  'parts',
  'files',
  'active',
  'archived',
]);
const DATES = new Set(['date', 'from', 'to', 'until', 'earliest', 'limit', 'deadline', 'notBefore', 'due', 'ready', 'refDate']);
/**
 * Values of the texts. A neutral word that matches no rule, the empty value (the branches without
 * the optional part) and the values sentences compare against, so that both sides of a choice are built.
 */
const TEXT_VALUES = ['Xq', '', 'replace', 'lines', 'line', 'tabs', 'plan', 'step', 'timeline', 'decision', 'checklist', 'plan.uid', 'cancel'];
const FIELD_NAMES = [
  'date',
  'end',
  'notBefore',
  'not_before',
  'due',
  'deadline',
  'auto',
  'auto_complete',
  'expected',
  'validity',
  'duration',
  'requires',
  'blocked_if',
  'suggested',
  'goal',
  'line',
  'step',
  'timeline',
  'options',
  'workdays',
  'holidays',
  'title',
  'name',
  'id',
  'label',
  'style',
  'steps',
  'order',
  'color',
  'shared_with',
  'input',
  'repeat',
  'repeat.every',
  'timeline.date',
  'timeline.end',
  'plan.start',
  'plan.holidays',
];

const sample = (text: string, count: number): Record<string, string | number> =>
  new Proxy<Record<string, string | number>>(
    {},
    {
      get: (_t, key) => {
        const k = String(key);
        if (NUMBERS.has(k)) return count;
        if (DATES.has(k)) return '2026-03-15T10:30';
        return text;
      },
    },
  );

/** A text built from a sentence, where it comes from and whether one of its values was empty */
interface Built {
  path: string;
  withEmpty: boolean;
}

/** Every text a messages object can show */
function collect(value: unknown, path: string, out: Map<string, Built>, withEmpty = false): void {
  if (typeof value === 'string') {
    if (!out.has(value) || !withEmpty) out.set(value, { path, withEmpty });
  } else if (typeof value === 'function') {
    const fn = value as (p: unknown) => unknown;
    if (path.endsWith('.fieldName')) {
      for (const name of FIELD_NAMES) collect(fn(name), `${path}(${name})`, out, withEmpty);
      return;
    }
    for (const text of TEXT_VALUES)
      for (const count of [1, 3]) {
        try {
          collect(fn(sample(text, count)), path, out, text === '');
        } catch {
          // A value that does not fit this sentence (the messages test checks every sentence with valid values)
        }
      }
  } else if (Array.isArray(value)) value.forEach((v, i) => collect(v, `${path}[${i}]`, out, withEmpty));
  else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) collect(v, `${path}.${k}`, out, withEmpty);
}

function slipsOf(code: LocaleCode): string[] {
  const texts = new Map<string, Built>();
  collect(localeSync(code).m, '', texts);
  const found: string[] = [];
  for (const [text, { path, withEmpty }] of texts) for (const s of findRegionalSlips(code, text)) if (!withEmpty || !TYPOGRAPHY_RULES.has(s.rule)) found.push(`${path}: «${s.match}» (${s.rule}; write ${s.hint}) in: ${text.slice(0, 160)}`);
  return found;
}

describe('every locale uses the forms of its own region (REQ_LANGUAGES_THREE)', () => {
  it.each(LOCALES.map((l) => l.code))('%s has no form of another region', (code) => {
    expect(slipsOf(code)).toEqual([]);
  });

  it('builds enough sentences to mean something (both sides of the choices included)', () => {
    for (const { code } of LOCALES) {
      const texts = new Map<string, Built>();
      collect(localeSync(code).m, '', texts);
      expect(texts.size, code).toBeGreaterThan(1800);
    }
  });

  it('en-US and en-GB really differ (the British file is not a copy of the base)', () => {
    const us = localeSync('en_US').m;
    const gb = localeSync('en_GB').m;
    expect([us.editor.lineColor, gb.editor.lineColor]).toEqual(['Color', 'Colour']);
    expect([us.status.cancelled, gb.status.cancelled]).toEqual(['Canceled', 'Cancelled']);
    expect([us.colors.gray, gb.colors.gray]).toEqual(['Gray', 'Grey']);
    expect(us.docs.createPlaceholder).toContain('by February 20');
    expect(gb.docs.createPlaceholder).toContain('by 20 February');
    expect(us.checklist.itemPlaceholder).toBe('What has to be checked off');
    expect(gb.checklist.itemPlaceholder).toBe('What has to be ticked');
  });
});

type Case = readonly [LocaleCode, string, boolean];
/** Edges of the rules: what passes (true) and what is caught (false) */
const CASES: readonly Case[] = [
  ['en_US', 'The line is canceled.', true],
  ['en_US', 'The line is cancelled.', false],
  ['en_US', 'Keep «cancelled: true» when present.', true],
  ['en_US', 'A cancellation fee.', true],
  ['en_US', 'Organize the colors by size.', true],
  ['en_US', 'Organise the colours.', false],
  ['en_US', 'Tick it to complete the step.', false],
  ['en_US', 'Check it off.', true],
  ['en_US', 'Send me an e-mail.', false],
  ['en_US', 'Send me an email.', true],
  ['en_US', 'Your four hours of detour.', true],
  ['en_GB', 'The line is cancelled.', true],
  ['en_GB', 'The line is canceled.', false],
  ['en_GB', 'Use color: red in the file.', true],
  ['en_GB', 'Choose a color.', false],
  ['en_GB', 'An honorary prize of the laboratory.', true],
  ['en_GB', 'Organise it; organize it.', false],
  ['en_GB', 'The size of the gas meter.', true],
  ['en_GB', 'Call me on my cell phone.', false],
  ['es_CL', 'Puedes elegir otra opción.', true],
  ['es_CL', 'Podés elegir otra opción.', false],
  ['es_CL', 'Vale la pena revisarlo.', true],
  ['es_CL', 'Vale, listo.', false],
  ['es_CL', 'Funciona en iOS y macOS.', true],
  ['es_CL', 'Os lo enviamos: os llegará pronto.', false],
  ['es_CL', 'El 16 de marzo, a las dieciséis.', true],
  ['es_CL', 'Ustedes pueden verlo.', true],
  ['es_CL', 'Usted puede verlo.', false],
  ['es_CL', 'La app móvil y los dispositivos móviles.', true],
  ['es_CL', 'Instálala en tu móvil.', false],
  ['es_CL', 'Recoger la tarjeta de acceso.', true],
  ['es_CL', 'Pide una señal de SOS.', true],
  ['es_CL', 'Mira acá.', false],
  ['es_CL', 'Un plan para Chile.', false],
  ['pt_BR', 'Baixe o arquivo no celular.', true],
  ['pt_BR', 'Descarregue o ficheiro no telemóvel.', false],
  ['pt_BR', 'A fazer', true],
  ['pt_BR', 'O app está a carregar o plano.', false],
  ['pt_BR', 'O app está carregando o plano.', true],
  ['pt_BR', 'Você pode mudar seu plano.', true],
  ['pt_BR', 'Tu podes mudar o teu plano.', false],
  ['pt_BR', 'Ação, seção, ótimo, atual.', true],
  ['pt_BR', 'Acção, óptimo, actual.', false],
  ['fr_CA', 'Envoyez un courriel la fin de semaine.', true],
  ['fr_CA', 'Envoyez un e-mail le week-end.', false],
  ['fr_CA', 'Vous êtes prêts?', true],
  ['fr_CA', 'Tu es prêt ?', false],
  ['fr_CA', 'Note : une étape.', true],
  ['fr_CA', 'Note : une étape.', false],
  ['fr_CA', 'Note: une étape.', false],
  ['fr_CA', 'Marquez-la comme faite (state: done).', true],
  ['fr_CA', 'Une ligne n’est pas « clé: valeur ».', true],
  ['fr_CA', 'Ouvrez «Paramètres».', false],
  ['fr_CA', 'À 10:30, voir https://exemple.org.', true],
];

describe('the regional rules themselves', () => {
  it.each(CASES)('%s · %s → passes: %s', (code, text, passes) => {
    expect(findRegionalSlips(code, text).length === 0).toBe(passes);
  });

  it('the document keeps «» tight around YAML tokens: only the interface checks guillemets', () => {
    expect(findRegionalSlips('fr_CA', 'Écrivez «requires: none».', 'doc')).toEqual([]);
    expect(findRegionalSlips('fr_CA', 'Écrivez «requires: none».', 'ui').map((s) => s.rule)).toContain('guillemets');
  });
});
