# Local-first editing across tabs, accounts and devices

What the person typed is never replaced by another tab, an older copy, or the server. This page says where the source of truth is at each step, how tabs, devices and accounts converge, and what it cannot promise. The code is in `apps/ez-blank/src/lib/blank/`.

## Where the truth lives

```mermaid
flowchart LR
  subgraph browser[One browser profile]
    subgraph tab1[Tab 1]
      ed1[Editor] --> doc1[(Y.Doc per page)]
    end
    subgraph tab2[Tab 2]
      ed2[Editor] --> doc2[(Y.Doc per page)]
    end
    doc1 -->|append update| idb[(IndexedDB: page records + update log)]
    doc2 -->|append update| idb
    doc1 <-.->|BroadcastChannel: updates and carets| doc2
    idb -.->|read again when shown| doc1
  end
  idb <-->|sync, one lock per account| api[API: page document log]
  api -.->|live room: stored updates and carets| doc1
  api -.->|live room| doc2
```

- **A page is a Yjs document.** Its text is the document's `content` text; a custom title is its `title` text. Nothing stores or sends a page's whole text: the editor's change is diffed into the document as one edit (`doc.ts`), and the document is what is saved and synced.
- **IndexedDB is the durable source of truth on a device** (`local-store.ts`). Each page is a record plus an append-only log of Yjs updates. A tab only ever **adds** an update; it never writes a whole page back, so two tabs saving at once cannot overwrite each other. The document is whatever the log merges to, in any order.
- **A tab is a collaborator** (`workspace.ts`). It holds one document per page and applies the person's edit to it at once, appends that update to the log, and then announces it on the tab bus (`tab-bus.ts`). Other tabs merge it in. A tab that missed messages (frozen, asleep, no `BroadcastChannel`) reads what was added to the log since it last read it when it is shown, focused or comes online; merging is idempotent, so reading twice is harmless.
- **The server is the durable copy across devices and decides access.** It stores accepted updates in each page's log. Sync sends what this device made and fetches what the server has; it never chooses between two texts.
- **Signed-out pages** use the same store under the `anonymous` scope and never reach the server, except pages opened through a public URL.

Every change that reads before it writes does both in one IndexedDB transaction. An update is stored only while its page record exists and is neither deleted nor view-only, so a stale tab's late save of a deleted or revoked page is dropped, and the page goes away in that tab too, instead of coming back.

## Tabs and carets

Every tab shows the other tabs' carets on the same page, each with a name of its own (`Tab Maple`, `Tab Otter`, …), through `BroadcastChannel`, with or without a connection (`tab-cursors.ts`). Carets are Yjs relative positions, never text, so each tab resolves them against its own document. When the page's live room is joined its people are shown too; a tab announces which room entry is itself so it is not shown twice.

The editor still works on text plus a selection. A change is applied as the difference from the text the editor was last given; if text from another tab or person arrived in between, the change is rebased onto it first, so a late keystroke never takes back someone else's edit.

## Start-up

The first render waits for nothing. The start of the last page this browser showed for the account is in the first paint, before the app's code has run: a script in `app.html` writes it from a picture kept in `localStorage` (`snapshot.ts`). The editor then takes its place at once, from the same picture, while IndexedDB opens and the account is checked in the background. Text typed before IndexedDB answers is applied to that page once it does, rebased onto what was stored. A first visit shows a new empty page that is stored only when someone types in it; when the device syncs and pages arrive, that untouched page gives way to the newest one.

If the browser offers no IndexedDB, pages live in memory and a warning says they are lost when the tab closes. If IndexedDB exists but cannot be read, the saved pages are still there: nothing is presented as a new, empty set, editing is off, an alert says so, and the tab tries again when it is shown or the account loads. A public URL still opens read-only in that state.

While a public page of the account is open, the tab shows that page's address, so a reload starts at it. The browser remembers which page each of the account's own addresses names (`snapshot.ts`), and such an address opens the page from the device like any other, without asking the server, also offline. Any other address is resolved on the server. A link that turns out to lead to a page the account has, its own or shared with it, never replaces that page's record, and the tab then treats it as an ordinary page.

## Syncing an account (`sync.ts`)

