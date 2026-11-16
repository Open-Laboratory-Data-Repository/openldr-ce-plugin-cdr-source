import type { Guide } from './types';

// O guia em português. As mesmas secções, blocos e citações de en.ts, pela mesma ordem. Cada
// citação `ui` é o texto da página para esse controlo (i18n.ts).

export const pt: Guide = {
  title: 'O que esta página faz',
  summary: 'Esta página lê as bases de dados de origem de um laboratório para este servidor, verifica cada pedido e lista os pedidos que a verificação reteve. Um administrador de laboratório usa-a para trazer para o OpenLDR os pedidos antigos de um laboratório. O servidor faz o trabalho, por isso pode sair da página enquanto uma origem é lida ou uma verificação decorre.',
  tasksLabel: 'Tarefas',
  resultLabel: 'Resultado esperado:',
  sections: [
    {
      id: 'before',
      title: 'Antes de começar',
      lead: 'Um administrador prepara isto uma vez no estúdio. Precisa da função lab_admin para abrir esta página.',
      blocks: [
        { para: ['Este plugin lê um único tipo de base de dados de origem de laboratório, e só descodifica os locais para os quais tem um perfil. Hoje tem um perfil: ', { ui: 'check.site.tanzania' }, '. Um local sem perfil não pode ser verificado até ser acrescentado um perfil ao plugin.'] },
        { steps: [
          ['Adicione um conector SQL Server para a base de dados de cada sistema de laboratório, e um para uma base de dados OpenLDR v1 que queira importar. Cada um passa a ser uma origem.'],
          ['Se o local tiver um repositório antigo, adicione também um conector SQL Server para ele. Passa a ser a referência.'],
          ['Abra ', { studio: 'Definições' }, ' e depois ', { studio: 'Conectores' }, '.'],
          ['No menu da linha de cada conector, escolha ', { studio: 'Acesso de plugins' }, ' e autorize este plugin.'],
        ] },
        { result: ['os conectores aparecem em ', { ui: 'source.label' }, ' quando adiciona uma origem ou referência.'] },
        { para: ['Cada conector contém uma origem ou uma referência. Para recomeçar num conector, remova primeiro o que ele contém.'] },
      ],
    },
    {
      id: 'copy-source',
      title: 'Adicionar uma origem',
      lead: 'Comece por aqui. Uma verificação precisa de uma origem terminada.',
      blocks: [
        { steps: [
          ['Abra o separador ', { ui: 'tab.copy' }, '.'],
          ['Abra o menu de três pontos no fim da linha dos separadores e escolha ', { ui: 'copy.new' }, '.'],
          ['Em ', { ui: 'source.label' }, ', escolha o conector da base de dados do sistema do laboratório.'],
          ['Em ', { ui: 'options.role' }, ', escolha ', { ui: 'options.role.source' }, '. Em ', { ui: 'options.kind' }, ', escolha ', { ui: 'options.kind.labSystem' }, '.'],
          ['Deixe ', { ui: 'options.dataDb' }, ', ', { ui: 'options.globalDb' }, ' e ', { ui: 'options.dictDb' }, ' vazios para usar os nomes predefinidos do plugin, ou escreva os nomes que o seu local usa.'],
          ['Para testar primeiro a ligação, abra o menu de três pontos no topo do painel e escolha ', { ui: 'source.check' }, '.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['o painel fecha e a origem aparece como uma linha da tabela. O ', { ui: 'copy.col.status' }, ' passa a ', { ui: 'copy.status.running' }, ' e depois a ', { ui: 'copy.status.completed' }, '.'] },
        { para: ['Ler uma base de dados grande pode levar horas ou dias. Pode fechar a página e a leitura continua. Para ver cada conjunto de linhas lido, abra o menu de três pontos da linha e escolha ', { ui: 'copy.open' }, '.'] },
        { para: ['Adicione uma origem para cada sistema de laboratório do local. Cada uma é comparada com a única referência do local.'] },
      ],
    },
    {
      id: 'copy-v1',
      title: 'Adicionar uma origem OpenLDR v1',
      lead: 'Use isto para importar da própria base de dados OpenLDR v1. Uma origem OpenLDR v1 não é comparada com nada. Um local com referência não pode ter uma. Salte esta tarefa se o local tiver referência.',
      blocks: [
        { steps: [
          ['Abra o separador ', { ui: 'tab.copy' }, '.'],
          ['Abra o menu de três pontos no fim da linha dos separadores e escolha ', { ui: 'copy.new' }, '.'],
          ['Em ', { ui: 'source.label' }, ', escolha o conector da base de dados OpenLDR v1.'],
          ['Em ', { ui: 'options.role' }, ', escolha ', { ui: 'options.role.source' }, '. Em ', { ui: 'options.kind' }, ', escolha ', { ui: 'options.kind.openldrV1' }, '. Se não puder ser escolhido, a linha por baixo diz porquê.'],
          ['Deixe ', { ui: 'options.database' }, ' vazio para usar ', { code: 'OpenLDRData' }, ', ou escreva o nome da base de dados.'],
          ['As duas tabelas são lidas por predefinição. Desligue ', { ui: 'options.hasPatients' }, ' ou ', { ui: 'options.hasAst' }, ' quando a base de dados não tiver essa tabela.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['o painel fecha e a origem aparece como uma linha da tabela. A coluna ', { ui: 'copy.col.kind' }, ' mostra ', { ui: 'options.kind.openldrV1' }, ', e o ', { ui: 'copy.col.status' }, ' passa a ', { ui: 'copy.status.running' }, ' e depois a ', { ui: 'copy.status.completed' }, '.'] },
        { para: ['Se a leitura falhar porque falta uma tabela, a linha mostra o erro e esta frase: ', { ui: 'copy.v1ReadHint' }, ' Uma origem não pode ser alterada depois de adicionada. Abra o menu de três pontos da linha e escolha ', { ui: 'copy.delete' }, ', e depois adicione a origem de novo com o interruptor desligado.'] },
        { para: ['Uma verificação desta origem não a compara, por isso um pedido que passa recebe a etiqueta ', { ui: 'label.unchecked' }, '. Um pedido com as datas fora de ordem fica retido. Aparece no separador ', { ui: 'tab.held' }, ', com uma constatação que indica as datas.'] },
      ],
    },
    {
      id: 'copy-reference',
      title: 'Adicionar a referência',
      lead: 'A referência é o OpenLDR v1, o repositório antigo. Contém os mesmos pedidos, e a verificação compara com ela os pedidos de cada origem. Salte esta tarefa se o local não tiver repositório antigo.',
      blocks: [
        { steps: [
          ['No separador ', { ui: 'tab.copy' }, ', abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'copy.new' }, '.'],
          ['Em ', { ui: 'source.label' }, ', escolha o conector do repositório antigo.'],
          ['Em ', { ui: 'options.role' }, ', escolha ', { ui: 'options.role.reference' }, '. Em ', { ui: 'options.kind' }, ', ', { ui: 'options.kind.openldrV1' }, ' é a única escolha.'],
          ['Deixe ', { ui: 'options.v1Db' }, ' vazio para usar o nome predefinido do plugin, ou escreva o nome.'],
          ['Em ', { ui: 'options.requestIdPrefix' }, ', escreva o início dos identificadores dos pedidos a ler, por exemplo ', { code: 'ABC' }, '.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['uma nova linha mostra ', { ui: 'check.reference' }, ' na coluna ', { ui: 'copy.col.role' }, '.'] },
        { para: ['Um local tem no máximo uma referência. Se ', { ui: 'options.role.reference' }, ' não puder ser escolhida, a linha por baixo diz porquê. Sem referência, nada é comparado, e um pedido que não fica retido recebe a etiqueta ', { ui: 'label.unchecked' }, '. Um local com uma origem OpenLDR v1 não pode ter referência.'] },
      ],
    },
    {
      id: 'run-check',
      title: 'Executar uma verificação',
      lead: 'A verificação lê uma origem terminada e faz o plugin descodificar cada pedido. Guarda os pedidos que passam e retém os restantes.',
      blocks: [
        { steps: [
          ['Abra o separador ', { ui: 'tab.check' }, '.'],
          ['Em ', { ui: 'check.source' }, ', escolha a origem. Só aparecem as origens terminadas. Pode escolher outra enquanto uma verificação decorre, para ver a verificação dela.'],
          ['Por baixo, ', { ui: 'check.reference' }, ' indica a referência do local. Se não houver, a linha diz ', { ui: 'check.referenceNone' }, ' Não escolhe a referência: cada verificação usa a única referência do local.'],
          ['Abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'check.settings' }, '.'],
          ['Em ', { ui: 'check.opt.site' }, ', escolha o perfil do seu local. A página só mostra os perfis que o plugin tem.'],
          ['Escreva o ', { ui: 'check.opt.labCode' }, '. O ', { ui: 'check.opt.labName' }, ' é opcional.'],
          ['Em ', { ui: 'check.opt.tz' }, ', escreva a diferença do laboratório em relação a UTC, por exemplo ', { code: '+03:00' }, '.'],
          ['Confirme que ', { ui: 'check.opt.requestIdPrefix' }, ' é o prefixo com que a referência foi lida. A página preenche-o a partir da referência.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'check.start' }, '.'],
        ] },
        { result: ['a linha de estado mostra ', { ui: 'check.status.running' }, ' e quantos pedidos foram lidos, e depois ', { ui: 'check.status.completed' }, '.'] },
        { para: ['Para uma origem OpenLDR v1, a página mostra ', { ui: 'check.v1NotCompared' }, ' no lugar da referência, e as definições pedem apenas o ', { ui: 'check.opt.tz' }, '.'] },
        { para: ['Se o repositório antigo escrever o local de atendimento a começar pelo distrito, escolha ', { ui: 'check.poc.district_facility_ward' }, ' em ', { ui: 'check.opt.pocFormat' }, ' antes de iniciar.'] },
        { para: ['Para parar uma verificação, abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'check.stop' }, '. A verificação acaba a página de pedidos em curso e depois fica parada.'] },
        { para: ['Quando uma verificação parou, terminou ou falhou, o menu mostra ', { ui: 'check.restart' }, ' em vez de ', { ui: 'check.start' }, '. A verificação corre de novo sobre a mesma origem, com as opções do formulário. A base de dados de origem não é lida de novo. Um pedido que passa desta vez é guardado e sai da lista de retidos.'] },
      ],
    },
    {
      id: 'read-counts',
      title: 'Ler as contagens',
      lead: 'As contagens abrangem toda a origem, ou um só laboratório quando escolhe um.',
      blocks: [
        { para: ['O seletor ', { ui: 'check.lab.label' }, ' aparece por cima das contagens só quando o OpenLDR fornece as contagens de cada laboratório. Abra-o para procurar e escolher um laboratório no computador ou no telemóvel. Escolha ', { ui: 'check.lab.all' }, ' para os totais de toda a origem. ', { ui: 'check.lab.unassigned' }, ' agrupa os pedidos sem código de laboratório. Sem essas contagens, a página mostra os totais de toda a origem, sem seletor.'] },
        { terms: [
          { term: [{ ui: 'check.count.read' }], text: ['O número de pedidos que a verificação já leu da origem.'] },
          { term: [{ ui: 'check.count.saved' }], text: ['Estes pedidos passaram e estão guardados no OpenLDR.'] },
          { term: [{ ui: 'check.count.held' }], text: ['Estes pedidos não são guardados. Cada um fica, com o motivo, no separador ', { ui: 'tab.held' }, '.'] },
          { term: [{ ui: 'check.count.failed' }], text: ['O plugin não conseguiu descodificar estes pedidos. Cada um aparece no separador ', { ui: 'tab.held' }, ' com um código de erro.'] },
        ] },
        { para: ['A ', { ui: 'check.labelsHeading' }, ' separa os pedidos pelo que a verificação encontrou:'] },
        { terms: [
          { term: [{ ui: 'label.passed' }], text: ['As regras não encontraram nenhum erro, e o pedido é igual à referência.'] },
          { term: [{ ui: 'label.unchecked' }], text: ['As regras não encontraram nenhum erro, mas não foi encontrado nenhum pedido de referência para comparar.'] },
          { term: [{ ui: 'label.held_rules' }], text: ['As regras do plugin encontraram um erro no pedido.'] },
          { term: [{ ui: 'label.held_check' }], text: ['O pedido é diferente da referência.'] },
          { term: [{ ui: 'label.held_both' }], text: ['As regras encontraram um erro, e o pedido é diferente da referência.'] },
          { term: [{ ui: 'label.other' }], text: ['As restantes etiquetas, contadas em conjunto.'] },
        ] },
      ],
    },
    {
      id: 'held',
      title: 'Tratar os pedidos retidos',
      lead: 'Faça isto depois de uma verificação, para ver porque é que cada pedido ficou retido.',
      blocks: [
        { steps: [
          ['Abra o separador ', { ui: 'tab.held' }, '.'],
          ['Na primeira lista por cima da tabela, escolha a origem.'],
          ['Para ver só um motivo, escolha-o na segunda lista, por exemplo ', { ui: 'label.held_check' }, ' ou ', { ui: 'held.filter.error' }, '. Quando o OpenLDR conta por laboratório, uma terceira lista, ', { ui: 'check.lab.label' }, ', mostra os pedidos de um só laboratório.'],
          ['Escolha um identificador na coluna ', { ui: 'held.col.request' }, '.'],
          ['Leia as ', { ui: 'held.findings' }, '. Cada uma tem uma gravidade, uma mensagem e os valores encontrados.'],
          ['Leia ', { ui: 'held.check' }, '. Os campos diferentes aparecem primeiro.'],
          ['Para esconder os campos iguais, marque ', { ui: 'held.onlyDiff' }, '.'],
        ] },
        { result: ['o painel mostra porque é que o pedido ficou retido e onde difere da referência. Feche o painel para voltar à mesma linha.'] },
        { para: ['Em ', { ui: 'held.results' }, ', cada resultado de análise é comparado da mesma forma, com as diferenças primeiro. Enquanto uma verificação decorre, a lista é lida de novo automaticamente. Para a ler já, abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'held.refresh' }, '.'] },
      ],
    },
    {
      id: 'share',
      title: 'Partilhar o que ficou retido',
      lead: 'Cada exportação guarda um ficheiro CSV. Abra o menu de três pontos, escolha a exportação e guarde o ficheiro. As exportações dos pedidos retidos seguem as listas por cima da tabela. Com um laboratório escolhido, o nome do ficheiro tem o seu código.',
      blocks: [
        { terms: [
          { term: [{ ui: 'export.summary' }], text: ['No menu do separador ', { ui: 'tab.check' }, '. As quatro contagens, a distribuição, o estado, as horas de início e de fim, a origem, a referência e as opções da verificação. Esta exportação abrange sempre toda a origem, mesmo quando um só laboratório está selecionado. Quando o OpenLDR conta por laboratório, junta uma linha por laboratório.'] },
          { term: [{ ui: 'export.list' }], text: ['No menu do separador ', { ui: 'tab.held' }, '. Uma linha por pedido retido no motivo e no laboratório escolhidos: o identificador, o motivo, o código de erro e quando ficou retido.'] },
          { term: [{ ui: 'export.page' }], text: ['No menu do separador ', { ui: 'tab.held' }, '. As constatações dos pedidos da página que está a ver, só com os campos e resultados diferentes.'] },
          { term: [{ ui: 'export.all' }], text: ['No menu do separador ', { ui: 'tab.held' }, '. O mesmo, para todos os pedidos retidos no motivo e no laboratório escolhidos. Acima de 50 000 pedidos, a página pergunta primeiro. Escolha ', { ui: 'export.bigYes' }, ' para continuar, ou ', { ui: 'copy.cancel' }, ' para parar. Enquanto a exportação lê, o menu de três pontos mostra ', { ui: 'export.cancel' }, '. Escolha-o para parar. Nesse caso nada é guardado.'] },
          { term: [{ ui: 'export.request' }], text: ['No menu de três pontos de um pedido aberto. As suas constatações e todos os campos e resultados, incluindo os iguais.'] },
        ] },
        { para: ['Estes ficheiros contêm dados de doentes. Guarde-os como guarda qualquer processo clínico, e partilhe-os só com quem tem autorização para os ver.'] },
        { para: ['Se o menu não mostrar nenhuma exportação, este OpenLDR ainda não consegue guardar ficheiros.'] },
      ],
    },
    {
      id: 'stops',
      title: 'Quando algo para',
      lead: 'A maioria das paragens resolve-se sozinha. A página diz quais.',
      blocks: [
        { terms: [
          { term: [{ ui: 'copy.status.waiting' }], text: ['A leitura perdeu a ligação à base de dados. Espera e volta a tentar sozinha, e a linha mostra as tentativas até agora. Se a espera for longa, peça a um administrador para executar ', { studio: 'Diagnosticar' }, ' no conector.'] },
          { term: [{ ui: 'copy.status.failed' }], text: ['A linha mostra o último erro. Corrija a causa, abra o menu de três pontos da linha e escolha ', { ui: 'copy.readAgain' }, '. A leitura continua onde parou. Não lê de novo os conjuntos já terminados.'] },
          { term: [{ ui: 'copy.status.completedSkipped' }], text: ['Algumas chaves não puderam ser lidas. São tentadas de novo no fim de cada passagem e sempre que a leitura é iniciada. Para as tentar já, escolha ', { ui: 'copy.readAgain' }, ' no menu da linha. Só essas chaves são lidas de novo a partir da base de dados.'] },
          { term: [{ ui: 'check.status.waiting' }], text: ['O servidor teve uma falha na base de dados. A verificação espera e lê de novo a mesma página, até 5 vezes. Não precisa de fazer nada.'] },
          { term: [{ ui: 'check.status.failed' }], text: ['A falha continuou depois de 5 tentativas e a verificação parou. A linha de estado mostra o último erro. Corrija a causa e escolha ', { ui: 'check.restart' }, '.'] },
          { term: ['O servidor reiniciou'], text: ['Não precisa de fazer nada. Uma leitura continua sozinha, e uma verificação retoma após cerca de dois minutos.'] },
          { term: [{ ui: 'check.startError' }], text: ['O servidor recusou o início, e a linha diz porquê. Uma verificação só começa sobre uma origem terminada, com uma referência terminada ou sem referência. Depois de uma atualização do plugin que muda o que é lido, é preciso ler a origem de novo primeiro. Veja ', { see: 'after-fix', text: 'Depois de uma correção do plugin' }, '.'] },
          { term: [{ ui: 'run.actionError' }], text: ['Uma origem ou a referência não pode ser lida de novo nem removida enquanto corre uma verificação que a usa. Espere que a verificação termine, ou pare-a no separador ', { ui: 'tab.check' }, '.'] },
          { term: [{ ui: 'check.referencesMany' }], text: ['Isto só acontece onde foram adicionadas referências antes de um local poder ter só uma. O separador não escolhe entre elas.'] },
          { term: [{ ui: 'check.noOps' }], text: ['Peça a um administrador para atualizar o OpenLDR.'] },
          { term: [{ ui: 'copy.allTaken' }], text: ['O menu continua a mostrar ', { ui: 'copy.new' }, ', mas o painel não lista nenhum conector. Diz que cada conector autorizado está em uso. Remova uma, ou peça a um administrador para autorizar outro conector.'] },
        ] },
      ],
    },
    {
      id: 'after-fix',
      title: 'Depois de uma correção do plugin',
      lead: 'Quando uma nova versão do plugin corrige a forma como os pedidos são descodificados ou as regras que os retêm, execute a verificação de novo sobre a mesma origem. A origem não é lida de novo. Uma nova versão que muda o que o plugin lê é outro caso: uma verificação recusa a origem até ela ser lida de novo a partir da sua base de dados. Só os conjuntos cujas instruções mudaram são lidos de novo.',
      blocks: [
        { steps: [
          ['Peça a um administrador para instalar a nova versão do plugin.'],
          ['Abra o separador ', { ui: 'tab.check' }, '.'],
          ['Em ', { ui: 'check.source' }, ', escolha a origem.'],
          ['Abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'check.restart' }, '.'],
        ] },
        { result: ['a verificação corre de novo sobre a mesma origem. Um pedido que passa agora é guardado.'] },
        { para: ['Se o início for recusado porque a origem tem de ser lida de novo, abra o separador ', { ui: 'tab.copy' }, '. No menu de três pontos da linha, escolha ', { ui: 'copy.readAgain' }, '. A página pergunta ', { ui: 'copy.rereadTitle' }, ' e lista os conjuntos cujas instruções mudaram. Escolha ', { ui: 'copy.rereadYes' }, ' para confirmar. Isto elimina as linhas lidas desses conjuntos e lê-as de novo a partir da base de dados. Numa base de dados grande, pode levar horas ou dias. Quando a origem mostrar ', { ui: 'copy.status.completed' }, ', inicie a verificação de novo.'] },
      ],
    },
  ],
};
