# Proposal

## Why

A API roda em várias réplicas, mas quase não gera logs: só o boot do NestJS e o stack trace, em texto multilinha, dos erros 500. Não há registro de requisições, de falhas de login, de reutilização de refresh token nem da queda do banco. Também não há como ligar um erro à requisição, ao usuário ou à instância que o causou.

O módulo de observabilidade do curso precisa de logs que uma ferramenta consiga coletar, filtrar e agregar. Esta change entrega essa fonte; a coleta vem em uma change posterior.

## What Changes

- Todo log da aplicação, do boot ao encerramento, passa a ser uma linha JSON no stdout, com hora, nível, instância e mensagem, em todos os ambientes.
- Nível configurável por `LOG_LEVEL` (padrão `info`). Um valor inválido impede a inicialização.
- Uma linha por requisição HTTP, inclusive as recusadas antes de chegar à rota (`401`, `403`, rota inexistente, JSON malformado) e as canceladas pelo cliente. Sondas de saúde com sucesso não aparecem no nível padrão.
- Identificador de requisição: aceito em `X-Request-Id` quando tem formato válido, gerado nos demais casos, devolvido no mesmo header e presente em todas as linhas da requisição.
- Eventos de autenticação, usuários, categorias, tickets, comentários e disponibilidade do banco, com nomes e campos estáveis.
- Proteção de dados: nenhum log contém senha, hash, token, e-mail, nome, IP nem o texto de tickets e comentários. Erros do banco são registrados sem os argumentos da consulta.

Fora do escopo:
- Coleta, armazenamento e visualização (Loki, Alloy, Grafana) e logs do Traefik e do Postgres.
- Métricas e tracing.
- IP do cliente: é dado pessoal, e atrás do balanceador exige definir o proxy confiável.
- A saída dos scripts de seed e do simulador de carga, que não são a aplicação.

## Capabilities

### New Capabilities
- `structured-logging`: formato, conteúdo, correlação, eventos e proteção de dados dos logs emitidos pela API.

### Modified Capabilities

Nenhuma. As respostas HTTP mantêm status e corpo. O header `X-Request-Id` e a variável `LOG_LEVEL` são definidos na capability nova.

## Impact

- **Código**: novo `src/logging/`; `src/main.ts`; services de `auth`, `users`, `categories`, `tickets` e `comments`; `src/health/`; `src/prisma/prisma.service.ts`.
- **API**: todas as respostas ganham o header `X-Request-Id`. O documento OpenAPI não muda.
- **Dependências**: `pino` em produção e `pino-pretty` em desenvolvimento, para leitura no terminal.
- **Infra**: `LOG_LEVEL` repassada ao serviço `api` do Compose e documentada no `.env.example`.
- **Operação**: quem lê `docker compose logs api` passa a ver JSON.
- **Banco**: sem mudança de schema.
