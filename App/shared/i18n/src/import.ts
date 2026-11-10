interface ImportMessages {
  saveYaml: string;
  viewAll: string;
  before: string;
  after: string;
  removeLines: string;
  draftPending: string;
  draftError: string;
  draftConflict: string;
  draftReview: string;
  partial: string;
  useServerDraft: string;
  saveLocalDraft: string;
  targets: Record<'plan' | 'line' | 'step' | 'tab' | 'timeline', string>;
}

const en: ImportMessages = {
  saveYaml: 'Save the YAML as UTF-8 plain text without Markdown fences. A single file can be named tasks.yaml. If the editor added .txt, remove only that final extension. Select all numbered parts together.',
  viewAll: 'View all', before: 'Previous value', after: 'Proposed value', removeLines: 'I confirm the removal of the listed lines and their contents.',
  draftPending: 'Draft saved on this device. Synchronisation is pending.', draftError: 'The draft could not be saved on this device.',
  draftConflict: 'Another device saved a newer draft. Choose which version to keep.', useServerDraft: 'Use synced draft', saveLocalDraft: 'Save this draft',
  draftReview: 'Review this draft before synchronising it.', partial: 'This file updates the supplied lines and steps. Omitted steps are kept.',
  targets: { plan: 'Plan', line: 'Line', step: 'Step', tab: 'Tab', timeline: 'Context date' },
};

