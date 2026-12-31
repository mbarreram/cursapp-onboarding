#!/usr/bin/env bash
set -euo pipefail
psql_args=(-h localhost -U postgres -d continuity_test -X -qAt -v ON_ERROR_STOP=1)
sql() { psql "${psql_args[@]}" "$@"; }
course=10000000-0000-0000-0000-000000000004
actor=30000000-0000-0000-0000-000000000001
as_actor="set role authenticated; select set_config('request.jwt.claim.sub','$actor',false);"
sql -c "$as_actor select public.mx_continuity_prepare('$course','81000000-0000-0000-0000-000000000001','{\"cutoff_date\":\"2025-12-31\",\"opening_cash\":20,\"prior_debt\":100}'); select public.mx_continuity_prepare('$course','81000000-0000-0000-0000-000000000002','{\"cutoff_date\":\"2025-12-31\",\"opening_cash\":30,\"prior_debt\":100}');" >/dev/null
mapfile -t ids < <(sql -c "select id from private.mx_financial_openings where course_id='$course' order by request_id")
test "${#ids[@]}" = 2
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
run_pair() {
  local q1="$1" q2="$2" expected="$3"
  sql -c "begin; $as_actor $q1; select pg_sleep(1); commit;" >"$tmp/one" 2>&1 & local a=$!
  sql -c "begin; $as_actor $q2; select pg_sleep(1); commit;" >"$tmp/two" 2>&1 & local b=$!
  local r1=0 r2=0
  wait "$a" || r1=$?
  wait "$b" || r2=$?
  cat "$tmp/one" "$tmp/two"
  if [[ "$r1" = 0 && "$r2" != 0 ]]; then grep -F "$expected" "$tmp/two"
  elif [[ "$r2" = 0 && "$r1" != 0 ]]; then grep -F "$expected" "$tmp/one"
  else echo "expected exactly one success, got $r1/$r2"; exit 1; fi
}
run_pair "select public.mx_continuity_confirm('$course','${ids[0]}')" "select public.mx_continuity_confirm('$course','${ids[1]}')" 'El curso ya tiene una apertura confirmada'
opening=$(sql -c "select id from private.mx_financial_openings where course_id='$course' and confirmed_at is not null")
test "$(sql -c "select count(*) from private.mx_financial_openings where course_id='$course' and confirmed_at is not null")" = 1
sql -c "insert into public.miembros_curso values
 ('20000000-0000-0000-0000-000000000041','$course','30000000-0000-0000-0000-000000000041','apoderado','aprobado','Alumno A'),
 ('20000000-0000-0000-0000-000000000042','$course','30000000-0000-0000-0000-000000000042','apoderado','aprobado','Alumno B');"
run_pair "select public.mx_continuity_allocate('$course','$opening','82000000-0000-0000-0000-000000000001','[{\"member_id\":\"20000000-0000-0000-0000-000000000041\",\"debt\":75}]')" "select public.mx_continuity_allocate('$course','$opening','82000000-0000-0000-0000-000000000002','[{\"member_id\":\"20000000-0000-0000-0000-000000000042\",\"debt\":75}]')" 'El lote supera los totales históricos declarados'
test "$(sql -c "select count(*)||':'||sum(debt) from private.mx_financial_allocations where opening_id='$opening'")" = '1:75'
test "$(sql -c "select count(*) from private.mx_financial_allocation_batches where opening_id='$opening'")" = 1
echo FINANCIAL_CONTINUITY_CONCURRENCY_OK
