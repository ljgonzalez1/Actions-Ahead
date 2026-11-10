import type { LinePriority } from '@plan/config';
import type { Messages } from '@plan/i18n';
import type { EventStatus } from '@plan/core';

const labels = {
  en: { failed: 'Failed', cancelled: 'Cancelled', outside: 'Off route', conflict: 'Time conflict', doing: 'Doing', done: 'Done', todo: 'To do', waiting: 'Waiting' },
  es: { failed: 'Fallidos', cancelled: 'Cancelados', outside: 'Fuera de ruta', conflict: 'Conflicto temporal', doing: 'Haciendo', done: 'Hechos', todo: 'Sin hacer', waiting: 'En espera' },
  fr: { failed: 'Échoués', cancelled: 'Annulés', outside: 'Hors parcours', conflict: 'Conflit d’horaire', doing: 'En cours', done: 'Terminés', todo: 'À faire', waiting: 'En attente' },
  pt: { failed: 'Com falha', cancelled: 'Cancelados', outside: 'Fora da rota', conflict: 'Conflito de horário', doing: 'Em andamento', done: 'Concluídos', todo: 'A fazer', waiting: 'Em espera' },
} satisfies Record<string, Record<EventStatus, string>>;

export function eventLabels(locale: string): Record<EventStatus, string> {
  const language = locale.slice(0, 2);
  return labels[language as keyof typeof labels] ?? labels.en;
}

const newPriorities = {
  en: { very_high: 'Very high', low: 'Low', inherit: 'Inherit' },
  es: { very_high: 'Muy alta', low: 'Baja', inherit: 'Heredar' },
  fr: { very_high: 'Très élevée', low: 'Basse', inherit: 'Hériter' },
  pt: { very_high: 'Muito alta', low: 'Baixa', inherit: 'Herdar' },
} as const;

export function priorityLabel(messages: Messages, locale: string, level: LinePriority | ''): string {
  const words = newPriorities[locale.slice(0, 2) as keyof typeof newPriorities] ?? newPriorities.en;
  if (!level) return words.inherit;
  if (level === 'very_high' || level === 'low') return words[level];
  return messages.priority.names[level];
}
