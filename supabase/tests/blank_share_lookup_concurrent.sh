#!/bin/sh
# Run as postgres only after the production fixture in an otherwise empty disposable DB.
set -eu
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
export PGOPTIONS='-c role=authenticated -c request.jwt.claim.sub=00000000-0000-0000-0000-000000000001'
PGOPTIONS= psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
insert into blank.share_recipient_lookup_budget (user_id, tokens, updated_at)
values ('00000000-0000-0000-0000-000000000001', 3, clock_timestamp() + interval '1 day');
SQL
# Separate concurrent sessions share the same three tokens. Capture SQLSTATE so
# authentication, connectivity or other database failures cannot count as a pass.
pids=''
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  psql -XAtq -v VERBOSITY=sqlstate -c "select blank.lookup_share_recipient('burst-$i@example.com')" \
    >"$workdir/$i.out" 2>"$workdir/$i.err" &
  pids="$pids $!"
done
for pid in $pids; do wait "$pid" || true; done
matches=$(grep -hxcF '{"exists": false}' "$workdir"/*.out | awk '{sum += $1} END {print sum}')
limited=$(grep -hxcF 'ERROR:  PT429' "$workdir"/*.err | awk '{sum += $1} END {print sum}')
if [ "$matches" -ne 3 ] || [ "$limited" -ne 9 ]; then
  printf 'Expected 3 successful lookups and 9 rate limits; got %s and %s\n' "$matches" "$limited" >&2
  exit 1
fi
printf 'Concurrent share lookup budget: %s lookups, %s rate limits\n' "$matches" "$limited"
