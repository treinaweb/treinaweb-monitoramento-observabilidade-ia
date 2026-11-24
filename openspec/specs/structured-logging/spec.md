# structured-logging Specification

## Purpose

Define os logs que a API emite: formato processável por máquina, correlação por requisição, eventos de negócio e de segurança, e os dados que nunca podem ser registrados. É o que permite investigar e monitorar várias instâncias pelos logs.

## Requirements

### Requirement: Saída em JSON, uma linha por registro
A aplicação MUST emitir cada registro de log como um único objeto JSON em uma única linha do stdout, em todos os ambientes, da inicialização ao encerramento. Uma falha ao inicializar também MUST ser registrada nesse formato. A aplicação MUST NOT depender de um coletor específico nem gravar arquivos de log.

#### Scenario: Inicialização e requisições em JSON
- **GIVEN** que a instância foi iniciada com a configuração padrão
- **WHEN** ela atende requisições e depois é encerrada com `SIGTERM`
- **THEN** cada linha que ela escreveu no stdout é um objeto JSON válido

#### Scenario: Texto com quebra de linha
- **WHEN** a aplicação registra um erro cujo stack trace tem várias linhas
- **THEN** o registro ocupa uma única linha do stdout

#### Scenario: Falha na inicialização
- **GIVEN** que `JWT_ACCESS_SECRET` não está definida
- **WHEN** a instância é iniciada
- **THEN** o stdout contém uma linha JSON de nível `error` ou `fatal` com a causa da falha
- **AND** o processo termina com código de saída diferente de zero

### Requirement: Campos comuns a todo registro
Todo registro MUST conter `time` (ISO 8601 em UTC, com milissegundos), `level` (`fatal`, `error`, `warn`, `info`, `debug` ou `trace`, como texto), `instance` (o mesmo valor que `GET /health/live` devolve) e `msg`. Registros emitidos por um componente MUST conter também `context`, com o nome dele. Um campo adicional MUST NOT substituir nem duplicar esses campos.

#### Scenario: Campos comuns presentes
- **WHEN** a aplicação emite um registro qualquer
- **THEN** ele tem `time`, `level`, `instance` e `msg`
- **AND** `level` é um texto da lista permitida e `time` está em UTC

#### Scenario: Instância identificada entre réplicas
- **GIVEN** que o ambiente local está em execução com 3 instâncias
- **WHEN** as instâncias emitem registros
- **THEN** os registros têm exatamente 3 valores distintos de `instance`

#### Scenario: Campo adicional com nome reservado
- **WHEN** um componente registra uma mensagem com um campo adicional chamado `level`
- **THEN** o registro mantém o nível original
- **AND** cada chave aparece uma única vez na linha

### Requirement: Nível de log configurável
A aplicação SHALL ler o nível mínimo da variável de ambiente `LOG_LEVEL`: `fatal`, `error`, `warn`, `info`, `debug` ou `trace`. Sem a variável, ou com ela vazia, o nível MUST ser `info`. Registros abaixo do nível MUST NOT ser emitidos. Um valor inválido MUST impedir a inicialização.

#### Scenario: Nível padrão
- **GIVEN** que `LOG_LEVEL` não está definida
- **WHEN** a aplicação registra uma mensagem `info` e outra `debug`
- **THEN** só a mensagem `info` é emitida

#### Scenario: Nível mais restrito
- **GIVEN** que `LOG_LEVEL` é `warn`
- **WHEN** uma requisição é respondida com `200`
- **THEN** nenhum registro é emitido para ela

#### Scenario: Nível inválido
- **GIVEN** que `LOG_LEVEL` é `verboso`
- **WHEN** a instância é iniciada
- **THEN** o stdout contém uma linha JSON de nível `fatal` que lista os valores aceitos
- **AND** o processo termina com código de saída diferente de zero, sem atender requisições

