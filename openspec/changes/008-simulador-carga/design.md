# Design

## Context

A motivação está em `proposal.md` e os requisitos em `specs/load-simulation`. As decisões abaixo foram tomadas na exploração com o usuário: usar o k6, preparar os dados de forma autossuficiente com o ADMIN e usar o modelo aberto para os clientes.

Fatos do código que moldam o desenho:

- **Atribuição** (`TicketsService.assign`): o `SUPPORT` assume o ticket para si, sem corpo (`assigneeId` é proibido para ele), e só tickets `OPEN` sem atendente. A escrita é condicional. Por isso dois atendentes disputando o mesmo ticket produzem `409` (escrita concorrente) ou `404` (o ticket deixou de ser visível para o perdedor, porque a visibilidade de `SUPPORT` é "OPEN sem atendente ou atribuído a mim"). Os dois são esperados.
- **Transições** (`ticket-transitions.ts`): o atendente atribuído vai de `IN_PROGRESS` para `WAITING_CUSTOMER` ou `RESOLVED`, e de `WAITING_CUSTOMER` para `RESOLVED`. O dono vai de `RESOLVED` para `CLOSED` ou de volta para `IN_PROGRESS`, e de `OPEN` para `CLOSED`. Quando o cliente dono comenta num ticket `WAITING_CUSTOMER`, o ticket volta sozinho para `IN_PROGRESS`.
- **Validações** úteis para a injeção de erros:
  - `CreateTicketDto`: `title` 5–120, `description` 10–5000, `priority` enum, `categoryId` UUID.
  - `CreateUserDto`: senha 8–128.
  - Propriedades extras no corpo → `400`.
  - Categoria inativa → `422`.
  - `CUSTOMER` em `PATCH /tickets/:id/assign` → `403`.
- **Custo do login**: argon2id com `0.5` CPU por réplica. Logar a cada requisição mediria só o argon2.
- **Ambiente local**: o Traefik responde em `http://traefik` dentro da rede do Compose e em `http://localhost:8080` no host. O ADMIN só existe depois do seed. Com `NODE_ENV=production`, o seed cria apenas o ADMIN, o que serve para verificar o cenário "banco só com o administrador".
- **Restrições do k6** (confirmadas na documentação): os dados do `setup()` são só JSON e cada VU recebe uma cópia. Não há estado compartilhado entre VUs. Variáveis de módulo são por VU e persistem entre iterações. Cenários podem ter funções próprias (`exec`), tags e variáveis de ambiente.

## Goals / Non-Goals

**Goals:**
- Tráfego com forma realista: maioria de leituras, jornadas com estado, latências variadas, erros de cliente na proporção pedida e conflitos reais.
- Métricas do lado do cliente agrupadas pelo **template** da rota (`GET /tickets/:id`), não pela URL. Isso evita cardinalidade explosiva quando, na próxima change, elas forem para o Prometheus.
- Um perfil `smoke` que serve de teste automatizado do próprio simulador.

**Non-Goals:**
- Medir capacidade máxima ou fazer benchmark com metas de latência. Os perfis de carga não reprovam a API.
- Enviar métricas ao Prometheus. O k6 permite fazer isso depois sem mudar o script (`--out`), na change de observabilidade.
- Apagar dados sintéticos.

## Decisions

### D1. Estrutura em módulos ES do k6, em `load/`
```
load/
  simulador.js        options (perfil -> scenarios/thresholds), setup(),
                      funções exportadas por cenário, handleSummary()
  lib/config.js       leitura e validação das variáveis (falha cedo)
  lib/profiles.js     tabela dos perfis
  lib/api.js          cliente HTTP: base URL, User-Agent, tag name=<rota>,
                      expectedStatuses por chamada, contadores
  lib/session.js      login/refresh por VU (token em variável de módulo)
  lib/journeys/customer.js, support.js, admin.js
  lib/errors.js       catálogo de erros injetáveis
  lib/data.js         geradores de títulos, descrições e comentários [sim]
  results/            resumo JSON (gitignored)
```
**Alternativa:** um arquivo único. Seria mais fácil de copiar, mas difícil de ler numa aula. Os módulos deixam cada jornada legível sozinha.

