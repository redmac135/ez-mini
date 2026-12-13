# Local-first editing across tabs, accounts and devices

What the person typed is never replaced by another tab, an older copy, the server, or a sign-out they did not confirm. This page says how that is kept, where the source of truth is at each step, and what it cannot promise.

## Where the truth lives

```mermaid
flowchart LR
  subgraph tab1[Tab 1]
    ed1[Editor text] --> doc1[(Page document, client ID of tab 1)]
  end
  subgraph tab2[Tab 2]
    ed2[Editor text] --> doc2[(Page document, client ID of tab 2)]
  end
  doc1 -->|merge write| idb[(IndexedDB page record: document state + server marks)]
  doc2 -->|merge write| idb
  idb -.->|notice, and a read when a tab is shown again| doc1
  idb -.-> doc2
  idb <-->|sync pass, as the account the tab shows| api[API: page document log]
  api -.->|live room: validated updates and cursors| doc1
```

- **IndexedDB is the durable source of truth on a device.** An edit is in a tab's document first, then in IndexedDB; the network is never in that path.
- **A tab's document is its working copy.** The editor still works on the page's Markdown text, which stays primary: on each save the tab diffs the text into the page's document (`TabDocs.capture`), and saves that come quickly together are folded into one. The text is not derived from the document, and the AST is parsed from the text.
- **The server is the durable copy across devices.** It stores accepted document updates; a device sends what the server lacks and merges what it has.
- Anonymous pages have the same documents and no server. They live only in the browser context that made them.

## A tab is a collaborator

Each tab keeps one document per page it has opened, and writes it under its own client ID for as long as the tab lives. Two tabs of one browser therefore merge the way two people do: neither can take back the other's text, and a late or stale read cannot undo what was typed (`apps/ez-blank/src/lib/editor/collab/tab-docs.ts`).

- A client ID is never used for two different changes. The tab's document is only ever merged into, never replaced by a stored copy.
- Other tabs show each tab's caret with a name of its own (`Tab Maple`, `Tab Otter`, …) through `BroadcastChannel`, on every page of the same account, with or without a connection. Carets carry positions in the document, never text. When the page's live room is joined its peers are shown too; the room lists a tab of this browser as the account, so a tab announces which room entry is itself and the room's duplicate of it is dropped.
- A page becomes a document **before** its first change, from the text it has then. Every tab that starts editing the same text builds byte-identical bytes, so they share one base and the text is not added twice. The base's name is the document's `lineage`.

## Writes merge, never replace

`mergeConcurrentPageRecord` (`persistence/storage.ts`) decides what a save does to the stored page, inside one IndexedDB read-write transaction:

| Stored page | Saved page                                                      | Result                                                                                     |
| ----------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| document    | document, same lineage                                          | the documents merge; nothing either tab typed is lost                                      |
| document    | document, different lineage                                     | the stored page stays; the saved text becomes a conflict copy (a new page)                 |
| document    | plain text                                                      | the document stays; the stale tab's text is ignored                                        |
| document    | plain text, from a sync pass that adopted the server's document | the server's text replaces it, unless another tab typed meanwhile, which is kept as a copy |
| plain text  | anything                                                        | the saved page                                                                             |

Around that:

- **Saves are coalesced.** Each snapshot carries all earlier edits, so only the newest waiting one is written (`persistence/save-queue.ts`). A save that is running always finishes before anything after it, including deleting an account's data.
- **Tabs catch up.** A notice after each save is a hint. A tab also reads every stored page back when it is shown again (focus, becoming visible, `pageshow`, coming online) and merges it, so a tab that was asleep or missed notices cannot later overwrite what it never saw.
- **Seeding, adopting the server's document, or moving the server marks** posts a notice too, not only a change of text.
- **A sibling tab takes up an adopted document.** A tab still on the old document that reads the stored page on a different base takes the stored document and keeps typing on it, so its later keystrokes merge. Text that is not on the device yet is kept once, as a conflict copy; text the tab wrote or read from the device is already kept, by the stored page or by the save that met the new document, so a tab that never typed in the page makes no copy.
- When another tab deletes the page being typed in, the page shown instead does not take the caret, and a toast says why, so keystrokes never land in a page the person was not looking at.

## Syncing a page with the server

| Page                                     | What a sync pass does                                                                                                                                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Created on this device                   | The server row is made **empty**, seeded, and the document's changes are pushed. The server's document and this one then share a base. Uploading the text first would seed the server from that text, a base this document does not share. |
| Known to the server as text, edited here | The text goes through the usual text sync, which seeds the server's document; that document replaces this one (`adoptions` in the result). Text another tab added to the old document meanwhile is saved as a copy.                        |
| Already a server document                | The document's missing changes are pushed and the server's are merged.                                                                                                                                                                     |
| Server without document routes           | Whole-text sync, as before. A page that cannot be seeded falls back to this.                                                                                                                                                               |

