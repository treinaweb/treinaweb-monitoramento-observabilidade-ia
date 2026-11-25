# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Projeto

TreinaDesk: API REST de helpdesk (tickets de suporte) em **NestJS 12 + Prisma 7 + PostgreSQL**, TypeScript 6. O projeto está no início (scaffold do Nest + integração com Prisma); o escopo funcional está definido em `openspec/docs/prd.md`, que é a fonte de verdade para regras de negócio.

## Comandos

```bash
npm run start:dev        # servidor em watch (porta via PORT, padrão 3000)
npm run build            # nest build -> dist/ (apaga dist antes)
npm run lint             # oxlint src/ test/  (não é ESLint)
npm run format           # prettier (singleQuote, trailingComma: all)

npm test                                   # testes unitários (*.spec.ts)
npm test -- src/app.controller.spec.ts     # um arquivo
npm test -- -t "nome do teste"             # um teste pelo nome
npm run test:e2e                           # e2e (test/*.e2e-spec.ts, config em test/jest-e2e.json)

npx prisma generate                   # regenera o client em src/generated/prisma
npx prisma migrate dev --name <nome>  # cria/aplica migration em prisma/migrations
npm run seed                          # ADMIN inicial (ADMIN_EMAIL/ADMIN_PASSWORD) + dados de teste; idempotente
```

- **Node >= 24.9 obrigatório** (há `.nvmrc`/`engines`). O NestJS 12 é ESM-only e o Jest só carrega ESM via `require` com `--experimental-vm-modules` no Node 24.9+; por isso os scripts de teste chamam `node --experimental-vm-modules node_modules/jest/bin/jest.js`. Não use `npx jest` direto.
- **O pacote é ESM (`"type": "module"`)**: imports relativos precisam da extensão `.js` (`'./app.module.js'`, `'./dto/index.js'`). É isso que permite rodar na Vercel, cujo runtime não carrega o NestJS 12 (ESM-only) via `require`. Os testes continuam em CommonJS: o ts-jest compila com `module: commonjs` e os configs do Jest mapeiam imports relativos `*.js` para o `.ts`.
- **Os e2e rodam contra o banco de `DATABASE_URL` (carregado do `.env` via `setupFiles`) e apagam as tabelas `tickets`, `categories` e `users` (e, em cascata, `refresh_tokens` e `comments`)** — aponte para um banco de desenvolvimento/teste.
- Após `prisma migrate dev`, rode `npx prisma generate`: no Prisma 7 o migrate não regenera o client.

## Arquitetura e particularidades

