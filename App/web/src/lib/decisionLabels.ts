/** Accessible decision controls, including reversible exclusions (all shipped interface languages). */
export interface DecisionLabels {
  discard: string;
  restore: string;
  confirmDiscard: string;
  confirmSwitch: string;
  impact: string;
  selectionMode: string;
  single: string;
  multiple: string;
  reduceWarning: string;
}

const TEXT: Record<string, DecisionLabels> = {
  en: { discard: 'Discard', restore: 'Restore', confirmDiscard: 'Discard this route?', confirmSwitch: 'Change selected route?', impact: 'This route will become unavailable. Previous progress is retained; you can restore the route.', selectionMode: 'Selection mode', single: 'Single route', multiple: 'Multiple routes', reduceWarning: 'Deselect the additional routes before switching to a single choice. Your selections will not be erased.' },
  es: { discard: 'Descartar', restore: 'Restaurar', confirmDiscard: '¿Descartar esta ruta?', confirmSwitch: '¿Cambiar la ruta elegida?', impact: 'Esta ruta dejará de estar disponible. Se conservará el progreso anterior y podrás restaurarla.', selectionMode: 'Tipo de selección', single: 'Una ruta', multiple: 'Varias rutas', reduceWarning: 'Desmarca las rutas adicionales antes de cambiar a una sola opción. No se borrarán tus elecciones.' },
  pt: { discard: 'Descartar', restore: 'Restaurar', confirmDiscard: 'Descartar esta rota?', confirmSwitch: 'Alterar a rota escolhida?', impact: 'Esta rota deixará de estar disponível. O progresso anterior será preservado e a rota poderá ser restaurada.', selectionMode: 'Modo de seleção', single: 'Uma rota', multiple: 'Várias rotas', reduceWarning: 'Desmarque as rotas adicionais antes de mudar para escolha única. As escolhas não serão apagadas.' },
  fr: { discard: 'Écarter', restore: 'Restaurer', confirmDiscard: 'Écarter cette voie ?', confirmSwitch: 'Changer de voie choisie ?', impact: 'Cette voie ne sera plus disponible. La progression antérieure sera conservée et la voie pourra être restaurée.', selectionMode: 'Mode de sélection', single: 'Une voie', multiple: 'Plusieurs voies', reduceWarning: 'Désélectionnez les voies supplémentaires avant de passer à un choix unique. Vos choix ne seront pas effacés.' },
  it: { discard: 'Scarta', restore: 'Ripristina', confirmDiscard: 'Scartare questo percorso?', confirmSwitch: 'Cambiare il percorso scelto?', impact: 'Il percorso non sarà più disponibile. I progressi precedenti resteranno salvati e potrai ripristinarlo.', selectionMode: 'Modalità di selezione', single: 'Un percorso', multiple: 'Più percorsi', reduceWarning: 'Deseleziona i percorsi aggiuntivi prima di passare a una sola scelta. Le selezioni non saranno eliminate.' },
  hi: { discard: 'छोड़ें', restore: 'पुनर्स्थापित करें', confirmDiscard: 'यह रास्ता छोड़ दें?', confirmSwitch: 'चुना हुआ रास्ता बदलें?', impact: 'यह रास्ता उपलब्ध नहीं रहेगा। पहले की प्रगति सुरक्षित रहेगी और रास्ता पुनर्स्थापित किया जा सकेगा।', selectionMode: 'चयन का प्रकार', single: 'एक रास्ता', multiple: 'कई रास्ते', reduceWarning: 'एक विकल्प पर जाने से पहले अतिरिक्त रास्तों का चयन हटाएँ। पुराने चयन मिटाए नहीं जाएँगे।' },
};

export function decisionLabels(locale: string): DecisionLabels {
  return TEXT[locale.slice(0, 2).toLowerCase()] ?? TEXT['en']!;
}
