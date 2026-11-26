# Tasks

Cada grupo escreve a verificação antes da implementação, e cada cenário da spec aparece nos scripts com o mesmo nome. Há um ambiente `treinadesk` em uso nesta máquina: combine com a pessoa antes de pará-lo, e use um projeto Compose isolado (`-p treinadesk-verify`) para verificar. As portas impedem os dois ao mesmo tempo.

## 1. Preparação

- [x] 1.1 Verificar o ponto de partida: `npm test`, `npx tsc --noEmit`, `npm run lint` e `scripts/verify-grafana.sh --static` passam; portas `12345` e as do ambiente livres; imagens `grafana/loki:3.7.10` e `grafana/alloy:v1.22.0` disponíveis
- [x] 1.2 Com o ambiente isolado no ar, `scripts/verify-metrics.sh`, `scripts/verify-logs.sh` e `scripts/verify-grafana.sh` terminam com código zero antes de qualquer mudança

## 2. Coleta e armazenamento (capability `log-aggregation`, todos os requisitos)

- [x] 2.1 Teste antes da implementação: `scripts/verify-loki.sh` (design D9) com todos os cenários da capability e `trap` que restaura serviços, escala e containers avulsos. Verificar que executa até o fim e falha por falta do pipeline
- [x] 2.2 Criar `observability/loki/loki.yml` e `observability/alloy/config.alloy` (design D1 a D4); verificar com `-verify-config` do Loki, `alloy validate` e `alloy fmt`
- [x] 2.3 Adicionar `loki`, `alloy`, os volumes e o label da `api` ao `docker-compose.yml`, com os avisos, e a fonte de dados `provisioning/datasources/loki.yml` (design D6); verificar com `docker compose config` e que 2.1 passa **Ajuste registrado:** o Grafana só lê fontes de dados ao iniciar (`docker compose restart grafana prometheus` para quem já tinha o ambiente; README e design). Depois do `ramp`, a verificação mostrou releitura completa a cada reinício de réplica: a posição do Alloy usa os labels do alvo, inclusive o IP. Corrigido com `labelkeep`; a repetição residual do último segundo levou a ajustar a spec ("Sem perda nem releitura"), com a sua decisão
- [x] 2.4 Provar que os testes detectam o que prometem: sem o filtro `exited`, "Falha ao subir" falha; com `requestId` como label, "Muitas requisições" falha; com o label de coleta no `postgres`, "Só a API" falha. Desfazer cada um **Ajuste registrado:** dois mutantes sobreviveram de início (réplica que vive 1 a 2 s às vezes coincide com a descoberta; Postgres ocioso não escreve nada). Os testes passaram a usar 3 réplicas que falham e a provocar um erro no Postgres. O mutante de `requestId` como label era equivalente (o `stage.structured_metadata` tira o campo dos labels) e foi refeito. Um quarto mutante, sem `labelkeep`, é pego por "Instância reiniciada"
- [x] 2.5 README: seção "Logs" com a coleta, a interface do Alloy na tabela de endereços, retenção, o que se perde e quando, e o aviso do `docker.sock`. Verificar que os comandos documentados funcionam

## 3. Métricas do pipeline (capability `metrics-monitoring`)

- [x] 3.1 Teste antes da implementação: "Coletor parado" em `observability/prometheus/tests/alerts.test.yml` (o caso que dispara com `job` `alloy` e o que não dispara) e "Pipeline em execução" em `scripts/verify-metrics.sh`. Verificar que o segundo falha; o primeiro deve passar com a regra atual, e é provado alterando-a para `up{job="api"} == 0`
- [x] 3.2 Adicionar os jobs `alloy` e `loki` ao `prometheus.yml` (design D5); verificar com `promtool check config`, `promtool test rules` e 3.1

## 4. Verificador dos dashboards (capability `metrics-dashboards`: "Leitura sem login", "Dashboards versionados", "Independência da internet")

