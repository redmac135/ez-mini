# Offline use and updates

Every ez-mini app keeps itself on the device, so it opens with no connection after one visit, and replaces itself whole when a new version is out. The code is shared: `@ez/pwa` in `packages/pwa`, and the notice `<AppUpdate>` in `@ez/ui`. What an app stores and syncs is a separate matter, in [local-first-sync.md](local-first-sync.md) and [versioning.md](versioning.md).

| App             | Installs | Opens offline | Read and edit offline | Only with a connection                                                              |
| --------------- | -------- | ------------- | --------------------- | ----------------------------------------------------------------------------------- |
| Blank           | Yes      | Yes           | Yes                   | Sharing, live editing, photos this device hasn't shown yet                          |
| Repeat          | Yes      | Yes           | Yes                   | Nothing                                                                             |
| Journey         | Yes      | Yes           | Yes, photos included  | Photos this device hasn't shown yet, Google's places, newer repeat and connect rows |
| Connect         | Yes      | Yes           | Yes                   | The API's fuller city list                                                          |
| Distance        | Yes      | Yes           | Yes                   | Nothing                                                                             |
| Blank (Windows) | Yes      | Yes           | Yes                   | As Blank. It has no service worker: the installer brings the files                  |
| Home            | No       | No            | Nothing to edit       | It is a page of links and the privacy policy, best read as it is now                |

Signing in needs a connection in every app. Edits made offline are saved on the device and sync when the connection is back.

## What the service worker does

An app's `src/service-worker.ts` only names the app and hands `serveOffline` the list of its files. The rest is the same everywhere:

- **It stores the whole app at the first visit:** the page, code, styles, fonts and icons, in one cache named after the app and its version, such as `journey-1766680000000`.
- **It answers from that cache alone.** The files of one version are never mixed with another's, and opening an app asks the network for nothing.
- **A new version is stored whole or not at all.** If one file can't be fetched, the version before stays and keeps working, and the browser tries again later. Blank names its PDF fonts as optional, so they never hold a version back.
- **Unchanged files are taken from the version before,** so a release downloads only what is new.
- **Calls to the API are left alone.** Apps handle those themselves.

An app may use nothing the worker can't store: no file from another server, and `$env/static/public` instead of `$env/dynamic/public`, because SvelteKit then starts the app from a file (`_app/env.js`) that it doesn't list for the worker.

On the dev server the worker does nothing, so pages there are always current.

## How a new version reaches an open tab

The browser looks for a new worker each time a page opens. A page that stays open also looks when you come back to it, at most once an hour, and at once when the server answers that it no longer serves its version (`426`, see [versioning.md](versioning.md)). The new worker takes over as soon as it has stored the app. Then:

- **A tab in use is left alone.** It says "A newer version of the app is available." with a **Reload** button. Reload first saves what the tab holds, and refuses while something isn't saved.
- **A hidden tab is reloaded** once it has been hidden for 2.5 seconds and its page, asked last, has saved what it holds and answered that a reload loses nothing. An open dialog counts as unsaved, so a half-written entry or a sign-in waiting for its code stays.
- **No answer is a no.** A tab from before the app could answer (Repeat, Connect and Distance up to v0.2.24) stays as it is until it is reloaded or closed.
- **A first visit is not an update.** Nothing is said and nothing is reloaded.

Until it reloads, a tab keeps running its old version. A part of the app it hasn't loaded yet, such as connect's map, may then fail to open; the notice says what to do.

## Adding an app

1. `src/service-worker.ts` calls `serveOffline` with the app's name. Keep the name: a new one would leave the old caches behind.
2. `+page.svelte` has `<AppUpdate app="…">`, with `readyToReload` if something can be typed outside a dialog before it is saved.
3. `e2e-offline/apps.ts` says how to write something in the app and see it again.

`scripts/offline-apps.test.mjs` fails when an app with a web manifest misses any of these.

## Where it is tested

- `e2e-offline/` (`pnpm build:offline`, then `pnpm test:offline`): the built apps with their real workers in Chromium. For each app: opening offline after one visit, an edit made offline that syncs later, the update from the newest release to this version, the update to a version after it with a tab in use, a hidden one and one with something unsaved, and a version that can't be stored whole.
- `packages/pwa/tests/`: which windows are reloaded, and what a page answers.
- `apps/ez-blank/e2e/app-update.spec.ts`: Blank's own saves, slow or refused, when it is asked.

Not covered: real phones, Safari and Firefox, and a tab the browser itself reports as hidden. Browsers under test report every tab as visible, so there the worker takes a tab for hidden by its address.
