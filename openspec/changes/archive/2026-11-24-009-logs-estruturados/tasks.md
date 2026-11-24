# Tasks

## 1. Preparação

- [x] 1.1 Rodar `npm ci` e `npx prisma generate`; verificar que `npm test`, `npx tsc --noEmit`, `npm run lint` e `npm run test:e2e` passam antes de qualquer mudança (os e2e apagam o banco do `.env`)
- [x] 1.2 Instalar `pino@^10` (dependência) e `pino-pretty@^13` (devDependency); verificar que o lockfile só ganha essas árvores e que `npm ci --omit=dev --omit=optional` em um diretório temporário instala um `pino` que carrega

## 2. Logger (requisitos "Saída em JSON", "Campos comuns", "Nível de log configurável", "Registro de erros não tratados")

- [x] 2.1 Teste antes da implementação: `src/logging/log-level.spec.ts`. Cenários "Nível padrão" (ausente e vazia → `info`), cada valor aceito e "Nível inválido" (erro que lista os valores). Verificar que falha por falta do módulo
- [x] 2.2 Teste antes da implementação: `src/logging/error-serializer.spec.ts`. Cenários "Erro inesperado" (`type`, `stack` e `code` quando string) e "Erro do acesso a dados com argumentos" (um `PrismaClientValidationError` real ou equivalente com mensagem multilinha contendo um hash: sem o hash, só linhas `at `). Também: `meta`, `cause` e `body` não aparecem. Verificar que falha
- [x] 2.3 Teste antes da implementação: `src/logging/app-logger.spec.ts`, com o `pino` gravando em memória. Cenários "Campos comuns presentes", "Campo adicional com nome reservado" (contando as chaves no texto bruto), "Texto com quebra de linha", "Nível padrão"; mapeamento dos níveis do Nest; `context`; `Error` e valor não-`Error` como mensagem; dois registros seguidos no mesmo contexto sem vazamento de campos. Verificar que falha
- [x] 2.4 Commitar só os testes do grupo com `test(logging): logger, nível e erros da change 009`
- [x] 2.5 Implementar `log-level.ts`, `error-serializer.ts`, `request-context.ts`, `create-logger.ts` e `app-logger.ts` (design D1, D2, D3 e D5); verificar que `npm test -- src/logging` passa e que o `pino` só é importado em `create-logger.ts`

## 3. Requisições (requisitos "Identificador de requisição", "Registro de cada requisição", "Requisição cancelada", "Nível do registro")

- [x] 3.1 Teste antes da implementação: criar o apoio `test/support/log-capture.ts` (app com `setLogger`, `setupLogging`, `setupOpenApi`, captura em memória e espera pela linha de um `requestId`) e `test/logging.e2e-spec.ts` com os cenários de "Identificador de requisição" (gerado, recebido, inválido), "Registro de cada requisição" (todos, inclusive rota inexistente, JSON malformado e `/docs-json`) e "Nível do registro de requisição" (todos; o `500` e o `503` com mock do Prisma; "Nível mais restrito" com `warn`). "Registros da mesma requisição" e "Requisições simultâneas" ficam na 5.1, porque dependem de eventos. Verificar que falha
- [x] 3.2 Teste antes da implementação: no mesmo arquivo, "Cliente desiste" (login preso num `PasswordHasher` controlado, como em `test/shutdown.e2e-spec.ts`; o cliente destrói o socket; exatamente uma linha, `warn`, `aborted: true`, sem `status`). Verificar que falha
- [x] 3.3 Teste antes da implementação: no mesmo arquivo, "Erro inesperado" (provider sobrescrito que lança `Error`: `500` sem detalhes, registro com `err` e o `requestId` da resposta) e "Token inválido" (o valor não aparece em nenhuma linha). Verificar que falha
- [x] 3.4 Commitar só os testes do grupo com `test(logging): requisições da change 009`
- [x] 3.5 Implementar `request-logging.ts` (design D4); verificar que os cenários das tarefas 3.1 a 3.3 passam
- [x] 3.6 Integrar no `main.ts` (design D8): logger antes do `create`, `setupLogging` antes do `setupOpenApi`, `LOG_LEVEL` inválida → `fatal` e saída 1, `uncaughtExceptionMonitor`; manter `import 'dotenv/config'`. Usar `errorFormat: 'minimal'` no `PrismaService`. Verificar com `npm run build` que `node dist/main.js` só escreve JSON no stdout e que `LOG_LEVEL=verboso`, `JWT_ACCESS_SECRET` ausente e porta ocupada geram linha JSON e saída ≠ 0
- [x] 3.7 Documentar no `docs/integracao-frontend.md` (seção 7) o header `X-Request-Id` e como informá-lo ao relatar um erro; verificar que `npm run test:e2e -- docs` passa sem alteração

