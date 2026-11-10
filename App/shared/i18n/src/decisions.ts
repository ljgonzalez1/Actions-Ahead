import type { LocaleInfo } from '@plan/config';

type Params = Readonly<Record<string, string | number>>;

interface DecisionLabels {
  mode: string;
  one: string;
  many: string;
  pending: string;
  provisional: string;
  confirmed: string;
  discarded: string;
  unselected: string;
  discard: (option: string) => string;
  restore: (option: string) => string;
  confirm: string;
  reopen: string;
  pickOne: string;
  pickMany: string;
  noChoices: string;
  confirmedMessage: (p: Params) => string;
  invalidMessage: string;
  discardedMessage: (p: Params) => string;
  restoredMessage: (p: Params) => string;
  resolveOptions: (p: Params) => string;
}

const labels: Readonly<Record<LocaleInfo['language'], DecisionLabels>> = {
  en: {
    mode: 'Selection mode', one: 'One option', many: 'Several options', pending: 'Pending',
    provisional: 'Selected for confirmation', confirmed: 'Confirmed', discarded: 'Discarded', unselected: 'Unselected',
    discard: (option) => `Discard ${option}`, restore: (option) => `Restore ${option}`,
    confirm: 'Confirm selection', reopen: 'Reopen decision', pickOne: 'Select one option and confirm it.',
    pickMany: 'Select all the options you want to take, then confirm them together.',
    noChoices: 'Restore a discarded option to make it available again.',
    confirmedMessage: (p) => `Confirmed ${p['option']} in ${p['title']}.`, invalidMessage: 'Select a valid set of options.',
    discardedMessage: (p) => `Discarded ${p['option']} in ${p['title']}.`, restoredMessage: (p) => `Restored ${p['option']} in ${p['title']}.`,
    resolveOptions: (p) => `Resolve the options ${p['options']} in ${p['step']} before saving.`,
  },
  es: {
    mode: 'Modo de selección', one: 'Una opción', many: 'Varias opciones', pending: 'Pendiente',
    provisional: 'Seleccionada para confirmar', confirmed: 'Confirmada', discarded: 'Descartada', unselected: 'Sin elegir',
    discard: (option) => `Descartar ${option}`, restore: (option) => `Restaurar ${option}`,
    confirm: 'Confirmar selección', reopen: 'Reabrir decisión', pickOne: 'Selecciona una opción y confírmala.',
    pickMany: 'Selecciona todas las opciones que quieras seguir y confírmalas juntas.',
    noChoices: 'Restaura una opción descartada para volver a habilitarla.',
    confirmedMessage: (p) => `Confirmaste ${p['option']} en ${p['title']}.`, invalidMessage: 'Selecciona un conjunto válido de opciones.',
    discardedMessage: (p) => `Descartaste ${p['option']} en ${p['title']}.`, restoredMessage: (p) => `Restauraste ${p['option']} en ${p['title']}.`,
    resolveOptions: (p) => `Resuelve las opciones ${p['options']} de ${p['step']} antes de guardar.`,
  },
  pt: {
    mode: 'Modo de seleção', one: 'Uma opção', many: 'Várias opções', pending: 'Pendente',
    provisional: 'Selecionada para confirmação', confirmed: 'Confirmada', discarded: 'Descartada', unselected: 'Não escolhida',
    discard: (option) => `Descartar ${option}`, restore: (option) => `Restaurar ${option}`,
    confirm: 'Confirmar seleção', reopen: 'Reabrir decisão', pickOne: 'Selecione uma opção e confirme.',
    pickMany: 'Selecione todas as opções que deseja seguir e confirme-as juntas.',
    noChoices: 'Restaure uma opção descartada para voltar a disponibilizá-la.',
    confirmedMessage: (p) => `Você confirmou ${p['option']} em ${p['title']}.`, invalidMessage: 'Selecione um conjunto válido de opções.',
    discardedMessage: (p) => `Você descartou ${p['option']} em ${p['title']}.`, restoredMessage: (p) => `Você restaurou ${p['option']} em ${p['title']}.`,
    resolveOptions: (p) => `Resolva as opções ${p['options']} de ${p['step']} antes de salvar.`,
  },
  fr: {
    mode: 'Mode de sélection', one: 'Une option', many: 'Plusieurs options', pending: 'En attente',
    provisional: 'Sélectionnée pour confirmation', confirmed: 'Confirmée', discarded: 'Écartée', unselected: 'Non retenue',
    discard: (option) => `Écarter ${option}`, restore: (option) => `Rétablir ${option}`,
    confirm: 'Confirmer la sélection', reopen: 'Rouvrir la décision', pickOne: 'Sélectionnez une option, puis confirmez-la.',
    pickMany: 'Sélectionnez toutes les options à suivre, puis confirmez-les ensemble.',
    noChoices: 'Rétablissez une option écartée pour la rendre de nouveau disponible.',
    confirmedMessage: (p) => `Vous avez confirmé ${p['option']} dans ${p['title']}.`, invalidMessage: 'Sélectionnez un ensemble d’options valide.',
    discardedMessage: (p) => `Vous avez écarté ${p['option']} dans ${p['title']}.`, restoredMessage: (p) => `Vous avez rétabli ${p['option']} dans ${p['title']}.`,
    resolveOptions: (p) => `Réglez les options ${p['options']} de ${p['step']} avant d’enregistrer.`,
  },
  it: {
    mode: 'Modalità di selezione', one: 'Una opzione', many: 'Più opzioni', pending: 'In attesa',
    provisional: 'Selezionata per la conferma', confirmed: 'Confermata', discarded: 'Scartata', unselected: 'Non scelta',
    discard: (option) => `Scarta ${option}`, restore: (option) => `Ripristina ${option}`,
    confirm: 'Conferma selezione', reopen: 'Riapri la decisione', pickOne: 'Seleziona un’opzione e confermala.',
    pickMany: 'Seleziona tutte le opzioni da seguire e confermale insieme.',
    noChoices: 'Ripristina un’opzione scartata per renderla di nuovo disponibile.',
    confirmedMessage: (p) => `Hai confermato ${p['option']} in ${p['title']}.`, invalidMessage: 'Seleziona un insieme di opzioni valido.',
    discardedMessage: (p) => `Hai scartato ${p['option']} in ${p['title']}.`, restoredMessage: (p) => `Hai ripristinato ${p['option']} in ${p['title']}.`,
    resolveOptions: (p) => `Risolvi le opzioni ${p['options']} di ${p['step']} prima di salvare.`,
  },
  hi: {
    mode: 'चयन का तरीका', one: 'एक विकल्प', many: 'कई विकल्प', pending: 'लंबित',
    provisional: 'पुष्टि के लिए चुना गया', confirmed: 'पुष्टि हो गई', discarded: 'हटाया गया', unselected: 'नहीं चुना गया',
    discard: (option) => `${option} हटाएँ`, restore: (option) => `${option} वापस लाएँ`,
    confirm: 'चयन की पुष्टि करें', reopen: 'निर्णय फिर खोलें', pickOne: 'एक विकल्प चुनें और उसकी पुष्टि करें।',
    pickMany: 'जिन विकल्पों पर आगे बढ़ना है, उन्हें चुनें और एक साथ पुष्टि करें।',
    noChoices: 'हटाए गए विकल्प को फिर उपलब्ध करने के लिए वापस लाएँ।',
    confirmedMessage: (p) => `${p['title']} में ${p['option']} की पुष्टि हो गई।`, invalidMessage: 'विकल्पों का मान्य समूह चुनें।',
    discardedMessage: (p) => `${p['title']} से ${p['option']} हटाया गया।`, restoredMessage: (p) => `${p['title']} में ${p['option']} वापस लाया गया।`,
    resolveOptions: (p) => `सहेजने से पहले ${p['step']} के विकल्प ${p['options']} ठीक करें।`,
  },
};

export function decisionMessages(locale: string) {
  const text = labels[locale.slice(0, 2) as LocaleInfo['language']] ?? labels.en;
  const mode = (value: Params[string] | undefined) => value === 'many' ? text.many : text.one;
  return {
    ...text,
    intents: {
      'decision-options-confirmed': text.confirmedMessage,
      'decision-selection-invalid': () => text.invalidMessage,
      'option-discarded': text.discardedMessage,
      'option-restored': text.restoredMessage,
    },
    issues: { 'decision-state-conflict': text.resolveOptions },
    changes: {
      'decision-mode-changed': (p: Params) => `${p['title']} · ${mode(p['from'])} → ${mode(p['to'])}`,
      'decision-options-changed': (p: Params) => `${p['title']} · ${text.confirmed} ${p['previousConfirmed'] || '—'} → ${p['confirmed'] || '—'} · ${text.discarded} ${p['previousDiscarded'] || '—'} → ${p['discarded'] || '—'}`,
    },
  };
}
