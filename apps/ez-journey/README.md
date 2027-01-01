# ez journey

Journey is local-first. Entries are written to IndexedDB and remain available offline. Signing in prompts you to choose whether to claim entries created anonymously on this device. Signed-in entries sync through the Worker API and merge across devices by UUID. See the [API README](../api/README.md) for the sync and pagination contract.

The drawer switches between two pages, Timeline and Photos; Back returns to the one before, and each keeps its scroll position. The top bar stays in place on both, with the date of the day you are looking at stuck below it.

An entry on the timeline is drawn with its marks hidden, as in blank's rendered view. One longer than about 14 lines is cut there and fades out at the end; empty lines count like any other, and a photo is never cut through. Opened, an entry has blank's two views, switched with the book and pencil button in its top bar or Ctrl+E / Cmd+E. Ctrl+Enter / Cmd+Enter saves it and closes it. Esc closes it without saving and without asking, unlike the close button, which asks when something would be lost; a menu or window open over the entry closes first.

Use Search to find saved entries across the full journal. The calendar puts one dot under a date for every 200 words in all its entries together, counted for the day an entry is for rather than the day it was written: one dot up to 200 words, two up to 400, three beyond that. Photo captions count as words; a day with only photos has no dot. Browse months and years without changing the selected journal date, then select a day to scroll the page you are on to it. The timeline loads nearby 30-entry pages as you scroll, and date jumps load the selected date with surrounding entries so scrolling can continue in either direction. An entry's day chip opens the same calendar to pick the day it is for, up to today. In it the arrow keys move by a day or a week, Page Up and Page Down by a month, or a year with Shift, and Enter picks.

A new entry or quick photo starts with the city you are in once location is allowed. Journey looks for up to 10 seconds, asking again when the browser says no although it is allowed (Windows asks for itself after the browser does). One failure turns off **Automatically set location** in Settings, a switch kept on each device, and says "Automatic location off", so it doesn't try by itself again. Only the switch turns it back on. A place you picked or removed is never replaced by a late answer.

The place picker runs the same look-up with **Use my location**, and says "Failed to get location." when it can't. Typing searches the places you use, then cities: about 7,300 on the device, also offline, and the API's fuller list online, both without an account. Signed in, Google's places join them. Cities and Google's places near you come first, then for cities the rest of your country, so "London" in Toronto is the one in Ontario; "London, UK" still finds the other. Near you means your position or, without it, the device's time zone for cities and the request's rough origin for Google's places. The places you use most are counted from the account's own entries, so they follow the account to every device.

Add on the timeline and Save in an open entry are the same floating button (`ActionButton` in `@ez/ui`) in the same place, so the thumb that starts an entry also ends it. On a phone, a touch screen narrower than 40rem, it is a round icon in the bottom corner; anywhere else it is at the bottom middle with its word. **Hand** in Settings picks the corner, right until you change it. The choice covers connect too when both are open in the same browser, signed out as well; an app on a home screen keeps its own. Save sits right above the keyboard on a phone, and the writing keeps room for it, so it never covers the line being written.

The trash icon at the top right of a saved entry deletes it, after asking. Deleting works offline and reaches the account's other devices with the next sync. The row stays in the database, marked as deleted, and an edit made later on another device brings the entry back rather than losing what was written. Photos no other entry shows go to the server's 30-day bin.

When closing an edited saved entry, Journey asks whether to discard unsaved changes. Cancel keeps the draft open; confirming discard closes the editor without changing the saved entry.

An open entry's info icon shows when it was created and last modified. Created is when it was really written, even for an entry about an earlier day, and only saving a change moves last modified; syncing never does.

To load 120 development-only sample entries into an empty anonymous local Journey store, open `http://localhost:1353/?demo=journey`. This seeding is disabled in production builds and does not overwrite existing local entries.

The API expects the Supabase `journey` schema to be exposed to PostgREST. Apply the SQL migration documented in [the API README](../api/README.md) before deploying Journey sync.
