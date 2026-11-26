# Design

## Context

Motivação em `proposal.md`. O que molda a solução:

- A API escreve uma linha JSON por registro no stdout, com `time`, `level`, `instance` e `requestId`, sem dado pessoal, por lista de campos (`EVENT_FIELDS`) coberta por testes. O Docker grava em `json-file`, sem rotação.
- O Prometheus já descobre as réplicas por label e define `instance` pelos 12 primeiros caracteres do id, igual ao dos logs.
- Os dashboards são arquivos, o visitante é `Viewer` (sem Explore) e `scripts/check-dashboards.mjs` só aceita o datasource `prometheus`.
- `logEvent` alimenta log e contador: todo evento já é métrica.
- Nada em `src/` conhece a infraestrutura.

### Verificado em testes descartáveis (`loki:3.7.10`, `alloy:v1.22.0`, `grafana:13.3.1`)

| Pergunta | Resultado |
|---|---|
| Alloy parado e recriado, com volume de posições | nenhuma linha perdida ou repetida (com poucas linhas: ver D1) |
| Loki parado por 20 s | nada perdido: o Alloy segura e reenvia |
| Últimas linhas de um container parado | coletadas (3 de 3) |
| Container que termina na hora | não coletado na descoberta padrão; coletado com `status` = `running` e `exited`, sem repetir linhas dos encerrados |
| `stage.timestamp` com `time`, `RFC3339Nano` | horário do registro, não o da coleta |
| Linha que não é JSON | guardada com o horário do Docker, sem `level` (`detected_level="unknown"`) |
| `service_name` | criado pelo Loki; some com `discover_service_name: []` |
| Filtro vazio: `requestId=~".*.*"` e `level=~".*"` | devolvem também as linhas sem o campo |
| Visitante pelo proxy do Grafana | consulta `200`; `push`, `delete` (POST e PUT) e `flush` `403`; `config` `200` |
| Loki com volume nomeado em `/loki`, uid 10001 | grava; pronto em ~17 s |
| Healthcheck no container | Loki não tem shell; Alloy não tem `wget` nem `curl`, mas tem `bash` (`/dev/tcp`) |
| Postgres, e-mail duplicado | `DETAIL: Key (email)=(...) already exists.` e o `STATEMENT` |
| Memória | Loki ~56 MB, Alloy ~45 MB em repouso; até 250 MB cada um no `ramp` (visto na implementação) |

## Goals / Non-Goals

**Goals:**
- A linha guardada é a emitida: o coletor indexa, não reescreve.
- O coletor não é uma segunda barreira de privacidade; a barreira continua na API, e a verificação prova o resultado.
- Um caminho de cliques, sem login, do gráfico à requisição.

**Non-Goals:**
- Alta disponibilidade do Loki ou armazenamento em objeto.
- Métricas a partir de logs (`stage.metrics`, ruler do Loki).

## Decisions

### D1. Alloy lê a API do Docker, por label

`discovery.docker` no socket (`:ro`), `refresh_interval` 5 s, filtros `label=logs.collect=true` e `status` = `running`, `exited`. O label entra só no serviço `api`, ao lado de `prometheus.scrape`. `exited` é o que captura uma réplica que cai ao subir; as posições evitam a releitura.

**Labels estáveis no alvo** (visto na implementação): a posição é guardada por container e pelos labels do alvo, inclusive `__address__`. Reiniciar ou parar um container muda o IP, a chave muda e o log inteiro é relido: depois do `ramp`, 26 mil linhas por réplica, com registros repetidos no Loki (que só descarta os que ainda estão no bloco em memória) e mais de 30 s de atraso. Um `labelkeep` em `__meta_docker_container_id`, `service` e `instance` mantém a chave.

**Precisão de 1 segundo** (visto na implementação, no código do `tailer.go` da 1.22): a posição é o segundo do último registro lido, e o reinício relê esse segundo inteiro. O Loki descarta quase todas as cópias, mas não todas: no pior caso medido, 2 linhas repetidas em 6.000 depois de reiniciar todas as réplicas sob carga. A spec aceita isso só para o último segundo. A alternativa sem repetição, `loki.source.file` com posição em bytes, exige montar `/var/lib/docker/containers`, o que não funciona no Docker Desktop (Mac e Windows); foi recusada por isso.

`loki.source.docker` não exige montar `/var/lib/docker` e não depende do formato dos arquivos.

