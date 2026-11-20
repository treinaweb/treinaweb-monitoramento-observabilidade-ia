# Design

## Context

A motivação está em `proposal.md`, e os requisitos em `specs/health-checks` e `specs/runtime-environment`.

Estado atual relevante:

- `src/main.ts` faz `NestFactory.create` + `setupOpenApi` + `listen(PORT ?? 3000)`. Não há `enableShutdownHooks()`.
- O `PrismaService` fecha o pool em `onModuleDestroy()`. Pela documentação do NestJS, a ordem no `app.close()` é `onModuleDestroy` → `beforeApplicationShutdown` → fechamento das conexões HTTP → `onApplicationShutdown`. Ou seja, se os shutdown hooks fossem ligados como estão, o pool fecharia **antes** de o servidor drenar as requisições em andamento, e elas falhariam.
- A configuração já vem só de `process.env`. O `import 'dotenv/config'` no `main.ts` não faz nada quando não há `.env`, e o `AuthModule` lança um erro quando `JWT_ACCESS_SECRET` falta.
- O Prisma CLI, o `tsx` e o seed são devDependencies. O `prisma7.config.ts` usa `env("DATABASE_URL")`, que falha se a variável não existe, inclusive no `prisma generate`.
- O client do Prisma é gerado em `src/generated/prisma` (ignorado pelo git) e compilado junto para `dist/`. O build gera `dist/main.js` (`rootDir: ./src`).
- O `argon2` é um módulo nativo com binários pré-compilados para glibc e musl.
- O e2e de documentação (`test/docs.e2e-spec.ts`) compara `paths` com uma lista **exata** de operações. Qualquer rota nova que apareça no OpenAPI quebra esse teste, o que protege o requisito "rotas de saúde fora da documentação".
- O `node_modules` não está instalado neste checkout. Rode `npm ci` antes de implementar.

Restrição confirmada com o usuário: nada em `src/` pode depender de Docker, Compose ou Traefik. A descoberta de instâncias, o balanceamento e a orquestração ficam só nos arquivos de infra.

## Goals / Non-Goals

**Goals:**
- Uma única imagem de runtime, idêntica em qualquer ambiente, configurada só por env.
- Um `docker compose up` que entrega o ambiente pronto em `http://localhost:8080`, com 3 réplicas por padrão.
- Escalar e derrubar réplicas sem perder requisições depois que o balanceador converge.
- Verificação automatizada: e2e/unit para o código e um script de smoke test para o ambiente.

**Non-Goals:**
- Métricas, logs estruturados, request id e a stack Prometheus/Loki/Grafana/Alloy (próxima change).
- TLS, domínio, rate limit e alta disponibilidade do Postgres ou do balanceador.
- Pipeline de CI que publica a imagem.
- Substituir o fluxo `npm run start:dev` ou o deploy na Vercel.

## Decisions

### D1. Health sem `@nestjs/terminus`
Um `HealthModule` (`src/health/`) com um `HealthController` `@Public()` e `@ApiExcludeController()`:
- `GET /health/live` → `{ status: 'ok', instance: os.hostname() }`, sem tocar no Prisma.
- `GET /health/ready` → `SELECT 1` via `prisma.$queryRaw` com timeout de 2s (`Promise.race`). Se der certo, responde `200 { status: 'ok', checks: { database: 'up' } }`. Se falhar, lança `ServiceUnavailableException({ status: 'error', checks: { database: 'down' } })`. O NestJS devolve esse objeto como corpo, e o erro do banco é descartado, nunca logado nem devolvido.

O `os.hostname()` é portátil: no Compose é o ID do container, no Kubernetes é o nome do pod, numa VM é o host. A aplicação não lê nada específico de plataforma.

**Alternativa:** `@nestjs/terminus`. Ele traz um formato de resposta próprio (`info`/`error`/`details`), uma dependência nova e indicadores que não usaríamos. Para uma única verificação (o banco), o código próprio é menor e o contrato fica sob controle da spec.

### D2. Encerramento gracioso: shutdown hooks e pool fechado em `onApplicationShutdown`
- `main.ts`: `app.enableShutdownHooks([], { useProcessExit: true })` antes do `listen`. Sem a opção, o NestJS 12 reenvia o sinal ao próprio processo depois do encerramento, e o processo sai com `143` (morto por SIGTERM). Com ela, termina com `process.exit(0)`, como exige a spec. A opção também garante o evento `exit` para loggers assíncronos na próxima change.
- `PrismaService`: o `$disconnect()` sai de `onModuleDestroy` e vai para `onApplicationShutdown`, que roda depois que o servidor HTTP fecha e as requisições em andamento terminam. O `$connect()` continua no `onModuleInit`.
- O `server.close()` do Node (≥ 19) recusa conexões novas, fecha as conexões keep-alive ociosas e espera as ativas, o que basta para o requisito.

