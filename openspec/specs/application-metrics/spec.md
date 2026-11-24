# application-metrics Specification

## Purpose

Define as métricas que cada instância da API expõe sobre requisições, processo, banco e domínio: onde são lidas, seus nomes e significados, e os dados que nunca podem aparecer nelas.

## Requirements

### Requirement: Exposição em porta própria
A instância SHALL expor `GET /metrics`, no formato de texto do Prometheus, na porta definida pela variável de ambiente `METRICS_PORT`, sem autenticação. Sem a variável, ou com ela vazia, nenhuma porta de métricas MUST ser aberta. Nessa porta, qualquer outro caminho MUST responder `404` e nenhuma rota da API MUST ser atendida. Na porta da API, `GET /metrics` MUST responder como rota inexistente.

#### Scenario: Leitura das métricas
- **GIVEN** uma instância iniciada com `METRICS_PORT=9464`
- **WHEN** um cliente envia `GET /metrics` para a porta `9464` sem token
- **THEN** a resposta tem status `200` e `Content-Type` começando com `text/plain`
- **AND** o corpo contém `http_request_duration_seconds`

#### Scenario: Métricas desligadas
- **GIVEN** que `METRICS_PORT` não está definida
- **WHEN** a instância é iniciada
- **THEN** ela atende a API e não abre porta de métricas

#### Scenario: Métricas fora da porta da API
- **GIVEN** uma instância iniciada com `METRICS_PORT=9464`
- **WHEN** um cliente envia `GET /metrics` para a porta da API
- **THEN** a resposta tem status `404`

#### Scenario: Rotas da API fora da porta de métricas
- **GIVEN** uma instância iniciada com `METRICS_PORT=9464`
- **WHEN** um cliente envia `GET /health/live` para a porta `9464`
- **THEN** a resposta tem status `404`

### Requirement: Porta de métricas inválida
Um valor de `METRICS_PORT` que não seja um inteiro de 1 a 65535, ou uma porta que não possa ser aberta, MUST impedir a inicialização: o processo MUST registrar a causa em uma linha JSON de nível `fatal` e terminar com código diferente de zero, sem atender requisições.

#### Scenario: Valor inválido
- **GIVEN** que `METRICS_PORT` é `abc`
- **WHEN** a instância é iniciada
- **THEN** o stdout contém uma linha JSON de nível `fatal` que cita `METRICS_PORT`
- **AND** o processo termina com código diferente de zero

#### Scenario: Porta em uso
- **GIVEN** que `METRICS_PORT` tem o mesmo valor de `PORT`
- **WHEN** a instância é iniciada
- **THEN** o processo termina com código diferente de zero, com a causa em uma linha JSON de nível `fatal`

### Requirement: Leitura sem efeito sobre a API
A leitura das métricas MUST NOT gerar registro de requisição nos logs, MUST NOT ser contada nas métricas de requisição e MUST NOT consultar o banco de dados. A rota MUST NOT constar no documento OpenAPI.

#### Scenario: Leitura não contada nem registrada
- **WHEN** um cliente lê `GET /metrics` duas vezes, sem outro tráfego
- **THEN** nenhuma linha de requisição é registrada
- **AND** a contagem de requisições é a mesma nas duas leituras

#### Scenario: Leitura com o banco indisponível
- **GIVEN** que o banco de dados está indisponível
- **WHEN** um cliente envia `GET /metrics`
- **THEN** a resposta tem status `200`

### Requirement: Métricas legíveis durante o encerramento
Durante o encerramento gracioso, a porta de métricas MUST continuar respondendo até que as requisições em andamento na API terminem. Depois disso ela MUST ser fechada e MUST NOT impedir o término do processo.

#### Scenario: Leitura com requisição em drenagem
- **GIVEN** uma instância com uma requisição em andamento que recebeu `SIGTERM`
- **WHEN** um cliente envia `GET /metrics` antes de a requisição terminar
- **THEN** a resposta tem status `200`
- **AND** depois que a requisição termina, a porta de métricas deixa de aceitar conexões

### Requirement: Duração das requisições
Cada requisição respondida MUST ser contada uma vez no histograma `http_request_duration_seconds`, com as labels `method`, `route` e `status`. `route` MUST ser o template da rota, o mesmo dos logs, ou `unmatched`. Requisições canceladas pelo cliente MUST ter `status="aborted"`. Os limites do histograma MUST ir de `0.005` a `30` segundos. A contagem MUST NOT depender do nível de log.

#### Scenario: Rota com id
- **WHEN** um cliente autenticado consulta dois tickets diferentes em `GET /tickets/:id`
- **THEN** a contagem com `method="GET"`, `route="/tickets/:id"` e `status="200"` aumenta em 2

#### Scenario: Recusa por falta de token
- **WHEN** um cliente envia `GET /tickets` sem token
- **THEN** a contagem com `route="/tickets"` e `status="401"` aumenta em 1

