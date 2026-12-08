#!/bin/sh
# Run as postgres only after the production fixture on a disposable database.
set -eu
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
insert into blank.pages (id, user_id) values
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000003'),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000005');
insert into blank.page_invite_attempts (attempted_at, sender_id, recipient_hash)
select now(), '00000000-0000-0000-0000-000000000001', sha256(convert_to(i::text, 'UTF8'))
from generate_series(1, 99) i;
SQL

reserve() {
  PGOPTIONS="-c role=authenticated -c request.jwt.claim.sub=00000000-0000-0000-0000-00000000000$1" \
    psql -XAtq -v ON_ERROR_STOP=1 -c "
      select case when r ? 'delivery_id' and r ? 'lease_id' then 'reserved'
        when r = '{\"limited\": true}'::jsonb then 'limited' else 'unexpected' end
      from (select blank.reserve_page_invitation(
        '00000000-0000-0000-0000-0000000000$2', 'burst-$1@example.com', 'view') as r) result;"
}

# Two different owners and pages compete for the last global send slot.
reserve 3 11 > "$workdir/owner-one" &
pid_one=$!
reserve 5 12 > "$workdir/owner-two" &
pid_two=$!
wait "$pid_one"
wait "$pid_two"
result=$(sort "$workdir/owner-one" "$workdir/owner-two")
expected=$(printf '%s\n' limited reserved)
if [ "$result" != "$expected" ]; then
  printf 'Expected one reservation and one limit, got:\n%s\n' "$result" >&2
  exit 1
fi
printf 'Concurrent invitation budget: one delivery and one rate limit\n'
