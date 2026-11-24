#!/usr/bin/env bash
# Verificação dos logs estruturados no ambiente real (change
# 009-logs-estruturados): o que só existe com o processo de verdade, as
# réplicas e o balanceador. Não apaga dados; para uma réplica e a sobe de novo.
#
# Uso: docker compose up -d --wait --build && scripts/verify-logs.sh   (~1 min)
#
# Sai com código diferente de zero se algum cenário falhar.
set -euo pipefail

cd "$(dirname "$0")/.."

LB_URL="http://localhost:8080"
IMAGE="treinadesk-api:runtime"
IDLE_SECONDS=30

FAILURES=0

ok() { printf '  \033[32mOK\033[0m     %s\n' "$1"; }
fail() {
  printf '  \033[31mFALHA\033[0m  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}
section() { printf '\n== %s ==\n' "$1"; }

# Logs (só o stdout) de todas as réplicas.
api_logs() {
  local id
  for id in $(docker compose ps -a -q api); do
    docker logs "$@" "$id" 2>/dev/null
  done
}

# Avalia uma expressão JavaScript sobre as linhas JSON da entrada ("lines") e
# as que não são JSON ("bad"); imprime o resultado.
eval_lines() {
  node -e '
    const raw = require("node:fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
    const lines = [], bad = [];
    for (const l of raw) { try { lines.push(JSON.parse(l)); } catch { bad.push(l); } }
    console.log(eval(process.argv[1]));
  ' "$1"
}

# Nenhuma linha fora do formato, e ao menos uma linha.
all_json='lines.length > 0 && bad.length === 0 ? "sim" : `${lines.length} JSON, fora do formato: ${bad.length} (ex.: ${bad[0]})`'

# Inicia um container que deve falhar ao subir: grava o stdout em $OUTPUT e o
# código de saída em $CODE.
run_failing() {
  CODE=0
  OUTPUT=$(timeout 60 docker run --rm "$@" "$IMAGE" 2>/dev/null) || CODE=$?
}

section "inicialização"

run_failing -e DATABASE_URL=postgresql://x:x@localhost:1/x
got=$(printf '%s\n' "$OUTPUT" | eval_lines \
  'bad.length === 0 && lines.some((l) => ["error", "fatal"].includes(l.level) && JSON.stringify(l).includes("JWT_ACCESS_SECRET"))')
if [[ $got == true && $CODE != 0 && $CODE != 124 ]]; then
  ok "Falha na inicialização (exit $CODE)"
else
  fail "Falha na inicialização (exit $CODE): ${OUTPUT:0:200}"
fi

run_failing -e LOG_LEVEL=verboso -e JWT_ACCESS_SECRET=x -e DATABASE_URL=postgresql://x:x@localhost:1/x
got=$(printf '%s\n' "$OUTPUT" | eval_lines \
  'bad.length === 0 && lines.length === 1 && lines[0].level === "fatal" && lines[0].msg.includes("fatal, error, warn, info, debug, trace")')
if [[ $got == true && $CODE != 0 && $CODE != 124 ]]; then
  ok "Nível inválido (exit $CODE)"
else
  fail "Nível inválido (exit $CODE): ${OUTPUT:0:200}"
fi

section "réplicas"

got=$(api_logs | eval_lines "$all_json")
if [[ $got == sim ]]; then ok "Inicialização e requisições em JSON"; else fail "Inicialização e requisições em JSON: $got"; fi

instances=$(docker compose ps -q api | grep -c . || true)
got=$(api_logs | eval_lines 'new Set(lines.map((l) => l.instance)).size')
if [[ $instances == 3 && $got == 3 ]]; then
  ok "Instância identificada entre réplicas"
else
  fail "Instância identificada entre réplicas ($instances réplicas, $got valores)"
fi

got=$(api_logs | eval_lines 'lines.length > 0 && lines.every((l) => l.time && l.level && l.instance && typeof l.msg === "string")')
if [[ $got == true ]]; then ok "Campos comuns presentes"; else fail "Campos comuns presentes"; fi

# Identificador recebido, pelo balanceador: vale na resposta e em uma réplica.
request_id="verify-logs.$$_$RANDOM"
header=$(curl -s -D - -o /dev/null -H "X-Request-Id: $request_id" "$LB_URL/docs-json" |
  tr -d '\r' | sed -nE 's/^x-request-id: (.*)$/\1/Ip')
sleep 1
got=$(api_logs | eval_lines "const m = lines.filter((l) => l.requestId === '$request_id'); \`\${m.length} \${new Set(m.map((l) => l.instance)).size} \${m[0]?.route}\`")
if [[ $header == "$request_id" && $got == "1 1 /docs-json" ]]; then
  ok "Identificador recebido, pelo balanceador"
else
  fail "Identificador recebido, pelo balanceador (header '$header', registros '$got')"
fi

# Erro do cliente pelo balanceador.
request_id="verify-404.$$_$RANDOM"
curl -s -o /dev/null -H "X-Request-Id: $request_id" "$LB_URL/nao-existe" || true
sleep 1
got=$(api_logs | eval_lines "const m = lines.filter((l) => l.requestId === '$request_id'); \`\${m[0]?.route} \${m[0]?.level}\`")
if [[ $got == "unmatched warn" ]]; then ok "Rota inexistente"; else fail "Rota inexistente ($got)"; fi

# Sondas com sucesso: o ambiente ocioso não gera registros delas.
sleep "$IDLE_SECONDS"
got=$(api_logs --since "${IDLE_SECONDS}s" | eval_lines 'bad.length + lines.filter((l) => String(l.route).startsWith("/health/")).length')
# Sem nenhuma linha JSON no histórico, a ausência não provaria nada.
total=$(api_logs | eval_lines 'lines.length')
if [[ $got == 0 && $total != 0 ]]; then ok "Sonda com sucesso"; else fail "Sonda com sucesso ($got registros em ${IDLE_SECONDS}s)"; fi

section "encerramento"

victim=$(docker compose ps -q api | head -1)
if [[ -z $victim ]]; then
  fail "Encerramento em JSON (nenhuma réplica no ar)"
else
  docker stop "$victim" >/dev/null
  exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$victim")
  got=$(docker logs "$victim" 2>/dev/null | eval_lines "$all_json")
  docker compose up -d --wait >/dev/null 2>&1 || true
  if [[ $got == sim && $exit_code == 0 ]]; then
    ok "Encerramento em JSON (exit 0)"
  else
    fail "Encerramento em JSON (exit $exit_code): $got"
  fi
fi

echo
if ((FAILURES > 0)); then
  echo "$FAILURES cenário(s) com falha"
  exit 1
fi
echo "Todos os cenários OK"
