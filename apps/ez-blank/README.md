# ez-blank

SvelteKit app for a minimal local-first writing surface with sync through `@ez/apps-api`.

Open page search with the magnifying-glass button in the Pages drawer or with Ctrl+K / Cmd+K. Search matches page titles and content, with title matches first and more recently updated pages first within each group. Matched text is underlined; each result previews the first matching content line with one line of context above and below, or the first content line when only the title matched.

A page has two views. The book button in the top bar, or Ctrl+E / Cmd+E, opens the rendered view, for reading: headings, quotes, code, tables, links and photos are drawn and their marks hidden, and lists look as they do in the editor. The pencil button, or the same keys, goes back to the source view, the editor with the text as it was typed. Pages open in the view last used on the device; an empty page opens in the source view. Vim's row numbers show only in the source view.

Back and forward, in the browser or with its keys and mouse buttons, go through the pages you opened: by a link, from the list or search, or new. A reload keeps them. Going back to a page that has been deleted says so and stays where you are.

Press Ctrl+S / Cmd+S to sync now; a notice always appears, including when everything is already synced, when signed out or offline. Press Ctrl+P / Cmd+P to open the PDF export dialog.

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

## Pages, tabs and sync

Every page is a CRDT document (Yjs) kept in this browser's IndexedDB, and typing is saved there before anything reaches the network, so Blank works fully offline. Open the same page in as many tabs as you like: the tabs merge each other's typing live and show each other's carets as named collaborators (`Tab Maple`, …), with or without a connection. Signed in, the pages sync with your account in the background on every device, for every account signed in on the device, not only the one on screen. Edits made at the same time on several devices, or by people you share a page with, merge into one text, including edits made offline. While a page is open online, collaborators' edits and carets arrive live. Undo only takes back your own typing. Deleting a page wins over edits made elsewhere. How it works is in [docs/local-first-sync.md](../../docs/local-first-sync.md).

Signed out, pages stay in this browser only. Signing in offers to move them into the account.

## Sharing

Open **Share page** in the toolbar, enter one or more email addresses, and choose **Can view** or **Can edit**. Select **Share** for existing ez accounts or **Invite** if the batch includes an amber **No ez account** chip. Existing accounts get access immediately. Other recipients get an email with a link to the page and use the invited email to sign up or log in. The link itself does not grant access. **People with access** shows **Invited** for pending recipients and lets the owner change their role or remove access, including canceling a pending invitation.

Recipients find shared pages in **Pages**. View-only notes remain selectable but cannot be edited, renamed, deleted, or shared again. Shared edits merge live with the owner's and other editors' edits. Changing who has access needs a connection and takes effect on the server at once. A device applies it on its next sync: a page whose access was removed is deleted from the device, with any edits it had not sent, and losing edit access drops edits the server can no longer take. Until a device syncs, a cached shared page stays readable on it offline.

### Public URLs

A page has five access levels: private, public view, public edit, unlisted view and unlisted edit. Accounts receive a unique username separate from their display name; you can change it in Profile, which changes your public page URLs. In **Share page**, save a page address; saving also saves an unsaved page to your account. **General access** then sets who can open the page at `/{username}/{page}`: **Private**, **Public view** or **Public edit**. Until a new address is saved, **Save** stands out, and choosing a public level shakes it instead of applying. **Copy link** appears there once the page is public. A public URL is not secret, so anyone who knows or guesses it gets that level. Changing the address stops the old public URL from working. Each **unlisted link** is separate: a random key after a `#`, as `/share#KEY` (the username `share` is reserved), with a label and a role. It names neither your username nor the page, so renaming either never changes it, and it only needs the page to be saved to your account. Up to 20 can be active. Each link's row shows its URL, which you can select or copy again; its menu has **Change access**, which switches between view and edit at once, and **Revoke**, which stops it on its next request. The browser never sends the part after `#`; the app sends the key in a header. A page that is private never opens, even by its URL, and `?access=edit` no longer does anything. Visitors don't need to sign in; edits through an edit level are labelled with a random fruit name, which is also the name on their cursor while they edit live with the owner. Everyone who can open a page sees its photos, and everyone who can edit it can add them; they are stored with the page's owner. A visitor's copy and unsynced edits are saved locally and sent when back online. Account sharing above is unaffected. API and database details are in the [API README](../api/README.md#api-shape).

## Scripts

- `pnpm --filter @ez/apps-blank dev` - start Vite.
- `pnpm --filter @ez/apps-blank build` - build the app.
- `pnpm --filter @ez/apps-blank check` - run Svelte checks.
- `pnpm --filter @ez/apps-blank test` - run parser and editor tests.

Shared styles come from `@ez/design/tokens.css`; app-specific layout measurements stay inside app/component CSS.

The frontend is intentionally static (`@sveltejs/adapter-static`) and talks to the API with simple credentialed fetch calls.
