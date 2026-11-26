#!/usr/bin/env bash
# Verificação dos dashboards no ambiente real (change 011-dashboards-grafana):
# servidor, acesso, provisionamento, consultas e falhas reais. Não apaga
# volumes; para, escala e recria serviços, gera carga com o simulador e volta
# ao número configurado de réplicas no fim. Recriar o Grafana descarta o que foi
# criado pela interface: exporte antes o que quiser guardar.
#
# Uso: docker compose up -d --wait --build && scripts/verify-grafana.sh   (~10 min)
#      scripts/verify-grafana.sh --static    # só os arquivos, sem o ambiente
#
# Sai com código diferente de zero se algum cenário falhar.
set -euo pipefail

cd "$(dirname "$0")/.."

LB_URL="http://localhost:8080"
PROM_URL="http://localhost:9090"
GRAFANA_URL="http://localhost:3002"
DASHBOARDS=observability/grafana/dashboards
ALERTS=observability/prometheus/rules/alerts.yml
REPLICAS=${API_REPLICAS:-3}

FAILURES=0
TMP=$(mktemp -d)
ISOLATED=""
LOAD_PID=""

ok() { printf '  \033[32mOK\033[0m     %s\n' "$1"; }
fail() {
  printf '  \033[31mFALHA\033[0m  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}
section() { printf '\n== %s ==\n' "$1"; }

# check <nome> <esperado> <obtido>
check() {
  if [[ $2 == "$3" ]]; then ok "$1"; else fail "$1 (esperado: $2; obtido: ${3:0:200})"; fi
}

restore() {
  [[ -n $ISOLATED ]] && docker rm -f "$ISOLATED" >/dev/null 2>&1
  [[ -n $LOAD_PID ]] && kill "$LOAD_PID" 2>/dev/null
  [[ $STATIC == false ]] &&
    docker compose up -d --wait --scale "api=$REPLICAS" >/dev/null 2>&1
  rm -rf "$TMP"
}
STATIC=false
[[ ${1:-} == --static ]] && STATIC=true
trap restore EXIT

# js <expressão>: avalia sobre a entrada JSON ("j"); "nada" se não for JSON.
js() {
  node -e '
    let j;
    try { j = JSON.parse(require("node:fs").readFileSync(0, "utf8")); } catch {}
    let out;
    try { out = eval(process.argv[1]); } catch {}
    console.log(out ?? "nada");
  ' "$1"
}

# js_lines <expressão>: uma linha JSON por registro ("lines").
js_lines() {
  node -e '
    const raw = require("node:fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
    let out;
    try { const lines = raw.map((l) => JSON.parse(l)); out = eval(process.argv[1]); } catch {}
    console.log(out ?? "nada");
  ' "$1"
}

get() { curl -s --max-time 10 "$@" || true; }
status() { curl -s -o /dev/null --max-time 10 -w '%{http_code}' "$@" || true; }

# query <promql> [expressão JavaScript sobre "r"]: direto no Prometheus.
query() {
  get -G "$PROM_URL/api/v1/query" --data-urlencode "query=$1" |
    js "const r = j.data.result; ${2:-r[0].value[1]}"
}

# wait_for <segundos> <esperado> <comando...>: repete o comando.
wait_for() {
  local limit=$((SECONDS + $1)) expected=$2
  shift 2
  while :; do
    LAST=$("$@" 2>/dev/null || true)
    [[ $LAST == "$expected" ]] && return 0
    ((SECONDS >= limit)) && return 1
    sleep 1
  done
}

# expect <nome> <segundos> <esperado> <comando...>
expect() {
  local name=$1
  shift
  if wait_for "$@"; then ok "$name"; else fail "$name (esperado: $2; obtido: ${LAST:0:200})"; fi
}

post() { # post <corpo> <curl...>
  local body=$1
  shift
  curl --max-time 10 -s -H 'content-type: application/json' -d "$body" "$@" || true
}

admin_password() {
  docker compose config --format json 2>/dev/null |
    js 'j.services.grafana.environment.GF_SECURITY_ADMIN_PASSWORD'
}

titles() { # títulos e pastas dos dashboards, em ordem
  get "$@" | js 'j.map((d) => `${d.folderTitle}/${d.title}`).sort().join(", ")'
}
EXPECTED_TITLES="TreinaDesk/Instâncias, TreinaDesk/Logs, TreinaDesk/Negócio, TreinaDesk/Visão geral"
SEARCH="$GRAFANA_URL/api/search?type=dash-db"
home_title() { get "$1/api/dashboards/uid/visao-geral" | js 'j.dashboard.title'; }

finish() {
  echo
  if ((FAILURES > 0)); then
    echo "$FAILURES cenário(s) com falha"
    exit 1
  fi
  echo "Todos os cenários OK"
  exit 0
}

dashboards() { node scripts/check-dashboards.mjs "$@"; }

# passes <nome> <comando...>: sem problemas. Lista os que houver.
passes() {
  local name=$1 out
  shift
  if out=$("$@" 2>&1); then
    ok "$name"
  else
    fail "$name"
    sed 's/^/           /' <<<"$out"
  fi
}

# rejects <nome> <texto esperado> <comando...>: falha e cita o texto.
rejects() {
  local name=$1 expected=$2 out
  shift 2
  if out=$("$@" 2>&1); then
    fail "$name (não reprovou)"
  elif grep -qF "$expected" <<<"$out"; then
    ok "$name"
  else
    fail "$name (não citou \"$expected\": ${out:0:200})"
  fi
}

# Autotestes: cada um altera uma cópia de um dashboard (padrão: visao-geral).
# broken <expressão sobre "d" (o dashboard)> [uid]: imprime o diretório da cópia.
broken() {
  local dir
  dir=$(mktemp -d -p "$TMP")
  cp "$DASHBOARDS"/*.json "$dir/"
  node -e '
    const fs = require("node:fs");
    const [file, change] = process.argv.slice(1);
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    eval(change);
    fs.writeFileSync(file, JSON.stringify(d));
  ' "$dir/${2:-visao-geral}.json" "$1" 2>/dev/null || true
  echo "$dir"
}

section "arquivos"

passes "Arquivos válidos" dashboards static "$DASHBOARDS" "$ALERTS"

first=$(js 'j.title + " / " + j.panels[0].title' <"$DASHBOARDS/visao-geral.json")
rejects "Painel sem descrição" "$first: sem descrição" \
  dashboards static "$(broken 'd.panels[0].description = " "')" "$ALERTS"
rejects "Painel sem título" "sem título" \
  dashboards static "$(broken 'd.panels[0].title = ""')" "$ALERTS"
rejects "dashboard sem painéis" "visao-geral.json: sem painéis" \
  dashboards static "$(broken 'd.panels = []')" "$ALERTS"
dir=$(broken '0')
echo '{"uid": "visao-geral", ' >"$dir/visao-geral.json"
rejects "Arquivo inválido" "visao-geral.json: JSON inválido" dashboards static "$dir" "$ALERTS"

sed 's/> 0.5$/> 0.7/' "$ALERTS" >"$TMP/alerts.yml"
rejects "Mesma série e mesmo limite: alerta com outro limite" "o de ApiHighLatency é 0.7" \
  dashboards static "$DASHBOARDS" "$TMP/alerts.yml"
rejects "Mesma série e mesmo limite: painel com outra série" "sem painel de ApiHighErrorRate" \
  dashboards static "$(broken 'for (const p of d.panels) for (const t of p.targets) t.expr = t.expr.replace("5xx:ratio_rate2m", "5xx:outra")')" "$ALERTS"

rejects "painel do Loki fora do dashboard Logs" "datasource diferente de prometheus" \
  dashboards static "$(broken 'd.panels[0].datasource.uid = "loki"')" "$ALERTS"
rejects "painel do Prometheus no dashboard Logs" "datasource diferente de loki" \
  dashboards static "$(broken 'd.panels[0].datasource.uid = "prometheus"' logs)" "$ALERTS"
rejects "Filtros: painel que ignora um filtro" "não filtra por requestId" \
  dashboards static "$(broken 'd.panels[0].targets[0].expr = d.panels[0].targets[0].expr.replace("$requestId", "")' logs)" "$ALERTS"
rejects "Aviso sobre os números" "contagem de referência" \
  dashboards static "$(broken 'd.panels[0].description = "x"' logs)" "$ALERTS"
rejects "Da Visão geral: sem o link" "sem o link para os erros nos logs" \
  dashboards static "$(broken 'd.links = d.links.filter((l) => l.type !== "link")')" "$ALERTS"
rejects "De uma instância: sem o link" "sem o link para os logs da instância" \
  dashboards static "$(broken 'd.panels[0].fieldConfig.defaults.links = []' instancias)" "$ALERTS"
check "De uma linha à requisição: link" 1 \
  "$(grep -cF 'url: /d/logs?var-requestId=$${__value.raw}&$${__url_time_range}' \
    observability/grafana/provisioning/datasources/loki.yml || true)"

$STATIC && finish

section "servidor"

expect "Ambiente iniciado" 30 200 status "$GRAFANA_URL/api/health"

# Uma série por instância: cada uma é um campo de valor, em um ou mais quadros.
grafana_up_series() {
  post '{"from":"now-5m","to":"now","queries":[{"refId":"A","datasource":{"uid":"prometheus","type":"prometheus"},"expr":"up{job=\"api\"} == 1","instant":true}]}' \
    "$GRAFANA_URL/api/ds/query" |
    js 'new Set(j.results.A.frames.flatMap((f) => f.schema.fields).map((f) => f.labels?.instance).filter(Boolean)).size'
}
expect "Ambiente iniciado: consulta ao Prometheus" 20 "$REPLICAS" grafana_up_series

ports=$(docker port "$(docker compose ps -q grafana 2>/dev/null)" 2>/dev/null || true)
check "Só na própria máquina" "3000/tcp -> 127.0.0.1:3002" "$ports"

section "leitura sem login"

check "Visitante vê os dashboards" "$EXPECTED_TITLES" "$(titles "$SEARCH&folderUIDs=treinadesk")"
check "Página inicial" "/d/visao-geral, Visão geral" \
  "$(get "$GRAFANA_URL/api/dashboards/home" | js 'j.redirectUri'), $(home_title "$GRAFANA_URL")"
check "Visitante tenta salvar" 403 \
  "$(post '{"dashboard":{"title":"x"}}' -o /dev/null -w '%{http_code}' "$GRAFANA_URL/api/dashboards/db")"
check "Visitante tenta alterar" 403 \
  "$(post '{"dashboard":{"uid":"visao-geral","title":"x"},"overwrite":true}' -o /dev/null -w '%{http_code}' "$GRAFANA_URL/api/dashboards/db")"
check "Visitante tenta excluir" 403 "$(status -X DELETE "$GRAFANA_URL/api/dashboards/uid/visao-geral")"
check "Visitante tenta administrar" 403 "$(status "$GRAFANA_URL/api/org/users")"
check "Visitante tenta apagar séries" 403 \
  "$(status -g -X POST "$GRAFANA_URL/api/datasources/proxy/uid/prometheus/api/v1/admin/tsdb/delete_series?match[]=up")"
LOKI_PROXY="$GRAFANA_URL/api/datasources/proxy/uid/loki"
check "Visitante tenta incluir logs" 403 \
  "$(post "{\"streams\":[{\"stream\":{\"service\":\"forjado\"},\"values\":[[\"$(date +%s)000000000\",\"x\"]]}]}" \
    -o /dev/null -w '%{http_code}' "$LOKI_PROXY/loki/api/v1/push")"
check "Visitante tenta apagar logs" 403 \
  "$(status -g -X POST "$LOKI_PROXY/loki/api/v1/delete?query={service=\"api\"}&start=1&end=$(date +%s)")"
check "Visitante sem Explore" false \
  "$(get "$GRAFANA_URL/api/access-control/user/permissions" | js '"datasources:explore" in j')"
check "Regras visíveis" 10 \
  "$(get "$GRAFANA_URL/api/prometheus/prometheus/api/v1/rules" |
    js 'j.data.groups.flatMap((g) => g.rules).filter((r) => r.type === "alerting").length')"

section "administrador"

PASSWORD=$(admin_password)
check "Administrador entra" 200 "$(status -u "admin:$PASSWORD" "$GRAFANA_URL/api/org/users")"
check "Administrador tem Explore" true \
  "$(get -u "admin:$PASSWORD" "$GRAFANA_URL/api/access-control/user/permissions" | js '"datasources:explore" in j')"

before=$(home_title "$GRAFANA_URL")
check "Administrador tenta salvar por cima" 400 \
  "$(post '{"dashboard":{"uid":"visao-geral","title":"Mudado","panels":[]},"overwrite":true}' \
    -u "admin:$PASSWORD" -o /dev/null -w '%{http_code}' "$GRAFANA_URL/api/dashboards/db")"
check "Administrador tenta excluir" 400 \
  "$(status -u "admin:$PASSWORD" -X DELETE "$GRAFANA_URL/api/dashboards/uid/visao-geral")"
check "dashboard permanece igual" "Visão geral, Visão geral" "$before, $(home_title "$GRAFANA_URL")"

# Pelo uid: a busca pode levar um minuto para listar o que a interface cria.
post '{"dashboard":{"uid":"rascunho","title":"Rascunho"}}' -u "admin:$PASSWORD" -o /dev/null "$GRAFANA_URL/api/dashboards/db"
check "rascunho criado pelo administrador" 200 "$(status "$GRAFANA_URL/api/dashboards/uid/rascunho")"
GRAFANA_ADMIN_PASSWORD=outra-senha-verify docker compose up -d --wait grafana >/dev/null 2>&1 || true
# Pelo /login: com senha errada no basic auth, o Grafana segue como visitante.
login() { post "{\"user\":\"admin\",\"password\":\"$1\"}" -o /dev/null -w '%{http_code}' "$GRAFANA_URL/login"; }
expect "Senha alterada: a nova é aceita" 20 200 login outra-senha-verify
check "Senha alterada: a anterior é recusada" 401 "$(login "$PASSWORD")"
expect "Servidor recriado" 20 "$EXPECTED_TITLES" titles "$SEARCH"
check "Servidor recriado: rascunho perdido" 404 "$(status "$GRAFANA_URL/api/dashboards/uid/rascunho")"
docker compose up -d --wait grafana >/dev/null 2>&1 || true

section "isolamento"

# Container avulso sem rede, com o ambiente do serviço e uma cópia dos
# dashboards: alterar e quebrar arquivos sem tocar no repositório.
isolated() { docker exec "$ISOLATED" curl -s --max-time 5 "$@" 2>/dev/null || true; }
isolated_titles() {
  isolated "http://localhost:3000/api/search?type=dash-db" |
    js 'j.map((d) => `${d.folderTitle}/${d.title}`).sort().join(", ")'
}
mkdir -p "$TMP/dashboards"
cp "$DASHBOARDS"/*.json "$TMP/dashboards/" 2>/dev/null || true
chmod -R a+rX "$TMP"
docker compose config --format json 2>/dev/null |
  js 'Object.entries(j.services.grafana.environment).map((e) => e.join("=")).join("\n")' >"$TMP/env" || true
image=$(docker compose config --format json 2>/dev/null | js 'j.services.grafana.image')
ISOLATED=$(docker run -d --network none --env-file "$TMP/env" \
  -v "$PWD/observability/grafana/provisioning/datasources:/etc/grafana/provisioning/datasources:ro" \
  -v "$PWD/observability/grafana/provisioning/dashboards:/etc/grafana/provisioning/dashboards:ro" \
  -v "$TMP/dashboards:/etc/grafana/dashboards:ro" "$image" 2>/dev/null || true)
expect "Sem acesso à internet" 60 "$EXPECTED_TITLES" isolated_titles
sleep 5
docker logs "$ISOLATED" >"$TMP/grafana.log" 2>&1 || true
if ! grep -q 'HTTP Server Listen' "$TMP/grafana.log"; then
  fail "Sem acesso à internet: nenhuma tentativa (o servidor não subiu)"
else
  check "Sem acesso à internet: nenhuma tentativa" "" \
    "$(grep -m1 -iE 'grafana\.(com|org)|installing plugin' "$TMP/grafana.log" || true)"
fi

sed -i 's/"title": "Negócio"/"title": "Negócio alterado"/' "$TMP/dashboards/negocio.json" 2>/dev/null || true
expect "Arquivo alterado" 30 "${EXPECTED_TITLES/Negócio/Negócio alterado}" isolated_titles
docker rm -f "$ISOLATED" >/dev/null 2>&1 || true
ISOLATED=""

section "dependências"

docker compose stop grafana >/dev/null 2>&1 || true
check "Servidor de dashboards parado: API" 200 "$(status "$LB_URL/health/live")"
sleep 10
check "Servidor de dashboards parado: coleta" "$REPLICAS" "$(query 'count(up{job="api"} == 1)')"
docker compose up -d --wait grafana >/dev/null 2>&1 || true

docker compose stop prometheus >/dev/null 2>&1
check "Servidor de métricas parado" 200 "$(status "$GRAFANA_URL/api/health")"
docker compose up -d --wait prometheus >/dev/null 2>&1

section "consultas sob carga"

# value <uid> <painel>: o número que o painel mostraria, ou "vazio".
value() { dashboards value "$DASHBOARDS" "$@"; }

# NODE_ENV=production: só o ADMIN, sem os dados de teste.
docker compose --profile seed run --rm -T -e NODE_ENV=production seed >/dev/null 2>&1 || true
# O resumo do k6 fica no container: aqui só interessa a carga.
docker compose --profile load run --rm -T -e PROFILE=steady -e DURATION=4m \
  -e SUMMARY_DIR=/tmp load \
  >"$TMP/load.log" 2>&1 </dev/null &
LOAD_PID=$!
echo "  simulador ativo; consultas em 3 min"
sleep 180
if ! kill -0 "$LOAD_PID" 2>/dev/null; then
  fail "simulador ativo"
  tail -n 5 "$TMP/load.log"
fi

passes "Dashboards carregados como no arquivo" dashboards loaded "$DASHBOARDS"
passes "Tráfego normal" dashboards data "$DASHBOARDS" visao-geral
passes "consultas de Instâncias" dashboards data "$DASHBOARDS" instancias
passes "Uso simulado" dashboards data "$DASHBOARDS" negocio
passes "consultas de Logs" dashboards data "$DASHBOARDS" logs
passes "Três instâncias ($REPLICAS)" dashboards instances "$DASHBOARDS" '.*' "$REPLICAS"
one=$(docker compose ps -q api | sed -n 1p | cut -c1-12)
passes "Uma instância escolhida" dashboards instances "$DASHBOARDS" "$one" "$one"
rejects "Métrica inexistente" "$first: sem dados" \
  dashboards data "$(broken 'd.panels[0].targets[0].expr = "metrica_inexistente"')" visao-geral
rejects "consulta de logs sem dados" "Logs / Linhas por nível: sem dados" \
  dashboards data "$(broken 'd.panels[0].targets[0].expr = "count_over_time({service=\"inexistente\"}[$__auto])"' logs)" logs
rejects "consulta inválida" "$first: " \
  dashboards data "$(broken 'd.panels[0].targets[0].expr = "up{{"')" visao-geral

wait "$LOAD_PID" || true
LOAD_PID=""

section "fluxo e alertas"

# Cadastra um cliente; depois abre N tickets ou reutiliza um refresh token.
client() {
  node --input-type=module -e '
    const [url, action, n] = process.argv.slice(1);
    const call = async (path, body, token) => {
      const r = await fetch(url + path, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json",
          ...(token && { authorization: `Bearer ${token}` }) },
        body: body && JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() };
    };
    const email = `sim-verify-${Date.now()}@carga.local`;
    const password = "simulador-carga-123";
    await call("/users", { name: "[sim] Verificação", email, password });
    const session = (await call("/auth/login", { email, password })).body;
    if (action === "tickets") {
      const { body } = await call("/categories", undefined, session.accessToken);
      const categoryId = (body.data ?? body)[0].id;
      let created = 0;
      for (let i = 0; i < Number(n); i++) {
        const { status } = await call("/tickets", { title: "[sim] verificação",
          description: "[sim] ticket da verificação", priority: "LOW", categoryId,
        }, session.accessToken);
        if (status === 201) created++;
      }
      console.log(created);
    } else {
      const refresh = () =>
        call("/auth/refresh", { refreshToken: session.refreshToken });
      console.log((await refresh()).status, (await refresh()).status);
    }
  ' "$LB_URL" "$@" || true
}

opened_more() { node -e 'console.log(Number(process.argv[1]) > Number(process.argv[2]))' "$(value negocio "Tickets abertos no período")" "$before"; }
sleep 10
before=$(value negocio "Tickets abertos no período" || true)
check "10 tickets abertos" 10 "$(client tickets 10)"
expect "Ticket aberto" 30 true opened_more

check "Ticket resolvido" true "$(js '
  const panels = j.panels.filter((p) => /fechados/i.test(p.title));
  const exprs = panels.flatMap((p) => p.targets.map((t) => t.expr))
    .filter((e) => e.includes("ticket_transitions_total"));
  exprs.length > 1 && exprs.every((e) => e.includes("{to=\"CLOSED\"}"))
' <"$DASHBOARDS/negocio.json")"

check "refresh token reutilizado" "200 401" "$(client refresh)"
firing() { dashboards labels "$DASHBOARDS" visao-geral Alertas alertname,alertstate,severity | grep -Fx "RefreshTokenReused firing critical"; }
expect "Alerta disparado" 30 "RefreshTokenReused firing critical" firing
check "alertas marcados no tempo" true \
  "$(js 'j.annotations.list.some((a) => a.enable && a.expr.includes("ALERTS{alertstate=\"firing\"}"))' <"$DASHBOARDS/visao-geral.json")"

section "filtros dos logs"

# logs [variável=valor...]: linhas que o painel mostraria.
logs() { dashboards lines "$DASHBOARDS" "$@"; }

plain=$(docker run -d --label logs.collect=true --label com.docker.compose.service=api \
  --entrypoint sh postgres:17-alpine -c "echo texto-solto-$$; sleep 5")
has_plain() { logs | grep -cxF "texto-solto-$$"; }
expect "Sem filtros" 30 1 has_plain
docker rm -f "$plain" >/dev/null 2>&1 || true

request="verify-012-$$-$RANDOM"
curl -s -o /dev/null -H "X-Request-Id: $request" "$LB_URL/docs-json" || true
one_request() { logs "requestId=$request" | js 'j.requestId'; }
expect "Requisição" 20 "$request" one_request
check "Nível" "error" "$(logs 'level=error' | js_lines '[...new Set(lines.map((l) => l.level))].join()')"
check "texto literal" 1 "$(logs "requestId=$request" "text=\"route\":\"/docs-json\"" | wc -l)"
check "Filtros combinados" 0 "$(logs "requestId=$request" "level=error" | wc -l)"

section "falhas reais"

docker compose stop loki >/dev/null 2>&1 || true
passes "Armazenamento de logs parado: Visão geral" dashboards valid "$DASHBOARDS" visao-geral
passes "Armazenamento de logs parado: Instâncias" dashboards valid "$DASHBOARDS" instancias
passes "Armazenamento de logs parado: Negócio" dashboards valid "$DASHBOARDS" negocio
docker compose up -d --wait loki >/dev/null 2>&1 || true

# Sem requisições desde o fim do fluxo acima (as sondas não contam). A regra
# tem janela de 2 min; o limite de 5 min é o do cenário.
expect "Sem tráfego: proporção sem valor" 300 vazio value visao-geral "Erros 5xx"
check "Sem tráfego: texto do painel" "sem tráfego" \
  "$(js 'j.panels.find((p) => p.title === "Erros 5xx").fieldConfig.defaults.noValue' <"$DASHBOARDS/visao-geral.json")"

variable() { js 'j.templating.list.find((v) => v.name === "instance").query.query' <"$DASHBOARDS/instancias.json"; }
check "lista de instâncias" 'label_values(up{job="api"}, instance)' "$(variable)"
# A mesma leitura que o navegador faz para essa variável.
listed() {
  local options id
  options=$(get -G "$GRAFANA_URL/api/datasources/uid/prometheus/resources/api/v1/label/instance/values" \
    --data-urlencode 'match[]=up{job="api"}' --data-urlencode "start=$(($(date +%s) - 60))" \
    --data-urlencode "end=$(date +%s)")
  for id in $(docker compose ps -q api); do grep -o "${id:0:12}" <<<"$options"; done | sort -u | wc -l
}
docker compose up -d --wait --scale api=5 >/dev/null 2>&1 || true
expect "Escalar" 30 5 listed
docker compose up -d --wait --scale "api=$REPLICAS" >/dev/null 2>&1 || true

docker compose stop postgres >/dev/null 2>&1
sleep 60
check "Nenhuma instância apta: no ar" "$REPLICAS" "$(value visao-geral "Instâncias no ar")"
check "Nenhuma instância apta: aptas" 0 "$(value visao-geral "Instâncias aptas")"
docker compose up -d --wait >/dev/null 2>&1 || true

docker compose stop api >/dev/null 2>&1
sleep 60
check "Nenhuma instância no ar" 0 "$(value visao-geral "Instâncias no ar")"

finish
