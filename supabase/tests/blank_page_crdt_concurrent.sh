#!/bin/sh
# Run as postgres only after the production fixture in an otherwise empty disposable DB.
set -eu
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
page=00000000-0000-0000-0000-000000000040
PGOPTIONS= psql -Xq -v ON_ERROR_STOP=1 <<SQL
insert into blank.pages (id, user_id, title, content, revision, change_seq, crdt_enabled)
values ('$page', '00000000-0000-0000-0000-000000000001', 'race', 'race', 1, 0, true);
insert into blank.page_docs (page_id, state) values ('$page', '\x00');
insert into blank.page_shares (page_id, email, role, created_by)
values ('$page', 'editor@example.com', 'edit', '00000000-0000-0000-0000-000000000001');
SQL
# The owner and a shared editor append at once from separate sessions. Every append
# must get its own sequence and its own change-feed position.
pids=''
for i in 1 2 3 4 5 6 7 8 9 10; do
  if [ $((i % 2)) -eq 0 ]; then user=00000000-0000-0000-0000-000000000001
  else user=00000000-0000-0000-0000-000000000005; fi
  byte=$(printf '%02x' "$i")
  PGOPTIONS="-c role=authenticated -c request.jwt.claim.sub=$user" psql -XAtq -v ON_ERROR_STOP=1 \
    -c "select blank.append_page_update('$page', encode('\\x$byte'::bytea, 'base64'), $i, null)->>'seq'" \
    >"$workdir/$i.out" 2>"$workdir/$i.err" &
  pids="$pids $!"
done
for pid in $pids; do wait "$pid" || true; done
seqs=$(cat "$workdir"/*.out | sort -n | tr '\n' ' ')
if [ "$seqs" != "1 2 3 4 5 6 7 8 9 10 " ]; then
  printf 'Expected sequences 1-10; got %s\n' "$seqs" >&2
  cat "$workdir"/*.err >&2
  exit 1
fi
PGOPTIONS= psql -XAtq -v ON_ERROR_STOP=1 <<SQL
do \$\$ begin
  if (select crdt_seq from blank.pages where id = '$page') <> 10
    or (select count(*) from blank.page_doc_updates where page_id = '$page') <> 10
    or (select revision from blank.pages where id = '$page') <> 11 then
    raise exception 'concurrent appends lost or reordered';
  end if;
end \$\$;
delete from blank.pages where id = '$page';
SQL
printf 'Concurrent document appends: %s\n' "$seqs"
