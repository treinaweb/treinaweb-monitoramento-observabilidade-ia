# Design

## Context

Motivação em `proposal.md`; requisitos em `specs/structured-logging`. O que condiciona a solução:

- Não há nenhum `Logger` em `src/`. Os erros 500 são logados pelo filtro padrão do NestJS, que entrega a **exceção inteira** ao logger.
- No `init()` do NestJS 12.0.3, o body parser é registrado **antes** dos middlewares de módulo. O `setupOpenApi` registra `/docs` e `/docs-json` antes do `init()`. Um middleware de módulo não veria JSON malformado nem a documentação, e um interceptor não veria `401`/`403`, que nascem nos guards.
- Os e2e montam a app sem o `main.ts`.
- `src/` não pode depender de Docker, Compose ou Traefik, e a API também roda na Vercel.
- As suítes rodam em CommonJS. O `pino` 10 é CommonJS e tem `main`/`types`.
- O `node_modules` pode não estar instalado: rode `npm ci` antes de implementar.

Verificado em spikes fora do repositório (NestJS 12, pino 10.4, Prisma 7.10, dotenv 17.4):

| Verificação | Resultado |
|---|---|
| `new Logger('X').log(msg, {campos})` num logger próprio | chega como `(msg, {campos}, 'X')` |
| `app.use()` logo após o `create` | vê `500`, rota inexistente, JSON malformado e `/docs` |
| Contexto depois do body parser, em POSTs simultâneos | mantido |
| `req.route?.path` ao fim da requisição | template (`/a/:id`), ou `undefined` sem rota |
| Logger passado ao `create` | falha de boot sai por ele, com código 1 |
| `TestingModule.setLogger()` | injeta o mesmo logger nos testes |
| `mixin` do pino que devolve o objeto do contexto | **o pino altera o objeto**, e campos vazam para as linhas seguintes |
| Campo chamado `level`, `time` ou `msg` | **chave duplicada** no JSON |
| Erro de validação do Prisma | a mensagem **contém os argumentos** (`passwordHash`), mesmo com `errorFormat: 'minimal'` |
| `import 'dotenv/config'` | não imprime nada; `dotenv.config()` imprime no stdout |

## Goals / Non-Goals

**Goals:**
- Services usam só o `Logger` do NestJS e o catálogo de eventos. O `pino` fica em um arquivo.
- Uma única função de configuração para o `main.ts` e os e2e.
- Segurança por **lista de campos permitidos**, não por redação do que se lembrou de proibir.

**Non-Goals:**
- Transports, rotação ou envio de logs pela aplicação.
- Log de queries do Prisma.
- Trocar os `console.*` de `prisma/seed.ts` e do simulador.

## Decisions

### D1. `pino` direto, atrás do `Logger` do NestJS

```text
services -> Logger do Nest -> AppLogger (LoggerService) -> pino -> stdout
                                  ^            ^
   AsyncLocalStorage (requestId, -+            +- serializador de erros
   userId, role)
```

| Arquivo em `src/logging/` | Papel |
|---|---|
| `log-level.ts` | lê e valida `LOG_LEVEL` |
| `request-context.ts` | `AsyncLocalStorage` e `logContext()` |
| `error-serializer.ts` | exceção → `{ type, code?, stack }` |
| `create-logger.ts` | instância do `pino` (único import do `pino`); aceita um destino, para os testes |
| `app-logger.ts` | `LoggerService` do NestJS |
| `request-logging.ts` | middleware e `setupLogging(app, logger)` |
| `events.ts` | catálogo tipado e `logEvent()` |

`new Logger(AuthService.name)` não muda construtores nem providers, então os testes unitários existentes continuam montando os services do mesmo jeito.

**Alternativas:**
- `nestjs-pino` 5.3: compatível, mas instala um middleware de módulo (não vê JSON malformado nem `/docs`), inclui os headers por padrão e depende de `bufferLogs` + `useLogger`, o que deixa a falha de boot fora do formato. Seriam 3 dependências e contornos.
- `ConsoleLogger({ json: true })`: sem dependência, mas `level: "log"`, hora em epoch, `error` no stderr e contexto por nossa conta.

