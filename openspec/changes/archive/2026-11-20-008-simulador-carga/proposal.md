# Proposal

## Why

As próximas etapas configuram métricas, logs e dashboards (Prometheus, Loki e Grafana) no ambiente de produção local da change 007. Sem tráfego, esses painéis ficam vazios. Com tráfego artificial (sempre a mesma URL), eles não ensinam nada.

O curso precisa de um gerador de uso **realista**, que rode sob demanda: usuários de cada papel percorrendo o ciclo de vida dos tickets, com variação de latência, uma parcela controlada de erros de cliente e conflitos de concorrência reais entre réplicas.

## What Changes

- Um simulador de uso da API escrito para o k6. Ele roda como serviço sob demanda no ambiente local (`docker compose --profile load run --rm load`) ou com o k6 instalado, contra qualquer URL da API.
- Três tipos de usuário simulado:
  - **clientes**: a maior parte do tráfego, com chegada por taxa (modelo aberto). Abrem tickets, consultam, respondem e fecham.
  - **atendentes**: equipe fixa que trabalha a fila. Assumem tickets, comentam, publicam notas internas e mudam o status.
  - **administrador**: consultas eventuais.
- Preparação autossuficiente: com as credenciais do ADMIN, o simulador cria os próprios atendentes e categorias se ainda não existirem. Os clientes se cadastram pela rota pública. Não depende dos dados de teste de desenvolvimento.
- Perfis de carga escolhidos por variável de ambiente: `smoke` (verificação curta, falha se algo quebrar), `steady` (volume contínuo), `ramp` (sobe até saturar) e `spike` (pico curto).
- Erros de cliente injetados numa taxa configurável (400, 401, 403, 404, 422). Os conflitos (409) surgem naturalmente quando atendentes disputam o mesmo ticket.
- O tráfego sintético é identificável: `User-Agent` próprio, e-mails `sim-*@carga.local` e títulos de ticket com o prefixo `[sim]`.
- Sessões realistas: login uma vez por usuário simulado e refresh do access token quando expira, em vez de login a cada requisição.
- Documentação de uso no README.
- Fora do escopo:
  - envio das métricas do k6 ao Prometheus (fica para a change de observabilidade);
  - limpeza dos dados sintéticos (a API não tem rotas de exclusão; `docker compose down -v` zera o ambiente);
  - qualquer mudança na API.

## Capabilities

### New Capabilities
- `load-simulation`: simulador de uso da API. Abrange como ele é configurado, como prepara seus dados, quais jornadas executa, como identifica o tráfego sintético, como injeta erros e quando a execução é considerada bem-sucedida.

### Modified Capabilities
<!-- Nenhuma: a API não muda. -->

## Impact

- **Novos arquivos**: `load/` (script do k6 e módulos auxiliares) e um script de verificação do simulador em `scripts/`.
- **`docker-compose.yml`**: novo serviço `load` (imagem `grafana/k6` com versão fixa, profile `load`).
- **`.gitignore`**: resultados locais do simulador.
- **Documentação**: README (seção do simulador), `.env.example` (variáveis do simulador) e `CLAUDE.md`.
- **Banco do ambiente local**: cada execução cria usuários, tickets e comentários sintéticos, que se acumulam até um `docker compose down -v`.
- **Sem impacto** no código em `src/`, nos testes da API e no deploy.
