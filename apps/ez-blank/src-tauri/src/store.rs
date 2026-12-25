//! Blank's pages on this computer: one SQLite file. This is the app's side of `LocalStore`
//! (src/lib/blank/local-store.ts), which says what each operation means; the web app keeps the
//! same records in IndexedDB. Every operation is one transaction.
//!
//! A page record is kept as the JSON the app gave, so a field added to it needs no migration.

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::path::Path;

/// Each step takes the file from the version before it to its own. Never change a released step.
const MIGRATIONS: &[&str] = &["
CREATE TABLE pages (
    scope TEXT NOT NULL,
    id TEXT NOT NULL,
    meta TEXT NOT NULL,
    PRIMARY KEY (scope, id)
) WITHOUT ROWID;
CREATE TABLE updates (
    key INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    page_id TEXT NOT NULL,
    pending INTEGER NOT NULL,
    bytes BLOB NOT NULL
);
CREATE INDEX updates_page ON updates (scope, page_id);
CREATE INDEX updates_pending ON updates (scope, page_id) WHERE pending = 1;
CREATE TABLE settings (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (scope, key)
) WITHOUT ROWID;
"];

type Meta = Map<String, Value>;
/// What an operation answers: JSON, and the bytes it refers to in order.
pub type Answer = (Value, Vec<Vec<u8>>);

#[derive(Debug, Deserialize)]
pub struct Merged {
    keys: Vec<i64>,
    pending: bool,
}

/// A change to a page record: fields to set, and fields to take out.
#[derive(Debug, Default, Deserialize)]
pub struct Patch {
    #[serde(default)]
    set: Meta,
    #[serde(default)]
    unset: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Operation {
    LoadScope {
        scope: String,
        after_key: Option<i64>,
    },
    LoadPage {
        scope: String,
        id: String,
    },
    ListPages {
        scope: String,
    },
    GetMeta {
        scope: String,
        id: String,
    },
    GetStatus {
        scope: String,
        id: String,
    },
    AddLocalUpdate {
        scope: String,
        id: String,
        now: String,
        create: Option<Meta>,
    },
    AddRemoteUpdates {
        scope: String,
        id: String,
        head_seq: String,
        after_seq: Option<String>,
        #[serde(default)]
        patch: Patch,
    },
    PutMeta {
        meta: Meta,
    },
    PutLinkMeta {
        meta: Meta,
    },
    UpdateMeta {
        scope: String,
        id: String,
        patch: Patch,
    },
    RemovePage {
        scope: String,
        id: String,
    },
    ResetPage {
        scope: String,
        id: String,
        patch: Patch,
    },
    PendingPageIds {
        scope: String,
    },
    ReadPending {
        scope: String,
        id: String,
    },
    MarkPushed {
        scope: String,
        id: String,
        keys: Vec<i64>,
    },
    /// Puts merged updates in the place of the ones they were merged from.
    ReplaceUpdates {
        scope: String,
        id: String,
        merged: Vec<Merged>,
    },
    MovePages {
        from: String,
        to: String,
        ids: Vec<String>,
    },
    DeleteScope {
        scope: String,
    },
    GetSetting {
        scope: String,
        key: String,
    },
    PutSetting {
        scope: String,
        key: String,
        value: Value,
    },
}

pub struct Store {
    db: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(directory) = path.parent() {
            std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        }
        Self::prepare(Connection::open(path).map_err(text)?).map_err(|error| error.to_string())
    }

    fn prepare(mut db: Connection) -> Result<Self, Box<dyn std::error::Error>> {
        // A write-ahead log keeps a save to one short append. It is safe against the app or
        // the system stopping at any point.
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "synchronous", "NORMAL")?;
        let version: u32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        let version = version as usize;
        if version > MIGRATIONS.len() {
            return Err("These pages were saved by a newer version of Blank.".into());
        }
        for (index, step) in MIGRATIONS.iter().enumerate().skip(version) {
            let change = db.transaction()?;
            change.execute_batch(step)?;
            change.pragma_update(None, "user_version", index as u32 + 1)?;
            change.commit()?;
        }
        Ok(Self { db })
    }

    pub fn run(&mut self, operation: Operation, blobs: &[&[u8]]) -> Result<Answer, String> {
        let change = self.db.transaction().map_err(text)?;
        let answer = perform(&change, operation, blobs).map_err(text)?;
        change.commit().map_err(text)?;
        Ok(answer)
    }

    pub fn setting(&self, scope: &str, key: &str) -> Option<Value> {
        read_setting(&self.db, scope, key).ok().flatten()
    }

    pub fn put_setting(&mut self, scope: &str, key: &str, value: Value) -> Result<(), String> {
        let (scope, key) = (scope.into(), key.into());
        self.run(Operation::PutSetting { scope, key, value }, &[])
            .map(|_| ())
    }
}

