#!/usr/bin/env bash
# Verificação da coleta de logs no ambiente real (change 012-logs-loki):
# coleta, integridade, busca, perdas, retenção, privacidade e portas. Não apaga
# volumes; para, escala e recria serviços e volta ao número configurado de
# réplicas no fim. Cria um cliente e um ticket ([sim], sim-verify-*@carga.local).
#
# Uso: docker compose up -d --wait --build && scripts/verify-loki.sh   (~6 min)
#
# Sai com código diferente de zero se algum cenário falhar.
set -euo pipefail

cd "$(dirname "$0")/.."

LB_URL="http://localhost:8080"
PROM_URL="http://localhost:9090"
ALLOY_URL="http://localhost:12345"
# O Loki não publica porta: tudo passa pelo Grafana, como visitante.
LOKI_PROXY="http://localhost:3002/api/datasources/proxy/uid/loki"
LOKI_API="$LOKI_PROXY/loki/api/v1"
REPLICAS=${API_REPLICAS:-3}
# Identifica as requisições desta execução: as contagens são exatas mesmo com
# outro tráfego.
RUN="v012-$$-$RANDOM"
# As listas de rótulos consideram só o período desta execução.
BEGIN=$(date +%s)

FAILURES=0
TMP=$(mktemp -d)
EXTRA=() # containers avulsos

