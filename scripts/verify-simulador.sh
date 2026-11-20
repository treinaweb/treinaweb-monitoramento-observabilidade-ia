#!/usr/bin/env bash
# Verificação do simulador de carga (change 008-simulador-carga).
#
# Uso: scripts/verify-simulador.sh            # cenários automáticos (~3 min)
#      scripts/verify-simulador.sh --manual   # + perfil de carga com 1 réplica
#
# ATENÇÃO: recria o ambiente local do zero (docker compose down -v), porque
# um dos cenários exige o banco só com o administrador.
#
# Cada execução do simulador grava load/results/summary-<PROFILE>.json
# (handleSummary), que este script lê com node. Formato:
#   { profile, runId, operations: { "<MÉTODO /rota>": n }, status: { "<código>": n },
#     logins, sessionUsers, authenticatedRequests, serverErrors }
set -euo pipefail

cd "$(dirname "$0")/.."

FAILURES=0
SUMMARY=load/results/summary-smoke.json

ok() { printf '  \033[32mOK\033[0m     %s\n' "$1"; }
fail() {
  printf '  \033[31mFALHA\033[0m  %s\n' "$1"
  FAILURES=$((FAILURES + 1))
}
section() { printf '\n== %s ==\n' "$1"; }

sql() {
  docker compose exec -T postgres psql -U treinadesk -d treinadesk -tAc "$1"
}

# Roda o simulador pelo serviço "load" do Compose; imprime só o código de saída.
run_sim() {
  local code=0
  docker compose --profile load run --rm -T "$@" load >load/results/last-run.log 2>&1 || code=$?
  echo "$code"
}

# Lê um valor do resumo JSON: expressão JS sobre "s" (ex.: s.status["401"]).
summary() {
  node -e "const s=require('./$SUMMARY'); const v=($1); console.log(v ?? 0)"
}

counts() {
  sql "select (select count(*) from users) || ' ' || (select count(*) from categories) || ' ' || (select count(*) from tickets)"
}

prepare() {
  section "preparação"
  mkdir -p load/results
  # O k6 roda como outro usuário (uid 12345) e precisa gravar o resumo aqui.
  chmod a+rwx load/results
  docker compose down -v >/dev/null 2>&1
  docker compose up -d --wait >/dev/null 2>&1
  # NODE_ENV=production: o seed cria só o ADMIN, sem os dados de teste.
  docker compose --profile seed run --rm -T -e NODE_ENV=production seed >/dev/null 2>&1
  echo "  ambiente recriado; banco com $(sql 'select count(*) from users') usuário(s)"
}

config_invalida() {
  section "configuração"
  local before code
  before=$(counts)

  code=$(run_sim -e PROFILE=inexistente)
  if [[ $code != 0 && $(counts) == "$before" ]]; then ok "Perfil inexistente (exit $code)"; else fail "Perfil inexistente (exit $code)"; fi

  code=$(run_sim -e PROFILE=smoke -e ERROR_RATE=2)
  if [[ $code != 0 && $(counts) == "$before" ]]; then ok "Taxa de erro fora do intervalo (exit $code)"; else fail "Taxa de erro fora do intervalo (exit $code)"; fi

  code=$(run_sim -e PROFILE=smoke -e ADMIN_PASSWORD=senha-errada-123)
  if [[ $code != 0 && $(counts) == "$before" ]]; then ok "Credenciais do administrador inválidas (exit $code)"; else fail "Credenciais do administrador inválidas (exit $code, contagens $before -> $(counts))"; fi
}

