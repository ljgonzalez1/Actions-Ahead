/** Native integration smoke suite: no Docker, npm registry, Vitest or browser required.
 * The same core edit operations execute on Node after TypeScript transformation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEdits } from '../shared/core/src/edit/ops.ts';
import { checkEditOps } from '../shared/core/src/edit/validate.ts';
import { hierarchyIssues, groupAggregates, groupPath, groupDescendants, hierarchyChildren, findGroup, doneUidsFromEvaluation } from '../shared/core/src/hierarchy.ts';
import { groupFrames, hiddenContainerUids } from '../shared/core/src/layout/groups.ts';
const uid = (char) => char.repeat(64);
const P=uid('p'), A=uid('a'), B=uid('b'), S=uid('s'), T=uid('t'), U=uid('u'), C=uid('c'), D=uid('d'), E=uid('e'), F=uid('f');
const plan=()=>({ plan:{ uid:P, title:'Nested test' }, lines:[
  { uid:A, id:'A', name:'First', groups:[{ uid:C, name:'Parent' }, {uid:D, name:'Child',parent:C}], steps:[{uid:S,id:'FIRST',title:'First step',group:C},{uid:T,id:'SECOND',title:'Second step',group:D,requires:'FIRST'}]},
  { uid:B, id:'B', name:'Second', steps:[{uid:U,id:'THIRD',title:'Third step',requires:'SECOND'}]},
],timeline:[],tabs:[]});
const exec=(doc, ...ops)=>{const res=applyEdits(doc,ops);assert.deepEqual(res.issues,[]);assert.deepEqual(hierarchyIssues(res.document),[]);return res.document;};
test('baseline, group UID path and dependency independence',()=>{
 const d=plan();assert.deepEqual(hierarchyIssues(d),[]);
 assert.deepEqual(groupPath(d,T).map(g=>g.uid),[C,D]);
 assert.equal(d.lines[0].steps[1].requires,'FIRST');
 assert.equal(groupDescendants(d.lines[0],C).size,2);
});
test('aggregates descendants exactly once, empty groups false',()=>{
 let d=plan();d=exec(d,{op:'group.create',uid:E,line:A,group:{name:'Empty'}});
 const m=groupAggregates(d,new Set([S]));
 assert.deepEqual([m.get(C).done,m.get(C).total,m.get(C).percent,m.get(C).complete],[1,2,50,false]);
 assert.deepEqual([m.get(E).done,m.get(E).total,m.get(E).percent,m.get(E).complete,m.get(E).empty],[0,0,null,false,true]);
 assert.deepEqual([groupAggregates(d,new Set([S,T])).get(C).complete],[true]);
});
test('create child and move existing step in same line, preserving UID and dependencies',()=>{
 let d=exec(plan(),{op:'group.create',uid:E,line:A,group:{name:'New nested',parent:D}}, {op:'step.move',uid:S,line:A,group:E});
 assert.equal(d.lines[0].steps[0].group,E);
 assert.deepEqual(groupPath(d,S).map(g=>g.uid),[C,D,E]);
 assert.equal(d.lines[1].steps[0].requires,'SECOND');
});
test('move group subtree across lines without changing task UID or external references',()=>{
 const d=exec(plan(),{op:'group.move',uid:C,line:B});
 assert.deepEqual(d.lines[0].steps.map(s=>s.uid),[]);
 assert.deepEqual(d.lines[1].steps.map(s=>s.uid),[U,S,T]);
 assert.deepEqual(d.lines[1].groups.map(g=>g.uid),[C,D]);
 assert.equal(d.lines[1].steps.find(s=>s.uid===T).requires,'FIRST');
 assert.equal(d.lines[1].steps.find(s=>s.uid===U).requires,'SECOND');
 assert.equal(d.lines[1].steps.find(s=>s.uid===S).uid,S);
});
test('moving group to descendant rejected before mutating original',()=>{
 const d=plan();const r=applyEdits(d,[{op:'group.move',uid:C,line:A,parent:D}]);
 assert.ok(r.issues.some(x=>x.code==='edit-invalid'));assert.equal(d.lines[0].groups[0].parent,undefined);
});
test('moving group to itself rejected',()=>{
 const r=applyEdits(plan(),[{op:'group.move',uid:C,line:A,parent:C}]);assert.ok(r.issues.length);
});
test('invalid missing parents and cycles detected without recursion',()=>{
 const d=plan();d.lines[0].groups[0].parent=D;
 assert.ok(hierarchyIssues(d).some(x=>String(x.params?.reason).includes('cycle')));
 d.lines[0].groups[0].parent=F;
 assert.ok(hierarchyIssues(d).some(x=>x.path?.at(-1)==='parent'));
});
test('global UID collision between group and step rejected',()=>{
 const d=plan();d.lines[0].groups[0].uid=S;
 assert.ok(hierarchyIssues(d).some(x=>x.path?.at(-1)==='uid'));
});
test('stable UID reorder of mixed group and step siblings',()=>{
 const d=exec(plan(),{op:'group.reorder',line:A,parent:C,order:[S,D]});
 assert.deepEqual(hierarchyChildren(d.lines[0],C).map(c=>c.uid),[S,D]);
});
test('sibling reorder with omissions/duplicates rejected',()=>{
 for(const order of [[S],[C,C]]){
  const r=applyEdits(plan(),[{op:'group.reorder',line:A,parent:null,order}]);assert.ok(r.issues.length);
 }
});
test('group deletion promotes children, without deleting step or progress',()=>{
 const d=exec(plan(),{op:'group.delete',uid:C});
 assert.equal(findGroup(d,C),null);
 assert.equal(d.lines[0].groups[0].parent,undefined);
 assert.equal(d.lines[0].steps.find(s=>s.uid===S).group,undefined);
 assert.deepEqual(groupPath(d,T).map(g=>g.uid),[D]);
});
test('line deletion with transfer keeps group UIDs and parent links',()=>{
 const d=exec(plan(),{op:'line.delete',uid:A,steps:'move',target:B});
 assert.deepEqual(d.lines[0].groups.map(g=>g.uid),[C,D]);
 assert.deepEqual(groupPath(d,T).map(g=>g.uid),[C,D]);
});
test('invalid references to group in another line rejected',()=>{
 const d=plan();d.lines[1].steps[0].group=C;
 assert.ok(hierarchyIssues(d).some(x=>x.params?.field==='group'));
});
test('validation rejects malformed group operations',()=>{
 assert.equal(checkEditOps([{op:'group.move',uid:C,line:B,parent:'bad'}]).ok,false);
 assert.equal(checkEditOps([{op:'group.reorder',line:A,order:[C,S]}]).ok,true);
 assert.equal(checkEditOps([{op:'group.create',line:A,group:{name:'New'}}]).ok,true);
});
test('closed groups hide descendants; reopening retrieves all IDs',()=>{
 const d=plan();
 assert.deepEqual(hiddenContainerUids(d,new Set([C])),new Set([C,D]));
 assert.deepEqual(hiddenContainerUids(d,new Set()),new Set());
});
test('render frames for nested + empty groups; keep original node positions',()=>{
 const d=exec(plan(),{op:'group.create',uid:E,line:A,group:{name:'Empty'}});
 const compiled={uid:P,uidToId:{[S]:'FIRST',[T]:'SECOND',[U]:'THIRD'}};
 const layout={rem:12,lanes:[{id:'A',x:100,y:0},{id:'B',x:500,y:0}],nodes:{FIRST:{x:200,y:100,w:80,h:45},SECOND:{x:350,y:200,w:80,h:45}},edges:[]};
 const before=structuredClone(layout);
 const frames=groupFrames(d,compiled,layout);
 assert.deepEqual(layout,before);
 assert.deepEqual(new Set(frames.map(f=>f.uid)),new Set([C,D,E]));
 const parent=frames.find(f=>f.uid===C),child=frames.find(f=>f.uid===D);
 assert.ok(parent.x<child.x&&parent.width>child.width);
 assert.ok(frames.find(f=>f.uid===E).width>0);
});
test('aggregates derive completion from evaluation without conflating group containment with requirements',()=>{
 const d=plan();const done=doneUidsFromEvaluation(d,{nodes:{FIRST:{done:true},SECOND:{done:false},THIRD:{done:true}}});
 assert.deepEqual(done,new Set([S,U]));
 assert.deepEqual([groupAggregates(d,done).get(C).done,groupAggregates(d,done).get(C).total],[1,2]);
});
test('deep group hierarchy 5000 levels without recursive stack overflow',()=>{
 const d=plan();const groups=[];let prev;
 for(let i=0;i<5000;i++) {const id=String(i).padStart(64,'0');groups.push({uid:id,name:'depth '+i,...(prev?{parent:prev}:{})});prev=id;}
 d.lines[0].groups=groups;d.lines[0].steps[0].group=prev;d.lines[0].steps[1].group=prev;
 assert.deepEqual(hierarchyIssues(d),[]);
 assert.equal(groupPath(d,S).length,5000);
 assert.equal(groupAggregates(d,new Set([S])).get(groups[0].uid).total,2);
});

test('generated JSON schema permits empty lines and carries nested UID containment', () => {
  const schema = JSON.parse(readFileSync(new URL('../data/schema/tasks.schema.json', import.meta.url), 'utf8'));
  const line = schema.properties.lines.items;
  assert.ok(line.required.includes('id'));
  assert.ok(line.required.includes('name'));
  assert.ok(!line.required.includes('goal'));
  assert.ok(line.properties.groups);
  assert.ok(line.properties.steps.items.properties.group);
});
