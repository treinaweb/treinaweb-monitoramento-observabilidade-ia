# Spec Delta

## ADDED Requirements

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
