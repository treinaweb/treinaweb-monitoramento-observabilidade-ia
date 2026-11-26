# log-aggregation Specification

## Purpose

Define como o ambiente local reúne os logs de todas as instâncias da API num só lugar: o que é coletado, por quais campos se busca, por quanto tempo fica guardado e o que nunca se perde, se repete ou se expõe.

## Requirements

### Requirement: Coleta dos logs de todas as instâncias
O ambiente local de produção SHALL coletar, desde a inicialização, os logs de todas as instâncias da API num único armazenamento. Um registro MUST estar disponível para consulta em até 15 segundos após a emissão. Instâncias adicionadas MUST ser reconhecidas sem reinício nem mudança de configuração.

#### Scenario: Três instâncias
- **GIVEN** que o ambiente local está em execução com 3 instâncias
- **WHEN** 12 requisições são atendidas pelo balanceador
- **THEN** em até 15 segundos a consulta dos logs da API devolve os registros das 12, com 3 valores distintos de `instance`

#### Scenario: Instância igual à dos logs e das métricas
- **WHEN** os registros de uma instância são consultados
- **THEN** o `instance` do armazenamento é igual ao do próprio registro e ao da série `up{job="api"}`

#### Scenario: Escalar
- **GIVEN** 3 instâncias em coleta
- **WHEN** o ambiente é escalado para 5
- **THEN** em até 30 segundos há registros das 5 instâncias

### Requirement: Coleta só do que foi marcado
Só containers marcados explicitamente para coleta MUST ter os logs coletados, e no ambiente local só a API MUST estar marcada. O código e a imagem da aplicação MUST NOT conhecer o coletor nem o armazenamento.

#### Scenario: Só a API
- **GIVEN** que o ambiente local está em execução e recebeu tráfego
- **WHEN** os serviços presentes no armazenamento são listados
- **THEN** o único é `api`

### Requirement: Instâncias que encerram ou falham
Os registros emitidos no encerramento de uma instância MUST ser coletados, assim como os de uma instância que termina logo após iniciar.

#### Scenario: Encerramento
- **GIVEN** uma instância em coleta
- **WHEN** ela é parada
- **THEN** em até 30 segundos o último registro que ela emitiu está disponível para consulta

#### Scenario: Falha ao subir
- **WHEN** uma instância da API é iniciada com `LOG_LEVEL` inválida e termina
- **THEN** em até 30 segundos o registro `fatal` dela está disponível para consulta

### Requirement: Registro íntegro
A linha guardada MUST ser idêntica à emitida e o horário dela MUST ser o do campo `time` do registro. Uma linha que não é JSON MUST ser guardada, sem nível, com o horário em que foi emitida. O coletor MUST NOT descartar registros por nível.

#### Scenario: Linha idêntica
- **WHEN** um registro é consultado no armazenamento e na saída da instância
- **THEN** as duas linhas são iguais
- **AND** o horário no armazenamento é igual ao campo `time`

#### Scenario: Linha que não é JSON
- **WHEN** um container marcado para coleta emite uma linha de texto
- **THEN** a linha está disponível para consulta, sem nível

### Requirement: Busca por campos
Os registros MUST poder ser selecionados por serviço, instância e nível e, dentro da seleção, filtrados por `requestId`, `userId`, `event`, `route`, `status`, `context` e `ticketId`. Um registro sem um desses campos MUST continuar selecionável pelos demais.

#### Scenario: Requisição inteira
- **GIVEN** um ticket criado com `X-Request-Id: verify-012`
- **WHEN** os registros com esse `requestId` são consultados
- **THEN** são devolvidos o evento `ticket.created` e o registro da requisição, e nenhum outro

#### Scenario: Evento e status
- **WHEN** os registros com `event` `auth.login.failed` e os com `status` `404` são consultados
- **THEN** cada consulta devolve só registros com esse valor

### Requirement: Índice com valores finitos
Só serviço, instância e nível MUST identificar os fluxos de registros. Identificadores de requisição, usuário ou ticket MUST NOT criar fluxos.

