import type { DeclaredState, PlanDefinition } from '../model.ts';
import { stripStates } from './docTools.ts';
import type { PlanDocument, TabDoc } from './document.ts';

/**
 * A plan file carries more than what the plan document stores: the tabs (their own table), the
 * tabs of every line (another table) and the declared progress of the steps («state»: the
 * progress table). This splits an uploaded file into those parts, and joins them back for
 * downloads (see renderYaml).
 */

export interface SplitPlan {
  /** The plan document as stored (no tabs, no states) */
  document: PlanDocument;
  tabs: TabDoc[];
  /** Line uid → tab uids */
  lineTabs: Record<string, string[]>;
  /** Step uid → declared progress (only the steps that declare one) */
  states: Record<string, DeclaredState>;
}

export function splitDocument(doc: PlanDocument, def: PlanDefinition): SplitPlan {
  const tabs = (doc.tabs ?? []).map((t) => ({ ...t }));
  const keyToUid = new Map(tabs.map((t) => [t.id, t.uid]));
  const lineTabs: Record<string, string[]> = {};
  for (const l of doc.lines) {
    const uids = (l.tabs ?? []).map((k) => keyToUid.get(k)).filter((u): u is string => !!u);
    if (uids.length) lineTabs[l.uid] = [...new Set(uids)];
  }
  const states: Record<string, DeclaredState> = {};
  for (const t of def.tasks) if (t.declared) states[t.uid] = t.declared;
  const document = structuredClone(doc);
  delete document.tabs;
  for (const l of document.lines) delete l.tabs;
  stripStates(document);
  return { document, tabs, lineTabs, states };
}

/** Uids of every step of a definition (series instances included) */
export function stepUidsOf(def: PlanDefinition): Set<string> {
  return new Set(def.tasks.map((t) => t.uid));
}
