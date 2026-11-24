# Tasks

Cada grupo escreve os testes antes da implementação. Os e2e apagam o banco de `DATABASE_URL`: rode-os num Postgres descartável se o do `.env` não for de teste.

## 1. Preparação

- [x] 1.1 Verificar o ponto de partida: `npm test`, `npx tsc --noEmit`, `npm run lint` e `npm run test:e2e` passam antes de qualquer mudança
- [x] 1.2 Instalar `@prometheus-io/client@0.16.1` com versão exata; verificar que o lockfile só ganha essa árvore e que `npm ci --omit=dev --omit=optional` em diretório temporário instala um pacote que carrega

## 2. Porta de métricas (requisitos "Exposição em porta própria", "Porta de métricas inválida", "Leitura sem efeito sobre a API", "Processo e runtime")

- [x] 2.1 Teste antes da implementação: `src/metrics/metrics-port.spec.ts` (ausente, vazia, válida, `abc`, `0`, `65536`, `1.5`; o erro cita `METRICS_PORT`). Verificar que falha por falta do módulo
- [x] 2.2 Teste antes da implementação: `test/metrics.e2e-spec.ts` com "Leitura das métricas", "Métricas desligadas", "Métricas fora da porta da API", "Rotas da API fora da porta de métricas", "Leitura não contada nem registrada", "Leitura com o banco indisponível" e "Métricas do processo presentes"; criar `test/support/metrics.ts` (ler o valor de uma série e calcular diferença entre leituras). Verificar que falha
- [x] 2.3 Implementar `registry.ts`, `metrics-port.ts`, `metrics-server.ts` e `metrics.module.ts` (design D1 e D2); verificar que 2.1 passa, que os cenários da 2.2 passam exceto os que citam `http_request_duration_seconds`, e que a biblioteca só é importada em `registry.ts`
- [x] 2.4 Integrar no `main.ts`; com `npm run build`, verificar manualmente "Valor inválido" e "Porta em uso" (linha `fatal` em JSON, saída diferente de zero) e que sem `METRICS_PORT` nenhuma porta extra é aberta
- [x] 2.5 Documentar `METRICS_PORT` no `.env.example` (comentada); verificar que a API sobe com o arquivo copiado sem alteração

## 3. Requisições (requisitos "Duração das requisições", "Sondas fora da duração", "Requisições em andamento")

- [x] 3.1 Teste antes da implementação: em `test/metrics.e2e-spec.ts`, todos os cenários dos três requisitos (login preso num `PasswordHasher` controlado para "Requisição lenta", "Requisição cancelada" e "Cliente desiste"). Verificar que falham
- [x] 3.2 Extrair `routeTemplate` e `PROBE_ROUTES` para `src/common/http/route-template.ts`; verificar que `npm run test:e2e -- logging` passa sem alteração
- [x] 3.3 Implementar `setupHttpMetrics` (design D4) e chamá-lo no `main.ts` e em `test/support/log-capture.ts`, após `setupLogging`; verificar que 3.1 e os cenários pendentes da 2.2 passam

## 4. Banco (requisitos "Pool de conexões", "Disponibilidade do banco" e "Encerramento gracioso" modificado)

- [x] 4.1 Teste antes da implementação: "Pool esgotado" e "Pool ocioso" no e2e (10 transações interativas retidas e mais uma operação), e "Conexões com o banco encerradas" em `test/shutdown.e2e-spec.ts` (consulta a `pg_stat_activity` por um `application_name` próprio, depois do `app.close()`). Verificar que os do pool falham
- [x] 4.2 Teste antes da implementação: "Queda e volta do banco" em `src/health/health.controller.spec.ts`. Verificar que falha
- [x] 4.3 Implementar o pool próprio no `PrismaService` e os medidores (design D7); verificar que 4.1 passa e que, removendo `disposeExternalPool` temporariamente, "Conexões com o banco encerradas" falha
- [x] 4.4 Teste antes da implementação: "Leitura com requisição em drenagem" e "Encerramento com a porta de métricas em uso" (conexão keep-alive aberta) em `test/shutdown.e2e-spec.ts`. Verificar que falham **Ajuste registrado:** o fechamento entrou junto com o servidor (2.3), para os e2e não deixarem a porta aberta; em vez de falhar antes, os testes foram provados com mutantes (não fechar, fechar em `onModuleDestroy` e sem `closeAllConnections` falham)
- [x] 4.5 Implementar o fechamento em `onApplicationShutdown` (design D3); verificar que 4.4 passa e que os cenários já existentes do arquivo continuam passando

## 5. Domínio (requisitos "Contadores de autenticação", "de usuários e categorias", "de tickets e comentários", "Contagem só de fatos efetivados", "Contadores iniciados em zero", "Disponibilidade do banco")

- [x] 5.1 Teste antes da implementação: `src/metrics/domain-metrics.spec.ts` ("Primeira leitura", uma série por combinação, transições só as permitidas, cada evento do catálogo no seu contador, erro no contador não propaga). Verificar que falha
- [x] 5.2 Teste antes da implementação: `test/metrics-domain.e2e-spec.ts` com todos os cenários dos três requisitos de contadores e os dois "Log restrito"; "Escrita desfeita" como unitário em `comments.service.spec.ts`. Verificar que falham
- [x] 5.3 Exportar `TRANSITIONS`, implementar `domain-metrics.ts` e a chamada em `logEvent` (design D5); verificar que 4.2, 5.1 e 5.2 passam, que remover uma entrada de `COUNTERS` quebra o `npx tsc --noEmit` e que os testes de logs passam sem alteração

