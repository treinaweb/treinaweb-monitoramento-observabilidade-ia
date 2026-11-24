# Design

## Context

Motivação em `proposal.md`. Pontos do código que moldam a solução:

- `setupLogging` (middleware por `app.use`, antes do `setupOpenApi`) já resolve template de rota, cancelamento e as rotas recusadas antes dos controllers. As sondas são identificadas por `PROBE_ROUTES`.
- `logEvent` é uma função livre, chamada depois de cada escrita efetivada, com catálogo tipado (`EventFields`).
- `PrismaService` cria o adapter com `connectionString`, sem acesso ao pool. Fecha em `onApplicationShutdown`.
- O Traefik encaminha `PathPrefix(/)` inteiro para a porta 3000 das réplicas.
- `src/` não pode conhecer Docker, Compose ou Traefik; a Vercel carrega a mesma aplicação.
- Login e cadastro usam argon2: cerca de 1,6 s no `steady` e 18 a 22 s no `ramp`, contra 3 a 16 ms das demais rotas.

### Verificado em testes descartáveis

| Pergunta | Resultado |
|---|---|
| `@prometheus-io/client` 0.16.1 em ESM no Node 24 | imports nomeados funcionam; `inc(labels, 0)` cria a série em zero; label desconhecida lança erro |
| `PrismaPg` com `pg.Pool` externo | reconhecido (`instanceof`, uma só cópia do `pg`); só encerra o pool com `disposeExternalPool: true` |
| Prometheus v3.16.0 com o `docker.sock` | como `nobody` (padrão da imagem), falha; como `root`, funciona (socket `root:docker 660`) |
| `instance` a partir dos 12 primeiros caracteres do id do container | igual ao `os.hostname()` das réplicas |
| Réplica parada | some de `up` e de `traefik_service_server_up` em poucos segundos |
| Réplica viva com readiness `503` | `up = 1` e `traefik_service_server_up = 0`; com o healthcheck do Docker (o ambiente real), o Traefik remove o container após ~15 s e a série some (visto na implementação) |

## Goals / Non-Goals

**Goals:**
- Uma única fonte por fato: o mesmo `logEvent` alimenta log e contador.
- Métrica nova de evento cobrada pelo compilador.
- Nada de métricas no caminho da porta 3000 além de um middleware barato.

**Non-Goals:**
- Duração de consultas do Prisma: o `$metrics` foi removido na versão 7 e o evento `query` traz os argumentos. O pool responde à pergunta da saturação.
- Histogramas nativos: não encontramos suporte no README do cliente Node. Os limites são explícitos.
- Agregar métricas entre réplicas na aplicação: isso é do PromQL.

## Decisions

### D1. `@prometheus-io/client` 0.16.1, versão exata, um registro por processo

`src/metrics/registry.ts` cria um `Registry` próprio e é o único arquivo que importa a biblioteca, reexportando `Counter`, `Gauge` e `Histogram` já ligados a ele. É um singleton de módulo porque `logEvent` é função livre e uma instância do Node é um processo.

Alternativas: `prom-client` (descontinuado no npm); `@willsoto/nestjs-prometheus` (wrapper de DI que não ajuda uma função livre); OpenTelemetry (mais conceitos e pacotes, sem tracing que justifique agora).

`collectDefaultMetrics` é chamado uma vez, em `startRuntimeMetrics()`, só quando a porta é aberta. Assim os e2e, que criam várias apps, não acumulam observadores.

### D2. Porta separada, `METRICS_PORT`

`MetricsServer` (provider do `MetricsModule`) mantém um `node:http` com uma rota, `GET /metrics`; o resto é `404`. Um erro ao gerar a resposta vira `500` sem detalhes. O `main.ts` o abre, antes do `app.listen`, com `resolveMetricsPort(process.env.METRICS_PORT)`: vazia significa desligado e inválida lança, como em `log-level.ts`. Porta em uso rejeita a promessa e cai no mesmo caminho: `fatal` em JSON e saída 1.

O `main.ts` abre, e não um hook do módulo, para que os e2e com `AppModule` nunca abram a porta do `.env`.

Alternativa: `/metrics` na 3000. Seria pública pelo balanceador e cada leitura cairia em uma réplica diferente. Exigiria `@Public()`, exceção nos logs e no OpenAPI e um bloqueio no Traefik, e um erro nesse bloqueio a exporia. Na Vercel ficaria pública e sem sentido.

### D3. Encerramento

O Nest executa `onModuleDestroy`, drena o HTTP (`dispose`) e só então `onApplicationShutdown`. O `MetricsServer` fecha nesse último, com `close()` seguido de `closeAllConnections()`, porque o Prometheus mantém a conexão aberta e atrasaria a saída.