### D2. Perfis → cenários
`PROFILE` escolhe a forma da carga. Os três cenários existem em todos os perfis, e a carga escala por perfil. Os números abaixo são o ponto de partida, a calibrar na implementação para que o `steady` não sature 3 réplicas e o `ramp` sature.

| Perfil | customers (`ramping-arrival-rate`, iterações/s) | support (`constant-vus`) | admin (`constant-arrival-rate`) | Duração |
|---|---|---|---|---|
| `smoke` | 1/s | 2 VUs | 1 a cada 5s | 30s |
| `steady` | 3/s | 3 VUs | 1 a cada 10s | `DURATION` (padrão `10m`) |
| `ramp` | 1 → 60/s em 8m, mantém 2m (`maxVUs` 120) | 5 VUs | 1 a cada 10s | 10m |
| `spike` | 2/s, salta para 30/s por 1m, volta a 2/s | 3 VUs | 1 a cada 10s | 5m |

**Calibração (tarefa 4.4, 3 réplicas com 0.5 CPU, k6 na mesma máquina):**
- `steady` por 5 min: 3.675 requisições, p95 de 3 a 16 ms nas operações comuns (1,6 s em cadastro e login), nenhum 5xx, nenhuma iteração descartada.
- `ramp` com alvo de 25/s: não saturou (p95 abaixo de 15 ms).
- Exploração a 200/s: colapso. O k6 abria usuários virtuais novos, cada um com cadastro e login (dois argon2), e a carga virou uma avalanche: 1.858 respostas 500, 1.194 timeouts, e as réplicas seguiram ~10 min no teto de CPU depois do fim, processando requisições abandonadas.
- Valor final: 1 → 60/s com `maxVUs` 120. O teto de VUs transforma a saturação em `dropped_iterations` (878) e latência alta (p95 de 20–60 ms nas operações comuns, 18–22 s em cadastro e login), em vez de uma avalanche. Houve 143 respostas 500 (abaixo).
- O CPU amostrado mostra que as leituras custam pouco (10–25%). As rajadas de argon2 dos cadastros levam as réplicas ao teto e contaminam a latência das outras rotas.

**Achado fora do escopo:** sob saturação, a API responde `500` com `P2028` do Prisma (`Unable to start a transaction in the given time`: a transação não obtém conexão do pool dentro do `maxWait` padrão de 2s). O status adequado seria `503`. Fica registrado para uma change futura e como caso a mostrar nos dashboards de observabilidade.

Os clientes usam o **modelo aberto**: com a API lenta, as iterações continuam chegando e a saturação aparece nos dashboards. No modelo fechado ela se esconderia (*coordinated omission*). `preAllocatedVUs`/`maxVUs` ficam dimensionados por perfil. Iterações descartadas por falta de VU aparecem como `dropped_iterations` no resumo, o que também é um sinal útil.

**Alternativa:** um cenário por perfil com uma única função. Foi descartada porque mistura papéis e perde a "equipe fixa" de atendentes.

### D3. Preparação no `setup()`
1. Valida a configuração (`lib/config.js`). Se for inválida, lança um erro no init, e o k6 sai com código ≠ 0 antes de qualquer requisição.
2. `POST /auth/login` do ADMIN. Se falhar, `exec.test.abort()` (código ≠ 0), sem criar nada.
3. Atendentes `sim-atendente-{1..N}@carga.local` (N = máximo de VUs de support entre os perfis, 5), com senha `SIM_PASSWORD` (padrão fixo de ambiente local). Para cada um: `POST /users/staff` com papel `SUPPORT`. `201` ou `409` (já existe) são aceitos.
4. Categorias: `GET /categories` como ADMIN (vê todas). Cria as que faltam: `[sim] Acesso`, `[sim] Financeiro` e `[sim] Técnico`, além de `[sim] Legado`, que é desativada com `PATCH`.
5. Devolve `{ runId, categories: {ativas: [...], inativa}, supportEmails }`. O `runId` (timestamp) entra nos e-mails dos clientes para não colidir entre execuções.

O `setup()` não faz login dos atendentes nem dos clientes. Cada VU faz o seu (D5).

