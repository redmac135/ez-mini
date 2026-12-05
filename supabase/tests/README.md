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
    sh /fixture/tests/blank_share_lookup_concurrent.sh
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
For production rollout requirements and the sync contract, see the [API README](../../apps/api/README.md#api-shape).
