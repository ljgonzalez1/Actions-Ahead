import type { LocaleCode } from '@plan/config';
import type { PlatformErrorCode } from '@plan/core';
import type { Fmt } from '../../src/types.ts';

/**
 * Messages · server: API platform: devices, revisions, conflicts, shares history, notes archive, private YAML, search, drafts, timers.
 * Same keys in every locale (the base is en_US; the tests compare every locale with it). Keys are
 * English camelCase; sentences with values are functions of an object.
 *
 * `serverErrors` holds the sentences of the error codes of this area (PLATFORM_ERROR_CODES): every
 * locale file spreads them into its `errors` record.
 */

type P = Readonly<Record<string, string | number>>;
type Sentences<K extends string> = Record<K, (p: P) => string>;

const s = (v: string | number | undefined): string => (v === undefined ? '' : String(v));
const n = (f: Fmt, v: string | number | undefined): string => f.number(Number(v ?? 0));

/* ───────────── Error sentences ───────────── */

const errors_en_US = (f: Fmt): Sentences<PlatformErrorCode> => ({
  'uid-duplicate': () => 'Two parts of the plan ended up with the same identity, so nothing was saved. Reload the plan and try again.',
  'exclusive-occupied': () => 'Another step of the same exclusive group is in progress. Finish or pause it first, then try again.',
  'money-insufficient': () => 'There is not enough free money for this reservation. Lower the amount or record more available money first.',
  'plan-limit': (p) =>
    p['scope'] === 'file'
      ? `The file ${p['file'] ? `«${s(p['file'])}» ` : ''}has more steps than one file may have (at most ${n(f, p['max'])}). Split it into smaller parts and upload them together.`
      : `The whole plan would have more steps than allowed (at most ${n(f, p['max'])}). Remove some steps or repetitions and try again.`,
  'draft-conflict': () => 'This text was changed on another device in the meantime. Both versions are kept: choose which one to continue with.',
  'draft-plan-changed': () => 'The plan was replaced while you were writing, so this text was not saved for the new plan. It is still here: copy it if you need it, then close and open the assistant again.',
  'draft-account-changed': () => 'This text was written with another account signed in, so it was not saved for this one. It stays on this device for the account that wrote it.',
  'transition-reconfirm': () => 'Something changed since you reviewed this change. Look at the updated rules and effects and confirm again.',
  'transition-forbidden': () => 'This state cannot be forced here. Resolve what blocks it at its origin first; the explanation shows where.',
  'transition-not-allowed': () => 'That state does not exist for this kind of step. Choose one of the states it offers.',
  'delete-unconfirmed': (p) => `This upload deletes ${f.plural(Number(p['count'] ?? 0), { one: '# element', other: '# elements' })}. Review the list and confirm the deletion to apply it.`,
  'proposal-changed': () => 'The proposal changed after you approved it (its content, the plan or its version). Preview it again before applying it.',
  'proposal-scope': (p) => `The proposal changes something that cannot be approved here${p['field'] ? ` (${s(p['field'])})` : ''}. Ask the assistant for a version without it.`,
  'op-mismatch': () => 'This change was sent again with different content. Reload the plan and make the change again.',
  'precondition-failed': () => 'The plan changed since you opened it. Reload it to see the latest version, then try again.',
});

