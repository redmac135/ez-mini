# ez home

The landing page at [mini.ethanzhao.ca](https://mini.ethanzhao.ca): the `ez-mini` name, a link to each mini app, and the privacy policy at `/privacy` that Google's OAuth consent screen links to.

It is a static, prerendered SvelteKit site with no API calls, sign-in or browser storage. The app list, contact email and the policy's effective date live in `src/lib/apps.ts`, and the policy text in `src/lib/privacy.ts`. Add an app there with its production `url` once it is deployed; an app without one shows as coming soon.

Production releases deploy it with the other apps (`pnpm deploy` runs each app's `deploy` script) to the Cloudflare Pages project `ez-home`, whose custom domain is `mini.ethanzhao.ca`.

When the privacy policy changes in `src/lib/privacy.ts`, update `PRIVACY_EFFECTIVE_DATE` and keep every statement in step with what the apps and the API actually store.

Run it locally with `pnpm --filter @ez/apps-home dev` (port 1356).
