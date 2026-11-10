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
  left: string;
  right: string;
  match: Record<'title' | 'description' | 'line' | 'tab' | 'tag' | 'attachment' | 'type', string>;
}

const languages: Record<LocaleInfo['language'], NavigationMessages> = {
  en: {
    searchHint: 'Title, description, line, tab, tag or file',
    allTabs: 'All tabs', resultChanged: 'This result changed. Search again to open it.',
    connections: 'Connections', successors: 'Successors', filterNeighbours: 'Filter by title',
    copyStepLink: 'Copy step link', expandGroup: 'Expand group', collapseGroup: 'Collapse group',
    order: 'Line order', plan: 'Plan order', priority: 'Priority', name: 'Name', manual: 'Manual', left: 'Move line left', right: 'Move line right',
    match: { title: 'Title', description: 'Description', line: 'Line', tab: 'Tab', tag: 'Tag', attachment: 'Attachment', type: 'Type' },
  },
  es: {
    searchHint: 'Título, descripción, línea, pestaña, etiqueta o archivo',
    allTabs: 'Todas las pestañas', resultChanged: 'Este resultado cambió. Vuelve a buscar para abrirlo.',
    connections: 'Conexiones', successors: 'Sucesores', filterNeighbours: 'Filtrar por título',
    copyStepLink: 'Copiar enlace del paso', expandGroup: 'Expandir grupo', collapseGroup: 'Plegar grupo',
    order: 'Orden de líneas', plan: 'Orden del plan', priority: 'Prioridad', name: 'Nombre', manual: 'Manual', left: 'Mover línea a la izquierda', right: 'Mover línea a la derecha',
    match: { title: 'Título', description: 'Descripción', line: 'Línea', tab: 'Pestaña', tag: 'Etiqueta', attachment: 'Adjunto', type: 'Tipo' },
  },
  pt: {
    searchHint: 'Título, descrição, linha, aba, etiqueta ou arquivo',
    allTabs: 'Todas as abas', resultChanged: 'Este resultado mudou. Pesquise novamente para abri-lo.',
    connections: 'Conexões', successors: 'Etapas seguintes', filterNeighbours: 'Filtrar por título',
    copyStepLink: 'Copiar link da etapa', expandGroup: 'Expandir grupo', collapseGroup: 'Recolher grupo',
    order: 'Ordem das linhas', plan: 'Ordem do plano', priority: 'Prioridade', name: 'Nome', manual: 'Manual', left: 'Mover linha à esquerda', right: 'Mover linha à direita',
    match: { title: 'Título', description: 'Descrição', line: 'Linha', tab: 'Aba', tag: 'Etiqueta', attachment: 'Anexo', type: 'Tipo' },
  },
};

export function navigationMessages(locale: string): NavigationMessages {
  return languages[locale.slice(0, 2) as LocaleInfo['language']] ?? languages.en;
}
