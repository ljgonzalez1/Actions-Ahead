import type { LocaleCode } from '@plan/config';
import type { ServicesErrorCode } from '@plan/core';
import type { Fmt } from '../../src/types.ts';

/**
 * v0.8.3 messages · services: Storage (S3 catalog, purge, avatars), e-mail configuration and verification, password recovery, backup database.
 * Same keys in every locale (the base is en_US; the tests compare every locale with it). Keys are
 * English camelCase; sentences with values are functions of an object.
 *
 * `servicesErrors` holds the sentences of the error codes of this area (SERVICES_ERROR_CODES): every
 * locale file spreads them into its `errors` record.
 */

type P = Readonly<Record<string, string | number>>;
type Sentences<K extends string> = Record<K, (p: P) => string>;

const s = (v: string | number | undefined): string => (v === undefined ? '' : String(v));

/* ───────────── Error sentences ───────────── */

const errors_en_US = (f: Fmt): Sentences<ServicesErrorCode> => {
  const field = (v: string | number | undefined): string =>
    ({ host: 'server', port: 'port', security: 'security', authUser: 'user', password: 'password', fromAddress: 'sender address', fromName: 'sender name', to: 'address', code: 'code', subject: 'subject', body: 'message', enabled: 'sending' })[
      s(v)
    ] ?? s(v);
  return {
    'storage-denied': () => 'The file storage refused access. An administrator must check its keys and permissions.',
    'storage-timeout': () => 'The file storage took too long to answer. Try again in a moment.',
    'storage-busy': () => 'The file could not be stored right now because many uploads are happening at once. Try again.',
    'storage-gone': () => 'That file is being deleted and cannot be used anymore. Upload it again.',
    'purge-token': () => 'The check is out of date. Check again before deleting.',
    'avatar-invalid': () => 'That file is not a picture that can be used (JPEG, PNG, WebP, GIF, HEIC, AVIF or TIFF). Choose another one.',
    'avatar-too-large': (p) => `The picture is too large (at most ${f.bytes(Number(p['max'] ?? 0))}). Choose a smaller one.`,
    'avatar-too-small': (p) => `The picture is too small (at least ${s(p['min'])} × ${s(p['min'])} pixels). Choose a larger one.`,
    'avatar-missing': () => 'The profile picture could not be found. You can upload it again.',
    'avatar-conflict': () => 'Your profile picture was changed on another device. Check it and try again.',
    'avatar-token': () => 'The chosen picture expired. Choose it again before sending the request.',
    'mail-invalid': (p) => `Check the ${field(p['field'])} field.`,
    'mail-conflict': () => 'The mail settings were saved somewhere else in the meantime. Load them again and redo your change.',
    'mail-secrets': () => 'The server has no key to protect the SMTP password (SECRETS_KEY), or the stored password was encrypted with another key. Set the key and enter the password again.',
    'mail-disabled': () => 'Sending email is turned off in the administration.',
    'mail-unverified': () => 'The mail settings are not verified yet. Send a test and enter the code in the administration.',
    'mail-code-wrong': (p) => `The code is not correct (${f.plural(Number(p['n'] ?? 0), { one: '# try left', other: '# tries left' })}).`,
    'mail-code-expired': () => 'The code expired. Send a new test.',
    'mail-code-stale': () => 'The settings changed after the code was sent. Send a new test.',
    'mail-code-used': () => 'That code was already used. Send a new test if you need one.',
    'mail-code-attempts': () => 'Too many wrong codes. Send a new test.',
    'mail-send-failed': (p) => {
      const why = p['reason'] ? ` (${s(p['reason'])})` : '';
      if (p['kind'] === 'ambiguous') return `It is not known whether the email arrived: the mail server disconnected while sending${why}. Check the inbox before sending it again.`;
      if (p['kind'] === 'definitive') return `The mail server refused the email${why}. Check the settings and the address.`;
      return `The mail server is not answering right now${why}. The email will be tried again automatically.`;
    },
    'mail-limit': (p) => `This address already received ${f.number(Number(p['max'] ?? 0))} emails today. Try again tomorrow or use another address.`,
    'mail-recipient-changed': () => 'The recipient’s email address changed after the preview. Review the message again.',
    'mail-config-changed': () => 'The mail settings changed after the preview. Review the message again.',
    'mail-no-address': () => 'This account has no email address. Add one to its profile first.',
    'mail-message-invalid': () => 'The message is not valid: check the subject and the text.',
    'reset-invalid': () => 'This link is no longer valid (it was used, it expired or it is incomplete). Ask for a new one.',
    'profile-identity': () => 'The username and the role of an account cannot be changed here.',
  };
};

