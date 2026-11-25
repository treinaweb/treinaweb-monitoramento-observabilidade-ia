# Design

## Context

Motivação em `proposal.md`. O que molda a solução:

- O Prometheus (`observability/prometheus/`, serviço `prometheus`) já coleta as réplicas, o Traefik e a si mesmo a cada 5 s, com regras de gravação em janela de 2 min e 10 alertas testados.
- Os contadores de domínio nascem em zero, mas os histogramas não: a primeira observação de cada série se perde no `rate`.
- A série do Traefik de uma instância inapta some em ~15 s. Réplica parada some da descoberta.
- `HighLoginFailureRate` dispara em `steady`, `spike` e `ramp`: é efeito do simulador.
- Nada em `src/` conhece a infraestrutura.

### Verificado em testes descartáveis (`grafana/grafana:13.3.1`)

| Pergunta | Resultado |
|---|---|
| Sobe sem rede? | Sim, ~5 s |
| Schemas no provisionamento por arquivo | clássico e V2 são carregados (renderização não testada) |
| `allowUiUpdates: false` e `disableDeletion: true` | admin recebe `400` ao salvar e ao excluir |
| JSON inválido | só um erro no log; o Grafana continua saudável e sem o dashboard |
| Arquivo alterado, `updateIntervalSeconds: 10` | aparece em menos de 15 s |
| Anônimo `Viewer` | consulta (`200`), cria dashboard (`403`), lista usuários (`403`), não tem `datasources:explore` |
| Anônimo no proxy do datasource | leitura `200` (inclui `status/config`), `delete_series` `403` |
| `manageAlerts: true` | os 10 alertas aparecem ao anônimo em `/api/prometheus/prometheus/api/v1/rules` |
| Plugins | por padrão tenta instalar vários ao subir; com `GF_PLUGINS_PREINSTALL_DISABLED=true`, nada, e o datasource Prometheus (embutido) funciona |
| Erro de PromQL em `POST /api/ds/query` | `results.A.error` preenchido |
| Memória ociosa | ~270 MB; a imagem não declara volume e roda como uid 472 |

## Goals / Non-Goals

**Goals:**
- Um só caminho para mudar um dashboard: o arquivo.
- Um painel quebrado reprova na verificação, não na aula.
- Painel e alerta nunca divergem.

**Non-Goals:**
- Gerar dashboards por código (Jsonnet, Foundation SDK): são três, e o arquivo exportado pela interface precisa poder voltar ao repositório.
- Testar a aparência automaticamente: a revisão visual é manual (tarefas).

## Decisions

### D1. Serviço `grafana` no Compose

Imagem `grafana/grafana:13.3.1`, porta `127.0.0.1:3002:3000`, healthcheck com `wget` em `/api/health`. Sem `depends_on` nos dois sentidos: o datasource só é consultado ao exibir um painel. Sem volume: todo o estado vem do repositório e das variáveis, e a senha vale a cada recriação (um volume guardaria a primeira para sempre). Se o container for só reiniciado, o estado criado pela interface permanece; a recriação o apaga.

Montagens somente leitura, por **diretório**: `provisioning/datasources`, `provisioning/dashboards` e `dashboards`. Montar arquivo a arquivo quebraria a recarga, porque editores trocam o inode. Só esses dois subdiretórios de `provisioning` são montados, para preservar os demais da imagem.

Variáveis: anônimo ligado como `Viewer`, `GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_ADMIN_PASSWORD:-troque-esta-senha}`, `GF_PLUGINS_PREINSTALL_DISABLED`, `GF_ANALYTICS_REPORTING_ENABLED`, `GF_ANALYTICS_CHECK_FOR_UPDATES`, `GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES`, `GF_NEWS_NEWS_FEED_ENABLED`, `GF_SECURITY_DISABLE_GRAVATAR` e `GF_USERS_HOME_PAGE=/d/visao-geral`. Visto na implementação: `GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH` redireciona para um dashboard interno (`default-home-dashboard`) que responde `403` ao anônimo.

Alternativas: login obrigatório (atrito na aula sem ganho: o Prometheus ao lado já é aberto em `127.0.0.1`); anônimo `Admin` (o aluno alteraria o datasource sem perceber); publicar pelo Traefik (exporia o Grafana na rede, como a 8080).

