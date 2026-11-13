import type { Scenario } from './scenarios.ts';

/**
 * The example requests in Portuguese (Brazil) for examples/pt: the same requests as the Spanish
 * ones, by example (its English name), written as a person would write them in Portuguese.
 */
export const SCENARIOS_PT: Record<string, Scenario> = {
  'demo-juan-pablo': `Sou o Juan Pablo, tenho 34 anos e moro em Santiago. Quero organizar tudo o que tenho entre novembro de 2026 e maio de 2027 (começo na quarta-feira, 4 de novembro). Trabalho de segunda a sexta; os feriados do período que me importam são 8 e 25 de dezembro, 1º de janeiro e 2 e 3 de abril. Para mim, o ano está cumprido se eu fechar a rodada da startup (ou decidirmos esperar), me casar, der a palestra em Austin e correr a maratona.

Saúde: check-up com exames de sangue na terça, 10 de novembro, às 8:00 (jejum de 12 horas; laboratório +56 2 2987 6543). Os resultados chegam em 2 dias úteis. Se vierem normais, pronto; se a glicemia estiver alta, consulta com endocrinologia em até 15 dias e depois 6 acompanhamentos nutricionais a cada 2 semanas; se a amostra tiver problemas, repito o exame.

Dentes: avaliação com a dentista em 17 de novembro às 18:30. Depois escolho implante (mais caro, dura décadas; só posso escolher até 31 de janeiro) ou ponte (mais rápido). O implante precisa de uma cirurgia antes de 28 de fevereiro (a data é a clínica que define), 3 meses de osseointegração e depois a coroa, não antes de 4 meses da cirurgia.

Maratona de Santiago, em 11 de abril às 7:00: inscrição entre 1º de dezembro e 28 de fevereiro; 12 longões aos domingos a partir de 8 de novembro; meia maratona de teste em 24 de janeiro (depois do oitavo longão). Se eu fizer abaixo de 1:50, miro 3:50; se não, ajusto o plano. Não posso correr entre a cirurgia do implante e o fim da osseointegração.

Especialização em ciência de dados: matrícula até 13 de novembro; 5 módulos a cada 2 semanas a partir de 16 de novembro às 19:00; projeto final depois do quarto módulo, de preferência em 29 de janeiro e no máximo em 5 de fevereiro. A nota sai entre 10 e 20 dias úteis depois; se eu for reprovado, faço a recuperação (outro projeto).

Startup: pitch deck até 20 de novembro, ensaio com minha mentora no dia 23 às 17:00, reuniões com a Andes Ventures (26 de novembro, 10:00) e a Pacífico Capital (2 de dezembro, 15:30). Depois escolhemos: Andes (a oferta vale 3 semanas a partir da reunião), Pacífico (valuation menor, mais mentoria) ou nenhum (seguimos com recursos próprios e refazemos o pitch). Com um fundo: due diligence de preferência até 8 de janeiro e no máximo até o dia 15, assinatura com os advogados em até 14 dias (anotar a data de fechamento) e a rodada fechada antes do fechamento do trimestre fiscal, em 15 de fevereiro. Só então podemos contratar dois engenheiros (por enquanto está bloqueado). Há reunião mensal do conselho a partir de 30 de novembro (5 reuniões). O kickoff é em 9 de novembro e a equipe sai de férias de 4 a 15 de janeiro.

Visto para a palestra no SXSW (Austin): formulário DS-160 e pagamento da taxa; agendar a entrevista com pelo menos 30 dias de antecedência; a entrevista é em 13 de janeiro às 8:15 (chegar 45 minutos antes). Se for aprovado, o passaporte volta em 5 dias úteis; se ficar em processo administrativo, espero e consulto de novo; se for recusado, cancelo a palestra.

Viagens: reservar uma cabana em Chiloé antes de 30 de novembro para o fim de semana de 18 a 21 de dezembro. Austin: passagens (com o visto no passaporte) de preferência antes de 10 de fevereiro, hotel, ida em 12 de março às 7:30, palestra no dia 15 às 14:00, volta no dia 19 às 18:00 e prestação de contas em 5 dias úteis.

Trâmites: vistoria técnica do carro antes de 30 de novembro; SOAP (dura um ano) e licenciamento entre 1º de fevereiro e 31 de março (precisa da vistoria em dia e do SOAP). Já fiz a mudança de endereço (28 de outubro). O início de atividades no SII está bloqueado até chegar a senha tributária pelo correio.

Pedido e casamento: comprar o anel antes de 10 de dezembro (joalheria: joyeria@ejemplo.cl) e conversar com os sogros. O pedido é em Chiloé em 19 de dezembro às 20:00 (o anel vai na bagagem de mão). Se ela disser sim, anunciamos o noivado; se precisar de tempo, dou espaço e voltamos a conversar. Depois decidimos entre civil íntimo ou civil com festa (o centro de eventos só pode ser reservado até o fim de janeiro) e quem serão as testemunhas. O casamento civil é em 24 de abril às 12:00, e depois a lua de mel em Cusco, de 26 de abril a 3 de maio.

Família: os 70 do meu pai em 9 de janeiro às 13:00. Lista de convidados até 27 de novembro, orçar o bufê e decidir se é em casa ou em um restaurante (os salões se esgotam: até 15 de dezembro). Também um vídeo surpresa com mensagens.

Banheiro: verificar se há umidade, pedir 3 orçamentos (um a cada 2 dias úteis, nos próximos 10 dias), escolher entre o mestre Pedro e a RenovaYa, pagar o sinal e fazer a obra entre 1 e 3 semanas depois. Se a festa do meu pai for em casa, a obra espera ela passar.

Finanças: já revisei a poupança e vou pagar o anel com a poupança (se não, seria com crédito pessoal). Declaração de impostos entre 1º e 30 de abril.

Datas de contexto: véspera de Natal com a família, Ano-Novo na praia e uma revisão do plano aos seis meses.

Tempo livre e outros: sou o mestre de uma campanha de RPG (6 sessões a cada 2 semanas a partir de 7 de novembro às 16:00); torneio de FIFA com inscrição até 20 de novembro, fase de grupos em 28, 29 e 30 de novembro e playoffs em 12 de dezembro se eu me classificar (se não, revanche com o pessoal do grupo). Voluntariado: 4 jornadas de construção aos sábados a partir de 7 de novembro. Meu cachorro Tango está com as vacinas em dia (duram um ano), banho e tosa mensal a partir de 21 de novembro (3 vezes), e preciso reservar um hotel para ele durante a viagem a Austin, de preferência 10 dias antes e no máximo 3 dias antes.

Para me organizar quero abas: Saúde (check-up, dentes e maratona), Estudos e trabalho (especialização, startup, finanças e voluntariado), Família e casal (pedido e casamento, lua de mel, os 70 do pai, banheiro e finanças) e Viagens e trâmites (visto, viagens, trâmites e lua de mel). O prioritário é o check-up, a especialização, a startup, as finanças, o visto e o pedido; a maratona, as viagens e o banheiro são secundários, e o voluntariado é opcional.`,

  'moving-house': `Vamos nos mudar com a minha família (meu parceiro, nossos dois filhos e eu) de Santiago para Valdivia. A mudança é no sábado, 27 de março de 2027, a partir das 8:00, e o caminhão leva o dia todo. Começo a me organizar na segunda, 4 de janeiro.

Casa: precisamos procurar aluguel em Valdivia e visitar apartamentos nos fins de semana de janeiro. Quando encontrarmos um, nos candidatamos; o corretor costuma responder em uma ou duas semanas. Se não conseguirmos aluguel antes de 15 de fevereiro, vamos por um mês para um Airbnb enquanto continuamos procurando.

Escola: escolher a escola das crianças (de preferência antes de 10 de janeiro) e matriculá-las; as matrículas encerram em 15 de janeiro e para matricular precisamos dos boletins e das declarações de transferência. Depois, comprar uniformes e material escolar antes de março.

Trabalho: continuo na mesma empresa, mas em trabalho remoto. Tenho que avisar com um mês de antecedência da mudança e assinar um aditivo ao contrato.

Apartamento atual: o contrato termina em 31 de março e precisamos avisar o proprietário com 60 dias de antecedência que não vamos renovar. Entregamos depois da mudança, antes de 31 de março, e a caução é devolvida entre uma semana e um mês depois.

Mudança: já temos dois orçamentos de empresas e falta um. É preciso reservar com três semanas de antecedência, vender ou doar os móveis que não cabem (no máximo uma semana antes) e embalar durante a última semana.

Ao chegar: transferir luz, água e internet (dá para pedir a partir de duas semanas antes e deveria estar pronto no dia da mudança) e fazer a mudança de endereço no primeiro mês.

Organize em três abas: Lar (novo lar, apartamento atual e mudança), Família (escola e trabalho) e Trâmites (apartamento atual e trâmites ao chegar). O prioritário é o novo lar, a escola e a mudança; os trâmites ao chegar são secundários.`,

  'app-launch': `Somos uma equipe pequena e vamos lançar nosso app de receitas no iOS e no Android na terça, 1º de junho de 2027, às 10:00. Começamos na segunda, 1º de fevereiro.

Desenvolvimento: faltam quatro sprints de duas semanas, um depois do outro, a partir de 1º de fevereiro às 9:00. Ao terminar o terceiro, fazemos um beta fechado de duas semanas com 50 pessoas, que precisam ser recrutadas antes do fim desse sprint. Se o beta tiver muitos erros, adicionamos um sprint extra de correções (duas semanas) antes de dar a versão por terminada.

Jurídico: redigir os termos e condições e a política de privacidade antes de 1º de abril. Nossa advogada revisa em poucos dias (no máximo uma semana) e depois eles são publicados na página de apresentação.

Marketing: a página de apresentação (landing) de preferência até 15 de abril e um vídeo de 30 segundos até 15 de maio. A campanha nas redes roda durante a semana anterior ao lançamento.

Lojas: enviar o app para revisão quando a versão final e os textos legais estiverem prontos, de preferência em 10 de maio e no máximo até 20 de maio. A Apple leva entre um e sete dias; o Google, entre um e três. Se a Apple recusar, corrigimos e reenviamos. Lançamos quando estiver aprovado nas duas lojas.

Uma semana depois do lançamento, revisamos as métricas.

Quero duas abas: Produto (desenvolvimento, testes, lojas e lançamento) e Negócio (jurídico, marketing, lojas e lançamento). Desenvolvimento, testes, lojas e lançamento são prioritários; jurídico e marketing, normais.`,

  'masters-application': `Quero fazer um mestrado no Reino Unido que começa em setembro de 2027, com bolsa. Começo a me organizar na segunda, 11 de janeiro de 2027, e o voo seria no domingo, 12 de setembro, às 21:00.

Inglês: preciso de 7.0 no IELTS. Tenho que me inscrever antes do fim de janeiro; há datas de exame em 20 de fevereiro e 20 de março (ainda não sei qual será a minha). Os resultados chegam 13 dias depois do exame. Se a nota não for suficiente, faço de novo.

Documentos: diploma e histórico escolar, que precisam de tradução juramentada (encomendar a tradução antes de 1º de março; leva 10 dias úteis). Para a bolsa também preciso de uma certidão de antecedentes, que vale 30 dias, então convém pedir a partir de meados de abril.

Cartas: duas cartas de recomendação, da minha ex-chefe e do meu orientador. Quero pedir antes de 1º de fevereiro; costumam levar entre uma e três semanas.

Universidades: vou me candidatar a três. As candidaturas encerram em 31 de março (A), 15 de abril (B) e 30 de abril (C), e para me candidatar preciso das traduções e das cartas. Cada uma responde entre 2 e 8 semanas depois. Com a primeira resposta já posso decidir qual oferta aceito; se nenhuma me aceitar, preparo a candidatura do ano que vem. Uma oferta condicional também serve para a bolsa.

Bolsa: a candidatura encerra em 15 de maio e pede a carta de aceitação, os documentos e o inglês comprovado. Os resultados saem entre julho e agosto. Se eu ganhar, assino o contrato; se não, peço um crédito estudantil.

Viagem: com o financiamento garantido, peço o visto de estudante (leva de 2 a 4 semanas), compro as passagens e viajo. O plano está cumprido quando eu pegar esse voo.

Use abas: Candidatura (inglês, documentos, cartas e universidades), Dinheiro (financiamento e viagem) e Viagem. Inglês, documentos, universidades e financiamento são prioritários; a viagem é secundária.`,

  'kitchen-renovation': `Vamos reformar a cozinha do apartamento para deixá-la aberta para a sala, com móveis planejados. Começamos na segunda, 1º de fevereiro de 2027, e ela precisa estar pronta antes de maio: no sábado, 1º de maio, minha família chega para uma visita e quero fazer um jantar de boas-vindas às 20:00 (se a obra começou e não terminou, não tem jantar em casa).

Projeto: tiramos medidas e fotos e encomendamos a planta a uma arquiteta (arquitecta@estudio.ejemplo), que leva entre uma e três semanas para mandar a proposta. Aí decidimos se fazemos ilha ou península; se for ilha, é preciso mudar o ralo, então primeiro orçamos essa mudança e depois aprovamos o projeto.

Autorização: com o projeto aprovado, pedimos autorização à administração do prédio (administracion@edificio.ejemplo). Se não responderem em 10 dias úteis, considera-se aprovado.

Compras (com o projeto aprovado): os móveis planejados levam seis semanas para ser fabricados desde a encomenda. Também precisamos comprar o forno e o cooktop (de preferência antes do fim de março) e o piso cerâmico, que precisa estar aqui antes de a obra começar (a loja fica na Av. de las Industrias 1234, Santiago).

Obra: começa com a demolição da parede, em uma data que combinamos com o pedreiro quando tivermos a autorização. Ao demolir vamos saber se há canos ou fios dentro da parede. As instalações de água e eletricidade são feitas entre 2 e 6 dias depois do início; depois o piso e, com tudo comprado, os móveis e a bancada, de preferência antes de 30 de abril.

Enquanto durar a obra, cozinhamos em uma cozinha provisória na sala, que precisa ser montada antes de ela começar.

Agrupe em abas: Obra (projeto, autorização e obra), Compras e Vida em casa. A autorização e a obra são prioritárias; a vida durante a obra é opcional.`,

  'organising-a-conference': `Organizo a Jornada de Dados Abertos 2027: uma conferência de um dia, na sexta, 15 de outubro de 2027, a partir das 8:00 (umas 10 horas), para 250 pessoas. Começo na segunda, 1º de março. Os dias úteis são de segunda a sexta e os feriados do período são 21 de maio, 15 de agosto e 18 e 19 de setembro. Tudo termina com a prestação de contas aos patrocinadores e os vídeos publicados.

Local: orçar centros de eventos durante março e pedir o auditório da universidade, que é gratuito mas só confirma em junho (extension@universidad.ejemplo, +56 2 2345 6789). Com os orçamentos e a resposta da universidade, escolhemos: se for a universidade, assinamos um convênio; se for o centro de eventos, eles guardam a data até 15 de julho e é preciso pagar a reserva no máximo até 31 de julho.

Programação: a chamada de palestras fica aberta durante todo o mês de abril. É preciso formar o comitê de seleção antes de 15 de abril, avaliar as propostas durante maio e avisar os selecionados no máximo até 15 de junho. Não sabemos se a palestra principal internacional virá: depende de um patrocinador cobrir as passagens. A agenda é publicada de preferência em 1º de agosto, com o local confirmado.

Patrocínios (gostaria de ver em cor âmbar): preparar uma pasta e enviá-la a dez empresas antes do fim de abril (melhor se o site já estiver publicado). Elas respondem entre 2 e 6 semanas depois. Assinamos os contratos e recebemos os logos para as credenciais de preferência antes de 15 de setembro.

Divulgação: o site (https://jornada.ejemplo.org) até o fim de março. As inscrições abrem a partir de 1º de julho, com o local confirmado, e a partir da segunda, 5 de julho, às 10:00 fazemos seis publicações nas redes, uma a cada duas semanas. Se as vagas acabarem, abrimos uma lista de espera; se não, fazemos uma campanha extra com os patrocinadores. As inscrições encerram em 8 de outubro. Atenção às férias de inverno (de 12 a 23 de julho) e a um congresso parecido em outra cidade em 22 de setembro.

Logística: com o local confirmado, contratar o bufê (antes de 15 de setembro) e o som e a transmissão (no máximo até 30 de setembro). As credenciais são impressas em 13 de outubro, com as inscrições encerradas e os logos. A equipe chega às 7:00 no dia do evento para receber o pessoal do som.

Encerramento: enviar a pesquisa de satisfação dois dias úteis depois, publicar os vídeos em até três semanas e prestar contas aos patrocinadores antes de 30 de novembro.

Separe em abas: Conteúdo (programação e divulgação), Operação (local, logística e encerramento) e Finanças (patrocínios e encerramento). O local e a programação são prioritários; o encerramento é opcional.`,

  // Examples of the format (one feature each)
  'room-blocking': `Coordeno a temporada de ensaios no salão comunitário a partir da segunda, 2 de novembro de 2026. Na segunda, 9 de novembro, das 9:00 às 18:00, há uma manutenção elétrica do salão: enquanto durar, nem o grupo de teatro nem o coral podem ensaiar. O grupo de teatro primeiro distribui o roteiro e depois faz o ensaio geral no salão. O coral também ensaia no salão, mas os dois grupos nunca podem usá-lo ao mesmo tempo. A estreia da temporada é quando os dois grupos tiverem ensaiado. O salão é o prioritário; o ensaio do coral é de baixa prioridade.`,

  'walking-goal': `A partir da segunda, 2 de novembro de 2026, quero voltar a caminhar: 30 minutos todos os dias às 7:00 até 27 de dezembro, e me basta cumprir cinco dos sete dias de cada semana. Na quinta, 5 de novembro, caminho às 19:30 em vez das 7:00. Já caminhei nos dias 2 e 3 de novembro. Também quero tirar a carteira de motorista: terminar as aulas de direção e fazer o exame prático; se for reprovado, faço de novo, no máximo três vezes. A carteira é retirada cinco dias úteis depois de passar no exame (8 de dezembro é feriado). A caminhada é o mais importante.`,

  'saving-for-tuition': `Quero juntar o dinheiro para o curso e me matricular; começo na segunda, 2 de novembro de 2026. Preciso de $600.000 de entrada (pesos chilenos): tenho $450.000 na conta, mas $50.000 estão reservados para o aluguel, e pedi uma bolsa de $200.000 que ainda não foi confirmada. Com metade da entrada já posso reservar a vaga, e depois pago a matrícula de $350.000 (conta quando o pagamento estiver confirmado). Além disso, para o clube de leitura do curso preciso ler 12 livros: li 4 em outubro e 2 em novembro, e para entrar no clube basta ter lido a metade.`,

  'trip-routes': `Queremos percorrer o sul nas férias; começamos a nos organizar em 2 de novembro de 2026. Podemos combinar várias formas de viajar: ônibus, trem, carro alugado ou avião. Já escolhemos o ônibus e o trem, descartamos o avião e ainda não decidimos se também alugamos um carro. Para cada forma de viajar é preciso comprar as passagens (ou alugar o carro), e o transporte fica resolvido com qualquer uma delas.`,

  'moving-boxes': `Precisamos embalar a casa para a mudança, a partir de 2 de novembro de 2026. Primeiro compramos caixas e fita. Depois embalamos a cozinha (a louça e as panelas) e os quartos (a roupa de cama e, no quarto das crianças, os brinquedos). Organize por caixas: a casa toda, a cozinha, os quartos e, dentro dos quartos, o quarto das crianças. A casa fica embalada quando tudo isso estiver pronto.`,

  'delivery-in-parts': `Organizo a feira do bairro a partir de 2 de novembro de 2026. É preciso pedir a licença da prefeitura; com a licença, distribuímos as barracas e depois avisamos os vizinhos. Também é preciso conseguir os toldos, que precisam da licença. A feira começa quando os vizinhos estiverem avisados e tivermos os toldos. Me entregue o plano em duas partes pequenas, mesmo que caiba em um único arquivo.`,

  'update-without-deleting': {
    mode: 'update',
    request: `Troque «Arquivar os recibos» por «Arquivar os recibos por ano». Adicione uma etapa «Digitalizar os recibos importantes» depois de juntá-los. Apague «Revisar os papéis antigos», que não é mais necessária. Não mexa em mais nada.`,
  },
  'feature-tour': {
    mode: 'update',
    request: `Mude «Entregar o formulário» para «Entregar o formulário no escritório» e, depois dele, adicione uma etapa «Guardar uma cópia do comprovante». Não preciso mais da aba «Aba sobrando», da caixa «Caixa sobrando», da linha «Linha sobrando» nem da etapa «Imprimir o cartaz»: exclua-as. Não mexa em mais nada.`,
  },
};
