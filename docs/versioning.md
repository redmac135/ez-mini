# Versioning and releases

ez-mini tracks four versions. Each one changes for a different reason, and `pnpm release:check` keeps them consistent with [releases.md](releases.md).

| Version            | Where it lives                                                              | Change it when                                                  |
| ------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Release            | `version` in the root `package.json` and `RELEASE_VERSION` in `@ez/version` | Every production release. The apps and the API Worker share it. |
| Sync protocol      | `APP_SYNC_PROTOCOLS` in `@ez/version`, one row per app                      | An API change needs one app's clients to behave differently.    |
| Database migration | `supabase/migrations/` and `DATABASE_MIGRATION` in `@ez/version`            | The Worker needs a new database migration.                      |
| Local data         | Each app's `defineLocalSchema([...])` steps in its storage module           | An app changes what it stores in IndexedDB.                     |

## Client and API compatibility

Every app sends two headers with each API request:

- `x-ez-client`: the app and its release, such as `blank@0.1.0`.
- `x-ez-sync-protocol`: the protocol that app speaks, such as `2`.

Each app has its own row in `APP_SYNC_PROTOCOLS`: the protocol it speaks now (`current`) and the oldest it may still sync with (`minimum`). The Worker holds each request to the row of the app it names. A request that names no known app, such as one from a client released before versioning, is held to the default pair, `SYNC_PROTOCOL_VERSION` and `MIN_SYNC_PROTOCOL_VERSION`, which Repeat and Journey also start from.

Every API response carries the Worker's view:

- `x-ez-api-version`: the Worker's release version.
- `x-ez-api-sync-protocol` and `x-ez-api-sync-protocol-min`: the newest protocol the Worker speaks, and the oldest it still serves, for the app the request names (the default pair for any other).
- `x-ez-latest-client`: the newest released app version.

`GET /v1/version` returns the same information, every app's row, and the database migration the Worker requires.

The Worker checks the protocol on every sync route (`/pages`, `/settings`, `/repeat`, `/journey`):

- A request without the protocol header came from an app released before versioning. The Worker treats it as protocol 1.
- A protocol older than the minimum gets `426 Upgrade Required` with `code: "client_unsupported"`. The app shows **Update required** and keeps every local edit, so the user can reload and sync.
- A protocol newer than the Worker gets `503` with `code: "api_outdated"`. The app shows a sync error and retries later. This happens only while the Worker is behind the apps.
- Account routes do not check the protocol, so an unsupported app can still sign in and out.

The headers are claims from the client. They select compatible behavior only. Every route still authorizes the request from its session, so sending a different version gains nothing.

### Protocol history

| Protocol | Clients                                                                                                                             |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1        | Released before versioning (v0.0.1 and earlier). Send no version headers.                                                           |
| 2        | v0.1.0 and later. Send version headers; Blank merges page text through CRDT documents.                                              |
| 3        | Blank only. Sends the session a request is for in `x-ez-session` and keeps one CRDT document per tab. Repeat and Journey stay on 2. |
| 4        | Blank only, and Blank's minimum. Pages are Yjs documents end to end; whole-text page sync is retired.                               |

The whole-collection `/pages` endpoint of earlier Blank clients is already rejected with a 426, independent of the protocol header.

### Changing the protocol

1. Keep the Worker able to serve every protocol from an app's `minimum` to its `current`. Branch on the request's protocol where behavior differs.
2. Raise one app's `current` in the release that ships that app's new client behavior, and add a row to the table above. **Deploy the Worker before the app**: an app that speaks a protocol the Worker does not know yet gets `503 api_outdated` and keeps its edits, which is also what stops it from sending a header an older Worker would ignore.
3. Raise one app's `minimum` only after that app's older versions no longer need to sync. Only that app's older versions are refused, and their users see **Update required** until they reload. Raising a minimum is a decision of its own, taken after the new version is out.

### What a minimum does not do

A minimum is a rule about the server's data. It does not reach a tab that is already open: that tab keeps running the old code, keeps editing and saving to the device's IndexedDB, and can still overwrite a stored page with plain text or, at sign-out, delete local pages that were never synced. Refusing sync stops only the sync. See [local-first-sync.md](local-first-sync.md) for what a newer tab does about an older one, and for how a new service worker brings the tabs it replaces forward.

## Local data migrations

Each app keeps its IndexedDB upgrades in an ordered list:

```ts
export const REPEAT_LOCAL_SCHEMA = defineLocalSchema([
	{ version: 3, description: 'Baseline: …', upgrade({ db, transaction }) { … } },
	{ version: 4, description: 'Add …', upgrade({ db, transaction }) { … } }
]);
```

When the browser opens the database at a newer version, every step newer than the stored version runs in order inside one `versionchange` transaction. If a step throws, the browser rolls back the whole upgrade and the database keeps its old version and data. The next open retries.

Rules for a new step:

- Append it with the next version number. Never edit or remove a released step.
- Use only synchronous IndexedDB calls on the given `db` and `transaction`.
- Transform records in place. Never drop records that have not synced, such as Blank pages with `syncStatus` other than `synced`.
- Keep the app usable while offline: a step must not need the network.
- A browser cannot open a database with an older app once a newer app has upgraded it. Do not roll the apps back past a release that added a step.
- Record the new version in the **Local data** row of the release in [releases.md](releases.md).

