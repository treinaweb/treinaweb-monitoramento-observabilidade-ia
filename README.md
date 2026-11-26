# Curso: IA Para Devs - Observabilidade e Monitoramento com IA

Esse repositório contem o código-fonte produzido durante as aulas do curso de Observabilidade e Monitoramento com IA da [TreinaWeb](https://www.treinaweb.com.br/).

- Coleção de endpoints para o Insomnia: [`endpoints-treinadesk-api.yaml`](endpoints-treinadesk-api.yaml) (importe em *Insomnia → Import*)

## Rodando localmente

Pré-requisitos:

- **Node.js 24.9 ou superior** (há um `.nvmrc`: `nvm use`).
- **PostgreSQL** rodando e um banco vazio (ex.: `treinadesk`).

```bash
npm install
cp .env.example .env          # ajuste DATABASE_URL, JWT_ACCESS_SECRET e o ADMIN
npx prisma migrate deploy     # cria as tabelas
npx prisma generate           # gera o client do Prisma em src/generated/prisma
npm run seed                  # ADMIN do .env + usuários, categorias e tickets de teste
npm run start:dev             # API em http://localhost:3000
```

- Documentação interativa (Swagger): http://localhost:3000/docs
- Contrato OpenAPI em JSON: http://localhost:3000/docs-json
- Guia para o frontend (sessão com cookies, refresh, erros, papéis, ciclo do ticket e usuários de teste): [`docs/integracao-frontend.md`](docs/integracao-frontend.md)

Usuários de teste (senha `senhaSegura123`): `ana@teste.com` (CUSTOMER), `bia@teste.com` (SUPPORT), `diego@teste.com` (ADMIN) — a lista completa está no guia.

Testes: `npm test` (unitários) e `npm run test:e2e` (e2e — **apagam os dados do banco do `.env`**; rode `npm run seed` depois).

## Ambiente de produção local (várias réplicas)

Simula produção na sua máquina: a mesma imagem da API roda em **3 réplicas** atrás do [Traefik](https://traefik.io/), com Postgres próprio e migrations aplicadas antes de as réplicas subirem. É a base para as aulas de observabilidade. A imagem não depende do Docker: tudo que é específico do ambiente fica no `docker-compose.yml`, e a aplicação só lê variáveis de ambiente.

Pré-requisito: Docker com o plugin Compose v2 (`docker compose version`). O Compose lê o `.env` da raiz e exige `JWT_ACCESS_SECRET` (veja o `.env.example`).

```bash
docker compose up -d --wait                   # build + postgres + migrate + 3 réplicas + Traefik + Prometheus + Loki + Alloy + Grafana
docker compose --profile seed run --rm seed   # opcional: ADMIN + usuários e dados de teste
```

| Endereço              | O que é                                                |
| --------------------- | ------------------------------------------------------ |
| http://localhost:8080 | API pelo balanceador (ex.: http://localhost:8080/docs) |
| http://localhost:8081 | Dashboard do Traefik (sem autenticação; só local)      |
| http://localhost:9090 | Prometheus (sem autenticação; só nesta máquina)        |
| http://localhost:3002 | Grafana: dashboards sem login (só nesta máquina)       |
| http://localhost:12345 | Alloy: grafo da coleta de logs (só nesta máquina)     |
| `localhost:5433`      | Postgres do ambiente (`treinadesk`/`treinadesk`)       |

As réplicas não publicam porta; o acesso é sempre pelo balanceador. Para ver o rodízio, chame várias vezes `curl localhost:8080/health/live`: o campo `instance` muda a cada resposta.

```bash
docker compose up -d --wait --scale api=5     # escala (ou API_REPLICAS=5 no .env)
docker stop treinadesk-api-2                  # derruba uma réplica; o Traefik tira ela do rodízio
docker compose up -d --wait                   # volta ao número configurado
docker compose logs -f api                    # logs de todas as réplicas
docker compose down                           # para tudo (mantém o banco)
docker compose down -v                        # para tudo e apaga o banco
```

- **Saúde**: `GET /health/live` (processo de pé, não consulta o banco) e `GET /health/ready` (banco respondendo; `503` se não). São usadas pelos healthchecks e pelo Traefik e ficam fora do Swagger.
- **Encerramento gracioso**: ao receber `SIGTERM` (`docker stop`, scale down), a réplica conclui as requisições em andamento e sai com código `0`.
- **Limites**: cada réplica tem `0.5` CPU e `512M` de memória (`deploy.resources` no `docker-compose.yml`), para a diferença ao escalar ficar visível. Cada réplica abre até 10 conexões no Postgres (`max_connections=100`), então dezenas de réplicas esgotam o banco.
- **Smoke test**: `scripts/smoke-producao-local.sh` verifica a imagem e o ambiente (rode depois de `docker compose down -v && docker compose up -d --wait`).

## Logs

A API escreve **uma linha JSON por registro no stdout**, em todos os ambientes, com `time` (UTC), `level`, `instance` (o mesmo valor de `GET /health/live`) e `msg`. O nível mínimo vem de `LOG_LEVEL` (`fatal`, `error`, `warn`, `info`, `debug` ou `trace`; padrão `info`).

```bash
npm run start:dev | npx pino-pretty                            # leitura no terminal
docker compose logs --no-log-prefix api | npx pino-pretty      # idem, todas as réplicas
```

- **Requisições**: uma linha por requisição (`context: "HTTP"`) com `method`, `route` (o template, nunca a URL; `unmatched` sem rota), `status`, `durationMs`, `userAgent` e, se autenticada, `userId` e `role`. `5xx` sai em `error`, `4xx` em `warn` e o restante em `info`; cancelada pelo cliente sai em `warn` com `aborted: true`. As sondas `/health/*` com sucesso só aparecem em `debug`.
- **Correlação**: toda resposta traz `X-Request-Id`, e todas as linhas da requisição têm o mesmo valor em `requestId`. Envie o header para usar o seu identificador.
- **Privacidade**: senha, tokens, e-mail, nome, IP, corpo, query string e textos de tickets e comentários nunca são registrados.

| Evento (`event`)                                   | Nível            | Campos                                                    |
| -------------------------------------------------- | ---------------- | --------------------------------------------------------- |
| `auth.login.succeeded` / `auth.login.failed`       | `info` / `warn`  | `userId`, `role` / `reason`, `userId` (se a conta existe) |
| `auth.refresh.succeeded` / `auth.refresh.rejected` | `info` / `warn`  | `userId` / `reason`, `userId` (se expirado)               |
| `auth.refresh.reused`                              | `error`          | `userId`, `revokedCount`                                  |
| `auth.logout`                                      | `info`           | `userId`                                                  |
| `user.created` / `user.role_changed`               | `info` / `warn`  | `targetUserId`, `targetRole` (e `revokedCount` na troca)  |
| `category.created` / `category.updated`            | `info`           | `categoryId`, `active`                                    |
| `ticket.created`                                   | `info`           | `ticketId`, `categoryId`, `priority`                      |
| `ticket.assigned`                                  | `info`           | `ticketId`, `from`, `to`                                  |
| `ticket.status_changed`                            | `info`           | `ticketId`, `from`, `to`, `trigger`                       |
| `ticket.write_conflict`                            | `warn`           | `ticketId`, `operation`                                   |
| `comment.created`                                  | `info`           | `ticketId`, `commentId`, `isInternal`                     |
| `health.database.down` / `health.database.up`      | `error` / `info` | `code` / —                                                |

`auth.refresh.reused` nem sempre é ataque: duas abas renovando ao mesmo tempo, ou um token já revogado por logout, também o geram. `revokedCount` diz quantas sessões ainda estavam ativas.

Consultas com o [jq](https://jqlang.org/). O `docker compose logs` junta stdout e stderr, e o Node escreve os próprios avisos, em texto, no stderr; por isso `-R` com `fromjson?`, que ignora o que não é JSON:

```bash
# erros 5xx
docker compose logs --no-log-prefix api | jq -Rc 'fromjson? | select(.context == "HTTP" and .status >= 500)'
# todas as linhas de uma requisição
docker compose logs --no-log-prefix api | jq -Rc 'fromjson? | select(.requestId == "COLE_O_ID")'
# reutilização de refresh token
docker compose logs --no-log-prefix api | jq -Rc 'fromjson? | select(.event == "auth.refresh.reused")'
# contagem por evento
docker compose logs --no-log-prefix api | jq -nR '[inputs | fromjson? | select(.event)] | group_by(.event) | map({(.[0].event): length}) | add'
```

Verificação no ambiente de produção local: `docker compose up -d --wait --build && scripts/verify-logs.sh` (não apaga dados; para uma réplica e a sobe de novo).

### Coleta (Loki e Alloy)

No ambiente de produção local, o [Alloy](https://grafana.com/docs/alloy/latest/) lê os logs das réplicas e os envia ao [Loki](https://grafana.com/docs/loki/latest/), que os guarda por 7 dias. Veja-os no dashboard **Logs** (http://localhost:3002/d/logs). Quem já tinha o ambiente no ar precisa de um `docker compose restart grafana prometheus` para carregar a fonte de dados e os alvos novos.

```
api x N --stdout--> Docker --docker.sock--> Alloy --> Loki <-- Grafana
```

- **O que é coletado**: só containers com o label `logs.collect=true`, hoje só a API. O log do Postgres traz o e-mail num cadastro duplicado (`DETAIL: Key (email)=...`) e o access log do Traefik, IP e URL; não os marque sem tratar isso.
- **A linha é guardada inteira**, com o horário do campo `time`. Labels (criam fluxos, só valores finitos): `service`, `instance`, `level`. Metadados (só busca): `requestId`, `userId`, `event`, `route`, `status`, `context`, `ticketId`.
- **Linhas "sem nível"** são texto fora do JSON, como um aviso do próprio Node no stderr: também são guardadas.
- **Réplica que cai ao subir** também aparece: o Alloy lê os containers já encerrados.
- **O que não se perde**: o que foi escrito com o Alloy parado ou recriado (ele guarda a posição no volume `alloydata`) e durante até 1 minuto de Loki fora. **O que se perde**: os logs de um container removido enquanto o Alloy estava parado. **O que pode repetir**: o Alloy guarda a posição pelo segundo, então, depois de reiniciar o Alloy ou uma réplica, as linhas do último segundo antes disso podem aparecer duas vezes.
- **Coletor parado** não dá erro: os logs só deixam de chegar. O alerta `TargetDown` avisa (jobs `alloy` e `loki` do Prometheus).
- **Números vêm das métricas**: com `LOG_LEVEL=warn` as linhas `info` somem do Loki, e os contadores continuam.
- **Só para uso local**: o Alloy roda como root e lê o `docker.sock`, como o Prometheus. O Loki não tem autenticação e, por isso, não publica porta: a consulta passa pelo Grafana, e o visitante não inclui nem apaga logs.
- **Verificação**: `docker compose up -d --wait --build && scripts/verify-loki.sh` (~4 min; não apaga volumes, mas para, escala e recria serviços).

Consultas em LogQL, para o _Explore_ (entre como `admin`):

```logql
# a requisição inteira, em todas as réplicas
{service="api"} | requestId="3fbdc607-bd02-47a3-97c7-cbb898761dc0"
# erros e falhas de uma réplica
{service="api", instance="5a34815795fd", level=~"error|fatal"}
# tudo o que aconteceu com um ticket
{service="api"} | ticketId="c8aba1ed-e87b-4214-a146-947478333e62"
# logins recusados por senha errada
{service="api"} | event="auth.login.failed" | json | reason="wrong_password"
# requisições com mais de 1 segundo
{service="api"} | context="HTTP" | json | durationMs > 1000
# linhas por segundo, por nível (agregue sempre: sem o sum, cada requestId vira uma série)
sum by (level) (rate({service="api"}[1m]))
```

## Métricas

Cada instância expõe as próprias métricas, no formato do [Prometheus](https://prometheus.io/), em `GET /metrics` numa **porta separada da API**, definida em `METRICS_PORT`. Sem a variável, nada é exposto; um valor inválido impede a API de subir.

```bash
METRICS_PORT=9464 npm run start:dev     # fora do Docker
curl -s localhost:9464/metrics
```

No ambiente de produção local as réplicas usam a `9464` só na rede interna: o Traefik não a encaminha e ela não é publicada no host. O Prometheus lê cada réplica a cada 5 s, descobre as novas ao escalar e guarda 7 dias no volume `prometheusdata`. A label `instance` é a mesma dos logs.

| Métrica                                                                | Labels                      | O que é                                            |
| ---------------------------------------------------------------------- | --------------------------- | -------------------------------------------------- |
| `http_request_duration_seconds`                                        | `method`, `route`, `status` | Histograma das requisições, sem as sondas de saúde |
| `http_requests_in_flight`                                              | —                           | Requisições em andamento (inclui as sondas)        |
| `treinadesk_db_pool_connections`                                       | `state` (`active`, `idle`)  | Conexões do pool                                   |
| `treinadesk_db_pool_waiting_requests` / `_max_connections`             | —                           | Operações à espera de conexão / limite do pool     |
| `treinadesk_database_up`                                               | —                           | Última verificação de prontidão (1 ou 0)           |
| `treinadesk_login_attempts_total`                                      | `result`                    | `succeeded`, `unknown_account`, `wrong_password`   |
| `treinadesk_refresh_attempts_total`                                    | `result`                    | `succeeded`, `unknown`, `expired`, `reused`        |
| `treinadesk_logouts_total`                                             | —                           | Logouts que revogaram uma sessão                   |
| `treinadesk_users_created_total` / `_user_role_changes_total`          | `role`                      | Usuários criados / trocas de papel                 |
| `treinadesk_category_writes_total`                                     | `operation`                 | Categorias criadas e alteradas                     |
| `treinadesk_tickets_created_total`                                     | `priority`                  | Tickets abertos                                    |
| `treinadesk_ticket_assignments_total`                                  | `kind`                      | `first` ou `reassignment`                          |
| `treinadesk_ticket_transitions_total`                                  | `from`, `to`, `trigger`     | Mudanças de status                                 |
| `treinadesk_ticket_write_conflicts_total`                              | `operation`                 | Disputas pelo mesmo ticket (`409`)                 |
| `treinadesk_comments_created_total`                                    | `visibility`                | `public` ou `internal`                             |
| `treinadesk_ticket_first_assignment_seconds` / `_ticket_close_seconds` | `priority`                  | Tempo até a primeira atribuição / até o fechamento |
| `process_*`, `nodejs_*`                                                | —                           | CPU, memória, event loop e coleta de lixo          |

`status="aborted"` é a requisição cancelada pelo cliente. Nenhuma label tem id, e-mail ou texto livre: cada combinação de labels é uma série, e valores sem limite derrubariam o Prometheus (além de vazar dados).

Consultas para a aba _Query_ do Prometheus. Cada réplica conta só o que ela atendeu, então **some** (`sum`) para ver a API; contadores zeram quando a réplica reinicia, e `rate`/`increase` já tratam isso:

```promql
# requisições por segundo, por rota
sum by (method, route) (rate(http_request_duration_seconds_count[1m]))
# p95 por rota (regra de gravação)
job_route:http_request_duration_seconds:p95_rate2m
# proporção de respostas 5xx (regra de gravação)
job:http_requests_5xx:ratio_rate2m
# distribuição do tráfego entre as réplicas
sum by (instance) (rate(http_request_duration_seconds_count[1m]))
# uso do pool do banco por réplica (0 a 1)
sum by (instance) (treinadesk_db_pool_connections{state="active"}) / sum by (instance) (treinadesk_db_pool_max_connections)
# tickets abertos por minuto, por prioridade
sum by (priority) (rate(treinadesk_tickets_created_total[5m])) * 60
# tempo mediano até a primeira atribuição
histogram_quantile(0.5, sum by (le) (rate(treinadesk_ticket_first_assignment_seconds_bucket[5m])))
# visto pelo balanceador: instâncias aptas a receber tráfego
traefik_service_server_up{service="api@docker"}
```

| Alerta                  | Severidade | Dispara quando                                                        |
| ----------------------- | ---------- | --------------------------------------------------------------------- |
| `ApiHighErrorRate`      | `critical` | mais de 1% de `5xx` por 2 min                                         |
| `ApiHighLatency`        | `warning`  | p95 acima de 500 ms por 2 min, sem login e cadastros                  |
| `ApiSlowAuthentication` | `warning`  | p95 de login e cadastros (argon2) acima de 3 s por 2 min              |
| `DatabasePoolExhausted` | `critical` | operações esperando conexão por 1 min                                 |
| `ApiReplicaMissing`     | `critical` | menos réplicas que o máximo dos últimos 15 min, por 30 s              |
| `ApiAbsent`             | `critical` | nenhuma réplica por 1 min                                             |
| `TargetDown`            | `critical` | alvo sem responder à coleta por 1 min                                 |
| `ApiInstanceNotReady`   | `critical` | réplica fora do rodízio do balanceador por 30 s                       |
| `RefreshTokenReused`    | `critical` | qualquer reutilização de refresh token em 5 min                       |
| `HighLoginFailureRate`  | `warning`  | mais de 30% dos logins recusados em 5 min, com ao menos 20 tentativas |

- Os alertas aparecem em http://localhost:9090/alerts e no Grafana; **nada é enviado** (não há Alertmanager).
- **Réplica morta some** da descoberta em vez de ficar com `up == 0`; por isso `ApiReplicaMissing` conta réplicas. **Reduzir de propósito** (`--scale`) também o dispara, por até 15 minutos.
- **Réplica viva sem banco** tem `up == 1`, mas sai do rodízio: no Traefik, a série dela vai a `0` e some em ~15 s. O `ApiInstanceNotReady` compara as duas contagens; `treinadesk_database_up` mostra qual é.
- **Com o simulador** (3 réplicas, medido na criação das regras): `steady` e `spike` não disparam erro, latência, pool nem réplica. O `ramp` dispara `ApiSlowAuthentication`; erros (até 1,9%), latência (p95 até 2,3 s) e pool (até 105 operações à espera) passam dos limites por menos tempo que o exigido e ficam *pending*. `HighLoginFailureRate` dispara nos três: o simulador reutiliza sessões, então há poucos logins legítimos perto das senhas erradas que ele injeta.
- **Regras** em `observability/prometheus/rules/`, com testes:

```bash
docker run --rm -v "$PWD/observability/prometheus:/p:ro" --entrypoint promtool \
  prom/prometheus:v3.16.0 test rules /p/tests/recording.test.yml /p/tests/alerts.test.yml
```

- **Só para uso local**: para descobrir as réplicas, o Prometheus roda como root e lê o `docker.sock`, o que equivale a controlar a máquina. Não leve essa configuração para produção. Mantenha um ambiente por vez: a descoberta enxerga os containers de todos os projetos Compose da máquina.
- **Verificação**: `docker compose up -d --wait --build && scripts/verify-metrics.sh` (não apaga volumes; escala, para e religa serviços).

## Dashboards

O [Grafana](https://grafana.com/docs/grafana/latest/) do ambiente de produção local, em http://localhost:3002, exibe as métricas do Prometheus e os logs do Loki. Abre direto na Visão geral, **sem login**. Para ver os painéis com vida, rode o [simulador de carga](#simulador-de-carga).

| Dashboard       | Pergunta                        | Mostra                                                                    |
| --------------- | ------------------------------- | ------------------------------------------------------------------------- |
| **Visão geral** | A API está bem agora?           | tráfego, 5xx, p95, réplicas no ar e aptas, alertas (também nos gráficos)  |
| **Instâncias**  | Qual réplica está mal, por quê? | tráfego, CPU, memória, event loop, GC e pool do banco, por réplica        |
| **Negócio**     | O que acontece no helpdesk?     | fluxo de tickets, tempos, conflitos, comentários, logins e sessões        |
| **Logs**        | Por que aconteceu?              | as linhas da API com filtros, volume por nível e eventos                  |

**Da métrica ao log**: _Erros nos logs_, na Visão geral, abre os erros do mesmo período; em Instâncias, clique numa série para abrir os logs daquela réplica; em Logs, expanda uma linha e use _Ver a requisição inteira_. Os três primeiros dashboards não dependem do Loki.

Todo painel tem uma descrição (o "i" ao lado do título). O que mais engana:

- **Logs não é contagem oficial**: os gráficos servem para achar o momento; os números são os das métricas. Filtro vazio não esconde nada; rota, evento e `requestId` filtram por trecho.
- **5xx e p95** usam as regras de gravação e os limites dos alertas, com janela de 2 minutos: painel e alerta mostram sempre o mesmo valor.
- **"sem tráfego" não é 0%**: sem requisições, não há proporção a calcular.
- **No ar x aptas**: uma réplica viva sem banco está no ar, mas fora do rodízio do balanceador.
- **Negócio é fluxo, não estoque**: "abertos no período" não é "em aberto agora" (isso é estado do banco, não métrica). Os valores são extrapolados e podem ter casas decimais, e os painéis de tempo ficam vazios com pouco uso.
- **Instância removida** continua na lista enquanto estiver no período, para você poder investigar a que caiu.
- **`HighLoginFailureRate`** dispara com o simulador: é esperado (veja [Métricas](#métricas)).

**Editar um dashboard**: o arquivo em `observability/grafana/dashboards/` é a fonte de verdade. A interface não salva por cima nem exclui, e o que for criado nela **some quando o container é recriado** (não há volume).

1. Entre como `admin` em http://localhost:3002/login. A senha é `GRAFANA_ADMIN_PASSWORD` do `.env` (padrão `troque-esta-senha`; uma mudança vale após `docker compose up -d grafana`). O admin também usa o _Explore_, para consultas livres.
2. _Edit_, mude o que quiser e, na seta ao lado de _Save_, escolha **_Save as copy_** com _Copy tags_ ligado. (O _Save_ comum é recusado e só oferece o formato V2; a exportação exige uma versão salva.)
3. Na cópia, _Export_ (barra lateral) → _Export as code_ → _Advanced options_ → _Model_: **_Classic_**. No JSON, devolva o `uid` e o `title` originais e apague o `id`; substitua o arquivo. Em segundos o Grafana mostra a versão nova, e a cópia pode ser excluída.
4. Rode a verificação e faça o commit.

```bash
scripts/verify-grafana.sh --static      # só os arquivos, em segundos
docker compose up -d --wait --build && scripts/verify-grafana.sh   # completa (~10 min)
```

A verificação completa usa o simulador, executa **toda** consulta dos painéis e reprova a que não devolve dados: é ela que percebe uma métrica renomeada. Ela não apaga volumes, mas para, escala e recria serviços (inclusive o Grafana: exporte antes o que criou na interface).

- **Alertas** são do Prometheus; o Grafana só os mostra (painel da Visão geral e _Alerting_).
- **Sem internet**: nada é baixado nem enviado; plugins, telemetria e verificação de versão estão desligados.
- **Só para uso local**: qualquer visitante lê tudo, inclusive os logs e as configurações do Prometheus e do Loki. A porta só atende nesta máquina; não leve o acesso anônimo para produção.

## Simulador de carga

Gera uso realista da API para alimentar métricas, logs e dashboards: **clientes** se cadastram, abrem tickets, respondem e fecham; uma **equipe de atendentes** disputa a fila, comenta (inclusive notas internas) e muda status; o **administrador** consulta usuários e tickets. Escrito para o [k6](https://grafana.com/docs/k6/) (`load/simulador.js`) e executado pela imagem `grafana/k6`, sem instalar nada.

Pré-requisito: o ambiente de produção local no ar e o ADMIN criado (o simulador cria os próprios atendentes e categorias a partir dele):

```bash
docker compose up -d --wait
docker compose --profile seed run --rm -e NODE_ENV=production seed   # só o ADMIN (ou sem -e: ADMIN + dados de teste)
```

```bash
docker compose --profile load run --rm -e PROFILE=smoke load    # 30s; falha se algo quebrar
docker compose --profile load run --rm load                     # steady por 10 min (DURATION=30m ...)
docker compose --profile load run --rm -e PROFILE=ramp load     # sobe até saturar (10 min)
docker compose --profile load run --rm -e PROFILE=spike load    # pico curto (5 min)
```

| Perfil            | Forma da carga                                        | Reprova a execução?                                   |
| ----------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| `smoke`           | ~1 visita de cliente/s, 2 atendentes, 30s             | Sim: 5xx, falha de conexão ou operação não exercitada |
| `steady` (padrão) | ~3 visitas/s, 3 atendentes, `DURATION` (padrão `10m`) | Não                                                   |
| `ramp`            | 1 → 60 visitas/s em 8 min, mantém 2 min               | Não                                                   |
| `spike`           | 2 visitas/s, salta para 30/s por 1 min, volta         | Não                                                   |

Variáveis (com `-e` no `docker compose run` ou no `.env`): `PROFILE`, `DURATION`, `ERROR_RATE` (fração de visitas com erro de cliente — 400, 401, 403, 404 e 422 —, padrão `0.05`), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SIM_PASSWORD` e `BASE_URL`.

- **Tráfego identificável**: `User-Agent: treinadesk-simulator/1.0`, usuários `sim-*@carga.local`, tickets e categorias com o prefixo `[sim]`. Os 409 que aparecem são reais: atendentes disputando o mesmo ticket entre réplicas.
- **Resumo**: ao final, requisições, taxa de respostas inesperadas, status e latência (média, p95, máximo) por operação; o JSON fica em `load/results/summary-<perfil>.json`. As métricas usam o template da rota (`GET /tickets/:id`), não a URL.
- **Clientes em modelo aberto**: as visitas chegam no ritmo do perfil mesmo com a API lenta — a saturação aparece como latência e `iterações descartadas`, em vez de se esconder.
- **CPU compartilhada**: o k6 roda na mesma máquina das réplicas; no `ramp`, parte da saturação pode vir dele. Para separar, rode o k6 em outra máquina contra `BASE_URL=http://<host>:8080`.
- **Fora do Compose**: `k6 run -e BASE_URL=http://localhost:8080 -e ADMIN_EMAIL=... -e ADMIN_PASSWORD=... load/simulador.js`.
- **Dados acumulam** a cada execução (a API não tem rotas de exclusão); `docker compose down -v` zera o ambiente.
- **Verificação**: `scripts/verify-simulador.sh` (recria o ambiente do zero e testa os cenários do simulador).
