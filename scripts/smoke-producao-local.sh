#!/usr/bin/env bash
# Smoke test do ambiente de produção local (change 007-producao-local).
#
# Uso: scripts/smoke-producao-local.sh [imagem|ambiente|tudo]   (padrão: tudo)
#
#   imagem   constrói a imagem de runtime e a testa isolada (docker run), usando
#            só o Postgres do Compose.
#   ambiente assume o ambiente no ar e com o banco limpo:
#              docker compose down -v && docker compose up -d --wait
#            e verifica balanceamento, escala, réplica parada e seed.
#
# Sai com código diferente de zero se algum cenário falhar.
set -euo pipefail

cd "$(dirname "$0")/.."

LB_URL="http://localhost:8080"
NETWORK="treinadesk_default"
INTERNAL_DB_URL="postgresql://treinadesk:treinadesk@postgres:5432/treinadesk"
SMOKE_IMAGE="treinadesk-api:smoke"
SMOKE_CONTAINER="treinadesk-smoke-api"

FAILURES=0

ok() { printf '  \033[32mOK\033[0m     %s\n' "$1"; }
fail() {
  printf '  \033[31mFALHA\033[0m  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}
section() { printf '\n== %s ==\n' "$1"; }

# Verifica /health/ready de dentro do container (a imagem slim não tem curl).
container_ready() {
  docker exec "$1" node -e \
    "fetch('http://127.0.0.1:3000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
    >/dev/null 2>&1
}

# Imprime quantos valores distintos de "instance" vieram em N chamadas a
# /health/live pelo balanceador; imprime -1 se alguma resposta não for 200.
distinct_instances() {
  local n=$1 i body code instances=""
  for ((i = 0; i < n; i++)); do
    body=$(curl -s -w '\n%{http_code}' "$LB_URL/health/live") || {
      echo -1
      return
    }
    code=${body##*$'\n'}
    if [[ $code != 200 ]]; then
      echo -1
      return
    fi
    instances+=$(printf '%s' "${body%$'\n'*}" | sed -E 's/.*"instance":"([^"]*)".*/\1/')$'\n'
  done
  printf '%s' "$instances" | sort -u | grep -c .
}

# Repete distinct_instances até obter o valor esperado ou estourar o timeout.
wait_distinct() {
  local requests=$1 expected=$2 timeout=${3:-60} start=$SECONDS got
  while ((SECONDS - start < timeout)); do
    got=$(distinct_instances "$requests")
    [[ $got == "$expected" ]] && return 0
    sleep 2
  done
  echo "    (último resultado: $got instâncias distintas)" >&2
  return 1
}

# Imprime o status HTTP; 000 se a conexão falhar (sem abortar o script).
http_status() {
  curl -s -o /dev/null -w '%{http_code}' "$@" || true
}

login_status() {
  http_status -X POST "$LB_URL/auth/login" -H 'Content-Type: application/json' \
    -d '{"email":"ana@teste.com","password":"senhaSegura123"}'
}

smoke_imagem() {
  section "imagem"

  local created_env=false
  if [[ ! -e .env ]]; then
    echo 'JWT_ACCESS_SECRET="segredo-que-nao-pode-ir-para-a-imagem"' >.env
    created_env=true
  fi
  if ! docker build -q --target runtime -t "$SMOKE_IMAGE" . >/dev/null; then
    if $created_env; then rm -f .env; fi
    fail "build da imagem de runtime"
    return
  fi
  if $created_env; then rm -f .env; fi

  # Imagem sem segredos: nenhum .env copiado do repositório.
  local found
  found=$(docker run --rm --entrypoint sh "$SMOKE_IMAGE" -c \
    "find / -xdev \( -path /proc -o -path '*/node_modules' \) -prune -o -name '.env*' -print 2>/dev/null || true")
  if [[ -z $found ]]; then ok "Imagem sem segredos"; else fail "Imagem sem segredos: $found"; fi

  docker compose up -d --wait postgres >/dev/null 2>&1

  # Segredo obrigatório ausente: o processo termina com código != 0.
  local code=0
  timeout 60 docker run --rm --network "$NETWORK" \
    -e DATABASE_URL="$INTERNAL_DB_URL" "$SMOKE_IMAGE" >/dev/null 2>&1 || code=$?
  if [[ $code != 0 && $code != 124 ]]; then
    ok "Segredo obrigatório ausente (exit $code)"
  else
    fail "Segredo obrigatório ausente (exit $code)"
  fi

  # Execução sem arquivo .env: só variáveis de ambiente.
  docker rm -f "$SMOKE_CONTAINER" >/dev/null 2>&1 || true
  docker run -d --name "$SMOKE_CONTAINER" --network "$NETWORK" \
    -e DATABASE_URL="$INTERNAL_DB_URL" -e JWT_ACCESS_SECRET=segredo-de-smoke \
    "$SMOKE_IMAGE" >/dev/null
  local start=$SECONDS ready=false
  while ((SECONDS - start < 30)); do
    if container_ready "$SMOKE_CONTAINER"; then ready=true && break; fi
    sleep 1
  done
  if $ready; then ok "Execução sem arquivo .env"; else fail "Execução sem arquivo .env"; fi

  # Encerramento de instância ociosa: docker stop (SIGTERM) -> exit 0 em até 10s.
  start=$SECONDS
  docker stop -t 15 "$SMOKE_CONTAINER" >/dev/null
  local elapsed=$((SECONDS - start)) exit_code
  exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$SMOKE_CONTAINER")
  docker rm -f "$SMOKE_CONTAINER" >/dev/null
  if [[ $exit_code == 0 && $elapsed -le 10 ]]; then
    ok "Encerramento de instância ociosa (exit 0 em ${elapsed}s)"
  else
    fail "Encerramento de instância ociosa (exit $exit_code em ${elapsed}s)"
  fi

  # Processo da aplicação não roda como root.
  local uid
  uid=$(docker run --rm --entrypoint id "$SMOKE_IMAGE" -u)
  if [[ $uid != 0 ]]; then ok "Usuário não-root (uid $uid)"; else fail "Usuário não-root (uid 0)"; fi
}

smoke_ambiente() {
  section "ambiente"
  echo "  (requer: docker compose down -v && docker compose up -d --wait)"

  # Banco vazio na primeira inicialização: migrations aplicadas antes da API.
  local email status
  email="smoke-$(date +%s)@teste.com"
  status=$(http_status -X POST "$LB_URL/users" -H 'Content-Type: application/json' \
    -d "{\"name\":\"Smoke\",\"email\":\"$email\",\"password\":\"senha-forte-123\"}")
  if [[ $status == 201 ]]; then ok "Banco vazio na primeira inicialização"; else fail "Banco vazio na primeira inicialização (POST /users -> $status)"; fi

  # Inicialização padrão sem dados de teste.
  status=$(login_status)
  if [[ $status == 401 ]]; then ok "Inicialização padrão sem dados de teste"; else fail "Inicialização padrão sem dados de teste (login -> $status)"; fi

  # Requisições distribuídas entre as instâncias.
  local got
  got=$(distinct_instances 12)
  if [[ $got == 3 ]]; then ok "Requisições distribuídas entre as instâncias"; else fail "Requisições distribuídas ($got instâncias distintas, esperado 3)"; fi

  # Instâncias acessíveis só pelo balanceador: nenhuma porta publicada no host.
  local running published
  running=$(docker compose ps api -q 2>/dev/null | grep -c . || true)
  published=$(docker compose ps api --format '{{.Publishers}}' 2>/dev/null | grep -c 'PublishedPort:[1-9]' || true)
  # O Compose v5 imprime ":0" (exit 0) para porta não publicada.
  local mapped
  mapped=$(docker compose port api 3000 2>/dev/null || true)
  if ((running > 0)) && [[ ! $mapped =~ :[1-9] ]] && [[ $published == 0 ]]; then
    ok "Instâncias acessíveis só pelo balanceador"
  else
    fail "Instâncias acessíveis só pelo balanceador ($running instâncias, $published com porta publicada)"
  fi

  # Escalar para mais instâncias (o balanceador converge sozinho).
  docker compose up -d --wait --scale api=5 >/dev/null 2>&1 || true
  if wait_distinct 20 5 60; then ok "Escalar para mais instâncias"; else fail "Escalar para mais instâncias"; fi
  docker compose up -d --wait --scale api=3 >/dev/null 2>&1 || true
  wait_distinct 12 3 60 || true

  # Uma instância parada: as demais continuam atendendo.
  local victim
  victim=$(docker compose ps api -q 2>/dev/null | head -1 || true)
  [[ -n $victim ]] && docker stop "$victim" >/dev/null
  if wait_distinct 12 2 60; then ok "Uma instância parada"; else fail "Uma instância parada"; fi
  docker compose up -d --wait >/dev/null 2>&1 || true
  wait_distinct 12 3 60 || true

  # Carga dos dados de teste (profile seed).
  docker compose --profile seed run --rm seed >/dev/null 2>&1 || true
  status=$(login_status)
  if [[ $status == 200 ]]; then ok "Carga dos dados de teste"; else fail "Carga dos dados de teste (login -> $status)"; fi
}

case "${1:-tudo}" in
imagem) smoke_imagem ;;
ambiente) smoke_ambiente ;;
tudo)
  smoke_imagem
  smoke_ambiente
  ;;
*)
  echo "uso: $0 [imagem|ambiente|tudo]" >&2
  exit 2
  ;;
esac

echo
if ((FAILURES > 0)); then
  echo "$FAILURES cenário(s) com falha"
  exit 1
fi
echo "Todos os cenários OK"