const errors_en_GB = (f: Fmt): Sentences<ServicesErrorCode> => {
  const field = (v: string | number | undefined): string =>
    ({ host: 'server', port: 'port', security: 'security', authUser: 'user', password: 'password', fromAddress: 'sender address', fromName: 'sender name', to: 'address', code: 'code', subject: 'subject', body: 'message', enabled: 'sending' })[
      s(v)
    ] ?? s(v);
  return {
    'storage-denied': () => 'The file storage refused access. An administrator must check its keys and permissions.',
    'storage-timeout': () => 'The file storage took too long to answer. Try again in a moment.',
    'storage-busy': () => 'The file could not be stored just now because many uploads are happening at once. Try again.',
    'storage-gone': () => 'That file is being deleted and cannot be used any more. Upload it again.',
    'purge-token': () => 'The check is out of date. Check again before deleting.',
    'avatar-invalid': () => 'That file is not a picture that can be used (JPEG, PNG, WebP, GIF, HEIC, AVIF or TIFF). Choose another one.',
    'avatar-too-large': (p) => `The picture is too large (at most ${f.bytes(Number(p['max'] ?? 0))}). Choose a smaller one.`,
    'avatar-too-small': (p) => `The picture is too small (at least ${s(p['min'])} × ${s(p['min'])} pixels). Choose a larger one.`,
    'avatar-missing': () => 'The profile picture could not be found. You can upload it again.',
    'avatar-conflict': () => 'Your profile picture was changed on another device. Check it and try again.',
    'avatar-token': () => 'The chosen picture has expired. Choose it again before sending the request.',
    'mail-invalid': (p) => `Check the ${field(p['field'])} field.`,
    'mail-conflict': () => 'The mail settings were saved somewhere else in the meantime. Load them again and redo your change.',
    'mail-secrets': () => 'The server has no key to protect the SMTP password (SECRETS_KEY), or the stored password was encrypted with another key. Set the key and enter the password again.',
    'mail-disabled': () => 'Sending email is switched off in the administration.',
    'mail-unverified': () => 'The mail settings have not been verified yet. Send a test and enter the code in the administration.',
    'mail-code-wrong': (p) => `The code is not correct (${f.plural(Number(p['n'] ?? 0), { one: '# attempt left', other: '# attempts left' })}).`,
    'mail-code-expired': () => 'The code has expired. Send a new test.',
    'mail-code-stale': () => 'The settings changed after the code was sent. Send a new test.',
    'mail-code-used': () => 'That code has already been used. Send a new test if you need one.',
    'mail-code-attempts': () => 'Too many wrong codes. Send a new test.',
    'mail-send-failed': (p) => {
      const why = p['reason'] ? ` (${s(p['reason'])})` : '';
      if (p['kind'] === 'ambiguous') return `It is not known whether the email arrived: the mail server disconnected whilst sending${why}. Check the inbox before sending it again.`;
      if (p['kind'] === 'definitive') return `The mail server refused the email${why}. Check the settings and the address.`;
      return `The mail server is not answering at the moment${why}. The email will be tried again automatically.`;
    },
    'mail-limit': (p) => `This address has already received ${f.number(Number(p['max'] ?? 0))} emails today. Try again tomorrow or use another address.`,
    'mail-recipient-changed': () => 'The recipient’s email address changed after the preview. Review the message again.',
    'mail-config-changed': () => 'The mail settings changed after the preview. Review the message again.',
    'mail-no-address': () => 'This account has no email address. Add one to its profile first.',
    'mail-message-invalid': () => 'The message is not valid: check the subject and the text.',
    'reset-invalid': () => 'This link is no longer valid (it has been used, it has expired or it is incomplete). Ask for a new one.',
    'profile-identity': () => 'The username and the role of an account cannot be changed here.',
  };
};