## 4. Eventos de autenticação e de usuários (requisitos "Eventos em formato estável", "Eventos de login e logout", "Eventos de renovação de sessão", "Eventos de usuários e categorias")

- [x] 4.1 Teste antes da implementação: `src/logging/events.spec.ts` (`event` e `msg` iguais ao nome, nível do catálogo, campo explícito `userId` prevalece sobre o contexto). Verificar que falha
- [x] 4.2 Teste antes da implementação: e2e `test/logging-events.e2e-spec.ts` com todos os cenários de "Eventos de login e logout", "Eventos de renovação de sessão" e "Eventos de usuários e categorias", mais "Evento com ator" e "Senha digitada no campo de e-mail". Verificar que falha
- [x] 4.3 Commitar só os testes do grupo com `test(logging): eventos de autenticação e usuários da change 009`
- [x] 4.4 Implementar `events.ts` com o catálogo completo (design D6); verificar que `npm test -- events` passa e que `npx tsc --noEmit` rejeita um campo fora do catálogo (`@ts-expect-error` no teste)
- [x] 4.5 Emitir os eventos no `AuthService` (com `reason`, `userId` e `revokedCount` no `RotationResult`, sem lançar dentro da transação), no `UsersService` e no `CategoriesService`; verificar que os cenários da 4.2 passam e que `npm run test:e2e -- auth users categories` e os unitários desses services continuam passando

## 5. Eventos de tickets e comentários (requisitos "Eventos do ciclo do ticket", "Eventos de comentários")

- [x] 5.1 Teste antes da implementação: em `test/logging-events.e2e-spec.ts`, todos os cenários de "Eventos do ciclo do ticket" e "Eventos de comentários", mais "Registros da mesma requisição" e "Requisições simultâneas". Verificar que falha
- [x] 5.2 Teste antes da implementação: "Escrita desfeita" e "Disputa pelo mesmo ticket" como unitários em `comments.service.spec.ts` e `tickets.service.spec.ts` (`updateMany` com `count: 0`: só `ticket.write_conflict`, nenhum evento de sucesso). Verificar que falham
- [x] 5.3 Commitar só os testes do grupo com `test(logging): eventos de tickets e comentários da change 009`
- [x] 5.4 Emitir os eventos no `TicketsService` (`operation` em `writeIfUnchanged`; `status_changed` com `assignment` ao atribuir um ticket `OPEN`) e no `CommentsService` (depois do commit); verificar que 5.1 e 5.2 passam e que `npm run test:e2e -- tickets` continua passando

## 6. Disponibilidade do banco (requisito "Eventos de disponibilidade do banco")

- [x] 6.1 Teste antes da implementação: em `src/health/health.controller.spec.ts`, "Queda do banco" (3 chamadas → 1 evento com `code`, sem a string de conexão que está na mensagem do mock; estouro do tempo → `TIMEOUT`) e "Volta do banco". Verificar que falha e commitar com `test(logging): disponibilidade do banco da change 009`
- [x] 6.2 Implementar no `HealthController` (design D7); verificar que `npm test -- health` e `npm run test:e2e -- health` passam

