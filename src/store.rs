use crate::crypto::{self, Key};
use crate::local_reset;
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, MAIN_DB, OpenFlags, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::{
    borrow::Cow,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const VERSION: i64 = 1;
const APP_ID: i64 = 1313885267;
const MAX_FILE: usize = 32 * 1024 * 1024;

pub struct Store {
    db: Connection,
    path: PathBuf,
    unlocked: Option<(i64, Key)>,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn decode(value: &Value, limit: usize) -> Result<Vec<u8>> {
    let data = value.as_str().context("No file supplied.")?;
    ensure!(
        data.len() <= limit.div_ceil(3) * 4,
        "This file is too large."
    );
    let bytes = STANDARD.decode(data)?;
    ensure!(bytes.len() <= limit, "This file is too large.");
    Ok(bytes)
}

fn index_text(doc: &Value, text: &mut String, files: &mut HashSet<i64>) -> Result<()> {
    match doc["type"].as_str().context("Invalid document node.")? {
        "text" => text.push_str(doc["text"].as_str().unwrap_or_default()),
        "asset" => {
            text.push_str(doc["attrs"]["name"].as_str().unwrap_or_default());
            files.insert(doc["attrs"]["id"].as_i64().context("Invalid attachment.")?);
        }
        _ => {}
    }
    if let Some(content) = doc.get("content") {
        let children = content.as_array().context("Invalid document content.")?;
        for node in children {
            index_text(node, text, files)?;
        }
        if !text.ends_with(' ') {
            text.push(' ');
        }
    }
    Ok(())
}

// The editor's undo stack can reference files no longer present in the document.
// Keep them until the editor closes. A crash leaves this queue for the next open.
fn collect_detached(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS detached_assets (
        id INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE
    );
    DELETE FROM assets WHERE id IN (SELECT id FROM detached_assets);",
    )?;
    Ok(())
}

fn ensure_reset_tables(db: &Connection) -> Result<()> {
    // Keep v0.1.0 recovery envelopes readable until the next password change.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS note_recovery (
        note INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        envelope BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS note_local_reset (
        note INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        envelope BLOB NOT NULL
    );",
    )?;
    Ok(())
}

fn write_body(
    db: &rusqlite::Transaction<'_>,
    id: i64,
    title: &str,
    body: &Value,
    key: Option<&Key>,
) -> Result<()> {
    ensure!(
        body["doc"]["type"] == "doc" && body["doc"]["content"].is_array(),
        "Invalid document."
    );
    let mut text = String::new();
    let mut live = HashSet::new();
    index_text(&body["doc"], &mut text, &mut live)?;
    let files = !live.is_empty();
    let mut assets = db.prepare("SELECT id FROM assets WHERE note=?")?;
    for file in assets.query_map([id], |r| r.get::<_, i64>(0))? {
        let file = file?;
        if live.remove(&file) {
            db.execute("DELETE FROM detached_assets WHERE id=?", [file])?;
        } else {
            db.execute(
                "INSERT OR IGNORE INTO detached_assets(id) VALUES(?)",
                [file],
            )?;
        }
    }
    ensure!(live.is_empty(), "Missing attachment.");
    let preview = if key.is_none() {
        text.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(160)
            .collect::<String>()
    } else {
        String::new()
    };
    let mut payload = Cow::Borrowed(body);
    let visible_title = if key.is_some() {
        payload.to_mut()["privateTitle"] = json!(title);
        ""
    } else {
        if body.get("privateTitle").is_some() {
            payload
                .to_mut()
                .as_object_mut()
                .context("Invalid document.")?
                .remove("privateTitle");
        }
        title
    };
    let mut search = visible_title.to_lowercase();
    if key.is_none() {
        search.push(' ');
        search.push_str(&body["tags"].as_str().unwrap_or_default().to_lowercase());
        search.push(' ');
        search.push_str(&text.to_lowercase());
    }
    let serialized = zeroize::Zeroizing::new(serde_json::to_vec(payload.as_ref())?);
    let data = crypto::seal(key, &serialized, &format!("note/{id}"))?;
    let changed = db.execute(
        "UPDATE notes SET title=?,preview=?,search=?,body=?,has_files=?,updated=? WHERE id=?",
        params![visible_title, preview, search, data, files, now(), id],
    )?;
    ensure!(changed == 1, "Note no longer exists.");
    Ok(())
}

