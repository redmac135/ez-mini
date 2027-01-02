# Releases

Every production release, newest first. Each release deploys from a pull request into `prod`, merges once it is live, is tagged `v<version>` in GitHub and published on the repository's Releases page with its section below, and deploys the Blank, Repeat, Journey, ez-connect and ez-distance apps together with the API Worker. [versioning.md](versioning.md) explains what each version means and how to cut a release.

The deployed Worker reports its version at `GET https://mini.api.ethanzhao.ca/v1/version` and in the `x-ez-api-version` header of every API response. Cloudflare also lists each Worker deployment with its `v<version>` tag.

`pnpm release:check` fails when the newest section below does not match the code.

## v0.2.29

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.29                                                    |
| API Worker         | 0.2.29                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20270101000000_repeat_sync`                              |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- journey, connect and distance: when two devices change the same thing before they sync, both versions stay. The newer one keeps its place and the older one becomes a marked copy. Until now the older one was lost ([#226](https://github.com/redmac135/ez-mini/pull/226)).
- repeat: a device asks only for what changed since it last synced, an older edit can no longer replace a newer one, and a tap made while a sync runs is kept ([#230](https://github.com/redmac135/ez-mini/pull/230)).
- journey in Safari: **today** works after a jump to a day far back, and newer days load while you scroll up. Photos can be added in a private window in Safari, in blank too ([#231](https://github.com/redmac135/ez-mini/pull/231)).
- journey: an iPhone app, for iOS 17.4 and later, built and tested in a simulated iPhone with every release, like blank's. Holding **Add**, sliding to Photo and letting go opens the photo menu there. It goes to TestFlight once Apple's key is set, so this release doesn't send it yet ([#232](https://github.com/redmac135/ez-mini/pull/232)).
- journey: a new photo and its caption stay above a phone's keyboard, on the website too ([#232](https://github.com/redmac135/ez-mini/pull/232)).
- Every night the database and the photos are backed up, for all five apps and the accounts. Each backup is restored once before it is kept, and deleted after 90 days. The privacy page says so ([#225](https://github.com/redmac135/ez-mini/pull/225), [#238](https://github.com/redmac135/ez-mini/pull/238)).
- The API records why a request failed, without what the person sent, and GitHub checks every app and the API twice an hour and opens an issue when one stops answering ([#227](https://github.com/redmac135/ez-mini/pull/227)).
- A release opens every live app in a browser before it merges, and **Actions > Roll back** puts an older release back ([#228](https://github.com/redmac135/ez-mini/pull/228)).
- Only releases and roll backs from `dev` can use the deploy key's environment, every action is pinned to a commit, and package updates arrive once a month ([#229](https://github.com/redmac135/ez-mini/pull/229)).
- The browser tests also run in WebKit, the engine behind Safari and every iPhone browser ([#231](https://github.com/redmac135/ez-mini/pull/231)).

Deploy notes: `20270101000000_repeat_sync` is an `expand` migration. It adds a sync cursor to repeat's two tables and stops the database from putting its own time on each edit. The previous Worker works with it.

## v0.2.28

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.28                                                    |
| API Worker         | 0.2.28                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261228000000_blank_page_access`                        |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- All five apps and the home page are in your device's own sans font instead of Roboto Mono, so menus take less room and no font is downloaded for them. Code, tables in the source view and distance's text box stay monospace ([#217](https://github.com/redmac135/ez-mini/pull/217)).
- blank and journey: writing is in the sans font too, and **Font** in Settings offers sans, serif and mono. In blank, turning Vim mode on switches the writing to monospace, and turning it off brings your font back ([#217](https://github.com/redmac135/ez-mini/pull/217)).
- journey: an entry can be deleted with the trash icon at its top right, which asks first. It works offline and reaches your other devices with the next sync ([#218](https://github.com/redmac135/ez-mini/pull/218)).
- journey: Save moved from the top right to the bottom of an open entry. It and Add are outlines that fill in under the mouse, and so is Add in connect ([#218](https://github.com/redmac135/ez-mini/pull/218), [#220](https://github.com/redmac135/ez-mini/pull/220)).
- journey and connect: on phones, Add and Save are round icons in the bottom corner, and **Hand** in Settings picks left or right. Right is the default. The page behind the open plus menu fades in and out ([#220](https://github.com/redmac135/ez-mini/pull/220)).
- journey: a small **today** button beside the drawer button goes back to the top. It shows once you are more than half a screen down and replaces the wide "Back to today" button ([#216](https://github.com/redmac135/ez-mini/pull/216)).
- journey: on phones, the timeline and Photos start right under the top bar, so the date no longer moves up before it sticks ([#216](https://github.com/redmac135/ez-mini/pull/216)).
- journey: Settings shows what connect and repeat bring only when you are signed in ([#217](https://github.com/redmac135/ez-mini/pull/217)).
- The API looks for a device's sign-ins from before v0.2.0 once, instead of on every request from a device that never signed in, so Cloudflare's free daily limit no longer runs low. Everyone stays signed in ([#222](https://github.com/redmac135/ez-mini/pull/222)).
- blank: an iPhone app, for iOS 17.4 and later, built and tested in a simulated iPhone with every release. It signs in through the system's own sheet, keeps pages on the phone, opens links in Safari and hands exports to the share sheet. It goes to TestFlight once Apple's key is set, so this release doesn't send it yet ([#219](https://github.com/redmac135/ez-mini/pull/219)).

Deploy notes: no migration runs.

## v0.2.27

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.27                                                    |
| API Worker         | 0.2.27                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261228000000_blank_page_access`                        |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: on phones and tablets the top bar stays at the top while you type, scroll and read. It used to go away when a page with text opened, at every key and a moment after a tap. Computers keep hiding it while you type ([#211](https://github.com/redmac135/ez-mini/pull/211)).
- blank and journey: links to other pages and inline code are as wide as plain text, so every line stays on the monospace grid in the source view. A new link in blank holds 8 characters of the page's id instead of 36, and links you already have keep working ([#212](https://github.com/redmac135/ez-mini/pull/212)).
- All five apps have an outline icon of their own, in the browser tab, on the home screen and in blank's Windows app: a page for blank, a dotted trail for journey, a loop with a tick for repeat, three people for connect and three joined points for distance. blank and repeat now install under their lowercase names. An app already on a phone's home screen can keep its old icon and name until you remove it and add it again ([#213](https://github.com/redmac135/ez-mini/pull/213)).

Deploy notes: no migration runs.

## v0.2.26

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.26                                                    |
| API Worker         | 0.2.26                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261228000000_blank_page_access`                        |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: the back and forward buttons go through the pages you opened, also in the Windows app and after a reload. Back returns to the page before it, at the caret and scroll position you left; until now it left blank ([#207](https://github.com/redmac135/ez-mini/pull/207)).
- blank: a new page no longer drops out of the list when you open another page right after typing in it ([#207](https://github.com/redmac135/ez-mini/pull/207)).
- blank: opening another page from a share link gives the tab a plain address, so a reload keeps the page you were on ([#207](https://github.com/redmac135/ez-mini/pull/207)).
- journey: the day chip opens journey's own calendar, the same one as in the top bar, instead of the browser's. Today, Yesterday and the date field are gone, and it works by keyboard ([#208](https://github.com/redmac135/ez-mini/pull/208)).
- journey: Esc closes an entry without saving, and Ctrl+Enter or Cmd+Enter saves and closes it ([#206](https://github.com/redmac135/ez-mini/pull/206)).

Deploy notes: no migration runs.

## v0.2.25

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.25                                                    |
| API Worker         | 0.2.25                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261228000000_blank_page_access`                        |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- All five apps open and work offline after one visit, from one shared service worker. Journey had none, and Repeat, ez-connect and ez-distance lacked a file they need to start. Edits made offline sync once you're back; signing in, and photos a device hasn't shown yet, still need a connection ([#201](https://github.com/redmac135/ez-mini/pull/201)).
- All five apps update the same way: a new version is stored whole before it takes over. A tab in use says a newer version is available and offers **Reload**; a hidden tab reloads by itself, never with something unsaved. The old "App updated" message is gone ([#201](https://github.com/redmac135/ez-mini/pull/201)).
- ez-distance: a second open tab that only showed a page can no longer put its older text over newer text ([#201](https://github.com/redmac135/ez-mini/pull/201)).
- blank: on phones, the photo button is in the top bar and the Photo bar at the bottom is gone. The top bar stays in reach above the keyboard, and a tap that brings it back no longer moves the caret ([#202](https://github.com/redmac135/ez-mini/pull/202)).
- blank: photos on a shared page show for everyone who can open it, and everyone who can edit it can add them, also with only a link and no account. Until now a photo uploaded only for someone signed in, and only that person could see it. One that a friend's phone kept back goes up when they open the page again in the same browser ([#203](https://github.com/redmac135/ez-mini/pull/203)).
- blank: people who edit through a link join live editing. You see their cursor, under a fruit name, and each other's typing as it happens; they see yours as **Page owner** ([#203](https://github.com/redmac135/ez-mini/pull/203)).
- blank: a photo that reaches a page before it reaches the server appears by itself once it is there, and an upload that fails is tried again ([#203](https://github.com/redmac135/ez-mini/pull/203)).

Deploy notes: the expand migration adds the function `blank.get_page_access`, which only the Worker can use, and changes no data. Photos added to a shared page are stored under its owner in the existing bucket.

## v0.2.24

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.24                                                    |
| API Worker         | 0.2.24                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261227000000_journey_entry_time_set`                   |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank's Windows app: sign in with Google, GitHub and Microsoft, as on the website. They open in your own browser and bring you back to Blank; Profile connects them too ([#198](https://github.com/redmac135/ez-mini/pull/198)).
- blank's Windows app: it now installs into an `ez-mini` folder, in `%LOCALAPPDATA%\ez-mini\blank`. Download `Blank-windows-setup.exe` under Assets and run it over the old version: it moves the app there and keeps your pages and shortcuts ([#198](https://github.com/redmac135/ez-mini/pull/198)).

Deploy notes: no migration runs. This is the first release that builds and tests the Windows installer before the approval and publishes with it ([#197](https://github.com/redmac135/ez-mini/pull/197)). The provider sign-in in the app needs this release's Worker; nothing changes at the providers or in Supabase.

## v0.2.23

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.23                                                    |
| API Worker         | 0.2.23                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261227000000_journey_entry_time_set`                   |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: a Windows app. Download `Blank-windows-setup.exe` under Assets. It opens where you left it, in your theme, with the last page already there; it works offline, keeps pages in a file of its own and saves what you typed last when you close it. Sign in with an email code to sync with the website ([#188](https://github.com/redmac135/ez-mini/pull/188)).
- blank: the Windows installer is not signed yet, so Windows says it protected your PC. **More info**, then **Run anyway** opens it. The app does not update itself: a newer installer goes over the old one ([#188](https://github.com/redmac135/ez-mini/pull/188)).

Deploy notes: no migration runs. `Blank-windows-setup.exe` is added right after the release is published. If that job fails, re-run it; the web apps don't wait for it.

## v0.2.22

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.22                                                    |
| API Worker         | 0.2.22                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261227000000_journey_entry_time_set`                   |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank and journey: autocorrect, automatic capitals and dictation keep what the device writes. In Edge on an iPhone the editor put the old text back, and dictation could repeat or lose its phrase. A new line after Enter starts with a capital on an iPhone, and undo from a phone's gesture or the browser's menu uses the editor's own history ([#184](https://github.com/redmac135/ez-mini/pull/184)).
- blank and journey: the page follows the caret while you type, press Enter, paste or undo, also above a phone's keyboard ([#184](https://github.com/redmac135/ez-mini/pull/184)).
- blank and journey: a rendered view for reading, beside the source view. The book and pencil button at the top right switches between them, and so does Ctrl+E, or Cmd+E on a Mac. It hides the Markdown marks and draws headings, quotes, code, links, photos, tables and dividers, and empty lines stay as you typed them. Pages and entries open in the view last used on the device ([#187](https://github.com/redmac135/ez-mini/pull/187)).
- blank and journey: a line that starts with `> ` is a quote. Its `>` goes grey, and Enter starts the next line with one; Enter on an empty quote line leaves the quote ([#186](https://github.com/redmac135/ez-mini/pull/186)).
- blank and journey: Enter after a row like `| a | b |` starts a table, and Tab, Shift+Tab and Enter move through it and keep its columns lined up ([#192](https://github.com/redmac135/ez-mini/pull/192)).
- blank: opens faster. The last page's text is in the first paint when pages open in the source view, the font comes with the app instead of from Google, a dark theme no longer flashes white, and files that did not change are kept from one release to the next ([#189](https://github.com/redmac135/ez-mini/pull/189), [#191](https://github.com/redmac135/ez-mini/pull/191)).
- blank: typing on a page with a long history, and coming back to a tab, redo only what changed ([#190](https://github.com/redmac135/ez-mini/pull/190)).
- journey: entries on the timeline show headings, bold, italics and quotes without their marks, and long ones fade out ([#187](https://github.com/redmac135/ez-mini/pull/187)).
- journey: Close, the photo button and Save stay in the top bar while you type, also above a phone's keyboard, and the Photo bar is gone. On an iPhone, sliding from Add to Photo leaves Photo marked for one tap instead of doing nothing ([#181](https://github.com/redmac135/ez-mini/pull/181)).
- journey: a new entry starts with the time it is now in its Time chip, and the x takes it off. An entry for another day starts without one ([#182](https://github.com/redmac135/ez-mini/pull/182)).
- journey: fewer repeated words on the timeline, in Settings, and in the photo, place, time and discard windows ([#181](https://github.com/redmac135/ez-mini/pull/181), [#193](https://github.com/redmac135/ez-mini/pull/193)).
- repeat and journey: a habit is sent as soon as you tap it, and an open journey shows it when you come back to it, or within about 30 seconds while it is on screen ([#183](https://github.com/redmac135/ez-mini/pull/183)).

Deploy notes: no migration runs.

## v0.2.21

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.21                                                    |
| API Worker         | 0.2.21                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261227000000_journey_entry_time_set`                   |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- journey: an entry can have a time of its own. A **Time** chip sits beside the day and place chips, on new entries, saved ones and quick photos; it starts empty, and the x takes a time off again. The timeline puts the entry at that time on its day and the card shows it. When the entry was written stays as it was.
- journey: a saved entry has an info icon in its top bar, on phones and computers, which shows when it was created and last modified. It replaces the grey date beside the chips. Saving without a change no longer counts as one ([#174](https://github.com/redmac135/ez-mini/pull/174)).
- journey: once you allow location, a new entry or quick photo fills in your city even when the first answer fails. It looks for up to 10 seconds. One failure turns off the new **Automatically set location** switch in Settings, kept on each device, and says so, instead of trying on every entry ([#171](https://github.com/redmac135/ez-mini/pull/171), [#175](https://github.com/redmac135/ez-mini/pull/175)).
- journey: the place picker has **Use my location**, finds cities without an account and offline, and offers the places your account's entries use most in place of the ones last picked on the device. Signing in adds Google's more specific places. Google's places name their source in plain text, and the city data credit moved from connect's side panel to the README ([#175](https://github.com/redmac135/ez-mini/pull/175), [#180](https://github.com/redmac135/ez-mini/pull/180)).
- journey: the place search lists places near you first, with or without your location, so "London" in Toronto is London, Ontario, and "London, UK" still finds the other ([#180](https://github.com/redmac135/ez-mini/pull/180)).
- journey: the menu button opens a drawer with two pages, **Timeline** and **Photos**. Photos is a page of its own that scrolls like the timeline, grouped by day, instead of a side column. Each page keeps its place, and Back returns to the timeline ([#177](https://github.com/redmac135/ez-mini/pull/177)).
- journey: the top bar stays in place while you scroll, with the date you are looking at stuck below it, so search, the calendar and Settings are always in reach.
- journey: the calendar shows how much you wrote for each day: one dot per 200 words, three at most. Picking a day now lands on it when photos load on the way, and on Photos it scrolls the photos.
- journey: **Entry** is next to the Add button, below Photo, and Settings no longer explains its checkboxes.
- blank: reloading your own public page opens it from the device as your page, also offline. Blank used to take the address it shows in the tab for a link someone sent, so it said "This page is already in your workspace." and kept that address when another page opened ([#173](https://github.com/redmac135/ez-mini/pull/173)).
- blank: in Share, public edit applies at once, with no confirmation. An address that isn't saved yet makes **Save** stand out, and choosing a public level before saving shakes it. **Copy link** moved from the first view to General access, where it shows once the page is public.
- blank: notices take the top right corner while the top bar is hidden and glide below it when it shows. The update notice's Reload button sits at the right edge.
- blank: vim's line numbers hang in the margin, so lines wrap the same with vim on or off.

Deploy notes: the expand migration adds `time_set` to `journey.entries`, false for every existing entry, so the previous Worker keeps working. The first sync after the update reads each account's entries once in full.

## v0.2.20

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.20                                                    |
| API Worker         | 0.2.20                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261226000000_blank_page_docs_batch`                    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- journey: opening and closing an entry is smooth. Its photos glide between the card and the open entry, changing size and crop on the way, instead of jumping to their final size in one frame, and the writing fades in. The timeline no longer shifts sideways where scrollbars take up room, and a card's photo no longer blinks when its entry is saved ([#168](https://github.com/redmac135/ez-mini/pull/168)).

Deploy notes: no migration runs.

## v0.2.19

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.19                                                    |
| API Worker         | 0.2.19                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261226000000_blank_page_docs_batch`                    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: use root-relative asset and service worker URLs when the app shell is served at a nested share link, so JavaScript and CSS load instead of receiving the HTML fallback ([#165](https://github.com/redmac135/ez-mini/pull/165)).
- journey: the entry editor owns its fixed toolbar and scroll area independently of the timeline; entry transitions reveal a stable layout, preserve the timeline scroll position and prevent duplicate saves while writing.

Deploy notes: no migration runs.

## v0.2.18

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.18                                                    |
| API Worker         | 0.2.18                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261226000000_blank_page_docs_batch`                    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: removes the one-request-per-page fallback and the untitled page list kept for a Worker older than v0.2.17, and an editor helper that only a test used ([#160](https://github.com/redmac135/ez-mini/issues/160)). Nothing changes for people using the app.
- repeat and blank: a menu opened inside a window, such as the **1x** and **daily** menus in repeat's New habit window or the menus in Blank's Share window, floats above the window with every option visible, instead of being cut off inside it. The repeat menu's third tab now reads "Days of week" ([#159](https://github.com/redmac135/ez-mini/pull/159)).

Deploy notes: no migration runs. Release only after v0.2.17 is live, because this app reads pages only through `POST /v1/pages/docs` and expects a `title` on every page list row.

## v0.2.17

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.17                                                    |
| API Worker         | 0.2.17                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261226000000_blank_page_docs_batch`                    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: a device that is far behind, such as an old account signing in again, lists every page at once by its title and fetches the text in a few batch requests (`POST /v1/pages/docs`) instead of one request per page. Each page arrives as one merged update, and a device that holds part of a page downloads only what it lacks. The page on screen is fetched first. A page whose text is still on its way shows as loading and can't be edited until it arrives.
- blank and journey: the editor works only on the lines an edit touches. Typing on a long page, or after pasting a very large block, no longer re-reads, redraws and re-counts the whole page on every key, and the page document takes each edit as the span it changed.

Deploy notes: `20261226000000_blank_page_docs_batch` is expand only (adds `blank.get_page_docs` and a `title` field to both page feeds), so the previous Worker keeps working. Deploy the Worker after it. The app falls back to one request per page if the Worker is older.

## v0.2.16

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.16                                                    |
| API Worker         | 0.2.16                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261225000000_blank_folders`                            |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- journey: the photos drawer slides open and shut, as the other apps' drawers do, and closes on Escape or a tap beside it. The top right menu's "On your timeline" is now Settings. The day picker uses the shared menu (#152).
- all apps: menus, drawers and windows have a solid background, so a photo or text behind them no longer shows through as a grey tint (#152).
- blank: the word count leaves with the top bar when the pages sidebar opens, at every width, and the sidebar's close button slides with the sidebar instead of showing before it has slid in.

Deploy notes: no migration runs.

## v0.2.15

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.15                                                    |
| API Worker         | 0.2.15                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261225000000_blank_folders`                            |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: on a narrow screen the top bar hides while you type, as it does on a computer, and a touch or the pointer near the top shows it; while it shows it is solid, with a line under it, so the text never runs through it. The count goes under the open pages sidebar on a narrow screen, the sync chip keeps its outline and fill where text can run under it, and a notice raised while the settings menu is open waits beside or below the menu, then moves back. The vim notice reads "vim mode on". Keyboard shortcuts are fixed again: the Keyboard shortcuts page is gone.
- blank: a device that was away fetches its pages six at a time, newest first, shows each new page once its text is here, and orders pages edited on another device as that device does.
- blank: Share no longer says to set a username for a page that becomes shared while the dialog is open.
- all apps: text is readable in light and dark mode everywhere, including modals, the sidebar and ez-distance's pages drawer; every app takes its text colour and surface from the shared design tokens.
- ez-distance: a new page starts with example lines that show each closeness, a tension and two groups, in place of the note at the top, and group names no longer draw on top of each other. ez-distance is on the ez mini homepage.

Deploy notes: no migration runs.

## v0.2.14

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.14                                                    |
| API Worker         | 0.2.14                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261225000000_blank_folders`                            |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: Vim mode in the editor, turned on in the settings menu: normal, insert and visual modes, counts, motions, operators, macros, `.` to repeat, relative line numbers, `:w`, and yank and paste through the computer's clipboard. The mode shows beside the sync status. A Keyboard shortcuts page changes Blank's shortcuts, and Ctrl+\ opens or closes the pages sidebar (#53).
- blank: folders for pages. Folders sit at the top of the pages sidebar, sorted by name, above the pages in no folder, newest edit first; Shared with me appears once someone shares a page with you. Move a page with Move to… in its menu or by dragging it onto a folder. Deleting a folder lists and deletes the pages in it; pages shared with you only leave it. Folders sync between your devices and stay private to your account. The close button moved to the sidebar's top right (#52).
- blank: the Share dialog opens on an overview of the three ways to share a page, each with its state: General access (the page's address and who can open it), Unlisted links (how many are active) and Invite people (how many have access). Each opens its own view with a back arrow, and Copy link copies the page's address (#74).
- ez-distance: nobody sits inside a group they're not in. The layout keeps people clear of groups they don't belong to, and a straight outline bends around anyone it would still cover. After an edit, the map also tries a fresh arrangement and moves to it when it fits the ties clearly better, so a group an edit left stretched across another comes back together. Group outlines are lines only, without shading (#147).

Deploy notes: the `migrate-expand` job applies `20261225000000_blank_folders`, which only adds the `blank.folders` and `blank.page_placements` tables, so the previous Worker keeps working. Deploy the Worker after it: it adds `GET` and `POST /v1/folders`.

## v0.2.13

| Component          | Version                                                   |
| ------------------ | --------------------------------------------------------- |
| Apps               | 0.2.13                                                    |
| API Worker         | 0.2.13                                                    |
| Sync protocol      | 2 (oldest supported: 1)                                   |
| Database migration | `20261224000000_distance_pages`                           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1, ez-distance 1 |

- blank: two people renaming a page at once no longer shows "Page is too large to sync." A page the server really refuses stays on the device with its edits and says so, and the rest of the account keeps syncing. A sync error clears as soon as a later push or pull works (#69).
- blank: sync status sits in the bottom right corner as a coloured dot and a label: Live, Synced, Syncing, Saved locally, Offline, Sync error, Update required or On this device. Clicking it syncs now. The sync button left the settings menu (#75).
- blank: on a shared page, a collaborator's typing shows as it is typed. Each edit also goes through the page's live room as a draft, checked by the room and relayed only to editors and the owner; it is still stored only through the document route (#72).
- blank: typing `[[` lists your pages and the pages shared with you, and a pick writes `[[username/page-id|Title]]`. Ctrl or Cmd and click opens the linked page (#51).

- ez-distance (new app, `distance.ethanzhao.ca`): see who is close to whom. A page is one plain text, a line per thing: `Maya, Ben` adds people, `Maya --- Ben` ties two (one to four dashes for know, friends, close, best friends; `x` for tension), `#Band: Jo, Zoe*` makes a group with a leader, and `rm` removes. The map places people so closer ties are shorter (stress layout from shortest-path distances), draws groups as outlines or bubbles, keeps the picture still when you edit, and can suggest groups from the ties. Clicking a person sets any tie with one click. Several pages; signed-in pages sync through the new `distance.pages` table (sync protocol 2).

Deploy notes: the `migrate-expand` job applies `20261224000000_distance_pages`, which only adds the `distance` schema. Before this release deploys, create the Cloudflare Pages project `ez-distance` with the custom domain `distance.ethanzhao.ca`, and add `distance` to Supabase's **Exposed schemas** once the migration is applied (until then ez-distance keeps pages on the device and shows a sync error). The database export covers the `blank` schema only, so distance pages are not in the migration backups. Deploy the Worker first, as usual: it now accepts a page's title text longer than 48 characters, which concurrent renames produce, and still stores the title clipped to 48.

## v0.2.12

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.12                                     |
| API Worker         | 0.2.12                                     |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261223000000_journey_entry_place_id`    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- connect: Import… in the ⋯ menu brings in phone contacts from a contacts file, or from the phone's own picker where the browser has one, with goals off. Names already in connect or repeated in the file are skipped.
- connect: LinkedIn and Website channels open in a new tab. The Instagram field has a fixed @, and the LinkedIn field a fixed in/.
- connect: a Meets regularly switch stops a contact's goals coming due. The contact page reads "local" instead of the time there.
- connect and journey: the city picker searches a short list on the device, and online also a fuller list from the API (about 29,000 places), so towns like Mississauga show up.

Deploy notes: no migration runs. The Worker adds the public routes `GET /places/cities` and `GET /places/cities/nearest`, cached for a day, and its bundle grows to about 514 KiB gzipped. Contacts' new `meetsRegularly` flag is stored in their existing data.

## v0.2.11

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.11                                     |
| API Worker         | 0.2.11                                     |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261223000000_journey_entry_place_id`    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- journey: opening an entry, the top bar's tools fade out as the screen grows, and close and save fade in once it has finished. Save is a check.
- journey: on wide windows, one line across the top marks off the photos and Today panels, in place of a line down each side.
- journey: the Today panel's headings are just Habits and People, it shows a dash when nobody was logged, and an empty day's button says Add entry.
- journey gets the same icon as the other apps and can be added to a home screen; tab titles are the bare app name: blank, repeat, journey, connect.

## v0.2.10

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.10                                     |
| API Worker         | 0.2.10                                     |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261223000000_journey_entry_place_id`    |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- journey: one Add button at the bottom, like connect's, with Entry and Photo. The small writing box at the top is gone, and the whole page scrolls, top bar included.
- journey: Entry opens the full-screen writer with a day chip (amber for another day) and a place chip. Photo opens the phone's own menu (library, camera or files), then a caption with the same two chips; its day comes from the photo.
- journey: a new entry or photo starts with the city you're in as its place (from the shared city list, no lookup service), with an x to take it off. Tapping a place opens a picker: search with Google's suggestions, places near you, your recent places, or whatever you typed. A picked place keeps its Google place id for a map later; Google's terms don't allow keeping its position.
- journey: the calendar in the top bar only scrolls the timeline to a day, with Back to today; a day with nothing on it offers Write for it. The day chip is what picks the day an entry is for.
- Photos while writing: phones get a Photo bar above the keyboard, which opens the phone's own menu; computers get a photo button in the top bar, never both. Blank's Add photo moves from its menu to that button.
- Photos: a photo taken out of an entry or a Blank page, once the change has synced, moves to a bin in storage, which a lifecycle rule on the bucket erases after 30 days. Reading or uploading it again first takes it back out, so undo still works.
- Shared code: connect's Add button and its city list moved into `@ez/ui` and the new `@ez/places`, so journey uses the same ones.

Deploy notes: the expand migration adds `place_id` to `journey.entries`. Place search needs the Worker secret `GOOGLE_PLACES_API_KEY` (a Google Cloud key for Places API (New)); without it the picker still takes typed places and recent ones. The `ez-mini-photos` bucket needs a lifecycle rule that deletes objects under `trash/` 30 days after they are binned.

## v0.2.9

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.9                                      |
| API Worker         | 0.2.9                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261222000000_journey_entry_place`       |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- Photos: journey and Blank can hold photos. A photo is one Markdown line, `![caption](photo:<id>)`, shown as a picture in the editor. It is shrunk on the device (longest side 2,048 px, WebP or JPEG, no location data), kept there until it uploads, then stored privately in the new `ez-mini-photos` R2 bucket under the account. Add one with the photo button, by pasting or by dropping it in; Blank has Add photo in its menu.
- journey: the timeline shows what you do in the other apps, each as its own row: "Gym +1" for a habit done in repeat, and check-ins, meetups and new people from connect. On your timeline (in the menu) hides a kind of row or a single habit.
- journey: the box you write in has a day button (Today, Yesterday or any earlier day, amber when it isn't today) and a place. An entry written for an earlier day says when it was written.
- journey: a camera button takes a photo and saves it with a caption and place as its own entry. A library photo goes on the day it was taken.
- journey: the menu button opens every photo, by day; wide windows show them in a left column and a Today panel (habits, people, on this day) on the right. On this day also sits above the timeline on phones.

Deploy notes: the expand migration adds `place` and `written_at` to `journey.entries`. The Worker binds the `ez-mini-photos` R2 bucket (created Dec 21), which must exist before it deploys. Photos are readable only by the account that uploaded them, so a Blank page shared with someone else shows its photos only to its owner for now.

## v0.2.8

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.8                                      |
| API Worker         | 0.2.8                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- connect: contacts have tags with autocomplete, and the side panel filters the list and the map by tag. The API keeps at most 20 tags of up to 40 characters per contact.
- connect: Phone and WhatsApp numbers have a country code button and are spaced as you type. The iMessage field suggests the contact's numbers and emails.
- connect: Check in offers 1 week as well as 1, 3 and 6 months.
- Releases: a release is one run of **Actions > Release** from `dev`, which cuts the release branch and opens its pull request into `prod` itself.

Deploy notes: no migration runs. Tags are stored in the contact's existing data, and older contacts read as having none. The Worker redeploys with tag normalising; Blank, Repeat, Journey and home redeploy unchanged apart from the version.

## v0.2.7

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.7                                      |
| API Worker         | 0.2.7                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- connect, Journey and Repeat: uploads sync again. They were sent labelled as plain text, and the API refused them with 415 Unsupported Media Type, which connect showed as a sync error. The shared client now sends them as JSON.
- Releases: a release now deploys from a pull request into `prod` that merges once it is live, a **Cut release** workflow creates `release/v<version>` from `dev`, and each live release is published on the repository's Releases page.

Deploy notes: no migration runs. The apps redeploy with the upload fix; the Worker redeploys unchanged apart from the version.

## v0.2.6

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.6                                      |
| API Worker         | 0.2.6                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- connect: on a contact, Keep in touch shows each goal, when it's due and a bar filling toward it (amber when overdue), without "Nothing logged yet" or last-contact lines. The Timeline only appears once something is logged.
- connect: the map shows how many people have no location in a small note at the top left.
- connect: dark mode has lighter lines and small labels, outlined primary buttons and Add button, and a slightly lighter surface for menus and the map's panel.

Deploy notes: no migration runs. The Worker, Blank, Repeat, Journey and home redeploy unchanged apart from the version.

## v0.2.5

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.5                                      |
| API Worker         | 0.2.5                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- connect: the new contact, check-in and meetup screens close with an X at the top left instead of a Cancel button.
- connect: an empty contact list says only "No contacts yet."; the Add button at the bottom covers adding.
- connect: the map's bottom panel opens only when you tap a city. On the map, one finger drags and two fingers pinch to zoom (ctrl or ⌘ with the wheel on a computer), so the page itself no longer zooms.

Deploy notes: no migration runs. The Worker, Blank, Repeat, Journey and home redeploy unchanged apart from the version.

## v0.2.4

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.4                                      |
| API Worker         | 0.2.4                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- connect: a new layout from the round 3 design. The list has no title and uses the top bar of the other apps: views on the left (Contacts or a new Map with a pin per city), then search, a sort menu (due date, distance from you, or A–Z by last name) and the app menu. One Add button opens Log a check-in, Log a meetup and New contact; press and slide to an option to pick it in one move.
- connect: search finds people by first or last name, city or company, with Name, City and Company filters, and a matching city or company narrows the results to it.
- connect: check-ins have their own screen for one or more people, with how (service, call, video or in person), when and a note.
- connect: contacts gain a company, how you met and a city picked from a searchable list of about 7,300 cities (Natural Earth, public domain) that sets the time zone, which has its own searchable picker. Channels show service icons, change kind from the icon, reorder by dragging (the first is the usual one) and are removed from the icon's menu or by dropping them on a remove zone, with Undo. Goals offer three presets, Other (every N weeks, months or years) and Off.
- API: contact records keep `company`, `howWeMet` and `location` instead of dropping them.

Deploy notes: no migration runs; the new contact fields live in each record's JSON data. The Worker deploys before the apps, so the API keeps the new fields by the time the new connect app saves them. Contacts saved before this release keep working: a typed city is matched to the city list for the map and distances, and a pinned channel moves to the front.

## v0.2.3

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.3                                      |
| API Worker         | 0.2.3                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- Home: mini.ethanzhao.ca lists the apps in lowercase as blank, repeat, journey and connect, and the privacy policy names them the same way. The home site's code moves from `apps/ez-home` to `apps/home`; it still deploys to the Cloudflare Pages project `ez-home`.
- ez-connect: its page title and installed (home-screen) name are now connect. Saved settings keep their existing keys.

Deploy notes: no migration runs. The Worker, Blank, Repeat and Journey redeploy unchanged apart from the version.

## v0.2.2

| Component          | Version                                    |
| ------------------ | ------------------------------------------ |
| Apps               | 0.2.2                                      |
| API Worker         | 0.2.2                                      |
| Sync protocol      | 2 (oldest supported: 1)                    |
| Database migration | `20261221000000_connect_records`           |
| Local data         | Blank 1, Repeat 3, Journey 3, ez-connect 1 |

- ez-connect (new app, `connect.ethanzhao.ca`): a contacts app that helps you keep in touch. Add people by hand with every way to reach them and a pinned usual channel, set how often to check in and meet up (3 months and 1 year by default), and log check-ins and meetups; a meetup counts as a check-in for everyone in it. The list sorts A–Z by last name in letter sections or by who to talk to next, marks overdue people in amber, and a Catch up screen lists them with Done and Snooze. Each contact has a birthday, city, time zone and a timeline. Works offline and installs as a PWA; signed-in records sync through the new `connect.records` table (ez-connect sync protocol 2, also its minimum).
- Home: mini.ethanzhao.ca links ez-connect, and the privacy policy describes what ez-connect syncs.
- Blank: accounts receive a unique default username. Profile warns that changing it changes public page URLs, and public pages show their address without reloading.
- Blank: reserved usernames are reported as taken. Usernames released after the reservation migration stay reserved for their original owner and cannot be reused after account deletion. Usernames released before the migration cannot be recovered from current records.
- Blank: newly synced pages can be shared by public link, and compacting a page's document keeps its snapshot.
- API: malformed cookies no longer break requests, HTTPS cookies use Secure, and upstream errors are not returned verbatim. New anonymous link edits store an explicitly anonymous fruit label; older labels are unchanged.
- Blank, Repeat, Journey and ez-connect: Google sign-in, next to email, GitHub and Microsoft. Profile can connect and disconnect a Google login method. The provider list is shared from `@ez/auth/providers`.
- API: per-source limits protect request handling, anonymous link writes and sign-in emails; sign-in email addresses have their own limit. Cloudflare's limits are approximate and apply separately by location.
- Releases: a pull request into `prod` may also bring a merge of `dev` whose files are exactly `dev`'s, so `prod` can take `dev` again after a cherry-picked release.

Deploy notes: after approval, the `migrate-expand` CI job exports the database and applies the default-username, document-row, username-reservation and ez-connect records migrations before the Worker and apps deploy. The Cloudflare Pages project `ez-connect` with the custom domain `connect.ethanzhao.ca` exists. Add `connect` to Supabase's **Exposed schemas** once its migration is applied (until then ez-connect keeps everything on the device and shows a sync error). The database export covers the `blank` schema only, so ez-connect records, like Journey entries, are not in the migration backups. The default-username migration preserves existing claims and gives other accounts defaults. The document-row migration backfills a snapshot row for every page that lacks one. The reservation migration records current usernames before protecting later changes. The earlier username migration's deployment order and Worker pairing have not been rehearsed end to end. Host-only cookies remain host-only unless `COOKIE_DOMAIN` is configured; local HTTP development remains supported. Turn on the Google provider in production Supabase Auth before this release deploys; until then the Google button returns to the app with "Unable to start provider sign-in."

## v0.2.1

| Component          | Version                                |
| ------------------ | -------------------------------------- |
| Apps               | 0.2.1                                  |
| API Worker         | 0.2.1                                  |
| Sync protocol      | 2 (oldest supported: 1)                |
| Database migration | `20261216000000_blank_page_client_ids` |
| Local data         | Blank 1, Repeat 3, Journey 3           |

- Home: [mini.ethanzhao.ca](https://mini.ethanzhao.ca) lists Blank, Repeat and Journey, and holds the privacy policy at `/privacy` that Google's OAuth consent screen links to. It is a static site with no API calls, deployed to the Cloudflare Pages project `ez-home`.
- Releases: a pull request into `prod` may also be a cherry-pick of `dev` commits plus a release version bump; **Require source branch dev** checks each commit (`scripts/prod-pr-source.mjs`).

Deploy notes: cherry-picked from `dev` onto v0.2.0, so the Worker and the other apps redeploy unchanged apart from the version, and no migration runs. The release that `dev` was preparing as v0.2.1 becomes v0.2.2.

## v0.2.0

| Component          | Version                                |
| ------------------ | -------------------------------------- |
| Apps               | 0.2.0                                  |
| API Worker         | 0.2.0                                  |
| Sync protocol      | 2 (oldest supported: 1)                |
| Database migration | `20261216000000_blank_page_client_ids` |
| Local data         | Blank 1, Repeat 3, Journey 3           |

- Blank, rebuilt local-first (Blank sync protocol 4, also Blank's oldest supported protocol): every page is a CRDT document stored in IndexedDB as an append-only update log, so Blank works fully offline and tabs of one browser merge each other's typing live and show each other's carets. Every signed-in account on a device keeps syncing, not only the one on screen. Shared pages are edited live with named carets. Whole-text page sync is retired; Blank before protocol 4 gets "Update required". Revoked or deleted pages are removed from a device on its next sync. Blank 4 starts a new local database (`blank-pages`, local data version 1) and, on first start, imports the live pages of the previous version's database (`blank`) once, leaving that database untouched. A page the server held as a document but the device never opened can appear twice, and edits made in an older tab still open after the import are not imported.
- Blank: share a page by link from the Share modal at one of five levels: private, public view, public edit, unlisted view and unlisted edit. A page has one public setting that anyone who knows its `/username/page` URL gets, plus up to 20 unlisted links. Each unlisted link has its own random 192-bit key in the part of the URL after `#`, as `/share#KEY`, a label, a role, and a menu to switch between view and edit or revoke it. Its URL names neither the account nor the page, so renaming either keeps it working, and the owner can open the same URL again later. The key is sent in a header. The database stores the key (the owner reads it back) and its hash (visitors are matched by it), so treat database read access like link access. `?access=edit` no longer does anything. Existing view links became public view and existing edit links became public edit, so every link that worked before still works; anyone who knows such a URL can still edit, so switch a page to private or use an unlisted edit link where that matters. Owners can change the page URL, which stops the old public path from granting access but leaves unlisted links alone. Signed-out visitors get an anonymous fruit name.
- API: the Worker records which account or anonymous device first used each Yjs client id on a page and logs updates that reuse another author's id or re-send a struct with different content, in log-only mode: nothing is refused and no one notices. Setting `CLIENT_ID_BINDING=enforce` would refuse such updates with 422; it is not part of this release and needs the logs read first (see the API README).
- API: every `POST`, `PUT`, `PATCH` and `DELETE` is refused with 403 when its `Origin` is not in `CORS_ORIGINS` (or has no `Origin` but the browser marks it cross-site), before a device session is created, and with 415 when it carries a body that is not JSON. Set `CORS_ORIGINS` to every app origin before deploying; a missing one makes that app's writes fail with 403.
- API: an account holds at most 5 live sockets per page room; a sixth closes the oldest with close code 4429. View-only live sockets receive only a sequence notice and read the update through the access-checked document route.
- Blank: claim a globally unique public username in Profile, separate from the display name. Each username has its own page slugs.
- Fixes: invitations to people without an account are sent again; a new or switched sign-in no longer looks signed out while session storage catches up, and signing out ends it; share recipients and link visitors no longer receive text deleted from a page's history; one page that cannot sync no longer blocks the others, while an account switch or a lost connection still stops the pass.

Deploy notes: production's migration ledger ends at `20261209000000`, so six migrations are pending. Production is on the Free plan with no managed backup, so take a fresh JSON export of the `blank` schema's table data and function definitions immediately before the first migration; `20261215000000` cannot be rolled back without it. The export is not a `pg_dump`: it is not one snapshot, leaves out `auth` (sign-in records are not restorable) and does not rebuild `blank.user_settings` policies, trigger and grants, which no migration defines. Restoring into the same production project keeps those; a fresh project would need them written by hand. Then, in this order, with each step finished before the next:

1. Apply `20261210000000_blank_page_links`, `20261211000000_blank_page_doc_read_guard`, `20261214000000_blank_local_first` and `20261216000000_blank_page_client_ids`. All only add objects, so the previous Worker keeps working. The last needs the Worker key already set in the database and leaves `CLIENT_ID_BINDING` unset (log-only); a Worker deployed before it only logs failed claims.
2. Deploy the Worker, then the apps.
3. Apply `20261214000001_blank_retire_text_sync`, then `20261215000000_blank_link_levels_and_keys`, in that timestamp order and straight after step 2. The first removes the whole-text functions the previous Worker calls. The second removes the link functions the previous Worker calls and moves each active link row into the page's public setting. Until it is applied, opening and managing page links answers an error while the editor and account sharing keep working. Rolling back needs the previous migration state restored from a backup.

The ordered migrations, with the Worker's database functions checked after each step, passed a rehearsal on a disposable database with a backup restore; that rehearsal ran every migration in timestamp order and never ran a real Worker against it, so this Worker and migration pairing is untested end to end. Pages that exist only on a device in the previous Blank are imported by the new app on first start; asking people to reload their old tabs first avoids edits that arrive after the import. Until the Worker is deployed, the previous one cannot read documents of pages shared with the signed-in account; that sync fails, keeps local drafts and retries.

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