## 6. Tempos do ticket (requisito "Tempos do ticket")

- [x] 6.1 Teste antes da implementação: os três cenários em `test/metrics-domain.e2e-spec.ts` (ticket com `createdAt` recuado) e, em `domain-metrics.spec.ts`, o tempo negativo registrado como `0`. Verificar que falham
- [x] 6.2 Implementar `observeFirstAssignment` e `observeClose` e chamá-las no `TicketsService` (design D6); verificar que 6.1 e `npm run test:e2e -- tickets` passam

## 7. Dados proibidos (requisito "Dados proibidos nas métricas")

- [x] 7.1 Teste: `test/metrics-privacy.e2e-spec.ts` com os dois cenários; verificar que passa e que detecta vazamento (com `ticketId` como label temporária, falha)
- [x] 7.2 Atualizar o `CLAUDE.md`: `src/metrics/`, biblioteca só em `registry.ts`, métrica de evento em `COUNTERS`, labels finitas, `setupHttpMetrics` após `setupLogging`, `disposeExternalPool`, `METRICS_PORT` aberta só pelo `main.ts`. Verificar o diff

## 8. Regras e alertas (requisitos "Regras de gravação", "Formato dos alertas", "Alertas de erro e latência", "de capacidade e disponibilidade", "de segurança")

- [x] 8.1 Teste antes da implementação: `observability/prometheus/tests/recording.test.yml` e `alerts.test.yml`, com todos os cenários e, para cada um dos 10 alertas, um caso que dispara e um que não; verificar que `promtool test rules` (imagem `prom/prometheus:v3.16.0`) falha por falta das regras
- [x] 8.2 Implementar `rules/recording.yml` e `rules/alerts.yml` (design D9); verificar que `promtool check rules` e `promtool test rules` passam

## 9. Ambiente (requisitos "Servidor de métricas no ambiente local", "Coleta de todas as instâncias", "Métricas não expostas ao cliente", "Coleta do balanceador")

- [x] 9.1 Teste antes da implementação: `scripts/verify-metrics.sh` (design D10) com todos os cenários dos quatro requisitos, mais "Regras válidas", "Valor inválido" e "Porta em uso" contra a imagem; restaura serviços e escala, não apaga volumes. Verificar que falha no ambiente atual **Ajuste registrado:** contra o Compose antigo o script falhou em "Ambiente iniciado" e "Três instâncias" e abortou; foi corrigido para relatar todos os cenários
- [x] 9.2 Criar `observability/prometheus/prometheus.yml` e alterar o `docker-compose.yml` (design D8) e o `.dockerignore`; verificar com `docker compose config` e `promtool check config`
- [x] 9.3 Atualizar o README: endereço do Prometheus na tabela, seção "Métricas" (catálogo, `METRICS_PORT`, exemplos de PromQL com `sum` entre réplicas, alertas, calibração, aviso do `docker.sock`, réplica que some e redução proposital). Verificar que cada comando e consulta documentados funcionam
- [x] 9.4 Com as imagens reconstruídas, rodar `scripts/verify-metrics.sh`, `scripts/verify-logs.sh` e o simulador com `PROFILE=smoke`; verificar que os três terminam com código zero. Usar um projeto Compose isolado se for preciso apagar volumes **Ajuste registrado:** executado em projeto isolado (`treinadesk-verify`). A primeira execução mostrou que `ApiInstanceNotReady` nunca dispararia: com o healthcheck do Docker, o Traefik remove a instância e a série some em ~15 s. A regra passou a comparar contagens, com testes pelo traçado real; a spec ganhou a frase sobre instância que deixou de ser registrada. `TargetDown`, `ApiAbsent`, `RefreshTokenReused` e `HighLoginFailureRate` também foram provados com fatos reais
- [x] 9.5 Rodar o simulador com `PROFILE=steady DURATION=5m` e com `PROFILE=spike`; verificar que no `steady` nenhum alerta de latência, erro, pool ou réplica dispara, e registrar aqui os que disparam no `spike` e qualquer limite ajustado **Resultado:** `steady`: nenhum alerta de latência, erro, pool ou réplica disparou (`ApiSlowAuthentication` ficou pendente no aquecimento, p95 de 4,3 s); `HighLoginFailureRate` disparou (47% de recusas: sessões reutilizadas, senhas erradas injetadas). `spike`: só `HighLoginFailureRate`. `ramp` (extra): `ApiSlowAuthentication` e `HighLoginFailureRate`; erros (1,9%), latência (p95 2,3 s) e pool (105 à espera) ficaram pendentes. Nenhum limite foi ajustado

## 10. Verificação

- [x] 10.1 Executar `npm run lint`, `npm test`, `npx tsc --noEmit` e `npm run test:e2e`; verificar que tudo passa
- [x] 10.2 Verificar as restrições: `grep -rniE "docker|traefik|compose" src/` (fora de `generated`) não encontra nada; `openspec validate 010-metricas-prometheus --strict` passa

## 11. Dados de desenvolvimento

- [x] 11.1 Depois da verificação (os e2e apagam o banco): confirmar que a change não cria entidades nem cenários que exijam dados novos em `prisma/dev-data.ts`; rodar `npm run seed` e verificar que o login de `ana@teste.com` responde `200` e aumenta `treinadesk_login_attempts_total{result="succeeded"}` **Ajuste registrado:** o Postgres do `.env` (`localhost:5432`) não estava no ar; e2e e seed rodaram num Postgres descartável
