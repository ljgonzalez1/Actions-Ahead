import type { LocaleInfo } from '@plan/config';
import type { EventStatus } from '@plan/core';

type ScheduleLabels = Record<'timezone' | 'successes' | 'closes' | 'occurrence' | 'series' | 'makeAbsolute' | 'quantity' | 'unit' | 'target' | 'collected' | 'funds' | 'currency' | 'balance' | 'free' | 'reserved' | 'paid' | 'thresholds' | 'minimum' | 'remaining' | 'missing' | 'periodClosed' | 'affected' | 'full' | 'summary' | 'decideFor' | 'undated' | 'newEvent', string>;

interface V8Messages {
  schedule: ScheduleLabels;
  events: Record<EventStatus, string>;
  priority: { very_high: string; low: string; inherit: string };
  reset: { title: string; email: string; updated: string; sent: string };
  offline: {
    review: string; pending: string; original: string; proposed: string; current: string;
    discard: string; discardConfirm: string;
    reasons: Record<'conflict' | 'expired' | 'incompatible' | 'unconfirmed', string>;
    cache: Record<'missing' | 'unreadable' | 'storage', string>;
  };
  gates: { enable: string; activation: string; doing: string; scheduled: string; group: string; targets: string; reason: string };
  backup: {
    title: string; unconfigured: string; disabled: string; rebuilding: string; ready: string; blocked: string; pending: string;
    disable: string; enable: string; reclone: string; pause: (target: string) => string; replace: (target: string) => string;
  };
  insert: string;
}

const en: V8Messages = {
  schedule: {
    timezone: 'Time zone (IANA)', successes: 'Required successes', closes: 'Period closes', occurrence: 'Edit this occurrence',
    series: 'Edit the series', makeAbsolute: 'Convert to fixed dates', quantity: 'Quantity progress', unit: 'Unit',
    target: 'Target', collected: 'Collected', funds: 'Funds', currency: 'Currency',
    balance: 'Total balance', free: 'Available balance', reserved: 'Reserved', paid: 'Confirmed paid',
    thresholds: 'Amount requirements', minimum: 'Minimum', remaining: 'Remaining', missing: 'Missing',
    periodClosed: 'Period closed', affected: 'Other steps use these amounts. Their availability may change.', full: 'Complete', summary: 'Summary',
    decideFor: 'Decide for', undated: 'Pending without a date', newEvent: 'Create event',
  },
  events: { failed: 'Failed', cancelled: 'Cancelled', outside: 'Off route', conflict: 'Time conflict', doing: 'Doing', done: 'Done', todo: 'To do', waiting: 'Waiting' },
  priority: { very_high: 'Very high', low: 'Low', inherit: 'Inherit' },
  reset: { title: 'Reset password', email: 'Email address', updated: 'Your password was updated.', sent: 'If the account exists, you’ll receive a password reset email.' },
  offline: {
      cache: { missing: 'This browser has no saved plan. Connect to open your plan and save an offline copy.', unreadable: 'The saved plan could not be read. Connect to download a fresh copy.', storage: 'This browser could not open its offline storage. Check the browser’s storage settings and try again.' },
      review: 'Changes to review', pending: 'Pending changes', original: 'Original', proposed: 'Local change', current: 'Current version',
      discard: 'Discard this change', discardConfirm: 'Discard this change and keep the ones that follow?',
      reasons: { conflict: 'The plan or the target changed. Check the current value before making a new edit.', expired: 'The last confirmed access is more than six hours old.', incompatible: 'The plan, device or installation no longer matches this draft.', unconfirmed: 'The server could not confirm this operation. Check the current value before trying again.' },
    },
  gates: { enable: 'Block actions during this event', activation: 'Activation', doing: 'While doing', scheduled: 'During the scheduled interval', group: 'Exclusive group', targets: 'Blocked steps and lines', reason: 'Reason' },
  backup: {
    title: 'PostgreSQL backup', unconfigured: 'Unconfigured', disabled: 'Disabled', rebuilding: 'Rebuilding', ready: 'Ready', blocked: 'Blocked', pending: 'pending',
    disable: 'Disable', enable: 'Enable and clone', reclone: 'Clone again', pause: (target) => `Pause backup to ${target}.`,
    replace: (target) => `Replace the copy at ${target} with a fresh copy of the primary database.`,
  },
  insert: 'Insert a node here',
};

