# ez-mini

Small, local-first web apps that share one account and one API.

| App      | What it does                                       | Live at                                                | Dev port |
| -------- | -------------------------------------------------- | ------------------------------------------------------ | -------- |
| Blank    | Markdown writing with sharing and live co-editing  | [blank.ethanzhao.ca](https://blank.ethanzhao.ca)       | 1351     |
| Repeat   | Habit tracker                                      | [repeat.ethanzhao.ca](https://repeat.ethanzhao.ca)     | 1352     |
| Journey  | Journal and life log with photos and places        | [journey.ethanzhao.ca](https://journey.ethanzhao.ca)   | 1353     |
| Connect  | Contacts app for keeping in touch with friends     | [connect.ethanzhao.ca](https://connect.ethanzhao.ca)   | 1355     |
| Distance | Map of who is close to whom, written as plain text | [distance.ethanzhao.ca](https://distance.ethanzhao.ca) | 1357     |
| Home     | Landing page and privacy policy                    | [mini.ethanzhao.ca](https://mini.ethanzhao.ca)         |          |

Every app works offline and saves to the browser first; sign-in (email, Google, GitHub or Microsoft) syncs it across devices through the API Worker at `mini.api.ethanzhao.ca`.

Stack: SvelteKit 2 and Svelte 5 (static), TypeScript, Yjs, Cloudflare Pages and Workers, Supabase (Postgres, PostgREST, Auth), Vitest, Storybook and Playwright. Node 22 and pnpm 10 (see `mise.toml`).

## Getting started

```sh
pnpm install
pnpm dev                              # every app
pnpm --filter @ez/apps-blank dev      # one app
pnpm dev:api                          # the API Worker on port 1350
pnpm dev:supabase                     # a local Supabase stack
pnpm dev:mailbox                      # catch sign-in emails locally
```

Journey has demo data at `http://localhost:1353/?demo=journey`.

## Checks

| Command               | What it runs                                            |
| --------------------- | ------------------------------------------------------- |
| `pnpm check`          | svelte-check for every app and `tsc` for the API        |
| `pnpm lint`           | Prettier and ESLint                                     |
| `pnpm test`           | Unit tests for every package, plus the `scripts/` tests |
| `pnpm test-storybook` | Storybook interaction tests in Chromium                 |
| `pnpm test:e2e`       | Playwright browser tests for every app                  |
| `pnpm release:check`  | The version, release notes and migrations agree         |

CI runs all of them on every pull request into `dev`; [docs/ci.md](docs/ci.md) explains how.

## Releasing

`dev` is the default branch and `prod` only ever holds what is live. A release is one run of **Actions > Release** from `dev`: it cuts `release/v<version>`, runs the checks and builds Blank's Windows installer and the iPhone apps, waits for your approval in **Review deployments**, then deploys the Worker and the apps, merges into `prod`, and tags and publishes the release. The iPhone apps go to TestFlight. See [docs/versioning.md](docs/versioning.md).

## Docs

- [Architecture](docs/architecture.md): workspaces, the API Worker, the database
- [Local-first sync](docs/local-first-sync.md) and [live collaboration](docs/live-collaboration.md)
- [Versioning and releases](docs/versioning.md) and the [release history](docs/releases.md)
- [CI and checks](docs/ci.md)
- [Blank as an installed app](docs/blank-native.md), and its [Windows download](https://github.com/redmac135/ez-mini/releases/latest)
- [Blank, Connect, Journey and Repeat as iPhone apps](docs/iphone.md)
- [AGENTS.md](AGENTS.md): the rules every change keeps (startup never waits on the network, offline stays usable)

Storybook (`pnpm storybook`) shows the design tokens (`@ez/design`), the shared components (`@ez/ui`) and each app's own components. Component-specific sizes belong in the component's CSS, not in the tokens.

## Data credits

City data © [GeoNames](https://www.geonames.org/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The list was changed: neighbourhoods of bigger cities were left out, and the populated places of [Natural Earth](https://www.naturalearthdata.com/) (public domain) were added. [packages/places](packages/places/README.md) says how it is built.