No container, o sinal precisa chegar ao Node: o `CMD` usa a forma exec (`["node", "dist/main.js"]`, sem `npm start`) e o Compose usa `init: true` (tini como PID 1, que repassa sinais e recolhe processos zumbis). O `stop_grace_period` é de 15s.

**Alternativa:** um `beforeApplicationShutdown` que marca a readiness como 503 e espera alguns segundos para o balanceador tirar a instância antes de fechar o servidor (o padrão "preStop" do k8s). Fica fora desta change: o Traefik já remove o container ao receber o evento de parada do Docker. Ver Riscos.

### D3. Imagem multi-stage com dois alvos
`Dockerfile` baseado em `node:24-bookworm-slim` (glibc; `argon2` e o engine do Prisma sem surpresas de musl):

```
deps     : npm ci (todas as deps)
build    : FROM deps; copia src/, prisma/, configs;
           DATABASE_URL fictícia só para o prisma generate; npm run build
tools    : FROM build; usado por migrate e seed (prisma CLI, tsx, fontes)
prod-deps: npm ci --omit=dev
runtime  : FROM node:24-bookworm-slim; NODE_ENV=production;
           copia prod-deps/node_modules + build/dist + package.json;
           USER node; EXPOSE 3000; CMD ["node", "dist/main.js"]
```

- O `.dockerignore` exclui `.env*` (exceto `.env.example`), `node_modules`, `dist`, `src/generated`, `coverage`, `.git`, `openspec` e `test`. Isso garante o requisito "imagem sem segredos" e torna o build reprodutível.
- O `runtime` é o alvo padrão (o último stage). O Compose aponta `target: tools` para migrate e seed.
- O `HEALTHCHECK` não vai na imagem: ele fica no Compose, que é a camada de plataforma. A imagem slim não tem `curl`, então o healthcheck usa `node -e "fetch('http://127.0.0.1:3000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`.

**Alternativa:** uma imagem única com devDependencies, para rodar migrations dentro da API. Foi rejeitada porque a imagem fica maior, com mais superfície de ataque, e misturaria a responsabilidade de migrar com a de servir (ver D5).

### D4. Topologia do Compose

```
host :8080 ---> traefik :80  ----+--> api (replica 1) :3000
host :8081 ---> traefik :8080    +--> api (replica 2) :3000
 (dashboard)    (docker.sock:ro) +--> api (replica N) :3000
                                          |
host :5433 ---> postgres :5432 <----------+
                   ^
   migrate (tools, uma vez) ----+
   seed    (tools, profile "seed", sob demanda)
```

`docker-compose.yml` (`name: treinadesk`):
- **postgres**: `postgres:17-alpine`, volume `pgdata`, healthcheck com `pg_isready`, porta `5433:5432` publicada só para inspeção (não conflita com um Postgres local na 5432). Credenciais fixas de ambiente local (`treinadesk`/`treinadesk`).
- **migrate**: `target: tools`, `command: npx prisma migrate deploy`, `depends_on: postgres (service_healthy)`, `restart: "no"`.
- **api**: `target: runtime`, `deploy.replicas: ${API_REPLICAS:-3}`, `deploy.resources.limits` com `cpus: "0.5"` e `memory: 512M`, sem `ports`, `init: true`, healthcheck em `/health/ready` (interval 5s, start_period 10s), `stop_grace_period: 15s` e `depends_on` com `migrate: service_completed_successfully` e `postgres: service_healthy`.
- **traefik**: `traefik:v3.6` (ou superior), provider Docker com `exposedByDefault=false`, entrypoint `web` em `:80`, dashboard em `:8080` (`api.insecure`, só local), `docker.sock` montado como somente leitura.
- **seed**: `target: tools`, `profiles: ["seed"]`, `command: npm run seed`, `NODE_ENV=development` (para o `prisma/seed.ts` carregar o `dev-data`), `depends_on: migrate`.

Labels do Traefik na `api` (só infra): `traefik.enable=true`, router `PathPrefix(`/`)` no entrypoint `web`, service na porta `3000` e health check do load balancer em `/health/ready` com intervalo de 5s. O Traefik também ignora containers cujo healthcheck do Docker não está `healthy`. As duas camadas juntas atendem o requisito "tráfego só para instâncias prontas".

