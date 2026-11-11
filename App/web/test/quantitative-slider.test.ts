import { describe, expect, it } from 'vitest';
import { decimalUnits } from '@plan/core';
import { sliderAmount, sliderPosition } from '../src/views/sheet/QuantitativeSection.tsx';

describe('exact and accessible money slider', () => {
  it('keeps full precision in the linked decimal input, even above the required goal', () => {
    expect(sliderAmount(0, '5.25', '1000.75', '0.05', 2)).toBe('0');
    expect(sliderAmount(1000, '5.25', '1000.75', '0.05', 2)).toBe('1000.75');
    expect(sliderPosition('1000.75', '5.25', '1000.75', '0.05', 2)).toBe(1000);
    expect(sliderPosition('0', '5.25', '1000.75', '0.05', 2)).toBe(0);
  });
  it('works with amounts above the JavaScript safe-integer limit without rounding', () => {
    const max = '9007199254740993.25';
    expect(sliderAmount(1000, '0', max, '0.01', 2)).toBe(max);
    expect(sliderPosition(max, '0', max, '0.01', 2)).toBe(1000);
  });
  it('never generates a non-multiple of the increment', () => {
    for (const pos of [1, 7, 19, 137, 313, 579, 888, 999]) {
      const amount = sliderAmount(pos, '3.05', '14.95', '0.05', 2);
      const scaled = decimalUnits(amount, 2);
      expect((scaled - 305n) % 5n).toBe(0n);
    }
  });
});
