# Shared-page live editing and editor data model

Owners and collaborators with edit access can edit the same shared Blank page at once. Viewers receive updates but cannot edit or publish a cursor. Local editing and drafts remain usable without the network; live transport is an enhancement, not a prerequisite for opening or saving a page.

## System design and source of truth

```mermaid
flowchart LR
  subgraph local[One browser profile / IndexedDB]
    input[Editor input and Markdown text + selection]
    app[Blank in-memory page state]
    idb[(IndexedDB page records)]
    tx[Read-modify-write transaction]
    input --> app
    app -->|persist first| tx
    tx <--> idb
    idb -->|hydrate / reload| app
  end

  subgraph server[Authenticated server path]
    api[Page and document API]
    validate[Authorization and CRDT validation]
    db[(Stored page state and document log)]
    api --> validate --> db
  end

  app -->|background sync; retry offline drafts| api
  api -->|accepted document updates| app
  db -->|pull missing updates| api

  subgraph live[Optional page-scoped live room]
    room[Worker Durable Object room]
  end
  api -.->|best-effort relay after storage| room
  room -.->|stored updates and presence| app
  input -.->|relative cursor presence| room
```

**IndexedDB is the durable local source of truth.** The editor renders from the local session, persists edits before remote synchronization, and keeps unsent drafts when network requests fail. The server stores accepted shared-page updates and supplies remote changes during sync. A live room only relays server-accepted updates and ephemeral presence; clients fall back to the authenticated document API when a room is absent, a notice is missed, or a connection drops.

### Same-profile tabs and safe local writes

Tabs in one browser profile share an IndexedDB database but have independent in-memory snapshots and persistence queues. A `BroadcastChannel` message is only a change notice; it is not a lock or merge algorithm. Each save therefore uses a read-write IndexedDB transaction to inspect the latest stored page records before applying the tab's session:

- If both page records have CRDT state, the transaction applies the incoming Yjs update to the stored document and saves the merged state. The lower server sequence is retained as the retry point, so an unsent update is not accidentally marked as server-accepted.
- If two different tab writers have divergent unsynced text-only snapshots, the transaction preserves the prior branch as a new dirty local conflict copy before saving the incoming branch. Each save also supplies the calling tab's immediately preceding page snapshot: if the stored record still matches that base, a new tab instance is simply continuing the stored draft; if it has diverged, both drafts are retained. A random per-tab `writerId` distinguishes later writes from the same tab, preventing each keystroke from becoming another conflict copy. It is local storage metadata, **not** a Yjs client ID or an authorization identity.
- A stale session cannot prune a page created by another tab merely because that page is missing from its snapshot. Actual page removals are passed explicitly to storage.

This is a local durability safeguard, not a replacement for server synchronization. Edits to CRDT pages converge in the document; legacy text-only conflicts may appear as separate local drafts to avoid silently dropping either branch. Separate devices and incognito/private contexts have separate IndexedDB databases and converge through the authenticated server sync after connectivity returns.

### Server and live transport

The browser does not submit document text over the live socket. The authenticated document route validates authorization and the CRDT update, then stores it. Only after storage succeeds may the Worker relay that accepted update to the page room. Clients apply updates in sequence and pull through the document route if a notice is missed, out of order, or cannot safely be applied.

Editable collaborators send Yjs relative cursor positions, not document text. Peers resolve those positions against their own document and render a colored caret/selection; the collaborator's name appears on hover. Names come from the server-side profile, are length-limited, and email-shaped values are reduced to their local part. Peer messages omit account IDs, email addresses, and page content. Viewers do not publish cursors. The room periodically rechecks access; sharing changes close sockets so clients reconnect and receive their current grant.

The Worker room binding is optional. This change does not provision or deploy a Durable Object binding or production migration, and does not enable public Supabase Realtime. Without the binding, shared pages continue using their existing authorized storage and sync paths.

## Markdown AST and editing model

The editor's source is a Markdown string plus numeric selection offsets—not the AST and not Yjs operations. `packages/editor/src/Editor.svelte` receives the string, calls `buildDocument`, renders the resulting blocks/lines, and emits updated text and selection to the Blank route. The route updates the page model and persists it locally. The parser derives a fresh AST/line view from the current string after an edit; source ranges are meaningful only for that text snapshot.

| Representation                       | Role                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Markdown `content` / `title` strings | Editable page data and local text snapshot                                                                      |
| Numeric selection offsets            | Current browser selection, saved with the page                                                                  |
| Markdown AST and line model          | Derived read model for rendering, formatting, line metadata, and source ranges                                  |
| Yjs `Y.Text` state                   | Optional collaboration/sync representation stored with a page; local text is diffed into it during capture/sync |
| IndexedDB page record                | Durable local record containing editable text, selection, sync metadata, and optional CRDT state                |

The parser normalizes line endings and builds source-ranged nodes for paragraphs, headings, lists, code blocks, and inline formatting. Rendering and selection helpers use those ranges, but edits still change the Markdown string; the parser then produces a new AST. Do not treat old AST ranges as stable positions after a text change.

For CRDT-enabled pages, `captureCrdtEdits` translates a local string/title snapshot into Yjs text updates, and document synchronization merges those updates with the server log. This is currently a sync-time adapter, not a per-keystroke Yjs editor. Numeric selections remain the persisted representation; relative Yjs positions are used temporarily to keep a selection anchored while applying a concurrent merge. Making the AST or Yjs document the editor's primary mutation model would require a separate, explicit redesign of input, undo, IME, and selection behavior.

## Verification

- `apps/api/tests/page-live.test.ts` covers handshake authorization, page-room isolation, cursor privacy/rate limiting, authorization expiry, share revocation, and validated-update delivery.
- `apps/ez-blank/tests/live-room.test.ts` covers the browser transport protocol, cursor coalescing, reconnect, and terminal page removal.
- `apps/ez-blank/tests/live-collab.test.ts` covers multi-client CRDT merge, missed/out-of-order delivery, and relative cursor positions.
- `apps/ez-blank/tests/storage.test.ts` covers IndexedDB-state merge behavior for same-profile CRDT and text-only writes, stale session pages, and explicit removals.
- `apps/ez-blank/e2e/crdt.spec.ts` covers offline same-profile tabs against shared IndexedDB with network and BroadcastChannel unavailable, and two independent browser contexts exchanging live edits and named cursors.
