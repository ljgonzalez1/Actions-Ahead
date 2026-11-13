import type { LocaleInfo } from '@plan/config';

interface LandingMessages {
  tour: string;
  heading: string;
  intro: string;
  demo: string;
  views: Record<'diagram' | 'board' | 'calendar', { body: string; alt: string }>;
}

const messages: Record<LocaleInfo['language'], LandingMessages> = {
  en: {
    tour: 'Explore the views', heading: 'See how a plan comes together',
    intro: 'Follow a community garden plan from its first tasks to planting day. Each view shows the same work from a different angle.',
    demo: 'Community garden demo',
    views: {
      diagram: { body: 'See how the steps connect across lines. Find the work that can start and what depends on it.', alt: 'Community garden diagram with connected steps in three lines' },
      board: { body: 'See what is to do, in progress and done. Open any card to check its details and requirements.', alt: 'Community garden Kanban board with cards in To do, Doing and Done' },
      calendar: { body: 'See appointments, dated tasks and deadlines together. Look ahead to a future month or open an event to see its details.', alt: 'Monthly calendar showing scheduled community garden activities' },
    },
  },
  es: {
    tour: 'Explorar las vistas', heading: 'Así toma forma un plan',
    intro: 'Recorre el plan de un huerto comunitario desde las primeras tareas hasta el día de plantar. Cada vista muestra el mismo trabajo desde otra perspectiva.',
    demo: 'Ejemplo de un huerto comunitario',
    views: {
      diagram: { body: 'Mira cómo se conectan los pasos entre líneas. Identifica qué puedes empezar y qué depende de ello.', alt: 'Diagrama del huerto comunitario con pasos conectados en tres líneas' },
      board: { body: 'Revisa qué queda por hacer, qué está en curso y qué terminaste. Abre una tarjeta para consultar sus detalles y requisitos.', alt: 'Tablero Kanban del huerto comunitario con tarjetas por hacer, haciendo y completadas' },
      calendar: { body: 'Revisa citas, tareas con fecha y plazos en un solo lugar. Avanza a otro mes o abre un evento para ver sus detalles.', alt: 'Calendario mensual con actividades programadas del huerto comunitario' },
    },
  },
  pt: {
    tour: 'Explorar as visualizações', heading: 'Veja como um plano ganha forma',
    intro: 'Acompanhe o plano de uma horta comunitária das primeiras tarefas ao dia do plantio. Cada visualização mostra o mesmo trabalho de uma perspectiva diferente.',
    demo: 'Exemplo de uma horta comunitária',
    views: {
      diagram: { body: 'Veja como as etapas se conectam entre as linhas. Descubra o que pode começar e o que depende de cada etapa.', alt: 'Diagrama da horta comunitária com etapas conectadas em três linhas' },
      board: { body: 'Confira o que está por fazer, em andamento ou concluído. Abra um cartão para consultar detalhes e requisitos.', alt: 'Quadro Kanban da horta comunitária com cartões a fazer, em andamento e concluídos' },
      calendar: { body: 'Veja compromissos, tarefas com data e prazos juntos. Avance para outro mês ou abra um evento para ver seus detalhes.', alt: 'Calendário mensal com atividades programadas da horta comunitária' },
    },
  },
};

export function landingMessages(locale: string): LandingMessages {
  return messages[locale.slice(0, 2) as LocaleInfo['language']] ?? messages.en;
}
