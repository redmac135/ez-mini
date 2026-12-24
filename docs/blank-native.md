# Blank native preview (Tauri v2)

## Goal and scope

Use Blank's existing static SvelteKit app, shared editor, Yjs documents and IndexedDB
append-only log in a real installed WebView. Do not create a second editor, rewrite
the sync engine, change the production Worker, or remove the PWA. This branch is
experimental, **anonymous/local-only**, and is not a production release. Do not store
irreplaceable notes in the preview: app uninstall, clearing WebView data or an
origin/bundle-ID change can erase them. The browser and native app have separate
databases; they cannot see one another's unsigned-in notes.

The native build writes `apps/ez-blank/build-tauri` and embeds that directory in
Tauri. Its own HTML template avoids external fonts and PWA manifest; SvelteKit does
not register a service worker and the build removes its generated script. Web builds
continue to produce `build/` with the existing worker and nested-route asset checks.
The preview uses its own stable application ID and grants no native plugin capabilities.
The server transport is disabled in the preview; signing in and sharing show a notice
instead of attempting an insecure workaround. The Markdown editor uses its existing
local-first startup and save path. This is intentionally **not** proof of native sync,
mobile typing or App Store readiness.

## Run locally

Use the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS
(Rust, native build tools, Windows WebView2, macOS Xcode; Android SDK/NDK for Android,
and Xcode on a Mac for iOS). Install Node and pnpm as specified by the repository.

```sh
git switch blank-tauri
pnpm install --frozen-lockfile
pnpm --filter @ez/apps-blank tauri dev
pnpm --filter @ez/apps-blank tauri build --debug --no-bundle -- --locked
```

The first launch downloads the pinned Tauri CLI via pnpm and generates icons from
the existing Blank PNG. Cargo dependencies are locked. For a locally packaged
desktop app use `pnpm --filter @ez/apps-blank tauri build --debug -- --locked`.
These are unsigned development builds, not installers distributed to customers.
Development uses a separate Vite port (1358); dev and packaged WebViews have
different origins and therefore separate notes. Test persistence in the packaged app.

Mobile is scaffold-ready; CI attempts unsigned Android debug and iOS simulator builds. Physical devices remain unvalidated. On a machine with the mobile prerequisites:

```sh
pnpm --filter @ez/apps-blank tauri android init
pnpm --filter @ez/apps-blank tauri android dev
# On macOS only:
pnpm --filter @ez/apps-blank tauri ios init
pnpm --filter @ez/apps-blank tauri ios dev
```

For a physical device, use the CLI's mobile dev host selection and a reachable dev
server on your LAN. For actual offline tests use a bundled app, not the dev server.
The generated projects must be reviewed and committed with a dedicated mobile PR
before CI can produce signed releases.

## Testing layers

- Existing unit and Playwright tests stay the primary fast tests for Svelte, Yjs,
  storage races, account state and sync. Run `pnpm --filter @ez/apps-blank test`,
  `pnpm --filter @ez/apps-blank check`, and the normal browser suite.
- `pnpm --filter @ez/apps-blank build:native` validates the packaged shell assets
  and absence of service-worker registration.
- `pnpm --filter @ez/apps-blank test:native:browser` exercises that exact build in
  a disposable persistent Chromium profile: edit offline, verify a committed Yjs
  update (not just the startup snapshot), relaunch and check the text. Remote
  requests are blocked and counted. Install Playwright Chromium first.
