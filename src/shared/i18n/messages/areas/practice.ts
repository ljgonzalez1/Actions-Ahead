import type { LocaleCode } from '@plan/config';
import type { Fmt } from '../../src/types.ts';

/**
 * Messages · practice: the optional, repeatable guided exercise after the tour (app/src/lib/practiceModel.ts):
 * the person builds by hand a small plan of two lines, a dinner at home. Same keys in every locale
 * (the base is en_US; the tests compare every locale with it, and check that the instructions name
 * the real buttons and fields of the interface). Keys are English camelCase.
 */

type Item = 'line1' | 'a' | 'b' | 'c' | 'd' | 'line2' | 'e' | 'f' | 'g';
type Stage = Item | 'cross' | 'window' | 'week';
type Hint = 'not-task' | 'not-goal' | 'no-not-before' | 'not-before-wrong' | 'no-deadline' | 'soft-deadline' | 'deadline-wrong' | 'deadline-moves' | 'deadline-far';

const NB = ' ';
/** French guillemets, with a non-breaking space inside */
const fq = (s: string) => `«${NB}${s}${NB}»`;
const q = (s: string) => `«${s}»`;

const en_US = (f: Fmt) => {
  const names: Record<Item, string> = {
    line1: 'Dinner',
    a: 'Choose the menu',
    b: 'Buy the groceries',
    c: 'Cook the dinner',
    d: 'Serve the dinner',
    line2: 'Guests',
    e: 'Make the guest list',
    f: 'Send the invitations',
    g: 'Confirm who is coming',
  };
  const n = (k: Item) => q(names[k]);
  return {
    title: 'Practice',
    of: (p: { n: number; total: number }) => `${f.number(p.n)} of ${f.number(p.total)}`,
    optional: 'Optional',
    collapse: 'Hide the instructions',
    expand: 'Show the instructions',
    leave: 'Leave the practice',
    leaveTitle: 'Leave the practice?',
    leaveBody: 'What you created stays in your plan. You can start the practice again from Settings → About.',
    leaveConfirm: 'Leave',
    copy: (p: { text: string }) => `Copy «${p.text}»`,
    copied: 'Copied',
    suggestedName: 'Name',
    suggestedDescription: 'Description (optional)',
    checklist: 'Every part of the practice',
    inDialog: 'Practice',
    settingsButton: 'Practice: build a small plan',
    settingsHint: 'An optional guided exercise: two lines, seven steps, about 10 minutes. You can repeat it whenever you want.',
    names,
    descriptions: {
      line1: 'Everything to have the dinner ready.',
      a: 'A starter, a main course and a dessert that everybody can eat.',
      b: 'Everything on the shopping list, for the number of guests.',
      c: 'It starts an hour after the shopping and must be ready within 4 hours.',
      d: 'The table is set and the dinner is on it.',
      line2: 'Who comes, and how they find out.',
      e: 'The names and phone numbers of the people to invite.',
      f: 'A message to everybody on the list with the day and the time.',
      g: 'Write down who is coming, within a week.',
    } satisfies Record<Item, string>,
    intro: {
      title: 'Practice: build a small plan',
      body: 'You build by hand the plan of a dinner at home: two lines, seven steps, a step that waits for the other line, a time window and a deadline. The instructions follow your plan and mark every part as done, in any order. You only write names and descriptions: the app gives every step its short key.',
      start: 'Start the practice',
      later: 'Not now',
    },
    stages: {
      line1: { title: `Create the line ${n('line1')}`, body: `Press «Add» → «New line» and write ${n('line1')} as the «Name of the line». You can write its first step in the same window, or create the line alone.` },
      a: { title: `First step: ${n('a')}`, body: `Add to ${n('line1')} the step ${n('a')} («Add» → «New step»): «An activity» that needs nothing before it, so it starts at «Start».` },
      b: { title: `${n('b')}, after the menu`, body: `Add to ${n('line1')} the activity ${n('b')}. In «What does it depend on?», choose ${n('a')}.` },
      c: { title: `${n('c')}, after the shopping`, body: `Add ${n('c')} to ${n('line1')}, depending on ${n('b')}. Its time window comes later in the practice.` },
      d: { title: `${n('d')}, the goal`, body: `Add the activity ${n('d')}, depending on ${n('c')}, and turn on «Is it the goal of the line?»: it is the step that completes ${n('line1')}.` },
      line2: { title: `Create the line ${n('line2')}`, body: `Press «Add» → «New line» again and call it ${n('line2')}. It also starts at «Start», next to ${n('line1')}.` },
      e: { title: `First step of ${n('line2')}: ${n('e')}`, body: `Add to ${n('line2')} the activity ${n('e')}, with nothing before it.` },
      f: { title: n('f'), body: `Add to ${n('line2')} the activity ${n('f')}, depending on ${n('e')}.` },
      g: { title: n('g'), body: `Add ${n('g')} to ${n('line2')}, depending on ${n('f')}. As the last step of the line, it is its goal.` },
      cross: { title: 'The shopping waits for the invitations', body: `The groceries are bought once you know who is invited. Open ${n('b')} (tap it, then «Edit step») and add ${n('f')} to what it depends on. In the diagram a link now goes from ${n('line2')} to ${n('line1')}.` },
      window: {
        title: `A time window for ${n('c')}`,
        body: `Open ${n('c')} and, in its dates, set «Not before» to «Relative to another step»: ${n('b')}, «when it was done», + 1 «hours». Then set «Hard deadline» the same way, + 5 «hours». It opens an hour after the shopping and has 4 hours to be done.`,
      },
      week: { title: 'A week to confirm', body: `Open ${n('g')} and give it a «Hard deadline»: «A day» one week from today at most. If it is not done by then, it fails.` },
    } satisfies Record<Stage, { title: string; body: string }>,
    hints: {
      'not-task': 'This step should be an activity: in «What is it?», choose «An activity».',
      'not-goal': `${n('d')} should be the goal of ${n('line1')}: turn on «Is it the goal of the line?», or choose it as the goal when you edit the line.`,
      'no-not-before': `${n('c')} has no «Not before» yet.`,
      'not-before-wrong': `«Not before» should be ${n('b')}, «when it was done», + 1 «hours».`,
      'no-deadline': 'It has no «Hard deadline» yet.',
      'soft-deadline': 'That is the «Soft deadline» (late, but still available). Use the «Hard deadline»: the step fails when it passes.',
      'deadline-wrong': `The «Hard deadline» should be ${n('b')}, «when it was done», + 5 «hours».`,
      'deadline-moves': 'A deadline counted from today moves every day: choose «A day» instead.',
      'deadline-far': 'Choose a day one week from today at most.',
    } satisfies Record<Hint, string>,
    done: {
      title: 'Your plan is ready',
      body: `Try it: mark ${n('a')} as done and ${n('b')} still waits for ${n('f')}. Once the shopping is done, ${n('c')} opens an hour later and must be done within 4 hours; ${n('g')} fails if it is not done within a week.`,
      again: 'You can repeat the practice whenever you want from Settings → About.',
      keep: 'Keep it',
      remove: 'Remove the practice',
      removeTitle: 'Remove the practice?',
      removeBody: 'The two lines of the practice and their steps are deleted. The rest of your plan stays as it is.',
      removed: 'The practice was removed',
    },
  };
};

