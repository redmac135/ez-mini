#!/bin/sh
# Run as postgres only after the production fixture in a disposable database.
set -eu
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
pids=''
for user in 00000000-0000-0000-0000-000000000001 00000000-0000-0000-0000-000000000003; do
  PGOPTIONS="-c role=authenticated -c request.jwt.claim.sub=$user" \
    psql -XAtq -v ON_ERROR_STOP=1 \
      -c "select blank.claim_username('Race Name')->>'claimed'" \
      >"$workdir/$user.out" 2>"$workdir/$user.err" &
  pids="$pids $!"
done
for pid in $pids; do wait "$pid"; done
claims=$(cat "$workdir"/*.out | sort | tr '\n' ' ')
if [ "$claims" != 'false true ' ]; then
  printf 'Expected exactly one normalized username claim winner; got %s\n' "$claims" >&2
  cat "$workdir"/*.err >&2
  exit 1
fi
PGOPTIONS= psql -XAtq -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin
  if (select count(*) from blank.usernames where slug = 'race-name') <> 1 then
    raise exception 'concurrent normalized username claim did not have one winner';
  end if;
end $$;
delete from blank.usernames where slug = 'race-name';
SQL
printf 'Concurrent username claims: %s\n' "$claims"