const errors_es_CL = (f: Fmt): Sentences<ServicesErrorCode> => {
  const field = (v: string | number | undefined): string =>
    ({
      host: 'servidor',
      port: 'puerto',
      security: 'seguridad',
      authUser: 'usuario',
      password: 'contraseña',
      fromAddress: 'dirección del remitente',
      fromName: 'nombre del remitente',
      to: 'dirección',
      code: 'código',
      subject: 'asunto',
      body: 'mensaje',
      enabled: 'envío',
    })[s(v)] ?? s(v);
  return {
    'storage-denied': () => 'El almacenamiento de archivos rechazó el acceso. Un administrador debe revisar sus claves y permisos.',
    'storage-timeout': () => 'El almacenamiento de archivos tardó demasiado en responder. Vuelve a intentarlo en un momento.',
    'storage-busy': () => 'No se pudo guardar el archivo ahora porque hay muchas cargas al mismo tiempo. Vuelve a intentarlo.',
    'storage-gone': () => 'Ese archivo se está borrando y ya no se puede usar. Súbelo de nuevo.',
    'purge-token': () => 'La revisión está desactualizada. Vuelve a revisar antes de borrar.',
    'avatar-invalid': () => 'Ese archivo no es una imagen que se pueda usar (JPEG, PNG, WebP, GIF, HEIC, AVIF o TIFF). Elige otro.',
    'avatar-too-large': (p) => `La imagen es demasiado grande (máximo ${f.bytes(Number(p['max'] ?? 0))}). Elige una más liviana.`,
    'avatar-too-small': (p) => `La imagen es demasiado pequeña (mínimo ${s(p['min'])} × ${s(p['min'])} píxeles). Elige una más grande.`,
    'avatar-missing': () => 'No se encontró la foto de perfil. Puedes subirla de nuevo.',
    'avatar-conflict': () => 'Tu foto de perfil se cambió en otro dispositivo. Revísala y vuelve a intentarlo.',
    'avatar-token': () => 'La foto elegida venció. Vuelve a elegirla antes de enviar la solicitud.',
    'mail-invalid': (p) => `Revisa el campo ${field(p['field'])}.`,
    'mail-conflict': () => 'La configuración de correo se guardó en otro lugar mientras tanto. Vuelve a cargarla y aplica tu cambio de nuevo.',
    'mail-secrets': () => 'El servidor no tiene una clave para proteger la contraseña SMTP (SECRETS_KEY), o la contraseña guardada se cifró con otra clave. Configura la clave y vuelve a escribir la contraseña.',
    'mail-disabled': () => 'El envío de correos está desactivado en la administración.',
    'mail-unverified': () => 'La configuración de correo aún no está verificada. Envía una prueba y escribe el código en la administración.',
    'mail-code-wrong': (p) => `El código no es correcto (${f.plural(Number(p['n'] ?? 0), { one: 'queda # intento', other: 'quedan # intentos' })}).`,
    'mail-code-expired': () => 'El código venció. Envía una prueba nueva.',
    'mail-code-stale': () => 'La configuración cambió después de enviar el código. Envía una prueba nueva.',
    'mail-code-used': () => 'Ese código ya se usó. Envía una prueba nueva si la necesitas.',
    'mail-code-attempts': () => 'Demasiados códigos incorrectos. Envía una prueba nueva.',
    'mail-send-failed': (p) => {
      const why = p['reason'] ? ` (${s(p['reason'])})` : '';
      if (p['kind'] === 'ambiguous') return `No se sabe si el correo llegó: el servidor de correo se desconectó durante el envío${why}. Revisa la bandeja de entrada antes de enviarlo de nuevo.`;
      if (p['kind'] === 'definitive') return `El servidor de correo rechazó el envío${why}. Revisa la configuración y la dirección.`;
      return `El servidor de correo no responde en este momento${why}. El envío se volverá a intentar automáticamente.`;
    },
    'mail-limit': (p) => `Esta dirección ya recibió ${f.number(Number(p['max'] ?? 0))} correos hoy. Vuelve a intentarlo mañana o usa otra dirección.`,
    'mail-recipient-changed': () => 'La dirección de correo del destinatario cambió después de la vista previa. Revisa el mensaje de nuevo.',
    'mail-config-changed': () => 'La configuración de correo cambió después de la vista previa. Revisa el mensaje de nuevo.',
    'mail-no-address': () => 'Esta cuenta no tiene dirección de correo. Agrégala primero a su perfil.',
    'mail-message-invalid': () => 'El mensaje no es válido: revisa el asunto y el texto.',
    'reset-invalid': () => 'Este enlace ya no es válido (se usó, venció o está incompleto). Pide uno nuevo.',
    'profile-identity': () => 'Aquí no se puede cambiar el nombre de usuario ni el rol de una cuenta.',
  };
};

const errors_fr_CA = (f: Fmt): Sentences<ServicesErrorCode> => {
  const field = (v: string | number | undefined): string =>
    ({
      host: 'serveur',
      port: 'port',
      security: 'sécurité',
      authUser: 'utilisateur',
      password: 'mot de passe',
      fromAddress: 'adresse de l’expéditeur',
      fromName: 'nom de l’expéditeur',
      to: 'adresse',
      code: 'code',
      subject: 'objet',
      body: 'message',
      enabled: 'envoi',
    })[s(v)] ?? s(v);
  return {
    'storage-denied': () => 'Le stockage des fichiers a refusé l’accès. Un administrateur doit vérifier ses clés et ses permissions.',
    'storage-timeout': () => 'Le stockage des fichiers a mis trop de temps à répondre. Réessayez dans un instant.',
    'storage-busy': () => 'Le fichier n’a pas pu être enregistré maintenant, car beaucoup de téléversements ont lieu en même temps. Réessayez.',
    'storage-gone': () => 'Ce fichier est en cours de suppression et ne peut plus être utilisé. Téléversez-le de nouveau.',
    'purge-token': () => 'La vérification n’est plus à jour. Vérifiez de nouveau avant de supprimer.',
    'avatar-invalid': () => 'Ce fichier n’est pas une image utilisable (JPEG, PNG, WebP, GIF, HEIC, AVIF ou TIFF). Choisissez-en un autre.',
    'avatar-too-large': (p) => `L’image est trop lourde (au maximum ${f.bytes(Number(p['max'] ?? 0))}). Choisissez-en une plus légère.`,
    'avatar-too-small': (p) => `L’image est trop petite (au moins ${s(p['min'])} × ${s(p['min'])} pixels). Choisissez-en une plus grande.`,
    'avatar-missing': () => 'La photo de profil est introuvable. Vous pouvez la téléverser de nouveau.',
    'avatar-conflict': () => 'Votre photo de profil a été changée sur un autre appareil. Vérifiez-la et réessayez.',
    'avatar-token': () => 'La photo choisie a expiré. Choisissez-la de nouveau avant d’envoyer la demande.',
    'mail-invalid': (p) => `Vérifiez le champ ${field(p['field'])}.`,
    'mail-conflict': () => 'Les paramètres de courriel ont été enregistrés ailleurs entre-temps. Rechargez-les et refaites votre modification.',
    'mail-secrets': () => 'Le serveur n’a pas de clé pour protéger le mot de passe SMTP (SECRETS_KEY), ou le mot de passe enregistré a été chiffré avec une autre clé. Configurez la clé et entrez de nouveau le mot de passe.',
    'mail-disabled': () => 'L’envoi de courriels est désactivé dans l’administration.',
    'mail-unverified': () => 'Les paramètres de courriel ne sont pas encore vérifiés. Envoyez un test et entrez le code dans l’administration.',
    'mail-code-wrong': (p) => `Le code n’est pas valide (${f.plural(Number(p['n'] ?? 0), { one: '# essai restant', other: '# essais restants' })}).`,
    'mail-code-expired': () => 'Le code a expiré. Envoyez un nouveau test.',
    'mail-code-stale': () => 'Les paramètres ont changé après l’envoi du code. Envoyez un nouveau test.',
    'mail-code-used': () => 'Ce code a déjà été utilisé. Envoyez un nouveau test au besoin.',
    'mail-code-attempts': () => 'Trop de codes erronés. Envoyez un nouveau test.',
    'mail-send-failed': (p) => {
      const why = p['reason'] ? ` (${s(p['reason'])})` : '';
      if (p['kind'] === 'ambiguous') return `On ne sait pas si le courriel est arrivé, car le serveur de courriel s’est déconnecté pendant l’envoi${why}. Vérifiez la boîte de réception avant de le renvoyer.`;
      if (p['kind'] === 'definitive') return `Le serveur de courriel a refusé l’envoi${why}. Vérifiez les paramètres et l’adresse.`;
      return `Le serveur de courriel ne répond pas pour le moment${why}. L’envoi sera réessayé automatiquement.`;
    },
    'mail-limit': (p) => `Cette adresse a déjà reçu ${f.number(Number(p['max'] ?? 0))} courriels aujourd’hui. Réessayez demain ou utilisez une autre adresse.`,
    'mail-recipient-changed': () => 'L’adresse courriel du destinataire a changé après l’aperçu. Révisez le message de nouveau.',
    'mail-config-changed': () => 'Les paramètres de courriel ont changé après l’aperçu. Révisez le message de nouveau.',
    'mail-no-address': () => 'Ce compte n’a pas d’adresse courriel. Ajoutez-en une à son profil d’abord.',
    'mail-message-invalid': () => 'Le message n’est pas valide. Vérifiez l’objet et le texte.',
    'reset-invalid': () => 'Ce lien n’est plus valide (il a été utilisé, il a expiré ou il est incomplet). Demandez-en un nouveau.',
    'profile-identity': () => 'Le nom d’utilisateur et le rôle d’un compte ne peuvent pas être modifiés ici.',
  };
};