fn text(error: rusqlite::Error) -> String {
    error.to_string()
}

fn only(value: Value) -> Answer {
    (value, Vec::new())
}

fn perform(db: &Transaction, operation: Operation, blobs: &[&[u8]]) -> rusqlite::Result<Answer> {
    match operation {
        Operation::LoadScope { scope, after_key } => load_scope(db, &scope, after_key.unwrap_or(0)),
        Operation::LoadPage { scope, id } => {
            let Some(meta) = read_meta(db, &scope, &id)? else {
                return Ok(only(Value::Null));
            };
            let (updates, bytes) = page_updates(db, &scope, &id, false)?;
            let pending = updates
                .iter()
                .any(|update| update["pending"] == json!(true));
            Ok((
                json!({ "meta": meta, "updates": updates, "pending": pending }),
                bytes,
            ))
        }
        Operation::ListPages { scope } => Ok(only(Value::Array(list_metas(db, &scope)?))),
        Operation::GetMeta { scope, id } => Ok(only(json!(read_meta(db, &scope, &id)?))),
        Operation::GetStatus { scope, id } => {
            let Some(meta) = read_meta(db, &scope, &id)? else {
                return Ok(only(Value::Null));
            };
            let pending = pending_page_ids(db, &scope)?.contains(&id);
            Ok(only(json!({ "meta": meta, "pending": pending })))
        }
        Operation::AddLocalUpdate {
            scope,
            id,
            now,
            create,
        } => {
            let next = match read_meta(db, &scope, &id)? {
                Some(meta) if is_deleted(&meta) || meta.get("access") == Some(&json!("view")) => {
                    None
                }
                Some(mut meta) => {
                    move_forward(&mut meta, &now);
                    Some(meta)
                }
                None => create,
            };
            let Some(meta) = next else {
                return Ok(only(json!(false)));
            };
            write_meta(db, &scope, &id, &meta)?;
            add_updates(db, &scope, &id, true, blobs)?;
            Ok(only(json!(true)))
        }
        Operation::AddRemoteUpdates {
            scope,
            id,
            head_seq,
            after_seq,
            patch,
        } => {
            let Some(mut meta) = read_meta(db, &scope, &id)?.filter(|meta| !is_deleted(meta))
            else {
                return Ok(only(json!("gone")));
            };
            let held = string(&meta, "serverSeq").to_string();
            if after_seq.is_some_and(|expected| expected != held) {
                return Ok(only(json!("skipped")));
            }
            add_updates(db, &scope, &id, false, blobs)?;
            let updated_at = string(&meta, "updatedAt").to_string();
            apply(&mut meta, patch);
            move_forward(&mut meta, &updated_at);
            meta.insert("remote".into(), json!(true));
            let seq = if position(&held) >= position(&head_seq) {
                held
            } else {
                head_seq
            };
            meta.insert("serverSeq".into(), json!(seq));
            write_meta(db, &scope, &id, &meta)?;
            Ok(only(json!("stored")))
        }
        Operation::PutMeta { meta } => {
            write_meta(db, string(&meta, "scope"), string(&meta, "id"), &meta)?;
            Ok(only(Value::Null))
        }
        Operation::PutLinkMeta { mut meta } => {
            let (scope, id) = (
                string(&meta, "scope").to_string(),
                string(&meta, "id").to_string(),
            );
            if let Some(existing) = read_meta(db, &scope, &id)? {
                if !existing.contains_key("link") {
                    return Ok(only(json!(false)));
                }
                meta.insert("serverSeq".into(), json!(string(&existing, "serverSeq")));
            }
            write_meta(db, &scope, &id, &meta)?;
            Ok(only(json!(true)))
        }
        Operation::UpdateMeta { scope, id, patch } => {
            let Some(mut meta) = read_meta(db, &scope, &id)? else {
                return Ok(only(Value::Null));
            };
            apply(&mut meta, patch);
            write_meta(db, &scope, &id, &meta)?;
            Ok(only(Value::Object(meta)))
        }
        Operation::RemovePage { scope, id } => {
            db.prepare_cached("DELETE FROM pages WHERE scope = ?1 AND id = ?2")?
                .execute([&scope, &id])?;
            delete_updates(db, &scope, &id)?;
            Ok(only(Value::Null))
        }
        Operation::ResetPage { scope, id, patch } => {
            if let Some(mut meta) = read_meta(db, &scope, &id)? {
                delete_updates(db, &scope, &id)?;
                apply(&mut meta, patch);
                write_meta(db, &scope, &id, &meta)?;
            }
            Ok(only(Value::Null))
        }
        Operation::PendingPageIds { scope } => Ok(only(json!(pending_page_ids(db, &scope)?))),
        Operation::ReadPending { scope, id } => {
            let (updates, bytes) = page_updates(db, &scope, &id, true)?;
            let keys: Vec<&Value> = updates.iter().map(|update| &update["key"]).collect();
            Ok((json!(keys), bytes))
        }
        Operation::MarkPushed { scope, id, keys } => {
            let mut mark = db.prepare_cached(
                "UPDATE updates SET pending = 0 WHERE key = ?1 AND scope = ?2 AND page_id = ?3",
            )?;
            for key in keys {
                mark.execute(params![key, scope, id])?;
            }
            Ok(only(Value::Null))
        }
        Operation::ReplaceUpdates { scope, id, merged } => {
            let mut held = db.prepare_cached(
                "SELECT count(*) FROM updates
                 WHERE key = ?1 AND scope = ?2 AND page_id = ?3 AND pending = ?4",
            )?;
            for group in &merged {
                for key in &group.keys {
                    let count: i64 =
                        held.query_row(params![key, scope, id, group.pending], |row| row.get(0))?;
                    // The log changed since it was read; it stays as it is until the next time.
                    if count == 0 {
                        return Ok(only(json!(false)));
                    }
                }
            }
            let mut delete = db.prepare_cached("DELETE FROM updates WHERE key = ?1")?;
            for (group, bytes) in merged.iter().zip(blobs) {
                for key in &group.keys {
                    delete.execute([key])?;
                }
                add_updates(db, &scope, &id, group.pending, &[bytes])?;
            }
            Ok(only(json!(true)))
        }
        Operation::MovePages { from, to, ids } => {
            for id in ids {
                let Some(mut meta) = read_meta(db, &from, &id)? else {
                    continue;
                };
                if meta.contains_key("link") {
                    continue;
                }
                for (name, value) in [
                    ("scope", json!(to)),
                    ("access", json!("owner")),
                    ("remote", json!(false)),
                    ("serverSeq", json!("0")),
                    ("deletedAt", Value::Null),
                ] {
                    meta.insert(name.into(), value);
                }
                db.execute(
                    "DELETE FROM pages WHERE scope = ?1 AND id = ?2",
                    [&from, &id],
                )?;
                write_meta(db, &to, &id, &meta)?;
                // Stored again rather than changed: whoever read the other account up to some key
                // finds them after it.
                db.execute(
                    "INSERT INTO updates (scope, page_id, pending, bytes)
                     SELECT ?1, page_id, 1, bytes FROM updates
                     WHERE scope = ?2 AND page_id = ?3 ORDER BY key",
                    [&to, &from, &id],
                )?;
                delete_updates(db, &from, &id)?;
            }
            Ok(only(Value::Null))
        }
        Operation::DeleteScope { scope } => {
            for table in ["pages", "updates", "settings"] {
                db.execute(&format!("DELETE FROM {table} WHERE scope = ?1"), [&scope])?;
            }
            Ok(only(Value::Null))
        }
        Operation::GetSetting { scope, key } => {
            // Wrapped, so a setting that was never saved differs from one saved as null.
            Ok(only(match read_setting(db, &scope, &key)? {
                Some(value) => json!({ "value": value }),
                None => json!({}),
            }))
        }
        Operation::PutSetting { scope, key, value } => {
            db.prepare_cached(
                "INSERT INTO settings (scope, key, value) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO UPDATE SET value = excluded.value",
            )?
            .execute(params![scope, key, value.to_string()])?;
            Ok(only(Value::Null))
        }
    }
}

