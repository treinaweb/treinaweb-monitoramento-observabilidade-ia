# Tasks

Cada grupo escreve a verificação antes da implementação. O `scripts/verify-grafana.sh` cresce grupo a grupo e cada cenário da spec aparece nele com o mesmo nome. Se o ambiente da máquina tiver dados a preservar, use um projeto Compose isolado (`-p treinadesk-verify`).

## 1. Preparação

- [x] 1.1 Verificar o ponto de partida: `npm test`, `npx tsc --noEmit` e `npm run lint` passam; `docker compose up -d --wait --build` e `scripts/verify-metrics.sh` terminam com código zero **Ajuste registrado:** tudo executado no projeto isolado `treinadesk-verify`, porque havia um volume `treinadesk_prometheusdata` na máquina
- [x] 1.2 Confirmar que a porta `3002` está livre e que `grafana/grafana:13.3.1` está disponível (`docker pull`)

## 2. Servidor, acesso e provisionamento (requisitos "Servidor de dashboards no ambiente local", "Independência da internet", "Leitura sem login", "Administrador do servidor de dashboards", "Dashboards versionados")

- [x] 2.1 Teste antes da implementação: `scripts/verify-grafana.sh` com as etapas 2 e 3 do design D8 e todos os cenários dos cinco requisitos, mais "Regras visíveis"; `trap` que restaura serviços, senha e arquivos temporários. Verificar que executa até o fim e falha em todos os cenários por falta do servidor **Ajuste registrado:** "nenhuma tentativa" passava no vazio (sem container não há log) e passou a exigir que o servidor tenha subido; o rascunho é conferido pelo `uid`, porque a busca do Grafana leva até 1 min para listar o que a interface cria; a senha é conferida por `POST /login`, porque com senha errada o basic auth segue como visitante
- [x] 2.2 Criar `observability/grafana/provisioning/` (design D2) e os três JSONs mínimos, só com `uid`, título, tag e links; verificar que cada um é JSON válido **Ajuste registrado:** os links entraram junto com os painéis (4.2, 5.2 e 6.2), cobrados pela etapa estática
- [x] 2.3 Adicionar o serviço `grafana` ao `docker-compose.yml` (design D1), com o aviso sobre o acesso anônimo e as variáveis citadas no cabeçalho do arquivo, e `GRAFANA_ADMIN_PASSWORD` no `.env.example`; verificar com `docker compose config` e que 2.1 passa **Ajuste registrado:** `GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH` levava o visitante a um `403`; trocado por `GF_USERS_HOME_PAGE` (design D1 atualizado)
- [x] 2.4 README: endereço na tabela, porta, acesso anônimo e admin, e o que se perde na recriação. Verificar que os comandos documentados funcionam

## 3. Verificação das consultas (requisitos "Verificação dos dashboards", "Painéis explicados")

- [x] 3.1 Confirmar que `POST /api/ds/query` resolve `$__rate_interval` e `$__range` no backend (o `executedQueryString` da resposta traz a duração); se não resolver, substituí-los no script e corrigir o design D8
- [x] 3.2 Implementar as etapas 1, 4 e 5 do design D8, com `--static` para rodar só a primeira; verificar por autoteste "Métrica inexistente", "Arquivo inválido" e "Painel sem descrição" (cada um reprova, com dashboard e painel ou arquivo na mensagem) e que um dashboard sem painéis também reprova **Ajuste registrado:** a lógica ficou em `scripts/check-dashboards.mjs` (design D8 atualizado); o simulador roda com `SUMMARY_DIR=/tmp`, para não depender da permissão de `load/results`

## 4. Visão geral (requisitos "Dashboard Visão geral", "Coerência com os alertas")

- [x] 4.1 Teste antes da implementação: no script, "Tráfego normal", "Sem tráfego" (consulta vazia e `noValue` igual a "sem tráfego"), "Nenhuma instância apta", "Nenhuma instância no ar", "Mesma série e mesmo limite" e "Alerta disparado" (reutilização de refresh token). Verificar que falham
- [x] 4.2 Implementar `visao-geral.json` (design D4 a D6); verificar que 4.1 passa e que trocar o limite de um alerta numa cópia de `alerts.yml` reprova "Mesma série e mesmo limite"