### D4. HTTP: middleware próprio, separado do de logs

`setupHttpMetrics(app)` é chamado logo após `setupLogging`, pelo mesmo motivo de ordem. Não reaproveita o callback do log: o nível de log não pode afetar a contagem. `routeTemplate` e `PROBE_ROUTES` vão para `src/common/http/route-template.ts`, usados pelos dois, para que log e métrica nunca divirjam.

- `http_request_duration_seconds{method,route,status}`. O `_count` já é o total; um contador à parte duplicaria.
- Limites: `0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30`. `0.5` é o limite do alerta geral e, para os 3 s do alerta de login, `2.5` e `5` enquadram a interpolação.
- `status` é texto; cancelada vira `aborted`.
- Sondas são descartadas no `close`, pela rota. O medidor `http_requests_in_flight` as inclui: no início da requisição a rota ainda não existe.

Volume estimado: ~20 operações x ~3 status x 16 séries, perto de 1.000 por réplica.

### D5. Domínio: `logEvent` chama `countEvent`

`src/metrics/domain-metrics.ts` define `COUNTERS: { [E in EventName]: (fields: EventFields[E]) => void }`. Evento novo sem entrada não compila; um evento que não deva ser contado recebe uma função vazia, de propósito. `logEvent` chama `countEvent(event, fields)` antes de escrever o log. O `import` de `EventFields` em `domain-metrics` é só de tipo, então não há ciclo em execução.

| Evento | Métrica | Labels |
|---|---|---|
| `auth.login.succeeded` / `failed` | `treinadesk_login_attempts_total` | `result` |
| `auth.refresh.succeeded` / `rejected` / `reused` | `treinadesk_refresh_attempts_total` | `result` |
| `auth.logout` | `treinadesk_logouts_total` | - |
| `user.created` | `treinadesk_users_created_total` | `role` |
| `user.role_changed` | `treinadesk_user_role_changes_total` | `role` |
| `category.created` / `updated` | `treinadesk_category_writes_total` | `operation` |
| `ticket.created` | `treinadesk_tickets_created_total` | `priority` |
| `ticket.assigned` | `treinadesk_ticket_assignments_total` | `kind` (`from === null` é `first`) |
| `ticket.status_changed` | `treinadesk_ticket_transitions_total` | `from`, `to`, `trigger` |
| `ticket.write_conflict` | `treinadesk_ticket_write_conflicts_total` | `operation` |
| `comment.created` | `treinadesk_comments_created_total` | `visibility` |
| `health.database.down` / `up` | `treinadesk_database_up` (medidor, inicia em 1) | - |

Iniciar em zero: cada contador recebe a lista de combinações na criação. As transições vêm de `TRANSITIONS`, exportada de `ticket-transitions.ts`, com `manual`, mais `OPEN -> IN_PROGRESS` (`assignment`) e `WAITING_CUSTOMER -> IN_PROGRESS` (`customer_comment`).

Um erro no contador não pode derrubar a operação, que já foi efetivada. `countEvent` captura e registra em `warn`, com contexto `Metrics`.

Alternativa: um único `treinadesk_events_total{event}`. É mais simples, mas perde prioridade, transição e motivo.

### D6. Tempos do ticket fora do `logEvent`

Os eventos não têm datas, e incluí-las mudaria o contrato dos logs. `observeFirstAssignment(ticket)` e `observeClose(ticket)` são chamadas no `TicketsService`, ao lado do evento, com `createdAt` e `priority`, que o `ticketSelect` já traz. Primeira atribuição só quando o status lido era `OPEN`; fechamento quando o status gravado é `CLOSED`. O fim do intervalo é a hora da observação, milissegundos depois da escrita. Como nos contadores, um erro na observação é capturado e registrado em `warn`. "Tempo até resolver" fica fora, porque `RESOLVED` pode ser reaberto.

Limites em segundos: 5, 15, 30, 60, 300, 900, 3600, 14400, 28800, 86400, 259200, 604800. Cobrem o simulador (segundos) e o uso real (dias).

### D7. Pool próprio no `PrismaService`

O construtor cria `new Pool({ connectionString })` e o passa a `PrismaPg(pool, { disposeExternalPool: true })`. `registerPool(pool)` acrescenta a fonte lida no `collect` dos medidores e devolve a função que a remove, chamada no encerramento: `active = totalCount - idleCount`, `waitingCount` e `options.max`. O `max` continua em 10, o padrão. Os medidores somam os pools registrados: um em produção, e só os vivos nos e2e.

### D8. Prometheus no Compose

