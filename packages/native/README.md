# @ez/native

What every installed ez mini app shares: the websites' own code runs in the app, and this does what
a page cannot.

- `src/`: the page's half. `NATIVE` says which build this is, `createNativeFetch` and
  `createBrowserOAuth` take the place of `fetch` and of leaving the page for a provider, and the rest
  is small things an iPhone needs.
- `rust/`: the app's half, the crate `ez-native`. `ios::run` is a whole iPhone app around a page;
  Blank, which also keeps its pages in a file and runs on computers, uses the parts.
- `scripts/`: `tauri.mjs` runs the pinned Tauri CLI and draws the icons, `vite.mjs` builds the page
  for the app, and `check-shell.mjs` checks that build. They run from the app's folder.
- `testing/`: the simulated iPhone, what the apps' Swift tests share, and an API that signs in.

Another iPhone app needs a `src-tauri` and an `e2e-ios` like Journey's, the native lines in its
`package.json`, `svelte.config.js` and account options, its identifier in the API's `isAppReturn`,
and its name in the lists of `iphone.yml`, `iphone-check.yml` and the `testflight` job of
`release.yml`. [docs/iphone.md](../../docs/iphone.md) says how the apps work and reach TestFlight.