#### Scenario: Rota inexistente
- **WHEN** um cliente envia `GET /nao-existe/123`
- **THEN** a contagem com `route="unmatched"` e `status="404"` aumenta em 1
- **AND** `nao-existe` não aparece nas métricas

#### Scenario: JSON malformado
- **WHEN** um cliente envia `POST /auth/login` com um corpo que não é JSON válido
- **THEN** uma contagem com `status="400"` aumenta em 1

#### Scenario: Cliente desiste
- **WHEN** o cliente encerra a conexão antes da resposta de `POST /auth/login`
- **THEN** a contagem com `route="/auth/login"` e `status="aborted"` aumenta em 1

#### Scenario: Log restrito
- **GIVEN** que `LOG_LEVEL` é `error`
- **WHEN** uma requisição é respondida com `200`
- **THEN** ela é contada

### Requirement: Sondas fora da duração
Requisições a `/health/live` e `/health/ready` MUST NOT ser contadas em `http_request_duration_seconds`, seja qual for o status.

#### Scenario: Sonda não contada
- **WHEN** um cliente envia `GET /health/live` e `GET /health/ready`
- **THEN** nenhuma série de `http_request_duration_seconds` tem `route` começando com `/health`

### Requirement: Requisições em andamento
A instância MUST expor `http_requests_in_flight`, com o número de requisições da porta da API recebidas e ainda não concluídas. Requisições canceladas MUST deixar de ser contadas.

#### Scenario: Requisição lenta
- **GIVEN** que nenhuma requisição está em andamento
- **WHEN** um login fica em processamento
- **THEN** `http_requests_in_flight` é `1`
- **AND** volta a `0` depois da resposta

#### Scenario: Requisição cancelada
- **WHEN** o cliente cancela a única requisição em andamento
- **THEN** `http_requests_in_flight` volta a `0`

### Requirement: Processo e runtime
A instância MUST expor métricas do processo e do runtime, entre elas `process_cpu_seconds_total`, `process_resident_memory_bytes`, `process_start_time_seconds`, `nodejs_eventloop_lag_p99_seconds`, `nodejs_heap_size_used_bytes` e `nodejs_gc_duration_seconds`.

#### Scenario: Métricas do processo presentes
- **WHEN** um cliente lê `GET /metrics`
- **THEN** o corpo contém todas as métricas listadas no requisito

### Requirement: Pool de conexões
A instância MUST expor `treinadesk_db_pool_connections` com `state="active"` e `state="idle"`, `treinadesk_db_pool_waiting_requests` (operações à espera de conexão) e `treinadesk_db_pool_max_connections`, com os valores do momento da leitura.

#### Scenario: Pool esgotado
- **GIVEN** que todas as conexões do pool estão em uso
- **WHEN** outra operação pede uma conexão e as métricas são lidas
- **THEN** `treinadesk_db_pool_connections{state="active"}` é igual a `treinadesk_db_pool_max_connections`
- **AND** `treinadesk_db_pool_waiting_requests` é `1`

#### Scenario: Pool ocioso
- **GIVEN** que nenhuma operação está usando o banco
- **WHEN** as métricas são lidas
- **THEN** `state="active"` e `treinadesk_db_pool_waiting_requests` são `0`

### Requirement: Disponibilidade do banco
A instância MUST expor `treinadesk_database_up`: `1` se a última verificação de prontidão encontrou o banco respondendo, ou se ainda não houve verificação, e `0` se ela falhou.

#### Scenario: Queda e volta do banco
- **WHEN** `GET /health/ready` responde `503` e, depois, `200`
- **THEN** `treinadesk_database_up` passa a `0` e volta a `1`

### Requirement: Contadores de autenticação
A instância MUST contar logins em `treinadesk_login_attempts_total`, com `result` igual a `succeeded`, `unknown_account` ou `wrong_password`; renovações em `treinadesk_refresh_attempts_total`, com `result` igual a `succeeded`, `unknown`, `expired` ou `reused`; e logouts com efeito em `treinadesk_logouts_total`.

#### Scenario: Login válido e senha errada
- **WHEN** um usuário faz um login válido e outro com a senha errada
- **THEN** `result="succeeded"` e `result="wrong_password"` aumentam em 1 cada

#### Scenario: Reutilização de refresh token
- **WHEN** um refresh token já rotacionado é enviado de novo
- **THEN** `treinadesk_refresh_attempts_total{result="reused"}` aumenta em 1

### Requirement: Contadores de usuários e categorias
A instância MUST contar usuários criados em `treinadesk_users_created_total` (`role`), trocas de papel em `treinadesk_user_role_changes_total` (`role`, o novo papel) e escritas de categoria em `treinadesk_category_writes_total` (`operation` igual a `created` ou `updated`).

