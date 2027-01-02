# The iPhone apps

Blank, Connect, Journey and Repeat as iPhone apps (Tauri v2). Each is its website's own code in the phone's web view, with a small Rust side for what a page cannot do. That side is the same for all of them: `packages/native`.

| Part             | Website                               | iPhone app                                                     |
| ---------------- | ------------------------------------- | -------------------------------------------------------------- |
| Requests         | `fetch`, the browser's cookies        | The app's own client, its cookies in the keychain              |
| Sign-in          | Email code, Google, GitHub, Microsoft | The same, the providers in a browser sheet over the app        |
| Journey's place  | The browser's location                | The phone's own, so iOS asks once and not again at every start |
| Updates          | Service worker                        | TestFlight                                                     |
| Blank's pages    | IndexedDB                             | A SQLite file ([blank-native.md](blank-native.md#storage))     |
| Journey's photos | A tap opens the phone's photo menu    | So does holding Add, sliding to Photo and letting go           |

Journey keeps its entries and photos, Connect its people and Repeat its habits in the web view's IndexedDB, as on the website. iOS keeps that with the app and backs it up with it.

They need iOS 17.4, the first whose web view has everything their code uses. `src-tauri/Info.ios.plist` holds the name under the icon and the reasons iOS gives when it asks for the camera or the location. An app that asks for the location turns on `location` in `packages/native`'s crate; the others do not have its code, because Apple wants a reason from every app that could ask. The Xcode project is made anew for each build and is not in the repository.

## What differs from a browser

`packages/native/rust/src/ios` holds it:

- **The window opens in the theme it was left in,** and the clock and the keyboard follow the page's theme.
- **The page reaches under the clock.** Nothing may pass there, so each app has a bar that stays on top while its page scrolls.
- **No bar above the keyboard.** The arrows and check mark that a browser shows there are of no use in an editor. Pulling the page down over the keyboard puts it away.
- **Links open in Safari,** or in the app they belong to: a number in Connect calls or opens Messages.
- **A file the page makes goes to the share sheet,** to save it or send it on.
- **A swipe from the left edge goes back** through the pages opened, as in Safari.
- **Letting go of a finger that slid can open the photo menu.** iOS opens it only for a tap, and takes what the app itself runs in its page for one. So the page asks the app to call it back (`asGesture`).

The provider's sheet has the person's Safari sign-ins. The address it comes back to is the app's identifier and a random key, `ca.ethanzhao.blank:/<key>`, and not a port as on a computer, because iOS can pause an app while its person looks up a code elsewhere, and a paused app hears nothing. Only the app that opened the sheet is handed that address. The API accepts the addresses of these apps only (`isAppReturn` in `apps/api/src/auth/oauth.ts`). The rest is as [on a computer](blank-native.md#signing-in).

## Run one

On a Mac with Xcode, `tauri ios init` once and then `tauri ios dev` start an app in a simulated iPhone:

```sh
pnpm install --frozen-lockfile
pnpm --filter @ez/apps-journey tauri ios init
pnpm --filter @ez/apps-journey tauri ios dev
```

## Tests

Each app's `e2e-ios/` tests it in Apple's simulator. The tests are written in Swift with Apple's XCTest, which touches the screen as a person does; Playwright starts each of them on a newly installed app and plays the API. They cover leaving the app right after writing, sign-in both ways and sync, the theme, and what the app does by itself: Blank's links, share sheet and keyboard, Connect's messages and distances, Journey's photo menu and location, and Repeat's swipes. `iphone-check.yml` runs them when a pull request touches one of the apps or a shared package, and keeps their screens with the run as `<app>-iphone-screens`. No test calls the live API: a start talks to a stand-in or to an address where nothing answers.

Not covered: a real iPhone. Try autocorrect, dictation, the camera and how fast an app starts there.

## TestFlight

The Release workflow tests the iPhone apps and builds them for real iPhones, not signed, before it asks for approval. Once the release is live, `testflight` signs each of them and sends it to TestFlight. Their build number is the number of the release run. If Apple refuses one, the others go ahead and the release stays live; fix the cause and use **Re-run failed jobs**. Without the key below the job says so and does nothing.

It signs with Apple's cloud signing: the key asks Apple for a signature, so there is no certificate or profile to make, keep or renew, and no Mac of one's own is needed. Nothing from the repository or a package registry runs in that job.

It needs, once:

1. The paid Apple Developer membership.
2. An App ID for each app, `ca.ethanzhao.blank`, `ca.ethanzhao.connect`, `ca.ethanzhao.journey` and `ca.ethanzhao.repeat`, under **Certificates, Identifiers & Profiles > Identifiers**.
3. An app record with each of those bundle IDs, in App Store Connect under **Apps**.
4. An App Store Connect **team** key with **Admin** access, under **Users and Access > Integrations**. Cloud signing refuses a lesser one.
5. The GitHub environment `testflight`, which accepts deployments from `dev` only, with these secrets:

| Secret                   | What it is                                     |
| ------------------------ | ---------------------------------------------- |
| `APPLE_API_KEY_P8`       | The downloaded key file's text                 |
| `APPLE_API_KEY`          | The key's ID, which is also in the file's name |
| `APPLE_API_ISSUER`       | The Issuer ID above the list of team keys      |
| `APPLE_DEVELOPMENT_TEAM` | The Team ID in the membership details          |

A TestFlight build can be used for 90 days. Testers who are on the App Store Connect team need no review by Apple; anyone else does, for the first build.
