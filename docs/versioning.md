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

The Worker checks the protocol on every sync route (`/pages`, `/settings`, `/repeat`, `/journey`, `/connect`):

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

ez-connect (`/connect`) started at protocol 2 and has never had clients without version headers, so its minimum is also 2.

The whole-collection `/pages` endpoint of earlier Blank clients is already rejected with a 426, independent of the protocol header.

### Changing the protocol

1. Keep the Worker able to serve every protocol from an app's `minimum` to its `current`. Branch on the request's protocol where behavior differs.
2. Raise one app's `current` in the release that ships that app's new client behavior, and add a row to the table above. **Deploy the Worker before the app**: an app that speaks a protocol the Worker does not know yet gets `503 api_outdated` and keeps its edits, which is also what stops it from sending a header an older Worker would ignore.
3. Raise one app's `minimum` only after that app's older versions no longer need to sync. Only that app's older versions are refused, and their users see **Update required** until they reload. Raising a minimum is a decision of its own, taken after the new version is out.

### What a minimum does not do

A minimum is a rule about the server's data. It does not reach a tab that is already open: that tab keeps running the old code, keeps editing and saving to the device's IndexedDB, and can still overwrite a stored page with plain text or, at sign-out, delete local pages that were never synced. Refusing sync stops only the sync. The refusal makes the tab look for the new version at once and offer **Reload** ([offline-and-updates.md](offline-and-updates.md)). See [local-first-sync.md](local-first-sync.md) for what a newer tab does about an older one.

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

### Releases in CI

A release is one manual run of `.github/workflows/release.yml` from `dev` (**Actions > Release > Run workflow**). It opens the release pull request into `prod` and merges it only once the release is live, so `prod` always holds what is deployed. Nothing runs on pushes to `prod`. It is a manual run rather than `pull_request_target`, because GitHub blocks `pull_request_target` in public repositories by default (since 2026-12-02), and a pull request opened with a workflow's own token would not start another workflow.

1. `cut` refuses a run from any branch but `dev`. It picks `dev`'s head, or the head of the `release/*` branch named in the run's **branch** input, and requires that `v<version>` is not tagged, that the commit brings only commits from `dev` (`scripts/prod-pr-source.mjs`) and that merging it into `prod` gives exactly its files (`node scripts/release.mjs check-merge`). It then creates `release/v<version>` (never moving an existing branch) and opens the pull request into `prod`, or uses the one already open for that branch.
2. Four things then run side by side on that commit, none of them with a secret. `checks` runs the full suite (`.github/workflows/checks.yml`), `plan` lists the migrations added since the last release tag in the run summary, `windows` builds, installs and tests Blank's Windows installer, and `iphone` tests Blank's iPhone app in a simulator and builds it for iPhones, not signed yet ([blank-native.md](blank-native.md)).
3. `approve` (environment `production-database`) starts only when all four have passed, and waits for approval in GitHub's **Review deployments** dialog. Once approved, it checks again that the version is untagged, the merge is clean and the pull request is still open at the same commit, then exports the database, checks the backup budget, stores the encrypted export in the private R2 bucket and applies the `expand` migrations, if there are any. Nothing in production or on the Releases page changes before this approval.
4. `deploy` deploys the head commit: the Worker, then the apps.
5. `verify` opens every live app in a browser, signed out (`pnpm test:live`). Each has to run the new version, reach the API, keep something written in it after a reload, and raise no error. It tries three times before it gives up.
6. `promote` polls `GET /v1/version` for up to 10 minutes until `worker` equals the release version. It then sets the **Release deployed** status on the head commit and merges the pull request into `prod`, pinned to that commit. It checks out no code. The status has to be green first, because the `prod` ruleset requires it for the merge; if the merge fails, `promote` turns it red again, and so does `rollback` after a failure or cancel before the merge. It only stays green once the pull request is merged.
7. `tag` tags the deployed commit `v<version>`, with its `releases.md` section as the message, and publishes the GitHub release for that tag (`gh release create --verify-tag`, so it never creates or moves a tag) with the Windows installer from step 2. The release stays a draft until the installer is uploaded, so it never shows without it.
8. `testflight` (environment `testflight`) signs the iPhone app from step 2 and sends it to TestFlight. It starts once `promote` is done, beside `tag`, and nothing waits for it, so Apple refusing the app leaves the release as it is. Without Apple's key it does nothing ([blank-native.md](blank-native.md#testflight)).
9. `migrate-contract` (same environment, so a second approval) exports again, checks the budget, stores the export, then applies the `contract` migrations. It comes last, because the previous release can't run on the database after them. It is skipped when there are none.