#### Scenario: Muitas requisições
- **GIVEN** 100 requisições com `requestId` diferentes
- **WHEN** os rótulos dos fluxos são listados
- **THEN** há só `instance`, `level` e `service`
- **AND** o número de fluxos por instância não passa de 7

### Requirement: Sem perda nem releitura
Os registros emitidos enquanto o coletor está parado MUST ser coletados quando ele volta, mesmo recriado, e os emitidos em até 1 minuto de ausência do armazenamento MUST ser entregues quando ele volta. Depois de um reinício do coletor ou de uma instância, MUST ser reenviado no máximo o que a instância emitiu no último segundo antes dele; só esses registros MAY aparecer repetidos.

#### Scenario: Coletor recriado
- **GIVEN** o coletor removido e 20 requisições atendidas nesse intervalo
- **WHEN** o coletor é criado de novo
- **THEN** em até 30 segundos cada uma das 20 tem exatamente um registro de requisição no armazenamento

#### Scenario: Instância reiniciada
- **GIVEN** instâncias com milhares de registros coletados, o último segundo de cada uma com poucos registros
- **WHEN** elas são reiniciadas
- **THEN** o coletor reenvia no máximo os registros desse último segundo
- **AND** os registros anteriores a ele aparecem uma única vez

#### Scenario: Armazenamento parado
- **GIVEN** o armazenamento parado há 30 segundos e 20 requisições atendidas nesse intervalo
- **WHEN** ele volta
- **THEN** em até 1 minuto cada uma das 20 tem exatamente um registro de requisição no armazenamento

### Requirement: Retenção
Os registros MUST ser guardados por 7 dias e MUST sobreviver à recriação do armazenamento. Os mais antigos MUST ser apagados automaticamente.

#### Scenario: Armazenamento recriado
- **GIVEN** registros armazenados
- **WHEN** o armazenamento é recriado sem apagar o volume
- **THEN** os registros continuam disponíveis para consulta

#### Scenario: Período configurado
- **WHEN** a configuração em uso do armazenamento é lida
- **THEN** a retenção está ligada e é de 7 dias

### Requirement: Dados proibidos no armazenamento
O armazenamento MUST NOT conter nenhum dado proibido nos logs da API, em linhas, rótulos ou campos de busca.

#### Scenario: Fluxo completo
- **GIVEN** que um cliente se cadastrou, fez login, renovou a sessão, criou um ticket, comentou e fez logout, com valores únicos em cada campo
- **WHEN** o armazenamento é consultado por cada valor
- **THEN** nenhum registro contém a senha, o e-mail, o nome, os tokens, o título, a descrição ou o texto do comentário
- **AND** o evento `ticket.created` desse fluxo está presente

### Requirement: API independente da coleta
A falha ou a ausência do coletor ou do armazenamento MUST NOT impedir a API de iniciar nem de atender. Os dois MUST iniciar sem acesso à internet e MUST NOT enviar telemetria.

#### Scenario: Coleta parada
- **GIVEN** que o coletor e o armazenamento estão parados
- **WHEN** um cliente envia `GET /health/ready` pela porta `8080`
- **THEN** a resposta tem status `200`

#### Scenario: Sem telemetria
- **WHEN** a configuração em uso dos dois é lida
- **THEN** o envio de telemetria está desligado

### Requirement: Exposição restrita
O armazenamento MUST NOT publicar porta no host. A interface do coletor MUST ficar acessível só pela própria máquina, em `http://localhost:12345`. Nenhum dos dois MUST ser encaminhado pelo balanceador.

#### Scenario: Portas
- **WHEN** as portas publicadas pelo coletor e pelo armazenamento são listadas
- **THEN** a única é a `12345` do coletor, ligada a `127.0.0.1`

#### Scenario: Interface do coletor
- **WHEN** um cliente da própria máquina envia `GET http://localhost:12345/-/ready`
- **THEN** a resposta tem status `200`