ok() { printf '  \033[32mOK\033[0m     %s\n' "$1"; }
fail() {
  printf '  \033[31mFALHA\033[0m  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}
section() { printf '\n== %s ==\n' "$1"; }

# check <nome> <esperado> <obtido>. "nada" (leitura que falhou) nunca vale.
check() {
  if [[ $2 == "$3" && $2 != nada ]]; then ok "$1"; else fail "$1 (esperado: $2; obtido: ${3:0:200})"; fi
}

restore() {
  local id
  for id in "${EXTRA[@]}"; do
    [[ -n $id ]] && docker rm -f "$id" >/dev/null 2>&1
  done
  docker compose up -d --wait --scale "api=$REPLICAS" >/dev/null 2>&1
  rm -rf "$TMP"
}
trap restore EXIT

# js <expressão>: avalia sobre a entrada JSON ("j"); "nada" se não der.
js() {
  node -e '
    let j, out;
    try { j = JSON.parse(require("node:fs").readFileSync(0, "utf8")); } catch {}
    try { out = eval(process.argv[1]); } catch {}
    console.log(out ?? "nada");
  ' "$1"
}

get() { curl -s --max-time 10 "$@" || true; }
status() { curl -s -o /dev/null --max-time 10 -w '%{http_code}' "$@" || true; }

# loki <logql> [expressão JavaScript]: "rows" é a lista de { labels, ts, line,
# log }, da mais antiga para a mais nova; log é a linha lida como JSON. Até 5000
# linhas (o limite do Loki): filtre para não depender do que já está guardado.
loki() {
  local now
  now=$(date +%s)
  get -G "$LOKI_API/query_range" --data-urlencode "query=$1" \
    -d limit=5000 -d direction=forward -d "start=$((now - 7200))" -d "end=$((now + 60))" |
    js '
      const rows = j.data.result.flatMap((s) => s.values.map(([ts, line]) => {
        let log = {};
        try { log = JSON.parse(line); } catch {}
        return { labels: s.stream, ts, line, log };
      })).sort((a, b) => (BigInt(a.ts) < BigInt(b.ts) ? -1 : 1));
      const distinct = (f) => new Set(rows.map(f)).size;
      '"${2:-rows.length}"
}

# count <logql de métrica>: o valor agora.
count() {
  get -G "$LOKI_API/query" --data-urlencode "query=$1" | js 'j.data.result[0].value[1]'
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

# send <n> <prefixo>: n requisições, cada uma com o seu X-Request-Id.
send() {
  local i
  for i in $(seq "$1"); do
    curl -s -o /dev/null --max-time 10 -H "X-Request-Id: $RUN-$2-$i" "$LB_URL/docs-json" || true
  done
}
of() { echo "{service=\"api\"} | requestId=~\"$RUN-$1-.*\""; }

section "coleta"

send 12 coleta
expect "Três instâncias" 15 "12 $REPLICAS" \
  loki "$(of coleta)" '`${rows.length} ${distinct((r) => r.labels.instance)}`'

# Logo depois de um reinício o Prometheus ainda pode não ver todas.
up_count() { get -G "$PROM_URL/api/v1/query" --data-urlencode 'query=count(up{job="api"} == 1)' | js 'j.data.result[0].value[1]'; }
wait_for 30 "$REPLICAS" up_count || true
up=$(get -G "$PROM_URL/api/v1/query" --data-urlencode 'query=up{job="api"} == 1' |
  js 'j.data.result.map((r) => r.metric.instance).sort().join(" ")')
check "Instância igual à dos logs e das métricas" "true $up" \
  "$(loki "$(of coleta)" '`${rows.every((r) => r.log.instance === r.labels.instance)} ${[...new Set(rows.map((r) => r.labels.instance))].sort().join(" ")}`')"

section "integridade"

instance=$(loki "$(of coleta)" 'rows[0].labels.instance')
docker logs "$instance" 2>/dev/null | grep -F "$RUN-coleta-" | head -n 1 >"$TMP/line" || true
id=$(js 'j.requestId' <"$TMP/line")
check "Linha idêntica" "$(cat "$TMP/line")" "$(loki "{service=\"api\"} | requestId=\"$id\"" 'rows[0].line')"
check "Linha idêntica: horário" "$(js 'String(BigInt(Date.parse(j.time)) * 1000000n)' <"$TMP/line")" \
  "$(loki "{service=\"api\"} | requestId=\"$id\"" 'rows[0].ts')"

# Mesmo serviço da API, para não criar outro no armazenamento.
text=$(docker run -d --label logs.collect=true --label com.docker.compose.service=api \
  --entrypoint sh postgres:17-alpine -c "echo texto-solto-$RUN; sleep 5")
EXTRA+=("$text")
expect "Linha que não é JSON" 30 "1 undefined" \
  loki "{service=\"api\"} |= \`texto-solto-$RUN\`" '`${rows.length} ${rows[0]?.labels.level}`'

section "busca"

docker compose --profile seed run --rm -T -e NODE_ENV=production seed >/dev/null 2>&1 || true
admin=$(docker compose --profile seed config --format json |
  js 'const e = j.services.seed.environment; JSON.stringify([e.ADMIN_EMAIL, e.ADMIN_PASSWORD])')

# Fluxo completo com valores únicos; imprime-os em JSON.
node --input-type=module -e '
  const [url, run, admin] = process.argv.slice(1);
  const call = async (method, path, body, token, requestId) => {
    const r = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json",
        ...(requestId && { "x-request-id": requestId }),
        ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return r.json().catch(() => ({}));
  };
  const [adminEmail, adminPassword] = JSON.parse(admin);
  const boss = await call("POST", "/auth/login", { email: adminEmail, password: adminPassword });
  const list = await call("GET", "/categories", undefined, boss.accessToken);
  const category = (list.data ?? list)[0] ??
    (await call("POST", "/categories", { name: "[sim] verificação" }, boss.accessToken));

  const v = { email: `sim-verify-${run}@carga.local`, password: `senha-unica-${run}`,
    name: `Nome Unico ${run}`, title: `[sim] titulo-unico-${run}`,
    description: `[sim] descricao-unica-${run}`, text: `[sim] comentario-unico-${run}` };
  await call("POST", "/users", { name: v.name, email: v.email, password: v.password });
  const first = await call("POST", "/auth/login", { email: v.email, password: v.password });
  const second = await call("POST", "/auth/refresh", { refreshToken: first.refreshToken });
  Object.assign(v, { access1: first.accessToken, refresh1: first.refreshToken,
    access2: second.accessToken, refresh2: second.refreshToken });
  const ticket = await call("POST", "/tickets", { title: v.title, description: v.description,
    priority: "LOW", categoryId: category.id }, v.access2, `${run}-ticket`);
  await call("POST", `/tickets/${ticket.id}/comments`, { body: v.text }, v.access2);
  await call("POST", "/auth/login", { email: v.email, password: "errada-" + run });
  await call("GET", "/nao-existe", undefined, undefined, `${run}-404`);
  await call("POST", "/auth/logout", { refreshToken: v.refresh2 }, v.access2);
  console.log(JSON.stringify({ ...v, ticketId: ticket.id }));
' "$LB_URL" "$RUN" "$admin" >"$TMP/flow" || true

expect "Requisição inteira" 15 "2 http,ticket.created" \
  loki "{service=\"api\"} | requestId=\"$RUN-ticket\"" \
  '`${rows.length} ${rows.map((r) => r.log.event ?? r.log.context.toLowerCase()).sort().join()}`'
expect "Requisição inteira: por ticket" 15 true \
  loki "{service=\"api\"} | ticketId=\"$(js 'j.ticketId' <"$TMP/flow")\"" 'rows.length > 0 && rows.every((r) => r.log.ticketId)'
expect "Evento e status: evento" 15 true \
  loki '{service="api"} | event="auth.login.failed"' 'rows.length > 0 && rows.every((r) => r.log.event === "auth.login.failed")'
expect "Evento e status: status" 15 true \
  loki '{service="api"} | status="404"' 'rows.length > 0 && rows.every((r) => r.log.status === 404)'
expect "busca por rota, componente e usuário" 15 true \
  loki '{service="api"} | route="/tickets" | context="HTTP" | userId!=""' 'rows.length > 0 && rows.every((r) => r.log.route === "/tickets" && r.log.userId)'

send 100 muitas
expect "Muitas requisições: coletadas" 20 100 loki "$(of muitas)"
series=$(get -G "$LOKI_API/series" --data-urlencode 'match[]={service="api"}' -d "start=$BEGIN")
check "Muitas requisições: rótulos" "instance,level,service" \
  "$(js '[...new Set(j.data.flatMap(Object.keys))].sort().join()' <<<"$series")"
check "Muitas requisições: fluxos por instância" true \
  "$(js 'Math.max(...Object.values(Object.groupBy(j.data, (s) => s.instance)).map((s) => s.length)) <= 7' <<<"$series")"

section "dados proibidos"

check "Fluxo completo: evento presente" 1 \
  "$(loki "{service=\"api\"} | requestId=\"$RUN-ticket\" | event=\"ticket.created\"")"
for field in password email name access1 access2 refresh1 refresh2 title description text; do
  secret=$(js "j.$field" <"$TMP/flow")
  if [[ $secret == nada ]]; then
    fail "Fluxo completo: $field (o fluxo não o produziu)"
  else
    check "Fluxo completo: $field" 0 "$(loki "{service=~\".+\"} |= \`$secret\`")"
  fi
done

section "coleta só do que foi marcado"

# Faz o Postgres escrever: ocioso, a ausência dele não provaria nada.
docker compose exec -T postgres psql -U treinadesk -d treinadesk \
  -c "select 1 as \"marca-$RUN" >/dev/null 2>&1 || true
check "o Postgres escreveu" true \
  "$(docker compose logs --no-log-prefix postgres 2>&1 | grep -qF "marca-$RUN" && echo true || echo false)"
sleep 15
check "Só a API: linha do Postgres" 0 "$(loki "{service=~\".+\"} |= \`marca-$RUN\`")"
check "Só a API" "api" \
  "$(get "$LOKI_API/label/service/values?start=$BEGIN" | js 'j.data.join(", ")')"

section "instâncias que encerram ou falham"

victim=$(docker compose ps -q api | sed -n 1p)
for i in 1 2 3 4 5 6; do
  curl -s -o /dev/null --max-time 10 -H 'content-type: application/json' \
    -d '{"email":"sim-verify@carga.local","password":"senha-qualquer"}' "$LB_URL/auth/login" || true &
done
docker stop "$victim" >/dev/null
wait
last=$(docker logs --tail 1 "$victim" 2>/dev/null)
expect "Encerramento" 30 "$last" \
  loki "{instance=\"${victim:0:12}\"} |= \`$(js 'j.time' <<<"$last")\`" 'rows.at(-1).line'
docker compose up -d --wait >/dev/null 2>&1 || true

# Três, uma após a outra: cada uma vive 1 ou 2 s, e uma só poderia coincidir com
# a descoberta (a cada 5 s) mesmo que os containers encerrados fossem ignorados.
crashed=()
for i in 1 2 3; do
  id=$(docker compose run -d --no-deps -e LOG_LEVEL=invalido api 2>/dev/null | tail -n 1 || true)
  id=$(docker inspect -f '{{.Id}}' "$id" 2>/dev/null || true)
  EXTRA+=("$id")
  crashed+=("${id:0:12}")
done
expect "Falha ao subir" 30 3 \
  loki "{instance=~\"$(IFS='|'; echo "${crashed[*]}")\", level=\"fatal\"}" 'distinct((r) => r.labels.instance)'

docker compose up -d --wait --scale api=5 >/dev/null 2>&1 || true
# As instâncias em execução: cada uma já escreveu ao subir.
running=$(docker compose ps -q api | cut -c1-12 | paste -sd '|')
expect "Escalar" 30 5 \
  count "count(sum by (instance) (count_over_time({service=\"api\", instance=~\"$running\"}[2h])))"
docker compose up -d --wait --scale "api=$REPLICAS" >/dev/null 2>&1 || true

section "sem perda nem releitura"

each_once='`${rows.length} ${distinct((r) => r.log.requestId)}`'

# Reinício com logs grandes: uma releitura (posição perdida) reenviaria tudo, e
# o Loki só descarta as repetidas que ainda estão no bloco em memória.
burst() {
  node --input-type=module -e '
    const [url, prefix, total] = process.argv.slice(1);
    let next = 0;
    const worker = async () => {
      while (next < Number(total)) {
        const i = ++next;
        await fetch(`${url}/docs-json`, { headers: { "x-request-id": `${prefix}-${i}` } })
          .then((r) => r.arrayBuffer()).catch(() => {});
      }
    };
    await Promise.all(Array.from({ length: 16 }, worker));
  ' "$LB_URL" "$RUN-$1" "$2"
}
# Linhas que o coletor enviou até agora, e que as réplicas escreveram.
sent() { get "$ALLOY_URL/metrics" | awk '/^loki_write_sent_entries_total/ { n += $2 } END { print n + 0 }'; }
written() {
  local id
  for id in $(docker compose ps -a -q api); do docker logs "$id" 2>&1; done | grep -c . || true
}
burst antes 6000
# O último segundo de cada réplica antes do reinício com poucas linhas: só ele
# pode ser reenviado. Seis, para todas receberem (o balanceador alterna).
sleep 3
send 6 ultima
sleep 10
sent_before=$(sent) written_before=$(written)
# Uma delas volta com outro IP, como acontece quando outro container ocupa o
# endereço: a posição não pode depender dele.
moved=$(docker compose ps -q api | sed -n 1p)
network=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$moved")
ip_before=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$moved")
docker stop "$moved" >/dev/null
holder=$(docker run -d --network "$network" --ip "$ip_before" --entrypoint sleep postgres:17-alpine 120 2>/dev/null || true)
EXTRA+=("$holder")
for id in $(docker compose ps -a -q api); do docker start "$id" >/dev/null; done
for id in $(docker compose ps -q api); do [[ $id == "$moved"* ]] || docker restart "$id" >/dev/null; done
ip_after=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$moved")
check "Instância reiniciada: IP diferente" true "$([[ -n $ip_after && $ip_after != "$ip_before" ]] && echo true || echo false)"
docker compose up -d --wait >/dev/null 2>&1 || true
send 10 depois
sleep 15
new=$(($(written) - written_before))
extra=$(($(sent) - sent_before - new))
if ((new > 10 && extra < 100)); then
  ok "Instância reiniciada: só o último segundo reenviado"
else
  fail "Instância reiniciada: só o último segundo reenviado (linhas novas: $new; enviadas a mais: $extra)"
fi
expect "Instância reiniciada: registros anteriores uma vez" 30 6000 \
  count "sum(count_over_time({service=\"api\"} | requestId=~\"$RUN-antes-.*\" [2h]))"

docker compose rm -sf alloy >/dev/null 2>&1 || true
send 20 coletor
docker compose up -d --wait alloy >/dev/null 2>&1 || true
expect "Coletor recriado" 30 "20 20" loki "$(of coletor)" "$each_once"

docker compose stop loki >/dev/null 2>&1 || true
sleep 30
send 20 armazenamento
docker compose up -d --wait loki >/dev/null 2>&1 || true
expect "Armazenamento parado" 60 "20 20" loki "$(of armazenamento)" "$each_once"

# Uma releitura repetiria tudo: as contagens anteriores continuam exatas.
sleep 10
check "nada repetido depois das recriações" "12 12" "$(loki "$(of coleta)" "$each_once")"

section "retenção"

docker compose rm -sf loki >/dev/null 2>&1 || true
docker compose up -d --wait loki >/dev/null 2>&1 || true
expect "Armazenamento recriado" 60 "12 12" loki "$(of coleta)" "$each_once"

get "$LOKI_PROXY/config" >"$TMP/loki.yml"
check "Período configurado" "1 1" \
  "$(grep -cx '  retention_period: 1w' "$TMP/loki.yml" || true) $(grep -cx '  retention_enabled: true' "$TMP/loki.yml" || true)"

section "independência"

check "Sem telemetria: armazenamento" 1 "$(grep -cx '  reporting_enabled: false' "$TMP/loki.yml" || true)"
check "Sem telemetria: coletor" true \
  "$(docker inspect "$(docker compose ps -q alloy)" 2>/dev/null | js 'j[0].Args.includes("--disable-reporting")')"

# Sem rede, com a configuração do ambiente: continuam no ar.
offline() {
  local image
  image=$(docker compose config --format json | js "j.services.$1?.image")
  shift
  docker run -d --network none "$@" "$image" 2>/dev/null || true
}
off_loki=$(offline loki -v "$PWD/observability/loki/loki.yml:/etc/loki/local-config.yaml:ro")
off_alloy=$(offline alloy -v "$PWD/observability/alloy/config.alloy:/etc/alloy/config.alloy:ro")
EXTRA+=("$off_loki" "$off_alloy")
sleep 20
check "iniciam sem internet" "true true" \
  "$(docker inspect -f '{{.State.Running}}' "$off_loki" 2>/dev/null || true) $(docker inspect -f '{{.State.Running}}' "$off_alloy" 2>/dev/null || true)"

docker compose stop alloy loki >/dev/null 2>&1 || true
check "Coleta parada: atende" 200 "$(status "$LB_URL/health/ready")"
replica=$(docker compose ps -q api | sed -n 1p)
docker restart "$replica" >/dev/null
expect "Coleta parada: inicia" 40 healthy docker inspect -f '{{.State.Health.Status}}' "$replica"
docker compose up -d --wait alloy loki >/dev/null 2>&1 || true

section "portas"

ports() { docker port "$(docker compose ps -q "$1" 2>/dev/null)" 2>/dev/null || true; }
check "Portas: coletor" "12345/tcp -> 127.0.0.1:12345" "$(ports alloy)"
if [[ -z $(docker compose ps -q loki 2>/dev/null) ]]; then
  fail "Portas: armazenamento (não está no ar)"
else
  check "Portas: armazenamento" "" "$(ports loki)"
fi
expect "Interface do coletor" 20 200 status "$ALLOY_URL/-/ready"

echo
if ((FAILURES > 0)); then
  echo "$FAILURES cenário(s) com falha"
  exit 1
fi
echo "Todos os cenários OK"