- **Prisma 7 com driver adapter**: o client é gerado pelo provider `prisma-client` em `src/generated/prisma` (ignorado pelo git — rode `npx prisma generate` após clonar ou alterar o schema). Importe de `../generated/prisma/client`, não de `@prisma/client`.
- A configuração do CLI do Prisma fica em `prisma7.config.ts` (schema, pasta de migrations e `DATABASE_URL`); o `datasource` do `schema.prisma` não tem `url`.
- `PrismaService` (`src/prisma/`) estende o `PrismaClient` usando `@prisma/adapter-pg` com `process.env.DATABASE_URL`. `PrismaModule` é `@Global()` e importado só no `AppModule`; módulos de feature injetam `PrismaService` sem importá-lo.
- **Encerramento gracioso**: `main.ts` chama `app.enableShutdownHooks()`. No `app.close()`, `onModuleDestroy` roda **antes** de o servidor HTTP drenar as requisições em andamento; por isso conexões de longa duração (pool do Prisma e as que vierem) fecham em `onApplicationShutdown`, nunca em `onModuleDestroy`. O Prisma reconecta sozinho após `$disconnect()`, então fechar cedo não dá erro: deixa um pool reaberto que nunca fecha. Coberto por `test/shutdown.e2e-spec.ts`.
- **Saúde** (`src/health/`): `GET /health/live` (sem banco, devolve `instance` = `os.hostname()`) e `GET /health/ready` (`SELECT 1` com timeout de 2s; `503` com corpo fixo, sem o erro do banco). O controller é `@Public()` e `@ApiExcludeController()`: fora do OpenAPI e sem `@ApiAuth`.
- **Logs** (`src/logging/`): JSON em uma linha, só no stdout, em todos os ambientes; nível em `LOG_LEVEL` (inválida = não sobe). O `pino` só é importado em `create-logger.ts`; services usam `new Logger(X.name)` do NestJS, nunca `console`. `setupLogging(app, logger)` roda logo após o `create` e **antes** do `setupOpenApi` (middleware de módulo não vê JSON malformado nem `/docs`). O `mixin` devolve sempre um objeto novo: o pino o altera. Não troque `import 'dotenv/config'` por `dotenv.config()`, que imprime texto no stdout.
- **Eventos de log**: fato de negócio ou segurança só por `logEvent` (`src/logging/events.ts`), emitido **depois** da escrita efetivada (fora do callback da transação). Evento ou campo novo entra em `EventFields`, `EVENT_LEVELS` e `EVENT_FIELDS`. O ator (`userId`) vem do contexto da requisição. Nunca logue senha, hash, token, e-mail, nome, IP, corpo, query string, título, descrição, texto de comentário ou nome de categoria; `test/logging-privacy.e2e-spec.ts` cobre o fluxo completo — inclua nele campos de texto novos. Erros passam por `serializeError`: os do Prisma perdem a mensagem, que traz os argumentos da consulta (o `errorFormat: 'minimal'` não basta). Testes de log usam `test/support/log-capture.ts`; ambiente real: `scripts/verify-logs.sh`.
- **Métricas** (`src/metrics/`): formato do Prometheus em `GET /metrics`, numa porta própria (`METRICS_PORT`; ausente = desligada, inválida = não sobe), aberta só pelo `main.ts` (nunca por um hook do Nest: os e2e a abririam). `@prometheus-io/client` (versão exata) só é importado em `registry.ts`; crie métricas por `createCounter`/`createGauge`/`createHistogram`. `setupHttpMetrics(app)` roda logo após o `setupLogging`, separado dele: a contagem não depende do `LOG_LEVEL`. Template de rota e sondas ficam em `src/common/http/route-template.ts`, usados por logs e métricas.
- **Métricas de domínio**: `logEvent` também conta o evento (`COUNTERS` em `domain-metrics.ts`; evento novo sem entrada não compila). Contadores declaram todas as combinações de labels e nascem em zero. Labels só com valores finitos: nunca id, e-mail, texto ou nome de categoria; `test/metrics-privacy.e2e-spec.ts` cobre o fluxo. Um erro de métrica nunca pode virar erro da requisição (`safely`). Estado do banco (ex.: tickets abertos) não é métrica de processo: as réplicas o repetiriam. Nos testes o registro é do processo: compare duas leituras (`Snapshot.since`, em `test/support/metrics.ts`).
- **Pool do banco**: o `PrismaService` cria o `pg.Pool` e o passa ao adapter com `disposeExternalPool: true`; sem isso o `$disconnect()` não o fecha.
- **Prometheus** (`observability/prometheus/`, serviço `prometheus` do Compose): descobre as réplicas pelo Docker (labels `prometheus.*` do serviço `api`), com `instance` igual ao dos logs. Alerta ou regra nova exige teste em `tests/*.test.yml` (um caso que dispara e um que não). Ambiente real: `scripts/verify-metrics.sh`.
- **Dashboards** (`observability/grafana/`, serviço `grafana` do Compose, porta `3002`): os JSONs (modelo clássico, `uid` = nome do arquivo, sem `id`, descrição em todo painel) são a fonte de verdade; a interface não salva por cima e não há volume. Todo painel usa o datasource `uid: prometheus`. 5xx e p95 só pelas regras de gravação, com o limite do alerta; número (`stat`) só com consulta instantânea; `or vector(0)` só nas contagens de réplicas no ar e aptas (nas demais esconderia uma métrica renomeada). Ao renomear métrica, mudar painel ou limite de alerta, rode `scripts/verify-grafana.sh` (`--static` só valida os arquivos; a lógica está em `scripts/check-dashboards.mjs`). Alertas ficam no Prometheus, nunca no Grafana.
- **Portabilidade**: nada em `src/` pode depender de Docker, Compose ou Traefik. A aplicação só lê variáveis de ambiente, escreve no stdout e expõe rotas HTTP; descoberta de instâncias, balanceamento e coleta ficam nos arquivos de infra (`Dockerfile`, `docker-compose.yml`).
- **Simulador de carga** (`load/`, k6, serviço `load` do Compose no profile `load`): gera tráfego realista para métricas e logs. Prepara-se sozinho com o ADMIN (atendentes `sim-atendente-*@carga.local`, categorias `[sim]`); todo dado criado por ele é `sim-*@carga.local` ou `[sim]`. Toda requisição passa por `call()`/`authed()` de `load/lib/api.js`/`session.js` com a tag `name` no formato **template** (`GET /tickets/:id`), nunca a URL com id. Rota nova da API que deva receber carga entra numa jornada de `load/lib/journeys/` e na lista `OPERATIONS`. Verificação: `scripts/verify-simulador.sh` (recria o ambiente com `down -v`). O k6 não é Node: sem npm nem imports de `src/`.
- Os testes rodam em CommonJS, mas o client do Prisma gerado num pacote ESM usa `import.meta.url`; `test/ts-jest-cjs-transformer.cjs` envolve o ts-jest e troca a expressão. Os dois configs do Jest usam esse transformer, não o `ts-jest` direto.
- Validação global: `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) registrado como `APP_PIPE` no `AppModule` — vale também nos e2e, que não passam pelo `main.ts`. Propriedades não declaradas no DTO retornam 400.
- **Autenticação obrigatória por padrão**: `JwtAuthGuard` é `APP_GUARD` (registrado no `AuthModule`). Toda rota nova exige `Authorization: Bearer <accessToken>`; só rotas marcadas com `@Public()` (`src/auth/public.decorator.ts`) ficam abertas — hoje `POST /users`, `POST /auth/login` e `POST /auth/refresh`. Use `@CurrentUser()` para obter `{ id, email, role }` do token.
- **Autorização por papel**: `@Roles(Role.ADMIN, ...)` (`src/auth/roles.decorator.ts`) restringe a rota; o `RolesGuard` é um segundo `APP_GUARD`, registrado no `AuthModule` **depois** do `JwtAuthGuard` (a ordem garante `401` sem token antes de `403` por papel — não inverta). Rota sem `@Roles` = qualquer autenticado. O papel vem do access token, não do banco.
- Paginação: use `PaginationQueryDto` (`page` padrão 1, `limit` padrão 20, máx. 100) e `Paginated<T>` de `src/common/dto/`, com `$transaction([findMany, count])`. `Trim()` (`src/common/dto/trim.ts`) remove espaços nas extremidades antes da validação.
- **Visibilidade de tickets por registro** (`src/tickets/`): toda rota com `:id` de ticket chama `TicketsService.findVisibleOrFail(id, user)` antes de qualquer regra ou escrita — `findFirst` com `AND: [{ id }, visibilityWhere(user)]`; inexistente e invisível respondem igual, `404` (nunca `403`). Listagens usam `visibilityWhere` no `where`. Rota nova de ticket sem isso é uma falha de BOLA.
- Respostas de ticket usam `ticketSelect`/`userSummarySelect` (`src/tickets/ticket-select.ts`); nunca `include: { customer: true }`, que traria `email` e `passwordHash` do `User`.
- Transições de status só em `canTransition` (`src/tickets/ticket-transitions.ts`). Escritas em ticket são condicionais (`updateMany` filtrando o estado lido; `count === 0` → `409`) e relidas com `ticketSelect`.
- As FKs de `tickets` são `Restrict`: apague `tickets` antes de `categories`/`users` (e2e e scripts). `comments` é apagada em cascata com o ticket; `comments.author_id` também é `Restrict`.
- **Comentários** (`src/comments/`, rotas `tickets/:ticketId/comments`): o `CommentsModule` importa o `TicketsModule` (que exporta `TicketsService`) e as duas rotas chamam `findVisibleOrFail` como **primeira operação** — não duplique a visibilidade. Quem pode comentar fica só em `commentPolicy` (`src/comments/comment-policy.ts`, pura; `403` nota interna de cliente, `422` atendente não atribuído ou ticket `CLOSED`). Notas internas são filtradas no `where` (`isInternal: false` para `CUSTOMER`), nunca no resultado em memória. A retomada `WAITING_CUSTOMER → IN_PROGRESS` pelo comentário do cliente dono acontece na mesma `$transaction` interativa do `comment.create`, com `updateMany` condicionado a `WAITING_CUSTOMER` (`count === 0` → `409` lançado dentro da transação, desfazendo o comentário). `author` usa `userSummarySelect` via `commentSelect`.
- **Documentação OpenAPI** (`src/openapi/`): `setupOpenApi(app)` publica `GET /docs` (Swagger UI, assets do `swagger-ui-dist` pelo jsDelivr por causa da Vercel) e `GET /docs-json`, em **todos** os ambientes; é chamado no `main.ts` e no `test/docs.e2e-spec.ts`. As duas rotas são registradas no adaptador HTTP, fora dos controllers: os `APP_GUARD` não se aplicam (sem `@Public()`) e elas não entram no documento. Decorators `@ApiProperty` explícitos ao lado dos validadores (sem o plugin da CLI, que o ts-jest não aplica). Toda rota protegida nova recebe `@ApiAuth({ summary, roles })` com os mesmos papéis do `@Roles` (o e2e falha se faltar); respostas usam as classes de `src/openapi/responses/` só em `@ApiOkResponse`/`@ApiCreatedResponse` — elas espelham os `select`s, então alterar um `select` exige atualizar a classe. O guia para frontends fica em `docs/integracao-frontend.md`.
- Access token JWT HS256 (`JWT_ACCESS_SECRET` obrigatória, `JWT_ACCESS_EXPIRES_IN` padrão `15m`); refresh token opaco guardado só como SHA-256 em `refresh_tokens`, com validade de `REFRESH_TOKEN_TTL_DAYS` (padrão 7). A rotação usa compare-and-set (`updateMany` + `count === 0`) em transação e não lança dentro dela, para que a revogação por reutilização seja comitada.
- Seed em `prisma/seed.ts` (executado com `tsx`, configurado em `migrations.seed` do `prisma7.config.ts`); a lógica do ADMIN fica em `src/users/seed-admin.ts`. Em seguida, fora de `NODE_ENV=production`, roda `prisma/dev-data.ts`: dados de teste que cobrem as specs já implementadas (usuários de cada papel com a senha `senhaSegura123` — ex.: `ana@teste.com` CUSTOMER, `bia@teste.com` SUPPORT, `diego@teste.com` ADMIN — e categorias ativas e a inativa `Legado`). É idempotente e restaura papel, senha e status ao estado descrito no arquivo.
- `tsconfig.json` tem `rootDir: "./"` (exigido pelo TS 6 para o ts-jest); o build usa `tsconfig.build.json` com `rootDir: "./src"`.
- Variáveis de ambiente vêm de `.env` via `import 'dotenv/config'` em `src/main.ts` (não há `@nestjs/config`).
- TS com `module: nodenext` e `strict: true` (mas `strictPropertyInitialization: false`).

## Regras de domínio (resumo do PRD)

- Papéis: `CUSTOMER`, `SUPPORT`, `ADMIN`. **Nunca use `AGENT`** como papel.
- Status de ticket: `OPEN → IN_PROGRESS → WAITING_CUSTOMER / RESOLVED → CLOSED`, com transições restritas por papel conforme a tabela do PRD. `OPEN → IN_PROGRESS` só pela rota de atribuição; `WAITING_CUSTOMER → IN_PROGRESS` é automático quando o cliente dono comenta; transições para `CLOSED` preenchem `closedAt`; ticket `CLOSED` não aceita mudança de status nem comentário.
- Convenção de erros HTTP: 401 sem/token inválido; 403 papel sem acesso à rota; **404 para registro que o usuário não pode ver** (não 403); 409 conflito (e-mail duplicado, alteração concorrente); 422 regra de negócio (transição inválida, categoria inativa); 429 rate limit.
- Não funcionais: hash de senha resistente a força bruta; access token de 15 min + refresh token opaco com rotação e detecção de reutilização; rate limit global e nas rotas de auth; nenhuma resposta/log com senha, hash ou tokens; OpenAPI pública em todos os ambientes (a API é backend do curso de Next.js); e2e contra PostgreSQL real.

## Fluxo de trabalho das changes

1. Para cada cenário da spec, **a tarefa de teste vem antes da tarefa de implementação**.
2. A última tarefa de toda change roda `npm test` e `npx tsc --noEmit` (e `npm run test:e2e`).
3. **Ao final da execução de toda change** (depois da verificação, já que os e2e apagam o banco): acrescente em `prisma/dev-data.ts` os dados de teste das entidades e cenários das specs novas — usando os nomes dos cenários quando possível — e rode `npm run seed`. Inclua isso como tarefa no `tasks.md` de cada change.
4. Specs, requisitos e cenários em **português**, mantendo as palavras-chave SHALL, MUST, GIVEN, WHEN, THEN e AND — o validador procura SHALL ou MUST.
5. Specs descrevem comportamento observável (rota, status HTTP, dados da resposta). Bibliotecas, nomes de classe e modelos Prisma ficam no `design.md`.
6. Uma change ativa por vez em `openspec/changes/`.

## Fluxo com OpenSpec

Mudanças são planejadas com OpenSpec (schema `spec-driven`): `openspec/changes/<change>/` contém `proposal.md`, `specs/`, `design.md` e `tasks.md`; specs consolidadas ficam em `openspec/specs/`. Use os comandos `/opsx:propose`, `/opsx:apply`, `/opsx:archive`, `/opsx:explore`, `/opsx:sync`, `/opsx:update` (em `.claude/commands/opsx/`). O `propose` só gera artefatos de planejamento — não implemente código na mesma etapa.
