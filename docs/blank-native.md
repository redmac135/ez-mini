# Blank as an installed app (Tauri v2)

The same Blank as the website, in a window of its own: one SvelteKit app and one editor, with a small Rust side (`apps/ez-blank/src-tauri`) for what a page cannot do. It exists to start and come back as fast as possible, so a feature goes in only when it serves that.

| Part              | Website                               | Installed app                                                    |
| ----------------- | ------------------------------------- | ---------------------------------------------------------------- |
| Pages             | IndexedDB                             | A SQLite file the app owns (`src/store.rs`)                      |
| Requests          | `fetch`, the browser's cookies        | The app's own client, its cookies in the system's password store |
| Sign-in           | Email code, Google, GitHub, Microsoft | The same, the providers in the person's own browser              |
| Live page changes | Live room, or the doorbell            | The doorbell                                                     |
| Updates           | Service worker                        | A new installer, or TestFlight on an iPhone                      |

Everything else is the same code. `NATIVE` (`src/lib/native/index.ts`) is a build-time constant, so each build drops the other's side. `src/lib/native/` holds the page's half of the bridge.

## How it starts

1. Rust opens the SQLite file, reads the theme and where the window was, and opens the window there in the theme's background colour. Nothing flashes white or jumps.
2. The web view loads the page from inside the program, font included. Nothing is fetched from the network.
3. The first paint shows the last page from a picture in `localStorage`, as on the website (`src/app.html`). Typing works as soon as the code runs.
4. The pages arrive from SQLite. The account check and sync start after that and nothing waits for them.

Closing hides the window at once, and the page saves what is still on its way out of sight. Starting Blank while it is running brings its window forward. A link in a page opens in the person's own browser. Coming back to it reads only what was stored since.

On GitHub's Windows machines the first paint comes 0.45 to 0.65 s after starting the program. Blank's own code takes the first 20 to 35 ms of that and the page the last 80 to 140 ms; the rest is Windows starting WebView2, which only an app that is already running can skip. A minimized Blank is back in 30 to 50 ms.

## Storage

`LocalStore` (`src/lib/blank/local-store.ts`) is the contract, and `tests/support/store-contract.ts` says what it means. The same cases run on the store in memory in the unit tests, and on SQLite and IndexedDB inside the real app.

Each operation is one command and one transaction in Rust. The page cannot send SQL or name a file. Page records are JSON and edits are bytes, so a new field on a record needs no migration. A change to the tables is a new step at the end of `MIGRATIONS` in `src/store.rs`, counted in the file's `user_version`; never change a released step. A file from a newer Blank is refused and left as it is.

SQLite opens and reads 200 pages in 9 to 12 ms there, and IndexedDB in 37 to 71 ms. The first paint waits for neither, so the reason for the file is that notes don't go when the web view's data does.

Photos stay in the web view's IndexedDB, as on the website.

The file is `blank.db` in the app's local data folder: `%LOCALAPPDATA%\ca.ethanzhao.blank` on Windows, `~/Library/Application Support/ca.ethanzhao.blank` on macOS and `~/.local/share/ca.ethanzhao.blank` on Linux. Never change the identifier in `tauri.conf.json`: it names that folder.

## Signing in

The API's cookies belong to its web apps, and a web view drops them as another site's. So requests go through one command (`src/api.rs`) that can reach the API and nothing else, and the page never sees a cookie. They carry no `Origin`, which the API accepts from a client that is not a browser.

Google, GitHub and Microsoft open in the person's own browser, never in the app, as [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) asks:

1. The app opens a port on `127.0.0.1` for this one sign-in (`src/sign_in.rs`) and starts the flow at the API with its own device cookie. The address to come back to holds a random key.
2. The browser shows the provider. The API's callback sees another device than the one that started, so it only sends the browser back to that address with the one-time code.
3. The app calls the callback itself with the code, and gets its session as a web app would.

The code in the browser's address is of no use to another program: finishing takes the app's device cookie, and the PKCE verifier stays at the API. A sign-in left in the browser holds nothing up; closing Login or trying again ends the wait, and so do ten minutes. Nothing about it runs at startup. The providers and Supabase need no setting of their own.

On an iPhone the system shows the provider in a browser sheet over the app (`src/sign_in_ios.rs`), with the person's Safari sign-ins. The address to come back to is `ca.ethanzhao.blank:/<key>` instead of a port, because iOS can pause an app while its person looks up a code elsewhere, and a paused app hears nothing. Only the app that opened the sheet is handed that address. The rest is the same.

One thing needs a change in the Worker first:

- **Live carets:** the page's live room accepts the web apps' origins only. Edits still arrive, through the doorbell and sync.

## Where it is installed

Windows installs it for one person in `%LOCALAPPDATA%\ez-mini\blank`, beside the other ez mini apps to come. `src-tauri/installer.nsh` sees to that, and moves v0.2.23, which went to `%LOCALAPPDATA%\Blank`: an update leaves one Blank, with its notes, shortcuts and entry in the list of installed apps. A folder someone chose themselves stays.

## On an iPhone

`src/window/ios.rs` holds what differs from the other systems:

- **No bar above the keyboard.** The arrows and check mark that a browser shows there are of no use in an editor. Pulling the page down over the keyboard puts it away.
- **Links open in Safari,** or in the app they belong to.
- **An exported file goes to the share sheet,** to save it or send it on.
- **A swipe from the left edge goes back** through the pages opened, as in Safari.