const errors_pt_BR = (f: Fmt): Sentences<ServicesErrorCode> => {
  const field = (v: string | number | undefined): string =>
    ({
      host: 'servidor',
      port: 'porta',
      security: 'segurança',
      authUser: 'usuário',
      password: 'senha',
      fromAddress: 'endereço do remetente',
      fromName: 'nome do remetente',
      to: 'endereço',
      code: 'código',
      subject: 'assunto',
      body: 'mensagem',
      enabled: 'envio',
    })[s(v)] ?? s(v);
  return {
    'storage-denied': () => 'O armazenamento de arquivos recusou o acesso. Um administrador precisa verificar as chaves e as permissões.',
    'storage-timeout': () => 'O armazenamento de arquivos demorou demais para responder. Tente de novo em instantes.',
    'storage-busy': () => 'Não foi possível salvar o arquivo agora porque há muitos envios ao mesmo tempo. Tente de novo.',
    'storage-gone': () => 'Esse arquivo está sendo excluído e não pode mais ser usado. Envie-o de novo.',
    'purge-token': () => 'A verificação está desatualizada. Verifique de novo antes de excluir.',
    'avatar-invalid': () => 'Esse arquivo não é uma imagem que possa ser usada (JPEG, PNG, WebP, GIF, HEIC, AVIF ou TIFF). Escolha outro.',
    'avatar-too-large': (p) => `A imagem é grande demais (no máximo ${f.bytes(Number(p['max'] ?? 0))}). Escolha uma menor.`,
    'avatar-too-small': (p) => `A imagem é pequena demais (no mínimo ${s(p['min'])} × ${s(p['min'])} pixels). Escolha uma maior.`,
    'avatar-missing': () => 'A foto de perfil não foi encontrada. Você pode enviá-la de novo.',
    'avatar-conflict': () => 'Sua foto de perfil foi alterada em outro dispositivo. Confira e tente de novo.',
    'avatar-token': () => 'A foto escolhida expirou. Escolha-a de novo antes de enviar a solicitação.',
    'mail-invalid': (p) => `Confira o campo ${field(p['field'])}.`,
    'mail-conflict': () => 'As configurações de e-mail foram salvas em outro lugar nesse meio-tempo. Carregue-as de novo e refaça sua alteração.',
    'mail-secrets': () => 'O servidor não tem uma chave para proteger a senha SMTP (SECRETS_KEY), ou a senha salva foi criptografada com outra chave. Configure a chave e digite a senha de novo.',
    'mail-disabled': () => 'O envio de e-mails está desativado na administração.',
    'mail-unverified': () => 'As configurações de e-mail ainda não foram verificadas. Envie um teste e digite o código na administração.',
    'mail-code-wrong': (p) => `O código não está correto (${f.plural(Number(p['n'] ?? 0), { one: 'resta # tentativa', other: 'restam # tentativas' })}).`,
    'mail-code-expired': () => 'O código expirou. Envie um novo teste.',
    'mail-code-stale': () => 'As configurações mudaram depois do envio do código. Envie um novo teste.',
    'mail-code-used': () => 'Esse código já foi usado. Envie um novo teste se precisar.',
    'mail-code-attempts': () => 'Códigos errados demais. Envie um novo teste.',
    'mail-send-failed': (p) => {
      const why = p['reason'] ? ` (${s(p['reason'])})` : '';
      if (p['kind'] === 'ambiguous') return `Não se sabe se o e-mail chegou: o servidor de e-mail se desconectou durante o envio${why}. Confira a caixa de entrada antes de enviar de novo.`;
      if (p['kind'] === 'definitive') return `O servidor de e-mail recusou o envio${why}. Confira as configurações e o endereço.`;
      return `O servidor de e-mail não está respondendo agora${why}. O envio será tentado de novo automaticamente.`;
    },
    'mail-limit': (p) => `Este endereço já recebeu ${f.number(Number(p['max'] ?? 0))} e-mails hoje. Tente de novo amanhã ou use outro endereço.`,
    'mail-recipient-changed': () => 'O endereço de e-mail do destinatário mudou depois da prévia. Revise a mensagem de novo.',
    'mail-config-changed': () => 'As configurações de e-mail mudaram depois da prévia. Revise a mensagem de novo.',
    'mail-no-address': () => 'Esta conta não tem endereço de e-mail. Adicione um ao perfil primeiro.',
    'mail-message-invalid': () => 'A mensagem não é válida: confira o assunto e o texto.',
    'reset-invalid': () => 'Este link não é mais válido (foi usado, expirou ou está incompleto). Peça um novo.',
    'profile-identity': () => 'O nome de usuário e a função de uma conta não podem ser alterados aqui.',
  };
};