/// The pages with edits the server does not have.
fn pending_page_ids(db: &Connection, scope: &str) -> rusqlite::Result<Vec<String>> {
    db.prepare_cached("SELECT DISTINCT page_id FROM updates WHERE scope = ?1 AND pending = 1")?
        .query_map([scope], |row| row.get(0))?
        .collect()
}

/// Every page of an account with its updates stored after `after_key`, in one pass over each table.
fn load_scope(db: &Connection, scope: &str, after_key: i64) -> rusqlite::Result<Answer> {
    let unsent = pending_page_ids(db, scope)?;
    let mut pages: Vec<Value> = Vec::new();
    let mut position = std::collections::HashMap::new();
    for meta in list_metas(db, scope)? {
        let id = meta["id"].as_str().unwrap_or_default().to_string();
        let pending = unsent.contains(&id);
        position.insert(id, pages.len());
        pages.push(json!({ "meta": meta, "updates": [], "pending": pending }));
    }
    let mut bytes = Vec::new();
    // The + keeps SQLite on the table itself, which it can enter right after `after_key`.
    let mut query = db.prepare_cached(
        "SELECT page_id, key, pending, bytes FROM updates
         WHERE key > ?1 AND +scope = ?2 ORDER BY key",
    )?;
    let mut rows = query.query(params![after_key, scope])?;
    while let Some(row) = rows.next()? {
        let page_id: String = row.get(0)?;
        let Some(&index) = position.get(&page_id) else {
            continue;
        };
        let update = json!({
            "key": row.get::<_, i64>(1)?,
            "pending": row.get::<_, bool>(2)?,
            "blob": bytes.len(),
        });
        bytes.push(row.get::<_, Vec<u8>>(3)?);
        if let Some(updates) = pages[index]["updates"].as_array_mut() {
            updates.push(update);
        }
    }
    Ok((Value::Array(pages), bytes))
}

