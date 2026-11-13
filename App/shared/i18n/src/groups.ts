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