## 5. Instâncias (requisito "Dashboard Instâncias")

- [x] 5.1 Teste antes da implementação: "Três instâncias" (cada consulta devolve todas), "Uma instância escolhida" e "Escalar" (valores da variável após `--scale api=5`). Verificar que falham
- [x] 5.2 Implementar `instancias.json` (design D6); verificar que 5.1 passa e que nenhuma consulta tem um `instance` fixo

## 6. Negócio (requisito "Dashboard Negócio")

- [x] 6.1 Teste antes da implementação: "Uso simulado", "Ticket aberto" (10 tickets pela API) e "Ticket resolvido" (as consultas de fechados selecionam só `to="CLOSED"`). Verificar que falham
- [x] 6.2 Implementar `negocio.json` (design D4 a D6); verificar que 6.1 passa e que nenhum título ou descrição apresenta o fluxo como total existente

## 7. Documentação

- [x] 7.1 README, seção "Dashboards": o que cada um responde, como ler (janela de 2 min, "sem tráfego", valores fracionados, tempos vazios com pouco uso, `HighLoginFailureRate` com o simulador), como editar e exportar (modelo clássico), `scripts/verify-grafana.sh` e o aviso de uso local. Verificar seguindo o fluxo de edição de ponta a ponta numa cópia **Ajuste registrado:** o fluxo de exportação escrito antes não funcionava (a exportação exige salvar, e o _Save_ só oferece V2); README e design trazem o fluxo real, com a ida e volta validada
- [x] 7.2 `CLAUDE.md`: `observability/grafana/`, arquivo como fonte de verdade, `uid` do datasource, regras de gravação nos painéis de 5xx e p95, `or vector(0)` só nas duas contagens de réplicas, e `verify-grafana.sh` obrigatório ao renomear métrica ou mudar painel ou limite de alerta. Verificar o diff

## 8. Verificação

- [x] 8.1 Revisão visual no navegador, com o simulador em `steady` e depois em `ramp`: os três dashboards sem login, sem "No data" inesperado, unidades e legendas corretas, anotações de alerta visíveis e links entre dashboards funcionando. Registrar aqui o que foi ajustado **Ajuste registrado:** limites suaves nos eixos (o 5xx ia a 10000% e as linhas de limite ficavam fora), base neutra para "sem tráfego" (aparecia em verde), títulos curtos, números inteiros em Negócio ("6 K"), cor fixa por instância, degraus em "Banco disponível" e descrição dos mapas de calor. No `ramp`, os painéis mostraram pool em 100%, 105 operações à espera, 5xx de 1,2% e p95 de 1,6 s. Os retoques finais (inteiros e cores) foram conferidos só pela verificação automática
- [x] 8.2 Com o ambiente no ar, `scripts/verify-grafana.sh`, `scripts/verify-metrics.sh` e `scripts/verify-logs.sh` terminam com código zero
- [x] 8.3 Verificar as restrições: nada alterado em `src/`, `prisma/` e `observability/prometheus/`; `grep -rniE "grafana" src/` não encontra nada; `openspec validate 011-dashboards-grafana --strict` passa
- [x] 8.4 Executar `npm run lint`, `npm test`, `npx tsc --noEmit` e `npm run test:e2e` (apaga o banco de `DATABASE_URL`: use um Postgres descartável se o do `.env` não for de teste); verificar que tudo passa **Ajuste registrado:** e2e e seed (9.1) num Postgres descartável: o do `.env` não estava no ar

## 9. Dados de desenvolvimento

- [x] 9.1 Depois da verificação: confirmar que a change não cria entidades nem cenários que exijam dados novos em `prisma/dev-data.ts`; rodar `npm run seed` e verificar que o login de `ana@teste.com` responde `200`