A single document update may not exceed 256 KiB. Edits since the last sync are sent as one update, so a very long stretch of offline typing can exceed it; the page then stays unsent and every local edit stays safe.

## Accounts

- **Account requests name their account.** Requests carry `x-ez-session`, the session of the account the tab shows. The API acts as that session if it belongs to the device (the same check the cookie gets), so a tab and a background sync act as their own account even though the active-session cookie is shared by every tab. Routes that change the account itself ignore the header.
- **Signing out saves first.** The pages that never reached the account are synced. If that works there is no question. If it cannot (offline, or the server refused), the person is asked: signing out removes the account's pages from the device, so unsynced changes would be lost. Cancel keeps everything. Signing out is never delayed by this when nothing is unsynced.
- **Signing out offline** removes the account from the device at once and ends its session on the server when the connection returns (a queue in this browser's storage). Until then the session cookie still exists on the device. It still asks first when work is unsynced.
- **Switching accounts never asks and works offline** for accounts this device already knows (their summaries, never tokens, are kept in this browser's storage). The server is told when the connection returns, before it is asked who is active.
- **The newest account choice wins.** A switch or sign-out queued offline is not sent once the person has made a newer choice: a sign-in, switch or sign-out of the same session made online in Blank replaces it. While a queued switch still cannot be sent, the tab keeps the account the person chose here instead of whichever account the server reports. A sign-in or switch made in another ez app (ez-journey, ez-repeat) replaces Blank's queued switch only on evidence: the shared sign-in broadcast names the app that sent it (`app`) and when the sign-in or switch succeeded (`chosenAt`, device clock), and the queue records when the switch was queued (`switchQueuedAt`). The queued switch is dropped only when the message comes from a different app and is later than the queued switch; this needs no network, and offline the tab follows the server once the connection returns. Messages from Blank's own tabs, from older app builds that send no app name or time, or from before the switch was queued leave it queued. Queued sign-outs are never dropped by another app's message.
- **Limit: Blank opening after another app's sign-in.** There is no message to read at startup, and no record of when the other app's choice was made, so a Blank tab that opens after a sign-in elsewhere still sends its older queued switch and moves the shared active session back. This happens only when a switch was queued offline and could not be sent before the other app's sign-in.
- **Accounts that are signed in but not shown keep syncing** in the background from what the device stored, as themselves. A tab runs one sync pass at a time, whichever account it is for, so a background pass and the shown account's pass wait for each other instead of failing. While one cannot (offline, or the server cannot be reached) a warning says which account has changes that are not saved to it yet, that nothing is being sent, and that they sync automatically later.
- Deleting an account's data waits for saves in flight and drops those waiting, so a signed-out account is not written back. A background sync of an account that is not shown saves through the same queue, so a sign-out in this or another Blank tab while that sync runs keeps its result from writing the pages back; signing the account in again lets its saves through again. A tab drops its waiting saves for an account only when that happens: in the Blank tab that signs out, or when another Blank tab says it is deleting the account's pages. Signing an account out in another app, or another tab's sign-out notice through the shared sign-in relay, deletes nothing of Blank's, so the waiting saves are still written. A session the server no longer accepts deletes nothing, so the tab's waiting saves are still written.

## When it says nothing is being saved

The app warns only when it is true:

- **Signed out** (a status, shown once pages have text): the pages reach no account and are kept only in this browser; clearing site data or closing a private window deletes them. It can be dismissed for the tab and offers sign-in.
- This device could not write to its own storage (the last save failed): the latest changes exist only in the tab. A retry button saves again.
- The browser offers no IndexedDB at all: what is written is lost when the tab closes.
- Saved pages are still being read, and text has been typed: it is in memory only until that finishes.
- A signed-in account that is not shown has unsynced changes and cannot reach the server.
- Signing out would lose changes that could not be saved first.
- An older version of the app overwrote this tab's pages (below).

## Older versions of the app

A deploy does not reload open tabs: the service worker takes over at once, but a tab keeps running the version it loaded, and shows only an "App updated" notice. An older tab can therefore write to the same IndexedDB as a newer one. The older code is a fixed fact; what it does to the newer data was checked by running both versions against one browser profile (written by old, edited by new, edited by old, edited by new, opened by old) and by running the deployed sync code against a new-format page.

What is safe, and is tested:

- **Existing data is read as it is.** Nothing is migrated at start-up. A page stored as plain text becomes a document at its first edit; every edit made along that sequence, in either version, was still there, once, in order, in one page.
- **An older tab reads and edits new records without error**, and its saves keep the document's changes.
- **An older tab's merge erases the base's name and the format stamp.** Documents are still recognised as one base (the base's changes sit under client IDs reserved for it, which no other document writes under), so they merge and are still synced as text, not added to the server's document a second time.
- **An older tab that replaces a document with plain text, or removes a page's record, is undone** by any newer tab that holds the page: every record this version writes carries a format stamp, a tab that finds its own record without it, or a page it wrote gone, writes its copy back, and says so.
- **Text the older tab wrote that this tab never held is kept as a copy of the page.** An older tab saves the whole page as text at every keystroke, so the newer tab waits until the older one has been quiet for a moment, puts its document back, and keeps what the older tab wrote once, as a "(Local conflict …)" page, not one copy per keystroke. A stored text this tab has held before is an old copy written back unchanged and adds nothing.

What cannot be closed from the newer code:

- The older code can still run after every newer tab holding a page has closed. If it then saves a stale copy of that page, or its sync replaces a page this version created and has not uploaded with a conflict copy (checked: it does, and removes the original record), the newer edits exist only if some newer tab still holds them. Reloading the older tab ends this; until then it is a window, not a defect of a single version. Checked in a browser against the deployed build with its sync refused: an older tab that had missed every notice typed after the only newer tab closed, and its text replaced the newer tab's text in the stored page with no copy of it.
- An older tab's sync can leave a "(Local conflict …)" copy of such a page in the account.

## Refusing older versions, and what that does not protect

The API refuses sync from an app's versions below that app's minimum protocol (`426 client_unsupported`, on `/pages`, `/links`, `/settings`, `/journey`, `/repeat` and the live socket; the sign-in routes are not checked). Each app has its own minimum (`docs/versioning.md`). It is a server rule about the server's data. It does not touch the tab's own IndexedDB, and an older tab keeps running the old code. Checked in a browser, running the deployed build with every sync request answered 426:

- **The older tab keeps editing and saving locally.** Its sync stops after the first rejected request without changing any page, and its only sign is an "Update required" line in the settings menu. Its pages stay `dirty` in IndexedDB as plain text with no document and no format stamp.
- **Its Logout deletes the account's local pages.** The deployed sign-out does not check for unsynced edits, and the sign-out route is not refused, so the edits that were refused for sync are removed from the device with the session.
- **The deployed page has no reload path and cannot be given one.** A deploy takes it over (the "App updated" toast shows for about 3.5 seconds, then nothing remains) but does not reload it. The only thing that reaches an already-open tab is the service worker file at the same address.

## How a new service worker brings open tabs forward

When a new worker activates and finds an older version's cache, it looks at every open window. It never reloads a tab someone may be using.

- **A visible tab is left alone.** A tab of this version shows "A new version of Blank is ready" with a Reload button, and Reload first saves what the tab holds and refuses if the device refused a save. A tab of the deployed version has only its toast.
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

- **Anonymous and private data is local to its browser context.** Another browser, a private window and a second profile never see it, it never reaches the server, and closing a private window ends it. Signing in offers to copy anonymous pages into the account as new pages.
- **Tabs running an older version of the app** are covered above. A storage upgrade by a newer tab makes a tab let go of the database and say so.
- **Pages the server knows only as text** become documents on first edit; if two tabs of different ages start from different text, the later one is saved as a conflict copy rather than merged.
- **A text can be kept twice when a tab takes up an adopted document mid-save.** If a tab types while it reads the page back, and a save of that typing on the old document is being written at that moment, the save keeps the text as a copy and the tab keeps it as a copy too. Nothing is lost; the second copy is redundant.
- **Shared and public-link pages** get their document from the server, never from a tab's text, until the server has seeded them.
- **A failed `indexedDB.open` is retried** by the next read or write, and no write is acknowledged that did not happen.
- **The editor itself is still a whole-text editor.** Making the document the editor's own mutation model, with per-keystroke operations and undo, is a separate redesign (`docs/live-collaboration.md`).

## Where it is tested

- `apps/ez-blank/tests/storage.test.ts`, `tab-docs.test.ts`, `save-queue.test.ts`, `tab-cursors.test.ts`, `crdt-sync.test.ts`, `offline-auth-store.test.ts`
- `packages/account/tests/account-controller.test.ts` (sign-out hook, offline switch and sign-out, queue on reconnect, newer online and other-app choices replacing the queue)
- `apps/api/tests/session-header.test.ts`, `apps/api/tests/versioning.test.ts`, `packages/version/tests/version.test.ts` (each app's own protocol row, a Blank-only minimum)
- `apps/ez-blank/tests/update-windows.test.ts` and `apps/ez-blank/e2e/app-update.spec.ts` (only hidden tabs reload, a page that is unsaved is not reloaded, the notice for a visible tab, which is reloaded only by its Reload button)
- `apps/ez-blank/e2e/multi-tab.spec.ts`: overlapping typing, a stale tab, a deleted page, a stale tab against an unsent offline edit, signing out online and offline, switching accounts offline, an account that is not shown, the signed-out warning, other tabs' carets beside the live room, and repair after an older tab overwrote or removed a page
