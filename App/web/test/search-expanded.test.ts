import type { PlanNode } from '@plan/core';
import { describe, expect, it } from 'vitest';
import { searchEntries, type SearchEntry } from '../src/views/panel/searchIndex.ts';
const items: SearchEntry[] = [
  { id: 'FINANCE', title: 'Pagar matrícula', description: 'Ingeniería industrial', tags: ['universidad', 'urgente'], lineName: 'Trámites', tabNames: ['Estudios'], attachmentNames: ['comprobante-matrícula.pdf'] },
  { id: 'TRIP', title: 'Viaje a Natales', description: 'Coordinar autobús', tags: ['viaje'], lineName: 'Turismo', tabNames: ['Vacaciones'], attachmentNames: ['tickets.png'] },
  { id: 'SHARED', title: 'Pagar cuenta', tags: ['universidad'], lineName: 'Finanzas', tabNames: ['Estudios'] },
];
const ids = (q: string, tags: string[] = [], data = items) => searchEntries(data, q, tags).map((r) => r.id);
describe('13.2: local scoped search and deterministic index', () => {
  it('matches title independently of casing and Unicode accents', () => expect(ids('MATRICULA')).toEqual(['FINANCE']));
  it('matches descriptions without upper/lowercase differences', () => expect(ids('INDUSTRIAL')).toEqual(['FINANCE']));
  it('keeps the step identity when its description and address are null', () => {
    const step: Pick<PlanNode, 'id' | 'uid' | 'title' | 'description' | 'address' | 'tags'> = {
      id: 'FORM', uid: 'f'.repeat(64), title: 'Pedir certificado', description: null, address: null, tags: [],
    };
    const [result] = searchEntries([step], 'certificado');
    expect(result).toBe(step);
    expect(result?.uid).toBe(step.uid);
    expect(searchEntries([step], 'null')).toEqual([]);
  });
  it('matches tags and keeps unfiltered matches in insertion order', () => expect(ids('UNIVERSIDAD')).toEqual(['FINANCE', 'SHARED']));
  it('matches line names', () => expect(ids('tramites')).toEqual(['FINANCE']));
  it('matches tab names', () => expect(ids('vacaciones')).toEqual(['TRIP']));
  it('matches original attachment names', () => expect(ids('COMPROBANTE-MATRICULA.PDF')).toEqual(['FINANCE']));
  it('requires every selected tag; no OR-broadening', () => expect(ids('', ['universidad', 'urgente'])).toEqual(['FINANCE']));
  it('combines text and tags using AND', () => expect(ids('pagar', ['universidad'])).toEqual(['FINANCE', 'SHARED']));
  it('an unknown tag does not leak otherwise matching entries', () => expect(ids('pagar', ['privado'])).toEqual([]));
  it('does not return anything for an empty search', () => expect(ids('  ')).toEqual([]));
  it('a renamed title and removed attachment immediately leave the next snapshot index', () => {
    const edited = items.map((item) => item.id === 'FINANCE' ? { ...item, title: 'Inscripción', attachmentNames: [] } : item);
    expect(ids('matricula', [], edited)).toEqual([]);
    expect(ids('inscripcion', [], edited)).toEqual(['FINANCE']);
  });
  it('searches beyond 5,000 records even though visible results are capped', () => {
    const huge: SearchEntry[] = Array.from({ length: 5_100 }, (_, i) => ({ id: `K${i}`, title: `Tarjeta ${i}`, tags: [] }));
    expect(ids('Tarjeta 5099', [], huge)).toEqual(['K5099']);
    expect(searchEntries(huge, 'Tarjeta', [], 200)).toHaveLength(200);
  });
  it('only examines the caller-authorised records and excludes private records', () => {
    const permitted = items.filter((item) => item.id !== 'FINANCE');
    expect(ids('matricula', [], permitted)).toEqual([]);
  });
  it('does not match tags by substring when tag chips are exact', () => expect(ids('', ['uni'])).toEqual([]));
  it('repeated/late searches are synchronous snapshots, with no stale asynchronous result', () => {
    expect(ids('viaje')).toEqual(['TRIP']);
    expect(ids('pagar')).toEqual(['FINANCE', 'SHARED']);
  });
});
