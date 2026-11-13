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
};

export function importMessages(locale: string): ImportMessages {
  return messages[locale.toLowerCase().split(/[-_]/)[0] ?? ''] ?? en;
}
