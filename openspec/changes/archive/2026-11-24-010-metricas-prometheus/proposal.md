# Proposal

## Why

A API já emite logs estruturados, mas não há números contínuos: não se sabe, sem ler logs, a taxa de erro, a latência por rota, se o pool do banco está esgotado, se uma réplica caiu ou quantos tickets são abertos por minuto. O módulo de observabilidade do curso precisa dessas séries e de um lugar que as colete, guarde e transforme em alertas.

## What Changes

- Cada instância passa a expor métricas no formato de texto do Prometheus em `GET /metrics`, numa **porta própria** (`METRICS_PORT`), separada da API. Sem a variável, nada é exposto; um valor inválido impede a inicialização.
- Métricas técnicas: duração das requisições por método, rota e status, requisições em andamento, processo e runtime do Node, pool de conexões e disponibilidade do banco.
- Métricas de domínio: login e renovação de sessão, usuários, categorias, tickets, transições, conflitos, comentários e tempos até a primeira atribuição e até o fechamento.
- Labels só com valores finitos: nenhum id, e-mail ou texto livre.
- O ambiente local ganha o Prometheus (`localhost:9090`): descobre as réplicas sozinho, inclusive ao escalar, identifica cada uma com o mesmo `instance` dos logs e coleta também o balanceador.
- Regras de gravação e 10 alertas versionados, com testes automatizados.

Fora do escopo:
- Grafana, Alertmanager e qualquer envio de notificação.
- Exporters (Postgres, incluindo "tickets abertos agora") e métricas do k6.
- Tracing e OpenTelemetry.
- A correção do `500` por `P2028` sob saturação: a change só o torna visível.

## Capabilities

### New Capabilities
- `application-metrics`: métricas que cada instância da API expõe, como são lidas, o que significam e o que nunca contêm.
- `metrics-monitoring`: coleta das métricas no ambiente local, com descoberta das instâncias, retenção, regras de gravação e alertas.

### Modified Capabilities
- `runtime-environment`: em "Encerramento gracioso", a recusa de conexões novas vale para a porta da API; a de métricas continua legível até a drenagem terminar.

## Impact

- **Código**: novo `src/metrics/`; `src/main.ts`, `src/prisma/prisma.service.ts` (pool próprio), `src/logging/events.ts` e `request-logging.ts`, `TicketsService`. Nenhuma rota, resposta ou migration muda, e o contrato dos logs continua o mesmo.
- **Dependência**: `@prometheus-io/client` 0.16.1 (versão exata). O `prom-client` está descontinuado no npm em favor dele.
- **Ambiente**: `docker-compose.yml` (serviço `prometheus`, volume, métricas do Traefik, labels da `api`), `observability/prometheus/`, `.env.example`, `.dockerignore`, `scripts/verify-metrics.sh`.
- **Portas novas no host**: `9090` (Prometheus, sem autenticação, só em `127.0.0.1`).
- **Documentação**: README e `CLAUDE.md`.
