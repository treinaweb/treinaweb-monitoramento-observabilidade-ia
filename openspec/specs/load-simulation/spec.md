# load-simulation Specification

## Purpose

Gera, sob demanda, um uso realista da API por clientes, atendentes e administradores, com volume, variação de latência, erros de cliente e conflitos de concorrência. Assim, métricas, logs e dashboards têm sinais para mostrar.

## Requirements

### Requirement: Configuração por variáveis de ambiente
O simulador SHALL ser configurado só por variáveis de ambiente: `BASE_URL` (endereço da API), `PROFILE` (`smoke`, `steady`, `ramp` ou `spike`; padrão `steady`), `DURATION` (duração do perfil `steady`), `ERROR_RATE` (fração de iterações com erro de cliente, de 0 a 1; padrão `0.05`), `ADMIN_EMAIL` e `ADMIN_PASSWORD`. Valor inválido em `PROFILE` ou `ERROR_RATE` MUST encerrar a execução com código diferente de zero antes de qualquer requisição à API.

#### Scenario: Perfil inexistente
- **GIVEN** que o ambiente local está em execução
- **WHEN** o simulador é executado com `PROFILE=inexistente`
- **THEN** a execução termina com código diferente de zero
- **AND** nenhuma requisição é feita à API

#### Scenario: Taxa de erro fora do intervalo
- **WHEN** o simulador é executado com `ERROR_RATE=2`
- **THEN** a execução termina com código diferente de zero, sem requisições à API

### Requirement: Preparação autossuficiente
Antes de gerar tráfego, o simulador MUST autenticar o administrador informado e garantir que existam os atendentes do simulador e as categorias do simulador (ativas e uma inativa), criando-os se faltarem. Executar o simulador de novo MUST reaproveitar o que já existe, sem falhar. O simulador MUST NOT depender de nenhum outro dado previamente cadastrado. Se a autenticação do administrador falhar, a execução MUST terminar com código diferente de zero, sem gerar tráfego.

#### Scenario: Banco só com o administrador
- **GIVEN** que o banco do ambiente local contém apenas o administrador
- **WHEN** o simulador é executado com `PROFILE=smoke` e as credenciais desse administrador
- **THEN** a execução termina com código zero
- **AND** passam a existir usuários `SUPPORT` com e-mail `sim-atendente-*@carga.local` e categorias cujo nome começa com `[sim]`

#### Scenario: Execução repetida
- **GIVEN** que o simulador já foi executado uma vez com sucesso no mesmo banco
- **WHEN** ele é executado de novo com `PROFILE=smoke`
- **THEN** a execução termina com código zero
- **AND** o número de atendentes e de categorias do simulador não muda

#### Scenario: Credenciais do administrador inválidas
- **WHEN** o simulador é executado com `ADMIN_PASSWORD` incorreta
- **THEN** a execução termina com código diferente de zero
- **AND** nenhum usuário, categoria ou ticket é criado

### Requirement: Tráfego sintético identificável
Toda requisição do simulador MUST enviar o cabeçalho `User-Agent` começando com `treinadesk-simulator`. Todo usuário criado pelo simulador MUST ter e-mail no formato `sim-*@carga.local`, e todo ticket e categoria criados por ele MUST ter título ou nome começando com `[sim]`.

#### Scenario: Dados criados identificáveis
- **GIVEN** a contagem de usuários, tickets e categorias do banco antes da execução
- **WHEN** o simulador é executado com `PROFILE=smoke`
- **THEN** todo usuário novo tem e-mail terminado em `@carga.local` e começado por `sim-`
- **AND** todo ticket e toda categoria nova têm título ou nome começado por `[sim]`

### Requirement: Jornadas que percorrem o ciclo de vida do ticket
O simulador SHALL executar ao mesmo tempo jornadas de clientes, atendentes e administrador.
- **Clientes:** se cadastram, autenticam, consultam categorias, abrem tickets, listam e consultam os próprios tickets e comentários, respondem tickets aguardando resposta e fecham ou reabrem tickets resolvidos.
- **Atendentes:** buscam tickets abertos, assumem tickets, comentam em público e em notas internas e mudam o status para aguardando o cliente ou resolvido.
- **Administrador:** lista usuários, categorias e tickets.