fn page_updates(
    db: &Connection,
    scope: &str,
    id: &str,
    pending_only: bool,
) -> rusqlite::Result<(Vec<Value>, Vec<Vec<u8>>)> {
    let mut updates = Vec::new();
    let mut bytes = Vec::new();
    let mut query = db.prepare_cached(
        "SELECT key, pending, bytes FROM updates
         WHERE scope = ?1 AND page_id = ?2 AND pending >= ?3 ORDER BY key",
    )?;
    let mut rows = query.query(params![scope, id, pending_only])?;
    while let Some(row) = rows.next()? {
        updates.push(json!({
            "key": row.get::<_, i64>(0)?,
            "pending": row.get::<_, bool>(1)?,
            "blob": bytes.len(),
        }));
        bytes.push(row.get(2)?);
    }
    Ok((updates, bytes))
}

fn list_metas(db: &Connection, scope: &str) -> rusqlite::Result<Vec<Value>> {
    db.prepare_cached("SELECT meta FROM pages WHERE scope = ?1 ORDER BY id")?
        .query_map([scope], |row| row.get(0))?
        .collect()
}

fn read_meta(db: &Connection, scope: &str, id: &str) -> rusqlite::Result<Option<Meta>> {
    let value: Option<Value> = db
        .prepare_cached("SELECT meta FROM pages WHERE scope = ?1 AND id = ?2")?
        .query_row([scope, id], |row| row.get(0))
        .optional()?;
    Ok(match value {
        Some(Value::Object(meta)) => Some(meta),
        _ => None,
    })
}

fn write_meta(db: &Connection, scope: &str, id: &str, meta: &Meta) -> rusqlite::Result<()> {
    db.prepare_cached(
        "INSERT INTO pages (scope, id, meta) VALUES (?1, ?2, ?3)
         ON CONFLICT DO UPDATE SET meta = excluded.meta",
    )?
    .execute(params![scope, id, Value::Object(meta.clone())])?;
    Ok(())
}

fn add_updates(
    db: &Connection,
    scope: &str,
    id: &str,
    pending: bool,
    blobs: &[&[u8]],
) -> rusqlite::Result<()> {
    let mut insert = db.prepare_cached(
        "INSERT INTO updates (scope, page_id, pending, bytes) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for bytes in blobs {
        insert.execute(params![scope, id, pending, bytes])?;
    }
    Ok(())
}