### D4. Jornadas
**Clientes** (uma iteração = uma visita, com pausas curtas entre passos). Cada VU de cliente se cadastra **uma vez** na primeira iteração (`sim-cliente-{runId}-{vu}@carga.local`) e reusa a conta. Os VUs de chegada por taxa são reaproveitados, então a população de clientes é limitada pelo pool de VUs. A ação da visita é sorteada com pesos:

| Peso | Visita |
|---|---|
| 35% | navegar: `GET /tickets` (às vezes filtrando por status e paginando), `GET /tickets/:id` de um ticket próprio e `GET /tickets/:id/comments` |
| 30% | abrir ticket: `GET /categories` e `POST /tickets` (prioridade sorteada, categoria ativa) |
| 20% | responder: busca os próprios tickets `WAITING_CUSTOMER` e comenta (a API retoma o ticket). Sem nenhum, só navega |
| 15% | concluir: num ticket próprio `RESOLVED`, fecha (80%) ou reabre (20%). Num ticket `OPEN` antigo, às vezes fecha |

**Atendentes** (`constant-vus`, laço com pausa de 1–3s): primeiro trabalham um ticket próprio em `IN_PROGRESS`, se houver. Comentam (30% em nota interna) e mudam o status para `WAITING_CUSTOMER` (40%) ou `RESOLVED` (60%). Senão, pegam um ticket aleatório da **primeira página** de `GET /tickets?status=OPEN` e chamam `PATCH /tickets/:id/assign`. Sortear da mesma página faz atendentes colidirem às vezes. `409`/`404` na atribuição são esperados e a jornada segue.

**Administrador**: `GET /users` (página sorteada), `GET /categories` e `GET /tickets`.

### D5. Sessão por VU (`lib/session.js`)
Os tokens ficam em variáveis de módulo (por VU). O access token tem o `exp` lido do payload do JWT (base64url, sem verificar a assinatura). Faltando menos de 60s para expirar, a sessão chama `POST /auth/refresh` e guarda o novo par. Se o refresh falhar, faz um novo login. Um `401` inesperado numa requisição autenticada provoca um único relogin e uma nova tentativa. Logout fica fora do fluxo normal, porque perderia a sessão a cada visita.

### D6. Cliente HTTP e contabilidade (`lib/api.js`)
- Toda chamada passa `User-Agent: treinadesk-simulator/1.0`, `tags: { name: 'PATCH /tickets/:id/status' }` (o template) e `responseCallback: http.expectedStatuses(...)` com os status aceitáveis daquela chamada. Assim o `http_req_failed` conta só o que é inesperado.
- `Counter` próprios:
  - `sim_server_errors`: respostas `5xx` e falhas de conexão (status `0`).
  - `sim_injected_errors`: erros injetados, com tag `kind`.
  - `sim_status`: contagem por `status`.
  - `sim_logins`: logins de sessão, sem contar os injetados.
- Thresholds do `smoke` (o k6 sai com código ≠ 0 se algum falhar):
  - `sim_server_errors: count<1`;
  - `http_req_failed: rate<0.01`;
  - `http_reqs{name:<operação>}: count>0`, para cada operação obrigatória do spec.
- Nos outros perfis, nenhum threshold reprova. Thresholds sempre verdadeiros (`count>=0`) são declarados nas submétricas por `name` e `status`, só para que elas apareçam no resumo JSON.
- `handleSummary` imprime o resumo de texto padrão e grava `load/results/summary-<PROFILE>.json`, que o script de verificação lê.

### D7. Erros injetados (`lib/errors.js`)
A injeção é **determinística**, não sorteada. Com `step = round(1 / ERROR_RATE)`, as iterações de cliente cujo índice global (`exec.scenario.iterationInTest`) é múltiplo de `step` fazem, **antes** da visita normal, o erro de índice `(iterationInTest / step) % 6` do catálogo. Assim a proporção é exata e qualquer execução com ao menos `6 × step` iterações cobre todos os tipos. Com sorteio aleatório, um `smoke` curto poderia não exercitar algum tipo e o teste ficaria instável.

Os tipos que exigem um ticket próprio (`forbidden_role`, `invalid_transition`) abrem um antes, se o cliente ainda não tiver. Cada tipo declara o status esperado em `expectedStatuses`, portanto não conta como falha:

