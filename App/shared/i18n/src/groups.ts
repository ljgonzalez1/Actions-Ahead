import type { LocaleInfo } from '@plan/config';

type Params = Readonly<Record<string, string | number>>;
interface GroupLabels {
  name: string;
  container: string;
  parent: string;
  position: string;
  top: string;
  members: string;
  empty: string;
  invalidParent: (p: Params) => string;
  cycle: (p: Params) => string;
  dependencyCycle: (p: Params) => string;
  detach: (step: string) => string;
}

const languages: Readonly<Record<LocaleInfo['language'], GroupLabels>> = {
  en: {
    name: 'Group', container: 'Group container', parent: 'Parent group', position: 'Position in the group', top: 'Top level',
    members: 'Group members', empty: 'This group has no members yet.',
    invalidParent: (p) => `Choose a group from the same line for ${p['step']}.`,
    cycle: (p) => `This group would contain itself through ${p['cycle']}.`,
    dependencyCycle: (p) => `A member of ${p['step']} would have to wait for its group to complete.`,
    detach: (step) => `${step} will move to the top level of the line.`,
  },
  es: {
    name: 'Grupo', container: 'Contenedor de grupo', parent: 'Grupo superior', position: 'Posición en el grupo', top: 'Nivel principal',
    members: 'Miembros del grupo', empty: 'Este grupo aún no tiene miembros.',
    invalidParent: (p) => `Elige un grupo de la misma línea para ${p['step']}.`,
    cycle: (p) => `Este grupo se contendría a sí mismo a través de ${p['cycle']}.`,
    dependencyCycle: (p) => `Un miembro de ${p['step']} tendría que esperar a que se complete su grupo.`,
    detach: (step) => `${step} pasará al nivel principal de la línea.`,
  },
  pt: {
    name: 'Grupo', container: 'Contêiner de grupo', parent: 'Grupo superior', position: 'Posição no grupo', top: 'Nível principal',
    members: 'Membros do grupo', empty: 'Este grupo ainda não tem membros.',
    invalidParent: (p) => `Escolha um grupo da mesma linha para ${p['step']}.`,
    cycle: (p) => `Este grupo conteria a si mesmo por meio de ${p['cycle']}.`,
    dependencyCycle: (p) => `Um membro de ${p['step']} teria de esperar a conclusão do próprio grupo.`,
    detach: (step) => `${step} irá para o nível principal da linha.`,
  },
  fr: {
    name: 'Groupe', container: 'Conteneur de groupe', parent: 'Groupe parent', position: 'Position dans le groupe', top: 'Niveau principal',
    members: 'Membres du groupe', empty: 'Ce groupe ne contient encore aucun élément.',
    invalidParent: (p) => `Choisissez un groupe de la même ligne pour ${p['step']}.`,
    cycle: (p) => `Ce groupe se contiendrait lui-même via ${p['cycle']}.`,
    dependencyCycle: (p) => `Un membre de ${p['step']} devrait attendre l’achèvement de son groupe.`,
    detach: (step) => `${step} passera au niveau principal de la ligne.`,
  },
  it: {
    name: 'Gruppo', container: 'Contenitore di gruppo', parent: 'Gruppo padre', position: 'Posizione nel gruppo', top: 'Livello principale',
    members: 'Elementi del gruppo', empty: 'Questo gruppo non contiene ancora elementi.',
    invalidParent: (p) => `Scegli un gruppo della stessa linea per ${p['step']}.`,
    cycle: (p) => `Questo gruppo conterrebbe sé stesso tramite ${p['cycle']}.`,
    dependencyCycle: (p) => `Un elemento di ${p['step']} dovrebbe attendere il completamento del suo gruppo.`,
    detach: (step) => `${step} passerà al livello principale della linea.`,
  },
  hi: {
    name: 'समूह', container: 'समूह का कंटेनर', parent: 'मूल समूह', position: 'समूह में स्थान', top: 'मुख्य स्तर',
    members: 'समूह के सदस्य', empty: 'इस समूह में अभी कोई सदस्य नहीं है।',
    invalidParent: (p) => `${p['step']} के लिए उसी लाइन का समूह चुनें।`,
    cycle: (p) => `यह समूह ${p['cycle']} के ज़रिए खुद को शामिल करेगा।`,
    dependencyCycle: (p) => `${p['step']} के किसी सदस्य को अपने समूह के पूरा होने तक इंतज़ार करना होगा।`,
    detach: (step) => `${step} लाइन के मुख्य स्तर पर चला जाएगा।`,
  },
};

export function groupMessages(locale: string) {
  const text = languages[locale.slice(0, 2) as LocaleInfo['language']] ?? languages.en;
  return {
    ...text,
    issues: {
      'group-parent-invalid': text.invalidParent,
      'group-cycle': text.cycle,
      'group-dependency-cycle': text.dependencyCycle,
    },
    changes: {
      'group-changed': (p: Params) => `${p['title']} · ${text.name} ${p['from']} → ${p['to']} · ${text.position} ${p['beforeOrder']} → ${p['order']}${p['beforeContainer'] === p['container'] ? '' : ` · ${text.container} ${p['container'] ? '+' : '−'}`}`,
    },
  };
}
