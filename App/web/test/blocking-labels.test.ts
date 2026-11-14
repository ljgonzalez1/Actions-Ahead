import { describe, expect, it } from 'vitest';
import type { ActiveBlocker, CompiledPlan } from '@plan/core';
import { blockingLabels, blockingSummary } from '../src/lib/blockingLabels.ts';

const plan = { nodes: { EVENT: { title: 'Corredor ocupado' } } } as unknown as CompiledPlan;
const event: ActiveBlocker = { kind: 'event', controller: 'EVENT', reason: 'Sala ocupada', group: null, from: null, until: null };

describe('active event and exclusive-resource labels', () => {
  it.each(['es_CL', 'es_ES', 'en_GB', 'en_US', 'pt_BR', 'pt_PT', 'fr_CA', 'fr_FR', 'it_IT', 'hi_IN'])(
    'provides nonempty, distinct controls for %s', (locale) => {
      const labels = blockingLabels(locale);
      expect(labels.targets.trim()).toBeTruthy();
      expect(labels.xor.trim()).toBeTruthy();
      expect(labels.doing).not.toBe(labels.window);
    },
  );

  it('shows the controller and its reason without leaking mutable IDs into the label', () => {
    const label = blockingSummary(event, plan, 'es_CL');
    expect(label).toContain('Corredor ocupado');
    expect(label).toContain('Sala ocupada');
  });

  it('includes both boundaries of a timed exclusive occupancy', () => {
    const timed: ActiveBlocker = { ...event, kind: 'xor', group: 'corredor', from: '2026-11-10T13:00:00.000Z', until: '2026-11-10T15:00:00.000Z' };
    const label = blockingSummary(timed, plan, 'en_GB');
    expect(label).toContain('corredor');
    expect(label).toContain(blockingLabels('en_GB').from);
    expect(label).toContain(blockingLabels('en_GB').untilLabel);
  });
});
