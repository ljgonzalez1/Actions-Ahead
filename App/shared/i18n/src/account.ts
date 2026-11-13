import type { LocaleInfo } from '@plan/config';
import type { MailDeliveryState } from '@plan/core';

interface AccountMessages {
  avatar: { title: string; remove: string; tooLarge: string; unavailable: string };
  resetBody: (minutes: number) => string;
  mail: {
    title: string; unavailable: string; host: string; port: string; security: string; plain: string;
    authenticate: string; user: string; passwordHint: string; from: string; fromName: string;
    enabled: string; disabled: string; verified: string; needsCode: string;
    test: string; testFailed: string; code: string; codeSent: string; codeInvalid: string; verify: string; codeSubject: string; codeEmail: (code: string) => string;
    message: string; recipient: string; subject: string; body: string; send: string; refresh: string;
    delivery: Record<MailDeliveryState, string>;
  };
}

const messages: Record<LocaleInfo['language'], AccountMessages> = {
  en: {
    avatar: { title: 'Profile photo', remove: 'Remove photo', tooLarge: 'Choose a photo of up to 3 MiB.', unavailable: 'Photo unavailable' },
    resetBody: (minutes) => `Use the link to choose a new password. It expires in ${minutes} minutes.`,
    mail: {
      title: 'Email', unavailable: 'Configure the SMTP encryption key on the server to manage email.',
      host: 'SMTP host', port: 'Port', security: 'Connection security', plain: 'Local relay without TLS', authenticate: 'Authenticate',
      user: 'SMTP username', passwordHint: 'Leave the saved credentials blank to keep them.', from: 'Sender address', fromName: 'Sender name',
      enabled: 'Enable email', disabled: 'Email sending is disabled.', verified: 'Sender verified.', needsCode: 'Send a test and enter its code to verify this configuration.',
      test: 'Send test', testFailed: 'The mail server did not confirm delivery of the code. Check the connection and sender.',
      code: 'Verification code', codeSent: 'Enter the six-digit code from the test email within 15 minutes.',
      codeInvalid: 'The code is invalid, expired or already used. Request another test if needed.',
      verify: 'Verify', codeSubject: 'Action Plan SMTP verification', codeEmail: (code) => `Your verification code is ${code}. It expires in 15 minutes.`,
      message: 'Message a user', recipient: 'Recipient', subject: 'Subject', body: 'Message', send: 'Send message', refresh: 'Check delivery',
      delivery: { pending: 'Waiting to send.', sending: 'Sending…', accepted: 'The mail server accepted the message.', failed: 'Delivery failed. Check the recipient and SMTP settings before sending again.', uncertain: 'Delivery could not be confirmed. Check with the recipient before sending again.', disabled: 'Email settings changed or email is disabled.' },
    },
  },
  es: {
    avatar: { title: 'Foto de perfil', remove: 'Quitar foto', tooLarge: 'Elige una foto de hasta 3 MiB.', unavailable: 'Foto no disponible' },
    resetBody: (minutes) => `Usa el enlace para elegir una nueva contraseña. Caduca en ${minutes} minutos.`,
    mail: {
      title: 'Correo', unavailable: 'Configura en el servidor la clave de cifrado SMTP para administrar el correo.',
      host: 'Servidor SMTP', port: 'Puerto', security: 'Seguridad de la conexión', plain: 'Relay local sin TLS', authenticate: 'Usar autenticación',
      user: 'Usuario SMTP', passwordHint: 'Deja las credenciales guardadas en blanco para conservarlas.', from: 'Dirección del remitente', fromName: 'Nombre del remitente',
      enabled: 'Activar correo', disabled: 'El envío de correos está desactivado.', verified: 'Remitente verificado.', needsCode: 'Envía una prueba e ingresa su código para verificar esta configuración.',
      test: 'Enviar prueba', testFailed: 'El servidor de correo no confirmó el envío del código. Revisa la conexión y el remitente.',
      code: 'Código de verificación', codeSent: 'Ingresa el código de seis dígitos del correo de prueba dentro de 15 minutos.',
      codeInvalid: 'El código es incorrecto, venció o ya se usó. Envía otra prueba si es necesario.',
      verify: 'Verificar', codeSubject: 'Verificación SMTP de Action Plan', codeEmail: (code) => `Tu código de verificación es ${code}. Caduca en 15 minutos.`,
      message: 'Enviar un mensaje a un usuario', recipient: 'Destinatario', subject: 'Asunto', body: 'Mensaje', send: 'Enviar mensaje', refresh: 'Consultar envío',
      delivery: { pending: 'Pendiente de envío.', sending: 'Enviando…', accepted: 'El servidor de correo aceptó el mensaje.', failed: 'Falló el envío. Revisa el destinatario y la configuración SMTP antes de volver a enviar.', uncertain: 'No se pudo confirmar la entrega. Consulta al destinatario antes de volver a enviar.', disabled: 'La configuración cambió o el correo está desactivado.' },
    },
  },
  pt: {
    avatar: { title: 'Foto de perfil', remove: 'Remover foto', tooLarge: 'Escolha uma foto de até 3 MiB.', unavailable: 'Foto indisponível' },
    resetBody: (minutes) => `Use o link para escolher uma nova senha. Ele expira em ${minutes} minutos.`,
    mail: {
      title: 'E-mail', unavailable: 'Configure a chave de criptografia SMTP no servidor para gerenciar o e-mail.',
      host: 'Servidor SMTP', port: 'Porta', security: 'Segurança da conexão', plain: 'Relay local sem TLS', authenticate: 'Usar autenticação',
      user: 'Usuário SMTP', passwordHint: 'Deixe as credenciais salvas em branco para mantê-las.', from: 'Endereço do remetente', fromName: 'Nome do remetente',
      enabled: 'Ativar e-mail', disabled: 'O envio de e-mails está desativado.', verified: 'Remetente verificado.', needsCode: 'Envie um teste e digite o código para verificar a configuração.',
      test: 'Enviar teste', testFailed: 'O servidor de e-mail não confirmou o envio do código. Verifique a conexão e o remetente.',
      code: 'Código de verificação', codeSent: 'Digite o código de seis dígitos do e-mail de teste em até 15 minutos.',
      codeInvalid: 'O código é inválido, expirou ou já foi usado. Envie outro teste se necessário.',
      verify: 'Verificar', codeSubject: 'Verificação SMTP do Action Plan', codeEmail: (code) => `Seu código de verificação é ${code}. Ele expira em 15 minutos.`,
      message: 'Enviar mensagem a um usuário', recipient: 'Destinatário', subject: 'Assunto', body: 'Mensagem', send: 'Enviar mensagem', refresh: 'Consultar envio',
      delivery: { pending: 'Aguardando envio.', sending: 'Enviando…', accepted: 'O servidor de e-mail aceitou a mensagem.', failed: 'Falha no envio. Revise o destinatário e as configurações de SMTP antes de enviar novamente.', uncertain: 'Não foi possível confirmar a entrega. Consulte o destinatário antes de enviar novamente.', disabled: 'As configurações mudaram ou o e-mail está desativado.' },
    },
  },
};

export function accountMessages(locale: string | null | undefined): AccountMessages {
  return messages[locale?.slice(0, 2) as LocaleInfo['language']] ?? messages.en;
}
