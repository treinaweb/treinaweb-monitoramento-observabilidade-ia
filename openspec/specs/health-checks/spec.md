# health-checks Specification

## Purpose

Permite que o balanceador, o orquestrador e o monitoramento saibam se cada instância da API está viva e se pode receber tráfego, sem autenticação e sem expor dados internos.

## Requirements

### Requirement: Liveness da instância
O sistema SHALL expor a rota `GET /health/live`, acessível sem token, que responde `200` com o corpo `{"status": "ok", "instance": <string>}`. `instance` é o nome do host da instância e não pode ser vazio. A rota MUST NOT consultar o banco de dados nem outro serviço externo: ela responde `200` sempre que o processo consegue atender requisições, mesmo com o banco indisponível.

#### Scenario: Instância viva
- **GIVEN** que a API está em execução
- **WHEN** um cliente envia `GET /health/live` sem o cabeçalho `Authorization`
- **THEN** a resposta tem status `200`
- **AND** o corpo tem `status` igual a `"ok"` e `instance` como string não vazia

#### Scenario: Liveness independe do banco
- **GIVEN** que a API está em execução e o banco de dados está indisponível
- **WHEN** um cliente envia `GET /health/live`
- **THEN** a resposta tem status `200` com `status` igual a `"ok"`

### Requirement: Readiness da instância
O sistema SHALL expor a rota `GET /health/ready`, acessível sem token, que verifica se o banco de dados responde a uma consulta. Com o banco disponível, a resposta MUST ter status `200` e corpo `{"status": "ok", "checks": {"database": "up"}}`. Com o banco indisponível, a resposta MUST ter status `503` e corpo `{"status": "error", "checks": {"database": "down"}}`. O corpo MUST NOT conter mensagem de erro do banco, string de conexão, host, usuário ou senha.

#### Scenario: Instância pronta
- **GIVEN** que a API está em execução e o banco de dados responde
- **WHEN** um cliente envia `GET /health/ready` sem o cabeçalho `Authorization`
- **THEN** a resposta tem status `200`
- **AND** o corpo é `{"status": "ok", "checks": {"database": "up"}}`

#### Scenario: Banco indisponível
- **GIVEN** que a API está em execução e a consulta ao banco de dados falha
- **WHEN** um cliente envia `GET /health/ready`
- **THEN** a resposta tem status `503`
- **AND** o corpo é `{"status": "error", "checks": {"database": "down"}}`
- **AND** o corpo não contém a mensagem de erro do banco nem a string de conexão

### Requirement: Rotas de saúde independentes da autenticação
As rotas `GET /health/live` e `GET /health/ready` MUST responder sem token e MUST ignorar o cabeçalho `Authorization`. Um token ausente, inválido ou expirado MUST NOT resultar em `401`. As rotas MUST responder igual em qualquer ambiente, inclusive com `NODE_ENV=production`.

#### Scenario: Token inválido é ignorado
- **GIVEN** que a API está em execução e o banco de dados responde
- **WHEN** um cliente envia `GET /health/ready` com `Authorization: Bearer token-invalido`
- **THEN** a resposta tem status `200`

#### Scenario: Saúde disponível em produção
- **GIVEN** que a API está em execução com `NODE_ENV=production`
- **WHEN** um cliente envia `GET /health/live` sem token
- **THEN** a resposta tem status `200`

### Requirement: Rotas de saúde fora da documentação
As rotas de saúde são de uso da plataforma, não dos clientes da API. Elas MUST NOT constar no documento OpenAPI publicado em `GET /docs-json`. A lista de operações documentadas MUST continuar exatamente a mesma de antes desta mudança.

#### Scenario: Documento OpenAPI sem rotas de saúde
- **GIVEN** que a API está em execução
- **WHEN** um cliente envia `GET /docs-json`
- **THEN** `paths` não contém `/health/live` nem `/health/ready`
