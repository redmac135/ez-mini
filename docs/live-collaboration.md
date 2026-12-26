# Shared-page live editing and editor data model

Owners and collaborators with edit access can edit the same shared Blank page at once. Viewers learn when the page changed and pull it, but cannot edit or publish a cursor. Local editing and drafts remain usable without the network; live transport is an enhancement, not a prerequisite for opening or saving a page.

## System design and source of truth

```mermaid
flowchart LR
  subgraph local[One browser profile]
    input[Editor text + selection] -->|diff into| doc[(Y.Doc per page, per tab)]
    doc -->|append update| idb[(IndexedDB update log)]
    doc <-.->|BroadcastChannel| other[Other tabs]
  end

  subgraph server[Authenticated server path]
    api[Document API]
    validate[Authorization and CRDT validation]
    db[(Page document log)]
    api --> validate --> db
  end

  idb -->|sync: send own updates, fetch missing ones| api
  api -->|stored updates| idb

  subgraph live[Page live room]
    room[Worker Durable Object]
  end
  api -.->|relay after storage| room
  room -.->|stored updates and carets| doc
  doc -.->|relative caret positions| room
```

**IndexedDB is the durable local source of truth.** Every edit is a Yjs update appended to the page's log on the device before anything reaches the network; tabs of one browser merge each other's updates live through `BroadcastChannel` and the log. The server stores accepted updates and is the authority on who may read or write a page. A live room only relays server-accepted updates and ephemeral carets; clients fetch through the authenticated document API when a room is absent, an update is missed or arrives out of order, or a connection drops. How tabs, devices and accounts converge is in [local-first-sync.md](local-first-sync.md).

Separate devices and private windows have separate IndexedDB databases and converge through the server.

### Server and live transport

The authenticated document route validates authorization and the CRDT update, then stores it; that is the only way an edit is stored. Only after storage succeeds may the Worker relay that accepted update to the page room. Clients apply updates in sequence and pull through the document route if a notice is missed, out of order, or cannot safely be applied. View-only sockets receive only a `notice` with the new sequence number, never update bytes, and pull the update through the document route, which checks their access; editors and owners receive the update itself. An account holds at most 5 sockets per room: a sixth connection closes the oldest with close code 4429.

### Drafts: seeing text as it is typed

Stored updates are sent in batches (within 150 ms of the last keystroke, and at least every 600 ms while typing) and each takes a round trip through the Worker and the database, so on their own they make a collaborator's typing arrive in jumps (issue #72). So an editor's tab also sends each edit through the room as a **draft** the moment it is made: keystrokes within 16 ms go out together, and only while someone else is in the room.

- The room checks that a draft is a Yjs update of plain text inserts and deletions in the page's `content` or `title` (no formatting, maps or embedded types), at most about 12 KiB, and from an editor or the owner, and limits each socket to a burst of 60 and 40 a second. A draft that fails the check closes the socket; one over the rate is dropped.
- It relays drafts only to other editors and the owner. View-only sockets never get document bytes.
- A receiving tab merges a draft into its document at once, so the text appears as it is typed, and never stores it. The stored update arrives afterwards through the room or a pull; merging it again changes nothing, and that copy is what goes into IndexedDB.
- A paste or any edit over the size limit, and an edit while the room is not joined, waits for the stored update.
- If the sender's edit is never stored (for example its access was removed first), a receiving tab holds that text only in memory: it is gone on reload, and an edit made right on top of it can wait for it. Taking access away also closes the sender's socket, so this window is short.

Editable collaborators send Yjs relative cursor positions, not document text. A caret goes out after the draft it may point into. Peers resolve those positions against their own document and render a colored caret/selection; the collaborator's name appears on hover. Names come from the server-side profile, are length-limited, and email-shaped values are reduced to their local part. Peer messages omit account IDs, email addresses, and page content. Viewers do not publish cursors. The room periodically rechecks access; sharing changes close sockets so clients reconnect and receive their current grant.

Rooms run in the `PageLiveRoom` Durable Object, bound as `PAGE_LIVE` in `apps/api/wrangler.toml` (production and development) with the `v2` SQLite-class migration. Public Supabase Realtime is not used. If the binding is absent, shared pages continue using their existing authorized storage and sync paths.

### People who came by link

Someone editing through a public or unlisted edit link joins the same room as a guest, at `/v1/links/:pageId/live`, with or without an account. The Worker checks the link in the database (`blank.get_page_access`), as it does for the link document route. An unlisted link's key travels as a WebSocket subprotocol (`key.<key>`, beside `blank-link`), because a browser cannot set headers on a WebSocket and a URL can end up in a log.

- Guests see where everyone's caret is and the text as it is typed. An unlisted link names nobody, so a guest sees **Page owner** and **Collaborator** instead of names, and no account id.
- Others see a guest under the fruit name their edits carry, such as **Anonymous Mango**, also when the guest is signed in.
- Guests take at most 20 of a room's 50 seats, so a public page always has room for its owner. A view-only link has no seat: its page updates on the usual sync.
- Changing the public level or the page's address, or changing or revoking an unlisted link, closes the guests' sockets, and each reconnects only if its link still lets it edit.

## Markdown AST and editing model

The editor's source is a Markdown string plus numeric selection offsets. `packages/editor/src/Editor.svelte` receives the string, calls `buildDocument`, renders the resulting blocks and lines, and reports the new text and selection after each input. Blank applies that report to the page's Yjs document as one edit: the difference from the text the editor was last given (`lib/blank/doc.ts`), rebased first when text from elsewhere arrived in between. The document, not the string, is what is stored and synced; the string the editor shows is read back from it.

| Representation              | Role                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| Yjs document                | The page: `content` text and an optional custom `title`                   |
| IndexedDB update log        | Durable local copy of the document, shared by tabs                        |
| Markdown string + selection | What the editor shows and reports                                         |
| Markdown AST and line model | Derived from the string for rendering, formatting and source ranges       |
| Yjs relative positions      | Carets shared with other tabs and collaborators; selections kept in place |

The parser normalizes line endings and builds source-ranged nodes for paragraphs, headings, lists, code blocks, and inline formatting. Do not treat old AST ranges as stable positions after a text change. Undo is the editor's own and is cleared when text from elsewhere arrives, so undo never removes someone else's text. Making Yjs operations the editor's own mutation model, with collaborative undo, would be a separate redesign of input, IME and selection handling.

## Verification

- `apps/api/tests/page-live.test.ts` covers handshake authorization, page-room isolation, cursor privacy and rate limiting, authorization expiry, share revocation, page deletion, validated-update delivery, and drafts: relayed to editors only, checked for shape and size, and rate limited.
- `apps/api/tests/link-guest-runtime.test.ts` runs an owner and a guest through the real room, in workerd: subprotocol, cursor, photo and revoking.
- `apps/ez-blank/e2e/link-guests.spec.ts` covers an owner and a friend with only the link, each on a phone: photos and carets both ways.
- `apps/ez-blank/tests/live-room.test.ts` covers the browser transport protocol, cursor coalescing, drafts (merged, sent only with someone in the room, never from or to view-only sockets, large edits left to the stored update), reconnect, and terminal page removal.
- `apps/ez-blank/tests/blank-core.test.ts` covers live updates stored once by many tabs and gaps fetched in order.
- `apps/ez-blank/e2e/collaboration.spec.ts` covers two people editing a shared page live in separate browser contexts with named carets, and tabs of one browser merging and showing each other's carets.
