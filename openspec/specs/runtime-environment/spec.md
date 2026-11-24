# runtime-environment Specification

## Purpose

Define como a API roda como serviço, num ambiente que simula produção. A mesma imagem, configurada só por variáveis de ambiente, roda em várias instâncias atrás de um balanceador, encerra sem derrubar requisições e só recebe tráfego depois que o banco está migrado.

## Requirements

### Requirement: Configuração só por variáveis de ambiente
A aplicação MUST obter toda a sua configuração (banco, segredos, porta, validade dos tokens) de variáveis de ambiente. Ela MUST funcionar sem arquivo `.env` quando as variáveis estão definidas no ambiente do processo. A imagem da aplicação MUST NOT conter arquivos `.env` nem segredos. O código da aplicação MUST NOT depender do orquestrador ou do balanceador usados: a mesma imagem MUST rodar sem alteração dentro e fora do ambiente local.

#### Scenario: Execução sem arquivo .env
- **GIVEN** que a imagem da aplicação foi construída a partir do repositório
- **AND** que `DATABASE_URL` e `JWT_ACCESS_SECRET` foram passadas como variáveis de ambiente do processo
- **WHEN** a instância é iniciada
- **THEN** `GET /health/ready` responde `200`

#### Scenario: Imagem sem segredos
- **GIVEN** que existe um arquivo `.env` no diretório do repositório
- **WHEN** a imagem da aplicação é construída
- **THEN** a imagem não contém nenhum arquivo `.env`

#### Scenario: Segredo obrigatório ausente
- **GIVEN** que `JWT_ACCESS_SECRET` não está definida
- **WHEN** a instância é iniciada
- **THEN** o processo termina com código de saída diferente de zero, sem passar a atender requisições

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

### Requirement: Várias instâncias atrás de um balanceador
O ambiente local de produção SHALL executar a API em 3 instâncias por padrão, atrás de um único balanceador publicado na porta `8080` do host. O balanceador MUST distribuir as requisições entre as instâncias e MUST reconhecer instâncias adicionadas ou removidas ao escalar, sem reiniciar e sem alterar configuração. As instâncias MUST NOT ser acessíveis diretamente pelo host, só pelo balanceador.

#### Scenario: Requisições distribuídas entre as instâncias
- **GIVEN** que o ambiente local foi iniciado com a configuração padrão e as instâncias estão prontas
- **WHEN** um cliente envia 12 requisições `GET /health/live` para a porta `8080`
- **THEN** todas as respostas têm status `200`
- **AND** os valores de `instance` nas respostas somam exatamente 3 valores distintos

#### Scenario: Escalar para mais instâncias
- **GIVEN** que o ambiente local está em execução com 3 instâncias
- **WHEN** o ambiente é escalado para 5 instâncias e as novas ficam prontas
- **THEN** 20 requisições `GET /health/live` para a porta `8080` devolvem 5 valores distintos de `instance`

#### Scenario: Instâncias acessíveis só pelo balanceador
- **GIVEN** que o ambiente local está em execução
- **WHEN** um cliente envia `GET /health/live` para a porta `3000` do host
- **THEN** a conexão não é atendida por nenhuma instância do ambiente local

### Requirement: Tráfego só para instâncias prontas
O balanceador MUST enviar requisições apenas às instâncias cuja readiness (`GET /health/ready`) responde `200`. Quando uma instância é parada ou deixa de estar pronta, as requisições MUST continuar sendo atendidas pelas demais.

#### Scenario: Uma instância parada
- **GIVEN** que o ambiente local está em execução com 3 instâncias prontas
- **WHEN** uma instância é parada e um cliente envia, em seguida, 12 requisições `GET /health/live` para a porta `8080`
- **THEN** todas as respostas têm status `200`
- **AND** os valores de `instance` nas respostas somam exatamente 2 valores distintos

### Requirement: Migrations aplicadas antes do tráfego
No ambiente local de produção, as migrations do banco MUST ser aplicadas uma única vez a cada inicialização do ambiente, independentemente do número de instâncias, e MUST terminar antes de qualquer instância da API iniciar. Se as migrations falharem, nenhuma instância da API MUST ser iniciada. As instâncias da API MUST NOT aplicar migrations.

#### Scenario: Banco vazio na primeira inicialização
- **GIVEN** que o banco do ambiente local está vazio
- **WHEN** o ambiente local é iniciado
- **THEN** as tabelas da aplicação existem
- **AND** `POST /users` pela porta `8080` com um cadastro válido responde `201`

### Requirement: Dados de teste opcionais no ambiente local
O ambiente local de produção MUST permitir carregar, sob demanda, o administrador inicial e os dados de teste usados no desenvolvimento, sem que isso aconteça na inicialização padrão.

#### Scenario: Carga dos dados de teste
- **GIVEN** que o ambiente local está em execução
- **WHEN** a carga de dados de teste do ambiente é executada
- **THEN** `POST /auth/login` pela porta `8080` com `{"email": "ana@teste.com", "password": "senhaSegura123"}` responde `200`

#### Scenario: Inicialização padrão sem dados de teste
- **GIVEN** que o banco do ambiente local está vazio
- **WHEN** o ambiente local é iniciado com a configuração padrão
- **THEN** `POST /auth/login` pela porta `8080` com `{"email": "ana@teste.com", "password": "senhaSegura123"}` responde `401`