const fr: V8Messages = {
  schedule: {
    timezone: 'Fuseau horaire (IANA)', successes: 'Réussites nécessaires', closes: 'Clôture de la période', occurrence: 'Modifier cette occurrence',
    series: 'Modifier la série', makeAbsolute: 'Convertir en dates fixes', quantity: 'Progression quantitative', unit: 'Unité',
    target: 'Objectif', collected: 'Obtenu', funds: 'Fonds', currency: 'Devise',
    balance: 'Solde total', free: 'Solde disponible', reserved: 'Réservé', paid: 'Paiement confirmé',
    thresholds: 'Conditions de montant', minimum: 'Minimum', remaining: 'Restant', missing: 'Manquant',
    periodClosed: 'Période clôturée', affected: 'D’autres étapes utilisent ces montants. Leur disponibilité peut changer.', full: 'Complet', summary: 'Résumé',
    decideFor: 'Décider pour', undated: 'En attente sans date', newEvent: 'Créer un événement',
  },
  events: { failed: 'Échoués', cancelled: 'Annulés', outside: 'Hors parcours', conflict: 'Conflit horaire', doing: 'En cours', done: 'Terminés', todo: 'À faire', waiting: 'En attente' },
  priority: { very_high: 'Très élevée', low: 'Basse', inherit: 'Hériter' },
  reset: { title: 'Réinitialiser le mot de passe', email: 'Adresse e-mail', updated: 'Votre mot de passe a été modifié.', sent: 'Si le compte existe, vous recevrez un e-mail de réinitialisation.' },
  offline: {
      cache: { missing: 'Ce navigateur ne contient aucun plan enregistré. Connectez-vous pour ouvrir votre plan et en conserver une copie hors ligne.', unreadable: 'La copie enregistrée est illisible. Connectez-vous pour télécharger une nouvelle copie.', storage: 'Ce navigateur n’a pas pu ouvrir son stockage hors ligne. Vérifiez les paramètres de stockage et réessayez.' },
      review: 'Modifications à vérifier', pending: 'Modifications en attente', original: 'Valeur initiale', proposed: 'Modification locale', current: 'Version actuelle',
      discard: 'Écarter cette modification', discardConfirm: 'Écarter cette modification et conserver les suivantes ?',
      reasons: { conflict: 'Le plan ou l’élément a changé. Vérifiez la valeur actuelle avant de le modifier.', expired: 'Le dernier accès confirmé date de plus de six heures.', incompatible: 'Le plan, l’appareil ou l’installation ne correspond plus à ce brouillon.', unconfirmed: 'Le serveur n’a pas confirmé cette opération. Vérifiez la valeur actuelle avant de réessayer.' },
    },
  gates: { enable: 'Bloquer des actions pendant cet événement', activation: 'Activation', doing: 'Pendant l’exécution', scheduled: 'Pendant la période prévue', group: 'Groupe d’exclusion mutuelle', targets: 'Étapes et lignes bloquées', reason: 'Motif' },
  backup: {
    title: 'Sauvegarde PostgreSQL', unconfigured: 'Non configurée', disabled: 'Désactivée', rebuilding: 'En cours de reconstruction', ready: 'Disponible', blocked: 'Bloquée', pending: 'en attente',
    disable: 'Désactiver', enable: 'Activer et cloner', reclone: 'Cloner à nouveau', pause: (target) => `Suspendre la sauvegarde vers ${target}.`,
    replace: (target) => `Remplacer la copie sur ${target} par une nouvelle copie de la base principale.`,
  },
  insert: 'Insérer un nœud ici',
};

