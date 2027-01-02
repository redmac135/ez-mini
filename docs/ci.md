# CI and checks

Eleven workflows live in `.github/workflows/`.

| Workflow             | Runs on                                                | What it does                                                       |
| -------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| `ci.yml`             | Pull requests (except into `prod`), pushes to `dev`    | Runs `checks.yml`, plus a migration rehearsal on pull requests.    |
| `checks.yml`         | Called by `ci.yml` and `release.yml`                   | The whole test suite, once.                                        |
| `release.yml`        | **Actions > Release > Run workflow** from `dev`        | Cuts, checks, approves, deploys, opens every app, merges and tags. |
| `blank-native.yml`   | Pull requests into `dev` that touch Blank or a package | Builds and tests Blank's app for computers and Android.            |
| `blank-windows.yml`  | Called by `blank-native.yml` and `release.yml`         | Builds the Windows installer, then installs, tests and times it.   |
| `iphone-check.yml`   | Pull requests into `dev` that touch one of the apps    | Runs `iphone.yml`.                                                 |
| `iphone.yml`         | Called by `iphone-check.yml` and `release.yml`         | Tests the iPhone apps in a simulator and builds them, unsigned.    |
| `rollback.yml`       | **Actions > Roll back > Run workflow** from `dev`      | Puts an older release back.                                        |
| `check-live.yml`     | Twice an hour, and by hand                             | Checks from outside that every app and the API answer.             |
| `report-failure.yml` | Called by workflows that nobody watches                | Opens an issue when they fail, and closes it when they work.       |
| `backup.yml`         | Every night, and by hand                               | Backs up the database and photos ([backups.md](backups.md)).       |

[blank-native.md](blank-native.md) and [iphone.md](iphone.md) say what the installed apps' tests cover.

## What `checks.yml` runs

Three kinds of job run side by side, so a lint or type error shows up in about two minutes instead of waiting for the browser tests:

- **verify**: `pnpm release:check`, `pnpm check` (svelte-check and the API's type-check), `pnpm lint` (Prettier and ESLint), `pnpm test` (every package's unit tests and the `scripts/` tests), `pnpm test-storybook` (interaction stories in Chromium), then `pnpm build` and `pnpm build-storybook`.
- **e2e**: `pnpm test:e2e`, the Playwright tests in `apps/*/e2e`, once in Chromium and once in WebKit, Safari's engine, which every browser on an iPhone uses. Each is split across two runners with `--shard`. Tests that type like a phone's keyboard, use the clipboard or store a photo run only in Chromium, because Playwright can't do that in WebKit. Each shard starts the five app dev servers, warms them up (`e2e-warmup.ts`) and retries a failed test once. Screenshots and traces are uploaded as artifacts.
- **offline**: `pnpm build:offline` builds the apps at this commit and at the newest release tag, and `pnpm test:offline` opens them offline and updates one to the other, with their real service workers, in both browsers ([offline-and-updates.md](offline-and-updates.md)).

Each suite runs exactly once. `pnpm test:account-flow` is a shortcut for running only the account and auth suites while you work; CI doesn't run it, because `pnpm test` already covers those packages. `scripts/release-workflow.test.mjs` checks this, along with the rest of the workflow layout.

`ci.yml` cancels an older run when a pull request gets a new push. Each push to `dev` keeps its own run.

## Migration rehearsal

On a pull request that changes `supabase/migrations/`, or a script that applies or backs up a migration, the `migration-rehearsal` job plans the new migrations and applies, exports and restores them on a disposable Postgres with verified TLS. On any other pull request it ends in a few seconds.

## Release

`release.yml` runs `checks.yml` again on the release commit and builds and tests the Windows installer and the iPhone app from it. Only when all of that passes does it ask for approval in **Review deployments**, and only then does anything deploy. The iPhone app goes to TestFlight once the release is live. The full flow is in [versioning.md](versioning.md).

## When production breaks

`check-live.yml` runs `scripts/check-live.mjs`: each app's page and first script have to load, and the API has to answer a lookup that goes to its database. Each check is tried three times over about a minute, so a release in progress raises nothing. A failure opens the issue **Production is not answering as it should**, assigned to the repository's owner, so GitHub emails them. The next good check closes it. GitHub can start a scheduled run late, so allow up to an hour.

To see why a request failed, open the Worker `ez-mini-api` in Cloudflare, then **Observability**, and filter on `request-failed`. Each line has the status, the route without its ids, and our own error message or where the code stopped. It never has what a person sent ([error-log.ts](../apps/api/src/http/error-log.ts)).

## Updates to packages and actions

Actions are pinned to a commit, with the version in a comment, because their owners can move a tag to other code. `scripts/release-workflow.test.mjs` checks that. `.github/dependabot.yml` opens one pull request a month for the npm packages, one for the actions and one for Blank's Rust crates. CI tests each like any other. Security fixes come on their own as soon as there is one, once **Dependabot alerts** and **Dependabot security updates** are on in the repository's settings. Major versions are left to a person.

## Branch rules

`prod` requires the **Release deployed** status, which only the Release workflow sets. `dev` requires a pull request but no status checks today, so a pull request can be merged while CI is red. Requiring **Lint, type-check, unit tests and builds** and the **Browser tests** jobs on `dev` would close that gap; it's a repository setting.
