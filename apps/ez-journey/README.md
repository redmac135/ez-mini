# ez journey

Journey is local-first. Entries are written to IndexedDB and remain available offline. Signing in prompts you to choose whether to claim entries created anonymously on this device. Signed-in entries sync through the Worker API and merge across devices by UUID. See the [API README](../api/README.md) for the sync and pagination contract.

Use Search to find saved entries across the full journal. The calendar marks dates with entries; browse months and years without changing the selected journal date, then select a day to jump to it and open its entry or an empty editor. The timeline loads nearby 30-entry pages as you scroll, and date jumps load the selected date with surrounding entries so scrolling can continue in either direction.

A new entry or quick photo starts with the city you are in once location is allowed. Journey looks for up to 10 seconds, asking again when the browser says no although it is allowed (Windows asks for itself after the browser does). One failure turns off **Automatically set location** in Settings, a switch kept on each device, and says "Automatic location off", so it doesn't try by itself again. Only the switch turns it back on. A place you picked or removed is never replaced by a late answer.

The place picker runs the same look-up with **Use my location**, and says "Failed to get location." when it can't. Typing searches the places you use, then cities: about 7,300 on the device, also offline, and the API's fuller list online, both without an account. Signed in, Google's places join them. The places you use most are counted from the account's own entries, so they follow the account to every device.

When closing an edited saved entry, Journey asks whether to discard unsaved changes. Cancel keeps the draft open; confirming discard closes the editor without changing the saved entry.

An open entry's info icon shows when it was created and last modified. Created is when it was really written, even for an entry about an earlier day, and only saving a change moves last modified; syncing never does.

To load 120 development-only sample entries into an empty anonymous local Journey store, open `http://localhost:1353/?demo=journey`. This seeding is disabled in production builds and does not overwrite existing local entries.

The API expects the Supabase `journey` schema to be exposed to PostgREST. Apply the SQL migration documented in [the API README](../api/README.md) before deploying Journey sync.
