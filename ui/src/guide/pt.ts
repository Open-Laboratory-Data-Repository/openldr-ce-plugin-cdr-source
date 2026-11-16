import type { Guide } from './types';

// O guia em português. As mesmas secções, blocos e citações de en.ts, pela mesma ordem. Cada
// citação `ui` é o texto da página para esse controlo (i18n.ts).

export const pt: Guide = {
  title: 'O que esta página faz',
  summary: 'Esta página copia uma base de dados de origem de um laboratório para este servidor, verifica cada pedido da cópia e lista os pedidos que a verificação reteve. Um administrador de laboratório usa-a para trazer para o OpenLDR os pedidos antigos de um laboratório. O servidor faz o trabalho, por isso pode sair da página enquanto uma cópia ou uma verificação decorre.',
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
          ['Adicione um conector SQL Server para a base de dados do sistema do laboratório. A cópia do sistema do laboratório lê-o.'],
          ['Se o local tiver um repositório antigo, adicione também um conector SQL Server para ele. A cópia OpenLDR v1 lê-o.'],
          ['Abra ', { studio: 'Definições' }, ' e depois ', { studio: 'Conectores' }, '.'],
          ['No menu da linha de cada conector, escolha ', { studio: 'Acesso de plugins' }, ' e autorize este plugin.'],
        ] },
        { result: ['os conectores aparecem em ', { ui: 'source.label' }, ' quando inicia uma nova cópia.'] },
        { para: ['Cada conector contém uma cópia. Para copiar de novo uma base de dados no mesmo conector, elimine primeiro a sua cópia.'] },
      ],
    },
    {
      id: 'copy-source',
      title: 'Copiar o sistema do laboratório',
      lead: 'Comece por aqui. Uma verificação precisa de uma cópia do sistema do laboratório terminada.',
      blocks: [
        { steps: [
          ['Abra o separador ', { ui: 'tab.copy' }, '.'],
          ['Abra o menu de três pontos no fim da linha dos separadores e escolha ', { ui: 'copy.new' }, '.'],
          ['Em ', { ui: 'source.label' }, ', escolha o conector da base de dados do sistema do laboratório.'],
          ['Em ', { ui: 'options.role' }, ', escolha ', { ui: 'options.role.source' }, '.'],
          ['Deixe ', { ui: 'options.dataDb' }, ', ', { ui: 'options.globalDb' }, ' e ', { ui: 'options.dictDb' }, ' vazios para usar os nomes predefinidos do plugin, ou escreva os nomes que o seu local usa.'],
          ['Para testar primeiro a ligação, abra o menu de três pontos no topo do painel e escolha ', { ui: 'source.check' }, '.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['o painel fecha e a cópia aparece como uma linha da tabela. O ', { ui: 'copy.col.status' }, ' passa a ', { ui: 'copy.status.running' }, ' e depois a ', { ui: 'copy.status.completed' }, '.'] },
        { para: ['Copiar uma base de dados grande pode levar horas ou dias. Pode fechar a página e a cópia continua. Para ver cada conjunto de linhas que a cópia lê, abra o menu de três pontos da linha e escolha ', { ui: 'copy.open' }, '.'] },
        { para: ['Para encontrar uma cópia existente, abra o menu da página e escolha ', { ui: 'copy.connectors' }, ', depois escolha o conector. O mesmo seletor permite iniciar uma cópia num conector ainda não utilizado.'] },
      ],
    },
    {
      id: 'copy-reference',
      title: 'Copiar o OpenLDR v1',
      lead: 'O OpenLDR v1 é o repositório antigo. A sua cópia contém os mesmos pedidos, e a verificação compara com ela cada pedido do sistema do laboratório. Salte esta tarefa se o local não tiver repositório antigo.',
      blocks: [
        { steps: [
          ['No separador ', { ui: 'tab.copy' }, ', abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'copy.new' }, '.'],
          ['Em ', { ui: 'source.label' }, ', escolha o conector do repositório antigo.'],
          ['Em ', { ui: 'options.role' }, ', escolha ', { ui: 'options.role.reference' }, '.'],
          ['Deixe ', { ui: 'options.v1Db' }, ' vazio para usar o nome predefinido do plugin, ou escreva o nome.'],
          ['Em ', { ui: 'options.requestIdPrefix' }, ', escreva o início dos identificadores dos pedidos a copiar, por exemplo ', { code: 'ABC' }, '.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['uma nova linha mostra ', { ui: 'options.role.reference' }, ' na coluna ', { ui: 'copy.col.kind' }, '.'] },
        { para: ['Se o local não tiver referência, escolha ', { ui: 'check.noReference' }, ' ao executar a verificação. Nada é então comparado, e um pedido que não fica retido recebe a etiqueta ', { ui: 'label.unchecked' }, '.'] },
      ],
    },
    {
      id: 'run-check',
      title: 'Executar uma verificação',
      lead: 'A verificação lê uma cópia do sistema do laboratório terminada e faz o plugin descodificar cada pedido. Guarda os pedidos que passam e retém os restantes.',
      blocks: [
        { steps: [
          ['Abra o separador ', { ui: 'tab.check' }, '.'],
          ['Em ', { ui: 'check.source' }, ', escolha a cópia do sistema do laboratório. Só aparecem as cópias terminadas.'],
          ['Abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'check.settings' }, '.'],
          ['Em ', { ui: 'check.reference' }, ', escolha a cópia OpenLDR v1, ou ', { ui: 'check.noReference' }, '.'],
          ['Em ', { ui: 'check.opt.site' }, ', escolha o perfil do seu local. A página só mostra os perfis que o plugin tem.'],
          ['Escreva o ', { ui: 'check.opt.labCode' }, '. O ', { ui: 'check.opt.labName' }, ' é opcional.'],
          ['Em ', { ui: 'check.opt.tz' }, ', escreva a diferença do laboratório em relação a UTC, por exemplo ', { code: '+03:00' }, '.'],
          ['Confirme que ', { ui: 'check.opt.requestIdPrefix' }, ' é o prefixo com que a cópia OpenLDR v1 foi feita. A página preenche-o quando escolhe essa cópia.'],
          ['Abra o menu de três pontos no topo do painel e escolha ', { ui: 'check.start' }, '.'],
        ] },
        { result: ['a linha de estado mostra ', { ui: 'check.status.running' }, ' e quantos pedidos foram lidos, e depois ', { ui: 'check.status.completed' }, '.'] },
        { para: ['Se o repositório antigo escrever o local de atendimento a começar pelo distrito, escolha ', { ui: 'check.poc.district_facility_ward' }, ' em ', { ui: 'check.opt.pocFormat' }, ' antes de iniciar.'] },
        { para: ['Para parar uma verificação, abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'check.stop' }, '. A verificação acaba a página de pedidos em curso e depois fica parada.'] },
        { para: ['Quando uma verificação parou, terminou ou falhou, o menu mostra ', { ui: 'check.restart' }, ' em vez de ', { ui: 'check.start' }, '. A verificação corre de novo sobre a mesma cópia do sistema do laboratório, com as opções do formulário. A base de dados de origem não é lida de novo. Um pedido que passa desta vez é guardado e sai da lista de retidos.'] },
      ],
    },
    {
      id: 'read-counts',
      title: 'Ler as contagens',
      lead: 'As contagens pertencem ao laboratório executor selecionado, ou a toda a origem quando Todos os laboratórios está selecionado.',
      blocks: [
        { para: ['Abra ', { ui: 'check.lab.label' }, ' para procurar e escolher um laboratório executor no computador ou no telemóvel. Escolha ', { ui: 'check.lab.all' }, ' para os totais da origem. ', { ui: 'check.lab.unassigned' }, ' agrupa os pedidos sem código de laboratório executor. Se esta verificação não tiver resultados por laboratório, a página só mostra os totais da origem.'] },
        { terms: [
          { term: [{ ui: 'check.count.read' }], text: ['O número de pedidos que a verificação já leu da cópia do sistema do laboratório.'] },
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
          ['Na primeira lista por cima da tabela, escolha a cópia do sistema do laboratório.'],
          ['Para ver só um motivo, escolha-o na segunda lista, por exemplo ', { ui: 'label.held_check' }, ' ou ', { ui: 'held.filter.error' }, '.'],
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
      lead: 'Cada exportação guarda um ficheiro CSV. Abra o menu de três pontos, escolha a exportação e guarde o ficheiro.',
      blocks: [
        { terms: [
          { term: [{ ui: 'export.summary' }], text: ['No menu do separador ', { ui: 'tab.check' }, '. As quatro contagens, a distribuição, o estado, as horas de início e de fim, as duas cópias e as opções da verificação. Esta exportação abrange sempre toda a origem, mesmo quando um só laboratório está selecionado.'] },
          { term: [{ ui: 'export.list' }], text: ['No menu do separador ', { ui: 'tab.held' }, '. Uma linha por pedido retido no motivo escolhido: o identificador, o motivo, o código de erro e quando ficou retido.'] },
          { term: [{ ui: 'export.page' }], text: ['No menu do separador ', { ui: 'tab.held' }, '. As constatações dos pedidos da página que está a ver, só com os campos e resultados diferentes.'] },
          { term: [{ ui: 'export.all' }], text: ['No menu do separador ', { ui: 'tab.held' }, '. O mesmo, para todos os pedidos retidos no motivo escolhido. Acima de 50 000 pedidos, a página pergunta primeiro. Escolha ', { ui: 'export.bigYes' }, ' para continuar, ou ', { ui: 'copy.cancel' }, ' para parar. Enquanto a exportação lê, o menu de três pontos mostra ', { ui: 'export.cancel' }, '. Escolha-o para parar. Nesse caso nada é guardado.'] },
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
          { term: [{ ui: 'copy.status.waiting' }], text: ['A cópia perdeu a ligação à origem. Espera e volta a tentar sozinha, e a linha mostra as tentativas até agora. Se a espera for longa, peça a um administrador para executar ', { studio: 'Diagnosticar' }, ' no conector.'] },
          { term: [{ ui: 'copy.status.failed' }], text: ['A linha mostra o último erro. Corrija a causa, abra o menu de três pontos da linha e escolha ', { ui: 'copy.readAgain' }, '. A cópia continua onde parou. Não lê de novo os conjuntos já terminados.'] },
          { term: [{ ui: 'copy.status.completedSkipped' }], text: ['Algumas chaves não puderam ser lidas. São tentadas de novo no fim de cada passagem e sempre que a cópia é iniciada. Para as tentar já, escolha ', { ui: 'copy.readAgain' }, ' no menu da linha. Só essas chaves são lidas de novo a partir da origem.'] },
          { term: [{ ui: 'check.status.waiting' }], text: ['O servidor teve uma falha na base de dados. A verificação espera e lê de novo a mesma página, até 5 vezes. Não precisa de fazer nada.'] },
          { term: [{ ui: 'check.status.failed' }], text: ['A falha continuou depois de 5 tentativas e a verificação parou. A linha de estado mostra o último erro. Corrija a causa e escolha ', { ui: 'check.restart' }, '.'] },
          { term: ['O servidor reiniciou'], text: ['Não precisa de fazer nada. Uma cópia continua sozinha, e uma verificação retoma após cerca de dois minutos.'] },
          { term: [{ ui: 'check.startError' }], text: ['O servidor recusou o início, e a linha diz porquê. Uma verificação só começa sobre uma cópia terminada. Depois de uma atualização do plugin que muda o que a cópia lê, é preciso ler a cópia de novo primeiro. Veja ', { see: 'after-fix', text: 'Depois de uma correção do plugin' }, '.'] },
          { term: [{ ui: 'run.actionError' }], text: ['Uma cópia não pode ser lida de novo nem eliminada enquanto corre uma verificação sobre ela. Espere que a verificação termine, ou pare-a no separador ', { ui: 'tab.check' }, '.'] },
          { term: [{ ui: 'check.noOps' }], text: ['Peça a um administrador para atualizar o OpenLDR.'] },
          { term: [{ ui: 'copy.allTaken' }], text: ['O menu deixa então de mostrar ', { ui: 'copy.new' }, '. Elimine uma cópia, ou peça a um administrador para autorizar outro conector.'] },
        ] },
      ],
    },
    {
      id: 'after-fix',
      title: 'Depois de uma correção do plugin',
      lead: 'Quando uma nova versão do plugin corrige a forma como os pedidos são descodificados ou as regras que os retêm, execute a verificação de novo sobre a mesma cópia. A origem não é lida de novo. Uma nova versão que muda o que o plugin copia é outro caso: uma verificação recusa a cópia até ela ser lida de novo a partir da origem. Só os conjuntos cujas instruções mudaram são lidos de novo.',
      blocks: [
        { steps: [
          ['Peça a um administrador para instalar a nova versão do plugin.'],
          ['Abra o separador ', { ui: 'tab.check' }, '.'],
          ['Em ', { ui: 'check.source' }, ', escolha a cópia do sistema do laboratório.'],
          ['Abra o menu de três pontos da linha dos separadores e escolha ', { ui: 'check.restart' }, '.'],
        ] },
        { result: ['a verificação corre de novo sobre a mesma cópia. Um pedido que passa agora é guardado.'] },
        { para: ['Se o início for recusado porque a cópia tem de ser lida de novo, abra o separador ', { ui: 'tab.copy' }, '. No menu de três pontos da linha, escolha ', { ui: 'copy.readAgain' }, '. A página pergunta ', { ui: 'copy.rereadTitle' }, ' e lista os conjuntos cujas instruções mudaram. Escolha ', { ui: 'copy.rereadYes' }, ' para confirmar. Isto elimina as linhas copiadas desses conjuntos e lê-as de novo a partir da origem. Numa base de dados grande, pode levar horas ou dias. Quando a cópia mostrar ', { ui: 'copy.status.completed' }, ', inicie a verificação de novo.'] },
      ],
    },
  ],
};