A full pass holds the account's [Web Lock](https://developer.mozilla.org/docs/Web/API/Web_Locks_API), shared by every tab of the browser, from reading the server's lists to applying them. Passes in different tabs therefore run one after another, and a revoke and a later re-grant are applied in the order the server gave them. A pass:

1. Sends the deletes of owned pages.
2. Sends every page's unsent edits. A page this device created is created on the server by its first push (`create: true`).
3. Reads the account's own pages that changed since its cursor (`GET /pages/feed`, no text) and fetches new updates for those whose log moved. A page deleted elsewhere is removed here, with any edits it had not sent: deleting wins.
4. Reads the pages shared with the account (`GET /pages/shared`, no text). That list is the whole truth. A cached shared page missing from it was revoked or deleted and is removed from the device, with any edits it had not sent. A new or re-granted page is fetched from the start of its log. Losing edit access drops the edits the server can no longer take and loads the page again, so the view-only copy shows exactly the server's text.
5. Syncs pages opened through public URLs through their link.

Steps 3 and 4 list every page at once, by the title the server keeps for it, newest first. A page whose text has not arrived yet shows as loading, read-only, until it does. The text then comes in batches (`POST /pages/docs`, up to 25 pages a request, three requests at a time): each page's answer is one Yjs update with everything the device lacks, the stored snapshot and log merged on the server. A device that already holds part of a page sends its state vector, so a snapshot the server compacted past the device's position comes back as just the missing part. One answer holds at most about 4 MiB of document bytes; the server defers the rest and the device asks again. The page the person has open is fetched first and on its own, and a page opened partway through a long catch-up jumps every batch still waiting.

Sending one page's edits and fetching one page take only that page's lock, so the open page never waits for a whole pass: a burst of typing is sent within 600 ms. Every step is safe to repeat: updates are idempotent, the log position only moves forward, and a pushed edit is marked sent only after the server stored it. A single push carries at most about 3 MiB; longer runs of offline edits go in several.

Offline, nothing is sent and everything keeps working on the device, including other tabs merging live. A revoked page stays readable on a device until it syncs; that is accepted. Changing who has access is not queued offline: sharing calls the API directly and needs a connection.

Passes run at start-up, every 30 seconds for the account on screen and every 2 minutes for other signed-in accounts (skipped when another tab just ran one), and when the device comes online, a tab is shown, a live room reports a change of access, or `Ctrl+S` (`Cmd+S`, or `Ctrl+Shift+S`) asks.

## Live editing

While online and signed in, the open page joins its live room ([live-collaboration.md](live-collaboration.md)). Updates the server stored arrive through it and are merged at once; one tab stores each in IndexedDB, only when it is the next entry of the page's log, and anything out of order is fetched through the document route instead.

## Accounts