export const servicesErrors: Readonly<Record<LocaleCode, (f: Fmt) => Sentences<ServicesErrorCode>>> = {
  en_US: errors_en_US,
  en_GB: errors_en_GB,
  es_CL: errors_es_CL,
  fr_CA: errors_fr_CA,
  pt_BR: errors_pt_BR,
};

/* ───────────── Messages ───────────── */

const en_US = (f: Fmt) => {
  void f;
  return {
    // The screens of this area (avatars, password recovery, stored files)
    ...servicesUi.en_US(f),
    /** Emails written by the server (the greeting, footer and «Sign in» come from `mail` of the locale) */
    mail: {
      code: {
        subject: (p: { site: string }) => `Verification code for ${p.site}`,
        body: (p: { code: string; minutes: number }) => `Your code to verify the mail settings is ${p.code}. It is valid for ${p.minutes} minutes: enter it in the administration.`,
        hint: 'If you did not ask for this code, someone is changing the mail settings of the app: check the administration.',
      },
      reset: {
        subject: (p: { site: string }) => `Choose a new password for ${p.site}`,
        body: (p: { username: string; minutes: number }) => `Someone asked to reset the password of the account «${p.username}». Open the link within ${p.minutes} minutes to choose a new password.`,
        ignore: 'If it was not you, ignore this email: your password stays the same.',
        button: 'Choose a new password',
      },
      message: {
        signature: (p: { site: string }) => `This message was written by the administrator of ${p.site}.`,
      },
      alert: {
        subject: (p: { site: string; subject: string }) => `[${p.site}] ${p.subject}`,
      },
    },
  };
};

type Shape = ReturnType<typeof en_US>;

