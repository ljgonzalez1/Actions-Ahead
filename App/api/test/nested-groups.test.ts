import type { EditResponse, PlanResponse, UploadPreviewResponse } from '@plan/core';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

const U=Object.fromEntries(['plan','line1','line2','parent','child','step1','step2','external'].map((name)=>[name,uid(`groups-${name}`)])) as Record<string,string>;
const YAML=`format: 8
plan:
  uid: ${U.plan}
  title: Grupos anidados
lines:
  - uid: ${U.line1}
    id: AA
    name: Línea inicial
    goal: TWO
    groups:
      - { uid: ${U.parent}, name: Grupo raíz }
      - { uid: ${U.child}, name: Grupo hijo, parent: ${U.parent} }
    steps:
      - { uid: ${U.step1}, id: ONE, title: Primera, group: ${U.parent}, state: done }
      - { uid: ${U.step2}, id: TWO, title: Segunda, group: ${U.child}, requires: ONE }
  - uid: ${U.line2}
    id: BB
    name: Línea destino
    goal: THREE
    steps:
      - { uid: ${U.external}, id: THREE, title: Externa, requires: TWO }
`;
let app:TestApp, client:Client;
const snapshot=()=>client.ok<PlanResponse>(client.get('/api/plan'));
const edit=async (ops:unknown[])=>{
 const p=await snapshot();
 return client.post('/api/plan/edit',{rev:p.rev,ops});
};
beforeEach(async()=>{
 app=await startApp();client=await app.login(ANA);
 const preview=await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview',{text:YAML}));
 expect((await client.post('/api/plan/upload/apply',{text:YAML,token:preview.token})).statusCode).toBe(200);
});
afterEach(async()=>app.close());
describe('API: UID-addressed nested groups and persistent progress',()=>{
 it('imports nested groups and preserves completed step state',async()=>{
  const p=await snapshot();
  expect(p.document.lines[0]?.groups).toHaveLength(2);
  expect(p.nodes[U.step1!]?.checked).toBe(true);
 });
 it('moves a subtree to a different line, retaining UIDs, requirements and progress',async()=>{
  const response=await edit([{op:'group.move',uid:U.parent,line:U.line2}]);
  expect(response.statusCode).toBe(200);
  const snap=await snapshot();
  expect(snap.document.lines[1]?.groups?.map(x=>x.uid)).toEqual([U.parent,U.child]);
  expect(snap.document.lines[1]?.steps.map(x=>x.uid)).toEqual(expect.arrayContaining([U.step1,U.step2,U.external]));
  expect(snap.nodes[U.step1!]?.checked).toBe(true);
  expect(snap.document.lines[1]?.steps.find(x=>x.uid===U.external)?.requires).toBe('TWO');
 });
 it('rejects cycles in an edit batch without changing existing plan',async()=>{
  const before=await snapshot();
  const response=await edit([{op:'group.move',uid:U.parent,line:U.line1,parent:U.child}]);
  expect(response.statusCode).toBeGreaterThanOrEqual(400);
  const after=await snapshot();
  expect(after.rev).toBe(before.rev);
  expect(after.document.lines[0]?.groups?.[0]?.parent).toBeUndefined();
 });
 it('reorders mixed child types through the API and exports the order to YAML',async()=>{
  const response=await edit([{op:'group.reorder',line:U.line1,parent:U.parent,order:[U.child,U.step1]}]);
  expect(response.statusCode).toBe(200);
  const snap=await snapshot();
  expect(snap.document.lines[0]?.groups?.find(x=>x.uid===U.child)?.order).toBe(1);
  expect(snap.document.lines[0]?.steps.find(x=>x.uid===U.step1)?.order).toBe(2);
  const exportResponse=await client.get('/api/plan/yaml');
  expect(exportResponse.statusCode).toBe(200);
  expect(exportResponse.body).toContain(U.child!);
  expect(exportResponse.body).toContain('order: 1');
 });
 it('group deletion promotes children, never deletes a completed step',async()=>{
  const response=await edit([{op:'group.delete',uid:U.parent}]);
  expect(response.statusCode).toBe(200);
  const snap=await snapshot();
  expect(snap.document.lines[0]?.groups).toHaveLength(1);
  expect(snap.document.lines[0]?.groups?.[0]?.parent).toBeUndefined();
  expect(snap.document.lines[0]?.steps.find(x=>x.uid===U.step1)?.group).toBeUndefined();
  expect(snap.nodes[U.step1!]?.checked).toBe(true);
 });
 it('rejects conflicting revision and retains canonical hierarchy',async()=>{
  const p=await snapshot();
  await client.ok<EditResponse>(client.post('/api/plan/edit',{rev:p.rev,ops:[{op:'group.update',uid:U.parent,set:{name:'Renamed'}}]}));
  const conflict=await client.post('/api/plan/edit',{rev:p.rev,ops:[{op:'group.move',uid:U.child,line:U.line2}]});
  expect(conflict.statusCode).toBe(409);
  expect((await snapshot()).document.lines[0]?.groups?.find(g=>g.uid===U.child)?.parent).toBe(U.parent);
 });
});
