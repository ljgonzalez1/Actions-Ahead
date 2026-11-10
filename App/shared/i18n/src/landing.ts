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
  fr: {
    tour: 'Explorer les vues', heading: 'Voyez comment un plan prend forme',
    intro: 'Suivez le plan d’un jardin partagé, des premières tâches au jour des plantations. Chaque vue présente le même travail sous un angle différent.',
    demo: 'Exemple de jardin partagé',
    views: {
      diagram: { body: 'Voyez comment les étapes se relient entre les lignes. Repérez ce qui peut commencer et ce qui en dépend.', alt: 'Diagramme du jardin partagé avec des étapes reliées sur trois lignes' },
      board: { body: 'Retrouvez les tâches à faire, en cours et terminées. Ouvrez une carte pour consulter ses détails et ses prérequis.', alt: 'Tableau Kanban du jardin partagé avec les cartes à faire, en cours et terminées' },
      calendar: { body: 'Retrouvez les rendez-vous, les tâches datées et les échéances. Avancez jusqu’à un autre mois ou ouvrez un événement pour consulter ses détails.', alt: 'Calendrier mensuel des activités prévues pour le jardin partagé' },
    },
  },
  it: {
    tour: 'Esplora le viste', heading: 'Scopri come prende forma un piano',
    intro: 'Segui il piano di un orto di quartiere dalle prime attività al giorno della semina. Ogni vista mostra lo stesso lavoro da una prospettiva diversa.',
    demo: 'Esempio di un orto di quartiere',
    views: {
      diagram: { body: 'Osserva come si collegano le attività tra le linee. Individua cosa puoi iniziare e quali attività ne dipendono.', alt: 'Diagramma dell’orto di quartiere con attività collegate su tre linee' },
      board: { body: 'Controlla le attività da fare, in corso e completate. Apri una scheda per vedere dettagli e requisiti.', alt: 'Bacheca Kanban dell’orto di quartiere con schede da fare, in corso e completate' },
      calendar: { body: 'Riunisci appuntamenti, attività con data e scadenze. Passa a un altro mese o apri un evento per vederne i dettagli.', alt: 'Calendario mensile delle attività programmate per l’orto di quartiere' },
    },
  },
  hi: {
    tour: 'अलग-अलग दृश्य देखें', heading: 'देखें कि योजना कैसे बनती है',
    intro: 'सामुदायिक बगीचे की योजना को शुरुआती कामों से रोपाई के दिन तक देखें। हर दृश्य वही काम एक अलग तरीके से दिखाता है।',
    demo: 'सामुदायिक बगीचे का उदाहरण',
    views: {
      diagram: { body: 'देखें कि अलग-अलग लाइनों के चरण कैसे जुड़े हैं। पता करें कि कौन-सा काम शुरू हो सकता है और किसे उसके पूरा होने का इंतज़ार है।', alt: 'तीन लाइनों में जुड़े चरणों वाला सामुदायिक बगीचे का आरेख' },
      board: { body: 'बाकी, जारी और पूरे हो चुके काम देखें। विवरण और ज़रूरी शर्तें देखने के लिए कार्ड खोलें।', alt: 'बाकी, जारी और पूरे हो चुके कामों वाला सामुदायिक बगीचे का कानबान बोर्ड' },
      calendar: { body: 'मुलाकातें, तय तारीख वाले काम और अंतिम तारीखें एक साथ देखें। आगे के महीने में जाएँ या किसी इवेंट का विवरण खोलें।', alt: 'सामुदायिक बगीचे की तय गतिविधियों का मासिक कैलेंडर' },
    },
  },
};

export function landingMessages(locale: string): LandingMessages {
  return messages[locale.slice(0, 2) as LocaleInfo['language']] ?? messages.en;
}
