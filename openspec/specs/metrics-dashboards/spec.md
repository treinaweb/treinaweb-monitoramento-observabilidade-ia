# metrics-dashboards Specification

## Purpose

Define como o ambiente local exibe as métricas coletadas: quem pode ver e editar, quais dashboards existem, o que cada um mostra e como eles permanecem coerentes com as séries e os alertas do projeto.

## Requirements

### Requirement: Servidor de dashboards no ambiente local
O ambiente local de produção SHALL incluir um servidor de dashboards, iniciado junto com ele em `http://localhost:3002` e acessível só pela própria máquina. Ele MUST consultar o servidor de métricas do ambiente, sem configuração manual. Falha ou ausência dele MUST NOT impedir a API de atender nem a coleta das métricas.

#### Scenario: Ambiente iniciado
- **WHEN** o ambiente local é iniciado com a configuração padrão
- **THEN** `GET http://localhost:3002/api/health` responde `200`
- **AND** uma consulta a `up{job="api"}` feita pelo servidor de dashboards devolve uma série por instância

#### Scenario: Só na própria máquina
- **WHEN** as portas publicadas pelo servidor de dashboards são listadas
- **THEN** a única está ligada a `127.0.0.1`

#### Scenario: Servidor de dashboards parado
- **GIVEN** que o servidor de dashboards está parado
- **WHEN** um cliente envia `GET /health/live` pela porta `8080`
- **THEN** a resposta tem status `200`
- **AND** `up{job="api"}` no servidor de métricas continua `1` para todas as instâncias

#### Scenario: Servidor de métricas parado
- **GIVEN** que o servidor de métricas está parado
- **WHEN** um cliente envia `GET http://localhost:3002/api/health`
- **THEN** a resposta tem status `200`

### Requirement: Independência da internet
O servidor de dashboards MUST iniciar e exibir os dashboards sem acesso à internet. Ele MUST NOT baixar nem atualizar plugins e MUST NOT enviar telemetria nem verificar atualizações.

#### Scenario: Sem acesso à internet
- **GIVEN** uma rede sem saída para a internet
- **WHEN** o servidor de dashboards é iniciado com a configuração do ambiente
- **THEN** em até 60 segundos `GET /api/health` responde `200` e todos os dashboards versionados estão disponíveis
- **AND** o log não registra tentativa de instalar plugin nem de acessar `grafana.com`

### Requirement: Leitura sem login
Qualquer pessoa com acesso ao endereço MUST poder ver os dashboards, os logs e os alertas sem login. A página inicial MUST ser a Visão geral. Sem login, o visitante MUST NOT poder criar, alterar ou excluir dashboards, administrar o servidor de dashboards nem executar operações administrativas no servidor de métricas. MUST NOT poder incluir nem apagar logs.

#### Scenario: Visitante vê os dashboards
- **WHEN** um visitante sem login lista os dashboards
- **THEN** recebe `200` com Visão geral, Instâncias, Negócio e Logs, na pasta TreinaDesk

#### Scenario: Página inicial
- **WHEN** um visitante sem login pede o dashboard inicial
- **THEN** recebe a Visão geral

#### Scenario: Visitante tenta salvar
- **WHEN** um visitante sem login tenta criar um dashboard
- **THEN** a resposta tem status `403`

#### Scenario: Visitante tenta administrar
- **WHEN** um visitante sem login pede a lista de usuários do servidor de dashboards
- **THEN** a resposta tem status `403`

#### Scenario: Visitante tenta apagar séries
- **WHEN** um visitante sem login envia, pelo servidor de dashboards, um pedido de exclusão de séries ao servidor de métricas
- **THEN** a resposta tem status `403`

#### Scenario: Visitante tenta incluir logs
- **WHEN** um visitante sem login envia, pelo servidor de dashboards, um registro ao armazenamento de logs
- **THEN** a resposta tem status `403`

#### Scenario: Visitante tenta apagar logs
- **WHEN** um visitante sem login envia, pelo servidor de dashboards, um pedido de exclusão ao armazenamento de logs
- **THEN** a resposta tem status `403`

### Requirement: Administrador do servidor de dashboards
O servidor MUST ter um administrador `admin`, com a senha definida em `GRAFANA_ADMIN_PASSWORD` ou, na ausência dela, o padrão local documentado no `.env.example`. Só ele tem acesso à consulta livre (Explore) e à edição. Uma mudança da senha no ambiente MUST valer na recriação seguinte do servidor.

#### Scenario: Administrador entra
- **WHEN** `admin` se autentica com a senha configurada
- **THEN** o acesso à lista de usuários do servidor de dashboards responde `200`

#### Scenario: Senha alterada
- **GIVEN** que `GRAFANA_ADMIN_PASSWORD` foi alterada
- **WHEN** o servidor é recriado
- **THEN** a senha nova é aceita e a anterior recebe `401`