If `deploy`, `verify` or `promote` fails or is cancelled, `rollback` redeploys what `prod` holds, apps first and then the Worker, and waits for `/v1/version` to report that version again. The pull request stays open and nothing is tagged. The `expand` migrations stay applied: they are written so the previous release keeps working with them. If the pull request was merged after all, `rollback` does nothing. It never runs for a release that wasn't approved. GitHub draws it after `promote` in every run's chart; in a release that goes well it is skipped.

**If a problem shows after the release.** Run **Actions > Roll back > Run workflow** from `dev`. With **version** empty it puts back the release before the live one: its apps first, then its Worker. The database stays as it is, because `expand` migrations leave the previous release working. `scripts/rollback.mjs` refuses a version that can't run on today's data: after a `contract` migration, a new step in an app's data on the device, or a new kind of stored object in the Worker. Then the way out is a fix. `prod` keeps the newer release's code, so fix it on `dev` and release that next; until then, a release that fails restores what `prod` holds, and **Roll back** has to run again.

**If a job fails.** Before approval, nothing has changed: use **Re-run failed jobs** if the cause has passed, such as a download that timed out, or fix it on `dev` and release again. After `rollback` has restored `prod`, start a new **Release** run with the same release branch as its **branch** input. Re-running only a failed `promote` stops at its version check, because the release is no longer live. If `tag` fails, the release is already live and merged: **Re-run failed jobs** publishes it, then goes on to any `contract` migrations.

`approve`, `deploy`, `verify`, `promote`, `migrate-contract` and `rollback` share the concurrency group `production-release` with `cancel-in-progress: false`, so one release runs at a time. A newer run replaces a job still waiting in the group. Pushing to a release branch starts a new run; approve the newest one, because an older run stops at its recheck. Pull requests into `dev` that change `supabase/migrations/` also run `migration-rehearsal` (in `ci.yml`), which plans, applies, exports and restores on a disposable Postgres with verified TLS.

**Settings this needs.** The `production-database` environment must accept deployments from `dev`. **Settings > Actions > General > Workflow permissions > Allow GitHub Actions to create and approve pull requests** must be on, so `cut` can open the pull request. The `prod` ruleset should require the **Release deployed** status from GitHub Actions, so a release pull request can only be merged by `promote`, after its deploy.