### D2. Provisionamento

- `provisioning/datasources/prometheus.yml`: `uid: prometheus` fixo, referenciado por todos os painéis; `timeInterval: 5s` (igual à coleta, para o `$__rate_interval` ser correto); `httpMethod: POST`; `manageAlerts: true`; `editable: false`.
- `provisioning/dashboards/treinadesk.yml`: pasta `TreinaDesk` (`folderUid: treinadesk`), `allowUiUpdates: false`, `disableDeletion: true`, `updateIntervalSeconds: 10`.
- `dashboards/visao-geral.json`, `instancias.json`, `negocio.json`, com `uid` igual ao nome do arquivo, sem `id`, tag `treinadesk` e links entre eles por tag.

Fluxo de edição (README): entrar como admin, editar, salvar como cópia, exportar no modelo clássico, restaurar `uid` e `title`, substituir o arquivo, rodar a verificação e fazer o commit. Visto na implementação: o _Save_ de um dashboard versionado só oferece o V2, e a exportação exige uma versão salva; a ida e volta (clássico, V2 pela interface, clássico) passa na verificação estática e na de dados.

### D3. Schema clássico

`schemaVersion` 42. É o mais documentado e o que a verificação lê com mais simplicidade (`panels[].targets[].expr`). Painéis sem linhas recolhidas: painéis aninhados em `row` ficariam fora de uma leitura ingênua.

Alternativa: V2, o atual no Grafana 13 e carregado no teste. Traz abas e layout dinâmico, que três dashboards não usam. A troca futura afeta só os JSONs e o extrator.

### D4. Janelas

| Uso | Janela |
|---|---|
| 5xx e p95 | regras de gravação (2 min): as mesmas dos alertas |
| Demais painéis técnicos | `rate(...[$__rate_interval])` com intervalo mínimo `15s` (janela de ao menos 1 min) |
| Negócio, no tempo | `$__rate_interval` com intervalo mínimo `1m` (ao menos 4 min), em valores por minuto |
| Negócio, números | `increase(...[$__range])`; a descrição avisa que o valor é extrapolado e pode ser fracionado |

Períodos padrão: 30 min (Visão geral e Instâncias) e 1 h (Negócio); atualização a cada 10 s.

### D5. "Sem dados" e zero

- Números (`stat`) usam consulta **instantânea**. Com consulta de intervalo, o painel mostraria o último valor não nulo mesmo depois de o tráfego acabar.
- `5xx` sem tráfego não tem valor: `noValue: "sem tráfego"`.
- No ar: `count(up{job="api"} == 1) or vector(0)`. Aptas: `count(traefik_service_server_up{service="api@docker"} == 1) or vector(0)`. Procurar a série em `0` não serve, porque ela some.
- Nenhum outro painel usa `or vector(0)`: esconderia métrica renomeada, que a verificação precisa ver.

### D6. Painéis

**Visão geral.** Números: req/s, 5xx, p95 comum, p95 com hash, no ar, aptas. Gráficos: `job_route:http_requests:rate2m`, `job_route:http_request_duration_seconds:p95_rate2m`, 5xx e os dois p95 no tempo com linha de limite, e respostas por classe (`label_replace` de `status` em `2xx`... e `aborted`). Alertas: tabela com `ALERTS` e anotações com `ALERTS{alertstate="firing"}`. A descrição diz que `HighLoginFailureRate` é esperado com o simulador.

A tabela usa `ALERTS`, e não o painel "Alert list", para a verificação poder executar a consulta.

**Instâncias.** Variável `instance` = `label_values(up{job="api"}, instance)`, recarregada ao mudar o período, múltipla, com "Todas" = `.*`. Toda consulta filtra `job="api", instance=~"$instance"`. CPU: `rate(process_cpu_seconds_total)`, com linha em `0.5` (limite da réplica); memória: `process_resident_memory_bytes`, com linha em 512 MiB; event loop: `nodejs_eventloop_lag_p99_seconds`; GC: `rate(nodejs_gc_duration_seconds_sum)` somado por instância; pool: `active / max` por instância; à espera; `treinadesk_database_up`. A descrição de "em andamento" avisa que inclui as sondas. Uma réplica removida continua na lista enquanto estiver no período, de propósito: permite investigar a que caiu.

