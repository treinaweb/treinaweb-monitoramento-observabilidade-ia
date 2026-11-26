# Proposal

## Why

As réplicas já emitem logs estruturados e correlacionados (`requestId`), mas eles ficam espalhados no Docker de cada container: investigar uma requisição exige procurar em todas, e os logs somem quando o container é removido. Os dashboards mostram que algo está errado, sem caminho até o registro que diz por quê.

## What Changes

- O ambiente local de produção ganha o Loki, que armazena os logs por 7 dias, e o Alloy, que os coleta de todas as réplicas, inclusive as que encerram ou falham ao subir.
- Só os logs da API são coletados, por marcação explícita no ambiente. A linha original é guardada inteira, com o horário em que foi emitida.
- Busca por serviço, instância e nível e, dentro deles, por requisição, usuário, evento, rota, status, componente e ticket.
- Novo dashboard **Logs** no Grafana, sem login: filtros, volume por nível, eventos e as linhas. O `requestId` de uma linha leva à requisição inteira, em todas as réplicas.
- Caminho da métrica ao log: da Visão geral para os erros e de Instâncias para os logs da instância, no mesmo período.
- O Prometheus passa a coletar o Loki e o Alloy: o alerta `TargetDown` avisa quando a coleta de logs para.
- Verificação automatizada no ambiente real, inclusive de que nenhum dado proibido chega ao armazenamento.

Fora do escopo:
- Logs do Traefik e do Postgres. O do Postgres escreve o e-mail num cadastro duplicado (`DETAIL: Key (email)=(...)`) e o access log do Traefik traz IP e URL.
- Alertas e contadores derivados de logs: continuam no Prometheus, onde já existem e têm testes.
- Tracing e envio de logs pela própria aplicação.
- Rotação dos arquivos de log do Docker.

## Capabilities

### New Capabilities
- `log-aggregation`: coleta, armazenamento e consulta dos logs da API no ambiente local, com o que é coletado, por quais campos se busca, o que nunca se perde nem se expõe e por quanto tempo fica guardado.

### Modified Capabilities
- `metrics-dashboards`: quarto dashboard (Logs), navegação da métrica ao log e proteção dos logs contra escrita e exclusão pelo visitante.
- `metrics-monitoring`: coleta das métricas do coletor e do armazenamento de logs.

## Impact

- **Código da aplicação**: nenhum. Nada em `src/`, rotas, respostas ou migrations.
- **Ambiente**: `docker-compose.yml` (serviços `loki` e `alloy`, dois volumes, label no serviço `api`), `observability/loki/`, `observability/alloy/`, `observability/grafana/` (fonte de dados, dashboard e links), `observability/prometheus/prometheus.yml` e os testes de alerta.
- **Verificação**: `scripts/verify-loki.sh` (novo), `scripts/check-dashboards.mjs` e `scripts/verify-grafana.sh`.
- **Portas novas no host**: `12345` (interface do Alloy), só em `127.0.0.1`. O Loki não publica porta.
- **Segurança**: o Alloy lê o socket do Docker, como o Prometheus e o Traefik; aceitável só neste ambiente local.
- **Recursos**: cerca de 100 MB de memória em repouso (até 250 MB cada um no `ramp`) e 900 MB de imagens.
- **Documentação**: README e `CLAUDE.md`.
