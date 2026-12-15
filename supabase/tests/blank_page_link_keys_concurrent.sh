#!/bin/sh
# Run as postgres after blank_page_link_keys.sql in the disposable fixture. An edit key is
# revoked while a write using it waits on the page lock: the write must be refused, because
# access is checked again once the lock is held.
set -eu
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
page=00000000-0000-0000-0000-000000000300
secret=race-key-0123456789abcdefgh
key=$(printf '%s' "$secret" | sha256sum | cut -d' ' -f1)
PGOPTIONS= psql -Xq -v ON_ERROR_STOP=1 <<SQL
insert into blank.page_link_keys (id, page_id, role, key_hash, key, created_by)
values ('00000000-0000-0000-0000-0000000000a1', '$page', 'edit', decode('$key', 'hex'), '$secret', '00000000-0000-0000-0000-000000000030');
update blank.page_public_access set level = 'view' where page_id = '$page';
SQL
# Page 300 is public view, so the key is what grants edit. The owner revokes it and holds the
# page lock for three seconds; the append starts one second in and queues behind that lock.
PGOPTIONS="-c role=authenticated -c request.jwt.claim.sub=00000000-0000-0000-0000-000000000030" \
  psql -XAtq -v ON_ERROR_STOP=1 >"$workdir/revoke.out" 2>"$workdir/revoke.err" <<SQL &
begin;
select blank.revoke_page_link_key('$page', '00000000-0000-0000-0000-0000000000a1');
select pg_sleep(3);
commit;
SQL
revoker=$!
sleep 1
status=0
PGOPTIONS="-c role=anon" psql -XAtq -v ON_ERROR_STOP=1 \
  -c "select blank.append_page_link_update('$page', 'key-owner', 'p300', '$key', 'AA==', 77, 'Mango', 'link-keys-worker-key')" \
  >"$workdir/append.out" 2>"$workdir/append.err" || status=$?
wait "$revoker"
if [ "$status" -eq 0 ] || ! grep -q 'page link not found' "$workdir/append.err"; then
  printf 'A write racing a revoke was not refused\n' >&2
  cat "$workdir/append.out" "$workdir/append.err" >&2
  exit 1
fi
PGOPTIONS= psql -XAtq -v ON_ERROR_STOP=1 <<SQL
delete from blank.page_link_keys where id = '00000000-0000-0000-0000-0000000000a1';
SQL
printf 'Revoke racing a write: refused\n'
