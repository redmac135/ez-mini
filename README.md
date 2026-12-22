# ez-mini

Minimal app monorepo for small, focused tools.

Blank, Repeat, Journey and Conect share email, Google, GitHub, and Microsoft sign-in through the API. Their Profile settings let you edit the account-wide display name and manage authentication methods; the saved display name appears at the bottom of the account menu and defaults to a connected username or email. Email is the account's primary email address. Changing an existing address requires confirming links sent to both the current and new addresses. Device sessions are shared across those apps in the same browser profile.

Blank's Profile includes **Export data**, which downloads JSON containing only the active account's pages. It includes locally saved edits and, when online, retrieves the account's remote pages. Offline exports include locally available pages only; reconnect to include remote changes.

## Principles

- Local-first app behavior: notes are saved locally before remote sync.
- Small platform pieces: static SvelteKit frontend, plain Cloudflare Worker API, Supabase REST/Auth.
- Shared packages stay tiny and intentional. `@ez/sync` provides common sync primitives used by the apps.
- External versions are centralized in the pnpm catalog in `pnpm-workspace.yaml`; app packages use `workspace:*` for local packages.

## Workspaces

- `apps/ez-blank` - SvelteKit writing app.
- `apps/ez-repeat` - SvelteKit habit tracker.
- `apps/ez-journey` - SvelteKit local-first journaling app.
- `apps/ez-connect` - SvelteKit local-first contacts app for keeping in touch (port 1355).
- `apps/ez-distance` - SvelteKit local-first map of who is close to whom, written as plain text (port 1357).
- `apps/home` - static landing page and privacy policy at mini.ethanzhao.ca.
- `apps/api` - Cloudflare Worker API for auth, sessions, and app data sync.
- `packages/design` - shared CSS tokens only.
- `packages/ui` - small Svelte primitives.
- `packages/auth` - client helpers for API auth.
- `packages/version` - release, sync protocol, and database migration versions shared by the apps and the API.

## Commands

Install dependencies:

```sh
pnpm install
```

Run every app with a `dev` script:

```sh
pnpm dev
```

Run one app:

```sh
pnpm --filter @ez/apps-blank dev
pnpm --filter @ez/apps-journey dev
pnpm --filter @ez/apps-connect dev
pnpm --filter @ez/apps-distance dev
pnpm --filter @ez/apps-api dev
```

Check and test:

```sh
pnpm check
pnpm test
pnpm lint
```

Run the component library and app UI stories:

```sh
pnpm storybook
pnpm build-storybook
pnpm test-storybook
pnpm test:e2e
```

Storybook groups the system by layer: `Foundations` shows the shared design tokens, `Components` covers `@ez/ui`, and `Apps` documents app-owned components from `ez-blank`, `ez-repeat`, and `ez-journey`. `Apps/Layouts` composes those components as they appear in each app. The interaction stories run in Chromium through Vitest; they use an executable found on `PATH` when available, or Playwright's managed Chromium otherwise. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to select a specific browser executable.

`pnpm test` runs the unit tests. `pnpm test-storybook` runs Storybook interaction tests, and `pnpm test:e2e` runs ez-blank, ez-repeat, ez-journey, ez-connect and ez-distance browser regression tests. GitHub Actions runs all three for pull requests into `dev` and pushes to `dev`, along with `pnpm check`, `pnpm lint`, `pnpm build`, and `pnpm build-storybook`. A release is one run of **Actions > Release** from `dev`: it cuts `release/v<version>` from `dev` (only commits from `dev`, `scripts/prod-pr-source.mjs`, with a release version that is not tagged yet) and opens its pull request into `prod`. After the checks pass and you approve it, `.github/workflows/release.yml` deploys the API Worker and then the apps to Cloudflare, and only once the Worker reports the new version does it merge the pull request into `prod`, tag the commit `v<version>` and publish the GitHub release. `prod` always holds what is live; see [docs/versioning.md](docs/versioning.md).

## Releases

[docs/releases.md](docs/releases.md) lists every release with its app, API Worker, sync protocol, database migration, and local data versions. [docs/versioning.md](docs/versioning.md) explains those versions, the compatibility rules between apps and the API, and how to cut a release. `pnpm release:check` verifies that the code, the release notes, and the migrations agree.

## Design Tokens

The design package stays intentionally small and transferable. Tokens describe broad primitives, not component measurements:

- spacing: `--space-0` through `--space-8`
- radius: `--radius-0`, `--radius-1`, `--radius-2`, `--radius-round`
- color: app-neutral primitives like `--color-bg`, `--color-fg`, `--color-panel`, and `--color-border`

Component-specific sizes, offsets, shadows, and widths belong in the component CSS that uses them.

The current structure is a standard, minimal setup for these apps: `@ez/design` owns global tokens, `@ez/ui` owns reusable Svelte components, and each app keeps its domain-specific components alongside its feature code. `@ez/editor` owns the reusable Markdown editing surface and editing behavior. Apps own page or journal organization, persistence, and image storage; `Workspace` owns the shared content column and its outer spacing. The calendar and habit components are ez-repeat-specific and should stay in that app. The toast stack was duplicated byte-for-byte across both app routes, so it now lives in `@ez/ui` and has one shared story.