fn delete_updates(db: &Connection, scope: &str, id: &str) -> rusqlite::Result<()> {
    db.prepare_cached("DELETE FROM updates WHERE scope = ?1 AND page_id = ?2")?
        .execute([scope, id])?;
    Ok(())
}

fn read_setting(db: &Connection, scope: &str, key: &str) -> rusqlite::Result<Option<Value>> {
    let value: Option<String> = db
        .prepare_cached("SELECT value FROM settings WHERE scope = ?1 AND key = ?2")?
        .query_row([scope, key], |row| row.get(0))
        .optional()?;
    Ok(value.and_then(|value| serde_json::from_str(&value).ok()))
}

fn string<'a>(meta: &'a Meta, name: &str) -> &'a str {
    meta.get(name).and_then(Value::as_str).unwrap_or_default()
}

fn is_deleted(meta: &Meta) -> bool {
    meta.get("deletedAt").is_some_and(|value| !value.is_null())
}

/// The server's log position, which it sends as text because it can outgrow a JSON number.
fn position(seq: &str) -> u128 {
    seq.parse().unwrap_or(0)
}

fn apply(meta: &mut Meta, patch: Patch) {
    for name in patch.unset {
        meta.remove(&name);
    }
    // Where a record is stays with the operation, never with a patch.
    meta.extend(
        patch
            .set
            .into_iter()
            .filter(|(name, _)| name != "scope" && name != "id"),
    );
}

