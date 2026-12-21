# connect-tracker (prototype)

Reads chats from WhatsApp, Instagram, Discord, iMessage and email and proposes check-ins for
connect: one **pending** interaction per person per day, for you to confirm or dismiss. It is
not wired into the connect app yet, and nothing in this package runs on its own schedule.

## What counts

- A conversation is a run of messages with no quiet gap over 12 hours (96 for email). It is
  filed under the local day it started (`America/Toronto` by default).
- It counts when both of you wrote at least once and there are 2+ messages in all. Story
  replies, reactions and app notices (missed calls, deleted messages, encryption notices)
  are left out first, so a story reply with a reaction back doesn't count, but a story reply
  that turns into a chat does.
- Group chats, newsletters, no-reply mail and mail to several people are skipped.
- Several apps on the same day become one check-in; its channel is the app with most messages.
- On a first import, chats in the last 30 days are all proposed; before that only each
  person's latest one is, so "last talked" is right without a pile of old cards.
- A day you already logged by hand, or a proposal that already exists (pending, confirmed
  or dismissed), gets nothing new.

## What is kept

Only a time, a side (you or them) and a kind for each message. No message text is read into
the tracker's data or written anywhere. The proposal's note is a count, such as
`5 messages on WhatsApp`; `--email-subjects` uses an email's subject line instead.

Records match connect's `interaction` shape with `source: 'auto'` and `status: 'pending'`.
Ids are deterministic (UUID v5 of contact + day), so running twice never makes duplicates.

## How each app is read

| App       | How                                                                                         | Limits                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp  | Export chat (without media) `.txt`, iPhone or Android, any date style                       | No API for personal accounts. Export is one chat at a time. Unofficial linked-device bridges (whatsmeow, Baileys) could automate it, at a ban risk. |
| Instagram | Accounts Center > Download your information, JSON                                           | The messaging API only serves professional accounts. Downloads are manual. Story-reply wording comes from known exports; check against a real one.  |
| Discord   | Data package (Settings > Data & Privacy > Request data)                                     | Has only the messages you sent, so a day counts at 3+ of yours and the note says so. Bots can't read DMs; user-token tools break Discord's terms.   |
| iMessage  | `~/Library/Messages/chat.db` on a Mac (Full Disk Access), or `sms.db` from an iPhone backup | Needs a Mac signed in to Messages for live use. Reads dates, sides and tapback flags only; never `text`.                                            |
| Email     | mbox (Google Takeout, Thunderbird) or `.eml` files, headers only                            | Live mail would use the Gmail API (Google Cloud OAuth client), IMAP with an app password, or Microsoft Graph, all feeding the same header parser.   |

Contacts are matched by a saved channel first (phone, email, Instagram handle, Discord
username or id), then by full name only when exactly one contact has it. People who aren't
contacts are listed by how the app names them, so they can be added.

## Try it

```sh
pnpm --filter @ez/connect-tracker test

# Dry run on the made-up fixtures; writes the proposals and the unmatched list
node --disable-warning=ExperimentalWarning packages/connect-tracker/src/cli.ts \
  --records packages/connect-tracker/tests/fixtures/records.json \
  --whatsapp packages/connect-tracker/tests/fixtures/whatsapp \
  --instagram packages/connect-tracker/tests/fixtures/instagram \
  --discord packages/connect-tracker/tests/fixtures/discord \
  --email packages/connect-tracker/tests/fixtures/email --me alex.rivera@example.com \
  --since 2026-11-01 --out /tmp/proposals.json
```

`--api URL` reads records from the sync API and `--push` sends the proposals; both need a
signed-in browser device's id and session id in `CONNECT_DEVICE_ID` / `CONNECT_SESSION_ID`.
Needs Node 22.18+ (TypeScript type stripping; `node:sqlite` for iMessage).

## Wiring into connect later

1. **Confirm screen:** show pending `auto` interactions (the round 1 "Detected" mockup) with
   Confirm (status → confirmed) and Dismiss (status → dismissed). The app already ignores
   pending ones when working out who is due, so nothing changes until this exists.
2. **A credential for the tracker:** the API signs in with browser cookies. Add a per-account
   tracker token (made in the app, revocable) that may only write `source: 'auto'`,
   `status: 'pending'` interactions, instead of copying a browser session.
3. **Where it runs:** iMessage needs a Mac, so a small Mac helper (launchd job) that reads
   `chat.db` and posts proposals. Email can run anywhere with an OAuth or IMAP credential,
   for example as a service on a Pi. WhatsApp, Instagram and Discord stay export-based unless
   you accept an unofficial bridge's ban risk; the app could take an upload of the export.
4. **Summaries:** the note is a message count today. A real one-line summary means reading
   message text, ideally on the device that has it.