primeira_execucao() {
  section "smoke com ERROR_RATE=0 (banco só com o administrador)"
  local started code
  started=$(sql "select now()")
  rm -f "$SUMMARY"
  code=$(run_sim -e PROFILE=smoke -e ERROR_RATE=0)

  local support categories
  support=$(sql "select count(*) from users where role = 'SUPPORT' and email like 'sim-atendente-%@carga.local'")
  categories=$(sql "select count(*) from categories where name like '[sim]%'")
  if [[ $code == 0 && $support -gt 0 && $categories -gt 0 ]]; then
    ok "Banco só com o administrador ($support atendentes, $categories categorias)"
  else
    fail "Banco só com o administrador (exit $code, $support atendentes, $categories categorias; ver load/results/last-run.log)"
  fi

  local bad_users bad_tickets bad_categories
  bad_users=$(sql "select count(*) from users where created_at >= '$started' and email not like 'sim-%@carga.local'")
  bad_tickets=$(sql "select count(*) from tickets where created_at >= '$started' and title not like '[sim]%'")
  bad_categories=$(sql "select count(*) from categories where created_at >= '$started' and name not like '[sim]%'")
  if [[ $bad_users == 0 && $bad_tickets == 0 && $bad_categories == 0 ]]; then
    ok "Dados criados identificáveis"
  else
    fail "Dados criados identificáveis ($bad_users usuários, $bad_tickets tickets, $bad_categories categorias fora do padrão)"
  fi

  local cycled
  cycled=$(sql "select count(*) from tickets where created_at >= '$started' and title like '[sim]%' and assignee_id is not null and status <> 'OPEN'")
  if [[ $cycled -gt 0 ]]; then ok "Ticket percorre o ciclo ($cycled tickets)"; else fail "Ticket percorre o ciclo (nenhum ticket atribuído e fora de OPEN)"; fi

  if [[ ! -f $SUMMARY ]]; then
    fail "Resumo $SUMMARY não foi gerado"
    return
  fi

  local missing
  missing=$(node -e "
    const s = require('./$SUMMARY');
    const ops = ['POST /users', 'POST /auth/login', 'GET /categories', 'POST /tickets',
      'GET /tickets', 'GET /tickets/:id', 'PATCH /tickets/:id/assign',
      'PATCH /tickets/:id/status', 'POST /tickets/:id/comments',
      'GET /tickets/:id/comments', 'GET /users'];
    console.log(ops.filter((op) => !(s.operations[op] > 0)).join(', '));
  ")
  if [[ -z $missing ]]; then ok "Cobertura das operações no smoke"; else fail "Cobertura das operações no smoke (faltam: $missing)"; fi

  local logins users authenticated
  logins=$(summary 's.logins')
  users=$(summary 's.sessionUsers')
  authenticated=$(summary 's.authenticatedRequests')
  if ((logins <= users + 1 && logins < authenticated)); then
    ok "Login não se repete a cada requisição ($logins logins, $users usuários, $authenticated autenticadas)"
  else
    fail "Login não se repete a cada requisição ($logins logins, $users usuários, $authenticated autenticadas)"
  fi

  local s400 s401 s403
  s400=$(summary 's.status["400"]')
  s401=$(summary 's.status["401"]')
  s403=$(summary 's.status["403"]')
  if [[ $s400 == 0 && $s401 == 0 && $s403 == 0 ]]; then ok "Sem erros injetados"; else fail "Sem erros injetados (400=$s400 401=$s401 403=$s403)"; fi
}

segunda_execucao() {
  section "smoke com ERROR_RATE=0.5 (reexecução)"
  local support_before categories_before code
  support_before=$(sql "select count(*) from users where email like 'sim-atendente-%@carga.local'")
  categories_before=$(sql "select count(*) from categories where name like '[sim]%'")
  rm -f "$SUMMARY"
  code=$(run_sim -e PROFILE=smoke -e ERROR_RATE=0.5)

  local support_after categories_after
  support_after=$(sql "select count(*) from users where email like 'sim-atendente-%@carga.local'")
  categories_after=$(sql "select count(*) from categories where name like '[sim]%'")
  if [[ $code == 0 && $support_after == "$support_before" && $categories_after == "$categories_before" ]]; then
    ok "Execução repetida"
  else
    fail "Execução repetida (exit $code, atendentes $support_before -> $support_after, categorias $categories_before -> $categories_after)"
  fi

  if [[ ! -f $SUMMARY ]]; then
    fail "Resumo $SUMMARY não foi gerado"
    return
  fi
  local absent=""
  for status in 400 401 403 404 422; do
    [[ $(summary "s.status[\"$status\"]") -gt 0 ]] || absent+=" $status"
  done
  if [[ $code == 0 && -z $absent ]]; then ok "Com erros injetados"; else fail "Com erros injetados (exit $code, ausentes:${absent:- nenhum})"; fi
}

api_indisponivel() {
  section "API indisponível"
  docker compose stop api >/dev/null 2>&1
  local code
  code=$(run_sim -e PROFILE=smoke)
  docker compose up -d --wait >/dev/null 2>&1
  if [[ $code != 0 ]]; then ok "API indisponível no smoke (exit $code)"; else fail "API indisponível no smoke (exit 0)"; fi
}

# Manual (minutos): perfil de carga contra uma réplica só, para forçar
# lentidão e erros; o simulador deve terminar com 0 e imprimir o resumo.
manual() {
  section "manual: perfil de carga não reprova a API"
  docker compose up -d --wait --scale api=1 >/dev/null 2>&1
  local code
  code=$(run_sim -e PROFILE=spike)
  docker compose up -d --wait >/dev/null 2>&1
  tail -40 load/results/last-run.log
  if [[ $code == 0 ]]; then ok "Perfil de carga não reprova a API"; else fail "Perfil de carga não reprova a API (exit $code)"; fi
}

prepare
config_invalida
primeira_execucao
segunda_execucao
api_indisponivel
[[ ${1:-} == --manual ]] && manual

echo
if ((FAILURES > 0)); then
  echo "$FAILURES cenário(s) com falha"
  exit 1
fi
echo "Todos os cenários OK"
