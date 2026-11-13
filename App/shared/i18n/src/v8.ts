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
};

export function v8Messages(locale: string): V8Messages {
  const code = locale.replace('-', '_');
  return messages[code.toLowerCase().slice(0, 2) as LocaleInfo['language']] ?? en;
}