**Negócio.** Abertos e fechados lado a lado; prioridade; transições por `from -> to` e `trigger`; mapas de calor dos dois tempos (`sum by (le) (increase(..._bucket))`) e mediana do período; conflitos por operação; comentários; logins; renovações. O mapa de calor vem no lugar do p95: os limites saltam de 5 s a 1 semana e um percentil alto seria interpolação. Todo valor é "no período" ou "por minuto". Não há subtração entre abertos e fechados, que pareceria estoque.

### D7. Alertas continuam no Prometheus

Já têm testes com `promtool`. No Grafana seriam uma segunda fonte, sem teste. `manageAlerts` os mostra em Alerting, somente leitura. `GF_ALERTING`/`GF_UNIFIED_ALERTING` ficam no padrão, porque a tela depende deles.

### D8. `scripts/verify-grafana.sh`

No padrão de `verify-metrics.sh` (bash; a leitura dos JSONs e das respostas fica em `scripts/check-dashboards.mjs`, sem dependências; `ok`/`fail`, `trap` que restaura, sem apagar volumes). Etapas:

1. **Estática**, por arquivo: JSON válido, `uid` único e igual ao nome, sem `id`, datasource `prometheus` em todo painel e consulta, título e descrição, ausência de `row`, painéis de 5xx/p95 com a série e o limite lidos da expressão do alerta em `alerts.yml` (`> 0.01`, `> 0.5`, `> 3`).
2. **Acesso e provisionamento** no Compose: portas, anônimo, admin, `400`/`403`, recriação e senha.
3. **Isolada**: um container avulso com `--network none`, o ambiente do serviço e uma **cópia** dos dashboards em diretório temporário. Cobre "Sem acesso à internet", "Arquivo alterado" e "Arquivo inválido" sem tocar no repositório.
4. **Consultas**: prepara o ADMIN (seed com `NODE_ENV=production`, idempotente), roda o simulador (`steady`, `DURATION=3m`) e, com ele ativo, envia cada `expr` a `POST /api/ds/query` como anônimo, com `$instance` substituída. Reprova erro, resposta sem quadro ou só com nulos/`NaN`. Exceção única: consultas de `ALERTS`.
5. **Autoteste**: a etapa 4 roda sobre uma cópia com uma métrica inexistente e precisa reprovar, citando dashboard e painel. A etapa 1 faz o mesmo com um painel sem descrição.
6. **Falhas reais**: Postgres parado (aptas `0`, no ar `N`), réplicas paradas (no ar `0`), escala para 5, Prometheus e Grafana parados. Para o alerta, um refresh token é reutilizado: `RefreshTokenReused` dispara em segundos, sem depender da sorte do simulador.

`$__rate_interval` e `$__range` são resolvidos pelo backend do datasource; as variáveis do dashboard, pelo navegador, e por isso o script as substitui. Confirmado na tarefa 3.1: com intervalo mínimo `15s` a janela é `1m`, com `1m` é `4m`.

## Risks / Trade-offs

- [JSON inválido some sem falha visível] → etapas 1 e 3, e contagem dos dashboards carregados.
- [Métrica renomeada vira "No data"] → etapa 4; o `CLAUDE.md` passa a exigir a verificação.
- [Histogramas de tempo vazios com pouco uso] → descrição do painel; a verificação roda 3 min de carga.
- [A verificação não vê a aparência] → revisão visual com o simulador, como tarefa.
- [Alteração pela interface se perde na recriação] → proposital; README ensina a exportar.
- [O anônimo lê a configuração do Prometheus pelo proxy] → mesmo conteúdo da `9090`, também só em `127.0.0.1`; a escrita é recusada. Não levar o acesso anônimo para produção (aviso no Compose e no README).
- [O Grafana 13 salva e exporta em V2 por padrão] → README manda escolher _Classic_ na exportação; a etapa 1 reprova outro formato.
- [~300 MB e mais um serviço no `up --wait`] → aceito; `docker compose stop grafana` não afeta nada.
- [Cerca de 10 min de verificação] → aceito; a etapa 1 roda sozinha com `--static`.

## Migration Plan

Sem migration de banco. `docker compose up -d --wait` sobe o `grafana`; os demais serviços não são recriados. Para voltar, reverter os commits e rodar `docker compose up -d --remove-orphans`.
