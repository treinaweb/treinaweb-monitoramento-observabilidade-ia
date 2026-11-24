# Spec Delta

## MODIFIED Requirements

### Requirement: Encerramento gracioso
Ao receber `SIGTERM`, a instância MUST parar de aceitar conexões novas na porta da API, MUST concluir as requisições já em andamento com a resposta que elas teriam normalmente, MUST fechar as conexões com o banco de dados e MUST terminar com código de saída `0`. A porta de métricas, quando aberta, MUST ser fechada só depois que as requisições em andamento terminarem. O sinal MUST chegar ao processo da aplicação mesmo quando ela roda num contêiner.

#### Scenario: Requisição em andamento durante o encerramento
- **GIVEN** que uma instância está processando `POST /auth/login` com credenciais válidas
- **WHEN** a instância recebe `SIGTERM` antes de responder
- **THEN** a requisição recebe status `200` com `accessToken` e `refreshToken`
- **AND** o processo termina com código de saída `0`

#### Scenario: Encerramento de instância ociosa
- **GIVEN** que uma instância está em execução sem requisições em andamento
- **WHEN** a instância recebe `SIGTERM`
- **THEN** o processo termina com código de saída `0` em até 10 segundos

#### Scenario: Encerramento com a porta de métricas em uso
- **GIVEN** uma instância ociosa cuja porta de métricas tem uma conexão mantida aberta por um coletor
- **WHEN** a instância recebe `SIGTERM`
- **THEN** o processo termina com código de saída `0` em até 10 segundos

#### Scenario: Conexões com o banco encerradas
- **GIVEN** uma instância que já consultou o banco
- **WHEN** ela é encerrada
- **THEN** nenhuma conexão aberta por ela permanece no banco
