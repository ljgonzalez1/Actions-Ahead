import { describe, expect, it } from 'vitest';
import { decisionLabels } from '../src/lib/decisionLabels.ts';

describe('multi-route decision controls', () => {
  it.each(['es_CL', 'es_ES', 'es_AR', 'es_MX', 'en_GB', 'en_US', 'en_CA', 'en_IN', 'pt_BR', 'pt_PT', 'fr_CA', 'fr_FR', 'it_IT', 'hi_IN'])(
    'provides all controls and warnings for %s', (locale) => {
      const labels = decisionLabels(locale);
      for (const [name, text] of Object.entries(labels)) {
        expect(name).toBeTruthy();
        expect(text.trim().length).toBeGreaterThan(4);
      }
      expect(labels.single).not.toBe(labels.multiple);
      expect(labels.discard).not.toBe(labels.restore);
    },
  );

  it('uses the correct regional language and falls back safely for unknown locales', () => {
    expect(decisionLabels('fr_CA').discard).toBe('Écarter');
    expect(decisionLabels('pt_BR').restore).toBe('Restaurar');
    expect(decisionLabels('it_IT').discard).toBe('Scarta');
    expect(decisionLabels('hi_IN').multiple).toBe('कई रास्ते');
    expect(decisionLabels('xx_XX')).toEqual(decisionLabels('en_GB'));
  });
});
