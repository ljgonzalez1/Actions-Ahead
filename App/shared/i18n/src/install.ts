interface InstallCopy {
  browser: string;
  other: string;
  share: string;
  home: string;
  webApp: string;
  add: string;
  editActions: string;
  safari: string;
  dock: string;
  chromium: string;
  chromeAndroid: string;
  edge: string;
  edgeAndroid: string;
  firefoxAndroid: string;
  firefoxWindows: string;
}

const en: InstallCopy = {
  browser: 'Browser and device', other: 'Open the website in a supported browser. The installation option depends on the browser and its version.',
  share: 'Open Share in the browser toolbar.', home: 'Choose Add to Home Screen.',
  webApp: 'Keep Open as Web App enabled if it appears.', add: 'Confirm Add and open Action Plan from its new icon.',
  editActions: 'If Add to Home Screen is missing in Safari, use Edit Actions at the bottom of Share.',
  safari: 'Open this website in Safari. Copy the address and paste it into Safari’s address bar.',
  dock: 'Open File or Share, choose Add to Dock, then confirm Add. Requires macOS Sonoma 14 or later.',
  chromium: 'Use the install icon in the address bar, or open More → Cast, save and share → Install page as app.',
  chromeAndroid: 'Open More → Add to Home screen → Install. Confirm Install if a prompt appears.',
  edge: 'Use App available in the address bar, or open Settings and more → Apps → Install this site as an app.',
  edgeAndroid: 'Open the browser menu and choose the installation option if available. Confirm Install.',
  firefoxAndroid: 'Open the browser menu and choose Install or Add to Home screen, then confirm.',
  firefoxWindows: 'Use the web apps button beside the address bar and confirm. The button appears in supported Firefox versions for Windows.',
};
const languages: Readonly<Record<string, InstallCopy>> = {
  en,
  es: {
    browser: 'Navegador y dispositivo', other: 'Abre el sitio en un navegador compatible. La opción de instalación depende del navegador y su versión.',
    share: 'Abre Compartir en la barra del navegador.', home: 'Selecciona Agregar a Inicio.',
    webApp: 'Mantén activado Abrir como app web si aparece.', add: 'Confirma Agregar y abre Action Plan desde el nuevo icono.',
    editActions: 'Si no aparece Agregar a Inicio en Safari, usa Editar acciones al final de Compartir.',
    safari: 'Abre este sitio en Safari. Copia la dirección y pégala en la barra de direcciones de Safari.',
    dock: 'Abre Archivo o Compartir, selecciona Agregar al Dock y confirma Agregar. Requiere macOS Sonoma 14 o posterior.',
    chromium: 'Usa el icono de instalación en la barra o abre Más → Transmitir, guardar y compartir → Instalar página como app.',
    chromeAndroid: 'Abre Más → Agregar a la pantalla principal → Instalar. Confirma Instalar si aparece un diálogo.',
    edge: 'Usa App disponible en la barra o abre Configuración y más → Aplicaciones → Instalar este sitio como aplicación.',
    edgeAndroid: 'Abre el menú del navegador y elige la opción de instalación si está disponible. Confirma Instalar.',
    firefoxAndroid: 'Abre el menú del navegador, selecciona Instalar o Agregar a la pantalla de inicio y confirma.',
    firefoxWindows: 'Usa el botón de aplicaciones web junto a la barra de direcciones y confirma. Aparece en versiones compatibles de Firefox para Windows.',
  },
  pt: {
    browser: 'Navegador e dispositivo', other: 'Abra o site em um navegador compatível. A opção de instalação depende do navegador e da versão.',
    share: 'Abra Compartilhar na barra do navegador.', home: 'Escolha Adicionar à Tela de Início.',
    webApp: 'Mantenha Abrir como App da Web ativado, se aparecer.', add: 'Confirme Adicionar e abra o Action Plan pelo novo ícone.',
    editActions: 'Se Adicionar à Tela de Início não aparecer no Safari, use Editar Ações no fim da lista de compartilhamento.',
    safari: 'Abra este site no Safari. Copie o endereço e cole-o na barra de endereços do Safari.',
    dock: 'Abra Arquivo ou Compartilhar, escolha Adicionar ao Dock e confirme Adicionar. Requer macOS Sonoma 14 ou posterior.',
    chromium: 'Use o ícone de instalação na barra ou abra Mais → Transmitir, salvar e compartilhar → Instalar página como app.',
    chromeAndroid: 'Abra Mais → Adicionar à tela inicial → Instalar. Confirme Instalar se aparecer uma caixa de diálogo.',
    edge: 'Use Aplicativo disponível na barra ou abra Configurações e mais → Aplicativos → Instalar este site como um aplicativo.',
    edgeAndroid: 'Abra o menu do navegador e escolha a opção de instalação, se disponível. Confirme Instalar.',
    firefoxAndroid: 'Abra o menu do navegador, selecione Instalar ou Adicionar à tela inicial e confirme.',
    firefoxWindows: 'Use o botão de aplicativos web ao lado da barra de endereço e confirme. Ele aparece nas versões compatíveis do Firefox para Windows.',
  },
  fr: {
    browser: 'Navigateur et appareil', other: 'Ouvrez le site dans un navigateur compatible. L’option d’installation dépend du navigateur et de sa version.',
    share: 'Ouvrez Partager dans la barre du navigateur.', home: 'Choisissez Sur l’écran d’accueil.',
    webApp: 'Laissez Ouvrir comme app web activé si l’option apparaît.', add: 'Confirmez Ajouter puis ouvrez Action Plan depuis la nouvelle icône.',
    editActions: 'Dans Safari, utilisez Modifier les actions en bas de la liste si Sur l’écran d’accueil est absent.',
    safari: 'Ouvrez ce site dans Safari. Copiez l’adresse puis collez-la dans la barre d’adresse de Safari.',
    dock: 'Ouvrez Fichier ou Partager, choisissez Ajouter au Dock et confirmez Ajouter. macOS Sonoma 14 ou version ultérieure est requis.',
    chromium: 'Utilisez l’icône d’installation ou ouvrez Plus → Caster, enregistrer et partager → Installer la page en tant qu’application.',
    chromeAndroid: 'Ouvrez Plus → Ajouter à l’écran d’accueil → Installer. Confirmez si une boîte de dialogue apparaît.',
    edge: 'Utilisez Application disponible ou ouvrez Paramètres et plus → Applications → Installer ce site en tant qu’application.',
    edgeAndroid: 'Ouvrez le menu du navigateur puis choisissez l’installation si elle est disponible. Confirmez Installer.',
    firefoxAndroid: 'Ouvrez le menu du navigateur, choisissez Installer ou Ajouter à l’écran d’accueil, puis confirmez.',
    firefoxWindows: 'Utilisez le bouton des applications web près de la barre d’adresse et confirmez. Il apparaît dans les versions compatibles de Firefox pour Windows.',
  },
  it: {
    browser: 'Browser e dispositivo', other: 'Apri il sito con un browser compatibile. L’opzione di installazione dipende dal browser e dalla versione.',
    share: 'Apri Condividi nella barra del browser.', home: 'Scegli Aggiungi a Home.',
    webApp: 'Mantieni attivo Apri come app web se compare.', add: 'Conferma Aggiungi e apri Action Plan dalla nuova icona.',
    editActions: 'Se Aggiungi a Home non compare in Safari, usa Modifica azioni in fondo a Condividi.',
    safari: 'Apri il sito in Safari. Copia e incolla l’indirizzo nella barra di Safari.',
    dock: 'Apri File o Condividi, scegli Aggiungi al Dock e conferma. Serve macOS Sonoma 14 o successivo.',
    chromium: 'Usa l’icona di installazione nella barra oppure Altro → Trasmetti, salva e condividi → Installa pagina come app.',
    chromeAndroid: 'Apri Altro → Aggiungi a schermata Home → Installa. Conferma se compare una finestra.',
    edge: 'Usa App disponibile oppure apri Impostazioni e altro → App → Installa il sito come app.',
    edgeAndroid: 'Apri il menu e scegli l’installazione se disponibile. Conferma Installa.',
    firefoxAndroid: 'Apri il menu, scegli Installa o Aggiungi a schermata Home e conferma.',
    firefoxWindows: 'Usa il pulsante App web accanto alla barra degli indirizzi e conferma. È presente nelle versioni di Firefox per Windows compatibili.',
  },
  hi: {
    browser: 'ब्राउज़र और डिवाइस', other: 'साइट को समर्थित ब्राउज़र में खोलें। इंस्टॉल का विकल्प ब्राउज़र और उसके वर्शन पर निर्भर है।',
    share: 'ब्राउज़र टूलबार से शेयर खोलें।', home: 'होम स्क्रीन पर जोड़ें चुनें।',
    webApp: 'अगर वेब ऐप के रूप में खोलें दिखे, तो उसे चालू रखें।', add: 'जोड़ें की पुष्टि करें और नए आइकन से Action Plan खोलें।',
    editActions: 'अगर Safari में होम स्क्रीन पर जोड़ें नहीं दिखता, तो शेयर की सूची के नीचे कार्रवाइयाँ संपादित करें चुनें।',
    safari: 'इस साइट को Safari में खोलें। पता कॉपी करके Safari के पता बार में पेस्ट करें।',
    dock: 'फ़ाइल या शेयर खोलें, Dock में जोड़ें चुनें और पुष्टि करें। macOS Sonoma 14 या बाद का वर्शन चाहिए।',
    chromium: 'पता बार में इंस्टॉल आइकन चुनें या ज़्यादा → कास्ट करें, सेव करें और शेयर करें → पेज को ऐप के रूप में इंस्टॉल करें खोलें।',
    chromeAndroid: 'ज़्यादा → होम स्क्रीन पर जोड़ें → इंस्टॉल करें खोलें। डायलॉग में पुष्टि करें।',
    edge: 'पता बार में ऐप उपलब्ध चुनें या सेटिंग और अन्य → ऐप्स → इस साइट को ऐप के रूप में इंस्टॉल करें खोलें।',
    edgeAndroid: 'ब्राउज़र मेनू में इंस्टॉल का विकल्प उपलब्ध हो तो चुनें और पुष्टि करें।',
    firefoxAndroid: 'ब्राउज़र मेनू में इंस्टॉल करें या होम स्क्रीन पर जोड़ें चुनकर पुष्टि करें।',
    firefoxWindows: 'पता बार के पास वेब ऐप्स बटन दबाकर पुष्टि करें। यह Windows के लिए Firefox के समर्थित वर्शन में दिखता है।',
  },
};

export function installMessages(locale: string): InstallCopy {
  return languages[locale.slice(0, 2)] ?? en;
}