const pt: V8Messages = {
  schedule: {
    timezone: 'Fuso horário (IANA)', successes: 'Sucessos necessários', closes: 'Fim do período', occurrence: 'Editar esta ocorrência',
    series: 'Editar a série', makeAbsolute: 'Converter em datas fixas', quantity: 'Progresso quantitativo', unit: 'Unidade',
    target: 'Meta', collected: 'Obtido', funds: 'Recursos financeiros', currency: 'Moeda',
    balance: 'Saldo total', free: 'Saldo disponível', reserved: 'Reservado', paid: 'Pagamento confirmado',
    thresholds: 'Requisitos de valores', minimum: 'Mínimo', remaining: 'Restantes', missing: 'Faltantes',
    periodClosed: 'Período encerrado', affected: 'Outras etapas usam esses valores. A disponibilidade delas pode mudar.', full: 'Completo', summary: 'Resumido',
    decideFor: 'Decidir para', undated: 'Pendentes sem data', newEvent: 'Criar evento',
  },
  events: { failed: 'Com falha', cancelled: 'Cancelados', outside: 'Fora da rota', conflict: 'Conflito de horário', doing: 'Em andamento', done: 'Concluídos', todo: 'A fazer', waiting: 'Em espera' },
  priority: { very_high: 'Muito alta', low: 'Baixa', inherit: 'Herdar' },
  reset: { title: 'Redefinir senha', email: 'E-mail', updated: 'Sua senha foi atualizada.', sent: 'Se a conta existir, você receberá um e-mail para redefinir a senha.' },
  offline: {
      cache: { missing: 'Este navegador não tem um plano salvo. Conecte-se para abrir seu plano e salvar uma cópia offline.', unreadable: 'Não foi possível ler o plano salvo. Conecte-se para baixar uma nova cópia.', storage: 'O navegador não conseguiu abrir o armazenamento offline. Confira as configurações de armazenamento e tente novamente.' },
      review: 'Alterações para revisar', pending: 'Alterações pendentes', original: 'Valor original', proposed: 'Alteração local', current: 'Versão atual',
      discard: 'Descartar esta alteração', discardConfirm: 'Descartar esta alteração e manter as seguintes?',
      reasons: { conflict: 'O plano ou o item mudou. Verifique o valor atual antes de editar.', expired: 'O último acesso confirmado foi há mais de seis horas.', incompatible: 'O plano, dispositivo ou instalação deixou de corresponder a este rascunho.', unconfirmed: 'O servidor não confirmou a operação. Verifique o valor atual antes de tentar novamente.' },
    },
  gates: { enable: 'Bloquear ações durante este evento', activation: 'Ativação', doing: 'Durante a execução', scheduled: 'Durante o intervalo programado', group: 'Grupo de exclusão mútua', targets: 'Etapas e linhas bloqueadas', reason: 'Motivo' },
  backup: {
    title: 'Backup do PostgreSQL', unconfigured: 'Não configurado', disabled: 'Desativado', rebuilding: 'Reconstruindo', ready: 'Disponível', blocked: 'Bloqueado', pending: 'pendentes',
    disable: 'Desativar', enable: 'Ativar e clonar', reclone: 'Clonar novamente', pause: (target) => `Pausar o backup em ${target}.`,
    replace: (target) => `Substituir a cópia em ${target} por uma nova cópia do banco principal.`,
  },
  insert: 'Inserir um nó aqui',
};

