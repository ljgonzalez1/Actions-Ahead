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
  fr: {
    avatar: { title: 'Photo de profil', remove: 'Retirer la photo', tooLarge: 'Choisissez une photo de 3 Mio maximum.', unavailable: 'Photo indisponible' },
    resetBody: (minutes) => `Utilisez le lien pour choisir un nouveau mot de passe. Il expire dans ${minutes} minutes.`,
    mail: {
      title: 'E-mail', unavailable: 'Configurez la clé de chiffrement SMTP sur le serveur pour gérer les e-mails.',
      host: 'Serveur SMTP', port: 'Port', security: 'Sécurité de la connexion', plain: 'Relais local sans TLS', authenticate: 'Utiliser une authentification',
      user: 'Nom d’utilisateur SMTP', passwordHint: 'Laissez les identifiants enregistrés vides pour les conserver.', from: 'Adresse d’expédition', fromName: 'Nom de l’expéditeur',
      enabled: 'Activer les e-mails', disabled: 'L’envoi d’e-mails est désactivé.', verified: 'Expéditeur vérifié.', needsCode: 'Envoyez un test et saisissez son code pour vérifier la configuration.',
      test: 'Envoyer un test', testFailed: 'Le serveur de messagerie n’a pas confirmé l’envoi du code. Vérifiez la connexion et l’expéditeur.',
      code: 'Code de vérification', codeSent: 'Saisissez le code à six chiffres de l’e-mail de test dans les 15 minutes.',
      codeInvalid: 'Le code est invalide, a expiré ou a déjà été utilisé. Envoyez un autre test si nécessaire.',
      verify: 'Vérifier', codeSubject: 'Vérification SMTP d’Action Plan', codeEmail: (code) => `Votre code de vérification est ${code}. Il expire dans 15 minutes.`,
      message: 'Écrire à un utilisateur', recipient: 'Destinataire', subject: 'Objet', body: 'Message', send: 'Envoyer le message', refresh: 'Vérifier l’envoi',
      delivery: { pending: 'En attente d’envoi.', sending: 'Envoi en cours…', accepted: 'Le serveur de messagerie a accepté le message.', failed: 'Échec de l’envoi. Vérifiez le destinataire et les paramètres SMTP avant de réessayer.', uncertain: 'Envoi non confirmé. Consultez le destinataire avant de réessayer.', disabled: 'La configuration a changé ou les e-mails sont désactivés.' },
    },
  },
  it: {
    avatar: { title: 'Foto del profilo', remove: 'Rimuovi foto', tooLarge: 'Scegli una foto di massimo 3 MiB.', unavailable: 'Foto non disponibile' },
    resetBody: (minutes) => `Usa il link per scegliere una nuova password. Scade tra ${minutes} minuti.`,
    mail: {
      title: 'Email', unavailable: 'Configura la chiave di cifratura SMTP sul server per gestire le email.',
      host: 'Server SMTP', port: 'Porta', security: 'Sicurezza della connessione', plain: 'Relay locale senza TLS', authenticate: 'Usa autenticazione',
      user: 'Nome utente SMTP', passwordHint: 'Lascia vuote le credenziali salvate per mantenerle.', from: 'Indirizzo del mittente', fromName: 'Nome del mittente',
      enabled: 'Attiva email', disabled: 'L’invio di email è disattivato.', verified: 'Mittente verificato.', needsCode: 'Invia una prova e inserisci il codice per verificare la configurazione.',
      test: 'Invia prova', testFailed: 'Il server di posta non ha confermato l’invio del codice. Controlla la connessione e il mittente.',
      code: 'Codice di verifica', codeSent: 'Inserisci il codice a sei cifre dell’email di prova entro 15 minuti.',
      codeInvalid: 'Il codice non è valido, è scaduto o è già stato usato. Invia un’altra prova se necessario.',
      verify: 'Verifica', codeSubject: 'Verifica SMTP di Action Plan', codeEmail: (code) => `Il codice di verifica è ${code}. Scade tra 15 minuti.`,
      message: 'Scrivi a un utente', recipient: 'Destinatario', subject: 'Oggetto', body: 'Messaggio', send: 'Invia messaggio', refresh: 'Controlla invio',
      delivery: { pending: 'In attesa di invio.', sending: 'Invio in corso…', accepted: 'Il server di posta ha accettato il messaggio.', failed: 'Invio non riuscito. Verifica destinatario e impostazioni SMTP prima di riprovare.', uncertain: 'Invio non confermato. Contatta il destinatario prima di riprovare.', disabled: 'Le impostazioni sono cambiate o le email sono disattivate.' },
    },
  },
  hi: {
    avatar: { title: 'प्रोफ़ाइल फ़ोटो', remove: 'फ़ोटो हटाएँ', tooLarge: 'अधिकतम 3 MiB की फ़ोटो चुनें।', unavailable: 'फ़ोटो उपलब्ध नहीं है' },
    resetBody: (minutes) => `नया पासवर्ड चुनने के लिए लिंक खोलें। यह ${minutes} मिनट में समाप्त होगा।`,
    mail: {
      title: 'ईमेल', unavailable: 'ईमेल प्रबंधित करने के लिए सर्वर पर SMTP एन्क्रिप्शन कुंजी कॉन्फ़िगर करें।',
      host: 'SMTP सर्वर', port: 'पोर्ट', security: 'कनेक्शन सुरक्षा', plain: 'TLS के बिना स्थानीय रिले', authenticate: 'प्रमाणीकरण इस्तेमाल करें',
      user: 'SMTP उपयोगकर्ता नाम', passwordHint: 'सहेजे हुए क्रेडेंशियल रखने के लिए फ़ील्ड खाली छोड़ें।', from: 'प्रेषक का पता', fromName: 'प्रेषक का नाम',
      enabled: 'ईमेल चालू करें', disabled: 'ईमेल भेजना बंद है।', verified: 'प्रेषक सत्यापित है।', needsCode: 'सेटिंग सत्यापित करने के लिए परीक्षण ईमेल भेजें और उसका कोड दर्ज करें।',
      test: 'परीक्षण भेजें', testFailed: 'मेल सर्वर ने कोड भेजने की पुष्टि नहीं की। कनेक्शन और प्रेषक जाँचें।',
      code: 'सत्यापन कोड', codeSent: 'परीक्षण ईमेल का छह अंकों वाला कोड 15 मिनट के भीतर दर्ज करें।',
      codeInvalid: 'कोड अमान्य है, समाप्त हो गया है या पहले इस्तेमाल हो चुका है। ज़रूरत हो तो दूसरा परीक्षण भेजें।',
      verify: 'सत्यापित करें', codeSubject: 'Action Plan SMTP सत्यापन', codeEmail: (code) => `आपका सत्यापन कोड ${code} है। यह 15 मिनट में समाप्त होगा।`,
      message: 'उपयोगकर्ता को संदेश भेजें', recipient: 'प्राप्तकर्ता', subject: 'विषय', body: 'संदेश', send: 'संदेश भेजें', refresh: 'डिलीवरी की स्थिति देखें',
      delivery: { pending: 'भेजे जाने की प्रतीक्षा में।', sending: 'भेज रहे हैं…', accepted: 'मेल सर्वर ने संदेश स्वीकार कर लिया।', failed: 'भेजना विफल रहा। दोबारा भेजने से पहले प्राप्तकर्ता और SMTP सेटिंग जाँचें।', uncertain: 'डिलीवरी की पुष्टि नहीं हुई। दोबारा भेजने से पहले प्राप्तकर्ता से पूछें।', disabled: 'सेटिंग बदल गई हैं या ईमेल बंद है।' },
    },
  },
};

export function accountMessages(locale: string | null | undefined): AccountMessages {
  return messages[locale?.slice(0, 2) as LocaleInfo['language']] ?? messages.en;
}
