import { afterEach, expect, it, vi } from 'vitest';
import { loadDevice, saveDevice } from '../src/app/prefs.ts';

function useStorage(): void {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
}

afterEach(() => vi.unstubAllGlobals());

it('defaults to guided and remembers the editor preference for this account and profile', () => {
  useStorage();
  expect(loadDevice('owner').advancedEditor).toBe(false);
  saveDevice({ ...loadDevice('owner'), advancedEditor: true }, 'owner');
  expect(loadDevice('owner').advancedEditor).toBe(true);
  expect(loadDevice('visitor').advancedEditor).toBe(false);
  useStorage();
  expect(loadDevice('owner').advancedEditor).toBe(false);
});
