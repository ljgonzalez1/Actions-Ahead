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
  fr: {
    title: 'Corriger la progression', blockers: 'Qu’est-ce qui empêche cette étape d’avancer ?', affected: 'Autres étapes touchées', reason: 'Motif de la correction',
    unavailable: 'Résolvez les prérequis indiqués avant d’appliquer la modification.', refresh: 'Examiner à nouveau', pause: 'Le minuteur restera en pause jusqu’à sa reprise.',
    resume: 'Reprendre le minuteur', scope: 'Règles à approuver', timer: 'Minuteur programmé', stage: 'Phase', moreCauses: 'D’autres causes se trouvent en amont.',
    event: 'Bloqué par un événement', exclusive: 'Groupe exclusif occupé', overlap: 'Événements exclusifs qui se chevauchent',
  },
  pt: {
    title: 'Corrigir progresso', blockers: 'O que impede esta etapa de avançar?', affected: 'Outras etapas afetadas', reason: 'Motivo da correção',
    unavailable: 'Resolva os requisitos indicados antes de aplicar a alteração.', refresh: 'Revisar novamente', pause: 'O temporizador ficará pausado até ser retomado.',
    resume: 'Retomar temporizador', scope: 'Regras a aprovar', timer: 'Temporizador programado', stage: 'Fase', moreCauses: 'Há outras causas nos requisitos anteriores.',
    event: 'Bloqueado por um evento', exclusive: 'Grupo exclusivo ocupado', overlap: 'Eventos exclusivos sobrepostos',
  },
  it: {
    title: 'Correggi avanzamento', blockers: 'Che cosa blocca questa attività?', affected: 'Altre attività interessate', reason: 'Motivo della correzione',
    unavailable: 'Risolvi i requisiti indicati prima di applicare la modifica.', refresh: 'Verifica di nuovo', pause: 'Il timer resterà in pausa fino alla ripresa.',
    resume: 'Riprendi timer', scope: 'Regole da approvare', timer: 'Timer programmato', stage: 'Fase', moreCauses: 'Ci sono altre cause a monte.',
    event: 'Bloccato da un evento', exclusive: 'Gruppo esclusivo occupato', overlap: 'Eventi esclusivi sovrapposti',
  },
  hi: {
    title: 'प्रगति सुधारें', blockers: 'इस चरण को क्या रोक रहा है?', affected: 'अन्य प्रभावित चरण', reason: 'सुधार का कारण',
    unavailable: 'बदलाव लागू करने से पहले दी गई आवश्यकताएँ पूरी करें।', refresh: 'फिर समीक्षा करें', pause: 'आपके दोबारा शुरू करने तक टाइमर रुका रहेगा।',
    resume: 'टाइमर फिर शुरू करें', scope: 'स्वीकृति के लिए नियम', timer: 'निर्धारित टाइमर', stage: 'स्तर', moreCauses: 'पहले के चरणों में और कारण हैं।',
    event: 'इवेंट के कारण अवरुद्ध', exclusive: 'अनन्य समूह व्यस्त है', overlap: 'एक ही समय के अनन्य इवेंट',
  },
} satisfies Record<LocaleInfo['language'], Record<string, string>>;

export function correctionMessages(locale: string) {
  return copy[locale.slice(0, 2) as LocaleInfo['language']] ?? copy.en;
}
