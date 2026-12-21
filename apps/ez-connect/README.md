# ez connect

A contacts app that helps you keep in touch. It is local-first: contacts and the check-ins and meetups you log are written to IndexedDB (`connect` database) and work offline. Signed in, they sync through the Worker API (`/v1/connect/records`) and merge across devices record by record, the newer edit winning. Signing in offers to add contacts saved while signed out to the account.

- **Contacts:** add people by hand with every way to reach them (WhatsApp, Instagram, Discord, phone, email, iMessage, Telegram, other) and pin the usual one. The contact page opens it with one tap; a channel with no reliable link, such as a Discord username, is copied instead.
- **Keep in touch:** each person has a check-in goal and a meetup goal (every 3 months and once a year by default, either can be off). Any logged check-in or meetup counts as a check-in; only meetups count for the meetup goal. With nothing logged, goals run from the day the contact was added.
- **List:** A–Z by last name in letter sections with a jump strip, or Next up (overdue first, then soonest due). Overdue people get an amber dot, and a card on top opens Catch up, where Done logs a check-in for today and Snooze hides them for a week. Reminders are in the app only.
- **Logging:** Log meetup takes names with autocomplete and suggests people you usually see together, from past meetups (there are no saved groups). A typed name that is not a contact yet becomes one. Log check-in on a contact records how you talked and a one-line note.
- **Details:** birthday (year optional), city, time zone (guessed from the city), notes and a timeline of every check-in and meetup.

Interactions carry `source` (`manual` or `auto`) and `status` (`confirmed`, `pending` or `dismissed`). Only confirmed interactions count, so a later message-tracking service can add `auto` interactions for you to confirm.

Run it with `pnpm --filter @ez/apps-connect dev` (port 1355). It installs as a PWA: the service worker caches the app shell for offline starts.

The API needs `supabase/migrations/20261221000000_connect_records.sql` applied and the `connect` schema added to Supabase's **Exposed schemas**; see the [API README](../api/README.md).