- [x] 4.1 Teste antes da implementação: em `scripts/verify-grafana.sh`, Logs em `EXPECTED_TITLES` e "Visitante tenta incluir logs" e "Visitante tenta apagar logs"; autotestes do verificador para painel `loki` fora de `logs.json`, painel `prometheus` em `logs.json` e consulta LogQL sem dados. Verificar que falham
- [x] 4.2 Estender `scripts/check-dashboards.mjs` (design D8); verificar que os autotestes passam e que os três dashboards atuais continuam aprovados

## 5. Dashboard Logs e navegação (capability `metrics-dashboards`: "Dashboard Logs", "Filtros do dashboard Logs", "Da métrica ao log", "Dashboards de métricas sem os logs")

- [x] 5.1 Teste antes da implementação: "Uso simulado", "Aviso sobre os números", "Sem filtros", "Requisição", "Nível" e "Armazenamento de logs parado" no `verify-grafana.sh`, e a conferência estática dos links. Verificar que falham
- [x] 5.2 Implementar `logs.json` (design D7); verificar que 5.1 passa, exceto os links
- [x] 5.3 Acrescentar os links em `visao-geral.json` e `instancias.json`; verificar que 5.1 passa inteiro
- [x] 5.4 No navegador, sem login e com o simulador ativo: "Da Visão geral", "De uma instância" e "De uma linha à requisição", cada filtro, linhas expandidas legíveis e nenhum "No data" inesperado. Se algum link não funcionar, aplicar a alternativa do design D10 e registrar aqui o que foi ajustado **Ajuste registrado:** os três links funcionam sem login. Logs ficou sem atualização automática, que fechava a linha aberta; linhas fora do JSON aparecem como "sem nível" (via `label_format`), e não como "Value"

## 6. Documentação

- [x] 6.1 README, seção "Dashboards": o quarto dashboard, o caminho da métrica à requisição, os filtros, exemplos de LogQL para o admin no Explore e por que os números oficiais são os das métricas. Verificar que cada consulta documentada funciona
- [x] 6.2 `CLAUDE.md`: `observability/loki/` e `observability/alloy/`, coleta só por `logs.collect=true` e por que Postgres e Traefik ficam fora, labels finitas e metadados (campo novo de busca entra no `config.alloy`), Loki sem porta, e `verify-loki.sh` obrigatório ao mudar o pipeline ou o formato dos logs. Verificar o diff

## 7. Verificação

- [x] 7.1 Com o ambiente no ar, `scripts/verify-loki.sh`, `scripts/verify-grafana.sh`, `scripts/verify-metrics.sh` e `scripts/verify-logs.sh` terminam com código zero **Resultado:** `verify-loki` (duas vezes seguidas, depois do `ramp`), `verify-grafana`, `verify-metrics` e `verify-logs` com código zero, 200 cenários. O mutante sem `labelkeep`, com uma réplica forçada a voltar com outro IP, falha em "Instância reiniciada" (32 mil linhas relidas)
- [x] 7.2 Rodar o simulador com `PROFILE=ramp` e conferir que não há registros recusados nem descartados (`loki_write_dropped_entries_total` e `loki_discarded_samples_total` em zero) e que as linhas chegam em até 15 segundos. Registrar aqui o volume e a memória do Loki **Resultado:** ~77 mil linhas em 10 min, pico de 210 linhas/s, nenhuma descartada ou recusada, atraso abaixo de 1 s, memória até ~250 MB no Loki e no Alloy, 40 MB no volume
- [x] 7.3 Verificar as restrições: nada alterado em `src/`, `prisma/` e `observability/prometheus/rules/`; `grep -rniE "loki|alloy" src/` não encontra nada; `openspec validate 012-logs-loki --strict` passa
- [x] 7.4 Executar `npm run lint`, `npm test`, `npx tsc --noEmit` e `npm run test:e2e` (apaga o banco de `DATABASE_URL`: use um Postgres descartável se o do `.env` não for de teste); verificar que tudo passa **Ajuste registrado:** e2e e seed (8.1) num Postgres descartável

## 8. Dados de desenvolvimento

- [x] 8.1 Depois da verificação: confirmar que a change não cria entidades nem cenários que exijam dados novos em `prisma/dev-data.ts`; rodar `npm run seed` e verificar que o login de `ana@teste.com` responde `200`