### Requirement: Dashboards versionados
Os dashboards MUST vir de arquivos do repositório, que são a única fonte de verdade. A interface MUST NOT alterar nem excluir um dashboard versionado, nem pelo administrador. Uma alteração no arquivo MUST aparecer em até 30 segundos, sem reinício. O que for criado pela interface MUST NOT sobreviver à recriação do servidor.

#### Scenario: Administrador tenta salvar por cima
- **WHEN** o administrador salva uma alteração na Visão geral pela interface
- **THEN** a resposta tem status `400` e o dashboard permanece igual

#### Scenario: Administrador tenta excluir
- **WHEN** o administrador exclui a Visão geral
- **THEN** a resposta tem status `400` e o dashboard continua disponível

#### Scenario: Arquivo alterado
- **GIVEN** que os dashboards estão disponíveis
- **WHEN** o título de um dashboard é alterado no arquivo
- **THEN** em até 30 segundos a lista de dashboards traz o título novo

#### Scenario: Servidor recriado
- **GIVEN** que o administrador criou um dashboard pela interface
- **WHEN** o servidor é recriado
- **THEN** a lista traz exatamente os dashboards versionados

### Requirement: Dashboard Visão geral
A Visão geral MUST mostrar, somando todas as instâncias: requisições por segundo, proporção de `5xx`, p95 das rotas com e sem cálculo de senha, instâncias no ar, instâncias aptas no balanceador, requisições e p95 por rota, respostas por classe de status e alertas pendentes e disparados.

#### Scenario: Tráfego normal
- **GIVEN** que o simulador de carga está ativo
- **WHEN** as consultas da Visão geral são executadas
- **THEN** todas as consultas, exceto as de alertas, devolvem valores

#### Scenario: Sem tráfego
- **GIVEN** que nenhuma requisição foi recebida nos últimos 5 minutos
- **WHEN** a Visão geral é exibida
- **THEN** a proporção de `5xx` mostra "sem tráfego", e não `0%`

#### Scenario: Nenhuma instância apta
- **GIVEN** que o banco de dados está parado há 1 minuto
- **WHEN** as consultas da Visão geral são executadas
- **THEN** a de instâncias no ar devolve o número de instâncias e a de aptas devolve `0`

#### Scenario: Nenhuma instância no ar
- **GIVEN** que todas as instâncias estão paradas há 1 minuto
- **WHEN** as consultas da Visão geral são executadas
- **THEN** a de instâncias no ar devolve `0`

### Requirement: Dashboard Instâncias
O dashboard Instâncias MUST mostrar, por instância: requisições por segundo, requisições em andamento, CPU, memória, atraso do event loop, coleta de lixo, uso do pool do banco em proporção do máximo, operações à espera de conexão e disponibilidade do banco. MUST permitir escolher uma, várias ou todas as instâncias e MUST reconhecer as que forem adicionadas sem alteração no arquivo.

#### Scenario: Três instâncias
- **GIVEN** 3 instâncias sob carga
- **WHEN** as consultas do dashboard são executadas para todas as instâncias
- **THEN** cada consulta devolve séries das 3 instâncias

#### Scenario: Uma instância escolhida
- **WHEN** uma instância é escolhida
- **THEN** cada consulta devolve séries só dela

#### Scenario: Escalar
- **GIVEN** que o ambiente foi escalado de 3 para 5
- **WHEN** passam 30 segundos
- **THEN** a lista de instâncias para escolha inclui as 5 em execução

### Requirement: Dashboard Negócio
O dashboard Negócio MUST mostrar o fluxo no período: tickets abertos e fechados, abertos por prioridade, transições, tempos até a primeira atribuição e até o fechamento, conflitos, comentários por visibilidade, logins e renovações de sessão por resultado. "Fechado" é só a transição para `CLOSED`. O dashboard MUST NOT apresentar o fluxo como total de tickets existentes.

#### Scenario: Uso simulado
- **GIVEN** que o simulador de carga está ativo há 3 minutos
- **WHEN** as consultas do dashboard são executadas
- **THEN** todas devolvem valores

#### Scenario: Ticket aberto
- **GIVEN** o valor de tickets abertos no período
- **WHEN** 10 tickets são abertos
- **THEN** em até 30 segundos o valor aumenta

#### Scenario: Ticket resolvido
- **WHEN** um ticket passa a `RESOLVED`
- **THEN** a consulta de fechados não seleciona essa transição

### Requirement: Coerência com os alertas
Os painéis de proporção de `5xx` e de p95 MUST usar as séries pré-calculadas do servidor de métricas e MUST destacar os mesmos limites dos alertas: 1% de `5xx`, 500 ms nas rotas comuns e 3 s nas rotas com cálculo de senha. A Visão geral MUST marcar no tempo os alertas disparados. As regras de alerta MUST ser visíveis, mas não editáveis, no servidor de dashboards.