## Database migrations

`supabase/migrations/` holds the server's migration scripts in order. Each file name starts with a unique 14-digit timestamp.

Every migration after `20261216000000` must declare its deploy phase on line 1:

- `-- ez-phase: expand`: safe while the previous Worker is still running; applied before deploying the new Worker.
- `-- ez-phase: contract`: removes or rewrites objects the previous Worker still uses; applied only after the new Worker is live.

Migrations up through `20261216000000` (v0.2.0) are grandfathered (`20261214000001` and `20261215000000` are `contract`; the rest are `expand`). Never modify or remove a migration present at the last release tag. `pnpm release:check` fails on a missing or unknown phase header and on any changed or removed released migration.

Use `node scripts/migrate.mjs plan` (optionally with `--since-tag <tag>` and `--ledger <v1,v2,...>`) to list the pending `expand` and `contract` migrations in timestamp order within each phase. The planner treats the ledger as a set rather than comparing against a single newest applied version, so a `contract` migration older than an already-applied `expand` migration from the same release still plans cleanly. It refuses any ledger version with no migration file and any unapplied file older than the newest applied version that this release did not add.

### Applying, backing up, and restoring migrations

- `node scripts/db-export.mjs --out <file.cms> --manifest <manifest.json>`: reads `DATABASE_URL` from the environment only, verifies TLS, exports the `blank` schema (table rows and function definitions) and `supabase_migrations.schema_migrations` in a single `REPEATABLE READ READ ONLY` transaction, refuses snapshots larger than 256 MiB, encrypts the JSON payload with `openssl cms -encrypt` to the PEM certificate in `BACKUP_PUBLIC_CERT`, and writes a manifest recording the complete ledger version set, newest version, timestamp, and encrypted file SHA-256. It prints counts and file names only.
- `node scripts/migrate.mjs apply --phase expand|contract --backup-manifest <manifest.json>`: reads `DATABASE_URL` from the environment only (the Supabase session pooler string), verifies TLS (`rejectUnauthorized: true`), sets `lock_timeout` and `statement_timeout`, acquires a PostgreSQL session advisory lock, evaluates backup freshness after acquiring the lock (must be under 60 minutes old), verifies the manifest's complete `ledgerVersions` set and encrypted export file SHA-256 against the live ledger, runs the planner to refuse ledger drift, and applies each pending migration for the chosen phase in its own transaction together with its exact-version row in `supabase_migrations.schema_migrations` (`version`, `name`, `statements`). It stops at the first failure (leaving no object and no ledger row for the failed file, emitting SQLSTATE diagnostics without row values) and does nothing for files already in the ledger.
- `node scripts/db-restore.mjs --input <file.cms> [--key-file <private.key>]`: decrypts an export with `openssl cms -decrypt` (using `--key-file` or `BACKUP_PRIVATE_KEY`, enforcing the same 256 MiB plaintext snapshot limit) and loads it into an empty disposable database, refusing if any `blank` table or ledger row already exists.

Known export and restore limits:

- Not a `pg_dump`: it captures `blank` schema table rows, `blank` function definitions, and `supabase_migrations.schema_migrations` only, up to a 256 MiB plaintext snapshot limit.
- No `auth` schema: sign-in records are not backed up or restored, and row loading disables foreign-key triggers (`session_replication_role = 'replica'`).
- Missing schema and security objects on a fresh restore: restoring into an empty database without running migrations first recreates `blank` tables with columns and primary keys only — without column defaults, indexes, foreign keys, row-level security, policies, triggers, or table/function grants (restored functions keep default privileges). In particular, `blank.user_settings` policies, trigger, and grants are not defined by any migration: restoring into the same production project keeps them, whereas a fresh project requires applying migrations and recreating `blank.user_settings` rules separately.

When you add a migration, set `DATABASE_MIGRATION` in `@ez/version` to the newest migration file name without `.sql`. The Worker reports it at `/v1/version`.

## Cutting a release

1. On `dev`, bump `version` in the root `package.json` and `RELEASE_VERSION` in `packages/version/src/index.ts`.
2. Add a `## v<version>` section at the top of [releases.md](releases.md) with the component table and what the release contains.
3. Run `pnpm release:check` and inspect `node scripts/migrate.mjs plan` to review the release's `expand` and `contract` migrations.
4. Apply the planned `expand` migrations to production before merging to `prod`.
5. Open the pull request from `dev` to `prod`. The **Release version is unreleased** check fails if `v<version>` is already tagged.
6. Merging deploys. The tag job checks the version again and pushes the `v<version>` tag for the merged commit. Only then does the deploy job deploy the Worker before the apps. The Worker deployment carries the same tag in Cloudflare.
7. Once the new Worker is live, apply the planned `contract` migrations in timestamp order.

A push to `prod` with a version that is already tagged on another commit stops before deploying. Pushing the tag claims the version: if two pushes to `prod` carry the same version, only the first one to push the tag deploys. If a deploy fails after tagging, re-run it for the same commit, or bump the version to ship a different commit.
