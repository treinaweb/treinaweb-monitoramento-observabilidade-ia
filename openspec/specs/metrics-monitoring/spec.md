# metrics-monitoring Specification

## Purpose

Define como o ambiente local coleta e guarda as métricas de todas as instâncias da API e do balanceador, e como as transforma em séries prontas para consulta e em alertas.

## Requirements

### Requirement: Servidor de métricas no ambiente local
O ambiente local de produção SHALL incluir um servidor Prometheus, iniciado junto com ele e com interface em `http://localhost:9090`, acessível só pela própria máquina. As séries MUST ser guardadas por 7 dias e MUST sobreviver à recriação do servidor. Falha ou ausência dele MUST NOT impedir a API de atender.

#### Scenario: Ambiente iniciado
- **WHEN** o ambiente local é iniciado com a configuração padrão
- **THEN** `GET http://localhost:9090/-/ready` responde `200`

#### Scenario: Séries preservadas
- **GIVEN** que há séries coletadas
- **WHEN** o servidor de métricas é recriado sem apagar o volume
- **THEN** uma consulta ao período anterior devolve as séries

#### Scenario: Servidor de métricas parado
- **GIVEN** que o servidor de métricas está parado
- **WHEN** um cliente envia `GET /health/live` pela porta `8080`
- **THEN** a resposta tem status `200`

### Requirement: Coleta de todas as instâncias
O servidor MUST coletar, a cada 5 segundos, cada instância da API individualmente, sem passar pelo balanceador, e MUST reconhecer instâncias adicionadas ou removidas sem reinício nem mudança de configuração. A label `instance` MUST ser igual ao `instance` dos logs e de `GET /health/live`.

#### Scenario: Três instâncias
- **GIVEN** que o ambiente local está em execução com 3 instâncias
- **WHEN** a série `up{job="api"}` é consultada
- **THEN** há 3 resultados com valor `1`
- **AND** os valores de `instance` são os mesmos dos logs

#### Scenario: Escalar
- **GIVEN** 3 instâncias em coleta
- **WHEN** o ambiente é escalado para 5
- **THEN** em até 30 segundos `up{job="api"}` tem 5 resultados com valor `1`

#### Scenario: Instância parada
- **GIVEN** 3 instâncias em coleta
- **WHEN** uma é parada
- **THEN** em até 30 segundos `up{job="api"}` tem 2 resultados com valor `1`

### Requirement: Métricas não expostas ao cliente
A porta de métricas das instâncias MUST NOT ser publicada no host nem encaminhada pelo balanceador.

#### Scenario: Métricas pelo balanceador
- **WHEN** um cliente envia `GET /metrics` para a porta `8080`
- **THEN** a resposta tem status `404`

#### Scenario: Porta de métricas no host
- **WHEN** um cliente conecta na porta `9464` do host
- **THEN** a conexão não é atendida por nenhuma instância do ambiente

### Requirement: Coleta do balanceador
O servidor MUST coletar as métricas do balanceador, com requisições e duração por serviço e, para cada instância registrada, se ela está apta a receber tráfego. Uma instância em execução que o balanceador deixou de registrar é inapta.

#### Scenario: Tráfego visto pelo balanceador
- **WHEN** um cliente envia requisições pela porta `8080`
- **THEN** a contagem de requisições do balanceador para a API aumenta

#### Scenario: Instâncias não prontas
- **GIVEN** que o banco de dados foi parado e as instâncias continuam em execução
- **WHEN** as métricas são consultadas
- **THEN** `up{job="api"}` continua `1` e nenhuma instância consta como apta no balanceador

### Requirement: Regras de gravação
O servidor MUST manter séries pré-calculadas com a taxa de requisições por rota, a proporção de respostas `5xx`, o p95 por rota e o p95 das rotas com e sem cálculo de senha. Sem tráfego, a proporção de `5xx` MUST NOT produzir alerta.

#### Scenario: Proporção de erros
- **GIVEN** séries com 100 requisições por minuto, das quais 5 com status `500`
- **WHEN** as regras são avaliadas
- **THEN** a proporção de `5xx` é `0.05`

#### Scenario: Latências separadas
- **GIVEN** séries em que o login leva 2 segundos e as demais rotas 10 milissegundos
- **WHEN** as regras são avaliadas
- **THEN** o p95 das rotas sem cálculo de senha fica abaixo de `0.05`
- **AND** o p95 das rotas com cálculo de senha fica acima de `1`

### Requirement: Formato dos alertas
Cada alerta MUST ter a label `severity` (`critical` ou `warning`) e as anotações `summary` e `description`, em português, dizendo o que ocorre e o que verificar. Todo alerta MUST ter teste automatizado com um caso que dispara e um que não dispara.

