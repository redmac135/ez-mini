# Backups

Every night `backup.yml` backs up the database and the photos. A release that changes the database makes one more backup just before the change.

| What                              | How often                               | Where in the `ez-mini-backups` bucket | Kept for                |
| --------------------------------- | --------------------------------------- | ------------------------------------- | ----------------------- |
| Database: every app, and accounts | Nightly                                 | `nightly-backups/<day>/<run>/`        | 90 days                 |
| Database, before a migration      | Each release with a migration           | `migration-backups/<run>/`            | 90 days                 |
| Photos in journey, not the bin    | New photos nightly, a full copy monthly | `photo-backups/<month>/`              | This month and the last |

`scripts/r2-backup.mjs prune` deletes the old ones, after the night's own backup is stored. However old they are, the newest 14 nights and the newest month of photos always stay, and nothing is deleted from the database's backups until there are 14 nights. So a schedule that stopped can't delete the last backups.

## What a database backup holds

`scripts/db-export.mjs` makes two `pg_dump` files from one snapshot: the five app schemas and the migration ledger whole (rows, constraints, indexes, rules, triggers, functions and grants), and the rows of `auth.users` and `auth.identities`. It doesn't hold sessions, so people sign in again after a full restore. It stops on a schema that it doesn't know, so a new app can't be left out without anyone noticing: add the schema to `APP_SCHEMAS` in `scripts/db-restore.mjs`.

The dumps are plain SQL data inside PostgreSQL's own format, compressed and then encrypted to the certificate in `BACKUP_PUBLIC_CERT`. Compression comes first, because encrypted data doesn't shrink. Backups made before 2027 are JSON, hold only Blank, and restore only with the scripts at the release tag that made them.

With `--verify`, as CI runs it, the script restores each backup into a throwaway PostgreSQL without a network and compares every table's row count before the backup is stored. So every backup that is kept has been restored once.

Photos are copied as they are, from one private bucket to another. They aren't encrypted with the certificate.

## Restoring

You need the private key for `BACKUP_PUBLIC_CERT`. It is not on GitHub, and nobody can open a backup without it.

1. Download `nightly.cms` from the R2 bucket.
2. Make an empty PostgreSQL 17 database, or a new Supabase project, and set `DATABASE_URL` to it.
3. Run `node scripts/db-restore.mjs --input nightly.cms --key-file <private.key>`. Add `--disposable` for a plain PostgreSQL without Supabase's roles and `auth` tables.

The script refuses a database that already has any of the apps' schemas, so it can't overwrite live data. To bring back a few rows, restore into an empty database and copy them across. To bring back photos, copy the month's folder to the photos bucket.

Do this once by hand with the real key, and again after the key changes: the nightly check proves that the dump restores, not that you still have the key.

## When a night fails

The run opens an issue, **The nightly backup failed**, assigned to the repository's owner, and closes it when a later night works. GitHub turns off schedules in a repository that had no activity for 60 days; **Actions > Nightly backup > Enable workflow** turns it back on.

## Settings this needs

An environment named `nightly-backup`, limited to the `dev` branch and without reviewers, with:

- Secret `BACKUP_DATABASE_URL`: the session pooler connection string of a login that can only read.
- Secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`: an R2 token with read and write on `ez-mini-backups` and `ez-mini-photos`. Cloudflare gives one token the same rights on each bucket it names. The script only reads the photos bucket.
- Variables `R2_BUCKET`, `BACKUP_PUBLIC_CERT` and, if `production-database` has it, `SUPABASE_DB_CA_CERT`: the same values as there.

The login, made once in Supabase's SQL editor with a password of your own:

```sql
create role backup_reader login bypassrls password '<a long random password>';
grant pg_read_all_data to backup_reader;
```

## Storage budget

R2's free allowance is 10 GB, shared by everything on the account. `scripts/r2-backup.mjs store` lists the whole bucket before it uploads and stops when the total would pass 5,000,000,000 bytes, so a release stops before it migrates. `photos` stops when a copy of the photos would pass its own limit in the script. Neither check sees other buckets, and a budget alert in Cloudflare only notifies. After an upload the script reads the stored size back and fails on a mismatch.
