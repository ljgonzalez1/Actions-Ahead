import { describe, expect, it } from 'vitest';
import type { PlanDocument } from '@plan/core/file';
import { flatChildren, locationOptions, progressText, visibleChildren } from '../src/lib/groupHierarchy.ts';
import { groupLabels } from '../src/lib/groupLabels.ts';
const id=(x:string)=>x.repeat(64);
const seed=():PlanDocument => ({
  plan:{uid:id('p'),title:'Navigation'},
  lines:[{ uid:id('l'), id:'NAV',name:'Navigation', groups:[
    {uid:id('a'),name:'Parent',order:2}, {uid:id('b'),name:'Child',parent:id('a'),order:3}, {uid:id('c'),name:'Root',order:1},
  ],steps:[{uid:id('d'),id:'ONE',title:'One',group:id('b'),order:1},{uid:id('e'),id:'TWO',title:'Two',order:2}]}],
  timeline:[],tabs:[],format:8,
});
describe('nested hierarchy list navigation',()=>{
  it('renders mixed children in persistent sibling order and path depth',()=>{
    expect(flatChildren(seed().lines[0]!).map(x=>[x.name,x.depth])).toEqual([
      ['Root',0],['Parent',0],['Child',1],['One',2],['Two',0],
    ]);
  });
  it('collapses a subtree without losing sibling roots or its persistent child identities', () => {
    const original = flatChildren(seed().lines[0]!);
    const folded = visibleChildren(original, new Set([id('a')]));
    expect(folded.map((x) => x.name)).toEqual(['Root', 'Parent', 'Two']);
    expect(original.map((x) => x.name)).toEqual(['Root', 'Parent', 'Child', 'One', 'Two']);
    expect(visibleChildren(original, new Set()).map((x) => x.uid)).toEqual(original.map((x) => x.uid));
  });
  it('collapsing an inner container leaves its parent visible', () => {
    const rows = flatChildren(seed().lines[0]!);
    expect(visibleChildren(rows, new Set([id('b')])).map((x) => x.name)).toEqual(['Root', 'Parent', 'Child', 'Two']);
  });
  it('omits forbidden descendant destinations',()=>{
    const doc=seed();
    const opts=locationOptions(doc,id('l'),new Set([id('a'),id('b')]));
    expect(opts.map(x=>x.value)).toEqual([id('c')]);
    expect(opts[0]!.label).toContain('Root');
  });
  it('states empty containers explicitly and presents meaningful aggregated progress',()=>{
    expect(progressText(undefined)).toBe('0/0');
    expect(progressText({uid:id('a'),done:1,total:3,percent:100/3,empty:false,complete:false})).toBe('1/3 (33%)');
  });
  it('localized hierarchy labels contain every string required by the controls',()=>{
    for(const lang of ['es-CL','en-GB','fr-FR','pt-BR','it-IT','hi-IN']){
      const labels=groupLabels(lang);
      for(const val of Object.values(labels)) expect(val.length).toBeGreaterThan(0);
      expect(labels.move).toBeTruthy();expect(labels.collapse).toBeTruthy();
    }
  });
});