**Variáveis**: o Compose interpola o `.env` da raiz. Ele usa `JWT_ACCESS_SECRET` (obrigatória: `${JWT_ACCESS_SECRET:?...}`), `JWT_ACCESS_EXPIRES_IN`, `REFRESH_TOKEN_TTL_DAYS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` e `API_REPLICAS`. O `DATABASE_URL` dos containers é montado no próprio Compose apontando para `postgres:5432`, então o `DATABASE_URL` do `.env` (localhost) não vaza para dentro. O `.env.example` ganha comentários sobre isso.

**Alternativa de LB**: nginx. Foi descartado na exploração: ele exige `resolver`/`resolve` para enxergar réplicas novas, e o tema da aula é observabilidade, não a infra do balanceador.

### D5. Migrations num serviço único, nunca nas instâncias
As réplicas sobem só depois de `migrate` terminar com sucesso (`service_completed_successfully`). Se ele falhar, `docker compose up` não inicia a `api`. Em `up` posteriores, o `migrate` roda de novo e não faz nada, porque `migrate deploy` é idempotente.

**Alternativa:** rodar `prisma migrate deploy` no entrypoint de cada réplica. O Prisma tem um advisory lock, então funcionaria. Mas acopla a imagem de runtime ao CLI e não reflete o padrão de produção (job ou etapa de release separada).

### D6. Verificação
- **Código (Jest)**: unit do `HealthController` (live não chama o Prisma; ready devolve 503 com o corpo exato quando `$queryRaw` rejeita ou estoura o timeout). E2e `test/health.e2e-spec.ts` (200 sem token, com token inválido e com `NODE_ENV=production`; ausência no `/docs-json`). E2e `test/shutdown.e2e-spec.ts`: `app.listen(0)`, um `POST /auth/login` disparado e `app.close()` chamado enquanto ele está em andamento → resposta 200 e `close()` resolvido. Esse e2e trava a ordem do D2.
- **Ambiente (`scripts/smoke-producao-local.sh`)**: script bash idempotente que assume o ambiente no ar e usa `curl` + `docker compose`. Verifica: distribuição (12 requisições, 3 `instance` distintos); que a `api` não publica porta (`docker compose port api 3000` falha); `docker compose up -d --scale api=5` → 5 distintos; `docker stop` de uma réplica → todas 200 e N-1 distintos depois que o Traefik converge (polling com timeout); volta para 3. Testa a imagem isolada com `docker run`: sem `.env` dentro dela (`find`); sem `JWT_ACCESS_SECRET` → exit ≠ 0; `docker stop` → `ExitCode` 0 em até 10s. Testa a seed: com o banco vazio, login da `ana` → 401; `docker compose --profile seed run --rm seed` → 200.

## Risks / Trade-offs

- **Janela entre o SIGTERM e a remoção do container no Traefik** → algumas requisições podem receber 502 durante o scale down. Mitigação: `server.close()` drena as conexões existentes e o Traefik reage ao evento `die`/`stop` do Docker. Se a próxima change mostrar 502s nos dashboards, adicionamos o atraso de readiness (alternativa do D2). Isso também dá um bom gancho didático na aula de observabilidade.
- **Conexões no Postgres** → cada réplica abre um pool `pg` (padrão de até 10 conexões). Com 5 réplicas mais migrate e seed, fica abaixo do `max_connections=100`. Escalar muito além disso esgota o banco. Fica documentado no README como limite conhecido.
- **Compatibilidade Traefik × Docker Engine** → versões novas do Docker Engine recusam a API antiga negociada por Traefik < 3.6. Mitigação: fixar `traefik:v3.6` ou superior.
- **Limites de CPU e memória** → `cpus: 0.5` e `512M` por réplica com argon2id (64 MiB por hash) aguenta poucos logins simultâneos por réplica. É intencional, para tornar a escala visível. O README explica como ajustar.
- **Hostname = ID do container** → o `instance` não bate com o nome `treinadesk-api-2` que o Compose mostra. Fica aceito: é o comportamento portátil, e a próxima change correlaciona pelo label do coletor.
- **Dashboard do Traefik sem autenticação (`api.insecure`)** → aceitável só neste ambiente local. Fica comentado no Compose.

## Migration Plan

Não há migração de dados nem mudança de contrato. Para quem só usa `npm run start:dev`, nada muda além do encerramento gracioso. Rollback: reverter o commit. Os arquivos de infra são aditivos e as duas mudanças em `src/` (health e shutdown) são independentes.