const errors_en_GB = (f: Fmt): Sentences<PlatformErrorCode> => ({
  'uid-duplicate': () => 'Two parts of the plan ended up with the same identity, so nothing was saved. Reload the plan and try again.',
  'exclusive-occupied': () => 'Another step of the same exclusive group is in progress. Finish or pause it first, then try again.',
  'money-insufficient': () => 'There is not enough free money for this reservation. Lower the amount or record more available money first.',
  'plan-limit': (p) =>
    p['scope'] === 'file'
      ? `The file ${p['file'] ? `«${s(p['file'])}» ` : ''}has more steps than one file may have (at most ${n(f, p['max'])}). Split it into smaller parts and upload them together.`
      : `The whole plan would have more steps than allowed (at most ${n(f, p['max'])}). Remove some steps or repetitions and try again.`,
  'draft-conflict': () => 'This text was changed on another device in the meantime. Both versions are kept: choose which one to carry on with.',
  'draft-plan-changed': () => 'The plan was replaced while you were writing, so this text was not saved for the new plan. It is still here: copy it if you need it, then close and open the assistant again.',
  'draft-account-changed': () => 'This text was written with another account signed in, so it was not saved for this one. It stays on this device for the account that wrote it.',
  'transition-reconfirm': () => 'Something changed since you reviewed this change. Look at the updated rules and effects and confirm again.',
  'transition-forbidden': () => 'This state cannot be forced here. Resolve what blocks it at its origin first; the explanation shows where.',
  'transition-not-allowed': () => 'That state does not exist for this kind of step. Choose one of the states it offers.',
  'delete-unconfirmed': (p) => `This upload deletes ${f.plural(Number(p['count'] ?? 0), { one: '# element', other: '# elements' })}. Review the list and confirm the deletion to apply it.`,
  'proposal-changed': () => 'The proposal changed after you approved it (its content, the plan or its version). Preview it again before applying it.',
  'proposal-scope': (p) => `The proposal changes something that cannot be approved here${p['field'] ? ` (${s(p['field'])})` : ''}. Ask the assistant for a version without it.`,
  'op-mismatch': () => 'This change was sent again with different content. Reload the plan and make the change again.',
  'precondition-failed': () => 'The plan changed since you opened it. Reload it to see the latest version, then try again.',
});

const errors_es_CL = (f: Fmt): Sentences<PlatformErrorCode> => ({
  'uid-duplicate': () => 'Dos partes del plan quedaron con la misma identidad, así que no se guardó nada. Vuelve a cargar el plan e inténtalo de nuevo.',
  'exclusive-occupied': () => 'Otro paso del mismo grupo exclusivo está en curso. Termínalo o pausa ese paso primero y luego inténtalo de nuevo.',
  'money-insufficient': () => 'No hay suficiente dinero libre para esta reserva. Baja el monto o registra primero más dinero disponible.',
  'plan-limit': (p) =>
    p['scope'] === 'file'
      ? `El archivo ${p['file'] ? `«${s(p['file'])}» ` : ''}tiene más pasos de los que admite un archivo (como máximo ${n(f, p['max'])}). Divídelo en partes más pequeñas y súbelas juntas.`
      : `El plan completo tendría más pasos de los permitidos (como máximo ${n(f, p['max'])}). Quita algunos pasos o repeticiones e inténtalo de nuevo.`,
  'draft-conflict': () => 'Este texto se cambió en otro dispositivo mientras tanto. Se conservan ambas versiones: elige con cuál quieres seguir.',
  'draft-plan-changed': () => 'El plan se reemplazó mientras escribías, así que este texto no se guardó para el plan nuevo. Sigue aquí: cópialo si lo necesitas y luego cierra y vuelve a abrir el asistente.',
  'draft-account-changed': () => 'Este texto se escribió con otra cuenta iniciada, así que no se guardó para esta. Queda en este dispositivo para la cuenta que lo escribió.',
  'transition-reconfirm': () => 'Algo cambió desde que revisaste este cambio. Mira las reglas y los efectos actualizados y confirma de nuevo.',
  'transition-forbidden': () => 'Este estado no se puede forzar aquí. Primero resuelve lo que lo bloquea en su origen; la explicación muestra dónde.',
  'transition-not-allowed': () => 'Ese estado no existe para este tipo de paso. Elige uno de los estados que ofrece.',
  'delete-unconfirmed': (p) => `Esta carga elimina ${f.plural(Number(p['count'] ?? 0), { one: '# elemento', other: '# elementos' })}. Revisa la lista y confirma la eliminación para aplicarla.`,
  'proposal-changed': () => 'La propuesta cambió después de que la aprobaste (su contenido, el plan o su versión). Revísala de nuevo antes de aplicarla.',
  'proposal-scope': (p) => `La propuesta cambia algo que no se puede aprobar aquí${p['field'] ? ` (${s(p['field'])})` : ''}. Pídele al asistente una versión sin eso.`,
  'op-mismatch': () => 'Este cambio se volvió a enviar con otro contenido. Vuelve a cargar el plan y haz el cambio de nuevo.',
  'precondition-failed': () => 'El plan cambió desde que lo abriste. Vuelve a cargarlo para ver la versión más reciente e inténtalo de nuevo.',
});