export const services: Readonly<Record<LocaleCode, (f: Fmt) => Shape>> = {
  en_US,
  en_GB: (f) => {
    void f;
    return {
      // The screens of this area (avatars, password recovery, stored files)
      ...servicesUi.en_GB(f),
      mail: {
        code: {
          subject: (p) => `Verification code for ${p.site}`,
          body: (p) => `Your code to verify the mail settings is ${p.code}. It is valid for ${p.minutes} minutes: enter it in the administration.`,
          hint: 'If you did not ask for this code, someone is changing the mail settings of the app: check the administration.',
        },
        reset: {
          subject: (p) => `Choose a new password for ${p.site}`,
          body: (p) => `Someone asked to reset the password of the account «${p.username}». Open the link within ${p.minutes} minutes to choose a new password.`,
          ignore: 'If it was not you, ignore this email: your password stays the same.',
          button: 'Choose a new password',
        },
        message: {
          signature: (p) => `This message was written by the administrator of ${p.site}.`,
        },
        alert: {
          subject: (p) => `[${p.site}] ${p.subject}`,
        },
      },
    };
  },
  es_CL: (f) => {
    void f;
    return {
      // The screens of this area (avatars, password recovery, stored files)
      ...servicesUi.es_CL(f),
      mail: {
        code: {
          subject: (p) => `Código de verificación de ${p.site}`,
          body: (p) => `Tu código para verificar la configuración de correo es ${p.code}. Vale por ${p.minutes} minutos: escríbelo en la administración.`,
          hint: 'Si no pediste este código, alguien está cambiando la configuración de correo de la app: revisa la administración.',
        },
        reset: {
          subject: (p) => `Elige una contraseña nueva para ${p.site}`,
          body: (p) => `Alguien pidió restablecer la contraseña de la cuenta «${p.username}». Abre el enlace dentro de ${p.minutes} minutos para elegir una contraseña nueva.`,
          ignore: 'Si no fuiste tú, ignora este correo: tu contraseña sigue igual.',
          button: 'Elegir una contraseña nueva',
        },
        message: {
          signature: (p) => `Este mensaje lo escribió el administrador de ${p.site}.`,
        },
        alert: {
          subject: (p) => `[${p.site}] ${p.subject}`,
        },
      },
    };
  },
  fr_CA: (f) => {
    void f;
    return {
      // The screens of this area (avatars, password recovery, stored files)
      ...servicesUi.fr_CA(f),
      mail: {
        code: {
          subject: (p) => `Code de vérification de ${p.site}`,
          body: (p) => `Votre code pour vérifier les paramètres de courriel est ${p.code}. Il est valide pendant ${p.minutes} minutes. Entrez-le dans l’administration.`,
          hint: 'Si vous n’avez pas demandé ce code, quelqu’un modifie les paramètres de courriel de l’application. Vérifiez l’administration.',
        },
        reset: {
          subject: (p) => `Choisissez un nouveau mot de passe pour ${p.site}`,
          body: (p) => `Quelqu’un a demandé de réinitialiser le mot de passe du compte « ${p.username} ». Ouvrez le lien d’ici ${p.minutes} minutes pour choisir un nouveau mot de passe.`,
          ignore: 'Si ce n’était pas vous, ignorez ce courriel. Votre mot de passe reste le même.',
          button: 'Choisir un nouveau mot de passe',
        },
        message: {
          signature: (p) => `Ce message a été écrit par l’administrateur de ${p.site}.`,
        },
        alert: {
          subject: (p) => `[${p.site}] ${p.subject}`,
        },
      },
    };
  },
  pt_BR: (f) => {
    void f;
    return {
      // The screens of this area (avatars, password recovery, stored files)
      ...servicesUi.pt_BR(f),
      mail: {
        code: {
          subject: (p) => `Código de verificação de ${p.site}`,
          body: (p) => `Seu código para verificar as configurações de e-mail é ${p.code}. Ele vale por ${p.minutes} minutos: digite-o na administração.`,
          hint: 'Se você não pediu este código, alguém está alterando as configurações de e-mail do app: confira a administração.',
        },
        reset: {
          subject: (p) => `Escolha uma nova senha para ${p.site}`,
          body: (p) => `Alguém pediu para redefinir a senha da conta «${p.username}». Abra o link em até ${p.minutes} minutos para escolher uma nova senha.`,
          ignore: 'Se não foi você, ignore este e-mail: sua senha continua a mesma.',
          button: 'Escolher uma nova senha',
        },
        message: {
          signature: (p) => `Esta mensagem foi escrita pelo administrador de ${p.site}.`,
        },
        alert: {
          subject: (p) => `[${p.site}] ${p.subject}`,
        },
      },
    };
  },
};

/* ───────────── Screens: avatars, password recovery, stored files ───────────── */

const ui_en_US = (f: Fmt) => ({
  avatar: {
    title: 'Profile picture',
    optional: 'Profile picture (optional)',
    none: 'No profile picture yet',
    choose: 'Choose a picture',
    change: 'Change picture',
    remove: 'Remove picture',
    use: 'Use this picture',
    save: 'Save picture',
    current: 'Current picture',
    editor: 'Adjust the picture',
    editorHint: 'Drag the picture or use the arrow keys to move it, and the slider or + and − to zoom. What is inside the circle is kept.',
    zoom: 'Zoom',
    checking: 'Checking the picture…',
    uploading: (p: { pct: number }) => `Uploading the picture… ${f.number(p.pct)} %`,
    saved: 'Profile picture saved',
    removed: 'Profile picture removed',
    ready: 'The picture will be sent with the request.',
    keepOld: 'Your current picture stays until the new one is saved.',
    unreadable: 'This file cannot be read as a picture. Choose a JPEG, PNG or WebP picture.',
    noPreview: 'This browser cannot show this kind of picture: the server will keep the centered square.',
    chooseAgain: 'The chosen picture expired: choose it again. The rest of the form is kept.',
    alt: (p: { name: string }) => `Profile picture of ${p.name}`,
    removeTitle: 'Remove the profile picture?',
    removeHint: 'The picture is deleted. You can upload another one at any time.',
  },
  recovery: {
    forgot: 'Forgot your password?',
    title: 'Recover your password',
    hint: 'Write the email address of your account. If it belongs to an account, a link to choose a new password will arrive there.',
    send: 'Send link',
    sending: 'Sending…',
    sent: (p: { minutes: number }) => `If that address belongs to an account, a link is on its way. Check your inbox and the spam folder: the link works once, for ${f.number(p.minutes)} minutes.`,
    emailInvalid: 'Write a valid email address.',
    resetTitle: 'Choose a new password',
    checking: 'Checking the link…',
    resetHint: 'Write your new password twice. When it is saved, every open session ends and you sign in with the new password.',
    save: 'Save the new password',
    saving: 'Saving…',
    done: 'Your password was changed. Sign in with the new one.',
    askNew: 'Ask for a new link',
    unavailable: 'Password recovery by email is not available on this server right now. Contact the administrator.',
  },
  files: {
    missing: 'This file is no longer in the storage. You can delete it from the list and upload it again.',
    denied: 'The storage did not allow reading this file. An administrator must check the storage settings.',
    temporary: 'This file could not be loaded right now. The rest of the app keeps working.',
    retry: 'Try again',
    unavailable: 'Picture not available',
  },
});

