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
};

export function installMessages(locale: string): InstallCopy {
  return languages[locale.slice(0, 2)] ?? en;
}
