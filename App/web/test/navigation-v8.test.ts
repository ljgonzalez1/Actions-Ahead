import type { AttachmentMeta } from '@plan/core';
import { loadPlanDocument } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { foldedDescendants, moveDiagramLine, readDiagramPreferences, sortDiagramColumns, unfoldAncestors } from '../src/app/diagramPreferences.ts';
import { directNeighbours, EMPTY_SEARCH, indexNodes, locateNode, sameSearchAttachment, searchNodes } from '../src/app/nodeIndex.ts';
import { reqFromDocument, reqToDoc } from '../src/views/editor/model.ts';

const uid = (id: string) => id.padEnd(64, 'x');
const result = loadPlanDocument({
  format: 8, plan: { title: 'Navigation' }, lines: [
    { uid: uid('AA'), id: 'AA', name: 'Zoológico', priority: 'low', steps: [
      { uid: uid('GROUP'), id: 'GROUP', title: 'Group', type: 'milestone', group: { container: true } },
      { uid: uid('NESTED'), id: 'NESTED', title: 'Nested', type: 'milestone', group: { container: true, parent: uid('GROUP') } },
      { uid: uid('MOVE'), id: 'MOVE', title: 'Mudánza', description: 'Llevar las cosas a la otra casa', tags: ['Trámites'], shared_with: ['ZZ'], group: { parent: uid('NESTED') } },
    ] },
    { uid: uid('ZZ'), id: 'ZZ', name: 'Área 2', priority: 'high', steps: [
      { uid: uid('END'), id: 'END', title: 'Fin', type: 'document', requires: 'MOVE' },
    ] },
  ],
});
if (!result.plan || !result.ok) throw new Error(JSON.stringify(result.issues));
const plan = result.plan;
const locations = {
  tabs: [{ uid: uid('HOME'), name: 'Casa' }, { uid: uid('WORK'), name: 'Trabajo' }],
  lineTabs: { [uid('AA')]: [uid('HOME')], [uid('ZZ')]: [uid('WORK')] },
};
const attachment = {
  uid: uid('PDF'), owner: uid('MOVE'), ownerKind: 'step', kind: 'pdf', mime: 'application/pdf',
  name: 'Contrato original.pdf', storedName: 'versión-firmada.pdf',
} as AttachmentMeta;
const index = indexNodes(plan, locations, [attachment, { ...attachment, uid: uid('foreign'), owner: uid('foreign'), name: 'private-token' }]);

describe('navigation and search by stable identity', () => {
  it.each([
    ['mudanza', 'title'], ['otra casa', 'description'], ['trabajo', 'tab'], ['zoologico', 'line'],
    ['tramites', 'tag'], ['contrato original', 'attachment'], ['version-firmada.pdf', 'attachment'], ['application/pdf', 'attachment'],
  ])('finds %s in the %s field', (query, field) => {
    const match = searchNodes(index, { ...EMPTY_SEARCH, query }).find(({ node }) => node.uid === uid('MOVE'));
    expect(match?.matches).toContainEqual(expect.objectContaining({ field }));
  });

  it('combines terms and filters and ignores files with no authorised node', () => {
    expect(searchNodes(index, { ...EMPTY_SEARCH, query: 'mudanza contrato', tab: uid('WORK'), tags: ['tramites'] })).toHaveLength(1);
    expect(searchNodes(index, { ...EMPTY_SEARCH, query: 'mudanza contrato', tags: ['unrelated'] })).toEqual([]);
    expect(searchNodes(index, { ...EMPTY_SEARCH, query: 'private-token' })).toEqual([]);
    expect(searchNodes(index, { ...EMPTY_SEARCH, query: 'doc' }).map(({ node }) => node.id)).toContain('END');
    expect(sameSearchAttachment(attachment, { ...attachment, name: 'renamed.pdf' })).toBe(false);
    expect(sameSearchAttachment(attachment, { ...attachment, owner: uid('END') })).toBe(false);
    expect(sameSearchAttachment(attachment, { ...attachment })).toBe(true);
  });

  it('opens the tab that draws the primary lane and keeps public redaction', () => {
    expect(locateNode(plan, uid('MOVE'), uid('WORK'), locations)).toEqual({ id: 'MOVE', tab: uid('HOME') });
    expect(locateNode(plan, uid('unknown'), uid('WORK'), locations)).toBeNull();
    expect(directNeighbours(plan, 'MOVE').successors.map(({ id }) => id)).toEqual(['END']);
    expect(directNeighbours(plan, 'MOVE', 'ZZ').successors).toEqual([]);
    expect(directNeighbours(plan, 'END').requirements.map(({ id }) => id)).toEqual(['MOVE']);
  });
});

describe('diagram preferences and creation fields', () => {
  it('orders columns by priority, label and manual placement without moving the start', () => {
    const preferences = readDiagramPreferences({ order: 'manual', manual: [uid('ZZ'), uid('ZZ'), 'bad'], foldedGroups: [uid('GROUP'), 'bad'] });
    expect(preferences.manual).toEqual([uid('ZZ')]);
    expect(preferences.foldedGroups).toEqual([uid('GROUP')]);
    for (const order of ['manual', 'priority', 'name'] as const) {
      expect(sortDiagramColumns(plan, { ...preferences, order }, 'es-CL').map((column) => column[0])).toEqual(['__start', 'ZZ', 'AA']);
    }
  });

  it('moves around hidden lines and opens only the ancestors of the selected node', () => {
    expect(moveDiagramLine(['a', 'hidden', 'b'], ['a', 'b'], 'a', 1)).toEqual(['b', 'hidden', 'a']);
    expect(moveDiagramLine(['a', 'hidden', 'b'], ['a', 'b'], 'a', -1)).toBeNull();
    expect([...foldedDescendants(plan, [uid('GROUP')])].sort()).toEqual(['MOVE', 'NESTED']);
    expect(unfoldAncestors(plan, 'MOVE', [uid('GROUP'), uid('NESTED'), uid('unrelated')])).toEqual([uid('unrelated')]);
  });

  it('prefills the shared creation form with a labelled requirement', () => {
    const doc = { step: 'MOVE', label: 'Mover primero', style: 'critical' } as const;
    expect(reqToDoc(reqFromDocument(doc))).toEqual([doc]);
    const complex = reqFromDocument({ all: ['MOVE', { any: ['END', 'GROUP'] }] });
    expect(complex.mode).toBe('text');
    expect(complex.text).toMatch(/MOVE.*(END|GROUP)/);
  });
});