### Requirement: Identificador de requisição
Toda resposta HTTP MUST conter o header `X-Request-Id`. Se a requisição traz esse header com 1 a 64 caracteres entre letras, dígitos, `.`, `_` e `-`, o valor MUST ser mantido. Nos demais casos, a aplicação MUST gerar um UUID. Todo registro emitido durante a requisição MUST conter o valor em `requestId`, sem misturar requisições simultâneas.

#### Scenario: Identificador gerado
- **WHEN** um cliente envia `GET /health/live` sem `X-Request-Id`
- **THEN** a resposta tem `X-Request-Id` com um UUID

#### Scenario: Identificador recebido
- **WHEN** um cliente envia uma requisição com `X-Request-Id: aula-01.teste_A`
- **THEN** a resposta tem `X-Request-Id: aula-01.teste_A`
- **AND** o registro da requisição tem `requestId` igual a `aula-01.teste_A`

#### Scenario: Identificador inválido
- **WHEN** um cliente envia `X-Request-Id` com 65 caracteres ou com espaços
- **THEN** a resposta tem um UUID em `X-Request-Id`
- **AND** nenhum registro contém o valor recebido

#### Scenario: Registros da mesma requisição
- **GIVEN** uma categoria ativa e um cliente autenticado
- **WHEN** o cliente cria um ticket com `POST /tickets`
- **THEN** o evento `ticket.created` e o registro da requisição têm o mesmo `requestId`, igual ao header da resposta

#### Scenario: Requisições simultâneas
- **WHEN** dois clientes criam tickets ao mesmo tempo
- **THEN** cada evento `ticket.created` tem o `requestId` e o `userId` de quem criou aquele ticket

### Requirement: Registro de cada requisição
Ao fim de cada requisição HTTP, a aplicação MUST emitir um registro com `method`, `route`, `status`, `durationMs` e `userAgent` (até 200 caracteres; ausente se não enviado). `route` MUST ser o template da rota, nunca a URL, ou `unmatched` quando a requisição não chega a uma rota. Requisições autenticadas MUST ter também `userId` e `role`. A regra vale para requisições recusadas antes da rota.

#### Scenario: Requisição autenticada
- **GIVEN** um cliente autenticado e um ticket dele
- **WHEN** ele envia `GET /tickets/<id do ticket>?x=segredo`
- **THEN** o registro tem `method` `GET`, `route` `/tickets/:id`, `status` `200`, `durationMs` numérico, `userId` do cliente e `role` `CUSTOMER`
- **AND** nenhum registro contém `segredo`

#### Scenario: Recusa por falta de token
- **WHEN** um cliente envia `GET /tickets` sem token
- **THEN** o registro tem `route` `/tickets` e `status` `401`, sem `userId`

#### Scenario: Recusa por papel
- **GIVEN** um cliente autenticado
- **WHEN** ele envia `GET /users`
- **THEN** o registro tem `status` `403` e o `userId` do cliente

#### Scenario: Rota inexistente
- **WHEN** um cliente envia `GET /nao-existe/123`
- **THEN** o registro tem `route` `unmatched` e `status` `404`
- **AND** nenhum registro contém `/nao-existe`

#### Scenario: JSON malformado
- **WHEN** um cliente envia `POST /auth/login` com um corpo que não é JSON válido
- **THEN** há um registro com `status` `400` e `route` `unmatched`

#### Scenario: Documentação
- **WHEN** um cliente envia `GET /docs-json`
- **THEN** há um registro com `route` `/docs-json` e `status` `200`

### Requirement: Requisição cancelada pelo cliente
Quando o cliente encerra a conexão antes de receber a resposta completa, a aplicação MUST emitir um único registro da requisição, de nível `warn`, com `aborted` igual a `true` e sem `status`. Requisições concluídas MUST NOT ter o campo `aborted`.

#### Scenario: Cliente desiste
- **GIVEN** uma requisição em andamento
- **WHEN** o cliente encerra a conexão antes da resposta
- **THEN** há exatamente um registro da requisição, de nível `warn`, com `aborted` `true` e sem `status`

