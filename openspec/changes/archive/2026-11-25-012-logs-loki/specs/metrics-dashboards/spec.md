# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