### D2. Configuração do `pino`
- `base: { instance: os.hostname() }`: mesmo valor do `/health/live`, sem `pid`.
- `formatters.level` devolve o nome; `timestamp: pino.stdTimeFunctions.isoTime`.
- Destino padrão (stdout, síncrono): nenhuma linha se perde no `process.exit` do encerramento e funciona na Vercel, onde workers de transport não funcionam bem.
- `mixin: () => logContext()`, que devolve **sempre um objeto novo** (ver Context).
- `LOG_LEVEL` é lida na criação, depois do `import 'dotenv/config'`. Não trocar por `dotenv.config()`.

Em desenvolvimento: `npm run start:dev | npx pino-pretty` (devDependency). O formato emitido é o mesmo em todos os ambientes.

### D3. `AppLogger`
- Mapeia `log→info`, `verbose→trace` e mantém os demais níveis.
- O último parâmetro string é o `context`. Objetos simples viram campos. Em `error(msg, stack)`, o stack vira `err.stack`.
- Descarta dos campos as chaves reservadas `time`, `level`, `instance`, `msg`, `context` e `requestId`.
- Se a mensagem é um `Error`, usa o serializador (D5) e `msg` fixo `Erro não tratado`. Outro valor lançado (string, objeto) vira `err: { type: typeof valor }`, sem serializar o conteúdo.

### D4. Contexto e linha de requisição
O middleware entra por `app.use()` em `setupLogging`, chamado **logo após o `create` e antes do `setupOpenApi`**:
1. Valida `X-Request-Id` com `/^[A-Za-z0-9._-]{1,64}$/` ou gera `randomUUID()`, e grava o header na resposta.
2. Executa o restante em `als.run({ requestId, req }, next)`.
3. Emite a linha no evento `close` da resposta, que ocorre uma vez, com ou sem conclusão. `res.writableFinished` falso indica cancelamento: `aborted: true`, sem `status`.

O contexto guarda a referência ao `req`, e o `logContext()` lê `req.user` no momento do log: o `JwtAuthGuard` só o preenche depois do middleware. Só `id` e `role` são lidos (o `user` também tem `email`). O tipo é estrutural, sem importar `src/auth`.

A linha de `close` recebe o contexto explicitamente, sem depender do `AsyncLocalStorage` naquele evento. `durationMs` vem de `performance.now()`, arredondado a 1 casa. `userAgent` é cortado em 200 caracteres.

`route` é `req.route?.path ?? 'unmatched'`. A URL nunca é lida.

### D5. Serializador de erros
Devolve só `type` (nome da classe), `code` (se string) e `stack`. Nada de `meta`, `cause`, `body` ou outras propriedades: os erros do body parser, por exemplo, carregam o corpo recebido.

Para erros do acesso a dados (nome iniciado por `PrismaClient`, `DriverAdapterError` ou `DatabaseError`), o `stack` fica só com as linhas que começam por `at `. O stack do V8 repete a mensagem, que pode ter várias linhas e os argumentos da consulta. Para os demais erros, o stack é mantido, porque a mensagem é o que permite diagnosticar.

O `PrismaService` passa a usar `errorFormat: 'minimal'`, que tira o trecho do código-fonte da mensagem. É só um reforço, porque não remove os argumentos.

### D6. Catálogo de eventos tipado
`events.ts` define um mapa `nome → { level, campos }`, e `logEvent(logger, 'ticket.assigned', { ticketId, from, to })` só compila com os campos daquele evento. `msg` e `event` recebem o nome. O tipo é a lista de campos permitidos: passar um ticket inteiro não compila.

| Evento | Onde | Observação |
|---|---|---|
| `auth.login.*` | `AuthService.login` | falha de e-mail inexistente sem `userId` |
| `auth.refresh.*` | `AuthService.refresh` | depois da transação |
| `auth.logout` | `AuthService.logout` | só se `count > 0` |
| `user.created` | `UsersService.create` | ator pelo contexto |
| `user.role_changed` | `UsersService.changeRole` | depois do commit |
| `category.*` | `CategoriesService` | |
| `ticket.*` | `TicketsService` | |
| `comment.created` | `CommentsService.create` | depois do commit |
| `health.database.*` | `HealthController` | na mudança de estado |