- **Account requests name their account.** Requests carry `x-ez-session`, the session of the account the tab shows. The API acts as that session if it belongs to the device (the same check the cookie gets), so a tab and a background sync act as their own account even though the active-session cookie is shared by every tab. Routes that change the account itself ignore the header.
- **Signing out saves first.** The pages that never reached the account are synced. If that works there is no question. If it cannot (offline, or the server refused), the person is asked: signing out removes the account's pages from the device, so unsynced changes would be lost. Cancel keeps everything. Signing out is never delayed by this when nothing is unsynced.
- **Signing out offline** removes the account from the device at once and ends its session on the server when the connection returns (a queue in this browser's storage). Until then the session cookie still exists on the device. It still asks first when work is unsynced.
- **Switching accounts never asks and works offline** for accounts this device already knows (their summaries, never tokens, are kept in this browser's storage). The server is told when the connection returns, before it is asked who is active.
- **The newest account choice wins.** A switch or sign-out queued offline is not sent once the person has made a newer choice: a sign-in, switch or sign-out of the same session made online in Blank replaces it. While a queued switch still cannot be sent, the tab keeps the account the person chose here instead of whichever account the server reports. A sign-in or switch made in another ez app (ez-journey, ez-repeat) replaces Blank's queued switch only on evidence: the shared sign-in broadcast names the app that sent it (`app`) and when the sign-in or switch succeeded (`chosenAt`, device clock), and the queue records when the switch was queued (`switchQueuedAt`). The queued switch is dropped only when the message comes from a different app and is later than the queued switch; this needs no network, and offline the tab follows the server once the connection returns. Messages from Blank's own tabs, from older app builds that send no app name or time, or from before the switch was queued leave it queued. Queued sign-outs are never dropped by another app's message.
- **Limit: Blank opening after another app's sign-in.** There is no message to read at startup, and no record of when the other app's choice was made, so a Blank tab that opens after a sign-in elsewhere still sends its older queued switch and moves the shared active session back. This happens only when a switch was queued offline and could not be sent before the other app's sign-in.
- **Accounts that are signed in but not shown keep syncing** in the background, as themselves, every two minutes and whenever the connection returns. While one cannot (offline, or the server cannot be reached) a warning says which account has changes that are not saved to it yet, that nothing is being sent, and that they sync automatically later.
- Signing an account out removes its pages, updates and settings from the device in one transaction and tells the other tabs; its sync stops in every tab. A tab's late save for that account finds no page record and stores nothing.

## When it says nothing is being saved

The app warns only when it is true:

- Signed out shows no standing warning. Private pages stay in this browser while storage works, and the other cases below still warn; pages opened through a public or unlisted link can reach the server.
- This device could not write to its own storage (the last save failed): the latest changes exist only in the tab. A retry button saves again.
- The browser offers no IndexedDB at all: what is written is lost when the tab closes.
- Saved pages are still being read, and text has been typed: it is in memory until that finishes.
- A signed-in account that is not shown has unsynced changes and cannot reach the server.
- Signing out would lose changes that could not be saved first.

## Older versions of the app

Blank 4 stores pages in a new IndexedDB database (`blank-pages`) and never changes or deletes the database of earlier versions (`blank`). On its first start on a device, Blank 4 reads that database once and brings its live pages across as unsent local pages (`legacy-import.ts`); a done flag in `blank-pages` stops later starts from importing again, and a failed read retries at the next start. A page the server already holds as a document keeps its id and document, plus text typed after its last sync. Any other page is stored under a new id, because the server refuses updates to a page it holds only as text; the old server row stays unread. A page the server held as a document but this device never opened can therefore appear twice, once fetched and once imported. Deleted, shared, linked and empty records are not imported. An older tab that is still open keeps working on its own database and cannot overwrite anything Blank 4 stores, but edits it makes after the import are not imported. The API refuses sync from Blank before protocol 4 with `426 client_unsupported` (`docs/versioning.md`); such a tab shows **Update required** and keeps its edits on the device until it is reloaded.

## How a new service worker brings open tabs forward

When a new worker activates and finds an older version's cache, it looks at every open window. It never reloads a tab someone may be using.

- **A visible tab is left alone.** A tab of this version shows "A newer version of the app is available." with a Reload button, and Reload first saves what the tab holds and refuses if the device refused a save. A tab of the deployed version has only its toast.
- **A hidden tab is reloaded** once it has stayed hidden for 2.5 seconds, its page has said nothing it holds is unsaved, and it is still hidden. The worker asks in two steps. A page of this version acknowledges at once (within 1.5 seconds, `ANSWER_WAIT_MS`), finishes the saves it still has running, and then gives its final answer; the worker waits up to 30 seconds (`FINAL_ANSWER_WAIT_MS`) for it and reloads only on a final "ready". A page that acknowledged and then says it is not ready, or gives no final answer in that time, is not reloaded. A deployed older page cannot acknowledge or answer; its silence is taken to mean nothing is pending, so it is reloaded after the quiet period without any confirmation. A hidden tab receives no typing, and the page writes each change to IndexedDB as it is made, so a slow save is waited for rather than cut off.
- **A tab of this version that was visible when the update arrived keeps its notice until Reload is clicked.** It never reloads itself, however long it is later hidden.
- **A first visit is not an update.** With no older cache, nothing is announced and nothing is reloaded.
- **The pass never delays a page load.** It runs after activation, not inside it. If the worker is stopped first, no tab is reloaded.

Checked in Chromium with the real worker, real handshake and real navigation, on production builds (visibility of a window was substituted, see below):

| Situation                                                                                               | Result                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two hidden tabs and one visible tab running the deployed build, one hidden tab holding an unsynced edit | The two hidden tabs reloaded onto the new build; the visible tab stayed on the old one; the unsynced edit was still stored, still unsynced, and shown                                         |
| A page opened while the pass was running                                                                | Loaded in about 1.2 seconds                                                                                                                                                                   |
| The device cannot reach the server when the new build is deployed                                       | The worker's update check fails and the tab stays on its old build, unsynced edit intact. After reconnecting and checking again it reloaded and kept the edit                                 |
| The network drops after the new worker took over                                                        | The hidden tab reloaded offline from the device's copy of the app and showed its unsynced edit; the visible tab was left alone                                                                |
| Tabs of this version, then a newer build                                                                | The visible tab showed the notice and stayed; the saved hidden tab reloaded; a hidden tab whose device refused its save was **not** reloaded and still showed the text that exists only in it |
| First visit                                                                                             | No reload and no notice                                                                                                                                                                       |

What this does not do, and what was not checked:

- **A tab that cannot reach the new worker file stays old.** That includes an offline tab and a tab the browser has frozen or discarded. How soon a browser checks for a new worker file for a tab that is simply left open (the specification allows about a day) was not measured.
- **A tab that is visible when the worker looks is never reloaded later, by the worker or by itself.** A tab of this version stays on its version until Reload is clicked; a deployed older tab stays on the old version until it is reloaded or closed.
- **A deployed older page whose last device write failed** holds text only in memory and cannot say so, so if it is hidden it would be reloaded and that text lost (read from the code, not run). The deployed page shows its own alert in that case.
- **Real tab visibility was not exercised.** The machine had no display, and headless Chromium reports every tab as visible, so the harness made the worker see a window as hidden by a flag in its address. The worker's decision, the handshake, the navigation, offline behaviour and data preservation are real; whether a browser reports a background tab as `hidden` to the worker is the platform's documented behaviour and needs one check in a headed browser before release.
- **The minimum is a separate decision.** Nothing here raises one.

## Limits and design choices

- **Anonymous and private data is local to its browser context.** Another browser, a private window and a second profile never see it, and it never reaches the server. Signing in offers to move signed-out pages into the account, from where they sync.
- **Deleting wins, and revoking wins.** Edits that had not reached the server are removed with the page. Revoked pages stay readable on a device that has not synced since.
- **Web Locks.** Without them (very old browsers) only one tab's passes are ordered; every step is still safe to repeat, and a revoked page that a concurrent pass brought back is removed again by the next pass.
- **The editor reports text, a selection and the span it changed.** The page document takes that span as one edit, so a keystroke on a long page touches only that span; text from elsewhere is still compared as a whole. Undo is the editor's own and is cleared when text from elsewhere arrives.

## Where it is tested

- `apps/ez-blank/tests/blank-core.test.ts`: batch reads (titles first, the open page first, state-vector diffs after a compaction, deferred pages, and a timed 100-page sign-in), fifteen tabs typing into one page at once, a tab that missed messages, a stale tab after a delete, offline creation and merging across devices, deletes winning, view-only, editors with owners, revoke and re-grant (including two tabs syncing at once, which fails without the account lock), losing edit access, live updates stored once and gaps fetched in order, moving signed-out pages into an account, and public edit links.
- `apps/ez-blank/e2e/collaboration.spec.ts` (real Chromium and IndexedDB): tabs typing together with each other's carets, a tab that missed every notice, a deleted page that a stale tab cannot bring back, signed-out pages, a cold start offline, two devices merging offline edits, two people editing live with named carets, revoke and re-grant, an account that is not on screen, and signing out online and offline.
- `apps/ez-blank/e2e/startup.spec.ts`: the editor while IndexedDB is slow or failing.
- `packages/account/tests/account-controller.test.ts` (sign-out hook, offline switch and sign-out, queue on reconnect)
- `apps/api/tests/session-header.test.ts`, `apps/api/tests/versioning.test.ts`, `packages/version/tests/version.test.ts`
- `apps/ez-blank/tests/update-windows.test.ts` and `apps/ez-blank/e2e/app-update.spec.ts`