type Shape = ReturnType<typeof en_US>;

export const practice: Readonly<Record<LocaleCode, (f: Fmt) => Shape>> = {
  en_US,
  en_GB: (f) => {
    const base = en_US(f);
    return { ...base, settingsHint: 'An optional guided exercise: two lines, seven steps, about 10 minutes. You can repeat it whenever you like.' };
  },
  es_CL: (f) => {
    const names: Record<Item, string> = {
      line1: 'Cena',
      a: 'Elegir el menú',
      b: 'Comprar los ingredientes',
      c: 'Cocinar la cena',
      d: 'Servir la cena',
      line2: 'Invitados',
      e: 'Hacer la lista de invitados',
      f: 'Enviar las invitaciones',
      g: 'Confirmar quiénes vienen',
    };
    const n = (k: Item) => q(names[k]);
    return {
      title: 'Práctica',
      of: (p) => `${f.number(p.n)} de ${f.number(p.total)}`,
      optional: 'Opcional',
      collapse: 'Ocultar las instrucciones',
      expand: 'Mostrar las instrucciones',
      leave: 'Salir de la práctica',
      leaveTitle: '¿Salir de la práctica?',
      leaveBody: 'Lo que creaste queda en tu plan. Puedes empezar la práctica de nuevo desde Configuración → Acerca de.',
      leaveConfirm: 'Salir',
      copy: (p) => `Copiar «${p.text}»`,
      copied: 'Copiado',
      suggestedName: 'Nombre',
      suggestedDescription: 'Descripción (opcional)',
      checklist: 'Todas las partes de la práctica',
      inDialog: 'Práctica',
      settingsButton: 'Práctica: arma un plan pequeño',
      settingsHint: 'Un ejercicio guiado y opcional: dos líneas, siete pasos, unos 10 minutos. Puedes repetirlo cuando quieras.',
      names,
      descriptions: {
        line1: 'Todo para tener la cena lista.',
        a: 'Una entrada, un plato de fondo y un postre que todos puedan comer.',
        b: 'Todo lo de la lista de compras, para la cantidad de invitados.',
        c: 'Empieza una hora después de las compras y tiene que estar lista en 4 horas.',
        d: 'La mesa está puesta y la cena servida.',
        line2: 'Quiénes vienen y cómo se enteran.',
        e: 'Los nombres y teléfonos de las personas que vas a invitar.',
        f: 'Un mensaje a todos los de la lista con el día y la hora.',
        g: 'Anotar quiénes vienen, antes de una semana.',
      },
      intro: {
        title: 'Práctica: arma un plan pequeño',
        body: 'Armas a mano el plan de una cena en casa: dos líneas, siete pasos, un paso que espera a la otra línea, una ventana de tiempo y una fecha límite. Las instrucciones siguen tu plan y marcan cada parte como hecha, en cualquier orden. Solo escribes nombres y descripciones: la app le da a cada paso su clave corta.',
        start: 'Empezar la práctica',
        later: 'Ahora no',
      },
      stages: {
        line1: { title: `Crea la línea ${n('line1')}`, body: `Presiona «Agregar» → «Línea nueva» y escribe ${n('line1')} como «Nombre de la línea». Puedes escribir su primer paso en la misma ventana, o crear solo la línea.` },
        a: { title: `Primer paso: ${n('a')}`, body: `Agrega a ${n('line1')} el paso ${n('a')} («Agregar» → «Paso nuevo»): «Una actividad» que no necesita nada antes, así que empieza en «Inicio».` },
        b: { title: `${n('b')}, después del menú`, body: `Agrega a ${n('line1')} la actividad ${n('b')}. En «¿De qué depende?», elige ${n('a')}.` },
        c: { title: `${n('c')}, después de las compras`, body: `Agrega ${n('c')} a ${n('line1')}, dependiendo de ${n('b')}. Su ventana de tiempo viene más adelante en la práctica.` },
        d: { title: `${n('d')}, la meta`, body: `Agrega la actividad ${n('d')}, dependiendo de ${n('c')}, y activa «¿Es la meta de la línea?»: es el paso que completa ${n('line1')}.` },
        line2: { title: `Crea la línea ${n('line2')}`, body: `Presiona otra vez «Agregar» → «Línea nueva» y llámala ${n('line2')}. También empieza en «Inicio», al lado de ${n('line1')}.` },
        e: { title: `Primer paso de ${n('line2')}: ${n('e')}`, body: `Agrega a ${n('line2')} la actividad ${n('e')}, sin nada antes.` },
        f: { title: n('f'), body: `Agrega a ${n('line2')} la actividad ${n('f')}, dependiendo de ${n('e')}.` },
        g: { title: n('g'), body: `Agrega ${n('g')} a ${n('line2')}, dependiendo de ${n('f')}. Como es el último paso de la línea, es su meta.` },
        cross: { title: 'Las compras esperan las invitaciones', body: `Los ingredientes se compran cuando sabes a quiénes invitaste. Abre ${n('b')} (tócalo y luego «Editar el paso») y agrega ${n('f')} a lo que necesita. En el diagrama ahora un enlace va de ${n('line2')} a ${n('line1')}.` },
        window: {
          title: `Una ventana de tiempo para ${n('c')}`,
          body: `Abre ${n('c')} y, en sus fechas, pon «No antes de» en «Respecto de otro paso»: ${n('b')}, «cuándo se hizo», + 1 «horas». Luego pon la «Fecha límite» igual, + 5 «horas». Se abre una hora después de las compras y tiene 4 horas para hacerse.`,
        },
        week: { title: 'Una semana para confirmar', body: `Abre ${n('g')} y ponle una «Fecha límite»: «Un día» a más tardar una semana desde hoy. Si no está hecho para entonces, falla.` },
      },
      hints: {
        'not-task': 'Este paso tiene que ser una actividad: en «¿Qué es?», elige «Una actividad».',
        'not-goal': `${n('d')} tiene que ser la meta de ${n('line1')}: activa «¿Es la meta de la línea?», o elígelo como meta al editar la línea.`,
        'no-not-before': `${n('c')} todavía no tiene «No antes de».`,
        'not-before-wrong': `«No antes de» tiene que ser ${n('b')}, «cuándo se hizo», + 1 «horas».`,
        'no-deadline': 'Todavía no tiene «Fecha límite».',
        'soft-deadline': 'Ese es el «Plazo recomendado» (atrasado, pero sigue disponible). Usa la «Fecha límite»: el paso falla cuando pasa.',
        'deadline-wrong': `La «Fecha límite» tiene que ser ${n('b')}, «cuándo se hizo», + 5 «horas».`,
        'deadline-moves': 'Una fecha contada desde hoy se mueve todos los días: elige «Un día».',
        'deadline-far': 'Elige un día a más tardar una semana desde hoy.',
      },
      done: {
        title: 'Tu plan está listo',
        body: `Pruébalo: marca ${n('a')} como hecho y ${n('b')} sigue esperando a ${n('f')}. Cuando las compras estén hechas, ${n('c')} se abre una hora después y tiene que hacerse en 4 horas; ${n('g')} falla si no está hecho antes de una semana.`,
        again: 'Puedes repetir la práctica cuando quieras desde Configuración → Acerca de.',
        keep: 'Conservarla',
        remove: 'Quitar la práctica',
        removeTitle: '¿Quitar la práctica?',
        removeBody: 'Se borran las dos líneas de la práctica y sus pasos. El resto de tu plan queda igual.',
        removed: 'Se quitó la práctica',
      },
    };
  },
  fr_CA: (f) => {
    const names: Record<Item, string> = {
      line1: 'Souper',
      a: 'Choisir le menu',
      b: 'Faire l’épicerie',
      c: 'Cuisiner le souper',
      d: 'Servir le souper',
      line2: 'Invités',
      e: 'Faire la liste des invités',
      f: 'Envoyer les invitations',
      g: 'Confirmer qui vient',
    };
    const n = (k: Item) => fq(names[k]);
    return {
      title: 'Exercice',
      of: (p) => `${f.number(p.n)} sur ${f.number(p.total)}`,
      optional: 'Facultatif',
      collapse: 'Masquer les instructions',
      expand: 'Afficher les instructions',
      leave: 'Quitter l’exercice',
      leaveTitle: 'Quitter l’exercice?',
      leaveBody: 'Ce que vous avez créé reste dans votre plan. Vous pouvez recommencer l’exercice à partir de Paramètres → À propos.',
      leaveConfirm: 'Quitter',
      copy: (p) => `Copier ${fq(p.text)}`,
      copied: 'Copié',
      suggestedName: 'Nom',
      suggestedDescription: 'Description (facultative)',
      checklist: 'Toutes les parties de l’exercice',
      inDialog: 'Exercice',
      settingsButton: `Exercice${NB}: construire un petit plan`,
      settingsHint: `Un exercice guidé et facultatif${NB}: deux lignes, sept étapes, environ 10 minutes. Vous pouvez le refaire quand vous voulez.`,
      names,
      descriptions: {
        line1: 'Tout pour que le souper soit prêt.',
        a: 'Une entrée, un plat principal et un dessert que tout le monde peut manger.',
        b: 'Tout ce qui est sur la liste d’épicerie, pour le nombre d’invités.',
        c: 'Il commence une heure après l’épicerie et doit être prêt en 4 heures.',
        d: 'La table est mise et le souper est servi.',
        line2: 'Qui vient, et comment les gens l’apprennent.',
        e: 'Les noms et numéros de téléphone des personnes à inviter.',
        f: 'Un message à tout le monde sur la liste avec le jour et l’heure.',
        g: 'Noter qui vient, en moins d’une semaine.',
      },
      intro: {
        title: `Exercice${NB}: construire un petit plan`,
        body: `Vous construisez à la main le plan d’un souper à la maison${NB}: deux lignes, sept étapes, une étape qui attend l’autre ligne, une plage horaire et une date limite. Les instructions suivent votre plan et marquent chaque partie comme faite, dans n’importe quel ordre. Vous n’écrivez que des noms et des descriptions${NB}: l’application donne à chaque étape sa clé courte.`,
        start: 'Commencer l’exercice',
        later: 'Pas maintenant',
      },
      stages: {
        line1: { title: `Créez la ligne ${n('line1')}`, body: `Appuyez sur ${fq('Ajouter')} → ${fq('Nouvelle ligne')} et écrivez ${n('line1')} comme ${fq('Nom de la ligne')}. Vous pouvez écrire sa première étape dans la même fenêtre, ou créer la ligne seule.` },
        a: { title: `Première étape${NB}: ${n('a')}`, body: `Ajoutez à ${n('line1')} l’étape ${n('a')} (${fq('Ajouter')} → ${fq('Nouvelle étape')})${NB}: ${fq('Une activité')} qui n’a besoin de rien avant, donc elle part du ${fq('Début')}.` },
        b: { title: `${n('b')}, après le menu`, body: `Ajoutez à ${n('line1')} l’activité ${n('b')}. Dans ${fq('De quoi dépend-elle?')}, choisissez ${n('a')}.` },
        c: { title: `${n('c')}, après l’épicerie`, body: `Ajoutez ${n('c')} à ${n('line1')}, dépendant de ${n('b')}. Sa plage horaire vient plus loin dans l’exercice.` },
        d: { title: `${n('d')}, l’objectif`, body: `Ajoutez l’activité ${n('d')}, dépendant de ${n('c')}, et activez ${fq('Est-ce l’objectif de la ligne?')}${NB}: c’est l’étape qui termine ${n('line1')}.` },
        line2: { title: `Créez la ligne ${n('line2')}`, body: `Appuyez de nouveau sur ${fq('Ajouter')} → ${fq('Nouvelle ligne')} et appelez-la ${n('line2')}. Elle part aussi du ${fq('Début')}, à côté de ${n('line1')}.` },
        e: { title: `Première étape de ${n('line2')}${NB}: ${n('e')}`, body: `Ajoutez à ${n('line2')} l’activité ${n('e')}, sans rien avant.` },
        f: { title: n('f'), body: `Ajoutez à ${n('line2')} l’activité ${n('f')}, dépendant de ${n('e')}.` },
        g: { title: n('g'), body: `Ajoutez ${n('g')} à ${n('line2')}, dépendant de ${n('f')}. Comme c’est la dernière étape de la ligne, c’est son objectif.` },
        cross: {
          title: 'L’épicerie attend les invitations',
          body: `On fait l’épicerie une fois qu’on sait qui est invité. Ouvrez ${n('b')} (touchez-la, puis ${fq('Modifier l’étape')}) et ajoutez ${n('f')} à ce dont elle dépend. Dans le diagramme, un lien va maintenant de ${n('line2')} à ${n('line1')}.`,
        },
        window: {
          title: `Une plage horaire pour ${n('c')}`,
          body: `Ouvrez ${n('c')} et, dans ses dates, réglez ${fq('Pas avant')} sur ${fq('Par rapport à une autre étape')}${NB}: ${n('b')}, ${fq('quand elle a été faite')}, + 1 ${fq('heures')}. Réglez ensuite la ${fq('Date limite')} de la même façon, + 5 ${fq('heures')}. Elle s’ouvre une heure après l’épicerie et a 4 heures pour être faite.`,
        },
        week: { title: 'Une semaine pour confirmer', body: `Ouvrez ${n('g')} et donnez-lui une ${fq('Date limite')}${NB}: ${fq('Un jour')} au plus tard une semaine après aujourd’hui. Si elle n’est pas faite à temps, elle échoue.` },
      },
      hints: {
        'not-task': `Cette étape doit être une activité${NB}: dans ${fq('Qu’est-ce que c’est?')}, choisissez ${fq('Une activité')}.`,
        'not-goal': `${n('d')} doit être l’objectif de ${n('line1')}${NB}: activez ${fq('Est-ce l’objectif de la ligne?')}, ou choisissez-la comme objectif en modifiant la ligne.`,
        'no-not-before': `${n('c')} n’a pas encore de ${fq('Pas avant')}.`,
        'not-before-wrong': `${fq('Pas avant')} doit être ${n('b')}, ${fq('quand elle a été faite')}, + 1 ${fq('heures')}.`,
        'no-deadline': `Elle n’a pas encore de ${fq('Date limite')}.`,
        'soft-deadline': `C’est l’${fq('Échéance conseillée')} (en retard, mais encore disponible). Utilisez la ${fq('Date limite')}${NB}: l’étape échoue quand elle passe.`,
        'deadline-wrong': `La ${fq('Date limite')} doit être ${n('b')}, ${fq('quand elle a été faite')}, + 5 ${fq('heures')}.`,
        'deadline-moves': `Une date comptée à partir d’aujourd’hui bouge chaque jour${NB}: choisissez plutôt ${fq('Un jour')}.`,
        'deadline-far': 'Choisissez un jour au plus tard une semaine après aujourd’hui.',
      },
      done: {
        title: 'Votre plan est prêt',
        body: `Essayez-le${NB}: marquez ${n('a')} comme faite, et ${n('b')} attend encore ${n('f')}. Une fois l’épicerie faite, ${n('c')} s’ouvre une heure plus tard et doit être faite en 4 heures; ${n('g')} échoue si elle n’est pas faite en moins d’une semaine.`,
        again: 'Vous pouvez refaire l’exercice quand vous voulez à partir de Paramètres → À propos.',
        keep: 'Le garder',
        remove: 'Retirer l’exercice',
        removeTitle: 'Retirer l’exercice?',
        removeBody: 'Les deux lignes de l’exercice et leurs étapes sont supprimées. Le reste de votre plan ne change pas.',
        removed: 'L’exercice a été retiré',
      },
    };
  },
  pt_BR: (f) => {
    const names: Record<Item, string> = {
      line1: 'Jantar',
      a: 'Escolher o cardápio',
      b: 'Comprar os ingredientes',
      c: 'Cozinhar o jantar',
      d: 'Servir o jantar',
      line2: 'Convidados',
      e: 'Fazer a lista de convidados',
      f: 'Enviar os convites',
      g: 'Confirmar quem vem',
    };
    const n = (k: Item) => q(names[k]);
    return {
      title: 'Prática',
      of: (p) => `${f.number(p.n)} de ${f.number(p.total)}`,
      optional: 'Opcional',
      collapse: 'Ocultar as instruções',
      expand: 'Mostrar as instruções',
      leave: 'Sair da prática',
      leaveTitle: 'Sair da prática?',
      leaveBody: 'O que você criou fica no seu plano. Você pode começar a prática de novo em Configurações → Sobre.',
      leaveConfirm: 'Sair',
      copy: (p) => `Copiar «${p.text}»`,
      copied: 'Copiado',
      suggestedName: 'Nome',
      suggestedDescription: 'Descrição (opcional)',
      checklist: 'Todas as partes da prática',
      inDialog: 'Prática',
      settingsButton: 'Prática: monte um plano pequeno',
      settingsHint: 'Um exercício guiado e opcional: duas linhas, sete etapas, uns 10 minutos. Você pode repetir quando quiser.',
      names,
      descriptions: {
        line1: 'Tudo para o jantar ficar pronto.',
        a: 'Uma entrada, um prato principal e uma sobremesa que todos possam comer.',
        b: 'Tudo o que está na lista de compras, para o número de convidados.',
        c: 'Começa uma hora depois das compras e precisa ficar pronto em 4 horas.',
        d: 'A mesa está posta e o jantar servido.',
        line2: 'Quem vem e como fica sabendo.',
        e: 'Os nomes e telefones das pessoas que você vai convidar.',
        f: 'Uma mensagem para todos da lista com o dia e o horário.',
        g: 'Anotar quem vem, em até uma semana.',
      },
      intro: {
        title: 'Prática: monte um plano pequeno',
        body: 'Você monta à mão o plano de um jantar em casa: duas linhas, sete etapas, uma etapa que espera a outra linha, uma janela de tempo e uma data-limite. As instruções acompanham o seu plano e marcam cada parte como feita, em qualquer ordem. Você só escreve nomes e descrições: o app dá a cada etapa a sua chave curta.',
        start: 'Começar a prática',
        later: 'Agora não',
      },
      stages: {
        line1: { title: `Crie a linha ${n('line1')}`, body: `Toque em «Adicionar» → «Nova linha» e escreva ${n('line1')} como «Nome da linha». Você pode escrever a primeira etapa na mesma janela, ou criar só a linha.` },
        a: { title: `Primeira etapa: ${n('a')}`, body: `Adicione a ${n('line1')} a etapa ${n('a')} («Adicionar» → «Nova etapa»): «Uma atividade» que não precisa de nada antes, então começa no «Início».` },
        b: { title: `${n('b')}, depois do cardápio`, body: `Adicione a ${n('line1')} a atividade ${n('b')}. Em «Do que depende?», escolha ${n('a')}.` },
        c: { title: `${n('c')}, depois das compras`, body: `Adicione ${n('c')} a ${n('line1')}, dependendo de ${n('b')}. A janela de tempo dela vem mais adiante na prática.` },
        d: { title: `${n('d')}, o objetivo`, body: `Adicione a atividade ${n('d')}, dependendo de ${n('c')}, e ative «É o objetivo da linha?»: é a etapa que termina ${n('line1')}.` },
        line2: { title: `Crie a linha ${n('line2')}`, body: `Toque de novo em «Adicionar» → «Nova linha» e chame de ${n('line2')}. Ela também começa no «Início», ao lado de ${n('line1')}.` },
        e: { title: `Primeira etapa de ${n('line2')}: ${n('e')}`, body: `Adicione a ${n('line2')} a atividade ${n('e')}, sem nada antes.` },
        f: { title: n('f'), body: `Adicione a ${n('line2')} a atividade ${n('f')}, dependendo de ${n('e')}.` },
        g: { title: n('g'), body: `Adicione ${n('g')} a ${n('line2')}, dependendo de ${n('f')}. Como é a última etapa da linha, é o objetivo dela.` },
        cross: { title: 'As compras esperam os convites', body: `Os ingredientes são comprados quando você sabe quem convidou. Abra ${n('b')} (toque nela e depois em «Editar etapa») e adicione ${n('f')} ao que ela precisa. No diagrama, agora um link vai de ${n('line2')} para ${n('line1')}.` },
        window: {
          title: `Uma janela de tempo para ${n('c')}`,
          body: `Abra ${n('c')} e, nas datas, coloque «Não antes de» em «Em relação a outra etapa»: ${n('b')}, «quando foi feita», + 1 «horas». Depois coloque a «Data-limite» do mesmo jeito, + 5 «horas». Ela abre uma hora depois das compras e tem 4 horas para ser feita.`,
        },
        week: { title: 'Uma semana para confirmar', body: `Abra ${n('g')} e dê a ela uma «Data-limite»: «Um dia» no máximo uma semana a partir de hoje. Se não estiver feita até lá, ela falha.` },
      },
      hints: {
        'not-task': 'Esta etapa precisa ser uma atividade: em «O que é?», escolha «Uma atividade».',
        'not-goal': `${n('d')} precisa ser o objetivo de ${n('line1')}: ative «É o objetivo da linha?», ou escolha a etapa como objetivo ao editar a linha.`,
        'no-not-before': `${n('c')} ainda não tem «Não antes de».`,
        'not-before-wrong': `«Não antes de» precisa ser ${n('b')}, «quando foi feita», + 1 «horas».`,
        'no-deadline': 'Ainda não tem «Data-limite».',
        'soft-deadline': 'Esse é o «Prazo recomendado» (atrasada, mas ainda disponível). Use a «Data-limite»: a etapa falha quando ela passa.',
        'deadline-wrong': `A «Data-limite» precisa ser ${n('b')}, «quando foi feita», + 5 «horas».`,
        'deadline-moves': 'Uma data contada a partir de hoje muda todos os dias: escolha «Um dia».',
        'deadline-far': 'Escolha um dia no máximo uma semana a partir de hoje.',
      },
      done: {
        title: 'Seu plano está pronto',
        body: `Experimente: marque ${n('a')} como feita e ${n('b')} continua esperando ${n('f')}. Quando as compras estiverem feitas, ${n('c')} abre uma hora depois e precisa ser feita em 4 horas; ${n('g')} falha se não estiver feita em até uma semana.`,
        again: 'Você pode repetir a prática quando quiser em Configurações → Sobre.',
        keep: 'Manter',
        remove: 'Remover a prática',
        removeTitle: 'Remover a prática?',
        removeBody: 'As duas linhas da prática e as etapas delas são apagadas. O resto do seu plano continua igual.',
        removed: 'A prática foi removida',
      },
    };
  },
};
