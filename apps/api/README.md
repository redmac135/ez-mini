# ez-mini API

Cloudflare Worker API for ez-mini auth sessions, settings, and app data sync.

Routes are served under `/v1`.

## Development

Run from the repo root:

```sh
pnpm --filter @ez/apps-api dev
```

The dev script starts Wrangler with the `development` environment from `wrangler.toml`,
which sets localhost CORS for the apps.

Development never touches the hosted project. It runs against a disposable local Supabase
stand-in (PostgreSQL, Auth, the REST API and a mail catcher in Docker, every port bound to
127.0.0.1), with fixed development keys that are already in `apps/api/.dev.vars.development`
and `apps/ez-blank/.env.development`. In separate terminals, from the repo root:

```sh
pnpm dev:supabase            # starts it, applies supabase/migrations, runs the gateway on :54321
pnpm dev:mailbox             # the invitation mailbox on :1354
pnpm --filter @ez/apps-api dev
pnpm --filter @ez/apps-blank dev
```

`node supabase/dev/stack.mjs down` stops the containers and keeps their data; `reset` deletes
it. Sign-in codes that Auth sends are caught by Mailpit at `http://127.0.0.1:54324`.
Invitation emails go only to the loopback mailbox, which accepts a single `.test` recipient
and holds messages in memory; read them at `http://127.0.0.1:1354/messages`. Neither delivers
anything. Use `.test` addresses for every account in development. Supabase Realtime is not
part of the stand-in, so the doorbell is off and pages sync through the live room and the usual
triggers. `node apps/api/scripts/dev-stack-check.mjs` signs two accounts in through the
running Worker and checks creating, sharing, inviting, live relay and revoking end to end.

The apps expect this local URL:

```sh
PUBLIC_EZ_API_URL=http://localhost:1350/v1
```

Production-style values are documented in `.env.example`.