const messages: Record<string, ImportMessages> = {
  en,
  es: {
    saveYaml: 'Guarda el YAML como texto plano UTF-8, sin las marcas de código de Markdown. Un archivo único puede llamarse tasks.yaml. Si el editor añadió .txt, quita solo esa última extensión. Selecciona todas las partes numeradas juntas.',
    viewAll: 'Ver todos', before: 'Valor anterior', after: 'Valor propuesto', removeLines: 'Confirmo que se eliminen las líneas indicadas y su contenido.',
    draftPending: 'Borrador guardado en este dispositivo. La sincronización está pendiente.', draftError: 'No se pudo guardar el borrador en este dispositivo.',
    draftConflict: 'Otro dispositivo guardó un borrador más reciente. Elige qué versión conservar.', useServerDraft: 'Usar borrador sincronizado', saveLocalDraft: 'Guardar este borrador',
    draftReview: 'Revisa este borrador antes de sincronizarlo.', partial: 'Este archivo actualiza las líneas y los pasos indicados. Los pasos omitidos se conservan.',
    targets: { plan: 'Plan', line: 'Línea', step: 'Paso', tab: 'Pestaña', timeline: 'Fecha de contexto' },
  },
  pt: {
    saveYaml: 'Salve o YAML como texto simples UTF-8, sem os delimitadores de código do Markdown. Um arquivo único pode se chamar tasks.yaml. Se o editor acrescentou .txt, remova apenas essa última extensão. Selecione todas as partes numeradas juntas.',
    viewAll: 'Ver tudo', before: 'Valor anterior', after: 'Valor proposto', removeLines: 'Confirmo a remoção das linhas indicadas e de seu conteúdo.',
    draftPending: 'Rascunho salvo neste dispositivo. A sincronização está pendente.', draftError: 'Não foi possível salvar o rascunho neste dispositivo.',
    draftConflict: 'Outro dispositivo salvou um rascunho mais recente. Escolha qual versão manter.', useServerDraft: 'Usar rascunho sincronizado', saveLocalDraft: 'Salvar este rascunho',
    draftReview: 'Revise este rascunho antes de sincronizá-lo.', partial: 'Este arquivo atualiza as linhas e etapas indicadas. As etapas omitidas são preservadas.',
    targets: { plan: 'Plano', line: 'Linha', step: 'Etapa', tab: 'Aba', timeline: 'Data de contexto' },
  },
  fr: {
    saveYaml: 'Enregistrez le YAML en texte brut UTF-8, sans les délimiteurs de code Markdown. Un fichier unique peut se nommer tasks.yaml. Si votre éditeur a ajouté .txt, supprimez seulement cette dernière extension. Sélectionnez toutes les parties numérotées ensemble.',
    viewAll: 'Tout afficher', before: 'Valeur précédente', after: 'Valeur proposée', removeLines: 'Je confirme la suppression des lignes indiquées et de leur contenu.',
    draftPending: 'Brouillon enregistré sur cet appareil. La synchronisation est en attente.', draftError: 'Le brouillon n’a pas pu être enregistré sur cet appareil.',
    draftConflict: 'Un autre appareil a enregistré un brouillon plus récent. Choisissez la version à garder.', useServerDraft: 'Utiliser le brouillon synchronisé', saveLocalDraft: 'Enregistrer ce brouillon',
    draftReview: 'Vérifiez ce brouillon avant de le synchroniser.', partial: 'Ce fichier actualise les lignes et les étapes indiquées. Les étapes omises sont conservées.',
    targets: { plan: 'Plan', line: 'Ligne', step: 'Étape', tab: 'Onglet', timeline: 'Date de contexte' },
  },
  it: {
    saveYaml: 'Salva lo YAML come testo semplice UTF-8, senza i delimitatori di codice Markdown. Un singolo file può chiamarsi tasks.yaml. Se l’editor ha aggiunto .txt, rimuovi solo l’ultima estensione. Seleziona insieme tutte le parti numerate.',
    viewAll: 'Mostra tutto', before: 'Valore precedente', after: 'Valore proposto', removeLines: 'Confermo l’eliminazione delle linee indicate e del loro contenuto.',
    draftPending: 'Bozza salvata su questo dispositivo. La sincronizzazione è in attesa.', draftError: 'Non è stato possibile salvare la bozza su questo dispositivo.',
    draftConflict: 'Un altro dispositivo ha salvato una bozza più recente. Scegli quale versione conservare.', useServerDraft: 'Usa la bozza sincronizzata', saveLocalDraft: 'Salva questa bozza',
    draftReview: 'Controlla la bozza prima di sincronizzarla.', partial: 'Questo file aggiorna le linee e le attività indicate. Le attività omesse vengono conservate.',
    targets: { plan: 'Piano', line: 'Linea', step: 'Attività', tab: 'Scheda', timeline: 'Data di contesto' },
  },
  hi: {
    saveYaml: 'YAML को Markdown कोड चिह्नों के बिना UTF-8 सादे पाठ में सहेजें। एकल फ़ाइल का नाम tasks.yaml रख सकते हैं। अगर संपादक ने .txt जोड़ा है तो केवल अंतिम एक्सटेंशन हटाएँ। सभी क्रमांकित हिस्से एक साथ चुनें।',
    viewAll: 'सभी देखें', before: 'पिछला मान', after: 'प्रस्तावित मान', removeLines: 'मैं बताई गई पंक्तियों और उनकी सामग्री को हटाने की पुष्टि करता हूँ।',
    draftPending: 'ड्राफ़्ट इस डिवाइस पर सहेजा गया है। सिंक बाकी है।', draftError: 'इस डिवाइस पर ड्राफ़्ट नहीं सहेजा जा सका।',
    draftConflict: 'दूसरे डिवाइस पर नया ड्राफ़्ट सहेजा गया है। चुनें कि कौन-सा संस्करण रखना है।', useServerDraft: 'सिंक किया हुआ ड्राफ़्ट इस्तेमाल करें', saveLocalDraft: 'यह ड्राफ़्ट सहेजें',
    draftReview: 'इस ड्राफ़्ट को सिंक करने से पहले उसकी समीक्षा करें।', partial: 'यह फ़ाइल बताई गई पंक्तियों और चरणों को अपडेट करती है। छोड़े गए चरण बने रहते हैं।',
    targets: { plan: 'योजना', line: 'पंक्ति', step: 'चरण', tab: 'टैब', timeline: 'संदर्भ की तारीख' },
  },
};

export function importMessages(locale: string): ImportMessages {
  return messages[locale.toLowerCase().split(/[-_]/)[0] ?? ''] ?? en;
}