impl Store {
    pub fn open(path: PathBuf) -> Result<Self> {
        let db = Connection::open(&path)?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
            PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=2500;",
        )?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        ensure!(
            version <= VERSION,
            "This notebook needs a newer version of note+."
        );
        if version == 0 {
            db.execute_batch(include_str!("schema.sql"))?;
        }
        collect_detached(&db)?;
        ensure_reset_tables(&db)?;
        Ok(Self {
            db,
            path,
            unlocked: None,
        })
    }

    fn initialise(&mut self) -> Result<Value> {
        let tx = self.db.transaction()?;
        if !tx
            .prepare("SELECT 1 FROM prefs WHERE name='ready'")?
            .exists([])?
        {
            for (name, color) in [
                ("Personal", "#ff91b6"),
                ("Projects", "#aab5ff"),
                ("Ideas", "#a5eaca"),
                ("Work", "#f9d88e"),
            ] {
                tx.execute(
                    "INSERT INTO folders(name,color) VALUES(?,?)",
                    params![name, color],
                )?;
            }
            tx.execute("INSERT INTO prefs VALUES('ready',X'01')", [])?;
        }
        // Only an untouched, unfiled draft is safe to reuse. Notes with tags,
        // formatting or files can have an empty preview too.
        let draft_id: i64 = match tx
            .query_row(
                "SELECT id FROM notes
                 WHERE trashed=0 AND pinned=0 AND folder IS NULL AND salt IS NULL
                   AND title='' AND has_files=0 AND body=?1
                   AND NOT EXISTS (SELECT 1 FROM assets WHERE note=notes.id)
                 ORDER BY id DESC LIMIT 1",
                [b"{}".as_slice()],
                |row| row.get(0),
            )
            .optional()?
        {
            Some(id) => id,
            None => {
                tx.execute("INSERT INTO notes(created,updated) VALUES(?1,?1)", [now()])?;
                tx.last_insert_rowid()
            }
        };
        let settings = tx
            .query_row("SELECT value FROM prefs WHERE name='settings'", [], |row| {
                row.get::<_, Vec<u8>>(0)
            })
            .optional()?;
        tx.commit()?;
        let settings: Value = settings
            .map(|bytes| serde_json::from_slice(&bytes))
            .transpose()?
            .unwrap_or(json!({}));
        Ok(json!({
            "draftId": draft_id,
            "prefs": settings,
            "path": self.path,
            "gif": self.db.prepare("SELECT 1 FROM prefs WHERE name='poster'")?.exists([])?,
            "custom": self.db.prepare("SELECT 1 FROM prefs WHERE name='background'")?.exists([])?
        }))
    }

    fn list(&self, query: &str) -> Result<Value> {
        let mut folders = self
            .db
            .prepare("SELECT id,name,color FROM folders ORDER BY id")?;
        let folders = folders
            .query_map([], |row| {
                Ok(json!({
                    "id":row.get::<_,i64>(0)?, "name":row.get::<_,String>(1)?, "color":row.get::<_,String>(2)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut notes = self.db.prepare(
            "SELECT id,folder,
                CASE WHEN salt IS NULL THEN title ELSE 'Private note · ' || id END,
                CASE WHEN salt IS NULL THEN preview ELSE '' END,
                pinned,trashed,created,updated,salt IS NOT NULL,has_files,
                EXISTS(SELECT 1 FROM note_recovery WHERE note=notes.id)
            FROM notes WHERE ?1='' OR (salt IS NULL AND instr(search,?1)>0)
            ORDER BY pinned DESC, updated DESC, id DESC",
        )?;
        let notes = notes.query_map([query.trim().to_lowercase()], |row| Ok(json!({
            "id":row.get::<_,i64>(0)?, "folder":row.get::<_,Option<i64>>(1)?, "title":row.get::<_,String>(2)?,
            "preview":row.get::<_,String>(3)?, "pinned":row.get::<_,bool>(4)?, "trashed":row.get::<_,bool>(5)?,
            "created":row.get::<_,i64>(6)?, "updated":row.get::<_,i64>(7)?, "locked":row.get::<_,bool>(8)?,
            "files":row.get::<_,bool>(9)?, "hasRecovery":row.get::<_,bool>(10)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"notes":notes, "folders":folders}))
    }

    fn salt(&self, id: i64) -> Result<Option<Vec<u8>>> {
        Ok(self
            .db
            .query_row("SELECT salt FROM notes WHERE id=?", [id], |r| r.get(0))?)
    }
    fn key(&self, id: i64) -> Result<Option<&Key>> {
        if self.salt(id)?.is_none() {
            return Ok(None);
        }
        let (_, key) = self
            .unlocked
            .as_ref()
            .filter(|(n, _)| *n == id)
            .context("Unlock the note first.")?;
        Ok(Some(key))
    }
    fn body(&self, id: i64, key: Option<&Key>) -> Result<Value> {
        let data: Vec<u8> = self
            .db
            .query_row("SELECT body FROM notes WHERE id=?", [id], |r| r.get(0))?;
        // Unsaved rows use an empty object. Commands such as lock and duplicate
        // can run before the first edit, so always hand them a valid document.
        if key.is_none() && data == b"{}" {
            return Ok(json!({"tags":"","doc":{"type":"doc","content":[{"type":"paragraph"}]}}));
        }
        Ok(serde_json::from_slice(&crypto::open(
            key,
            &data,
            &format!("note/{id}"),
        )?)?)
    }

    fn saved_title(&self, id: i64, body: &Value) -> Result<String> {
        if let Some(title) = body["privateTitle"].as_str() {
            return Ok(title.to_owned());
        }
        // Before title encryption, locked notebooks kept the title in its original column.
        Ok(self
            .db
            .query_row("SELECT title FROM notes WHERE id=?", [id], |r| r.get(0))?)
    }

    fn reset_key(&self, id: i64, salt: &[u8]) -> Result<Option<Key>> {
        let envelope: Option<Vec<u8>> = self
            .db
            .query_row(
                "SELECT envelope FROM note_local_reset WHERE note=?",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(envelope.and_then(|data| local_reset::unwrap(id, salt, &data)))
    }

    // Re-key the document, files and Windows reset data atomically.
    fn protect(
        &mut self,
        id: i64,
        password: Option<&str>,
        credential: Option<&str>,
    ) -> Result<Value> {
        if let Some(password) = password {
            ensure!(password.chars().count() >= 8, "Use at least 8 characters.");
        }
        let (old, body) = match (self.salt(id)?, password, credential) {
            (None, Some(_), None) => (None, self.body(id, None)?),
            (Some(_), None, None) => {
                let old = self.key(id)?.cloned();
                let body = self.body(id, old.as_ref())?;
                (old, body)
            }
            (Some(salt), Some(new_password), Some(input)) => {
                let old = if input.is_empty() {
                    self.reset_key(id, &salt)?
                        .context("Unlock this note once to enable reset on this PC.")?
                } else {
                    let legacy: Option<Vec<u8>> = self
                        .db
                        .query_row(
                            "SELECT envelope FROM note_recovery WHERE note=?",
                            [id],
                            |row| row.get(0),
                        )
                        .optional()?;
                    match legacy.and_then(|wrapped| crypto::recover(id, input, &wrapped)) {
                        Some(key) => key,
                        None => crypto::derive(input, &salt)?,
                    }
                };
                // Authenticate the original ciphertext before making any changes.
                let body = self.body(id, Some(&old)).map_err(|_| {
                    anyhow::anyhow!("Could not verify the old password or reset data.")
                })?;
                ensure!(
                    new_password != input && crypto::derive(new_password, &salt)? != old,
                    "Choose a different password."
                );
                (Some(old), body)
            }
            _ => bail!("This note's lock status has changed."),
        };
        let title = self.saved_title(id, &body)?;
        let salt = password.map(|_| crypto::salt());
        let new = password
            .zip(salt.as_ref())
            .map(|(p, s)| crypto::derive(p, s))
            .transpose()?;
        let tx = self.db.unchecked_transaction()?;
        let ids = tx
            .prepare("SELECT id FROM assets WHERE note=?")?
            .query_map([id], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for asset in ids {
            let ctx = format!("asset/{id}/{asset}");
            let data: Vec<u8> =
                tx.query_row("SELECT data FROM assets WHERE id=?", [asset], |r| r.get(0))?;
            let plain = zeroize::Zeroizing::new(crypto::open(old.as_ref(), &data, &ctx)?);
            tx.execute(
                "UPDATE assets SET data=? WHERE id=?",
                params![crypto::seal(new.as_ref(), &plain, &ctx)?, asset],
            )?;
        }
        tx.execute(
            "UPDATE notes SET salt=? WHERE id=?",
            params![salt.as_ref().map(|s| s.as_slice()), id],
        )?;
        write_body(&tx, id, &title, &body, new.as_ref())?;
        tx.execute("DELETE FROM note_recovery WHERE note=?", [id])?;
        tx.execute("DELETE FROM note_local_reset WHERE note=?", [id])?;
        if let (Some(key), Some(salt)) = (&new, &salt) {
            tx.execute(
                "INSERT INTO note_local_reset(note,envelope) VALUES(?,?)",
                params![id, local_reset::wrap(id, salt, key)?],
            )?;
        }
        tx.commit()?;
        self.unlocked = None;
        Ok(Value::Null)
    }

    pub fn media(&self, path: &str) -> Result<Vec<u8>> {
        if matches!(path, "/background" | "/poster") {
            return Ok(self.db.query_row(
                "SELECT value FROM prefs WHERE name=?",
                [&path[1..]],
                |r| r.get(0),
            )?);
        }
        let (note, asset) = path
            .strip_prefix("/media/")
            .and_then(|s| s.split_once('/'))
            .context("Invalid media path.")?;
        self.asset(note.parse()?, asset.parse()?)
    }

    pub fn asset(&self, id: i64, file: i64) -> Result<Vec<u8>> {
        let key = self.key(id)?;
        let data: Vec<u8> = self.db.query_row(
            "SELECT data FROM assets WHERE id=? AND note=?",
            params![file, id],
            |r| r.get(0),
        )?;
        crypto::open(key, &data, &format!("asset/{id}/{file}"))
    }

    pub fn backup(&self, dst: &Path) -> Result<()> {
        ensure!(!dst.exists(), "Choose a new file name for the backup.");
        self.db
            .backup(MAIN_DB, dst, rusqlite::backup::NO_PROGRESS)?;
        let copy = Connection::open(dst)?;
        copy.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;")?;
        collect_detached(&copy)?;
        Ok(())
    }

    pub fn restore(&mut self, src: &Path) -> Result<PathBuf> {
        ensure!(
            src.canonicalize()? != self.path.canonicalize()?,
            "Choose a backup file."
        );
        let from = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let app: i64 = from.query_row("PRAGMA application_id", [], |r| r.get(0))?;
        let version: i64 = from.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        ensure!(
            app == APP_ID && version == VERSION,
            "Select a compatible note+ backup."
        );
        let check: String = from.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        ensure!(check == "ok", "This backup appears damaged.");
        from.prepare(
            "SELECT n.title,n.body,n.salt,a.data,f.color,p.value FROM notes n,assets a,folders f,prefs p LIMIT 0",
        )?;
        let safety = self
            .path
            .with_file_name(format!("before-restore-{}.noteplus", now()));
        self.backup(&safety)?;
        let copy = rusqlite::backup::Backup::new(&from, &mut self.db)?;
        copy.run_to_completion(256, std::time::Duration::from_millis(1), None)?;
        drop(copy);
        collect_detached(&self.db)?;
        ensure_reset_tables(&self.db)?;
        self.unlocked = None;
        Ok(safety)
    }

    pub fn handle(&mut self, req: &Value) -> Result<Value> {
        let id = req["id"].as_i64().unwrap_or_default();
        let op = req["op"].as_str().unwrap_or_default();
        let text = |field: &str| req[field].as_str().unwrap_or_default();
        match op {
            "init" => return self.initialise(),
            "list" => return self.list(text("q")),
            "new" => {
                self.db.execute(
                    "INSERT INTO notes(folder,created,updated) VALUES(?,?2,?2)",
                    params![req["folder"].as_i64(), now()],
                )?;
                return Ok(json!(self.db.last_insert_rowid()));
            }
            "read" => {
                if self.unlocked.as_ref().map(|u| u.0) != Some(id) {
                    self.unlocked = None;
                }
                return self.body(id, self.key(id)?);
            }
            "save" => {
                let tx = self.db.unchecked_transaction()?;
                write_body(&tx, id, text("title"), &req["body"], self.key(id)?)?;
                tx.commit()?;
            }
            "duplicate" => {
                ensure!(
                    self.salt(id)?.is_none(),
                    "Unlock and remove the password before duplicating."
                );
                let mut body = self.body(id, None)?;
                let tx = self.db.transaction()?;
                let (title, folder): (String, Option<i64>) =
                    tx.query_row("SELECT title,folder FROM notes WHERE id=?", [id], |r| {
                        Ok((r.get(0)?, r.get(1)?))
                    })?;
                tx.execute(
                    "INSERT INTO notes(folder,created,updated) VALUES(?,?2,?2)",
                    params![folder, now()],
                )?;
                let copy = tx.last_insert_rowid();
                fn copy_assets(db: &Connection, doc: &mut Value, old: i64, new: i64) -> Result<()> {
                    if doc["type"] == "asset" {
                        let file = doc["attrs"]["id"].as_i64().context("Invalid attachment")?;
                        ensure!(
                            db.execute(
                                "INSERT INTO assets(note,data) SELECT ?,data FROM assets WHERE note=? AND id=?",
                                params![new, old, file]
                            )? == 1,
                            "Missing attachment."
                        );
                        doc["attrs"]["id"] = json!(db.last_insert_rowid());
                    }
                    if let Some(kids) = doc.get_mut("content").and_then(Value::as_array_mut) {
                        for kid in kids {
                            copy_assets(db, kid, old, new)?;
                        }
                    }
                    Ok(())
                }
                if let Some(doc) = body.get_mut("doc") {
                    copy_assets(&tx, doc, id, copy)?;
                    write_body(&tx, copy, &format!("{title} (copy)"), &body, None)?;
                }
                tx.commit()?;
                return Ok(json!(copy));
            }
            "pin" => {
                self.db.execute(
                    "UPDATE notes SET pinned=? WHERE id=?",
                    params![req["value"] == true, id],
                )?;
            }
            "trash" => {
                self.db.execute(
                    "UPDATE notes SET trashed=? WHERE id=?",
                    params![req["value"] == true, id],
                )?;
            }
            "delete" => {
                ensure!(
                    self.db
                        .execute("DELETE FROM notes WHERE trashed=1 AND id=?", [id])?
                        == 1,
                    "Move the note to Trash first."
                );
                self.unlocked = None;
            }
            "move" => {
                self.db.execute(
                    "UPDATE notes SET folder=? WHERE id=?",
                    params![req["folder"].as_i64(), id],
                )?;
            }
            "folder" => {
                let name = text("name").trim();
                ensure!(
                    !name.is_empty() && name.chars().count() <= 60,
                    "Choose a name between 1 and 60 characters."
                );
                let color = text("color");
                if id == 0 {
                    self.db
                        .execute(
                            "INSERT INTO folders(name,color) VALUES(?,?)",
                            params![name, color],
                        )
                        .context("That folder name may already be in use.")?;
                    return Ok(json!(self.db.last_insert_rowid()));
                } else {
                    self.db
                        .execute(
                            "UPDATE folders SET name=?,color=? WHERE id=?",
                            params![name, color, id],
                        )
                        .context("That folder name may already be in use.")?;
                }
            }
            "removeFolder" => {
                self.db.execute("DELETE FROM folders WHERE id=?", [id])?;
            }
            "settings" => {
                self.db.execute(
                    "INSERT OR REPLACE INTO prefs VALUES('settings',?)",
                    [serde_json::to_vec(&req["value"])?],
                )?;
            }
            "wallpaper" => {
                let tx = self.db.transaction()?;
                tx.execute(
                    "DELETE FROM prefs WHERE name IN ('background','poster')",
                    [],
                )?;
                if !req["data"].is_null() {
                    let data = decode(&req["data"], 48 * 1024 * 1024)?;
                    // The editor supplies a still frame only for animated files.
                    // RIFF also wraps other media, so check the WebP form type.
                    let webp = data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP");
                    let mp4 = data.get(4..8) == Some(b"ftyp");
                    if (data.starts_with(b"GIF8") || webp || mp4) && !req["poster"].is_null() {
                        tx.execute(
                            "INSERT INTO prefs VALUES('poster',?)",
                            [decode(&req["poster"], MAX_FILE)?],
                        )?;
                    }
                    tx.execute("INSERT INTO prefs VALUES('background',?)", [data])?;
                }
                tx.commit()?;
            }
            "add" => {
                let key = self.key(id)?;
                let data = decode(&req["data"], MAX_FILE)?;
                let tx = self.db.unchecked_transaction()?;
                tx.execute("INSERT INTO assets(note,data) VALUES(?,X'')", [id])?;
                let file = tx.last_insert_rowid();
                let stored = crypto::seal(key, &data, &format!("asset/{id}/{file}"))?;
                tx.execute("UPDATE assets SET data=? WHERE id=?", params![stored, file])?;
                tx.commit()?;
                return Ok(json!(file));
            }
            "lock" => return self.protect(id, Some(text("password")), None),
            "canResetLocally" => {
                let Some(salt) = self.salt(id)? else {
                    return Ok(Value::Bool(false));
                };
                return Ok(Value::Bool(self.reset_key(id, &salt)?.is_some()));
            }
            "resetPassword" => {
                return self.protect(id, Some(text("password")), Some(text("credential")));
            }
            "unlock" => {
                let salt = self.salt(id)?.context("This note is already unlocked.")?;
                let key = crypto::derive(text("password"), &salt)?;
                let mut body = self.body(id, Some(&key))?;
                if body.get("privateTitle").is_none() {
                    // Migrate legacy titles only after the password has been authenticated.
                    let title = self.saved_title(id, &body)?;
                    let tx = self.db.transaction()?;
                    write_body(&tx, id, &title, &body, Some(&key))?;
                    tx.commit()?;
                    body["privateTitle"] = json!(title);
                }
                // An authenticated unlock can enable reset for an old note or a
                // restored backup. A DPAPI outage must never block password access.
                if self.reset_key(id, &salt)?.as_ref() != Some(&key)
                    && let Ok(envelope) = local_reset::wrap(id, &salt, &key)
                {
                    self.db.execute(
                        "INSERT OR REPLACE INTO note_local_reset(note,envelope) VALUES(?,?)",
                        params![id, envelope],
                    )?;
                }
                self.unlocked = Some((id, key));
                return Ok(body);
            }
            "forget" => {
                self.unlocked = None;
                collect_detached(&self.db)?;
            }
            "unprotect" => return self.protect(id, None, None),
            _ => bail!("Unknown notebook command."),
        }
        Ok(Value::Null)
    }
}