type UiShape = ReturnType<typeof ui_en_US>;

const servicesUi: Readonly<Record<LocaleCode, (f: Fmt) => UiShape>> = {
  en_US: ui_en_US,
  en_GB: (f) => {
    const base = ui_en_US(f);
    return {
      ...base,
      avatar: {
        ...base.avatar,
        noPreview: 'This browser cannot show this kind of picture: the server will keep the centred square.',
        chooseAgain: 'The chosen picture has expired: choose it again. The rest of the form is kept.',
      },
      recovery: {
        ...base.recovery,
        sent: (p) => `If that address belongs to an account, a link is on its way. Check your inbox and the spam folder: the link works once, for ${f.number(p.minutes)} minutes.`,
        done: 'Your password has been changed. Sign in with the new one.',
      },
    };
  },
  es_CL: (f) => ({
    avatar: {
      title: 'Foto de perfil',
      optional: 'Foto de perfil (opcional)',
      none: 'Aún no hay foto de perfil',
      choose: 'Elegir una foto',
      change: 'Cambiar foto',
      remove: 'Quitar foto',
      use: 'Usar esta foto',
      save: 'Guardar foto',
      current: 'Foto actual',
      editor: 'Ajustar la foto',
      editorHint: 'Arrastra la foto o usa las flechas del teclado para moverla, y el control deslizante o + y − para acercarla. Se conserva lo que queda dentro del círculo.',
      zoom: 'Acercar',
      checking: 'Revisando la foto…',
      uploading: (p) => `Subiendo la foto… ${f.number(p.pct)} %`,
      saved: 'Foto de perfil guardada',
      removed: 'Foto de perfil quitada',
      ready: 'La foto se enviará con la solicitud.',
      keepOld: 'Tu foto actual se mantiene hasta que se guarde la nueva.',
      unreadable: 'Este archivo no se puede leer como imagen. Elige una foto JPEG, PNG o WebP.',
      noPreview: 'Este navegador no puede mostrar este tipo de imagen: el servidor conservará el cuadrado del centro.',
      chooseAgain: 'La foto elegida venció: vuelve a elegirla. El resto del formulario se mantiene.',
      alt: (p) => `Foto de perfil de ${p.name}`,
      removeTitle: '¿Quitar la foto de perfil?',
      removeHint: 'La foto se borra. Puedes subir otra cuando quieras.',
    },
    recovery: {
      forgot: '¿Olvidaste tu contraseña?',
      title: 'Recuperar tu contraseña',
      hint: 'Escribe la dirección de correo de tu cuenta. Si corresponde a una cuenta, te llegará ahí un enlace para elegir una contraseña nueva.',
      send: 'Enviar enlace',
      sending: 'Enviando…',
      sent: (p) => `Si esa dirección corresponde a una cuenta, va en camino un enlace. Revisa tu bandeja de entrada y la carpeta de spam: el enlace sirve una vez, durante ${f.number(p.minutes)} minutos.`,
      emailInvalid: 'Escribe una dirección de correo válida.',
      resetTitle: 'Elige una contraseña nueva',
      checking: 'Revisando el enlace…',
      resetHint: 'Escribe tu contraseña nueva dos veces. Al guardarla se cierran todas las sesiones abiertas y entras con la contraseña nueva.',
      save: 'Guardar la contraseña nueva',
      saving: 'Guardando…',
      done: 'Tu contraseña cambió. Inicia sesión con la nueva.',
      askNew: 'Pedir un enlace nuevo',
      unavailable: 'La recuperación de contraseña por correo no está disponible ahora en este servidor. Contacta al administrador.',
    },
    files: {
      missing: 'Este archivo ya no está en el almacenamiento. Puedes borrarlo de la lista y subirlo de nuevo.',
      denied: 'El almacenamiento no permitió leer este archivo. Un administrador debe revisar la configuración del almacenamiento.',
      temporary: 'Este archivo no se pudo cargar en este momento. El resto de la app sigue funcionando.',
      retry: 'Volver a intentar',
      unavailable: 'Imagen no disponible',
    },
  }),
  fr_CA: (f) => ({
    avatar: {
      title: 'Photo de profil',
      optional: 'Photo de profil (facultative)',
      none: 'Pas encore de photo de profil',
      choose: 'Choisir une photo',
      change: 'Changer la photo',
      remove: 'Retirer la photo',
      use: 'Utiliser cette photo',
      save: 'Enregistrer la photo',
      current: 'Photo actuelle',
      editor: 'Ajuster la photo',
      editorHint: 'Faites glisser la photo ou utilisez les flèches du clavier pour la déplacer, et le curseur ou + et − pour l’agrandir. Ce qui reste dans le cercle est conservé.',
      zoom: 'Agrandir',
      checking: 'Vérification de la photo…',
      uploading: (p) => `Téléversement de la photo… ${f.number(p.pct)} %`,
      saved: 'Photo de profil enregistrée',
      removed: 'Photo de profil retirée',
      ready: 'La photo sera envoyée avec la demande.',
      keepOld: 'Votre photo actuelle reste en place jusqu’à ce que la nouvelle soit enregistrée.',
      unreadable: 'Ce fichier ne peut pas être lu comme une image. Choisissez une photo JPEG, PNG ou WebP.',
      noPreview: 'Ce navigateur ne peut pas afficher ce type d’image. Le serveur conservera le carré du centre.',
      chooseAgain: 'La photo choisie a expiré. Choisissez-la de nouveau, le reste du formulaire est conservé.',
      alt: (p) => `Photo de profil de ${p.name}`,
      removeTitle: 'Retirer la photo de profil?',
      removeHint: 'La photo est supprimée. Vous pouvez en téléverser une autre en tout temps.',
    },
    recovery: {
      forgot: 'Mot de passe oublié?',
      title: 'Récupérer votre mot de passe',
      hint: 'Entrez l’adresse courriel de votre compte. Si elle correspond à un compte, un lien pour choisir un nouveau mot de passe y sera envoyé.',
      send: 'Envoyer le lien',
      sending: 'Envoi en cours…',
      sent: (p) => `Si cette adresse correspond à un compte, un lien est en route. Vérifiez votre boîte de réception et vos pourriels. Le lien fonctionne une seule fois, pendant ${f.number(p.minutes)} minutes.`,
      emailInvalid: 'Entrez une adresse courriel valide.',
      resetTitle: 'Choisissez un nouveau mot de passe',
      checking: 'Vérification du lien…',
      resetHint: 'Entrez votre nouveau mot de passe deux fois. Une fois enregistré, toutes les sessions ouvertes se ferment et vous vous connectez avec le nouveau mot de passe.',
      save: 'Enregistrer le nouveau mot de passe',
      saving: 'Enregistrement…',
      done: 'Votre mot de passe a été changé. Connectez-vous avec le nouveau.',
      askNew: 'Demander un nouveau lien',
      unavailable: 'La récupération du mot de passe par courriel n’est pas offerte sur ce serveur pour le moment. Communiquez avec l’administrateur.',
    },
    files: {
      missing: 'Ce fichier n’est plus dans le stockage. Vous pouvez le supprimer de la liste et le téléverser de nouveau.',
      denied: 'Le stockage n’a pas permis de lire ce fichier. Un administrateur doit vérifier les paramètres du stockage.',
      temporary: 'Ce fichier n’a pas pu être chargé pour le moment. Le reste de l’application continue de fonctionner.',
      retry: 'Réessayer',
      unavailable: 'Image non disponible',
    },
  }),
  pt_BR: (f) => ({
    avatar: {
      title: 'Foto de perfil',
      optional: 'Foto de perfil (opcional)',
      none: 'Ainda não há foto de perfil',
      choose: 'Escolher uma foto',
      change: 'Trocar foto',
      remove: 'Remover foto',
      use: 'Usar esta foto',
      save: 'Salvar foto',
      current: 'Foto atual',
      editor: 'Ajustar a foto',
      editorHint: 'Arraste a foto ou use as setas do teclado para movê-la, e o controle deslizante ou + e − para aproximar. Fica o que estiver dentro do círculo.',
      zoom: 'Aproximar',
      checking: 'Verificando a foto…',
      uploading: (p) => `Enviando a foto… ${f.number(p.pct)} %`,
      saved: 'Foto de perfil salva',
      removed: 'Foto de perfil removida',
      ready: 'A foto será enviada com a solicitação.',
      keepOld: 'Sua foto atual continua até a nova ser salva.',
      unreadable: 'Este arquivo não pode ser lido como imagem. Escolha uma foto JPEG, PNG ou WebP.',
      noPreview: 'Este navegador não consegue mostrar esse tipo de imagem: o servidor vai manter o quadrado do centro.',
      chooseAgain: 'A foto escolhida expirou: escolha-a de novo. O resto do formulário é mantido.',
      alt: (p) => `Foto de perfil de ${p.name}`,
      removeTitle: 'Remover a foto de perfil?',
      removeHint: 'A foto é excluída. Você pode enviar outra quando quiser.',
    },
    recovery: {
      forgot: 'Esqueceu sua senha?',
      title: 'Recuperar sua senha',
      hint: 'Digite o endereço de e-mail da sua conta. Se ele pertencer a uma conta, um link para escolher uma nova senha vai chegar lá.',
      send: 'Enviar link',
      sending: 'Enviando…',
      sent: (p) => `Se esse endereço pertencer a uma conta, um link está a caminho. Confira sua caixa de entrada e a pasta de spam: o link funciona uma vez, por ${f.number(p.minutes)} minutos.`,
      emailInvalid: 'Digite um endereço de e-mail válido.',
      resetTitle: 'Escolha uma nova senha',
      checking: 'Verificando o link…',
      resetHint: 'Digite sua nova senha duas vezes. Ao salvá-la, todas as sessões abertas são encerradas e você entra com a nova senha.',
      save: 'Salvar a nova senha',
      saving: 'Salvando…',
      done: 'Sua senha foi alterada. Entre com a nova.',
      askNew: 'Pedir um novo link',
      unavailable: 'A recuperação de senha por e-mail não está disponível neste servidor agora. Fale com o administrador.',
    },
    files: {
      missing: 'Este arquivo não está mais no armazenamento. Você pode excluí-lo da lista e enviá-lo de novo.',
      denied: 'O armazenamento não permitiu ler este arquivo. Um administrador precisa verificar as configurações do armazenamento.',
      temporary: 'Não foi possível carregar este arquivo agora. O resto do app continua funcionando.',
      retry: 'Tentar de novo',
      unavailable: 'Imagem indisponível',
    },
  }),
};