It needs iOS 17.4, the first whose web view has everything Blank's code uses. `src-tauri/Info.ios.plist` holds the name under the icon and the reason iOS gives when it asks for the camera. The Xcode project is made anew for each build and is not in the repository.

## Run it

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system, then:

```sh
pnpm install --frozen-lockfile
pnpm --filter @ez/apps-blank tauri dev
pnpm --filter @ez/apps-blank tauri build
```

On a Mac with Xcode, `tauri ios init` once and then `tauri ios dev` in place of `tauri dev` start it in a simulated iPhone.

The first run downloads the pinned Tauri CLI and makes the icons from Blank's PNG. `BLANK_DATA_DIR` starts the app on another data folder, and `BLANK_API_URL` beside it on another API; tests use both.

## Tests

| What                                                                                                                                | Where                           | Runs on                       |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------- |
| The store's contract, the bridge and the requests                                                                                   | `tests/`                        | Every pull request            |
| The SQLite store, cookies, window placement and password store                                                                      | `cargo test` in `src-tauri`     | Windows, macOS, Linux         |
| The installed Windows app: closing, a crash, a damaged file, theme, window, second start, sign-in and sync, what the page may reach | `e2e-native/*.spec.ts`          | Windows                       |
| A note across a reload and a restart in WebKit                                                                                      | `scripts/native-smoke.mjs`      | Linux                         |
| The iPhone app, by touch: leaving it right after typing, the keyboard, sign-in and sync, links, the share sheet, the theme          | `e2e-ios/`                      | A simulated iPhone            |
| Updating the first release: one Blank left, in the new folder, with its notes and shortcuts                                         | `e2e-native/install.upgrade.ts` | Windows                       |
| Start-up times, and SQLite beside IndexedDB                                                                                         | `e2e-native/startup.bench.ts`   | Windows, in the run's summary |

The Windows tests drive the app through WebView2's debugging port. CI first installs it from the installer people download. The iPhone tests are written in Swift with Apple's XCTest, which touches the screen as a person does; Playwright starts each of them on a newly installed app and plays the API. Their screens are kept with the run as `blank-iphone-screens`. No test calls the live API: a start talks to a stand-in (`e2e-native/fake-api.ts`) or to an address where nothing answers, and on Linux and Windows CI blocks the live API's name so a start that forgets fails to reach it. `blank-native.yml` runs all of this when a pull request touches Blank or a shared package, and also builds the Android app, which only has to build.

Not covered: a real iPhone. Try autocorrect, dictation, the camera and how fast it starts there.

## Releases

The Release workflow builds and tests the installer from the commit it releases, before it asks for approval, and publishes the GitHub release with it as `Blank-windows-setup.exe`. The newest one is always at `https://github.com/redmac135/ez-mini/releases/latest/download/Blank-windows-setup.exe`. A release waits for its installer: if the build or its tests fail, nothing is deployed. The app's version is the release's, from the root `package.json`.

The installer is not signed, so Windows shows **Windows protected your PC**, and it opens after **More info > Run anyway**. It installs for one person, without administrator rights. An older app keeps working after a release until its sync protocol is retired ([versioning.md](versioning.md)); then it says **Update required** and keeps its pages on the computer.

### TestFlight

The Release workflow also tests the iPhone app and builds it for real iPhones, not signed, before it asks for approval. Once the release is live, `testflight` signs that app and sends it to TestFlight. Its build number is the number of the release run. If Apple refuses it, the release stays live; fix the cause and use **Re-run failed jobs**. Without the key below the job says so and does nothing.

It signs with Apple's cloud signing: the key asks Apple for a signature, so there is no certificate or profile to make, keep or renew, and no Mac of one's own is needed. Nothing from the repository or a package registry runs in that job.

It needs, once:

1. The paid Apple Developer membership.
2. The App ID `ca.ethanzhao.blank`, under **Certificates, Identifiers & Profiles > Identifiers**.
3. An app record with that bundle ID, in App Store Connect under **Apps**.
4. An App Store Connect **team** key with **Admin** access, under **Users and Access > Integrations**. Cloud signing refuses a lesser one.
5. The GitHub environment `testflight`, which accepts deployments from `dev` only, with these secrets:

| Secret                   | What it is                                     |
| ------------------------ | ---------------------------------------------- |
| `APPLE_API_KEY_P8`       | The downloaded key file's text                 |
| `APPLE_API_KEY`          | The key's ID, which is also in the file's name |
| `APPLE_API_ISSUER`       | The Issuer ID above the list of team keys      |
| `APPLE_DEVELOPMENT_TEAM` | The Team ID in the membership details          |

A TestFlight build can be used for 90 days. Testers who are on the App Store Connect team need no review by Apple; anyone else does, for the first build.

## Left out, and why

- **Running in the background, a tray icon or starting with the computer:** a window that is already open would come back sooner, but at the cost of about 150 MB of memory all day.
- **Tauri's SQL, file system, HTTP and window plugins:** each gives the page more than Blank needs. A few narrow commands do the same work.
- **A splash screen:** it only covers a wait.
- **A native menu:** the page has its own shortcuts.

## Later

### Updates and signing

[Tauri's updater](https://v2.tauri.app/plugin/updater/) needs a signing key kept as a repository secret. Windows and macOS code signing need a paid certificate each. App stores need their accounts.

### Sharing, notifications and deep links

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

### Phones

Android still only builds. Repeat, Journey and ez-connect have no installed app.

Extract a shared native package for the other apps only once Blank has proven these pieces.