#### Scenario: Mesma série e mesmo limite
- **WHEN** os painéis de `5xx` e p95 da Visão geral são comparados com as regras de `ApiHighErrorRate`, `ApiHighLatency` e `ApiSlowAuthentication`
- **THEN** usam a mesma série e o mesmo limite

#### Scenario: Alerta disparado
- **GIVEN** que um alerta está disparado
- **WHEN** as consultas de alertas da Visão geral são executadas
- **THEN** devolvem o nome e a severidade dele

#### Scenario: Regras visíveis
- **WHEN** um visitante sem login lista as regras de alerta do servidor de métricas
- **THEN** recebe os 10 alertas do projeto

### Requirement: Painéis explicados
Todo painel MUST ter título e descrição em português. A descrição MUST dizer o que o valor significa e, quando houver, o que pode enganar quem lê.

#### Scenario: Painel sem descrição
- **WHEN** a verificação encontra um painel sem título ou sem descrição
- **THEN** ela falha e indica o dashboard e o painel

### Requirement: Verificação dos dashboards
O repositório MUST ter uma verificação automatizada que reprova dashboard não carregado, consulta inválida e consulta sem dados com o simulador ativo, indicando o dashboard e o painel. Só as consultas de alertas podem ficar vazias. Ela MUST NOT apagar volumes e MUST restaurar o que parar ou alterar.

#### Scenario: Dashboards íntegros
- **WHEN** a verificação é executada no ambiente local
- **THEN** termina com código `0`

#### Scenario: Métrica inexistente
- **GIVEN** um painel que consulta uma métrica que não existe
- **WHEN** a verificação é executada
- **THEN** termina com código diferente de zero e indica o dashboard e o painel

#### Scenario: Arquivo inválido
- **GIVEN** um arquivo de dashboard com JSON inválido
- **WHEN** a verificação é executada
- **THEN** termina com código diferente de zero e indica o arquivo

### Requirement: Dashboard Logs
O dashboard Logs MUST mostrar as linhas da API no período, o volume por nível e os eventos no tempo, sem configuração manual e sem login. Os gráficos MUST NOT ser apresentados como contagem oficial: os números de referência são os das métricas, que não dependem do nível de log.

#### Scenario: Uso simulado
- **GIVEN** que o simulador de carga está ativo
- **WHEN** as consultas do dashboard são executadas sem filtros
- **THEN** todas devolvem valores

#### Scenario: Aviso sobre os números
- **WHEN** as descrições dos gráficos do dashboard são lidas
- **THEN** dizem que a contagem de referência é a das métricas

### Requirement: Filtros do dashboard Logs
O dashboard Logs MUST permitir filtrar por instância, nível, rota, evento, `requestId` e texto, em qualquer combinação. Um filtro vazio MUST NOT excluir linhas, nem as que não têm o campo.

#### Scenario: Sem filtros
- **GIVEN** uma linha sem nível, rota, evento nem `requestId`
- **WHEN** a consulta das linhas é executada com os filtros vazios
- **THEN** a linha é devolvida

#### Scenario: Requisição
- **GIVEN** um ticket criado com `X-Request-Id: verify-012`
- **WHEN** o filtro de `requestId` é `verify-012`
- **THEN** são devolvidas só as linhas dessa requisição

#### Scenario: Nível
- **WHEN** o filtro de nível é `error`
- **THEN** são devolvidas só linhas de nível `error`

### Requirement: Da métrica ao log
A Visão geral MUST ter um link para os logs de nível `error` e `fatal`, e os gráficos de Instâncias MUST ter, em cada série, um link para os logs daquela instância, sempre no mesmo período. Numa linha do dashboard Logs, o `requestId` MUST ser um link para as linhas da mesma requisição em todas as instâncias. Nenhum link MUST exigir login.

#### Scenario: Da Visão geral
- **WHEN** um visitante sem login segue o link de erros da Visão geral
- **THEN** vê o dashboard Logs no mesmo período, com os níveis `error` e `fatal`

#### Scenario: De uma instância
- **WHEN** um visitante sem login segue o link de uma série de Instâncias
- **THEN** vê o dashboard Logs no mesmo período, só com aquela instância

#### Scenario: De uma linha à requisição
- **GIVEN** uma linha com `requestId`
- **WHEN** um visitante sem login segue o link do `requestId`
- **THEN** vê só as linhas daquela requisição, em todas as instâncias

### Requirement: Dashboards de métricas sem os logs
Visão geral, Instâncias e Negócio MUST NOT depender do armazenamento de logs.

#### Scenario: Armazenamento de logs parado
- **GIVEN** que o armazenamento de logs está parado
- **WHEN** as consultas de Visão geral, Instâncias e Negócio são executadas
- **THEN** nenhuma falha