Alternativas: `loki.source.file` em `/var/lib/docker/containers` (sem metadados do container); driver de log `loki` do Docker (exige plugin no host e trava o container se o Loki falha); envio pela aplicação (proibido por `structured-logging`).

### D2. Labels e metadados

| Destino | Campos | Origem |
|---|---|---|
| label | `service` | label `com.docker.compose.service` |
| label | `instance` | 12 primeiros caracteres do id |
| label | `level` | JSON |
| metadado estruturado | `requestId`, `userId`, `event`, `route`, `status`, `context`, `ticketId` | JSON |

Numa consulta de métrica, os metadados viram séries: `count_over_time` sem agregação passa do limite de 500 séries. Toda consulta de métrica agrega com `sum by` (visto na implementação).

`level` é finito (6 valores e a ausência), então são no máximo 7 fluxos por instância. `requestId` como label criaria um por requisição. `discover_service_name: []` evita o rótulo duplicado.

Sem `stage.output`, `stage.drop` ou `stage.replace`: a linha segue inteira. Campo ausente no JSON não vira metadado. Visto na implementação: o `stage.structured_metadata` retira dos labels o campo que promove, então um campo nos dois blocos não cria fluxo.

### D3. Loki em um processo, sistema de arquivos

`observability/loki/loki.yml`: `auth_enabled: false`, TSDB, schema `v13`, `/loki` no volume `lokidata`, `retention_period: 168h` (igual ao Prometheus) com o compactor ligado (`retention_enabled`, `delete_request_store: filesystem`) e `analytics.reporting_enabled: false`.

Sem porta no host: a consulta passa pelo Grafana, que aplica o papel do visitante; a porta do Loki aceitaria escrita e exclusão de qualquer um. Sem healthcheck no Compose, porque a imagem não tem shell; o `up --wait` considera o container em execução, e os scripts esperam `up{job="loki"}`.

### D4. Serviço `alloy`

`observability/alloy/config.alloy`, com `--disable-reporting`, `--storage.path` no volume `alloydata` e `--server.http.listen-addr=0.0.0.0:12345`, publicado em `127.0.0.1:12345`. A interface mostra o grafo do pipeline, útil na aula, e não altera nada. Healthcheck com `bash` e `/dev/tcp` em `/-/ready`. Roda como root, com o mesmo aviso do `prometheus`. Nada depende dele, e ele não tem `depends_on`.

O volume de posições é o que garante "sem perda nem releitura" na recriação.

### D5. Prometheus vigia o pipeline

Dois jobs estáticos, `alloy` (`alloy:12345`) e `loki` (`loki:3100`). O `TargetDown` (`up == 0`) já cobre os dois: alvo estático não some, ao contrário de uma réplica. Nenhuma regra muda; entram casos em `alerts.test.yml`.

### D6. Fonte de dados Loki

`provisioning/datasources/loki.yml`: `uid: loki`, `editable: false`, e `derivedFields` com `matcherType: label` em `requestId`, apontando para `/d/logs?var-requestId=$${__value.raw}` (o `$$` escapa a interpolação do arquivo). Não usa Explore, que o visitante não tem.

### D7. Dashboard Logs

`dashboards/logs.json`, clássico, `uid: logs`, só com o datasource `loki`.

| Variável | Tipo | Na consulta |
|---|---|---|
| `instance` | `label_values(instance)`, múltipla, todas = `.*` | `instance=~"$instance"` |
| `level` | lista fixa dos 6 níveis, múltipla, todas = `.*` | `level=~"$level"` |
| `route`, `event`, `requestId` | texto | `\| campo=~".*$campo.*"` |
| `text` | texto | `` \|= `$text` `` (literal) |

Os campos de texto em vez de listas: `label_values` não lista metadados, e uma lista de eventos copiada de `events.ts` ficaria desatualizada. O texto livre é literal; nos outros, um `(` solto seria erro de expressão regular, e a descrição avisa.

Sem atualização automática: ela fecharia a linha aberta e moveria a lista.

Painéis: linhas por nível (`sum by (level) (count_over_time(...[$__auto]))`, com `label_format` para as linhas fora do JSON aparecerem como "sem nível"), eventos no tempo (`sum by (event)`, com `event!=""`) e as linhas. As descrições dizem que o número de referência é o das métricas.

Links: Visão geral ganha um link de dashboard para `/d/logs?var-level=error&var-level=fatal&${__url_time_range}`; cada gráfico de Instâncias ganha um link de dados para `/d/logs?var-instance=${__field.labels.instance}&${__url_time_range}`. O atalho por tag entre dashboards já inclui o Logs.