`observability/prometheus/` contém `prometheus.yml`, `rules/recording.yml`, `rules/alerts.yml` e `tests/`. O serviço `prometheus` usa `prom/prometheus:v3.16.0`, `--storage.tsdb.retention.time=7d`, volume `prometheusdata` e porta `127.0.0.1:9090:9090`. Coleta e avaliação a cada 5 s.

- **Descoberta**: `docker_sd_configs`, filtrada pelo label `prometheus.scrape=true`, com `__address__` = IP do container + label `prometheus.port`, e `instance` = 12 primeiros caracteres do id. Os labels ficam no serviço `api`.
- **`user: root`**, com o socket em `:ro`. O `:ro` não limita a API do Docker: quem lê o socket controla o host. É aceito aqui porque o Traefik já o monta e o ambiente é só local; o comentário no arquivo diz para não copiar para produção.
- **Balanceador**: `--metrics.prometheus=true`, na entrada `traefik`, com `--metrics.prometheus.buckets` iguais aos da API.
- O `api` recebe `METRICS_PORT: "9464"`, sem `ports`. O serviço não depende do `prometheus`, nem o contrário.

Alternativa: descoberta por DNS, sem socket nem root. O `instance` seria `IP:porta`, sem ligação com os logs, e a coleta de logs futura precisará do socket de qualquer modo.

### D9. Regras

As rotas com argon2 são `POST /auth/login`, `POST /users` e `POST /users/staff`, agrupadas por `password_hash="true|false"` nas regras de gravação. A aplicação não expõe essa label.

Pontos que não são óbvios:
- Réplica a menos: `(count(up{job="api"} == 1) or vector(0)) < max_over_time(count(up{job="api"})[15m:15s])`. Não fixa 3, então vale com `--scale`. Com todas fora por mais de 15 min, o lado direito some, e por isso existe `ApiAbsent` (`absent(up{job="api"})`).
- Instância não pronta: `count(up == 1) > (count(traefik_service_server_up == 1) or vector(0))`. Procurar a série em `0` não serve: ela some antes dos 30 s. O alerta não identifica a instância; `treinadesk_database_up` e os logs sim.
- Erros: o numerador usa `or vector(0)`, e sem tráfego a divisão não devolve valor, portanto não alerta.
- Reutilização: `increase(...[5m]) > 0`, que só enxerga a primeira ocorrência graças ao início em zero (D5).
- `status="aborted"` não é erro nem entra no p95.
- Cada alerta tem teste em `promtool test rules`, executado pela imagem do Prometheus.

### D10. Verificação

`npm test` e e2e cobrem a aplicação. `scripts/verify-metrics.sh`, no padrão de `verify-logs.sh`, cobre o ambiente: alvos, escala, instância parada, banco parado, balanceador, porta fechada no host, retenção após recriar e `promtool`. Ele restaura o que parar e não apaga volumes.

## Risks / Trade-offs

- [Cliente 0.x pode quebrar entre versões] → versão exata e import isolado em um arquivo.
- [Pool próprio altera o fechamento do banco] → `disposeExternalPool`, cenário "Conexões com o banco encerradas" e `test/shutdown.e2e-spec.ts` sem alteração.
- [`docker.sock` como root] → só local, porta presa a `127.0.0.1`, aviso no Compose e no README.
- [Dois ambientes Compose na mesma máquina: o Prometheus vê as réplicas do outro, em rede inalcançável, como `up = 0`] → as portas publicadas já impedem os dois juntos; documentado.
- [Descoberta some com a réplica morta, então `TargetDown` não a vê] → `ApiReplicaMissing`. Reduzir de propósito alerta por até 15 min; documentado.
- [Reiniciar o Prometheus segundos depois de remover uma réplica deixa a série dela visível por 5 min, porque ele não grava o fim das séries ao parar; `TargetDown` pode disparar à toa e `ApiAbsent`, atrasar] → visto na implementação; some sozinho e o script espera antes de reiniciar.
- [`waiting` é amostrado a cada 5 s e perde picos curtos] → o alerta é para saturação sustentada.
- [Contadores zeram ao reiniciar] → `rate` e `increase` tratam; o README explica e mostra `sum` por réplica.
- [`http_requests_in_flight` inclui sondas] → registrado na ajuda da métrica.
- [Métricas em memória não servem à Vercel] → sem `METRICS_PORT` nada é exposto.
- [Limites dos alertas são estimativas] → conferidos com `steady`, `spike` e `ramp`; o resultado está na tarefa 9.5 e no README.

## Migration Plan

Sem migration de banco. `docker compose up -d --wait --build` recria `api` e `traefik` e sobe o `prometheus`. Para voltar, reverter os commits; o volume `prometheusdata` pode ser removido à parte.