#### Scenario: Regras válidas
- **WHEN** a verificação das regras é executada
- **THEN** as regras são aceitas e todos os testes passam

### Requirement: Alertas de erro e latência
O servidor MUST avaliar: `ApiHighErrorRate` (crítico), mais de 1% de `5xx` por 2 minutos; `ApiHighLatency` (aviso), p95 acima de 500 ms por 2 minutos nas rotas sem cálculo de senha; `ApiSlowAuthentication` (aviso), p95 acima de 3 s por 2 minutos em login e cadastros.

#### Scenario: Erros acima do limite
- **GIVEN** 5% de respostas `500` por 5 minutos
- **WHEN** as regras são avaliadas
- **THEN** `ApiHighErrorRate` está disparado

#### Scenario: Erros do cliente
- **GIVEN** 50% de respostas `404` e nenhuma `5xx` por 5 minutos
- **WHEN** as regras são avaliadas
- **THEN** `ApiHighErrorRate` não está disparado

#### Scenario: Login lento não é latência geral
- **GIVEN** login a 4 segundos e as demais rotas a 10 milissegundos por 5 minutos
- **WHEN** as regras são avaliadas
- **THEN** `ApiSlowAuthentication` está disparado e `ApiHighLatency` não

### Requirement: Alertas de capacidade e disponibilidade
O servidor MUST avaliar, como críticos: `DatabasePoolExhausted`, operações à espera de conexão por 1 minuto; `ApiReplicaMissing`, menos instâncias respondendo que o máximo dos últimos 15 minutos por 30 segundos; `ApiAbsent`, nenhuma instância conhecida por 1 minuto; `TargetDown`, alvo sem responder à coleta por 1 minuto; `ApiInstanceNotReady`, instância inapta no balanceador por 30 segundos.

#### Scenario: Réplica derrubada
- **GIVEN** 3 instâncias estáveis por 10 minutos
- **WHEN** uma some por 1 minuto
- **THEN** `ApiReplicaMissing` está disparado

#### Scenario: Escala para cima
- **WHEN** as instâncias passam de 3 para 5
- **THEN** `ApiReplicaMissing` não dispara

#### Scenario: Redução proposital
- **GIVEN** que as instâncias foram reduzidas de 5 para 3
- **WHEN** passam mais de 15 minutos
- **THEN** `ApiReplicaMissing` não está mais disparado

#### Scenario: Todas as instâncias sumiram
- **GIVEN** nenhuma instância conhecida por 20 minutos
- **WHEN** as regras são avaliadas
- **THEN** `ApiAbsent` está disparado

#### Scenario: Pool esgotado
- **GIVEN** operações à espera de conexão por 2 minutos
- **WHEN** as regras são avaliadas
- **THEN** `DatabasePoolExhausted` está disparado

#### Scenario: Instância viva sem banco
- **GIVEN** que o balanceador marca uma instância que responde à coleta como inapta por 1 minuto
- **WHEN** as regras são avaliadas
- **THEN** `ApiInstanceNotReady` está disparado e `TargetDown` não

### Requirement: Alertas de segurança
O servidor MUST avaliar: `RefreshTokenReused` (crítico), qualquer reutilização de refresh token nos últimos 5 minutos; `HighLoginFailureRate` (aviso), mais de 30% de logins recusados em 5 minutos, com pelo menos 20 tentativas.

#### Scenario: Primeira reutilização
- **GIVEN** o contador de reutilizações em `0`
- **WHEN** ele passa a `1`
- **THEN** `RefreshTokenReused` está disparado

#### Scenario: Poucas tentativas
- **GIVEN** 5 logins em 5 minutos, todos recusados
- **WHEN** as regras são avaliadas
- **THEN** `HighLoginFailureRate` não está disparado

#### Scenario: Muitas recusas
- **GIVEN** 100 logins em 5 minutos, 50 recusados
- **WHEN** as regras são avaliadas
- **THEN** `HighLoginFailureRate` está disparado

### Requirement: Coleta do pipeline de logs
O servidor MUST coletar as métricas do coletor e do armazenamento de logs, nos jobs `alloy` e `loki`. A parada de um deles MUST disparar o alerta `TargetDown` com o `job` correspondente.

#### Scenario: Pipeline em execução
- **GIVEN** que o ambiente local está em execução
- **WHEN** as séries `up{job="alloy"}` e `up{job="loki"}` são consultadas
- **THEN** cada uma tem um resultado com valor `1`

#### Scenario: Coletor parado
- **GIVEN** que o coletor de logs não responde à coleta por 2 minutos
- **WHEN** as regras são avaliadas
- **THEN** `TargetDown` está disparado com `job` `alloy`
- **AND** `ApiReplicaMissing` e `ApiAbsent` não estão