### Requirement: Nível do registro de requisição
O registro da requisição MUST ter nível `error` para status `5xx`, `warn` para `4xx` e `info` nos demais casos. Requisições a `/health/live` e `/health/ready` com status `2xx` MUST ter nível `debug`, para não aparecerem no nível padrão.

#### Scenario: Sucesso
- **WHEN** uma requisição é respondida com `201`
- **THEN** o registro dela tem nível `info`

#### Scenario: Erro do cliente
- **WHEN** uma requisição é respondida com `422`
- **THEN** o registro dela tem nível `warn`

#### Scenario: Erro do servidor
- **WHEN** uma requisição é respondida com `500`
- **THEN** o registro dela tem nível `error`

#### Scenario: Sonda com sucesso
- **GIVEN** que `LOG_LEVEL` não está definida e o banco responde
- **WHEN** o balanceador envia `GET /health/live` e `GET /health/ready`
- **THEN** nenhum registro é emitido para essas requisições

#### Scenario: Sonda com falha
- **GIVEN** que o banco está indisponível
- **WHEN** o balanceador envia `GET /health/ready`
- **THEN** o registro tem `route` `/health/ready`, `status` `503` e nível `error`

### Requirement: Eventos em formato estável
Um fato de negócio ou de segurança MUST ser registrado com o campo `event`, um nome fixo separado por pontos, e `msg` igual a esse nome. O ator é o `userId` da requisição; em rotas sem autenticação, é o usuário identificado pela operação, se houver. Um evento de escrita MUST ser emitido só depois que ela foi efetivada. Uma escrita desfeita MUST NOT gerar evento de sucesso.

#### Scenario: Evento com ator
- **GIVEN** um administrador autenticado
- **WHEN** ele cria uma categoria
- **THEN** o evento `category.created` tem `event`, `msg` igual a `event` e `userId` do administrador

#### Scenario: Escrita desfeita
- **GIVEN** um ticket `WAITING_CUSTOMER` cujo status muda enquanto o cliente dono comenta
- **WHEN** a criação do comentário é desfeita e a resposta é `409`
- **THEN** não há evento `comment.created` nem `ticket.status_changed` com esse `requestId`

### Requirement: Eventos de login e logout
A aplicação MUST registrar `auth.login.succeeded` (`info`, com `userId` e `role`), `auth.login.failed` (`warn`, com `reason` igual a `unknown_account` ou `wrong_password`, e `userId` só se a conta existe) e `auth.logout` (`info`, só quando uma sessão foi de fato encerrada). A resposta HTTP da falha MUST continuar igual para os dois motivos.

#### Scenario: Login válido
- **WHEN** um usuário faz login com credenciais válidas
- **THEN** há um evento `auth.login.succeeded` com o `userId` e o `role` dele

#### Scenario: Senha errada
- **GIVEN** uma conta existente
- **WHEN** alguém tenta o login com a senha errada
- **THEN** há um evento `auth.login.failed` com `reason` `wrong_password` e o `userId` da conta

#### Scenario: Conta inexistente
- **WHEN** alguém tenta o login com um e-mail não cadastrado
- **THEN** há um evento `auth.login.failed` com `reason` `unknown_account`, sem `userId`
- **AND** nenhum registro contém o e-mail informado

#### Scenario: Logout sem efeito
- **GIVEN** um usuário autenticado
- **WHEN** ele faz logout com um refresh token que não é dele
- **THEN** a resposta tem status `204` e não há evento `auth.logout`

### Requirement: Eventos de renovação de sessão
A aplicação MUST registrar `auth.refresh.succeeded` (`info`, com `userId`), `auth.refresh.rejected` (`warn`, com `reason` igual a `unknown` ou `expired`) e `auth.refresh.reused` (`error`, com `userId` e `revokedCount`, o número de sessões revogadas). A resposta HTTP MUST continuar a mesma nos casos recusados.

