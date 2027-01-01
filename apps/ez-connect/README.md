# ez-connect

A contacts app that helps you keep in touch. It is local-first: contacts and the check-ins and meetups you log are written to IndexedDB (`connect` database) and work offline. Signed in, they sync through the Worker API (`/v1/connect/records`) and merge across devices record by record, the newer edit winning. Signing in offers to add contacts saved while signed out to the account.

- **Contacts:** add people by hand with a company, how you met, a city picked from a searchable list (its time zone comes with it and can be changed) and every way to reach them (WhatsApp, Instagram, Discord, phone, email, iMessage, Telegram, other). Each channel shows its service icon; tap the icon to change the kind or remove it, drag rows to reorder, or drop a row on the remove zone. The first channel is the usual one: the contact page opens it with one tap, and a channel with no reliable link, such as a Discord username, is copied instead.
- **Keep in touch:** each person has a check-in goal (1, 3 or 6 months) and a meetup goal (6 months, 1 year or 2 years), or any "every N weeks, months or years", or off. The defaults are 3 months and 1 year. Any logged check-in or meetup counts as a check-in; only meetups count for the meetup goal. With nothing logged, goals run from the day the contact was added.
- **Views:** the menu at top left opens a side panel with Contacts and Map. The contact list sorts A–Z by last name (letter sections and a jump strip), by due date (overdue first) or by distance from you (grouped by city; your location comes from the browser or a city you pick). Overdue people get an amber dot, and a card on top opens Catch up, where Done logs a check-in for today and Snooze hides them for a week. The map puts a pin on each city with how many people live there; tap one to list them.
- **Search:** finds people by first or last name, city or company, with All, Name, City and Company filters. Tapping a matching city or company narrows the results to it.
- **Logging:** the Add button opens Log a check-in, Log a meetup and New contact; press and slide to an option to pick it in one move. On a phone it is a plus in the bottom corner, and **Hand** in Settings picks the side, shared with journey; see the [journey README](../ez-journey/README.md). A check-in records who (one or more people), how (a service, a call, video or in person), when and a note; an in-person check-in does not count as a meetup. Log a meetup takes names with autocomplete and suggests people you usually see together. A typed name that is not a contact yet becomes one.
- **Details:** birthday (year optional), notes and a timeline of every check-in and meetup.

The city list and the world map are built from [Natural Earth](https://www.naturalearthdata.com/) (public domain) by `scripts/generate-places.py`; the city list loads on first use, so startup never waits for it. Service icons are from [Simple Icons](https://simpleicons.org/) (CC0).

Interactions carry `source` (`manual` or `auto`) and `status` (`confirmed`, `pending` or `dismissed`). Only confirmed interactions count, so a later message-tracking service can add `auto` interactions for you to confirm.

Run it with `pnpm --filter @ez/apps-connect dev` (port 1355). It installs as a PWA and opens offline ([docs/offline-and-updates.md](../../docs/offline-and-updates.md)).

The API needs `supabase/migrations/20261221000000_connect_records.sql` applied and the `connect` schema added to Supabase's **Exposed schemas**; see the [API README](../api/README.md).