/// Moves a page's time of change to `at`, never back.
fn move_forward(meta: &mut Meta, at: &str) {
    if string(meta, "updatedAt") < at {
        meta.insert("updatedAt".into(), json!(at));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Store {
        Store::prepare(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn run(store: &mut Store, operation: Value, blobs: &[&[u8]]) -> Answer {
        store
            .run(serde_json::from_value(operation).unwrap(), blobs)
            .unwrap()
    }

    fn page(scope: &str, id: &str) -> Value {
        json!({
            "scope": scope, "id": id, "access": "owner", "createdAt": "2026-01-01",
            "updatedAt": "2026-01-01", "deletedAt": null, "remote": false, "serverSeq": "0"
        })
    }

    fn save(store: &mut Store, scope: &str, id: &str, now: &str, bytes: &[u8]) -> Value {
        run(
            store,
            json!({ "op": "addLocalUpdate", "scope": scope, "id": id, "now": now, "create": page(scope, id) }),
            &[bytes],
        )
        .0
    }

    #[test]
    fn a_file_keeps_its_pages_when_opened_again() {
        let directory = std::env::temp_dir().join(format!("blank-store-{}", std::process::id()));
        let path = directory.join("nested").join("blank.db");
        save(
            &mut Store::open(&path).unwrap(),
            "a",
            "1",
            "2026-01-02",
            b"one",
        );
        save(
            &mut Store::open(&path).unwrap(),
            "a",
            "1",
            "2026-01-02",
            b"two",
        );
        let mut store = Store::open(&path).unwrap();
        let (pages, bytes) = run(&mut store, json!({ "op": "loadScope", "scope": "a" }), &[]);
        assert_eq!(pages[0]["meta"]["updatedAt"], "2026-01-02");
        assert_eq!(pages[0]["updates"][0]["pending"], true);
        assert_eq!(bytes, [b"one", b"two"]);
        drop(store);

        // A file from a newer Blank is left alone.
        let db = Connection::open(&path).unwrap();
        db.pragma_update(None, "user_version", MIGRATIONS.len() as u32 + 1)
            .unwrap();
        drop(db);
        assert!(Store::open(&path).err().unwrap().contains("newer version"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_save_never_brings_back_a_deleted_page_or_moves_time_back() {
        let mut store = memory();
        assert_eq!(save(&mut store, "a", "1", "2026-01-01", b"w"), true);
        assert_eq!(save(&mut store, "a", "1", "2026-01-03", b"x"), true);
        assert_eq!(save(&mut store, "a", "1", "2026-01-02", b"y"), true);
        let read = json!({ "op": "getMeta", "scope": "a", "id": "1" });
        assert_eq!(run(&mut store, read, &[]).0["updatedAt"], "2026-01-03");
        run(
            &mut store,
            json!({ "op": "updateMeta", "scope": "a", "id": "1", "patch": { "set": { "deletedAt": "2026-01-04" } } }),
            &[],
        );
        assert_eq!(save(&mut store, "a", "1", "2026-01-05", b"z"), false);
        let load = json!({ "op": "loadPage", "scope": "a", "id": "1" });
        assert_eq!(run(&mut store, load, &[]).1.len(), 3);
        let missing = json!({ "op": "addLocalUpdate", "scope": "a", "id": "2", "now": "2026", "create": null });
        assert_eq!(run(&mut store, missing, &[b"q"]).0, false);
    }

    #[test]
    fn an_update_from_the_server_is_stored_once_and_its_position_only_grows() {
        let mut store = memory();
        save(&mut store, "a", "1", "2026-01-02", b"mine");
        let remote = |after: &str, head: &str| json!({ "op": "addRemoteUpdates", "scope": "a", "id": "1", "headSeq": head, "afterSeq": after });
        assert_eq!(run(&mut store, remote("0", "9"), &[b"nine"]).0, "stored");
        assert_eq!(run(&mut store, remote("0", "9"), &[b"nine"]).0, "skipped");
        // Ten is after nine, though not as text.
        assert_eq!(run(&mut store, remote("9", "10"), &[b"ten"]).0, "stored");
        let older = json!({ "op": "addRemoteUpdates", "scope": "a", "id": "1", "headSeq": "3" });
        assert_eq!(run(&mut store, older, &[]).0, "stored");
        let read = json!({ "op": "getMeta", "scope": "a", "id": "1" });
        assert_eq!(run(&mut store, read, &[]).0["serverSeq"], "10");
        let pending = json!({ "op": "readPending", "scope": "a", "id": "1" });
        assert_eq!(run(&mut store, pending, &[]).1, [b"mine"]);
        let gone = json!({ "op": "addRemoteUpdates", "scope": "a", "id": "none", "headSeq": "1" });
        assert_eq!(run(&mut store, gone, &[b"x"]).0, "gone");
    }

    #[test]
    fn merging_the_log_gives_up_when_the_log_moved_on() {
        let mut store = memory();
        save(&mut store, "a", "1", "2026", b"a");
        save(&mut store, "a", "1", "2026", b"b");
        let load = json!({ "op": "loadPage", "scope": "a", "id": "1" });
        let page = run(&mut store, load.clone(), &[]).0;
        let keys: Vec<i64> = [0, 1]
            .map(|at| page["updates"][at]["key"].as_i64().unwrap())
            .into();
        let merge = json!({
            "op": "replaceUpdates", "scope": "a", "id": "1",
            "merged": [{ "keys": keys, "pending": true }]
        });
        let pushed = json!({ "op": "markPushed", "scope": "a", "id": "1", "keys": [keys[0]] });
        run(&mut store, pushed, &[]);
        assert_eq!(run(&mut store, merge.clone(), &[b"ab"]).0, false);
        assert_eq!(run(&mut store, load.clone(), &[]).1, [b"a", b"b"]);
        save(&mut store, "b", "1", "2026", b"other account");
        run(
            &mut store,
            json!({ "op": "movePages", "from": "a", "to": "c", "ids": ["1"] }),
            &[],
        );
        let moved = json!({ "op": "loadPage", "scope": "c", "id": "1" });
        let page = run(&mut store, moved.clone(), &[]).0;
        let keys = [0, 1].map(|at| page["updates"][at]["key"].clone());
        let merge = json!({
            "op": "replaceUpdates", "scope": "c", "id": "1",
            "merged": [{ "keys": keys, "pending": true }]
        });
        assert_eq!(run(&mut store, merge, &[b"ab"]).0, true);
        assert_eq!(run(&mut store, moved, &[]).1, [b"ab"]);
        assert_eq!(run(&mut store, load, &[]).0, Value::Null);
    }

    #[test]
    fn a_failed_operation_changes_nothing() {
        let mut store = memory();
        store.db.execute_batch("DROP TABLE updates").unwrap();
        let save = json!({ "op": "addLocalUpdate", "scope": "a", "id": "1", "now": "2026", "create": page("a", "1") });
        assert!(store
            .run(serde_json::from_value(save).unwrap(), &[b"x"])
            .is_err());
        let list = json!({ "op": "listPages", "scope": "a" });
        assert_eq!(run(&mut store, list, &[]).0, json!([]));
    }
}