- The branch-only `Blank native preview` Actions workflow compiles the desktop
  binary on Linux, Windows and macOS, plus an ARM64 Android debug APK and an iOS
  simulator build (no physical-device signing). Linux uses
  [tauri-driver](https://v2.tauri.app/develop/tests/webdriver/) with WebKitWebDriver
  and Xvfb to exercise the **real packaged app**: typing, committing Yjs updates, and
  reloading within an automation session. WebKit automation can be ephemeral, so a
  separate normal-process X11 test pastes a note, checks the committed database,
  terminates the executable, removes the startup snapshot from its isolated profile,
  and verifies the text after restarting. Run these after a debug build (install
  `tauri-driver@2.2.0`, WebKitWebDriver, Xvfb, D-Bus, xdotool and xclip):

  ```sh
  WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 TAURI_WEBVIEW_AUTOMATION=true xvfb-run -a dbus-run-session -- pnpm --filter @ez/apps-blank test:native
  cd apps/ez-blank
  WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 xvfb-run -a dbus-run-session -- python3 scripts/native-persistence.py
  ```

  Both tests isolate the WebView's data directory. Windows native WebDriver needs a matching Edge driver;
  macOS has no equivalent free desktop WebDriver from Tauri. Use actual Windows
  WebView2 and iPhone/Android devices before shipping, plus Appium/XCUITest as useful.
- Physical-device checklist: airplane-mode cold start; edit then immediately
  background, force-quit and relaunch after a confirmed save; keyboard/IME,
  composition/undo, selection, paste, shortcuts, text zoom, dark mode, accessibility,
  rotate and safe areas; survival through binary update; restore/export; no data
  loss under quota, database errors or revoked permissions. Measure startup and
  input latency on realistic large notes, not just a blank screen.

## Roadmap

### 1. Durable native storage and transport

Keep `LocalStore` as the contract. First compare WebView IndexedDB durability and
performance to SQLite using a native adapter; keep Yjs updates as bytes and preserve
atomic metadata / pending-update transactions, sequence comparisons, compaction,
account isolation, sign-out warnings, and migration rollback. Put transactions in
small Rust commands or a verified transaction-capable adapter, not a series of
unrelated SQL calls. Do not expose a general SQL or filesystem capability to page
content. Add the same contract tests against both stores. Provide a validated
export/import path for the preview's local notes before switching storage. Do not
promise uninstall recovery for unsigned-in notes.

### 2. Account and sync parity

Current cookie-backed device sessions, origin guard and PKCE callbacks are designed
for HTTPS web origins. Add an explicitly native device flow through the existing
Worker: system browser OAuth / PKCE plus state, one-time callback code and device
binding; exchange it for revocable, narrowly scoped credentials kept in OS secure
storage, not localStorage or query parameters. Keep web cookie sign-in unchanged.
Configure exact native origins / CORS and authorization checks only where necessary;
never grant a session just because a client claims it is native. Use an appropriate
secure credential scheme for live WebSocket auth as well.

After authenticating, reuse the existing `AccountApi`, Yjs sync, photo transport,
account isolation and `x-ez-sync-protocol` headers. App-resume/reconnect should
schedule a pass; mobile foreground timers and WebSockets are not reliable background
delivery mechanisms. Test two independent web/native devices editing one document
offline, reconnection, revoked access, logout, multiple accounts, old app versions,
and never losing unsynced edits on an upgrade. Support importing anonymous notes
without silently duplicating them or uploading them without confirmation.

### 3. Native sharing, notifications and deep links

Aim: Alice shares a note with Bob; Bob gets an OS notification, taps it, and Blank
opens the right shared document (even on cold start). Notification delivery is a
hint, not an access grant, and the app must work without notification permission.

Proposed flow:

```mermaid
flowchart LR
  Grant[Authorized share grant in Worker] --> Tx[Postgres transaction: grant + outbox event]
  Tx --> Poll[Outbox dispatcher]
  Poll --> Q[Cloudflare Queue]
  Q --> Consumer[Worker consumer]
  Consumer --> APNs[Apple APNs]
  Consumer --> FCM[Android FCM]
  Consumer --> Other[Desktop/Web push as supported]
  APNs --> Tap[Notification tap]
  FCM --> Tap
  Other --> Tap
  Tap --> Open[Open app and select account]
  Open --> Check[Existing API checks actual access and syncs page]
```

- Reuse the share-grant/invite routes; add a transactional outbox entry in the
  same database transaction as the grant. A dispatcher (cron or another reliable
  trigger) enqueues events and only marks dispatched on success. A Queue by itself
  does not solve the database/queue dual-write failure.
- Use at-least-once consumption with a stable event ID and recipient/device
  deduplication. Retries/backoff, dead-letter queue, token invalidation, audit IDs
  and privacy-safe logs. Recheck access before sending so stale grants do not leak
  information. Do not send document text, unlisted link keys or credentials in a
  push payload. Default to a generic message on a lock screen.
- Register rotating APNs/FCM tokens with authenticated, revocable device sessions;
  handle user preferences, permission denial, account switching, logout, multiple
  devices, and token expiry. Keep provider credentials as Worker secrets. The
  [Tauri notification plugin](https://v2.tauri.app/plugin/notification/) is not a
  complete remote push delivery system. Native mobile plugins/SDKs or verified
  community integrations may be needed. Desktop local notifications can initially
  be triggered on sync while running; closed-app delivery needs OS-specific push
  infrastructure. Web push is a separate subscription endpoint.
- Use verified HTTPS app/universal links under blank.ethanzhao.ca with
  Apple association and Android asset links. Public/unlisted URLs remain canonical
  web links with browser fallback. For a private share notification use the page ID
  in an internal route such as `/open/<page-id>` (no access secret). Validate the
  route and ID, process cold/warm launch once, wait for correct account hydration,
  fetch through the existing shared-page API and navigate only on authorization.
  Show a safe unavailable message for revoked/deleted shares rather than leaking text.
- Test: duplicate/reordered events, failed enqueue/consumer retries, share
  revoked before delivery/tap, stale token, offline tap, wrong account, cold start,
  permission denied, and delivery/tap on real phones.

See [Cloudflare Queues](https://developers.cloudflare.com/queues/) and
[Tauri deep linking](https://v2.tauri.app/plugin/deep-linking/).

### 4. Make it feel installed

Native share sheet (send Markdown and URLs into/out of Blank), open/import .md
files, export Markdown/PDF via system save dialogs, OS menus and shortcuts, quick
capture, desktop tray/launch, file associations, system theme, optional biometrics,
mobile keyboard and safe-area polish. Keep narrow capabilities for native APIs.
Add a simple native command for each host function only as needed; avoid building
a parallel UI or adding Rust for application logic that is already correct in TS.

### 5. Release and distribution

Keep the current PWA service-worker workflow unchanged. Separate native package
versions/build numbers from the Worker/PWA release and sync-protocol versions;
keep older native clients compatible while store review and staged rollouts
take days or longer. Use the [Tauri desktop updater](https://v2.tauri.app/plugin/updater/)
with signed artifacts, secure signing-key storage, Windows/macOS code signing and
macOS notarization; iOS/Android upgrades through stores. Save/flush before desktop
restart; never bump minimum sync support just because web code updated.
Ship Windows x64 and ARM64, macOS Apple Silicon/Intel and appropriate Linux packages.
TestFlight/Play internal testing only after device checks, account deletion,
privacy disclosures and applicable sign-in requirements (including Sign in with
Apple if retaining social login). No remote JS hot patches that bypass store review.

Only after Blank validates these boundaries extract a shared native host/platform
package for Journey, Repeat, Connect and Distance; do not prematurely generalize.