| Tipo | Requisição | Status |
|---|---|---|
| `bad_password` | `POST /auth/login` com senha errada do próprio e-mail | 401 |
| `invalid_body` | `POST /tickets` com `title` curto e propriedade extra | 400 |
| `forbidden_role` | `PATCH /tickets/:id/assign` como cliente | 403 |
| `not_found` | `GET /tickets/<uuid aleatório>` | 404 |
| `inactive_category` | `POST /tickets` com `[sim] Legado` | 422 |
| `invalid_transition` | `PATCH /tickets/:id/status` `RESOLVED` como cliente dono de ticket `OPEN` | 422 |

Com `ERROR_RATE=0` nada disso roda, o que garante o cenário "zero 400/401/403".

### D8. Execução
No `docker-compose.yml`:
- serviço `load`, profile `load`, imagem `grafana/k6:<versão fixa>` (a versão estável atual, conferida na implementação);
- `command: run /load/simulador.js`, com `./load` montado como `/load` (escrita só em `results/`);
- `depends_on: traefik`;
- `environment` com `BASE_URL=http://traefik`, `PROFILE=${PROFILE:-steady}`, `DURATION`, `ERROR_RATE`, `ADMIN_EMAIL`/`ADMIN_PASSWORD` (os mesmos padrões do serviço `seed`) e `SIM_PASSWORD`.

Uso: `docker compose --profile load run --rm -e PROFILE=ramp load`. Fora do Compose: `k6 run -e BASE_URL=http://localhost:8080 load/simulador.js`. O script não sabe que roda no Docker, mantendo a regra de portabilidade da change 007.

**Alternativa:** um serviço sempre ligado no `up`. Foi descartada: carga tem que ser intencional, e o perfil `ramp` derruba a latência de propósito.

### D9. Verificação (`scripts/verify-simulador.sh`)
O simulador não tem testes Jest: ele é testado executando-o. O script bash assume o ambiente no ar e, com `docker compose ... exec -T postgres psql`, compara contagens antes e depois. Ele cobre os cenários do spec:
- configuração inválida → código ≠ 0;
- banco só com o ADMIN (`down -v`, `up --wait`, seed com `NODE_ENV=production`) → `smoke` com código 0 e atendentes e categorias `[sim]` criados;
- reexecução → contagens do simulador iguais;
- dados novos todos com o padrão `sim-`/`[sim]`;
- ticket `[sim]` com atendente e status ≠ `OPEN`;
- resumo JSON com `count>0` por operação;
- `ERROR_RATE=0` → zero 400/401/403;
- `ERROR_RATE=0.5` → 400/401/403/404/422 presentes;
- logins de sessão ≤ usuários + 1 e menores que as requisições autenticadas;
- API parada (`docker compose stop api`) → `smoke` com código ≠ 0;
- senha do ADMIN errada → código ≠ 0 e nenhum dado novo.

## Risks / Trade-offs

- **O gerador compete por CPU com as réplicas** na mesma máquina → no `ramp`, parte da saturação pode vir do próprio k6. Mitigação: o k6 é leve (Go); o README avisa e mostra como rodá-lo fora do Compose ou com limite de CPU.
- **Calibração dos perfis depende da máquina** → os números do D2 são o ponto de partida. A implementação calibra para que, neste ambiente, `steady` fique estável e `ramp` sature, e o README ensina a ajustar.
- **Dados acumulam** → listagens ficam mais lentas em execuções longas. É um sinal aceito (tendência de latência), e o README indica `down -v`.
- **Clientes limitados ao pool de VUs** → menos usuários distintos do que iterações. É aceito, e `maxVUs` alto no `ramp`/`spike` aumenta a população.
- **Contagens de status são do lado do cliente** → podem divergir das métricas da API (timeouts, conexões abortadas). Na próxima change essa divergência vira assunto de aula, não um bug.
- **Thresholds `count>=0` para expor submétricas** é um truque do k6. Fica comentado no código.

## Migration Plan

Não há migração: os arquivos são aditivos e o serviço só sobe com `--profile load`. Rollback: reverter o commit.
