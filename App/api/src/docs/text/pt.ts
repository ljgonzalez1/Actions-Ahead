import type { DocText } from './types.ts';

/**
 * Document for assistants · Portuguese. One text for Brazil and Portugal: the words that change
 * between them (and the articles that go with them) come from `Words`; everything else is written
 * so that it reads naturally in both (no «você», no progressive forms, no clitics that differ).
 */
interface Words {
  file: string;
  files: string;
  File: string;
  FILE: string;
  tab: string;
  tabs: string;
  Tabs: string;
  TABS: string;
  aTab: string;
  theTabs: string;
  ofTheTab: string;
  ofTheTabs: string;
  mainTab: string;
  inMainTab: string;
  severalTabs: string;
  firstAfterMain: string;
  theDb: string;
  inTheDb: string;
  toTheDb: string;
  saveIt: string;
  uploadImp: string;
  uploadInf: string;
  uploaded: string;
  byDefault: string;
  ByDefault: string;
  charByChar: string;
  metro: string;
  anAddress: string;
  /** «Mudanças nas» (Brazil) / «Alterações às» (Portugal) */
  changesTo: string;
}

const BR: Words = {
  file: 'arquivo',
  files: 'arquivos',
  File: 'Arquivo',
  FILE: 'ARQUIVO',
  tab: 'aba',
  tabs: 'abas',
  Tabs: 'Abas',
  TABS: 'ABAS',
  aTab: 'Uma aba',
  theTabs: 'as abas',
  ofTheTab: 'da aba',
  ofTheTabs: 'das abas',
  mainTab: 'a aba principal',
  inMainTab: 'na aba principal',
  severalTabs: 'várias abas',
  firstAfterMain: 'a primeira depois da principal',
  theDb: 'o banco de dados',
  inTheDb: 'no banco de dados',
  toTheDb: 'ao banco de dados',
  saveIt: 'salve-o',
  uploadImp: 'envie',
  uploadInf: 'enviar',
  uploaded: 'enviado',
  byDefault: 'por padrão',
  ByDefault: 'Por padrão',
  charByChar: 'caractere por caractere',
  metro: 'metrô',
  anAddress: 'um endereço físico',
  changesTo: 'Mudanças nas',
};