const messages: Record<LocaleInfo['language'], V8Messages> = {
  en,
  fr,
  pt,
  es: {
    schedule: {
      timezone: 'Zona horaria (IANA)', successes: 'Éxitos requeridos', closes: 'Cierre del período', occurrence: 'Editar esta ocurrencia',
      series: 'Editar la serie', makeAbsolute: 'Convertir a fechas fijas', quantity: 'Avance por cantidad', unit: 'Unidad',
      target: 'Meta', collected: 'Conseguido', funds: 'Fondos', currency: 'Moneda',
      balance: 'Saldo total', free: 'Saldo disponible', reserved: 'Reservado', paid: 'Pago confirmado',
      thresholds: 'Requisitos de monto', minimum: 'Mínimo', remaining: 'Restantes', missing: 'Faltantes',
      periodClosed: 'Período cerrado', affected: 'Otros pasos usan estos montos. Su disponibilidad puede cambiar.', full: 'Completo', summary: 'Resumido real',
      decideFor: 'Decidir para', undated: 'Pendientes sin fecha', newEvent: 'Crear evento',
    },
    events: { failed: 'Fallidos', cancelled: 'Cancelados', outside: 'Fuera de ruta', conflict: 'Conflicto temporal', doing: 'Haciendo', done: 'Hechos', todo: 'Sin hacer', waiting: 'En espera' },
    priority: { very_high: 'Muy alta', low: 'Baja', inherit: 'Heredar' },
    reset: { title: 'Restablecer contraseña', email: 'Correo electrónico', updated: 'Tu contraseña se actualizó.', sent: 'Si la cuenta existe, recibirás un correo para restablecer tu contraseña.' },
    offline: {
      cache: { missing: 'Este navegador no tiene un plan guardado. Conéctate para abrir el plan y guardar una copia sin conexión.', unreadable: 'No se pudo leer la copia guardada. Conéctate para descargar una nueva.', storage: 'El navegador no pudo abrir el almacenamiento sin conexión. Revisa sus ajustes de almacenamiento y vuelve a intentar.' },
      review: 'Cambios por revisar', pending: 'Cambios pendientes', original: 'Valor original', proposed: 'Cambio local', current: 'Versión actual',
      discard: 'Descartar este cambio', discardConfirm: '¿Descartar este cambio y conservar los siguientes?',
      reasons: { conflict: 'El plan o el elemento cambió. Revisa el valor actual antes de editarlo.', expired: 'Han pasado más de seis horas desde el último acceso confirmado.', incompatible: 'El plan, el dispositivo o la instalación ya no coinciden con este borrador.', unconfirmed: 'El servidor no pudo confirmar esta operación. Revisa el valor actual antes de volver a intentarlo.' },
    },
    gates: { enable: 'Bloquear acciones por evento', activation: 'Activación', doing: 'Mientras está haciendo', scheduled: 'Durante el intervalo', group: 'Grupo de exclusión mutua', targets: 'Acciones y líneas bloqueadas', reason: 'Motivo' },
    backup: {
      title: 'Respaldo de PostgreSQL', unconfigured: 'Sin configurar', disabled: 'Desactivado', rebuilding: 'Reconstruyendo', ready: 'Disponible', blocked: 'Bloqueado', pending: 'pendientes',
      disable: 'Desactivar', enable: 'Activar y clonar', reclone: 'Volver a clonar', pause: (target) => `Pausar las copias en ${target}.`,
      replace: (target) => `Sustituir la copia en ${target} por una nueva copia de la base principal.`,
    },
    insert: 'Agregar un nodo aquí',
  },
  it: {
    schedule: {
      timezone: 'Fuso orario (IANA)', successes: 'Successi richiesti', closes: 'Chiusura del periodo', occurrence: 'Modifica questa occorrenza',
      series: 'Modifica la serie', makeAbsolute: 'Converti in date fisse', quantity: 'Avanzamento quantitativo', unit: 'Unità',
      target: 'Obiettivo', collected: 'Raccolto', funds: 'Fondi', currency: 'Valuta',
      balance: 'Saldo totale', free: 'Saldo disponibile', reserved: 'Riservato', paid: 'Pagamento confermato',
      thresholds: 'Requisiti di importo', minimum: 'Minimo', remaining: 'Rimanenti', missing: 'Mancanti',
      periodClosed: 'Periodo chiuso', affected: 'Altri passaggi usano questi importi. La loro disponibilità può cambiare.', full: 'Completo', summary: 'Riepilogo',
      decideFor: 'Decidi per', undated: 'In attesa senza data', newEvent: 'Crea evento',
    },
    events: { failed: 'Falliti', cancelled: 'Annullati', outside: 'Fuori percorso', conflict: 'Conflitto di orario', doing: 'In corso', done: 'Completati', todo: 'Da fare', waiting: 'In attesa' },
    priority: { very_high: 'Molto alta', low: 'Bassa', inherit: 'Eredita' },
    reset: { title: 'Reimposta la password', email: 'Indirizzo email', updated: 'La password è stata aggiornata.', sent: 'Se l’account esiste, riceverai un’email per reimpostare la password.' },
    offline: {
      cache: { missing: 'Questo browser non ha un piano salvato. Collegati per aprire il piano e salvarne una copia offline.', unreadable: 'Impossibile leggere il piano salvato. Collegati per scaricare una nuova copia.', storage: 'Il browser non è riuscito ad aprire l’archivio offline. Controlla le impostazioni di archiviazione e riprova.' },
      review: 'Modifiche da verificare', pending: 'Modifiche in sospeso', original: 'Valore iniziale', proposed: 'Modifica locale', current: 'Versione attuale',
      discard: 'Scarta questa modifica', discardConfirm: 'Scartare questa modifica e conservare le successive?',
      reasons: { conflict: 'Il piano o l’elemento è cambiato. Controlla il valore attuale prima di modificarlo.', expired: 'Sono passate più di sei ore dall’ultimo accesso confermato.', incompatible: 'Il piano, il dispositivo o l’installazione non corrisponde più a questa bozza.', unconfirmed: 'Il server non ha confermato l’operazione. Controlla il valore attuale prima di riprovare.' },
    },
    gates: { enable: 'Blocca le azioni durante questo evento', activation: 'Attivazione', doing: 'Durante l’esecuzione', scheduled: 'Nell’intervallo programmato', group: 'Gruppo di esclusione reciproca', targets: 'Attività e linee bloccate', reason: 'Motivo' },
    backup: {
      title: 'Backup PostgreSQL', unconfigured: 'Non configurato', disabled: 'Disattivato', rebuilding: 'In ricostruzione', ready: 'Disponibile', blocked: 'Bloccato', pending: 'in attesa',
      disable: 'Disattiva', enable: 'Attiva e clona', reclone: 'Clona di nuovo', pause: (target) => `Sospendi il backup su ${target}.`,
      replace: (target) => `Sostituisci la copia su ${target} con una nuova copia del database principale.`,
    },
    insert: 'Inserisci un nodo qui',
  },
  hi: {
    schedule: {
      timezone: 'समय क्षेत्र (IANA)', successes: 'आवश्यक सफलताएँ', closes: 'अवधि समाप्ति', occurrence: 'यह घटना संपादित करें',
      series: 'श्रृंखला संपादित करें', makeAbsolute: 'निश्चित तारीखों में बदलें', quantity: 'मात्रा की प्रगति', unit: 'इकाई',
      target: 'लक्ष्य', collected: 'प्राप्त', funds: 'धनराशि', currency: 'मुद्रा',
      balance: 'कुल शेष', free: 'उपलब्ध शेष', reserved: 'आरक्षित', paid: 'भुगतान की पुष्टि',
      thresholds: 'राशि की आवश्यकताएँ', minimum: 'न्यूनतम', remaining: 'शेष', missing: 'बाकी',
      periodClosed: 'अवधि समाप्त', affected: 'अन्य चरण इन राशियों पर निर्भर हैं। उनकी उपलब्धता बदल सकती है।', full: 'पूरा', summary: 'सारांश',
      decideFor: 'इसके लिए निर्णय लें', undated: 'बिना तारीख के लंबित', newEvent: 'इवेंट बनाएँ',
    },
    events: { failed: 'विफल', cancelled: 'रद्द', outside: 'मार्ग से बाहर', conflict: 'समय का टकराव', doing: 'जारी', done: 'पूर्ण', todo: 'करना है', waiting: 'प्रतीक्षा में' },
    priority: { very_high: 'बहुत ऊँची', low: 'कम', inherit: 'लाइन की प्राथमिकता अपनाएँ' },
    reset: { title: 'पासवर्ड रीसेट करें', email: 'ईमेल पता', updated: 'आपका पासवर्ड बदल गया है।', sent: 'अगर खाता मौजूद है, तो पासवर्ड रीसेट करने के लिए आपको ईमेल मिलेगा।' },
    offline: {
      cache: { missing: 'इस ब्राउज़र में कोई योजना सहेजी नहीं गई है। अपनी योजना खोलने और ऑफ़लाइन कॉपी सहेजने के लिए कनेक्ट करें।', unreadable: 'सहेजी गई योजना पढ़ी नहीं जा सकी। नई कॉपी डाउनलोड करने के लिए कनेक्ट करें।', storage: 'ब्राउज़र ऑफ़लाइन स्टोरेज नहीं खोल सका। स्टोरेज सेटिंग देखें और फिर कोशिश करें।' },
      review: 'समीक्षा के लिए बदलाव', pending: 'लंबित बदलाव', original: 'मूल मान', proposed: 'स्थानीय बदलाव', current: 'मौजूदा संस्करण',
      discard: 'यह बदलाव हटाएँ', discardConfirm: 'क्या यह बदलाव हटाकर बाद के बदलाव रखें?',
      reasons: { conflict: 'योजना या आइटम बदल गया है। संपादन से पहले मौजूदा मान देखें।', expired: 'आखिरी पुष्टि किए गए एक्सेस को छह घंटे से ज़्यादा हो गए हैं।', incompatible: 'योजना, डिवाइस या इंस्टॉलेशन अब इस ड्राफ़्ट से मेल नहीं खाता।', unconfirmed: 'सर्वर इस कार्रवाई की पुष्टि नहीं कर सका। फिर कोशिश करने से पहले मौजूदा मान देखें।' },
    },
    gates: { enable: 'इस इवेंट के दौरान कार्रवाइयाँ रोकें', activation: 'सक्रिय होने का समय', doing: 'काम के दौरान', scheduled: 'निर्धारित अवधि में', group: 'परस्पर अनन्य समूह', targets: 'अवरुद्ध चरण और लाइनें', reason: 'कारण' },
    backup: {
      title: 'PostgreSQL बैकअप', unconfigured: 'कॉन्फ़िगर नहीं है', disabled: 'बंद', rebuilding: 'फिर से बन रहा है', ready: 'उपलब्ध', blocked: 'अवरुद्ध', pending: 'लंबित',
      disable: 'बंद करें', enable: 'चालू करें और कॉपी बनाएँ', reclone: 'फिर से कॉपी बनाएँ', pause: (target) => `${target} पर बैकअप रोकें।`,
      replace: (target) => `${target} की कॉपी को मुख्य डेटाबेस की नई कॉपी से बदलें।`,
    },
    insert: 'यहाँ एक नोड जोड़ें',
  },
};

const variants: Readonly<Record<string, V8Messages>> = {
  en_US: { ...en, events: { ...en.events, cancelled: 'Canceled' } },
  fr_CA: {
    ...fr,
    events: { ...fr.events, conflict: 'Conflit d’horaire' },
    reset: { ...fr.reset, email: 'Adresse courriel', sent: 'Si le compte existe, vous recevrez un courriel de réinitialisation.' },
  },
  pt_PT: {
    ...pt,
    events: { ...pt.events, doing: 'Em curso' },
    reset: { title: 'Repor a palavra-passe', email: 'Endereço de e-mail', updated: 'A sua palavra-passe foi atualizada.', sent: 'Se a conta existir, receberá um e-mail para repor a palavra-passe.' },
    offline: { ...pt.offline, review: 'Alterações a rever' },
  },
};

export function v8Messages(locale: string): V8Messages {
  const code = locale.replace('-', '_');
  return variants[code] ?? messages[code.slice(0, 2) as LocaleInfo['language']] ?? en;
}
