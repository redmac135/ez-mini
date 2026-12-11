# Releases

Every production release, newest first. Each release is tagged `v<version>` in GitHub and deploys the Blank, Repeat, and Journey apps together with the API Worker. [versioning.md](versioning.md) explains what each version means and how to cut a release.

The deployed Worker reports its version at `GET https://mini.api.ethanzhao.ca/v1/version` and in the `x-ez-api-version` header of every API response. Cloudflare also lists each Worker deployment with its `v<version>` tag.

`pnpm release:check` fails when the newest section below does not match the code.

## v0.2.0

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.0                                      |
| API Worker         | 0.2.0                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261211000000_blank_page_doc_read_guard` |
| Local data         | Blank 1, Repeat 3, Journey 3               |

- Blank: share a page by link from the Share modal with view or edit access, through public `/username/page` URLs. Owners can revoke a link or change its URL, which stops the old path from granting access. Signed-out visitors get an anonymous fruit name.
- Blank: claim a globally unique public username in Profile, separate from the display name. Each username has its own page slugs.
- Fixes: invitations to people without an account are sent again; a new or switched sign-in no longer looks signed out while session storage catches up, and signing out ends it; share recipients and link visitors no longer receive text deleted from a page's history; one page that cannot sync no longer blocks the others, while an account switch or a lost connection still stops the pass.

Deploy notes: apply database migrations `20261210000000_blank_page_links` and `20261211000000_blank_page_doc_read_guard` before deploying the Worker. Until the Worker is deployed, the previous one cannot read documents of pages shared with the signed-in account; that sync fails, keeps local drafts and retries.

The Worker adds the `DeviceSessions` Durable Object (wrangler migration `v3`) and keeps sign-in sessions only there, so a new or switched sign-in is visible to the next request. Sessions expire 90 days after their last use. On its first request after the deploy, each device copies in the sessions KV lists for it. KV `list()` can lag, so a sign-in made just before the deploy may be missed; that person is signed out and signs in again. Sessions created after the deploy are not written to KV: rolling back to the previous Worker signs out everyone who signed in since, and rolling forward again signs out anyone who signed in during the rollback.

## v0.1.0

| Component          | Version                          |
| ------------------ | -------------------------------- |
| Apps               | 0.1.0                            |
| API Worker         | 0.1.0                            |
| Sync protocol      | 2 (oldest supported: 1)          |
| Database migration | `20261209000000_blank_page_crdt` |
| Local data         | Blank 1, Repeat 3, Journey 3     |

First versioned release.

- Versioning: apps send their version and sync protocol with every API request. The API reports its Worker version, protocol range, and the latest client version, and rejects sync from clients it no longer supports with an "Update required" status that keeps local edits. Each app's IndexedDB upgrades are an ordered list of steps. Releases are tagged and documented here.
- Blank: share pages by email with view or edit access, including people who do not have an account yet (#38, #42, #43).
- Blank: concurrent edits to the same page merge through Yjs CRDT documents (#45).
- Blank: Share and Export moved into the toolbar; simpler PDF export with a Formatted/Markdown choice; Share modal fits narrow screens; thin overlay scrollbar for the page sidebar (#37, #39, #40, #44).

Deploy notes: apply database migrations `20261203000000_blank_page_shares` through `20261209000000_blank_page_crdt` before the Worker. Deploy the Worker before the apps, because it allows the new version request headers.

## v0.0.1

| Component          | Version                           |
| ------------------ | --------------------------------- |
| Apps               | 0.0.1                             |
| API Worker         | 0.0.1 (does not report a version) |
| Sync protocol      | 1 (clients send no version)       |
| Database migration | `20261117000000_blank_page_sync`  |
| Local data         | Blank 1, Repeat 3, Journey 3      |

Production before versioning, deployed from `52d6675` on 2026-12-03. It has no tag.

- Blank, Repeat, and Journey with shared email, GitHub, and Microsoft sign-in.
- Blank page sync with server revisions; Repeat and Journey sync.
- Profile settings for display name and sign-in methods; Blank data export and PDF export.