const errors_fr_CA = (f: Fmt): Sentences<PlatformErrorCode> => ({
  'uid-duplicate': () => 'Deux parties du plan ont fini avec la même identité, donc rien n’a été enregistré. Rechargez le plan et réessayez.',
  'exclusive-occupied': () => 'Une autre étape du même groupe exclusif est en cours. Terminez-la ou mettez-la en pause d’abord, puis réessayez.',
  'money-insufficient': () => 'Il n’y a pas assez d’argent libre pour cette réservation. Baissez le montant ou inscrivez d’abord plus d’argent disponible.',
  'plan-limit': (p) =>
    p['scope'] === 'file'
      ? `Le fichier ${p['file'] ? `« ${s(p['file'])} » ` : ''}a plus d’étapes qu’un fichier peut en avoir (au plus ${n(f, p['max'])}). Divisez-le en parties plus petites et téléversez-les ensemble.`
      : `Le plan complet aurait plus d’étapes que permis (au plus ${n(f, p['max'])}). Retirez des étapes ou des répétitions et réessayez.`,
  'draft-conflict': () => 'Ce texte a été modifié sur un autre appareil entre-temps. Les deux versions sont gardées : choisissez celle avec laquelle continuer.',
  'draft-plan-changed': () => 'Le plan a été remplacé pendant que vous écriviez; ce texte n’a donc pas été enregistré pour le nouveau plan. Il est toujours ici : copiez-le au besoin, puis fermez et rouvrez l’assistant.',
  'draft-account-changed': () => 'Ce texte a été écrit avec un autre compte connecté; il n’a donc pas été enregistré pour celui-ci. Il reste sur cet appareil pour le compte qui l’a écrit.',
  'transition-reconfirm': () => 'Quelque chose a changé depuis que vous avez revu ce changement. Regardez les règles et les effets à jour et confirmez de nouveau.',
  'transition-forbidden': () => 'Cet état ne peut pas être forcé ici. Réglez d’abord ce qui le bloque à son origine; l’explication montre où.',
  'transition-not-allowed': () => 'Cet état n’existe pas pour ce type d’étape. Choisissez un des états qu’elle offre.',
  'delete-unconfirmed': (p) => `Ce téléversement supprime ${f.plural(Number(p['count'] ?? 0), { one: '# élément', other: '# éléments' })}. Revoyez la liste et confirmez la suppression pour l’appliquer.`,
  'proposal-changed': () => 'La proposition a changé après votre approbation (son contenu, le plan ou sa version). Prévisualisez-la de nouveau avant de l’appliquer.',
  'proposal-scope': (p) => `La proposition change quelque chose qui ne peut pas être approuvé ici${p['field'] ? ` (${s(p['field'])})` : ''}. Demandez à l’assistant une version sans cela.`,
  'op-mismatch': () => 'Ce changement a été envoyé de nouveau avec un autre contenu. Rechargez le plan et refaites le changement.',
  'precondition-failed': () => 'Le plan a changé depuis que vous l’avez ouvert. Rechargez-le pour voir la version la plus récente, puis réessayez.',
});

