# Proposal

## Why

O Prometheus já coleta, guarda e transforma em alertas as métricas de todas as réplicas, mas só mostra uma consulta por vez, e quem olha precisa saber PromQL. O módulo de observabilidade do curso precisa de painéis prontos, iguais para todos, que respondam rapidamente se a API está bem, qual réplica está mal e o que acontece no helpdesk.

## What Changes

- O ambiente local de produção ganha o Grafana em `http://localhost:3002`, acessível só pela própria máquina e ligado ao Prometheus já existente.
- Três dashboards prontos e versionados no repositório:
  - **Visão geral**: tráfego, erros, latência (com e sem cálculo de senha), réplicas no ar e aptas, alertas.
  - **Instâncias**: tráfego, CPU, memória, event loop e pool do banco por réplica.
  - **Negócio**: fluxo de tickets, transições, tempos até atribuir e fechar, conflitos, comentários, logins e renovações de sessão.
- O arquivo é a fonte de verdade: a interface não salva por cima, e o Grafana não guarda estado em volume.
- Leitura sem login; edição e Explore só com o administrador, cuja senha vem de `GRAFANA_ADMIN_PASSWORD`.
- Os alertas continuam no Prometheus. O Grafana os exibe e os marca nos gráficos, e os painéis usam as mesmas séries e limites dos alertas.
- O Grafana não baixa plugins nem envia telemetria: funciona sem internet e é igual em toda máquina.
- Verificação automatizada que executa toda consulta dos dashboards com o simulador ativo e reprova painel sem dados.

Fora do escopo:
- Loki, Alloy e qualquer visualização de logs (change própria).
- Alertmanager, alertas gerenciados pelo Grafana e envio de notificações.
- Estoque do banco ("tickets abertos agora"), exporter de Postgres ou Postgres como fonte de dados.
- Métricas do k6 e métricas novas na API.

## Capabilities

### New Capabilities
- `metrics-dashboards`: visualização das métricas no ambiente local, com acesso, dashboards versionados, o que cada um mostra e a coerência deles com as séries e os alertas.

### Modified Capabilities

Nenhuma. A coleta, as regras e os alertas (`metrics-monitoring`) não mudam.

## Impact

- **Código da aplicação**: nenhum. Nada em `src/` muda, nem rotas, respostas ou migrations.
- **Ambiente**: `docker-compose.yml` (serviço `grafana`, imagem `grafana/grafana:13.3.1`), `observability/grafana/`, `.env.example` e `scripts/verify-grafana.sh`.
- **Porta nova no host**: `3002`, só em `127.0.0.1`. A padrão do Grafana (3000) é a da API em desenvolvimento, e a 3001 é a do frontend Next.js.
- **Recursos**: cerca de 300 MB de memória e 1,5 GB de imagem.
- **Documentação**: README e `CLAUDE.md`.