Pontos de atenção:
- **`refresh`**: `RotationResult` passa a `{ ok: false, reason, userId?, revokedCount? }` e `revokeAllActive` devolve o `count`. Continua sem lançar dentro da transação.
- **`changeRole`**: o `count` da revogação sai da transação junto com o usuário. O papel antigo não é registrado: o código não o lê, e não vale uma consulta a mais.
- **`assign`**: atribuir um ticket `OPEN` também muda o status, então gera `ticket.assigned` e `ticket.status_changed` (`trigger: assignment`). Sem isso, as transições contadas pelos logs ficariam incompletas.
- **`writeIfUnchanged`**: recebe `operation` e emite `ticket.write_conflict` antes do `409`. O `409` do comentário emite com `operation: comment`.
- **Tickets**: os eventos saem depois que `writeIfUnchanged` retorna.

### D7. Readiness
`isDatabaseUp()` passa a devolver o motivo da falha: `code` do erro quando é string, `TIMEOUT` no estouro dos 2s e `UNKNOWN` nos demais casos. Nunca a mensagem. O controller guarda o último estado (inicial: disponível) e emite só na mudança. O estado é por instância, como a própria readiness.

Cada sonda com falha ainda gera a sua linha de requisição (`503`, `error`). São cerca de 24 linhas por minuto por réplica, só durante a queda. O evento marca quando ela começou e terminou.

### D8. Boot e falhas fora do NestJS
- O `bootstrap()` cria o logger antes do `NestFactory.create(AppModule, { logger })`. Se `LOG_LEVEL` é inválida, cria um logger no nível padrão, registra `fatal` com os valores aceitos e sai com 1.
- `process.on('uncaughtExceptionMonitor')` registra `fatal` sem mudar o comportamento do processo. Cobre `unhandledRejection` e a porta em uso no `listen`. O texto que o Node escreve no stderr permanece.

### D9. Testes
- **Unitários** em `src/logging/*.spec.ts`, com o `pino` gravando num `Writable` em memória.
- **e2e** em `test/logging.e2e-spec.ts`: `createTestingModule(...).setLogger(appLogger)`, `setupLogging`, `setupOpenApi`. A linha sai no `close`, possivelmente depois de o `supertest` resolver, então um helper **espera** pela linha do `requestId`.
- **Dados proibidos**: o teste usa valores únicos e procura cada um no texto bruto de **todas** as linhas, com `LOG_LEVEL=trace`.
- **Ambiente** em `scripts/verify-logs.sh`: o que só existe com o processo real (boot, encerramento, réplicas, Traefik).

## Risks / Trade-offs

- [Mensagem de um erro que não é do acesso a dados pode conter dado sensível] → Não há caso conhecido em `src/`. O stack é mantido pelo valor de diagnóstico, e o teste de dados proibidos cobre os fluxos existentes.
- [`auth.refresh.reused` também ocorre sem ataque: duas abas, ou token revogado por logout ou troca de papel] → O evento descreve o fato, e `revokedCount` distingue quando havia sessão ativa. Alertas devem considerar isso.
- [Sem IP, não se agrupa um ataque por origem] → Decisão desta change. Na coleta, avaliar o access log do balanceador, correlacionado pelo `X-Request-Id` da resposta.
- [`warn` em todo `4xx` faz volume com o simulador] → `status` e `event` permitem filtrar.
- [Escrita síncrona no stdout custa latência sob carga] → Aceito pela garantia de não perder linhas; reavaliar com os números do simulador.
- [O template dos comentários é `/tickets/:ticketId/comments` na API e `/tickets/:id/comments` no simulador] → O log usa o da API. Quem cruzar os dois precisa tratar essa diferença; alinhar o simulador fica para a change de coleta.
- [JSON é mais difícil de ler no terminal] → `pino-pretty`, documentado no README.

## Migration Plan

Sem mudança de banco. Quem lê o log em texto passa a ler JSON. O rollback é reverter os commits e voltar a imagem. `LOG_LEVEL` é opcional, então nenhum ambiente precisa de configuração nova.
