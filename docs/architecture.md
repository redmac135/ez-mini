# Architecture

ez-mini is a pnpm and Turborepo monorepo of small local-first web apps. Every app is a static SvelteKit site on Cloudflare Pages. They share one account system and one API: a Cloudflare Worker in front of Supabase (Postgres, PostgREST and Auth). Deeper pages cover two subsystems: [local-first-sync.md](local-first-sync.md) and [live-collaboration.md](live-collaboration.md).

## System map

```mermaid
flowchart LR
  subgraph browser[Browser]
    apps[Static SvelteKit apps<br/>blank, repeat, journey, connect, distance]
    idb[(IndexedDB<br/>local source of truth)]
    apps <--> idb
  end

  subgraph cf[Cloudflare]
    pages[Pages<br/>one project per app]
    worker[Worker ez-mini-api<br/>mini.api.ethanzhao.ca/v1]
    sessions[(DeviceSessions DO)]
    live[(PageLiveRoom DO)]
    unlink[(IdentityUnlinkCoordinator DO)]
    r2[(R2: photos)]
    worker --- sessions
    worker --- live
    worker --- unlink
    worker --- r2
  end

  subgraph sb[Supabase]
    auth[Auth<br/>email, Google, GitHub, Microsoft]
    rest[PostgREST]
    pg[(Postgres)]
    rest --- pg
  end

  pages -->|serves| apps
  apps -->|authFetch, sync| worker
  apps <-.->|websocket: live edits| live
  worker --> auth
  worker --> rest
```

- **Apps render from local state first.** Startup never waits on the network (see the rules in `AGENTS.md`). Each app keeps its data in IndexedDB and syncs in the background.
- **The Worker is the only server code.** It handles sign-in and device sessions, checks every request's client version, and reads and writes each app's tables through PostgREST with the signed-in user's token.
- **Postgres is the durable copy across devices.** Row-level security in the migrations decides who can read what.

## Workspaces

| Path               | Package             | What it is                                                                                         |
| ------------------ | ------------------- | -------------------------------------------------------------------------------------------------- |
| `apps/ez-blank`    | `@ez/apps-blank`    | Markdown writing app. Pages are Yjs documents with sharing and live editing.                       |
| `apps/ez-repeat`   | `@ez/apps-repeat`   | Habit tracker.                                                                                     |
| `apps/ez-journey`  | `@ez/apps-journey`  | Journal and life log with photos and places.                                                       |
| `apps/ez-connect`  | `@ez/apps-connect`  | Contacts app for keeping in touch.                                                                 |
| `apps/ez-distance` | `@ez/apps-distance` | Map of who is close to whom, written as plain text.                                                |
| `apps/home`        | `@ez/apps-home`     | Landing page and privacy policy at mini.ethanzhao.ca.                                              |
| `apps/api`         | `@ez/apps-api`      | The Cloudflare Worker: routes under `/v1`, Durable Objects, rate limits.                           |
| `apps/ez-action`   | none                | A plan only (`PLAN.md`), not built.                                                                |
| `packages/design`  | `@ez/design`        | CSS design tokens.                                                                                 |
| `packages/ui`      | `@ez/ui`            | Small shared Svelte components, such as the toast stack and sidebar.                               |
| `packages/auth`    | `@ez/auth`          | Client sign-in helpers, providers and the session cache.                                           |
| `packages/account` | `@ez/account`       | Sign-in and account state shared by every app's login dialog and account menu.                     |
| `packages/editor`  | `@ez/editor`        | The Markdown editor that Blank and Journey share.                                                  |
| `packages/pwa`     | `@ez/pwa`           | The service worker every app uses to open offline, and how a page learns of a new version.         |
| `packages/sync`    | `@ez/sync`          | `createSyncEngine`, `createSyncController` and the local IndexedDB schema steps.                   |
| `packages/media`   | `@ez/media`         | Photo handling: EXIF, resizing, the photo library.                                                 |
| `packages/places`  | `@ez/places`        | City and place data shared by Journey, Connect and the API.                                        |
| `packages/version` | `@ez/version`       | The release version, sync protocol rows and database migration version shared by apps and the API. |

External versions live in the pnpm catalog in `pnpm-workspace.yaml`; workspace packages depend on each other with `workspace:*`.

## The API Worker

`apps/api/src/index.ts` routes requests to one folder per area:

- `auth/`: email, Google, GitHub and Microsoft sign-in through Supabase Auth (PKCE), email change, usernames, profile, and the `DeviceSessions` Durable Object that keeps one session per device.
- `pages/`: Blank's pages, folders, links, shares and invitations. Page text is stored as a log of Yjs updates (`crdt.ts`). `PageLiveRoom` relays stored updates and carets to everyone editing a page.
- `repeat/`, `journey/`, `connect/`, `distance/`, `photos/`, `places/`, `settings/`: each app's records. Photos go to R2.
- `http/`: CORS, the origin and content-type guard, cookies, rate limits, and the version headers (`versioning.ts`).

Every request carries `x-ez-client` and `x-ez-sync-protocol`; [versioning.md](versioning.md) explains how the Worker holds old clients to a protocol it still supports.

## Database

`supabase/migrations/` holds every schema change, written as expand or contract steps so the previous release keeps working while a release rolls out. `scripts/migrate.mjs` plans and applies them during a release. `supabase/dev/` runs a local stack (`pnpm dev:supabase`), and `supabase/tests/` holds SQL and concurrency tests.

## Releases and CI

`prod` only ever holds what is live. A release is one run of **Actions > Release** from `dev`; [versioning.md](versioning.md) walks through it, [releases.md](releases.md) lists every release, and [ci.md](ci.md) explains each workflow and check.