Cada execução do perfil `smoke` MUST fazer pelo menos uma requisição a cada uma destas operações: `POST /users`, `POST /auth/login`, `GET /categories`, `POST /tickets`, `GET /tickets`, `GET /tickets/:id`, `PATCH /tickets/:id/assign`, `PATCH /tickets/:id/status`, `POST /tickets/:id/comments`, `GET /tickets/:id/comments` e `GET /users`.

#### Scenario: Cobertura das operações no smoke
- **WHEN** o simulador é executado com `PROFILE=smoke` contra o ambiente local
- **THEN** a execução termina com código zero
- **AND** o resumo da execução registra pelo menos uma requisição a cada operação listada no requisito

#### Scenario: Ticket percorre o ciclo
- **WHEN** o simulador é executado com `PROFILE=smoke` contra o ambiente local
- **THEN** ao final existe pelo menos um ticket `[sim]` criado nesta execução com status diferente de `OPEN` e com atendente atribuído

### Requirement: Sessões reutilizadas
Cada usuário simulado MUST autenticar uma vez e reutilizar o access token nas requisições seguintes. Ele MUST renovar a sessão por `POST /auth/refresh` antes de o access token expirar e MUST autenticar de novo só quando a renovação falhar. Logins com senha errada injetados como erro não contam como sessão.

#### Scenario: Login não se repete a cada requisição
- **WHEN** o simulador é executado com `PROFILE=smoke` e `ERROR_RATE=0`
- **THEN** o número de requisições `POST /auth/login` é no máximo o número de usuários simulados autenticados mais o administrador
- **AND** é menor que o número total de requisições autenticadas

### Requirement: Erros de cliente controlados
Com `ERROR_RATE` maior que zero, o simulador MUST incluir, nessa proporção das iterações, requisições que a API rejeita por erro do cliente: senha errada (`401`), corpo inválido (`400`), operação sem permissão de papel (`403`), ticket inexistente ou de outro cliente (`404`) e regra de negócio violada (`422`). Com `ERROR_RATE=0`, o simulador MUST NOT gerar respostas `400`, `401` ou `403`. Respostas `409` e `404` causadas pela disputa entre atendentes pelo mesmo ticket são esperadas e MUST NOT interromper a jornada.

#### Scenario: Sem erros injetados
- **WHEN** o simulador é executado com `PROFILE=smoke` e `ERROR_RATE=0`
- **THEN** o resumo da execução registra zero respostas `400`, `401` e `403`

#### Scenario: Com erros injetados
- **WHEN** o simulador é executado com `PROFILE=smoke` e `ERROR_RATE=0.5`
- **THEN** o resumo da execução registra respostas `400`, `401`, `403`, `404` e `422`
- **AND** a execução termina com código zero

### Requirement: Critério de sucesso por perfil
O perfil `smoke` MUST terminar com código diferente de zero se a API devolver qualquer resposta `5xx`, se uma requisição falhar por conexão ou se alguma operação obrigatória não for exercida. Os perfis `steady`, `ramp` e `spike` geram carga e MUST NOT terminar com código diferente de zero por causa de respostas lentas ou com erro da API. Ao terminar, todo perfil MUST imprimir um resumo com o total de requisições, a taxa de erro e a latência por operação.

#### Scenario: API indisponível no smoke
- **GIVEN** que nenhuma instância da API está pronta para receber tráfego
- **WHEN** o simulador é executado com `PROFILE=smoke`
- **THEN** a execução termina com código diferente de zero

#### Scenario: Perfil de carga não reprova a API
- **GIVEN** que o ambiente local está em execução
- **WHEN** o simulador é executado com um perfil de carga e a API devolve respostas lentas ou com erro
- **THEN** a execução termina com código zero e imprime o resumo
