# Tasks

## 1. Preparação

- [x] 1.1 Criar a branch `feat/008-simulador-carga` a partir do `main`; confirmar que o ambiente da change 007 sobe (`docker compose up -d --wait`) e que `docker run --rm grafana/k6:2.4.0 version` mostra `v2.4.0`

## 2. Verificação antes da implementação (design D9)

- [x] 2.1 Escrever `scripts/verify-simulador.sh` (bash, `set -euo pipefail`, OK/FALHA por cenário, código ≠ 0 se algum falhar) com os cenários do spec `load-simulation`:
  - "Perfil inexistente" e "Taxa de erro fora do intervalo": código ≠ 0 e nenhum usuário novo no banco.
  - "Credenciais do administrador inválidas": código ≠ 0 e contagens de usuários, categorias e tickets inalteradas.
  - "Banco só com o administrador": `down -v`, `up -d --wait` e seed com `NODE_ENV=production` → `smoke` com código 0 e atendentes `sim-atendente-*@carga.local` e categorias `[sim]` criados.
  - "Execução repetida": as contagens de atendentes e categorias do simulador não mudam.
  - "Dados criados identificáveis": usuários novos todos `sim-%@carga.local`, tickets e categorias novos todos `[sim]%`.
  - "Ticket percorre o ciclo": ticket `[sim]` desta execução com `assignee_id` não nulo e status ≠ `OPEN`.
  - "Cobertura das operações no smoke": `load/results/summary-smoke.json` com `count > 0` em cada operação do requisito.
  - "Login não se repete a cada requisição": com `ERROR_RATE=0`, `sim_logins` ≤ clientes + atendentes + 1 e < requisições autenticadas.
  - "Sem erros injetados": `ERROR_RATE=0` → zero respostas 400, 401 e 403.
  - "Com erros injetados": `ERROR_RATE=0.5` → respostas 400, 401, 403, 404 e 422 presentes e código 0.
  - "API indisponível no smoke": `docker compose stop api` → código ≠ 0; depois `up -d --wait`.

  O script lê o JSON com `node -e` (já é requisito do projeto) e consulta o banco por `docker compose exec -T postgres psql`. Verificar que falha porque `load/simulador.js` não existe. Commitar com `test(load): verificação dos cenários da change 008`
- [x] 2.2 Escrever o cenário "Perfil de carga não reprova a API" como um passo manual documentado no próprio script (flag `--manual`): rodar `PROFILE=spike` com `--scale api=1` e conferir o código 0 e o resumo impresso. Não entra na execução automática por durar minutos.

## 3. Base do simulador (design D1, D3, D6)

- [x] 3.1 Criar `load/lib/config.js` (lê e valida `BASE_URL`, `PROFILE`, `DURATION`, `ERROR_RATE`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` e `SIM_PASSWORD`; lança erro no init se inválido) e `load/lib/profiles.js` (a tabela do D2); verificar com `scripts/verify-simulador.sh` que os dois cenários de configuração inválida passam
- [x] 3.2 Criar `load/lib/api.js` (User-Agent, tag `name` com o template da rota, `expectedStatuses` por chamada, contadores `sim_server_errors`, `sim_status` e `sim_injected_errors`) e `load/lib/session.js` (login, refresh por `exp`, relogin após falha, contador `sim_logins`, design D5); verificar com `k6 inspect` (via imagem) que o script carrega sem erro
- [x] 3.3 Implementar `setup()` em `load/simulador.js` (D3: login do ADMIN com `exec.test.abort()` se falhar, atendentes via `POST /users/staff` aceitando 201/409, categorias `[sim]` com a inativa `[sim] Legado`, `runId`) e `handleSummary` (resumo de texto + `load/results/summary-<PROFILE>.json`); adicionar `load/results/` ao `.gitignore`; verificar que os cenários "Credenciais do administrador inválidas", "Banco só com o administrador" (parte do setup) e "Execução repetida" passam

## 4. Jornadas e erros (design D2, D4, D7)

- [x] 4.1 Implementar `load/lib/data.js` e `load/lib/journeys/customer.js` (cadastro único por VU, visitas ponderadas) e o cenário `customers`; verificar com `PROFILE=smoke ERROR_RATE=0` que as operações de cliente aparecem no resumo e que não há 5xx
- [x] 4.2 Implementar `load/lib/journeys/support.js` (trabalha os próprios tickets ou disputa a fila, aceita 409/404 na atribuição) e `admin.js`, mais os cenários `support` e `admin`; verificar que os cenários "Cobertura das operações no smoke", "Ticket percorre o ciclo", "Dados criados identificáveis" e "Login não se repete a cada requisição" passam
- [x] 4.3 Implementar `load/lib/errors.js` (catálogo e seleção determinística do D7) e os thresholds do `smoke` (D6); verificar que "Sem erros injetados", "Com erros injetados" e "API indisponível no smoke" passam
- [x] 4.4 Calibrar os perfis `steady`, `ramp` e `spike` neste ambiente (3 réplicas, `0.5` CPU): `steady` sem `dropped_iterations` e com p95 estável por 5 minutos; `ramp` atingindo saturação visível (p95 subindo ou `dropped_iterations`) antes do fim. Ajustar a tabela de `load/lib/profiles.js` e registrar os números finais no design; executar o passo manual da tarefa 2.2

## 5. Execução e documentação (design D8)

- [x] 5.1 Adicionar o serviço `load` ao `docker-compose.yml` (profile `load`, `grafana/k6:2.4.0`, `./load` montado, variáveis com padrões e `depends_on: traefik`) e as variáveis do simulador comentadas no `.env.example`; verificar que `docker compose config -q` passa, que `docker compose up -d --wait` não inicia o `load` e que `scripts/verify-simulador.sh` passa por completo
- [x] 5.2 Documentar no README (seção "Simulador de carga": pré-requisito do ADMIN via seed, comandos por perfil, variáveis, identificação do tráfego sintético, o aviso sobre CPU compartilhada, como rodar fora do Compose e como zerar os dados) e no `CLAUDE.md` (o simulador fica em `load/`, é verificado por `scripts/verify-simulador.sh`, e rota nova da API que deva receber carga entra numa jornada com a tag `name` no formato de template). Verificar seguindo o README a partir de `docker compose down -v`

## 6. Verificação final

- [x] 6.1 Executar `npm run lint`, `npm test`, `npx tsc --noEmit` e `npm run test:e2e` (a API não mudou; tudo deve continuar passando) e `scripts/smoke-producao-local.sh` seguido de `scripts/verify-simulador.sh` a partir de um ambiente limpo; verificar que tudo passa

## 7. Dados de desenvolvimento

- [x] 7.1 Depois da verificação (os e2e apagam o banco): conferir que `prisma/dev-data.ts` não precisa de dados novos, porque o simulador cria os próprios e não deve misturá-los com os de teste manual; rodar `npm run seed` e verificar o login de `ana@teste.com` com `senhaSegura123`