**Environment configuration.** In `production-database`: secret `SUPABASE_DB_URL` (the Supabase session pooler connection string for the `postgres` role), variable `BACKUP_PUBLIC_CERT` (the public certificate the exports are encrypted to), and, for the R2 upload, secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` and variable `R2_BUCKET`. The private R2 bucket uses a token limited to that bucket. The repository variable `CLOUDFLARE_ACCOUNT_ID` names the account. If the database's certificate authority is not publicly trusted, add its PEM certificate as variable `SUPABASE_DB_CA_CERT`. Keep the private key for `BACKUP_PUBLIC_CERT` off GitHub. `SUPABASE_DB_URL` exists in `approve` and `migrate-contract` only. Run logs are public, so the scripts print counts and file names only.

In `production`: secret `CLOUDFLARE_API_TOKEN`, which `deploy` and `rollback` use. Limit the environment to the `dev` branch and add no reviewers, so a failed release can be taken back without waiting for anyone. The token belongs there and not among the repository's secrets, where a workflow on any branch could read it.

**If a migration job fails.**

1. Read the failing step's log. A connection or TLS failure stops the job before any change; fix the secret or the CA variable and re-run the job.
2. A failed migration file rolls back with its ledger row. Earlier files in the same phase stay applied, and the job lists them. Fix forward with a new migration; a released migration file never changes.
3. If `approve` failed while applying `expand` migrations, `deploy` did not run. If `migrate-contract` failed, the release is already live and merged; fix forward and re-run the job.
4. To apply by hand instead, run `node scripts/db-export.mjs` and `node scripts/migrate.mjs apply` with `DATABASE_URL` set, as described above, then re-run the workflow; applied files are skipped.

**Restore.** Download `<phase>.cms` and `<phase>.manifest.json` for the run from the R2 bucket (`migration-backups/<run id>-<attempt>/`). Decrypt and load them into an empty disposable database with `node scripts/db-restore.mjs --input <phase>.cms --key-file <private.key>`, then copy the rows needed back. The export is not a `pg_dump`; see the limits above.

### Backup storage budget and expiry

Cloudflare R2's free allowance is 10 GB-month of Standard storage, shared by everything on the account. These measures reduce the chance of paying for backups; they do not guarantee zero charges.

**Budget (both phases).** Before each phase uploads, `scripts/r2-backup.mjs store` lists the whole backup bucket (every prefix, all pages) and adds the actual size of the new encrypted export and manifest. If the total is above 5,000,000,000 bytes (about 4.66 GiB, leaving headroom under the 10 GB allowance), or the bucket cannot be listed, the job stops before the upload and before `scripts/migrate.mjs apply`: the migration pauses and you must free space or raise the limit in the script. The check is best effort: it is not atomic (two runs at once can both pass), it counts completed objects only (not incomplete multipart upload parts or other buckets), and it cannot see other R2 usage on the account. After each upload the script reads the stored size back and fails on a mismatch, so a phase never migrates without both files stored.

**Expiry (90 days).** Completed objects under `migration-backups/` should expire after 90 days; the bucket also keeps its rule that aborts incomplete multipart uploads after seven days. Expiry can remove the last recovery point, so a backup older than 90 days cannot be restored, and the earlier choice to keep backups until deleted no longer holds once the rule is applied. Lifecycle deletion can lag behind the rule's date, so storage may stay in use a little past 90 days. The rule is **not applied by the repository or CI**. To prepare it:

1. Read the bucket's current rules (`aws s3api get-bucket-lifecycle-configuration`, with the R2 endpoint) into `current.json`, or use `none` if there are none.
2. `node scripts/r2-backup.mjs lifecycle --current current.json --out lifecycle.json --days 90` writes the full configuration: every existing rule kept, plus one `expire-migration-backups` rule limited to the `migration-backups/` prefix. It refuses a missing `Rules` list or an unrelated rule that already uses that ID. Applying a lifecycle configuration replaces the whole set, so review the file before applying it.
3. `node scripts/r2-backup.mjs inspect --days 90` lists completed backups already older than 90 days. Applying the rule deletes those at once, so confirm none is still needed.
4. Applying the file (`aws s3api put-bucket-lifecycle-configuration`) is a separate, deliberate change to the live bucket.

**Monitoring.** Budget alerts only notify; they do not stop charges. In the Cloudflare dashboard check the account's R2 storage and the Class A and Class B operation allowances (separate from the 10 GB) and keep a usage notification enabled. Review the bucket size when a phase pauses.

**Recovery limits.** A restore reads the export for the run (see Restore above), which carries the limits listed there, including no `auth` sign-in records. Restore is rehearsed on a disposable database by `migration-rehearsal` (`scripts/migrate-runner.test.mjs`).

## Cutting a release

1. On `dev`, bump `version` in the root `package.json` and `RELEASE_VERSION` in `packages/version/src/index.ts`.
2. Add a `## v<version>` section at the top of [releases.md](releases.md) with the component table and what the release contains.
3. Run `pnpm release:check` and inspect `node scripts/migrate.mjs plan` to review the release's `expand` and `contract` migrations.
4. Once that commit is on `dev`, run **Actions > Release > Run workflow** from `dev`, leaving **branch** empty. It cuts `release/v<version>` at `dev`'s head and opens the pull request into `prod`. A release branch holds still while `dev` moves on, so the commit that deploys is the commit that merges.
5. Once the checks pass and the Windows installer and the iPhone app are built and tested, approve the release in **Review deployments** on that run. It deploys, and when the Worker reports the version it merges the pull request, tags the commit and publishes the GitHub release with the installer. The Worker deployment carries the same tag in Cloudflare.
6. If the release has `contract` migrations, approve them in **Review deployments** after it is published.

Do not merge a release pull request by hand: it would put code on `prod` that is not deployed. The **Release deployed** status requirement on `prod` stops that.

### Cherry-picked releases

To ship part of `dev` on its own, create `release/v<version>` from `prod`, cherry-pick the commits from `dev` (`git cherry-pick <sha>`), then add one commit that bumps the version and adds its `releases.md` section, push it, and run **Release** with that branch as its **branch** input. `cut` passes when every commit is on `dev`, has the same change as a commit on `dev` (`git patch-id --stable`), or only changes the release version and `docs/releases.md`. Afterwards, bump the version `dev` was preparing past the one you shipped, and copy the cherry-picked release's section into `dev`'s `releases.md`.

`prod` then holds commits that `dev` does not, so the next release from `dev` fails `check-merge`. Once `dev` holds everything the cherry-picked release changed, merge `prod` into a release branch cut from `dev` keeping the branch's files (`git merge -s ours origin/prod`), push it, and run **Release** with it as the **branch** input. `cut` accepts that merge because its files are exactly `dev`'s.
