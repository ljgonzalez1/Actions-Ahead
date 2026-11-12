import { describe, expect, it } from 'vitest';
import { smtpLabels } from '../src/lib/smtpLabels.ts';

describe('SMTP administration translations', () => {
  it('contains all panel labels for each supported language', () => {
    const english = Object.keys(smtpLabels('en-US')).sort();
    for (const locale of ['es-CL', 'es-ES', 'en-US', 'en-GB', 'fr-FR', 'pt-PT', 'pt-BR', 'it-IT', 'hi-IN']) {
      const labels = smtpLabels(locale);
      expect(Object.keys(labels).sort()).toEqual(english);
      for (const phrase of Object.values(labels)) expect(phrase.trim()).not.toBe('');
    }
  });
  it('selects regional variants by language base and defaults safely to English', () => {
    expect(smtpLabels('es_CL').title).toBe('Configuración SMTP y mensajería');
    expect(smtpLabels('es_ES').title).toBe(smtpLabels('es_CL').title);
    expect(smtpLabels('pt-BR').save).toBe(smtpLabels('pt-PT').save);
    expect(smtpLabels('unknown').title).toBe(smtpLabels('en-US').title);
  });
});