const errors_pt_BR = (f: Fmt): Sentences<PlatformErrorCode> => ({
  'uid-duplicate': () => 'Duas partes do plano ficaram com a mesma identidade, então nada foi salvo. Recarregue o plano e tente de novo.',
  'exclusive-occupied': () => 'Outra etapa do mesmo grupo exclusivo está em andamento. Termine ou pause essa etapa primeiro e tente de novo.',
  'money-insufficient': () => 'Não há dinheiro livre suficiente para esta reserva. Diminua o valor ou registre antes mais dinheiro disponível.',
  'plan-limit': (p) =>
    p['scope'] === 'file'
      ? `O arquivo ${p['file'] ? `«${s(p['file'])}» ` : ''}tem mais etapas do que um arquivo pode ter (no máximo ${n(f, p['max'])}). Divida-o em partes menores e envie-as juntas.`
      : `O plano completo teria mais etapas do que o permitido (no máximo ${n(f, p['max'])}). Remova algumas etapas ou repetições e tente de novo.`,
  'draft-conflict': () => 'Este texto foi alterado em outro dispositivo nesse meio-tempo. As duas versões foram mantidas: escolha com qual continuar.',
  'draft-plan-changed': () => 'O plano foi substituído enquanto você escrevia, então este texto não foi salvo para o novo plano. Ele continua aqui: copie-o se precisar e depois feche e abra o assistente de novo.',
  'draft-account-changed': () => 'Este texto foi escrito com outra conta conectada, então não foi salvo para esta. Ele fica neste dispositivo para a conta que o escreveu.',
  'transition-reconfirm': () => 'Algo mudou desde que você revisou esta alteração. Veja as regras e os efeitos atualizados e confirme de novo.',
  'transition-forbidden': () => 'Este estado não pode ser forçado aqui. Resolva primeiro o que o bloqueia na origem; a explicação mostra onde.',
  'transition-not-allowed': () => 'Esse estado não existe para este tipo de etapa. Escolha um dos estados que ela oferece.',
  'delete-unconfirmed': (p) => `Este envio exclui ${f.plural(Number(p['count'] ?? 0), { one: '# elemento', other: '# elementos' })}. Revise a lista e confirme a exclusão para aplicá-la.`,
  'proposal-changed': () => 'A proposta mudou depois que você a aprovou (o conteúdo, o plano ou a versão). Revise-a de novo antes de aplicá-la.',
  'proposal-scope': (p) => `A proposta altera algo que não pode ser aprovado aqui${p['field'] ? ` (${s(p['field'])})` : ''}. Peça ao assistente uma versão sem isso.`,
  'op-mismatch': () => 'Esta alteração foi enviada de novo com outro conteúdo. Recarregue o plano e faça a alteração de novo.',
  'precondition-failed': () => 'O plano mudou desde que você o abriu. Recarregue-o para ver a versão mais recente e tente de novo.',
});

export const serverErrors: Readonly<Record<LocaleCode, (f: Fmt) => Sentences<PlatformErrorCode>>> = {
  en_US: errors_en_US,
  en_GB: errors_en_GB,
  es_CL: errors_es_CL,
  fr_CA: errors_fr_CA,
  pt_BR: errors_pt_BR,
};

/* ───────────── Messages ───────────── */

/** Texts the server itself writes (push reminders) */
const en_US = (f: Fmt) => ({
  push: {
    reminderTitle: (p: { title: string }) => `Reminder: ${p.title}`,
    reminderAt: (p: { date: string }) => `Starts ${f.dateTime(p.date)}`,
  },
});

type Shape = ReturnType<typeof en_US>;

export const server: Readonly<Record<LocaleCode, (f: Fmt) => Shape>> = {
  en_US,
  en_GB: (f) => ({
    push: {
      reminderTitle: (p) => `Reminder: ${p.title}`,
      reminderAt: (p) => `Starts ${f.dateTime(p.date)}`,
    },
  }),
  es_CL: (f) => ({
    push: {
      reminderTitle: (p) => `Recordatorio: ${p.title}`,
      reminderAt: (p) => `Comienza ${f.dateTime(p.date)}`,
    },
  }),
  fr_CA: (f) => ({
    push: {
      reminderTitle: (p) => `Rappel : ${p.title}`,
      reminderAt: (p) => `Commence le ${f.dateTime(p.date)}`,
    },
  }),
  pt_BR: (f) => ({
    push: {
      reminderTitle: (p) => `Lembrete: ${p.title}`,
      reminderAt: (p) => `Começa ${f.dateTime(p.date)}`,
    },
  }),
};
