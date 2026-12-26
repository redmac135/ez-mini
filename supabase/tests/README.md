# Blank page sync migration rehearsal

Run this only against an empty disposable database, never a shared or production database.
The following creates a temporary PostgreSQL 17.6 container with no network, using only
synthetic data. It does not connect to Supabase or mutate the host database:

```sh
docker run --rm --network none --user 100:101 \
  -v "$(pwd)/supabase:/fixture:ro" --entrypoint bash \
  public.ecr.aws/supabase/postgres:17.6.1.156 -ec '
    initdb -D /tmp/pgdata -A trust --no-instructions >/dev/null
    pg_ctl -D /tmp/pgdata -o "-k /tmp -c listen_addresses= -c unix_socket_permissions=0700" -l /tmp/pg.log start >/dev/null
    trap "pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null" EXIT
    export PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres
    psql -f /fixture/tests/blank_page_sync_production_fixture.sql
    sh /fixture/tests/blank_page_invitation_concurrent.sh
    sh /fixture/tests/blank_share_lookup_concurrent.sh
    sh /fixture/tests/blank_page_crdt_concurrent.sh
    sh /fixture/tests/blank_username_concurrent.sh
    sh /fixture/tests/blank_page_link_keys_concurrent.sh
  '
```

The fixture models the observed table, roles, full PostgreSQL 17 grants, default ACLs,
RLS, foreign key and timestamp trigger. It also exercises separately granted column
privileges. It runs the migration as `postgres` in a transaction and checks effective
grants, ownership, security-definer functions, direct access denial and RPC behavior.
It then applies the page sharing and recipient lookup migrations and runs `blank_page_sharing.sql`,
which covers confirmed-account lookup, existing-only grants, owner, view, edit, and unauthorized access.
The lookup budget tests exercise a large paste burst, a limited account, another unaffected account,
refill, and simultaneous requests in separate sessions sharing one budget.
The fixture also applies the invitation migration and runs `blank_page_invitations.sql`.
It tests reservation authorization, retry leases, cancellation, quotas and conversion
from an unconfirmed to a confirmed matching email using synthetic database rows.
It also checks that in-flight deliveries hold page share slots against direct shares.
The concurrency check exercises two owners competing for the last global send slot.
SQL tests never contact Resend.
The fixture then installs a recording stub for Supabase's `realtime.send`, applies the CRDT
migration and runs `blank_page_crdt.sql`. It inserts a test-only Worker key hash as `postgres`
and checks direct access denial, that every document write RPC refuses a missing or wrong key
for owners, editors and viewers, revision-guarded seeding, owner, editor, viewer and outsider access,
`updated_at` moving with appends, the projection size cap, the change feed, metadata-only deletes,
projection and compaction guards, and content-free doorbell payloads. It reruns the sync and
sharing suites against the new functions. The CRDT concurrency check has an owner and an editor
append from separate sessions and requires gap-free sequences, while a concurrent append without
the Worker key is refused.
The link-sharing migration and `blank_page_links.sql` then verify that usernames use canonical collision-resistant slugs (`Bob Marley` and `BOB-MARLEY` cannot both be claimed), page slugs conflict only within one username, only explicitly shared vanity URLs resolve, view URLs cannot append, anonymous edit URLs retain fruit labels, slug changes and revocation stop old URLs from resolving, and link-control tables are not directly readable. `blank_username_concurrent.sh` races two normalized claims and requires exactly one winner.
Last, the fixture applies the document read guard and runs `blank_page_doc_read_guard.sql`: direct reads by
anyone but the owner are refused without the Worker key, for share recipients and link visitors alike, while
owner reads and pages without a document are unaffected.

Then it applies the Blank protocol 4 migration and runs `blank_page_local_first.sql`: pages are created only by the
Worker from a first update (a wrong key is refused, a retried create changes nothing, a future creation time is not
stored, and another account or an editor cannot create over an existing page), a 1,000,000-character update fits in one
append, the owner feed and the shared feed carry no page text and honour their cursor, a revoked share and a deleted page
leave every recipient's list, and a deleted page refuses further updates and cannot be created again. Last, it applies
the migration that retires whole-text sync, checks that `write_page`, `write_shared_page`, `sync_pages` and
`shared_pages` and `seed_page_doc` are gone, and runs `blank_page_local_first.sql` again.

For production rollout requirements and the sync contract, see the [API README](../../apps/api/README.md#api-shape).
Finally the fixture seeds old-model link rows, applies `20261215000000_blank_link_levels_and_keys.sql` and runs `blank_page_link_keys.sql`: active view and edit rows become public view and public edit (edit winning when both exist, revoked rows staying private), a vanity path alone never opens an unlisted page, a key alone opens its page and keeps working after the account and page are renamed, wrong, other-page and revoked keys all get the same not-found answer, a view key cannot append, the owner can switch a key's role and read its key back, a page holds at most 20 active keys, and the old link functions are gone. `blank_page_link_keys_concurrent.sh` revokes a key while a write using it waits on the page lock and requires the write to be refused.

The fixture applies `20261216000000_blank_page_client_ids.sql` and runs `blank_page_client_ids.sql`: with the Worker's key, the first author of a page's Yjs client id keeps it, a repeat claim is no conflict, another author gets back exactly the ids someone else holds and claims the free ones, and a wrong or missing key, a malformed author, negative or over-32-bit ids and direct table access are all refused.

Finally, it applies `20261217000000_blank_default_usernames.sql` and checks default generation, conflicts, reserved names, existing claims and new accounts. It then applies the username-reservations migration and checks that renamed or deleted accounts' former names cannot be claimed by another account, while the original owner can reclaim a name.

`blank_page_doc_row.sql` covers `20261218000000_blank_page_doc_row.sql`: run it after every migration on a
disposable database with the bootstrap schema. It fails if a newly created page has no `blank.page_docs`
row, if its public link is refused, or if compaction discards updates without storing the snapshot.

`blank_page_docs_batch.sql` covers `20261226000000_blank_page_docs_batch.sql`, run the same way. It checks that
`get_page_docs` answers many pages in one call in the order asked, without the plain-text projection; sends a
compacted page's snapshot only to a device behind the compaction; reports a cursor ahead of the server; answers a
repeated id once; defers pages past its byte budget while always serving the first; refuses bad ids and more than
100 pages; makes a share recipient read through the Worker's key and from the start; lists pages the caller cannot
read as missing; and that both page feeds now carry titles.

`blank_page_access.sql` covers `20261228000000_blank_page_access.sql`, run the same way. It checks that `get_page_access`
answers only through the Worker's key, gives the best of an account's share and a link's grant, names the owner without
any page text, says whether the page shows a photo, and treats a missing link, a wrong, other-page or revoked key and a
deleted page alike.
