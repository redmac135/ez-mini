# Versioning and releases

ez-mini tracks four versions. Each one changes for a different reason, and `pnpm release:check` keeps them consistent with [releases.md](releases.md).

| Version            | Where it lives                                                              | Change it when                                                  |
| ------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Release            | `version` in the root `package.json` and `RELEASE_VERSION` in `@ez/version` | Every production release. The apps and the API Worker share it. |
| Sync protocol      | `SYNC_PROTOCOL_VERSION` and `MIN_SYNC_PROTOCOL_VERSION` in `@ez/version`    | An API change needs clients to behave differently.              |
| Database migration | `supabase/migrations/` and `DATABASE_MIGRATION` in `@ez/version`            | The Worker needs a new database migration.                      |
| Local data         | Each app's `defineLocalSchema([...])` steps in its storage module           | An app changes what it stores in IndexedDB.                     |

## Client and API compatibility

Every app sends two headers with each API request:

- `x-ez-client`: the app and its release, such as `blank@0.1.0`.
- `x-ez-sync-protocol`: the protocol the app speaks, such as `2`.

Every API response carries the Worker's view:

- `x-ez-api-version`: the Worker's release version.
- `x-ez-api-sync-protocol` and `x-ez-api-sync-protocol-min`: the newest protocol the Worker speaks, and the oldest it still serves.
- `x-ez-latest-client`: the newest released app version.

`GET /v1/version` returns the same information and the database migration the Worker requires.

The Worker checks the protocol on every sync route (`/pages`, `/settings`, `/repeat`, `/journey`):

- A request without the protocol header came from an app released before versioning. The Worker treats it as protocol 1.
- A protocol older than the minimum gets `426 Upgrade Required` with `code: "client_unsupported"`. The app shows **Update required** and keeps every local edit, so the user can reload and sync.
- A protocol newer than the Worker gets `503` with `code: "api_outdated"`. The app shows a sync error and retries later. This happens only while the Worker is behind the apps.
- Account routes do not check the protocol, so an unsupported app can still sign in and out.

The headers are claims from the client. They select compatible behavior only. Every route still authorizes the request from its session, so sending a different version gains nothing.

### Protocol history

| Protocol | Clients                                                                                |
| -------- | -------------------------------------------------------------------------------------- |
| 1        | Released before versioning (v0.0.1 and earlier). Send no version headers.              |
| 2        | v0.1.0 and later. Send version headers; Blank merges page text through CRDT documents. |

The whole-collection `/pages` endpoint of earlier Blank clients is already rejected with a 426, independent of the protocol header.

### Changing the protocol

1. Keep the Worker able to serve every protocol from `MIN_SYNC_PROTOCOL_VERSION` to `SYNC_PROTOCOL_VERSION`. Branch on the request's protocol where behavior differs.
2. Bump `SYNC_PROTOCOL_VERSION` in the release that ships the new client behavior, and add a row to the table above.
3. Raise `MIN_SYNC_PROTOCOL_VERSION` only after the old clients no longer need to sync. Their users see **Update required** until they reload.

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

`supabase/migrations/` holds the server's migration scripts in order. Each file name starts with a unique 14-digit timestamp. Migrations are applied to the production database by hand, before deploying the Worker that needs them.

When you add a migration, set `DATABASE_MIGRATION` in `@ez/version` to its file name without `.sql`. The Worker reports it at `/v1/version`. Write migrations so the previous Worker and older clients keep working until the new release is deployed.

## Cutting a release

1. On `dev`, bump `version` in the root `package.json` and `RELEASE_VERSION` in `packages/version/src/index.ts`.
2. Add a `## v<version>` section at the top of [releases.md](releases.md) with the component table and what the release contains.
3. Run `pnpm release:check`.
4. Apply any new database migrations to production.
5. Open the pull request from `dev` to `prod`. The **Release version is unreleased** check fails if `v<version>` is already tagged.
6. Merging deploys. The tag job checks the version again and pushes the `v<version>` tag for the merged commit. Only then does the deploy job deploy the Worker before the apps. The Worker deployment carries the same tag in Cloudflare.

A push to `prod` with a version that is already tagged on another commit stops before deploying. Pushing the tag claims the version: if two pushes to `prod` carry the same version, only the first one to push the tag deploys. If a deploy fails after tagging, re-run it for the same commit, or bump the version to ship a different commit.