#### Scenario: Renovação válida
- **WHEN** um usuário renova a sessão com um refresh token válido
- **THEN** há um evento `auth.refresh.succeeded` com o `userId` dele

#### Scenario: Token desconhecido
- **WHEN** alguém envia um refresh token que não existe
- **THEN** há um evento `auth.refresh.rejected` com `reason` `unknown` e sem `userId`

#### Scenario: Token expirado
- **WHEN** um usuário envia um refresh token expirado e não revogado
- **THEN** há um evento `auth.refresh.rejected` com `reason` `expired` e o `userId` dele

#### Scenario: Reutilização
- **GIVEN** um refresh token já trocado e a sessão nova ativa
- **WHEN** o refresh token antigo é enviado de novo
- **THEN** há um evento `auth.refresh.reused` de nível `error` com o `userId` dele e `revokedCount` igual a `1`

### Requirement: Eventos de usuários e categorias
A aplicação MUST registrar `user.created` (`info`, com `targetUserId` e `targetRole`), `user.role_changed` (`warn`, com `targetUserId`, `targetRole` e `revokedCount`), `category.created` e `category.updated` (`info`, com `categoryId` e `active`). Nomes e e-mails MUST NOT constar nesses eventos.

#### Scenario: Cadastro público
- **WHEN** um cliente se cadastra com `POST /users`
- **THEN** há um evento `user.created` com `targetUserId` do novo usuário, `targetRole` `CUSTOMER` e sem `userId`

#### Scenario: Cadastro de atendente
- **GIVEN** um administrador autenticado
- **WHEN** ele cadastra um atendente
- **THEN** o evento `user.created` tem `userId` do administrador e `targetRole` `SUPPORT`

#### Scenario: Papel alterado
- **GIVEN** um usuário com 2 sessões ativas
- **WHEN** um administrador altera o papel dele
- **THEN** há um evento `user.role_changed` de nível `warn` com o novo `targetRole` e `revokedCount` igual a `2`

#### Scenario: Categoria desativada
- **WHEN** um administrador desativa uma categoria
- **THEN** há um evento `category.updated` com `categoryId` e `active` igual a `false`

### Requirement: Eventos do ciclo do ticket
A aplicação MUST registrar `ticket.created` (com `ticketId`, `categoryId` e `priority`), `ticket.assigned` (com `ticketId` e os ids de atendente `from` e `to`) e `ticket.status_changed` (com `ticketId`, os status `from` e `to`, e `trigger` igual a `manual`, `assignment` ou `customer_comment`), todos `info`. Escrita recusada por alteração concorrente MUST gerar `ticket.write_conflict` (`warn`, com `ticketId` e `operation` igual a `assign`, `status` ou `comment`).

#### Scenario: Ticket criado
- **WHEN** um cliente cria um ticket
- **THEN** há um evento `ticket.created` com `ticketId`, `categoryId` e `priority` do ticket

#### Scenario: Atendente assume da fila
- **GIVEN** um ticket `OPEN` sem atendente
- **WHEN** um atendente o assume
- **THEN** há um evento `ticket.assigned` com `from` nulo e `to` igual ao id do atendente
- **AND** há um evento `ticket.status_changed` de `OPEN` para `IN_PROGRESS` com `trigger` `assignment`

#### Scenario: Reatribuição
- **GIVEN** um ticket `IN_PROGRESS` com atendente
- **WHEN** um administrador o atribui a outro atendente
- **THEN** há um evento `ticket.assigned` com os dois ids
- **AND** não há evento `ticket.status_changed` com esse `requestId`

#### Scenario: Mudança de status
- **WHEN** o atendente atribuído muda o status de `IN_PROGRESS` para `RESOLVED`
- **THEN** há um evento `ticket.status_changed` com esses status e `trigger` `manual`

#### Scenario: Disputa pelo mesmo ticket
- **GIVEN** um ticket alterado por outra requisição depois de lido
- **WHEN** a atribuição é recusada com `409`
- **THEN** há um evento `ticket.write_conflict` com `operation` `assign`
- **AND** não há evento `ticket.assigned` com esse `requestId`