## Required Variables

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `CORS_ORIGINS`
- `API_PUBLIC_URL` (the API origin)
- `COOKIE_DOMAIN` (optional) to scope cookies to a shared domain; without it cookies are host-only
- `CLIENT_ID_BINDING` (optional variable): `enforce` refuses document updates that reuse another author's Yjs client ids; anything else only logs them. See [API Shape](#api-shape)
- `CRDT_TOPIC_SECRET` (optional secret) to turn on live page-change notices
- `CRDT_WORKER_KEY` (optional secret) to turn on page document writes; see [API Shape](#api-shape)
- `GOOGLE_PLACES_API_KEY` (optional secret) to turn on journey's place search (`/places/autocomplete`, `/places/nearby`). It is a Google Cloud API key restricted to Places API (New), set with `wrangler secret put GOOGLE_PLACES_API_KEY`; without it those routes return 503 and journey takes typed places only. Only signed-in accounts can search, and no position is returned, since Google's terms allow keeping a place's id but not its position.

The `PHOTOS` R2 binding (`ez-mini-photos`) stores photos under `u/<userId>/<id>`; `DELETE /photos/<id>` moves one to `trash/u/<userId>/<id>`, which the bucket's lifecycle rule erases after 30 days, and reading or uploading the id again first moves it back.

A Blank page's photos all sit under the page owner's prefix, whoever added them. Collaborators use `/v1/pages/:pageId/photos/:id`, and link visitors `/v1/links/:pageId/photos/:id` with the link's address or `x-ez-link-key`. `blank.get_page_access` decides: whoever may read the page may `GET` a photo its text shows, and whoever may edit it may `PUT` one, which never replaces a stored photo. Only the owner can remove one. Link uploads count toward `LINK_WRITE_LIMIT`.

The Worker also needs a `SESSIONS` KV namespace and the `IDENTITY_UNLINKER` and `DEVICE_SESSIONS` Durable Object bindings, configured in `wrangler.toml`. `DEVICE_SESSIONS` holds each device's sign-in sessions, so a new or switched sign-in is visible to the next request (KV reads can lag a write). A session is kept for 90 days after its last use; an alarm then deletes it, and deletes a device's object once it holds no session. KV keeps only OAuth and email-change flows, plus sessions saved by Workers before `DEVICE_SESSIONS`: a device's object copies those in on its first request and then remembers it, also when there were none, and signing out deletes them from KV.
Cookies use `Secure` except for a non-production loopback HTTP API without a shared cookie domain. A malformed cookie value is ignored without rejecting other cookies. `API_PUBLIC_URL` also selects OAuth callbacks (the API origin without `/v1`); set it to the local API URL for development. Configure Google, GitHub and Microsoft credentials in Supabase Auth; provider secrets do not belong in Worker variables. Add the API callback (`/v1/auth/oauth/callback`) to Supabase's redirect allowlist and register Supabase's provider callback URL (`<SUPABASE_URL>/auth/v1/callback`) with each provider. The app return origins must be listed in `CORS_ORIGINS`; `http://127.0.0.1:<port>` is always allowed, for installed apps. The offered providers come from `@ez/auth/providers`, which the API, the auth client and the shared sign-in and Profile screens all read; a provider added there also needs its scopes in `apps/api/src/auth/oauth.ts` and its icon in `packages/ui/src/lib/ProviderIcon.svelte`.

Google: in Google Cloud, create an OAuth client of type Web application, add the Supabase callback URL above as an authorized redirect URI, and enter its client ID and secret under Supabase Auth's Google provider. Linking Google to an existing account needs manual identity linking enabled in Supabase Auth, as GitHub and Microsoft do. The local stack (`pnpm dev:supabase`) turns Google on when `EZ_GOOGLE_OAUTH_ENABLED=true`, `EZ_GOOGLE_OAUTH_CLIENT_ID` and `EZ_GOOGLE_OAUTH_SECRET` are set; register `http://127.0.0.1:54321/auth/v1/callback` with that client for local use.

OAuth sign-in and identity management use the same API-owned device and active-session cookies as email sign-in. Blank, Repeat, and Journey therefore share the device's account list in one browser profile. OAuth uses PKCE through the API callback, which validates the flow and app return origin. Linking and unlinking change the Supabase account's identities across devices; unlinking is rejected when only one identity remains. The primary email can be changed by confirming links sent to both the current and new addresses. Adding a sign-in only adds or selects a session on the current device.

Data requests may name which of the device's signed-in sessions they act as with the `x-ez-session` header. The active-session cookie is shared by every tab and cannot follow a switch made while offline, so Blank sends the header from the account its tab shows, and uses it to sync an account that is signed in but not active. The named session must belong to the device (the same lookup the cookie gets) or the request is rejected with 401. Routes that change the account itself (profile, username, email change) ignore the header and act as the cookie's active session. The header is optional and does not change the sync protocol version.

## Request limits

The production Worker requires the four rate-limit bindings in `wrangler.toml` and a Cloudflare-provided client address. It allows approximately 300 requests per source, 10 sign-in email requests per source, four sign-in email requests per normalized address, and 60 link-document writes per source in each 60-second window. An exhausted limit returns 429 with `Retry-After: 60`; a missing production binding or source address returns 503. These limits are approximate and per Cloudflare location, not a strict global cap; shared networks can share a source budget, and repeated attempts can temporarily exhaust a recipient's email budget. The email address is hashed for the limiter key. Development has separate local bindings.

## API Shape

- `POST /v1/auth/login`
- `POST /v1/auth/verify`
- `GET /v1/auth/oauth/start?provider=google|github|azure&return_to=...` (redirects to provider authorization)
- `POST /v1/auth/oauth/link` (returns an authorization URL for linking to the active account)
- `GET /v1/auth/oauth/callback` (internal provider callback; an installed app, whose `return_to` is `http://127.0.0.1:<port>/...`, gets the code handed back and calls it itself, [docs/blank-native.md](../../docs/blank-native.md))
- `POST /v1/auth/email/change` (sends confirmation links to the current and new primary email addresses)
- `GET /v1/auth/session`
- `GET /v1/auth/accounts`
- `POST /v1/auth/switch`
- `POST /v1/auth/anonymous`
- `POST /v1/auth/logout`
- `GET /v1/auth/identities`
- `DELETE /v1/auth/identities/:identityId`
- `GET /v1/auth/profile`
- `PUT /v1/auth/profile`
- `GET|PUT /v1/auth/username`
- `GET /v1/pages/feed?since=<cursor>`
- `POST /v1/pages/docs`
- `DELETE /v1/pages/:pageId`
- `GET /v1/pages/shared`
- `POST /v1/pages/shares/lookup`
- `GET /v1/pages/:pageId/shares`
- `PUT /v1/pages/:pageId/shares`
- `DELETE /v1/pages/:pageId/shares/:email`
- `POST /v1/pages/:pageId/invitations`
- `GET|POST /v1/pages/:pageId/links`
- `DELETE /v1/pages/:pageId/links/:role`
- `GET|PUT /v1/pages/:pageId/slug`
- `GET /v1/links/resolve`
- `GET|POST /v1/links/:pageId/doc`
- `GET /v1/links/:pageId/live` (WebSocket, edit links only)
- `GET|PUT /v1/links/:pageId/photos/:id` and `GET|PUT /v1/pages/:pageId/photos/:id`
- `GET /v1/pages/:pageId/doc?since_seq=<seq>`
- `POST /v1/pages/:pageId/doc`
- `GET /v1/pages/:pageId/doc/topic`
- `GET /v1/journey/entries`
- `POST /v1/journey/entries`
- `GET /v1/connect/records`
- `POST /v1/connect/records`
- `GET /v1/settings`
- `PATCH /v1/settings`

Blank pages are Yjs documents end to end (protocol 4). A page is created by its first document update: an owner's first `POST /v1/pages/:pageId/doc` carries `create: true` and `created_at`, and the Worker creates the page as an empty document (`blank.create_page_doc`, idempotent, so a retried first push is harmless) before appending the update. `GET /v1/pages/feed?since=<cursor>` returns `{ pages, cursor }` for the caller's own pages changed after the cursor, each with `id`, `title` (the server's projected title), `created_at`, `updated_at`, `deleted_at` and `head_seq` but no text; omit `since` for the full list. The cursor is the account's change clock, an opaque decimal string that every append and delete advances. The owner deletes a page with `DELETE /v1/pages/:pageId`, which returns `{ deleted }`; deleting wins over every other device's edits, later appends return 404, and the page's live room is closed. `POST /v1/pages/docs` takes `{ pages: [{ id, since_seq, state_vector? }] }`, up to 50 pages, and answers `{ pages }` in one round trip (`blank.get_page_docs`): each page is `{ id, role, head_seq, update }`, where `update` is one Yjs update holding the stored snapshot and log after `since_seq` merged together (or `null` when there is nothing), cut down by `state_vector` to what the device lacks. Anyone but the owner gets the page's current state re-encoded, as `GET /v1/pages/:pageId/doc` gives them. A page the caller cannot read is `{ id, missing: true }`; one past the answer's 4 MiB document byte budget is `{ id, deferred: true }`; `{ id, ahead: true }` (cursor ahead of the server) and `{ id, single: true }` (a stored update that cannot be merged) ask the device to read that page on its own. Whole-text page writes are retired: `/v1/pages` and `/v1/pages/sync` return 426, and Blank before protocol 4 is refused by the version gate.

For rollout, first verify the externally managed `blank.pages` schema, grants, triggers and existing data assumptions in a safe staging environment. Apply `supabase/migrations/20261117000000_blank_page_sync.sql` before deploying the API and app. The migration revokes direct table and column privileges from `PUBLIC`, `anon` and `authenticated`, so an old API cannot use the unsafe protocol during deployment; old clients cannot sync until refreshed. The revision-aware client also fails closed against an older API. Do not restore direct table grants or the legacy API while clients use the new protocol. Test `supabase/tests/blank_page_sync.sql` and `supabase/tests/blank_page_sharing.sql` only on a disposable database; the [migration rehearsal](../../supabase/tests/README.md) describes the production-style fixture. The SQL migration assumes the existing blank table already exists; this repository does not define its production schema.

Blank pages can be shared with another account by email, with a `view` or `edit` role. Apply `supabase/migrations/20261203000000_blank_page_shares.sql` after the page sync migration; it adds `blank.page_shares`, which clients cannot read or write directly. Only the page owner can list (`GET /v1/pages/:pageId/shares`), add or change (`PUT` with `{ email, role }`) and revoke (`DELETE /v1/pages/:pageId/shares/:email`) shares. Apply `supabase/migrations/20261204000000_blank_existing_share_recipients.sql` after that migration for existing-account sharing. Authenticated `POST /v1/pages/shares/lookup` takes `{ email }` and returns only `{ exists }` for an exact, confirmed account match. Addresses are trimmed and lowercased. For a new share, the `PUT` checks again that the recipient has a confirmed account and returns 422 (`No ez account`) otherwise. It also updates existing invited rows without sending another email. Lookup and grant rechecks share a database-enforced budget per authenticated account across sessions. It allows a burst of 1,000 checks and refills at two checks per second. An exhausted budget returns 429; retry after a short pause. A missing account still reports `{ exists: false }` on lookup. Looking up or granting access does not send email or create an invitation. Access is resolved on each request from the caller's confirmed account email, so anonymous and unconfirmed accounts see no shared pages, and access follows a later email change. `GET /v1/pages/shared` returns `{ pages }` shared with the caller, each with `id`, `role`, `created_at`, `updated_at` and `head_seq` but no text; it is the whole list, so a client removes any cached shared page missing from it. Editors change a shared page through its document route like the owner; they cannot create or delete it, and an accepted edit advances the owner's change clock so the owner's next sync receives it. A view-only write returns 403. A missing page, a page without access, and a deleted page all return 404. Shared pages are excluded from the recipient's own feed. A page can have at most 100 shares.

Blank page text merges as a [Yjs](https://docs.yjs.dev) CRDT document, so concurrent edits from one account's devices or from shared editors merge instead of creating conflict copies. Apply `supabase/migrations/20261209000000_blank_page_crdt.sql` after the invitation migration and before deploying this API; it adds the `blank.page_docs` snapshot and `blank.page_doc_updates` log, which clients cannot read or write directly. A page written before documents existed has no document: the Worker treats it as missing (404), and the owner and shared page lists leave it out. `GET /v1/pages/:pageId/doc?since_seq=<seq>` returns `{ enabled, role, revision, head_seq, compacted_seq, snapshot, updates }`; the snapshot is included for `since_seq=0` or a cursor behind compaction, and a cursor ahead of the server returns 409. Owners and editors send local changes with `POST /v1/pages/:pageId/doc` and `{ update, client_id }`, where `update` is a base64 Yjs update of at most 4 MiB (apply `supabase/migrations/20261214000000_blank_local_first.sql` for that limit); the response is `{ seq, revision }`. The Worker rejects malformed updates and pages over 1,000,000 characters, appends the update, and writes the plain-text projection to `title` and `content` for search, export and invitation emails; clients never read it. The document's `title` text is empty while a page's title follows its first meaningful line without formatting markers. Every append advances the owner's sync cursor; the log is compacted into the snapshot after 200 updates or 256 KiB. Re-sending an update is harmless because Yjs merges are idempotent. Viewers can read documents but appends return 403; missing, deleted and inaccessible pages return 404. Document writes must be JSON requests and, when the browser sends an `Origin`, come from an allowed app origin. Each append moves the page's `updated_at` to the server time, so last-edited ordering and exports follow merged edits.

Only the Worker validates Yjs bytes, so the document write RPCs (`create_page_doc`, `append_page_update`, `project_page_doc` and `compact_page_doc`) also require the Worker's `CRDT_WORKER_KEY`, sent only in the RPC request body. They still run as the signed-in account, and a direct PostgREST call with an account's own token is refused. Viewers cannot append. The database stores only the key's SHA-256 hash in `blank.crdt_worker_keys`, which clients cannot read. Rollout, before deploying this API: create a long random secret with `wrangler secret put CRDT_WORKER_KEY`, then, as `postgres`, run `insert into blank.crdt_worker_keys (key_hash) values (sha256(convert_to('<the key>', 'UTF8')));`. To rotate, insert the new hash, update the secret, then delete the old row. Until both are in place, page creation and appends return 503 (`Page documents are not configured.`) or are refused by the database; clients keep their edits on the device and retry.

Every Yjs struct names its author by client id, and the Worker applies updates it did not make, so it records who first used each id. Before a validated update is stored, the Worker lists the client ids that gain structs, and `claim_page_doc_client_ids` (Worker key required) records each unclaimed id for the author: `user:<account id>`, or `device:<SHA-256 of the device cookie>` for an anonymous link visitor, one record per page and id. It also compares every struct the update re-sends with the struct the page holds, and flags one whose text, origin or right origin differs; text the page holds as deleted or collected matches any re-send. The `client_id` field the app sends is a random per-sync number unrelated to these ids and is not used. Findings are logged as JSON `console.warn` lines (`page-update-foreign-client-ids`, `page-update-altered-structs`, `page-client-id-claim-failed`), and the update is still stored. With `CLIENT_ID_BINDING=enforce` the update is refused with 422 and `code: client_id_conflict` instead (never 403, which the app reads as lost edit access); a claim that fails (for example before the migration is applied) is also an error then. Rollout: apply `20261216000000_blank_page_client_ids.sql`, deploy in log-only mode and read the logs, then set `CLIENT_ID_BINDING=enforce`. Ids used before the migration are unrecorded, so the first author to use one afterwards owns it. A visitor who clears their cookies, or who signs in, while keeping a local copy of the page appears as a new author for the ids that copy already used, so watch the log for that before enforcing. Blank does not yet handle a 422 on push: it keeps the update pending and retries every pass, so that page stops syncing. Add that handling before enforcing.

The update log keeps text that was typed and then deleted until it is compacted, so only the page owner receives it. `GET` for a share recipient or link visitor returns the page's current state as `snapshot` with no `updates`, whatever `since_seq` is. Apply `supabase/migrations/20261211000000_blank_page_doc_read_guard.sql` after the page links migration and before deploying this API: it makes `get_page_doc` (for anyone but the owner of a page with a document) and `get_page_link_doc` require the Worker's key, so a direct PostgREST call cannot read the log either. A missing or wrong key makes those reads fail with 502 (the database refuses them). Once pages have documents, recipients and link visitors therefore need a working `CRDT_WORKER_KEY` to read them as well as to write.

Rollout of protocol 4: apply `supabase/migrations/20261214000000_blank_local_first.sql` (additive; the previous Worker keeps working), deploy this Worker, deploy Blank, then apply `supabase/migrations/20261214000001_blank_retire_text_sync.sql`, which drops the whole-text functions only the previous Worker calls. Open tabs of earlier Blank versions get **Update required** and keep their pages on their device.

With `CRDT_TOPIC_SECRET` set, each append also sends `{ page_id, head_seq }` to a per-page Supabase Realtime broadcast topic derived with HMAC-SHA-256, and `GET /v1/pages/:pageId/doc/topic` returns that topic to accounts that can read the page. The browser joins it as a public channel with the publishable key, never a Supabase user token, and a notice only prompts a normal sync through this API. The topic is a capability for change timing, not content; rotating the secret revokes every topic. This needs Supabase Realtime's **Allow public access** setting. Without the secret the topic route returns 404 and clients sync on their usual triggers.

Blank owners with a confirmed primary email can invite a recipient with `POST /v1/pages/:pageId/invitations` and `{ email, role }`. Apply `supabase/migrations/20261208000000_blank_page_invitations.sql` after `20261204000000_blank_existing_share_recipients.sql`, before releasing the invitation UI and API. The production Worker uses a send-only `RESEND_API_KEY` secret for the verified sender `blank@send.ethanzhao.ca`; no credential belongs in Git or is needed in the browser. Development uses only the loopback mailbox described above and a non-secret placeholder key. With no key, the invitation endpoint returns 503; existing-account sharing still works.

A confirmed recipient gets a normal share without email. For other addresses the Worker asks Resend to accept a fixed plain-text email before creating the email-scoped share. The invitation URL is a page locator, not a credential, and sends no page content or recipient identity in the URL. Supabase's live confirmed primary email remains the access authority; opening the link does not create an account, sign anyone in, or prove ownership of an address. Owner share rows include `pending: true` while an invited address has no confirmed match; the existing PUT and DELETE routes change or remove invited access without resending. Removing a pending share invalidates its access, even if the email was already delivered.

The database limits send attempts to 10 per sender, 3 per recipient address and 100 overall in a rolling hour; failed attempts count, and a page-recipient pair can retry after one minute with a stable provider idempotency key within the delivery retry window. The recipient lookup budget applies to account checks in the invitation route too. No live migrations, provider configuration, DNS, or account changes are part of the local test process. Unfinished invitation deliveries count toward the page limit of 100 recipients until they finish, are cancelled or pass the 23-hour retry window.

Page links have five levels: private, public view, public edit, unlisted view and unlisted edit. Apply `supabase/migrations/20261215000000_blank_link_levels_and_keys.sql` together with the Worker that reads `x-ez-link-key`; the previous Worker's link functions are dropped. The migration adds `blank.page_public_access` (absent means private) and `blank.page_link_keys` (SHA-256 of a random key, its role, label, last use and revocation) and carries each active row of the earlier `blank.page_links` table into the public setting, where edit wins over view, then retires that table. Usernames and page slugs come from `20261210000000_blank_page_links.sql`: globally unique normalized usernames and per-username page slugs. `GET /v1/auth/username` only reads; a username is claimed or changed only when the owner saves one in Profile with `PUT /v1/auth/username`, never derived from the provider or display name. Username normalization is case-insensitive and maps spaces, dots, underscores and repeated hyphens to one lowercase hyphenated slug (`Bob Marley` and `BOB-MARLEY` both become `bob-marley`). Username slugs are 3–32 characters; page slugs are 1–64 characters and unique only for the same username. The database serializes normalized claims and enforces unique constraints, so concurrent collisions have exactly one winner.

Owners read a page's links with `GET /v1/pages/:pageId/links`, which returns `{ public, keys }` with each key's id, role, label, times and the key itself, so the owner can copy the same URL again. `PUT /v1/pages/:pageId/links/public` with `{ level: "private" | "view" | "edit" }` sets the public level and needs a saved username and page URL. `POST /v1/pages/:pageId/links` with `{ role, label }` creates an unlisted link: the Worker makes 24 random bytes (192 bits, base64url) and the database stores them with their SHA-256, which visitors are looked up by; a page can have 20 active keys. `PATCH /v1/pages/:pageId/links/:keyId` with `{ role }` switches a link between view and edit without changing its URL, and `DELETE` on the same path revokes it. Pages must already be on the server. `GET /v1/pages/:pageId/slug` returns the current username/page slug; `GET` with `?slug=...` checks availability and `PUT` with `{ slug }` saves it. A public URL is `/{username}/{page}`. An unlisted URL is `/share#KEY`: it names neither account nor page, so renaming either does not affect it, the browser never sends the fragment, and the app passes the key in an `x-ez-link-key` header (never a query string). `GET /v1/links/resolve` and `GET|POST /v1/links/:pageId/doc` take no role. A public URL adds `?username=...&page=...` (both or neither); an unlisted link sends only the key header. A database function returns what the page's public level (only when the path matches the page) and the key's role allow, the higher of the two, and the same function is checked again under the page lock before every write, so a revoked key stops at its next request. A wrong or revoked key on a private page, a missing page and an unshared page all answer the same 404; a malformed key counts as no key. View access is read-only, while edit access may append validated Yjs updates. Changing the username or page slug invalidates prior public paths only. Account-based shares remain separate and unchanged. Anonymous edits are attributed with a locally persisted random fruit name. Link visitors use the same validated CRDT Worker projection/compaction flow as account users, but do not require Supabase authentication or public Realtime. Their page and unsynced edits remain locally persisted and retry when online. The Worker still requires `CRDT_WORKER_KEY` for all link reads and writes, and link responses are `no-store`. The local migration fixture runs `blank_page_links.sql`, `blank_page_link_keys.sql` and the two concurrency scripts; never apply the fixture to a shared or production database.

Repeat stores habits and counts in `repeat.habits` and `repeat.completions` (`supabase/migrations/20270101000000_repeat_sync.sql`). A list returns every row, or with `since` the rows that the server stored from then on (`sync_updated_at`). A POST stores the record unless the server has a newer edit by `updated_at`, and returns what the server then holds.

Journey stores entries in the `journey.entries` table. Apply `supabase/migrations/20261014000000_journey_entries.sql` to the Supabase project, then add `journey` to the project's **Exposed schemas** setting (alongside `blank` and `repeat`) so PostgREST can serve the Worker requests. The table is protected by row level security and each request is scoped to the authenticated user's ID.

Journey entry listing returns `{ entries, nextCursor }`. Pass `limit` (up to 200), plus both `before_created_at` and `before_id` from `nextCursor`, to fetch older rows. The cursor orders entries by `(created_at, id)` so equally dated entries are not skipped. Sync requests can also pass `since` to fetch changed rows; the client follows pagination cursors until it has reconciled all pages. Writes include the last observed server change cursor, which the API checks before accepting updates. If both devices changed an entry, sync keeps the entry with the later `updated_at` timestamp.

ez-connect stores contacts and interactions (check-ins and meetups) in one table, `connect.records`, with a `kind` and the record's fields in `data`. Apply `supabase/migrations/20261221000000_connect_records.sql` (expand: it only adds objects), then add `connect` to the project's **Exposed schemas** setting so PostgREST can serve the Worker. Row level security scopes every request to the signed-in account. `GET /v1/connect/records` returns `{ records, nextCursor }` and takes `limit` (up to 200), `before_created_at` with `before_id`, and `since`, exactly like Journey entries. `POST /v1/connect/records` writes one record: the Worker checks the shape of `data` for its kind and keeps only known fields, a record cannot change kind, and the later `updated_at` wins. Interactions carry `source` (`manual` or `auto`) and `status` (`confirmed`, `pending` or `dismissed`) so a future message-tracking service can add `auto` interactions for the person to confirm.

## Scripts

- `pnpm --filter @ez/apps-api dev` - start Wrangler locally.
- `pnpm --filter @ez/apps-api check` - run TypeScript checks.
- `pnpm --filter @ez/apps-api test` - run API tests.
- `pnpm --filter @ez/apps-api deploy` - deploy with Wrangler.
