import type { LocaleInfo } from '@plan/config';

const copy = {
  en: {
    title: 'Correct progress', blockers: 'What is holding up this step?', affected: 'Other steps affected', reason: 'Reason for the correction',
    unavailable: 'Resolve the requirements below before making this change.', refresh: 'Review again', pause: 'The timer will stay paused until you resume it.',
    resume: 'Resume timer', scope: 'Rules to approve', timer: 'Scheduled timer', stage: 'Stage', moreCauses: 'There are more causes upstream.',
    event: 'Blocked by an event', exclusive: 'Exclusive group occupied', overlap: 'Overlapping exclusive events',
  },
  es: {
    title: 'Corregir progreso', blockers: '¿Qué impide avanzar en este paso?', affected: 'Otros pasos afectados', reason: 'Motivo de la corrección',
    unavailable: 'Resuelve los requisitos indicados antes de aplicar el cambio.', refresh: 'Revisar de nuevo', pause: 'El temporizador quedará en pausa hasta que lo reanudes.',
    resume: 'Reanudar temporizador', scope: 'Reglas que requieren aprobación', timer: 'Temporizador programado', stage: 'Etapa', moreCauses: 'Hay más causas en los requisitos anteriores.',
    event: 'Bloqueado por un evento', exclusive: 'Grupo exclusivo ocupado', overlap: 'Eventos exclusivos solapados',
  },
  pt: {
    title: 'Corrigir progresso', blockers: 'O que impede esta etapa de avançar?', affected: 'Outras etapas afetadas', reason: 'Motivo da correção',
    unavailable: 'Resolva os requisitos indicados antes de aplicar a alteração.', refresh: 'Revisar novamente', pause: 'O temporizador ficará pausado até ser retomado.',
    resume: 'Retomar temporizador', scope: 'Regras a aprovar', timer: 'Temporizador programado', stage: 'Fase', moreCauses: 'Há outras causas nos requisitos anteriores.',
    event: 'Bloqueado por um evento', exclusive: 'Grupo exclusivo ocupado', overlap: 'Eventos exclusivos sobrepostos',
  },
} satisfies Record<LocaleInfo['language'], Record<string, string>>;

export function correctionMessages(locale: string) {
  return copy[locale.slice(0, 2) as LocaleInfo['language']] ?? copy.en;
}