Alternativa: painel de erros na Visão geral. Misturaria fontes e falharia com o Loki fora, na tela que se olha durante um incidente.

### D8. `check-dashboards.mjs` e `verify-grafana.sh`

O verificador passa a aceitar `loki` só em `logs.json` e `prometheus` só nos demais, a executar consultas LogQL (variáveis de texto vazias, `queryType: range`) e a contar linhas de painéis de log. A etapa estática também confere os links do D7, o datasource e o aviso nas descrições. `EXPECTED_TITLES` ganha Logs.

### D9. `scripts/verify-loki.sh`

No padrão dos outros (não apaga volumes, restaura no fim). Consulta o Loki pelo proxy do Grafana. Cada cenário usa um `X-Request-Id` próprio, o que torna as contagens exatas mesmo com outro tráfego.

- "Falha ao subir": três `docker compose run -d --no-deps -e LOG_LEVEL=invalido api`, que herdam os labels; os containers são removidos pelo id no fim. Uma só poderia coincidir com a descoberta mesmo sem `exited`.
- "Só a API": provoca um erro no Postgres e confere que a linha dele não chegou; ocioso, a ausência não provaria nada.
- "Linha que não é JSON": container avulso com `logs.collect=true` e `com.docker.compose.service=api`, para não criar outro `service`.
- "Dados proibidos": fluxo completo com valores únicos e busca `{service=~".+"} |= valor`, com controle positivo pelo `requestId`.
- "Instância reiniciada": compara as linhas enviadas pelo Alloy (`loki_write_sent_entries_total`) com as escritas pelas réplicas. Contar no Loki não basta: ele esconde parte da releitura.
- "Sem perda nem releitura": 20 requisições com o Alloy removido, e 20 com o Loki parado.

### D10. Links conferidos no navegador

Os links dependem do Grafana no navegador (`derivedFields` com metadado, `${__field.labels.instance}`, `${__url_time_range}`), o que os testes descartáveis não cobriram. A tarefa 5.4 os conferiu sem login: os três funcionam, e a alternativa abaixo não foi necessária. Se o link por `derivedFields` não funcionar em painel de dashboard, a alternativa é um link de dados no campo `requestId` do próprio painel, com o mesmo comportamento da spec.

## Risks / Trade-offs

- [Mais um processo root com o `docker.sock`] → só local, `:ro`, aviso no Compose e no README.
- [Outro container marcado pode trazer dado pessoal] → coleta por marcação explícita; a verificação reprova outro `service` e os valores proibidos; o `CLAUDE.md` registra o motivo de o Postgres ficar fora.
- [Registros do último segundo antes de um reinício podem aparecer duas vezes] → limitado pela spec e medido por "Instância reiniciada"; documentado no README.
- [Loki fora por mais que as tentativas do Alloy (minutos) perde registros] → a spec garante 1 minuto; `TargetDown` avisa; as linhas continuam no Docker.
- [Coletor fora e container removido nesse intervalo: registros perdidos] → inerente à leitura pelo Docker; documentado.
- [Dois ambientes Compose: o Alloy vê os containers do outro] → as portas já impedem os dois juntos; documentado, como no Prometheus.
- [O Docker entrega também o stderr: avisos do Node e um erro fora do logger entram como texto, fora da lista de campos da API] → hoje só há avisos do runtime (`DeprecationWarning`), sem dado pessoal; a verificação busca os valores proibidos em todas as linhas.
- [`LOG_LEVEL=warn` esvazia o dashboard] → as descrições dizem; as métricas continuam.
- [Retenção só age no ciclo do compactor] → registros podem durar algumas horas além de 7 dias.
- [Expressão regular inválida num filtro mostra erro] → descrição; o texto livre é literal.
- [Arquivos `json-file` sem rotação crescem] → já existia; fora do escopo.

## Migration Plan

Sem migration de banco. `docker compose up -d --wait` sobe `loki` e `alloy` e recria a `api` (label). `grafana` e `prometheus` leem a fonte de dados e os alvos novos ao iniciar: se já estavam no ar, `docker compose restart grafana prometheus`. Na primeira vez, o Alloy lê o que o Docker ainda guarda dos containers marcados. Para voltar, reverter os commits, `docker compose up -d --remove-orphans` e, se desejado, remover `lokidata` e `alloydata`.