const PT: Words = {
  file: 'ficheiro',
  files: 'ficheiros',
  File: 'Ficheiro',
  FILE: 'FICHEIRO',
  tab: 'separador',
  tabs: 'separadores',
  Tabs: 'Separadores',
  TABS: 'SEPARADORES',
  aTab: 'Um separador',
  theTabs: 'os separadores',
  ofTheTab: 'do separador',
  ofTheTabs: 'dos separadores',
  mainTab: 'o separador principal',
  inMainTab: 'no separador principal',
  severalTabs: 'vários separadores',
  firstAfterMain: 'o primeiro depois do principal',
  theDb: 'a base de dados',
  inTheDb: 'na base de dados',
  toTheDb: 'à base de dados',
  saveIt: 'guarde-o',
  uploadImp: 'carregue',
  uploadInf: 'carregar',
  uploaded: 'carregado',
  byDefault: 'por omissão',
  ByDefault: 'Por omissão',
  charByChar: 'carácter a carácter',
  metro: 'metro',
  anAddress: 'uma morada',
  changesTo: 'Alterações às',
};

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function portuguese(w: Words, language: string): DocText {
  return {
    language,
    titleCreate: 'Instruções para um assistente · um plano totalmente novo',
    titleUpdate: 'Instruções para um assistente · alterações ao meu plano',
    generated: ({ date, app, plan }) => `Gerado por ${app} em ${date} · plano atual: «${plan}»`,
    footer: ({ app }) => `${app} · entregue este documento inteiro ao seu assistente, sem alterações`,
    part0: {
      heading: 'PARTE 0 · ANTES DE COMEÇAR',
      introCreate: 'Este documento contém o seu pedido e tudo o que um assistente de IA (ChatGPT, Claude, Gemini, Copilot…) precisa para escrever um plano NOVO, que vai substituir o seu plano atual.',
      introUpdate: ({ plan }) => `Este documento contém o seu plano «${plan}», o que quer mudar nele e tudo o que um assistente de IA (ChatGPT, Claude, Gemini, Copilot…) precisa para fazer essas alterações.`,
      steps: ({ path }) => [
        `1. Abra o seu assistente e anexe este ${w.file} (ou copie e cole todo o texto).`,
        '2. Envie-o tal como está. O assistente responde com um bloco de texto em formato YAML: o novo tasks.yaml.',
        `3. Copie esse bloco (a maioria dos assistentes tem um botão para copiar) ou ${w.saveIt} como um ${w.file} chamado tasks.yaml.`,
        `4. No Action Plan, abra ${path} e cole ou escolha o ${w.file}.`,
        `5. O Action Plan verifica o ${w.file} e mostra o que vai mudar. Se encontrar um problema, indica exatamente qual e onde: copie a explicação, entregue-a ao assistente e ${w.uploadImp} a nova resposta.`,
        `O seu plano atual fica guardado como cópia de segurança e pode ser restaurado no mesmo lugar. As fotos e os documentos anexados ficam no Action Plan: nunca fazem parte do ${w.file}.`,
      ],
      dontEdit: 'Não altere as partes A a F: o assistente precisa delas tal como estão. O seu pedido já está na parte C.',
    },
    partA: {
      heading: 'PARTE A · CONTEXTO (para o assistente)',
      appHeading: 'A.1 O Action Plan',
      app: [
        `«Action Plan» é uma aplicação web (também funciona instalada como app em telefones e computadores) que mostra um plano pessoal ou de grupo como um diagrama, como um mapa de ${w.metro}. Cada LINHA é uma área ou uma grande tarefa do plano (por exemplo: Documentos, Saúde, Trabalho, Viagem): é desenhada como uma coluna com a sua própria cor e tem um objetivo. Cada ETAPA é uma ação, uma espera, uma decisão ou um marco, ligada às etapas de que depende.`,
        `${cap(w.theTabs)} agrupam linhas por tema da vida (por exemplo «Saúde» ou «Dinheiro»); uma linha pode estar em ${w.severalTabs}, e ${w.mainTab}, que existe sempre, mostra todas as linhas. Cada linha tem uma PRIORIDADE: high (alta), normal, secondary (secundária) ou optional (opcional).`,
        'O Action Plan também tem um calendário e lembretes, mostra quanto falta para o início e o fim de cada etapa e guarda o progresso: que etapas estão feitas, que opção foi escolhida em cada decisão e que datas foram inseridas.',
      ],
      fileHeading: `A.2 O ${w.file} tasks.yaml`,
      file: [
        `O ${w.file} tasks.yaml (YAML simples e sistemático) descreve o plano: ${w.theTabs}, as linhas, as etapas, as dependências, as datas, os prazos, as decisões, as prioridades e o progresso de cada etapa («state»). Cada elemento está ligado ${w.toTheDb} do Action Plan pelo seu uid (um identificador interno de 64 caracteres): se um uid muda, o Action Plan pensa que é outro elemento. Por isso as regras de uid deste documento são rígidas.`,
        `O Action Plan verifica todo o ${w.file} quando é ${w.uploaded}. Com qualquer erro, recusa o ${w.file} inteiro e não muda nada, explicando cada problema com o número da linha. Possíveis problemas que não são contradições (por exemplo um prazo que talvez não se cumpra) não bloqueiam nada: aparecem como avisos.`,
      ],
      roleHeading: 'A.3 O seu papel',
      roleCreate: `Aja como um intérprete rigoroso: transforme o que a pessoa escreve na parte C num ${w.file} tasks.yaml válido, seguindo a especificação da parte B e as regras da parte E, a partir do modelo da parte D. A sua única resposta é o ${w.file} (parte F).`,
      roleUpdate: `Aja como um intérprete rigoroso: aplique ao ${w.file} atual (parte D) exatamente as alterações que a pessoa pede na parte C, seguindo a especificação da parte B e as regras da parte E. O que a pessoa não pede para mudar fica idêntico. A sua única resposta é o ${w.file} (parte F).`,
      scope: [
        `A.4 Faça exatamente o que a parte C pede: nem mais, nem menos. Não acrescente etapas, datas, ${w.tabs} nem detalhes que a pessoa não mencionou ou que não decorrem diretamente do que escreveu; não deixe de fora nada do que pediu.`,
        `A.5 A pessoa pode escrever em qualquer idioma. Escreva todos os textos do ${w.file} (títulos, nomes, descrições, opções, notas, nomes ${w.ofTheTabs}) no idioma da parte C. As chaves e os valores fixos estão sempre em inglês (B.1).`,
      ],
    },
    english: {
      heading: 'B.1 A regra de ouro: chaves e valores fixos sempre em inglês',
      rule: `Cada CHAVE do ${w.file} (title, requires, date, priority…) e cada VALOR FIXO (task, decision, high, done, pending, bd, and, or…) é escrito em inglês, exatamente como neste documento, seja qual for o idioma deste documento ou do pedido. Só os TEXTOS são escritos no idioma da pessoa. Um ${w.file} com chaves ou valores fixos em outro idioma, com palavras equivalentes ou com outras maiúsculas é recusado: o Action Plan não o adapta.`,
      details: [
        `Textos em qualquer idioma: os valores de title, label, description, name (das linhas, ${w.ofTheTabs} e das opções), note, address, tags, contacts, links e os comentários.`,
        'Sempre em inglês e em minúsculas: todas as chaves; os valores de type, priority, state (done, pending), mode, kind e icon; as unidades de tempo (min, h, d, bd, w, mo, y); as palavras today e start; os campos de outras etapas (CHAVE.end, CHAVE.done…); os operadores and, or, not e a palavra none; true e false.',
        'As datas têm o formato AAAA-MM-DD ou AAAA-MM-DD HH:MM; nunca 10/03/2027 nem «10 de março».',
        'Erros frequentes (a coluna da esquerda é recusada, a da direita está certa):',
      ],
      tableLabel: 'ERRADO → CERTO',
      pairs: [
        ['titulo: / nome: (numa etapa)', 'title:'],
        ['requer: / depende_de:', 'requires:'],
        ['tipo: tarefa', 'type: task'],
        ['prioridade: alta', 'priority: high'],
        ['state: feito', 'state: done'],
        ['state: pendente', 'state: pending'],
        ['A e B', 'A and B'],
        ['A + 3 dias', 'A + 3 d'],
        ['A + 2 dias úteis', 'A + 2 bd'],
        ['hoje + 1 w', 'today + 1 w'],
        ['archived: sim', 'archived: true'],
      ],
    },
    partB: {
      heading: 'PARTE B · INSTRUÇÕES DETALHADAS E ESPECIFICAÇÃO',
      procedureHeading: 'B.2 Procedimento',
      procedureCreate: [
        '1) Leia toda a parte C antes de escrever qualquer coisa.',
        `2) Identifique as grandes áreas ou objetivos: cada um passa a ser uma LINHA (normalmente entre 1 e 8), com uma prioridade. Agrupe as linhas por tema em ${w.TABS} quando o plano abrange vários temas da vida. Identifique as ações concretas: cada uma passa a ser uma ETAPA de uma linha.`,
        '3) Defina as dependências: o que tem de ser feito antes de quê (requires). Uma etapa sem requisitos pode ser feita desde o início do plano.',
        '4) Acrescente só as datas, prazos e esperas que a pessoa mencionou (B.11). Interprete a linguagem do dia a dia como em B.3.',
        '5) Quando houver alternativas («se acontecer X faço A; senão B»), use uma decisão com opções (B.12).',
        `6) Escreva o ${w.file} como em B.4 a B.15, com os uids da parte D (B.15 e parte E). Cada etapa marcada à mão recebe «state: pending», a não ser que a pessoa diga que já está feita.`,
        '7) Percorra a lista de verificação de B.18 antes de responder.',
      ],
      procedureUpdate: [
        '1) Leia toda a parte C antes de escrever qualquer coisa.',
        `2) Encontre na parte D cada elemento que o pedido menciona (pelo título, pela chave ou pela descrição). Decida o que é acrescentado, alterado e removido. Todo o resto fica igual, ${w.charByChar}.`,
        '3) Defina as dependências do que é novo: o que tem de ser feito antes de quê (requires).',
        '4) Acrescente só as datas, prazos e esperas que a pessoa mencionou (B.11). Interprete a linguagem do dia a dia como em B.3.',
        '5) Quando houver alternativas, use uma decisão com opções (B.12).',
        `6) Escreva o ${w.file} como em B.4 a B.15, mantendo cada uid existente e usando os uids livres da parte D para os elementos novos (B.15 e parte E).`,
        '7) Percorra a lista de verificação de B.18 antes de responder.',
      ],
      interpretHeading: 'B.3 Como interpretar o que a pessoa escreve',
      interpret: [
        'B.3.1 «Tenho de fazer A antes de B» ou «B depende de A» → a etapa B tem «requires: A».',
        'B.3.2 «Antes de 15 de março» → «due: 2027-03-15» (vencimento: avisa, não bloqueia). Use «deadline» (data-limite rígida) só quando a pessoa diz que depois já não é possível: «fecha», «último dia», «sem falta», «depois já não vale».',
        'B.3.3 «A partir de 1 de março», «não antes de» → «not_before».',
        'B.3.4 «No dia 10 de março às 15h» (uma consulta, um evento) → «date: 2027-03-10 15:00». Sem hora → «date: 2027-03-10» (dia inteiro).',
        'B.3.5 «Entre 3 e 7 de abril» → um intervalo: «date:» com «from:» e «to:».',
        'B.3.6 «Demora duas horas» → «duration: 2 h».',
        'B.3.7 «Esperar a resposta, que demora de 5 a 10 dias úteis» → uma etapa «type: wait» com «expected».',
        'B.3.8 «Se me aceitarem… senão…» → uma decisão com opções, e etapas que exigem cada opção.',
        'B.3.9 «Oito sessões, uma por semana» → «repeat». «Repetir até conseguir» → um ciclo com «restarts».',
        'B.3.10 «Já fiz X», «X está pronto» → «state: done» nessa etapa.',
        'B.3.11 «É o mais importante», «urgente» → «priority: high» na sua linha; «se sobrar tempo», «seria bom» → «priority: optional»; «menos importante» → «priority: secondary».',
        `B.3.12 «Colocar em Saúde», «agrupar como Trabalho» → ${w.tabs} (B.6) e as «tabs» de cada linha.`,
        'B.3.13 Datas sem ano: a próxima vez que essa data acontece a partir da data de referência (parte D). Palavras relativas («amanhã», «na próxima semana», «daqui a 15 dias»): converta-as em datas absolutas com a data de referência. Quando não há forma de saber uma data, não a invente: deixe um comentário «# FALTA: …».',
        'B.3.14 Resolva o que for ambíguo com bom senso e anote-o num comentário «# SUPOSIÇÃO: …» na linha anterior ao elemento. Nunca responda com perguntas.',
        'B.3.15 Os títulos são curtos e claros (de preferência com menos de 60 caracteres), começam com um verbo quando são ações e estão no idioma da parte C.',
      ],
      structureHeading: `B.4 Estrutura geral do ${w.file}`,
      structure: (l) => [
        `O ${w.file} tem estas chaves na raiz: «format» (sempre ${l.format}), «plan» (dados gerais), «tabs» (opcional), «timeline» (opcional) e «lines» (lista de linhas, cada uma com a sua lista de etapas). A ordem ${w.ofTheTabs}, das linhas e das etapas no ${w.file} NÃO importa: o Action Plan põe tudo em ordem.`,
        'Indentação: 2 espaços por nível, nunca tabulações. Os textos livres vão entre aspas duplas ("…"); uma aspa dupla dentro de um texto é escrita como \\". As notas pessoais vão como comentários («# …») ou em chaves que começam por «x-».',
      ],
      planHeading: 'B.5 O plano (chave «plan»)',
      plan: [
        '- uid: identificador do plano (B.15). Obrigatório.',
        '- title: título do plano. Obrigatório.',
        '- subtitle: uma frase de contexto. Opcional.',
        '- start: data base do plano (AAAA-MM-DD). As datas relativas «start + 2 w» contam a partir daqui. Quando a pessoa não indica nenhuma, use a data de referência da parte D.',
        '- goal: chave da etapa que significa «plano cumprido». Opcional.',
        `- workdays: dias de trabalho usados para contar os dias úteis (de segunda a sexta ${w.byDefault}): [mon, tue, wed, thu, fri, sat, sun]. Só quando a pessoa trabalha em outros dias.`,
        '- holidays: lista de datas que não contam como dias úteis. Só quando a pessoa as menciona.',
      ],
      tabsHeading: `B.6 ${w.Tabs} (lista «tabs», opcional)`,
      tabs: (l) => [
        `${w.aTab} agrupa linhas de um tema da vida, para ver só essas linhas. ${cap(w.mainTab)}, com todas as linhas, existe sempre e nunca aparece na lista. As dependências entre linhas de ${w.tabs} diferentes são permitidas (o Action Plan mostra isso).`,
        `- uid: identificador ${w.ofTheTab} (B.15). Obrigatório.`,
        `- id: chave curta ${w.ofTheTab}: letras MAIÚSCULAS, dígitos e «_», que comece por uma letra, no máximo ${l.tabKeyMax} caracteres (ex.: SAUDE, DINHEIRO). Obrigatória e única.`,
        '- name: nome visível, no idioma da parte C. Obrigatório.',
        `- icon: opcional; um destes: ${l.icons}.`,
        '- color: opcional (como a cor de uma linha, B.7).',
        `- order: posição entre ${w.theTabs} (1 = ${w.firstAfterMain}). Opcional. No máximo ${l.tabs} ${w.tabs}.`,
      ],
      linesHeading: 'B.7 As linhas (lista «lines»)',
      lines: (l) => [
        '- uid: identificador da linha (B.15). Obrigatório.',
        `- id: chave curta da linha, de ${l.lineMin} a ${l.lineMax} letras MAIÚSCULAS ou dígitos (ex.: DOC, SAU, TRAB). As chaves das suas etapas começam por ela e um sublinhado (DOC_FOTO). Obrigatória e única.`,
        '- name: nome visível (ex.: "Documentos"). Obrigatório.',
        '- description: uma frase sobre a linha. Opcional.',
        '- goal: chave da etapa DESTA linha que conclui a linha quando é feita. Obrigatório. Normalmente a última etapa, muitas vezes um marco.',
        `- priority: um destes valores: ${l.priorities}. ${w.ByDefault}: normal.`,
        `- tabs: lista de chaves ${w.ofTheTabs} a que a linha pertence (ex.: [SAUDE, DINHEIRO]). Opcional; cada linha está sempre também ${w.inMainTab}.`,
        '- order: posição da coluna (1 = a primeira à esquerda). Opcional.',
        '- color: opcional e normalmente omitida (o Action Plan escolhe uma): um matiz de 0 a 360, "#rrggbb" ou um nome de cor em inglês (red, orange, amber, yellow, lime, green, emerald, teal, cyan, sky, blue, indigo, violet, purple, magenta, pink, brown, gray).',
        '- archived: true (oculta, conservada) e cancelled: true (não será feita). Mantenha-as quando existirem (parte E).',
        '- steps: lista de etapas da linha. Obrigatória (pelo menos uma).',
      ],
      stepsHeading: 'B.8 As etapas (lista «steps» de cada linha)',
      steps: (l) => [
        'Campos básicos:',
        '- uid: identificador da etapa (B.15). Obrigatório.',
        `- id: chave única em todo o ${w.file}, em MAIÚSCULAS, com o prefixo da sua linha (ex.: SAU_EXAME). Só letras A-Z, dígitos e «_»; começa por uma letra; no máximo ${l.stepMax} caracteres. Obrigatória. Não use START (é o início do plano).`,
        '- title: nome da etapa. Obrigatório.',
        `- type: tipo de etapa (B.9). ${w.ByDefault}: task.`,
        '- requires: o que tem de estar feito antes (B.10). Sem «requires», a etapa pode ser feita desde o início.',
        '- state: progresso (B.13): done ou pending.',
        'Campos de datas (B.11): date, duration, not_before, due, deadline, auto_complete (só esperas), expected (só esperas), validity.',
        'Campos de detalhe (só quando a pessoa dá essa informação):',
        '- label: texto curto mostrado no diagrama quando o título é longo. Quebras de linha com «\\n».',
        '- description: explicação longa (o diagrama mostra as primeiras linhas).',
        '- tags: palavras curtas para filtrar. Ex.: [papelada, urgente].',
        `- address: ${w.anAddress} (o Action Plan permite abrir num mapa).`,
        '- links: lista de endereços web; cada um como "https://…" ou como {text: "…", url: "https://…"}.',
        '- contacts: lista de e-mails ou números de telefone.',
        '- shared_with: lista de outras chaves de linhas onde a etapa também conta.',
        'Campos avançados (B.12): options, repeat, restarts, input, annotates, suggested, blocked, blocked_if.',
        `As fotos e os documentos são anexados no Action Plan, nunca no ${w.file}.`,
      ],
      typesHeading: 'B.9 Tipos de etapa («type»)',
      types: [
        `- task (${w.byDefault}): algo que a pessoa faz e marca como feito.`,
        '- wait: algo que depende de outros (uma resposta, uma entrega). A pessoa marca a etapa quando a resposta chega, ou a etapa termina sozinha com «auto_complete».',
        '- decision: uma escolha entre opções (B.12). A pessoa escolhe uma opção.',
        '- milestone: uma conquista que se conclui SOZINHA quando os seus requisitos se cumprem (não é marcada à mão). Ideal como objetivo de uma linha.',
        '- document: obter ou preparar um documento (um certificado, um formulário). É marcada como uma tarefa.',
        '- uncertainty: algo que pode acontecer ou não (um risco, uma dúvida). É marcada se acontecer.',
        '- junction: um ponto onde vários caminhos se juntam; termina sozinha, como um marco.',
        '- note: um comentário ao lado de outra etapa (com «annotates»). Nunca é marcada e não bloqueia nada.',
      ],
      requiresHeading: 'B.10 Requisitos',
      requires: [
        'B.10.1 «requires» leva uma chave ou uma expressão com and, or, not e parênteses: «A and (B or C)», «A and not B». Uma lista [A, B] também funciona (= todas). Nunca &, |, vírgulas nem palavras de outros idiomas.',
        'B.10.2 Para exigir uma opção de uma decisão: CHAVE="Opção", com o nome exato da opção entre aspas duplas. Ex.: «requires: VIA_MODO="Avião" and DOC_PRONTO».',
        'B.10.3 «requires: none» (ou nenhum requires) = sem requisitos: a etapa sai do início do plano.',
        'B.10.4 As dependências não podem formar um círculo (A exige B e B exige A). Para repetir algo, use «restarts» (B.12).',
        'B.10.5 «suggested: [A]»: uma ordem recomendada (desenhada com um traço mais leve); não bloqueia. «blocked: "motivo"»: um bloqueio manual. «blocked_if: expressão»: bloqueada enquanto a expressão se cumprir.',
      ],
      datesHeading: 'B.11 Datas, prazos e esperas',
      dates: [
        'B.11.1 Formatos: «2027-03-10» (dia inteiro) ou «2027-03-10 15:30» (24 h, hora local, sem fusos horários).',
        'B.11.2 Datas relativas: uma base e somas ou subtrações com + ou −. Bases: uma data, start (início do plano), today, ou a chave de outra etapa com um campo: CHAVE (a sua data), CHAVE.end, CHAVE.not_before, CHAVE.due, CHAVE.deadline, CHAVE.auto, CHAVE.value (a data inserida ao marcá-la) e CHAVE.done (quando foi marcada). Unidades: min, h, d (dias), bd (dias úteis), w (semanas), mo (meses), y (anos), com números inteiros. Exemplos: «start + 2 w», «DOC_CONSULTA - 1 h», «DOC_CONSULTA + 5 bd», «VIA_INSCRICAO.done + 3 d». Várias datas unidas com «|» significam «a primeira delas que existir»: «VISTO_ESPERA.auto | VISTO_ENVIO.done + 6 w».',
        'B.11.3 date: quando a etapa acontece. Pode ser um intervalo: «date:» com «from:» e «to:». IMPORTANTE: 48 horas depois da data (ou do fim do intervalo ou da duração) sem a etapa estar marcada, o Action Plan mostra a etapa como «Falhou», e também tudo o que depende dela (a pessoa ainda pode marcar a etapa, confirmando). Use «date» só para o que acontece num momento fixo; para «durante março» use not_before e due.',
        'B.11.4 duration: quanto tempo demora (90 min, 2 h, 3 d). not_before: não antes dessa data. due: vencimento (avisa). deadline: data-limite rígida (passada sem conclusão, a etapa falha): só para limites reais.',
        'B.11.5 auto_complete (só esperas): a espera termina sozinha nessa data. expected (só esperas): o período em que a resposta costuma chegar, com «from» e «to». validity: quanto tempo dura o que foi obtido depois da conclusão (3 mo, 1 y).',
        'B.11.6 As datas contraditórias são recusadas: uma etapa marcada para depois da sua própria data-limite ou antes do seu próprio «not_before», um intervalo que termina antes de começar, ou uma data fixa anterior ao momento em que um dos seus requisitos pode estar feito. Quando uma data depende de outra, escreva uma data relativa em vez de fazer a conta à mão.',
      ],
      advancedHeading: 'B.12 Decisões, séries, ciclos, entradas e notas',
      advanced: [
        'B.12.1 Decisão: «type: decision» e «options», uma lista de nomes (["Sim", "Não"]) ou de objetos {name: "Nome", note: "…", expires: data, detour: true}. «expires»: depois dessa data a opção já não pode ser escolhida. «detour: true»: escolher essa opção não descarta os outros ramos. As etapas de cada ramo exigem CHAVE="Opção".',
        `B.12.2 Série («repeat»): várias instâncias da etapa (CHAVE_1, CHAVE_2…) separadas por «every»: {times, every, title com {n} e {total}, chained (true ${w.byDefault})}.`,
        'B.12.3 Ciclo («restarts»): quando uma etapa com «restarts: OUTRA_CHAVE» é feita, o Action Plan volta a essa etapa e recomeça tudo o que fica entre as duas.',
        'B.12.4 Entrada («input»): quando a etapa é marcada, o Action Plan pede uma data: {label: "…", required: true}. Outras etapas usam essa data com CHAVE.value.',
        'B.12.5 Nota: «type: note» com «annotates: CHAVE». Sem «requires».',
      ],
      seriesLabel: 'FRAGMENTO: SÉRIE',
      loopLabel: 'FRAGMENTO: CICLO',
      stateHeading: 'B.13 Progresso («state»)',
      state: [
        `B.13.1 O progresso do plano é escrito DENTRO do ${w.file}, no «state» de cada etapa. Não existe outro ${w.file} para o progresso.`,
        'B.13.2 Cada etapa que se marca à mão (task, wait, document, uncertainty) tem «state: done» ou «state: pending». Com a data em que foi feita: «state: {done: true, at: 2027-03-04}» ou «state: {done: true, at: 2027-03-04 10:00}».',
        'B.13.3 Uma decisão tem «state: pending» (ainda não decidida) ou a opção escolhida, escrita exatamente como em «options»: «state: "Opção"» ou «state: {choice: "Opção"}». Nunca «state: done» numa decisão.',
        'B.13.4 Os marcos, as junções e as notas NÃO têm «state»: terminam sozinhos (um «state» aí é ignorado).',
        'B.13.5 O progresso deve fazer sentido, exatamente como se uma pessoa o tivesse vivido: (1) uma etapa só está feita se tudo o que ela exige também estiver; (2) uma etapa que exige uma opção de uma decisão só está feita se essa opção for a escolhida; (3) uma etapa bloqueada («blocked» ou «blocked_if») não está feita; (4) a data «at» nunca está no futuro nem é anterior ao «at» daquilo que a etapa exige; (5) «at» só vai com «done: true».',
        `B.13.6 O Action Plan verifica todo o B.13.5 quando o ${w.file} é ${w.uploaded} e aponta cada problema e como corrigi-lo; evite-os: quando a pessoa disser que algo já está feito, marque também como feito o que isso exige, ou pergunte-se se esse requisito é mesmo necessário.`,
        'B.13.7 Uma etapa sem «state» mantém o progresso que tem no Action Plan (uma etapa nova começa pendente). «state: pending» desmarca uma etapa que estava feita.',
      ],
      timelineHeading: 'B.14 Cronologia (opcional)',
      timeline: [
        '«timeline» é uma lista de datas de contexto que não são etapas (férias longas, viagens de outras pessoas, encerramentos): cada uma com date (ou date e end), text, kind (context, event ou deadline) e opcionalmente step (uma etapa relacionada). Só quando a pessoa menciona datas assim.',
      ],
      idsHeading: 'B.15 Identificadores: chave (id) e uid',
      ids: (l) => [
        `B.15.1 A chave (id) é legível e serve para referir um elemento a partir de outros (requires, datas, goal, tabs…). O uid é a identidade interna ${w.inTheDb} e nunca é usado nas referências.`,
        `B.15.2 O plano, cada ${w.tab}, cada linha e cada etapa têm um uid: EXATAMENTE ${l.uid} caracteres, só letras A-Z, a-z e dígitos 0-9, entre aspas duplas.`,
        `B.15.3 Os elementos que já existem mantêm o seu uid, ${w.charByChar} (parte E).`,
        'B.15.4 Os elementos novos usam os uids livres da parte D, por ordem, cada um uma única vez. Nunca os uids dos exemplos deste documento.',
        `B.15.5 Se precisar de mais uids do que a parte D oferece e puder executar código, gere-os ao acaso (Python: import secrets, string; "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(${l.uid}))). Como último recurso, um elemento NOVO pode omitir a sua linha «uid»: o Action Plan gera um. Nunca omita o uid de um elemento que já existia.`,
      ],
      notWrittenHeading: `B.16 O que NÃO vai no ${w.file}`,
      notWritten: [
        'O Action Plan calcula sozinho, por isso não escreva nem imite: cores escolhidas automaticamente, etapas «próximas», «em risco», «impossíveis» ou «que falharam» por causa das datas, quanto falta para cada etapa, linhas concluídas e caminhos afetados. As fotos e os documentos são anexados no Action Plan. Não invente chaves: só as desta especificação.',
      ],
      exampleHeading: 'B.17 Exemplo completo',
      exampleIntro: 'Um plano pequeno com as funções mais comuns. É só um guia de formato: não copie as suas etapas nem os seus uids. Repare que as chaves estão em inglês e os textos no idioma da pessoa.',
      exampleLabel: 'EXEMPLO COMPLETO',
      checklistHeading: 'B.18 Lista de verificação (verifique antes de responder)',
      checklist: (l) => [
        `V1. A primeira linha do ${w.file} é «format: ${l.format}».`,
        'V2. Cada chave e cada valor fixo está em inglês e exatamente como neste documento (B.1); os textos estão no idioma da parte C.',
        'V3. Há exatamente um «plan:» com uid e title, e uma lista «lines:».',
        `V4. Cada linha tem uid, id (de ${l.lineMin} a ${l.lineMax} letras maiúsculas ou dígitos), name, goal (uma etapa dessa mesma linha), priority e steps; as suas «tabs» existem em «tabs:».`,
        'V5. Cada etapa tem uid, id (único, com o prefixo da sua linha) e title; cada etapa marcada à mão tem «state».',
        `V6. Cada uid tem ${l.uid} caracteres A-Z a-z 0-9; nenhum se repete; os que já existiam estão intactos.`,
        `V7. Cada chave usada em requires, suggested, blocked_if, datas, goal, annotates, restarts, shared_with, tabs e timeline existe no ${w.file}; cada CHAVE="Opção" corresponde exatamente a uma opção dessa decisão.`,
        'V8. Sem dependências circulares (exceto ciclos com «restarts») nem datas contraditórias. As datas são AAAA-MM-DD (HH:MM) ou expressões relativas válidas com números inteiros.',
        'V9. Indentação de 2 espaços, sem tabulações; textos entre aspas duplas.',
        'V10. Nada acrescentado que a pessoa não pediu e nada deixado de fora (A.4).',
        'V11. O progresso faz sentido (B.13.5): cada etapa marcada como feita tem os seus requisitos feitos, cada decisão com escolha usa exatamente uma das suas opções, nenhuma etapa de uma opção não escolhida está feita, nenhuma etapa bloqueada está feita, e cada «at» está no passado e depois do «at» daquilo que exige.',
        `V12. Comparou o seu ${w.file} com cada caso de B.19 e nele não há nenhum dos erros marcados com ✗.`,
      ],
      edgeHeading: 'B.19 Os erros de sempre, um a um (leia todos os casos)',
      edgeIntro:
        'Cada caso mostra o que está certo (✓) e, quando ajuda, o erro (✗): algo que o Action Plan recusa, sobre o qual avisa ou que entende de forma diferente do que se queria. Os exemplos são fragmentos: «…» representa um uid real. Na dúvida, faça exatamente o que faz o exemplo ✓.',
      goodLabel: '✓ CERTO',
      badLabel: '✗ ERRADO',
      edge: {
        english: {
          title: 'Chaves e valores fixos em inglês; textos no idioma da pessoa',
          text: 'Os nomes das chaves (type, state, requires…) e os valores fixos (decision, pending, done, high, and, or…) são sempre as palavras em inglês deste documento. Só os textos livres (títulos, nomes, descrições, opções) ficam no idioma da parte C.',
          bad: ['tipo: decisão', 'estado: pendente', 'requer: HOU_VISIT e LOAN_OK', 'prioridade: alta'].join('\n'),
        },
        blockStyle: {
          title: 'Uma chave por linha (estilo de bloco)',
          text: 'Escreva cada etapa com uma chave por linha, como nos exemplos. A forma curta entre «{ }» quebra facilmente com vírgulas e aspas dentro dos textos.',
        },
        requiresMany: {
          title: 'Vários requisitos: «and», «or» e parênteses',
          text: 'Junte as chaves com «and» (todas) ou «or» (qualquer uma), ou use uma lista [A, B] (= todas). Nunca vírgulas, «&», «+» nem títulos: os requisitos usam sempre CHAVES.',
        },
        requiresOption: {
          title: 'Exigir uma opção de uma decisão',
          text: 'Escreva CHAVE="Opção", com a opção entre aspas duplas e escrita EXATAMENTE como em «options» (mesmas maiúsculas, acentos e espaços). A chave da decisão vem sempre antes do «=».',
        },
        requiresDecided: {
          title: 'Exigir que uma decisão seja tomada, seja qual for a opção',
          text: 'Exigir só a chave da decisão (sem «=») significa «depois de decidir, seja qual for a escolha».',
          step: 'Contar à família o que foi decidido',
        },
        stateEvery: {
          title: 'Que etapas têm «state»',
          text: 'Cada task, wait, document e uncertainty tem «state» (done ou pending). Os marcos, as junções e as notas nunca o têm: terminam sozinhos.',
        },
        stateConsistent: {
          title: 'Nada está feito antes daquilo que exige',
          text: 'Se uma etapa está feita, tudo o que ela exige também está. Se a pessoa disser «já fiz B» e B exige A, então A também está feito: marque as duas (ou confirme com a parte C se o requisito está certo).',
        },
        stateDecision: {
          title: 'O state de uma decisão é a opção escolhida',
          text: 'Uma decisão está «pending» ou tem a opção escolhida, escrita exatamente como em «options». Nunca está «done».',
          also: 'Outras formas certas:',
        },
        stateBranch: {
          title: 'As etapas de uma opção não escolhida não estão feitas',
          text: 'Quando uma decisão tem uma opção escolhida, as etapas que exigem OUTRA opção dela ficam pendentes (para o Action Plan, são um caminho não seguido e ficam ocultas).',
        },
        stateAt: {
          title: 'A data em que uma etapa foi feita («at»)',
          text: '«at» é uma data (ou data e hora) no passado, nunca anterior ao «at» daquilo que a etapa exige, e só com «done: true» (um «at» sozinho significa feito).',
          implied: 'também certo: feito',
        },
        stateBlocked: {
          title: 'Uma etapa bloqueada não está feita',
          text: 'Uma etapa com «blocked» (ou cujo «blocked_if» se cumpre) não pode estar feita. Se o bloqueio foi resolvido, retire «blocked» e só depois marque a etapa.',
          reason: 'O banco pede um fiador',
          solved: 'Depois de resolvido o bloqueio:',
        },
        goal: {
          title: 'O objetivo de uma linha é uma etapa dessa mesma linha',
          text: '«goal» é a CHAVE de uma etapa da própria linha (normalmente o seu último marco), nunca um título nem uma etapa de outra linha.',
          inLine: 'é uma etapa desta mesma linha',
          otherLine: 'uma etapa de OUTRA linha',
          notKey: 'um título, não uma chave',
        },
        keys: {
          title: 'Chaves: maiúsculas, o prefixo da linha, únicas',
          text: 'Uma chave tem só letras A-Z, dígitos e «_», começa com uma letra e, nas etapas, começa com a chave da sua linha e «_». Dois elementos nunca têm a mesma chave. START está reservada.',
          twice: 'uma chave que outro elemento já tem',
          start: 'reservada para o início do plano',
        },
        uids: {
          title: 'uids: exatamente 64 letras e dígitos, entre aspas duplas, nunca repetidos',
          text: `Copie os uids existentes ${w.charByChar}; os elementos novos recebem os uids livres da parte D, cada um uma única vez.`,
          from: 'um uid livre da parte D (ou o uid que o elemento já tinha)',
          short: '63 caracteres: falta um',
          twice: 'o mesmo uid em dois elementos, ou um uid dos exemplos deste documento',
        },
        dates: {
          title: 'Datas: AAAA-MM-DD e, se necessário, HH:MM',
          text: 'O ano com quatro dígitos, o mês e o dia com dois, e a hora no formato de 24 h depois de um espaço. Nenhum outro formato, sem fusos horários, sem palavras.',
        },
        relative: {
          title: 'Datas relativas: uma base, «+» ou «-», um número inteiro e uma unidade',
          text: 'Bases: uma data, start, today ou CHAVE (com .end, .not_before, .due, .deadline, .auto, .value ou .done). Unidades: min, h, d, bd, w, mo, y. Sempre um espaço antes e depois de «+» e «-».',
        },
        range: {
          title: 'Intervalos de datas',
          text: 'Um intervalo é um objeto com «from» e «to»; «to» nunca é anterior a «from».',
        },
        dueDeadline: {
          title: '«due» avisa, «deadline» faz falhar',
          text: '«due» é um prazo flexível: depois de passar, o Action Plan avisa. «deadline» é um prazo rígido: se passar sem a etapa estar feita, a etapa FALHA, com tudo o que depende dela. Use «deadline» só quando a pessoa disser que depois já não é possível.',
          soft: 'avisa',
          hard: 'depois de passar, a etapa falha',
        },
        waitFields: {
          title: '«expected» e «auto_complete» só em esperas',
          text: 'Pertencem às etapas «type: wait»: a resposta costuma chegar dentro de «expected»; «auto_complete» conclui a espera sozinha nessa data.',
        },
        quotes: {
          title: 'Textos entre aspas duplas',
          text: 'Escreva cada texto livre entre aspas duplas, sobretudo quando tiver «:», «#» ou aspas. Para aspas duplas dentro de um texto, escreva \\". Para uma quebra de linha dentro de um texto, escreva \\n.',
          colon: 'Banco: pedir a simulação',
          inner: 'Comprar as caixas \\"grandes\\"',
          innerBad: 'Comprar as caixas "grandes"',
          lines: 'Primeira linha\\nSegunda linha',
        },
        notes: {
          title: 'Notas',
          text: 'Uma nota tem «type: note» e «annotates: CHAVE» (a etapa que acompanha). Não tem «requires» nem «state».',
          noteTitle: 'Pedir o inventário do apartamento',
        },
        cycle: {
          title: 'Sem círculos de requisitos; para repetir, «restarts»',
          text: 'A não pode exigir B enquanto B exige A (nem através de outras etapas). Para voltar a fazer algo até dar certo, acrescente uma etapa com «restarts».',
        },
      },
    },
    partC: {
      headingCreate: 'PARTE C · O QUE A PESSOA QUER (um plano totalmente novo)',
      headingUpdate: 'PARTE C · O QUE A PESSOA QUER MUDAR',
      noteCreate: 'Crie um plano NOVO completo a partir desta descrição. Vai substituir o plano atual, por isso não reutilize nada da parte D a não ser os uids que oferece.',
      noteUpdate: 'Altere o plano atual da parte D como descrito aqui. Tudo o que não for mencionado fica exatamente como está.',
      start: '▼ INÍCIO DO PEDIDO ▼',
      end: '▲ FIM DO PEDIDO ▲',
      empty: `(A pessoa não escreveu nada: devolva o ${w.file} sem alterações.)`,
      tasksHeading: `C.1 ${w.changesTo} tarefas do plano`,
      structureHeading: `C.2 ${w.changesTo === 'Alterações às' ? 'Alterações à' : 'Mudanças na'} estrutura (opcional)`,
      structureNote: `${w.Tabs}, que linhas vão em cada ${w.tab}, a ordem, os nomes e as cores. Pode ficar vazio.`,
      structureEmpty: `(Nada: não foram pedidas ${w.changesTo === 'Alterações às' ? 'alterações à' : 'mudanças na'} estrutura.)`,
    },
    partD: {
      headingCreate: 'PARTE D · MODELO INICIAL E UIDS LIVRES',
      headingUpdate: `PARTE D · O ${w.FILE} ATUAL E UIDS LIVRES`,
      reference: ({ date }) => `Data de referência (o dia em que este documento foi gerado): ${date}. Use-a para interpretar datas relativas e datas sem ano, a não ser que a parte C diga outra coisa.`,
      templateHeading: 'D.1 Modelo inicial',
      currentHeading: `D.1 ${w.File} atual (tasks.yaml)`,
      templateText: `Parta deste modelo: mantenha o uid do plano tal como está, escreva um título que descreva o plano e acrescente ${w.theTabs} e as linhas.`,
      currentText: `Este é o ${w.file} atual. A sua resposta é este mesmo ${w.file} com SÓ as alterações pedidas na parte C. Mantenha os uids, a ordem, os comentários e tudo o que não se pede para mudar; as linhas «state» mostram o progresso atual: mantenha-as, a não ser que a parte C peça outra coisa.`,
      templateLabel: 'MODELO',
      currentLabel: `${w.FILE} ATUAL`,
      uidsHeading: 'D.2 Uids livres',
      uidsText: `Para cada elemento NOVO (${w.tab}, linha ou etapa), use o próximo uid livre desta lista, por ordem, sem repetir. Nunca para elementos que já existem.`,
      uidsLabel: 'UIDS LIVRES',
    },
    partE: {
      heading: `PARTE E · ALTERAÇÕES PERMITIDAS (para não estragar ${w.theDb})`,
      introCreate: `Mesmo que o plano seja novo, o Action Plan guarda o plano ${w.inTheDb}, com o seu progresso. Estas regras evitam erros ao ${w.uploadInf} o plano e nas alterações futuras.`,
      introUpdate: `O progresso da pessoa (o que marcou, escolheu ou inseriu) e os seus ${w.files} anexados ficam guardados ${w.inTheDb}, ligados a cada uid. Quebrar estas regras apaga esse progresso, remove ${w.files} ou faz o Action Plan recusar o ${w.file}.`,
      rulesCreate: (l) => [
        'E1. O uid do plano é o do modelo da parte D: não o altere.',
        `E2. Cada ${w.tab}, cada linha e cada etapa recebe um uid novo da lista da parte D (B.15), cada um uma única vez.`,
        'E3. Cada etapa marcada à mão começa com «state: pending», a não ser que a parte C diga que está feita.',
        `E4. Sempre «format: ${l.format}» e só chaves desta especificação; as notas vão como comentários.`,
        'E5. Crie só o que o pedido precisa (A.4).',
        'E6. Quando algo pedido quebrar uma regra (um círculo de dependências, uma referência a algo que não existe, datas contraditórias, uma linha sem objetivo), faça a versão válida mais próxima e explique-a num comentário «# NOTA: …».',
      ],
      rulesUpdate: (l) => [
        `E1. Mantenha o uid de tudo o que existe (o plano, cada ${w.tab}, cada linha e cada etapa), mesmo quando mudar o título, a chave, o tipo, as datas ou a linha. Copie cada uid exatamente.`,
        'E2. Nunca altere nem «corrija» um uid existente, nunca use o mesmo uid duas vezes, nunca reutilize o uid de um elemento apagado, nunca dê o uid de uma linha a uma etapa (nem o contrário).',
        'E3. Cada elemento novo recebe um uid novo da lista da parte D (B.15).',
        'E4. Mudar uma chave (id) é permitido, mas então atualize TODAS as referências a ela (requires, suggested, blocked_if, datas relativas, objetivos, annotates, restarts, shared_with, tabs, timeline). Quando não for necessário, não mude chaves.',
        `E5. Apagar uma etapa ou uma linha só é permitido quando for pedido. Remova também as referências a ela. O seu progresso e os seus ${w.files} anexados são apagados; o Action Plan avisa antes de aplicar.`,
        'E6. Numa decisão, mudar o nome de uma opção apaga a escolha guardada se era essa: não mude o nome das opções a não ser que seja pedido.',
        'E7. Mantenha «archived: true» e «cancelled: true»; remova-os só quando a parte C pedir para recuperar ou retomar essa linha.',
        'E8. Mantenha cada «state» tal como está, a não ser que a parte C diga que algo foi feito, escolhido ou tem de ser desmarcado.',
        `E9. Sempre «format: ${l.format}» e só chaves desta especificação.`,
        'E10. Mude só o que a parte C pede: não reordene, não reformate, não «melhore» títulos, não mude o que não é mencionado e mantenha os comentários.',
        'E11. Quando algo pedido quebrar uma regra, faça a versão válida mais próxima e explique-a num comentário «# NOTA: …».',
        `E12. ${w.ByDefault}, responda com o ${w.file} completo. Só quando o plano for muito longo e a alteração afetar poucas linhas, pode responder com «mode: lines» e só essas linhas, completas (o Action Plan substitui essas linhas pelo uid; «remove_lines: [CHAVE]» apaga linhas).`,
      ],
    },
    partF: {
      heading: 'PARTE F · A RESPOSTA ESPERADA',
      rulesCreate: (l) => [
        'F1. Responda com UM bloco de código do tipo yaml (```yaml … ```) que contenha o tasks.yaml completo, e nada mais: sem saudação, sem explicações, sem perguntas.',
        `F2. A primeira linha é exatamente: format: ${l.format}`,
        `F3. Nunca abrevie: escreva o ${w.file} completo, sem «…», «etc.» nem «(o resto igual)».`,
        `F4. As interpretações vão como comentários «# SUPOSIÇÃO: …», o que falta como «# FALTA: …» e as adaptações como «# NOTA: …», dentro do ${w.file} e no idioma da parte C.`,
        'F5. Se a sua resposta for cortada por ser longa, quando a pessoa escrever «continue» siga exatamente de onde parou, sem repetir linhas.',
      ],
      rulesUpdate: (l) => [
        'F1. Responda com UM bloco de código do tipo yaml (```yaml … ```) que contenha o ' + w.file + ', e nada mais: sem saudação, sem explicações, sem perguntas.',
        `F2. A primeira linha é exatamente: format: ${l.format}`,
        `F3. Nunca abrevie: escreva o ${w.file} COMPLETO (ou as linhas completas, com «mode: lines», E12), incluindo as partes que não mudam, sem «…» nem «(sem alterações)». O que faltar é apagado.`,
        `F4. As interpretações vão como comentários «# SUPOSIÇÃO: …», o que falta como «# FALTA: …» e as adaptações como «# NOTA: …», dentro do ${w.file} e no idioma da parte C.`,
        'F5. Se a sua resposta for cortada por ser longa, quando a pessoa escrever «continue» siga exatamente de onde parou, sem repetir linhas.',
      ],
    },
    example: {
      plan: 'Mudança para um apartamento novo',
      tabHome: 'Casa',
      tabMoney: 'Dinheiro',
      lineHouse: 'Apartamento novo',
      address: 'Rua das Acácias, 18',
      visit: 'Visitar os apartamentos',
      choose: 'Escolher o apartamento',
      optionA: 'O do centro',
      optionB: 'Procurar mais',
      sign: 'Assinar o contrato',
      move: 'Mudança feita',
      lineLoan: 'Empréstimo bancário',
      apply: 'Pedir o empréstimo',
      tag: 'papelada',
      wait: 'Aguardar a resposta',
      ok: 'Empréstimo aprovado',
      session: 'Sessão de fisioterapia',
      sessionN: 'Sessão {n} de {total}',
      study: 'Estudar para o exame',
      exam: 'Fazer o exame',
      retry: 'Não passei: estudar de novo',
    },
  };
}

/** Brazil (also the text for «pt» alone) */
export const ptBR: DocText = portuguese(BR, 'pt-BR');
/** Portugal */
export const ptPT: DocText = portuguese(PT, 'pt-PT');
