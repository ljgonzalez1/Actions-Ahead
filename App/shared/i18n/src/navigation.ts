import type { LocaleInfo } from '@plan/config';

interface NavigationMessages {
  searchHint: string;
  allTabs: string;
  resultChanged: string;
  connections: string;
  successors: string;
  filterNeighbours: string;
  copyStepLink: string;
  expandGroup: string;
  collapseGroup: string;
  order: string;
  plan: string;
  priority: string;
  name: string;
  manual: string;
}

const languages: Record<LocaleInfo['language'], NavigationMessages> = {
  en: {
    searchHint: 'Title, description, line, tab, tag or file',
    allTabs: 'All tabs', resultChanged: 'This result changed. Search again to open it.',
    connections: 'Connections', successors: 'Successors', filterNeighbours: 'Filter by title',
    copyStepLink: 'Copy step link', expandGroup: 'Expand group', collapseGroup: 'Collapse group',
    order: 'Line order', plan: 'Plan order', priority: 'Priority', name: 'Name', manual: 'Manual',
  },
  es: {
    searchHint: 'Título, descripción, línea, pestaña, etiqueta o archivo',
    allTabs: 'Todas las pestañas', resultChanged: 'Este resultado cambió. Vuelve a buscar para abrirlo.',
    connections: 'Conexiones', successors: 'Sucesores', filterNeighbours: 'Filtrar por título',
    copyStepLink: 'Copiar enlace del paso', expandGroup: 'Expandir grupo', collapseGroup: 'Plegar grupo',
    order: 'Orden de líneas', plan: 'Orden del plan', priority: 'Prioridad', name: 'Nombre', manual: 'Manual',
  },
  fr: {
    searchHint: 'Titre, description, ligne, onglet, étiquette ou fichier',
    allTabs: 'Tous les onglets', resultChanged: 'Ce résultat a changé. Relancez la recherche pour l’ouvrir.',
    connections: 'Connexions', successors: 'Étapes suivantes', filterNeighbours: 'Filtrer par titre',
    copyStepLink: 'Copier le lien de l’étape', expandGroup: 'Développer le groupe', collapseGroup: 'Replier le groupe',
    order: 'Ordre des lignes', plan: 'Ordre du plan', priority: 'Priorité', name: 'Nom', manual: 'Manuel',
  },
  pt: {
    searchHint: 'Título, descrição, linha, aba, etiqueta ou arquivo',
    allTabs: 'Todas as abas', resultChanged: 'Este resultado mudou. Pesquise novamente para abri-lo.',
    connections: 'Conexões', successors: 'Etapas seguintes', filterNeighbours: 'Filtrar por título',
    copyStepLink: 'Copiar link da etapa', expandGroup: 'Expandir grupo', collapseGroup: 'Recolher grupo',
    order: 'Ordem das linhas', plan: 'Ordem do plano', priority: 'Prioridade', name: 'Nome', manual: 'Manual',
  },
  it: {
    searchHint: 'Titolo, descrizione, linea, scheda, tag o file',
    allTabs: 'Tutte le schede', resultChanged: 'Questo risultato è cambiato. Cerca di nuovo per aprirlo.',
    connections: 'Collegamenti', successors: 'Passaggi successivi', filterNeighbours: 'Filtra per titolo',
    copyStepLink: 'Copia il link del passaggio', expandGroup: 'Espandi gruppo', collapseGroup: 'Comprimi gruppo',
    order: 'Ordine delle linee', plan: 'Ordine del piano', priority: 'Priorità', name: 'Nome', manual: 'Manuale',
  },
  hi: {
    searchHint: 'शीर्षक, विवरण, लाइन, टैब, टैग या फ़ाइल',
    allTabs: 'सभी टैब', resultChanged: 'यह नतीजा बदल गया है। इसे खोलने के लिए फिर खोजें।',
    connections: 'कनेक्शन', successors: 'अगले चरण', filterNeighbours: 'शीर्षक से फ़िल्टर करें',
    copyStepLink: 'चरण का लिंक कॉपी करें', expandGroup: 'समूह खोलें', collapseGroup: 'समूह समेटें',
    order: 'लाइनों का क्रम', plan: 'योजना का क्रम', priority: 'प्राथमिकता', name: 'नाम', manual: 'मैन्युअल',
  },
};

export function navigationMessages(locale: string): NavigationMessages {
  if (locale === 'pt_PT') return { ...languages.pt, searchHint: 'Título, descrição, linha, separador, etiqueta ou ficheiro', allTabs: 'Todos os separadores' };
  return languages[locale.slice(0, 2) as LocaleInfo['language']] ?? languages.en;
}
