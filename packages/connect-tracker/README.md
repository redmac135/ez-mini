# connect-tracker (prototype)

Reads your one-to-one chats on WhatsApp, Instagram, Discord, iMessage and Telegram through
[Beeper](https://www.beeper.com) and proposes check-ins for connect: one **pending**
interaction per person per day, for you to confirm or dismiss. App exports can fill in older
history. It is not wired into the connect app yet, and nothing here runs on a schedule.

## What counts

- A conversation is a run of messages with no quiet gap over 12 hours, filed under the local
  day it started (`America/Toronto` by default).
- It counts when both of you wrote at least once and there are 2+ messages in all. Story
  replies, reactions and notices (missed calls, deleted messages, bridge notices) are left
  out first, so a story reply with a reaction back doesn't count, but a story reply that
  turns into a chat does.
- Group chats are skipped. Email isn't read at all.
- Several apps on the same day become one check-in; its channel is the app with most messages.
- On a first import, chats in the last 30 days are all proposed; before that only each
  person's latest one is, so "last talked" is right without a pile of old cards.
- A day you already logged by hand, or a proposal that already exists (pending, confirmed
  or dismissed), gets nothing new.

## What is kept

Only a time, a side (you or them) and a kind for each message. Beeper's API sends message
text along with each message; the reader checks it only for Instagram story-reply wording and
then drops it, so no text is stored, logged or sent anywhere. The proposal's note is a count,
such as `5 messages on WhatsApp`.

Records match connect's `interaction` shape with `source: 'auto'` and `status: 'pending'`.
Ids are deterministic (UUID v5 of contact + day), so running twice never makes duplicates.

## Reading chats through Beeper

Beeper's bridges (the open-source [mautrix](https://github.com/mautrix) bridges) connect each
app's account into one inbox. There are two ways for the tracker to read it.

**1. Beeper Desktop's local API (built here).** Beeper Desktop serves a local REST API at
`http://localhost:23373`. You create a token in Settings > Integrations > Approved
connections, and the tracker lists one-to-one chats active in the window, then each chat's
messages (`isSender`, `timestamp`, `type`). It covers WhatsApp, Instagram, Discord and
Telegram on any computer, and iMessage only on a Mac. The app must be running, and the
tracker runs on the same computer. Beeper notes that a newly added account may only have
recent history, which is what the export readers below are for. The Desktop app itself is
Beeper's own, not open source as far as I can tell; its bridges are.

**2. Self-hosted bridges on a Pi (not built).** Beeper's `bbctl` runs the same bridges on
Linux arm64 (`sh-whatsapp`, `sh-meta` for Instagram, `sh-discord`). They hand messages to
Beeper's server end-to-end encrypted, so the tracker would have to be a Matrix client holding
encryption keys, or read each bridge's own database, which as far as I know records message ids, senders and
times. This is the way to run it headless on pear or blueberry, but it is more to set up and
run, and iMessage still needs a Mac.

| App       | Bridge                     | Risk                                                                                            |
| --------- | -------------------------- | ----------------------------------------------------------------------------------------------- |
| WhatsApp  | linked device (whatsmeow)  | Unofficial client, against WhatsApp's terms. Bans are rare for normal use, but possible.        |
| Instagram | web session (mautrix-meta) | Meta can flag the sign-in, ask for verification or lock the account for a while.                |
| Discord   | your user account          | Automating a user account is against Discord's terms. Enforcement against Beeper users is rare. |
| iMessage  | Messages on a Mac          | Reads the Mac's own Messages, so no account risk, but a Mac has to stay on.                     |
| Telegram  | official client API        | Allowed by Telegram.                                                                            |

Reading is lower risk than sending; the tracker never sends anything.

## Export readers (for older history)

- **WhatsApp:** Export chat (without media) `.txt`, iPhone or Android, any date style.
- **Instagram:** Accounts Center > Download your information (JSON); Meta's mangled text is
  repaired.
- **Discord:** the data package; it only has your own messages, so a day counts at 3+ of
  yours and the note says only your side was seen.
- **iMessage:** `~/Library/Messages/chat.db` on a Mac, or `sms.db` from an iPhone backup;
  dates, sides and tapback flags only.

Contacts are matched by a saved channel first (phone, email, Instagram, Discord or Telegram
handle), then by full name only when exactly one contact has it. People who aren't contacts
are listed by how the app names them, so they can be added.

## Try it

```sh
pnpm --filter @ez/connect-tracker test

# Dry run on the made-up export fixtures; writes the proposals and the unmatched list
node --disable-warning=ExperimentalWarning packages/connect-tracker/src/cli.ts \
  --records packages/connect-tracker/tests/fixtures/records.json \
  --whatsapp packages/connect-tracker/tests/fixtures/whatsapp \
  --instagram packages/connect-tracker/tests/fixtures/instagram \
  --discord packages/connect-tracker/tests/fixtures/discord \
  --since 2026-11-01 --out /tmp/proposals.json

# Against Beeper Desktop on this computer
BEEPER_ACCESS_TOKEN=... node --disable-warning=ExperimentalWarning \
  packages/connect-tracker/src/cli.ts --records records.json --beeper --out /tmp/proposals.json
```

`--api URL` reads records from the connect sync API and `--push` sends the proposals; both
need a signed-in browser device's id and session id in `CONNECT_DEVICE_ID` /
`CONNECT_SESSION_ID`. Needs Node 22.18+ (TypeScript type stripping; `node:sqlite` for
iMessage).

## Wiring into connect later

1. **Confirm screen:** show pending `auto` interactions (the round 1 "Detected" mockup) with
   Confirm (status → confirmed) and Dismiss (status → dismissed). The app already ignores
   pending ones when working out who is due, so nothing changes until this exists.
2. **A credential for the tracker:** the connect API signs in with browser cookies. Add a
   per-account tracker token (made in the app, revocable) that may only write
   `source: 'auto'`, `status: 'pending'` interactions.
3. **Where it runs:** first on the computer that runs Beeper Desktop (a Mac, for iMessage),
   as a launchd job every hour or so. Later, if you want it off the Mac, the self-hosted
   bridges on a Pi through fruit-market, with the tracker beside them.
4. **Summaries:** the note is a message count. A real one-line summary means reading
   message text, ideally on the computer that already has it.
