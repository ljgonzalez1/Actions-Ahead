import type { ActiveBlocker, CompiledPlan } from '@plan/core';

/** Extra localized labels for the v8 blocking editor and active-resource details. */
const TEXT = {
  es: { tab: 'Bloqueos y exclusividad', targets: 'Destinos bloqueados', reason: 'Motivo del bloqueo', when: 'Activación', doing: 'Mientras esté haciendo', window: 'Durante un intervalo', from: 'Inicio (incluido)', until: 'Fin (excluido)', xor: 'Grupo exclusivo XOR', xorHint: 'Solo un evento puede ocupar este grupo a la vez.', controller: 'Controlado por', occupied: 'Grupo ocupado', conflict: 'Conflicto de ocupación', untilLabel: 'Hasta' },
  en: { tab: 'Blocks and exclusivity', targets: 'Blocked destinations', reason: 'Block reason', when: 'Activation', doing: 'While doing', window: 'During a time window', from: 'Start (inclusive)', until: 'End (exclusive)', xor: 'Exclusive XOR group', xorHint: 'Only one event can occupy this group at a time.', controller: 'Controlled by', occupied: 'Occupied group', conflict: 'Occupancy conflict', untilLabel: 'Until' },
  fr: { tab: 'Blocages et exclusivité', targets: 'Destinations bloquées', reason: 'Motif', when: 'Activation', doing: 'Pendant la réalisation', window: 'Pendant une période', from: 'Début (inclus)', until: 'Fin (exclue)', xor: 'Groupe XOR exclusif', xorHint: 'Un seul événement peut occuper ce groupe.', controller: 'Contrôlé par', occupied: 'Groupe occupé', conflict: 'Conflit d’occupation', untilLabel: 'Jusqu’au' },
  pt: { tab: 'Bloqueios e exclusividade', targets: 'Destinos bloqueados', reason: 'Motivo do bloqueio', when: 'Ativação', doing: 'Enquanto em andamento', window: 'Durante um intervalo', from: 'Início (incluído)', until: 'Fim (excluído)', xor: 'Grupo exclusivo XOR', xorHint: 'Apenas um evento pode ocupar este grupo.', controller: 'Controlado por', occupied: 'Grupo ocupado', conflict: 'Conflito de ocupação', untilLabel: 'Até' },
} as const;

export function blockingLabels(locale: string) {
  const language = locale.split(/[-_]/, 1)[0];
  if (language === 'es') return TEXT.es;
  if (language === 'pt') return TEXT.pt;
  if (language === 'fr') return TEXT.fr;
  return TEXT.en;
}

export function blockingSummary(source: ActiveBlocker, plan: CompiledPlan, locale: string): string {
  const labels = blockingLabels(locale);
  const who = plan.nodes[source.controller]?.title ?? source.controller;
  const format = (iso: string) => new Date(iso).toLocaleString(locale.replace('_', '-'));
  const interval = source.from && source.until
    ? ` · ${labels.from} ${format(source.from)} – ${labels.untilLabel} ${format(source.until)}`
    : source.until ? ` · ${labels.untilLabel} ${format(source.until)}` : '';
  const detail = source.kind === 'event'
    ? `${labels.controller}: ${who}${source.reason ? ` · ${source.reason}` : ''}`
    : `${source.kind === 'xor-conflict' ? labels.conflict : labels.occupied}: ${source.group ?? ''} · ${who}`;
  return `${detail}${interval}`;
}
