#!/usr/bin/env bash
# Verificação das métricas no ambiente real (change 010-metricas-prometheus):
# descoberta das réplicas, balanceador, portas, retenção e regras. Não apaga
# volumes; escala a API, para e sobe de novo uma réplica, o Postgres e o
# Prometheus, e volta ao número configurado de réplicas no fim.
#
# Uso: docker compose up -d --wait --build && scripts/verify-metrics.sh   (~4 min)
#
# Sai com código diferente de zero se algum cenário falhar.
set -euo pipefail

cd "$(dirname "$0")/.."

LB_URL="http://localhost:8080"
PROM_URL="http://localhost:9090"
IMAGE="treinadesk-api:runtime"
PROM_IMAGE="prom/prometheus:v3.16.0"
REPLICAS=${API_REPLICAS:-3}

FAILURES=0

ok() { printf '  \033[32mOK\033[0m     %s\n' "$1"; }
fail() {
  printf '  \033[31mFALHA\033[0m  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}
section() { printf '\n== %s ==\n' "$1"; }

restore() {
  docker compose up -d --wait --scale "api=$REPLICAS" >/dev/null 2>&1 || true
}
trap restore EXIT

# Avalia uma expressão JavaScript sobre a entrada: "r" é o resultado de uma
# consulta ao Prometheus (lista de {metric, value}).
js() {
  node -e '
    let body = {};
    try { body = JSON.parse(require("node:fs").readFileSync(0, "utf8")); } catch {}
    const r = body.data?.result ?? [];
    console.log(eval(process.argv[1]));
  ' "$1"
}

# query <promql> [expressão JavaScript] [instante]
query() {
  { curl -sG --max-time 5 "$PROM_URL/api/v1/query" --data-urlencode "query=$1" \
    ${3:+--data-urlencode "time=$3"} || true; } | js "${2:-r[0]?.value[1] ?? \"nada\"}"
}

# wait_for <segundos> <valor esperado> <promql> [expressão]: repete a consulta.
wait_for() {
  local limit=$((SECONDS + $1)) expected=$2 got
  shift 2
  while :; do
    got=$(query "$@" || true)
    [[ $got == "$expected" ]] && return 0
    ((SECONDS >= limit)) && break
    sleep 1
  done
  LAST=$got
  return 1
}

status() { curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$1" || true; }

# expect <nome> <segundos> <valor> <promql> [expressão]
expect() {
  local name=$1
  shift
  if wait_for "$@"; then ok "$name"; else fail "$name (obtido: $LAST)"; fi
}

UP='count(up{job="api"} == 1)'

# Inicia um container que deve falhar ao subir.
run_failing() {
  CODE=0
  OUTPUT=$(timeout 60 docker run --rm -e JWT_ACCESS_SECRET=x \
    -e DATABASE_URL=postgresql://x:x@localhost:1/x "$@" "$IMAGE" 2>/dev/null) || CODE=$?
}

fatal_line() {
  printf '%s\n' "$OUTPUT" | grep '"level":"fatal"' | grep -q "$1"
}

section "regras"

promtool() {
  docker run --rm -v "$PWD/observability/prometheus:/etc/prometheus:ro" \
    --entrypoint promtool "$PROM_IMAGE" "$@"
}
if promtool check config /etc/prometheus/prometheus.yml >/dev/null 2>&1 &&
  promtool test rules /etc/prometheus/tests/recording.test.yml \
    /etc/prometheus/tests/alerts.test.yml >/dev/null 2>&1; then
  ok "Regras válidas"
else
  fail "Regras válidas (rode o promtool do README para ver o erro)"
fi

section "imagem"

run_failing -e METRICS_PORT=abc
if [[ $CODE != 0 && $CODE != 124 ]] && fatal_line METRICS_PORT; then
  ok "Valor inválido (exit $CODE)"
else
  fail "Valor inválido (exit $CODE): ${OUTPUT:0:200}"
fi

run_failing -e PORT=3000 -e METRICS_PORT=3000
if [[ $CODE != 0 && $CODE != 124 ]] && fatal_line EADDRINUSE; then
  ok "Porta em uso (exit $CODE)"
else
  fail "Porta em uso (exit $CODE): ${OUTPUT:0:200}"
fi

# Portas em escuta dentro do container, fora a do DNS do Docker (estado 0A).
listening() {
  docker exec "$1" node -e '
    const fs = require("node:fs");
    const ports = ["/proc/net/tcp", "/proc/net/tcp6"].flatMap((f) =>
      fs.readFileSync(f, "utf8").split("\n").slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((c) => c[3] === "0A" && !c[1].startsWith("0B00007F"))
        .map((c) => parseInt(c[1].split(":")[1], 16)));
    console.log([...new Set(ports)].sort((a, b) => a - b).join(" "));
  '
}
network=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' \
  "$(docker compose ps -q postgres)")
probe=$(docker run -d --rm --network "$network" -e JWT_ACCESS_SECRET=x \
  -e DATABASE_URL=postgresql://treinadesk:treinadesk@postgres:5432/treinadesk "$IMAGE")
sleep 5
got=$(listening "$probe" || true)
docker stop "$probe" >/dev/null
if [[ $got == 3000 ]]; then ok "Métricas desligadas"; else fail "Métricas desligadas (portas: $got)"; fi

section "coleta"

got=$(status "$PROM_URL/-/ready")
if [[ $got == 200 ]]; then ok "Ambiente iniciado"; else fail "Ambiente iniciado ($got)"; fi

if [[ $REPLICAS == 3 ]]; then
  expect "Três instâncias" 30 3 "$UP"
else
  expect "$REPLICAS instâncias" 30 "$REPLICAS" "$UP"
fi

from_metrics=$(query 'up{job="api"} == 1' 'r.map((s) => s.metric.instance).sort().join(" ")')
from_logs=$(for id in $(docker compose ps -q api); do
  docker logs --tail 1 "$id" 2>/dev/null | sed -E 's/.*"instance":"([^"]*)".*/\1/'
done | sort | tr '\n' ' ' | sed 's/ $//')
if [[ -n $from_logs && $from_metrics == "$from_logs" ]]; then
  ok "instance igual ao dos logs"
else
  fail "instance igual ao dos logs (métricas: $from_metrics; logs: $from_logs)"
fi

expect "Pipeline em execução: coletor" 30 1 'up{job="alloy"}'
expect "Pipeline em execução: armazenamento" 30 1 'up{job="loki"}'

got=$(query 'max(scrape_duration_seconds{job="api"}) < 4' 'r.length')
if [[ $got == 1 ]]; then ok "coleta dentro do tempo"; else fail "coleta dentro do tempo"; fi

section "portas"

got=$(status "$LB_URL/metrics")
if [[ $got == 404 ]]; then ok "Métricas pelo balanceador"; else fail "Métricas pelo balanceador ($got)"; fi

published=$(for id in $(docker compose ps -q api); do docker port "$id"; done)
if [[ -z $published ]]; then
  ok "Porta de métricas no host"
else
  fail "Porta de métricas no host ($published)"
fi

published=$(docker port "$(docker compose ps -q prometheus)" 9090 2>/dev/null || true)
if [[ $published == 127.0.0.1:* ]]; then
  ok "Prometheus só na própria máquina"
else
  fail "Prometheus só na própria máquina ($published)"
fi

section "balanceador"

requests='sum(traefik_service_requests_total{service="api@docker"})'
before=$(query "$requests")
[[ $before == nada ]] && before=0
for _ in $(seq 20); do curl -s -o /dev/null "$LB_URL/docs-json"; done
expect "Tráfego visto pelo balanceador" 15 true "$requests" \
  "Number(r[0]?.value[1] ?? 0) >= $before + 20"
expect "requisições contadas pelas réplicas" 15 true \
  'sum(http_request_duration_seconds_count{route="/docs-json"})' \
  'Number(r[0]?.value[1] ?? 0) >= 20'

docker compose stop postgres >/dev/null 2>&1
expect "Instâncias não prontas: nenhuma apta no balanceador" 40 0 \
  'count(traefik_service_server_up{service="api@docker"} == 1) or vector(0)'
expect "Instâncias não prontas: coleta continua" 5 "$REPLICAS" "$UP"
expect "Instâncias não prontas: treinadesk_database_up" 20 "$REPLICAS" \
  'count(treinadesk_database_up == 0)'
expect "alerta ApiInstanceNotReady disparado" 60 true \
  'ALERTS{alertname="ApiInstanceNotReady", alertstate="firing"}' 'r.length > 0'
docker compose up -d --wait >/dev/null 2>&1 || true
expect "banco de volta" 40 "$REPLICAS" \
  'count(traefik_service_server_up{service="api@docker"} == 1)'

section "réplicas"

# Antes da escala: reduzir de 5 para 3 também dispara o alerta.
MISSING='ALERTS{alertname="ApiReplicaMissing", alertstate="firing"}'
recent=$(query 'max_over_time(count(up{job="api"})[15m:15s])')
alerting=true
if [[ $recent != "$REPLICAS" ]]; then
  alerting=false
  echo "  PULADO os cenários de ApiReplicaMissing: houve $recent réplicas nos"
  echo "         últimos 15 min (escala ou execução anterior deste script)"
fi

if $alerting; then
  expect "sem alerta de réplica com todas no ar" 5 0 "$MISSING" 'r.length'
fi
victim=$(docker compose ps -q api | sed -n 1p)
docker stop "$victim" >/dev/null
expect "Instância parada" 30 "$((REPLICAS - 1))" "$UP"
if $alerting; then
  expect "alerta ApiReplicaMissing disparado" 60 1 "$MISSING" 'r.length'
fi
docker compose up -d --wait >/dev/null 2>&1 || true
expect "instância de volta" 30 "$REPLICAS" "$UP"
if $alerting; then
  expect "alerta ApiReplicaMissing encerrado" 30 0 "$MISSING" 'r.length'
fi

docker compose up -d --wait --scale api=5 >/dev/null 2>&1
expect "Escalar" 30 5 "$UP"
docker compose up -d --wait --scale "api=$REPLICAS" >/dev/null 2>&1
expect "voltar a $REPLICAS" 30 "$REPLICAS" "$UP"

section "servidor de métricas"

# As séries das réplicas removidas precisam ter terminado: o Prometheus não as
# encerra ao parar, e elas voltariam por 5 min, com alertas falsos.
sleep 20
instant=$(date +%s)
docker compose stop prometheus >/dev/null 2>&1
got=$(status "$LB_URL/health/live")
if [[ $got == 200 ]]; then ok "Servidor de métricas parado"; else fail "Servidor de métricas parado ($got)"; fi
docker compose rm -f prometheus >/dev/null 2>&1
docker compose up -d --wait >/dev/null 2>&1 || true
expect "Séries preservadas" 30 true "$UP" 'Number(r[0]?.value[1] ?? 0) > 0' "$instant"

echo
if ((FAILURES > 0)); then
  echo "$FAILURES cenário(s) com falha"
  exit 1
fi
echo "Todos os cenários OK"