### Requirement: Eventos de comentários
A aplicação MUST registrar `comment.created` (`info`, com `ticketId`, `commentId` e `isInternal`) para cada comentário efetivado. Quando o comentário retoma o ticket, MUST registrar também `ticket.status_changed` de `WAITING_CUSTOMER` para `IN_PROGRESS`, com `trigger` igual a `customer_comment`.

#### Scenario: Nota interna
- **WHEN** o atendente atribuído cria uma nota interna
- **THEN** há um evento `comment.created` com `isInternal` `true`
- **AND** nenhum registro contém o texto da nota

#### Scenario: Retomada pelo cliente
- **GIVEN** um ticket `WAITING_CUSTOMER`
- **WHEN** o cliente dono comenta
- **THEN** há um evento `comment.created` e um `ticket.status_changed` com `trigger` `customer_comment`, com o mesmo `requestId`

### Requirement: Eventos de disponibilidade do banco
Quando a readiness passa de disponível para indisponível, a instância MUST registrar `health.database.down` (`error`, com `code` da falha). Quando volta, MUST registrar `health.database.up` (`info`). Verificações seguidas com o mesmo resultado MUST NOT repetir o evento. O registro MUST NOT conter host, usuário, senha ou string de conexão do banco.

#### Scenario: Queda do banco
- **GIVEN** que o banco respondia e ficou indisponível
- **WHEN** `GET /health/ready` é chamada 3 vezes
- **THEN** há exatamente um evento `health.database.down`, de nível `error`, com `code`
- **AND** nenhum registro contém a string de conexão

#### Scenario: Volta do banco
- **GIVEN** que a instância registrou `health.database.down`
- **WHEN** o banco volta e `GET /health/ready` responde `200`
- **THEN** há exatamente um evento `health.database.up`

### Requirement: Registro de erros não tratados
Um erro não tratado MUST gerar um registro de nível `error` com `requestId` e um objeto `err` com `type`, `stack` e, quando houver, `code`. O registro de um erro do acesso a dados MUST NOT conter os argumentos da consulta, a mensagem original nem os metadados do erro. A resposta HTTP MUST continuar sem detalhes internos.

#### Scenario: Erro inesperado
- **WHEN** uma rota falha com um erro não previsto
- **THEN** a resposta tem status `500` sem detalhes do erro
- **AND** há um registro `error` com `err.type`, `err.stack` e o `requestId` da resposta

#### Scenario: Erro do acesso a dados com argumentos
- **WHEN** uma consulta falha com um erro cuja mensagem inclui o hash de senha enviado ao banco
- **THEN** o registro tem `err.type` e as posições do stack trace
- **AND** nenhum registro contém o hash

### Requirement: Dados proibidos nos logs
Nenhum registro MUST conter senha, hash de senha, access token, refresh token ou seu hash, headers `Authorization` e `Cookie`, corpo da requisição ou da resposta, query string, e-mail, nome, IP do cliente, título ou descrição de ticket, texto de comentário ou nome de categoria. A regra vale para qualquer `LOG_LEVEL` e para requisições com erro.

#### Scenario: Fluxo completo sem dados proibidos
- **GIVEN** que `LOG_LEVEL` é `trace`
- **WHEN** um cliente se cadastra, faz login, renova a sessão, cria um ticket, comenta e faz logout, usando valores únicos em cada campo
- **THEN** nenhum registro contém a senha, o e-mail, o nome, os tokens, o hash dos refresh tokens, o título, a descrição ou o texto do comentário

#### Scenario: Senha digitada no campo de e-mail
- **WHEN** alguém envia `POST /auth/login` com um valor secreto no campo `email`
- **THEN** nenhum registro contém esse valor

#### Scenario: Token inválido
- **WHEN** um cliente envia `GET /tickets` com `Authorization: Bearer valor-unico-123`
- **THEN** nenhum registro contém `valor-unico-123`