#### Scenario: Cadastro público
- **WHEN** um visitante se cadastra
- **THEN** `treinadesk_users_created_total{role="CUSTOMER"}` aumenta em 1

#### Scenario: Categoria alterada
- **WHEN** um administrador altera uma categoria
- **THEN** `treinadesk_category_writes_total{operation="updated"}` aumenta em 1

### Requirement: Contadores de tickets e comentários
A instância MUST contar `treinadesk_tickets_created_total` (`priority`), `treinadesk_ticket_assignments_total` (`kind` igual a `first` ou `reassignment`), `treinadesk_ticket_transitions_total` (`from`, `to`, `trigger`), `treinadesk_ticket_write_conflicts_total` (`operation`) e `treinadesk_comments_created_total` (`visibility` igual a `public` ou `internal`).

#### Scenario: Ticket criado e assumido
- **WHEN** um cliente abre um ticket `HIGH` e um atendente o assume
- **THEN** `treinadesk_tickets_created_total{priority="HIGH"}` e `treinadesk_ticket_assignments_total{kind="first"}` aumentam em 1
- **AND** `treinadesk_ticket_transitions_total{from="OPEN",to="IN_PROGRESS",trigger="assignment"}` aumenta em 1

#### Scenario: Reatribuição
- **WHEN** um administrador passa um ticket atribuído para outro atendente
- **THEN** `treinadesk_ticket_assignments_total{kind="reassignment"}` aumenta em 1

#### Scenario: Nota interna
- **WHEN** o atendente cria uma nota interna
- **THEN** `treinadesk_comments_created_total{visibility="internal"}` aumenta em 1

### Requirement: Contagem só de fatos efetivados
Cada contador de domínio MUST aumentar exatamente uma vez por fato efetivado, junto com o evento de log correspondente e depois da escrita. Uma escrita desfeita MUST NOT ser contada como sucesso. A contagem MUST NOT depender do nível de log.

#### Scenario: Escrita desfeita
- **GIVEN** que a retomada do ticket perde a disputa com outra requisição
- **WHEN** o cliente comenta e recebe `409`
- **THEN** `treinadesk_comments_created_total` não muda
- **AND** `treinadesk_ticket_write_conflicts_total{operation="comment"}` aumenta em 1

#### Scenario: Log restrito
- **GIVEN** que `LOG_LEVEL` é `error`
- **WHEN** um cliente abre um ticket
- **THEN** `treinadesk_tickets_created_total` aumenta em 1

### Requirement: Contadores iniciados em zero
Todo contador de domínio MUST aparecer com valor `0`, em todas as combinações possíveis de labels, desde a primeira leitura, para que a primeira ocorrência seja percebida como aumento. As transições MUST ter só as combinações permitidas pelas regras do ticket.

#### Scenario: Primeira leitura
- **GIVEN** uma instância recém-iniciada
- **WHEN** as métricas são lidas
- **THEN** `treinadesk_refresh_attempts_total{result="reused"}` está presente com valor `0`
- **AND** há uma série de `treinadesk_tickets_created_total` por prioridade, todas em `0`

### Requirement: Tempos do ticket
A instância MUST observar, por `priority`, o tempo desde a criação até a saída de `OPEN` por atribuição em `treinadesk_ticket_first_assignment_seconds` e o tempo até `CLOSED` em `treinadesk_ticket_close_seconds`. Reatribuições MUST NOT ser observadas. Um tempo negativo MUST ser registrado como `0`.

#### Scenario: Primeira atribuição
- **WHEN** um ticket `LOW` criado há 60 segundos é assumido
- **THEN** `treinadesk_ticket_first_assignment_seconds` com `priority="LOW"` recebe uma observação de aproximadamente 60 segundos

#### Scenario: Reatribuição não observada
- **WHEN** um ticket já atribuído é passado a outro atendente
- **THEN** `treinadesk_ticket_first_assignment_seconds` não recebe observação

#### Scenario: Fechamento
- **WHEN** um ticket é fechado, vindo de `RESOLVED` ou direto de `OPEN`
- **THEN** `treinadesk_ticket_close_seconds` recebe uma observação

### Requirement: Dados proibidos nas métricas
Nome, valor de label ou texto das métricas MUST NOT conter id de registro, e-mail, nome, senha, hash, token, IP, URL com ids, query string, identificador de requisição nem texto de tickets, comentários ou categorias.

#### Scenario: Fluxo completo sem dados proibidos
- **WHEN** um fluxo com cadastro, login, categoria, ticket, comentários, erros e fechamento é executado
- **THEN** o corpo de `GET /metrics` não contém nenhum dos valores usados no fluxo nem nenhum UUID

#### Scenario: Entradas arbitrárias não criam séries
- **WHEN** um cliente envia 50 requisições a caminhos inexistentes diferentes
- **THEN** o número de séries de `http_request_duration_seconds` cresce no máximo o de uma combinação de labels
