# ez-blank

SvelteKit app for a minimal local-first writing surface with sync through `@ez/apps-api`.

Open page search with the magnifying-glass button in the Pages drawer or with Ctrl+K / Cmd+K. Search matches page titles and content, with title matches first and more recently updated pages first within each group. Matched text is underlined; each result previews the first matching content line with one line of context above and below, or the first content line when only the title matched.

Select the **Export PDF** toolbar icon, between the word count and the editor settings menu, to open the **Export PDF** dialog. Choose **Formatted** or **Markdown** source output, then select **Save as PDF** to download the PDF directly. See [PDF export details](PDF_EXPORT.md) for supported content and known limitations.

## Development

From the repo root:

```sh
pnpm --filter @ez/apps-blank dev
```

Or run all apps:

```sh
pnpm dev
```

The app requires a public API URL at build and dev-server startup. Use the tracked mode-specific env files or create `.env` from `.env.example`:

```sh
PUBLIC_EZ_API_URL=http://localhost:1350/v1
```

The Vite config fails fast when `PUBLIC_EZ_API_URL` is missing, so production builds cannot silently ship without sync/auth.

`PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_PUBLISHABLE_KEY` let the open page listen for content-free change notices on Supabase Realtime. The browser uses only the publishable key; page content always comes through the API.

## Merging edits

Once a page has been open while signed in and online, its text syncs as a CRDT document. Edits made at the same time on your other devices, or by people you share the page with, merge into one text instead of creating conflict copies, including edits made offline. Edits are saved locally first and sent on the next sync. When the API has live notices turned on, other devices sync the open page as soon as it changes; otherwise they catch up on their usual sync triggers. When merged changes arrive in the open page, its undo history starts over, so undo never removes someone else's text. Deleting a page wins over edits made elsewhere; unsynced text from another device is kept as a conflict copy. A draft made on a device that never loaded the page's document merges if the server text has not changed since, and otherwise is kept as a one-time conflict copy.

## Sharing

Open **Share page** in the toolbar, enter one or more email addresses, and choose **Can view** or **Can edit**. Select **Share** for existing ez accounts or **Invite** if the batch includes an amber **No ez account** chip. Existing accounts get access immediately. Other recipients get an email with a link to the page and use the invited email to sign up or log in. The link itself does not grant access. **People with access** shows **Invited** for pending recipients and lets the owner change their role or remove access, including canceling a pending invitation.

Recipients find shared pages in **Pages**. View-only notes remain selectable but cannot be edited, renamed, deleted, or shared again. Shared edits merge with the owner's and other editors' edits. Unsynced edits that can no longer be saved, for example after losing edit access, are preserved as local conflict copies rather than replacing the owner's content. Changes to permissions appear on the next sync. Sharing needs a connection, but cached pages and local edits stay available offline.

### Public URLs

Public page URLs have the form `/{username}/{page}` (view) or `/{username}/{page}?access=edit` (edit). They are not secret: anyone who knows or guesses an enabled URL can open the page at that level, so enable only what you intend to publish. First claim a **Public username** in Profile; it is globally unique and separate from your display name. Then, in **Share page** → **Share by public URL**, save a **Page URL** and choose **Enable & copy** for the view or edit link. Saving a page URL also saves an unsaved page to your account. A URL that has not been enabled never reveals the page. **Revoke** stops a role immediately, and changing your username or the page URL stops old URLs from working. Visitors don't need to sign in: view links are read-only, and edits through an edit link are labelled with a random fruit name. A visitor's copy and unsynced edits are saved locally and sent when back online. Account sharing above is unaffected. API and database details are in the [API README](../api/README.md#api-shape).

## Scripts

- `pnpm --filter @ez/apps-blank dev` - start Vite.
- `pnpm --filter @ez/apps-blank build` - build the app.
- `pnpm --filter @ez/apps-blank check` - run Svelte checks.
- `pnpm --filter @ez/apps-blank test` - run parser and editor tests.

Shared styles come from `@ez/design/tokens.css`; app-specific layout measurements stay inside app/component CSS.

The frontend is intentionally static (`@sveltejs/adapter-static`) and talks to the API with simple credentialed fetch calls.
