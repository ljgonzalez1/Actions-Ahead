import { describe, expect, it } from 'vitest';
import { applyEdits, checkEditOps, planEdit, type EditOp } from '../src/edit/index.ts';
import { groupAggregates, groupDescendants, groupPath, hierarchyIssues, hierarchyChildren } from '../src/hierarchy.ts';
import { hiddenContainerUids } from '../src/layout/groups.ts';
import { loadPlanDocument, renderYaml, type PlanDocument } from '../src/file/index.ts';
import { loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-04T10:00:00Z');
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64), D = 'd'.repeat(64), E = 'e'.repeat(64), F = 'f'.repeat(64);
const seed = (): PlanDocument => {
  const result = loadYaml(planWith(`  - id: AB\n    uid: '${A}'\n    name: Main work\n    goal: S2\n    groups:\n      - { uid: '${C}', name: First box }\n      - { uid: '${D}', name: Child box, parent: '${C}' }\n    steps:\n      - { id: S1, title: Prepare, uid: '${E}', group: '${C}' }\n      - { id: S2, title: Finish, uid: '${F}', group: '${D}', requires: S1 }\n  - id: CD\n    uid: '${B}'\n    name: Secondary\n    goal: S3\n    steps:\n      - { id: S3, title: External, requires: S2 }\n`),NOW);
  if (!result.ok || !result.document) throw new Error(result.issues.map((i)=>`${i.code}: ${JSON.stringify(i.params)}`).join('; '));
  return result.document;
};
const move = (doc: PlanDocument, ops: EditOp[]) => planEdit(doc, ops, {now:NOW});

describe('AP2_SUBOBJ_MODELO: hierarchy canonical validation, UID, independent progress', () => {
  it('loads normalized nested groups, path and immutable references', () => {
    const doc=seed();
    expect(doc.lines[0]!.groups).toHaveLength(2);
    expect(groupPath(doc,F).map((g)=>g.uid)).toEqual([C,D]);
    expect(doc.lines[0]!.steps[1]!.requires).toBe('S1');
    expect(hierarchyIssues(doc)).toEqual([]);
  });
  it('YAML export/import preserves group and step UIDs and orders', () => {
    const doc=seed();
    doc.lines[0]!.groups![0]!.order=3;
    doc.lines[0]!.steps[0]!.order=4;
    const yaml=renderYaml(doc);
    const result=loadYaml(yaml,NOW);
    expect(result.ok).toBe(true);
    expect(result.document!.lines[0]!.groups).toEqual(doc.lines[0]!.groups);
    expect(result.document!.lines[0]!.steps[0]!.group).toBe(C);
    expect(result.document!.lines[0]!.steps[0]!.order).toBe(4);
  });
  it('an empty group is not considered complete', () => {
    const doc=seed();
    const result=move(doc,[{op:'group.create',line:A,uid:'g'.repeat(64),group:{name:'Empty box'}}]);
    expect(result.ok).toBe(true);
    const agg=groupAggregates(result.load!.document!, new Set([E,F]));
    expect(agg.get(C)).toMatchObject({done:2,total:2,complete:true,percent:100});
    expect(agg.get('g'.repeat(64))).toMatchObject({done:0,total:0,complete:false,empty:true,percent:null});
  });
  it('detects arbitrary-depth containment cycles independently of dependency graph', () => {
    const doc=seed();doc.lines[0]!.groups![0]!.parent=D;
    const check=loadPlanDocument(doc,{now:NOW});
    expect(check.ok).toBe(false);
    expect(check.issues.some((i)=>i.code==='edit-invalid'&&i.params['field']==='parent')).toBe(true);
  });
  it('rejects references to groups in another line', () => {
    const doc=seed();doc.lines[1]!.steps[0]!.group=C;
    expect(loadPlanDocument(doc,{now:NOW}).ok).toBe(false);
  });
  it('rejects collisions with existing UIDs', () => {
    const doc=seed();doc.lines[0]!.groups![0]!.uid=E;
    expect(hierarchyIssues(doc).some((i)=>i.params['field']==='uid')).toBe(true);
  });
});

describe('AP2_SUBOBJ_EDITOR: transactional UID-preserving edits', () => {
  it('creates nested subbox and moves task without changing external dependencies',()=>{
    const doc=seed();
    const result=move(doc,[{op:'group.create',uid:'g'.repeat(64),line:A,group:{name:'Subbox',parent:D}},{op:'step.move',uid:E,line:A,group:'g'.repeat(64)}]);
    expect(result.ok).toBe(true);
    expect(groupPath(result.load!.document!,E).map((g)=>g.uid)).toEqual([C,D,'g'.repeat(64)]);
    expect(result.load!.document!.lines[1]!.steps[0]!.requires).toBe('S2');
  });
  it('moves a subtree between lines, preserving UIDs, references and completion records',()=>{
    const doc=seed();const result=move(doc,[{op:'group.move',uid:C,line:B}]);
    expect(result.ok).toBe(true);
    const moved=result.load!.document!;
    expect(moved.lines[0]!.steps).toHaveLength(0);
    expect(moved.lines[0]!.goal).toBeUndefined();
    expect(groupPath(moved,F).map((g)=>g.uid)).toEqual([C,D]);
    expect(moved.lines[1]!.steps.find((s)=>s.id==='S3')!.requires).toBe('S2');
    expect(moved.lines[1]!.steps.find((s)=>s.id==='S1')!.uid).toBe(E);
  });
  it('rejects moving a parent into its descendant',()=>{
    const r=move(seed(),[{op:'group.move',uid:C,line:A,parent:D}]);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i)=>i.code==='edit-invalid')).toBe(true);
  });
  it('reorders all sibling steps/groups without altering logical requirements',()=>{
    const r=move(seed(),[{op:'group.reorder',line:A,parent:C,order:[E,D]}]);
    expect(r.ok).toBe(true);
    expect(hierarchyChildren(r.load!.document!.lines[0]!,C).map((n)=>n.uid)).toEqual([E,D]);
    expect(r.load!.document!.lines[0]!.steps.find((s)=>s.id==='S2')!.requires).toBe('S1');
  });
  it('promotes direct children when their group is removed',()=>{
    const r=move(seed(),[{op:'group.delete',uid:C}]);
    expect(r.ok).toBe(true);
    expect(groupPath(r.load!.document!,F).map((g)=>g.uid)).toEqual([D]);
    expect(r.edit.deletedSteps).toEqual([]);
  });
  it('validates untrusted edit request shapes and exhaustive reorder',()=>{
    expect(checkEditOps([{op:'group.move',uid:C,line:B,parent:'invalid'}]).ok).toBe(false);
    expect(applyEdits(seed(),[{op:'group.reorder',line:A,parent:C,order:[E]}]).issues).not.toEqual([]);
  });
  it('collapsing one group only changes visibility, never state or dependency edges',()=>{
    const doc=seed();
    expect(hiddenContainerUids(doc,new Set([C]))).toEqual(new Set([C,D]));
    expect(groupDescendants(doc.lines[0]!,C)).toEqual(new Set([C,D]));
    expect(doc.lines[1]!.steps[0]!.requires).toBe('S2');
  });
});