## 7. Dados proibidos (requisito "Dados proibidos nos logs")

- [x] 7.1 Teste: e2e `test/logging-privacy.e2e-spec.ts`, cenário "Fluxo completo sem dados proibidos" com `LOG_LEVEL=trace`, valores únicos por campo e busca no texto bruto de todas as linhas (incluindo o SHA-256 dos refresh tokens e os access tokens). Verificar que passa e que o teste detecta vazamento: com o `email` incluído temporariamente no contexto, ele falha
- [x] 7.2 Atualizar o `CLAUDE.md`: `src/logging/`, `setupLogging` antes do `setupOpenApi`, `logEvent` como única forma de registrar fatos de negócio, evento só depois do commit, dados proibidos, `mixin` sempre com objeto novo, não usar `dotenv.config()`, services com `new Logger(X.name)` e nunca `console`. Verificar o diff

## 8. Ambiente (cenários que exigem o processo real)

- [x] 8.1 Teste antes da implementação: `scripts/verify-logs.sh` (mesmo padrão de `scripts/smoke-producao-local.sh`). Cenários: "Inicialização e requisições em JSON" (cada linha de `docker compose logs --no-log-prefix api`, e de um container encerrado com `docker stop`, é JSON); "Falha na inicialização"; "Nível inválido"; "Instância identificada entre réplicas"; "Sonda com sucesso" (nenhuma linha de `/health/` após 30s ociosos); "Identificador recebido" pelo Traefik (o valor aparece em exatamente uma réplica). Verificar que falha sem o `LOG_LEVEL` e a imagem nova
- [x] 8.2 Repassar `LOG_LEVEL: ${LOG_LEVEL:-info}` ao serviço `api` e documentá-la no `docker-compose.yml` e no `.env.example`; verificar com `docker compose config`
- [x] 8.3 Atualizar o README com a seção "Logs": formato, `LOG_LEVEL`, catálogo de eventos, `pino-pretty`, exemplos com `jq` (erros 5xx, uma requisição pelo `requestId`, reutilização de token) e `scripts/verify-logs.sh`. Verificar que cada comando documentado funciona
- [x] 8.4 Com o ambiente recriado (`docker compose down -v` e `docker compose up -d --wait --build`), rodar `scripts/verify-logs.sh` e, depois do seed do ADMIN, o simulador com `PROFILE=smoke`; verificar que ambos terminam com código zero e que todas as linhas da `api` são JSON **Ajuste registrado:** executado num projeto Compose isolado (`COMPOSE_PROJECT_NAME=treinadesk-verify`, com volume próprio), para o `down -v` não apagar o volume do ambiente do usuário. As linhas JSON foram conferidas no stdout; o stderr traz um `DeprecationWarning` do `pg` (anterior à change), e os comandos `jq` do README ignoram o que não é JSON

## 9. Verificação

- [x] 9.1 Executar `npm run lint`, `npm test`, `npx tsc --noEmit` e `npm run test:e2e`; verificar que tudo passa
- [x] 9.2 Verificar as restrições: `grep -rniE "docker|traefik|compose" src/` não encontra nada; `grep -rn "console\." src/` (fora de `generated`) não encontra nada; `openspec validate 009-logs-estruturados --strict` passa

## 10. Dados de desenvolvimento

- [x] 10.1 Depois da verificação (os e2e apagam o banco): confirmar que a change não cria entidades nem cenários que exijam dados novos em `prisma/dev-data.ts`; rodar `npm run seed` e verificar que o login de `ana@teste.com` com `senhaSegura123` responde `200` e gera `auth.login.succeeded` **Ajuste registrado:** o Postgres do `.env` (`localhost:5432`) não estava no ar; e2e e seed rodaram num Postgres descartável. Falta rodar `npm run seed` no banco do `.env` se ele for usado
