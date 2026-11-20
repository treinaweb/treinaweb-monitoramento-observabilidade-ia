# Proposal

## Why

O próximo módulo do curso ensina observabilidade e monitoramento (Prometheus, Loki e Grafana) numa aplicação que roda em várias instâncias. Hoje a API só roda como um processo único (`npm run start:dev`). Não há imagem, ambiente com várias réplicas nem rota de saúde, e o encerramento do processo não drena as requisições em andamento.

Esta change cria um ambiente que simula produção localmente: várias instâncias da mesma imagem atrás de um balanceador. Esse ambiente é a base da change de observabilidade que vem a seguir. A aplicação precisa continuar agnóstica de plataforma. O que é específico do ambiente local (descoberta das instâncias, balanceador, orquestração) fica só na camada de infraestrutura, e a mesma imagem precisa rodar sem mudança em outro orquestrador ou numa VM.

## What Changes

- Rotas públicas de saúde: `GET /health/live` (o processo está de pé, sem consultar o banco) e `GET /health/ready` (a instância pode receber tráfego: o banco responde). Elas ficam fora do documento OpenAPI.
- Encerramento gracioso: ao receber `SIGTERM`, a instância para de aceitar conexões novas, conclui as requisições em andamento e fecha as conexões com o banco antes de sair.
- Imagem de contêiner da API (multi-stage, Node 24, usuário não-root, só dependências de produção) e um alvo separado com as ferramentas de migration e seed.
- Ambiente local com Docker Compose que simula produção:
  - PostgreSQL com volume persistente.
  - Migrations aplicadas uma única vez, antes de as instâncias subirem.
  - A API com 3 réplicas por padrão, escaláveis com `--scale`, com limite de CPU e memória por réplica e healthcheck em `/health/ready`.
  - Traefik como balanceador, publicado na porta `8080`. Ele descobre as réplicas sozinho e só envia tráfego às instâncias prontas.
  - Seed opcional, por profile, com os dados de teste para demonstrações.
- Toda a configuração da aplicação continua vindo só de variáveis de ambiente. Nada no código depende de Docker, Traefik ou do Compose.
- Documentação de uso no README (subir, escalar, derrubar uma réplica, seed).
- Fora do escopo, ficando para a change de observabilidade: métricas, logs estruturados, request id, Prometheus, Loki, Grafana e Alloy. Rate limit também fica de fora.

## Capabilities

### New Capabilities
- `health-checks`: rotas públicas de liveness e readiness que dizem se uma instância está viva e se pode receber tráfego.
- `runtime-environment`: como a aplicação é executada como serviço. Abrange a configuração só por variáveis de ambiente, o encerramento gracioso, a execução de várias instâncias atrás de um balanceador e a aplicação das migrations antes de as instâncias receberem tráfego.

### Modified Capabilities
<!-- Nenhuma. As rotas de saúde não entram no documento OpenAPI, então a lista exata de operações da spec api-docs continua válida. -->

## Impact

- **Código**: `src/main.ts` (shutdown hooks); `src/prisma/prisma.service.ts` (o pool passa a fechar depois que as requisições em andamento terminam); novo módulo `src/health/` (controller público e verificação do banco); `src/app.module.ts`.
- **Novos arquivos de infraestrutura**: `Dockerfile`, `.dockerignore`, `docker-compose.yml` e um script de smoke test do ambiente.
- **Testes**: e2e das rotas de saúde; o e2e de documentação confirma que `/health/*` não aparece no OpenAPI.
- **Dependências**: nenhuma dependência npm nova. Para rodar o ambiente local, a máquina precisa de Docker com o plugin Compose v2.
- **Documentação**: README (seção do ambiente com réplicas) e `.env.example` (variáveis usadas pelo Compose).
- **Sem impacto** no contrato das rotas existentes, na execução local via `npm run start:dev` nem no deploy na Vercel.
