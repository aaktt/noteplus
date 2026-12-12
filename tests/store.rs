use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use noteplus::store::Store;
use rusqlite::Connection;
use serde_json::{Value, json};

// Create a private, empty directory for each test, even when running in parallel.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self> {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "noteplus-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }

    fn db(&self) -> PathBuf {
        self.0.join("notebook.sqlite3")
    }

    fn open(&self) -> Result<Store> {
        Store::open(self.db())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Ok(files) = fs::read_dir(&self.0) {
            for file in files.flatten() {
                let _ = fs::remove_file(file.path());
            }
        }
        let _ = fs::remove_dir(&self.0);
    }
}

fn body(text: &str) -> Value {
    json!({
        "tags": "inspiration",
        "doc": {"type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": text}]}
        ]}
    })
}

fn search(store: &mut Store, q: &str) -> Result<Vec<Value>> {
    let mut response = store.handle(&json!({"op":"list", "q":q}))?;
    Ok(serde_json::from_value(response["notes"].take())?)
}

fn attach(store: &mut Store, id: i64, doc: &mut Value, data: &[u8]) -> Result<i64> {
    let file = store
        .handle(&json!({"op":"add","id":id,"data":STANDARD.encode(data)}))?
        .as_i64()
        .unwrap();
    doc["doc"]["content"].as_array_mut().unwrap().push(json!({
        "type":"asset", "attrs":{"id":file, "name":"rough-sketch.png", "image":true, "bytes":data.len()}
    }));
    Ok(file)
}

#[test]
fn startup_reuses_only_an_untouched_blank_note() -> Result<()> {
    let tmp = Scratch::new()?;
    let init = json!({"op":"init"});
    let mut db = tmp.open()?;
    let state = db.handle(&init)?;
    assert_eq!(state["custom"], false);
    let id = state["draftId"].as_i64().unwrap();
    let notes = search(&mut db, "")?;
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0]["id"], id);
    assert_eq!(notes[0]["title"], "");
    assert_eq!(notes[0]["preview"], "");
    drop(db);

    let mut db = tmp.open()?;
    assert_eq!(db.handle(&init)?["draftId"], id);
    assert_eq!(search(&mut db, "")?.len(), 1);
    let tagged = json!({"tags":"keep", "doc":{"type":"doc","content":[{"type":"paragraph"}]}});
    db.handle(&json!({"op":"save","id":id,"title":"","body":tagged}))?;
    let next = db.handle(&init)?["draftId"].as_i64().unwrap();
    assert_ne!(next, id);
    assert_eq!(db.handle(&json!({"op":"read","id":id}))?, tagged);
    db.handle(&json!({"op":"trash","id":next,"value":true}))?;
    let filed = db.handle(&json!({"op":"new","folder":1}))?;
    let fresh = db.handle(&init)?["draftId"].as_i64().unwrap();
    assert_ne!(fresh, next);
    assert_ne!(fresh, filed);
    assert_ne!(fresh, id);
    Ok(())
}

#[test]
fn search_tracks_edits_folders_and_pin_order() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    db.handle(&json!({"op":"init"}))?;
    let folder = db.handle(&json!({"op":"folder","name":" Sketches ","color":"#eeffaa"}))?;
    assert!(
        db.handle(&json!({"op":"folder","name":"sketches"}))
            .is_err()
    );
    let id = db.handle(&json!({"op":"new","folder":folder}))?;
    let original = body("Café 漢字 🎧");
    db.handle(&json!({"op":"save","id":id,"title":"A project","body":original}))?;
    db.handle(&json!({"op":"pin","id":id,"value":true}))?;
    db.handle(&json!({"op":"new"}))?;
    for q in ["  CAFÉ  ", "漢字 🎧", "INSPIRATION", "ProJECT"] {
        let hits = search(&mut db, q)?;
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["id"], id);
        assert_eq!(hits[0]["folder"], folder);
    }
    assert_eq!(search(&mut db, "")?[0]["id"], id);
    db.handle(&json!({"op":"removeFolder","id":folder}))?;
    assert!(search(&mut db, "")?[0]["folder"].is_null());
    let replacement = body("Updated");
    db.handle(&json!({"op":"save","id":id,"title":"Renamed","body":replacement}))?;
    assert!(search(&mut db, "café")?.is_empty());
    assert!(
        db.handle(&json!({"op":"save","id":id,"body":{"doc":false}}))
            .is_err()
    );
    drop(db);
    let mut db = tmp.open()?;
    assert_eq!(db.handle(&json!({"op":"read","id":id}))?, replacement);
    assert_eq!(search(&mut db, "updated")?[0]["title"], "Renamed");
    Ok(())
}

#[test]
fn duplicate_owns_its_files_and_permanent_deletion_cascades() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    let mut doc = body("Sketch");
    const BYTES: &[u8] = b"\0\xffsample-image\0";
    let original = attach(&mut db, id, &mut doc, BYTES)?;
    db.handle(&json!({"op":"save","id":id,"title":"Sketch","body":doc}))?;
    assert_eq!(db.media(&format!("/media/{id}/{original}"))?, BYTES);
    assert_eq!(search(&mut db, "rough-sketch.png")?[0]["files"], true);
    let copy = db
        .handle(&json!({"op":"duplicate","id":id}))?
        .as_i64()
        .unwrap();
    let copied = db.handle(&json!({"op":"read","id":copy}))?;
    let file = copied["doc"]["content"][1]["attrs"]["id"].as_i64().unwrap();
    assert_ne!(original, file);
    assert!(db.asset(copy, original).is_err());
    assert!(db.asset(id, file).is_err());
    assert!(db.handle(&json!({"op":"delete","id":id})).is_err());
    for deleted in [true, false, true] {
        db.handle(&json!({"op":"trash","id":id,"value":deleted}))?;
        assert_eq!(db.asset(id, original)?, BYTES);
    }
    db.handle(&json!({"op":"delete","id":id}))?;
    assert_eq!(db.asset(copy, file)?, BYTES);
    assert!(db.handle(&json!({"op":"read","id":id})).is_err());
    let rows: i64 =
        Connection::open(tmp.db())?.query_row("SELECT count(*) FROM assets", [], |r| r.get(0))?;
    assert_eq!(rows, 1);
    Ok(())
}

#[test]
fn locked_content_stays_private_after_edit_and_reopen() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    let mut doc = body("private-test-phrase");
    let bytes = b"private-attachment-bytes";
    let asset = attach(&mut db, id, &mut doc, bytes)?;
    db.handle(&json!({"op":"save","id":id,"title":"First private title","body":doc}))?;
    let password = "passphrase for this test";
    let unlock = json!({"op":"unlock","id":id,"password":password});
    let lock = db.handle(&json!({"op":"lock","id":id,"password":password}))?;
    assert!(lock.is_null());
    let entries = search(&mut db, "")?;
    assert_eq!(entries[0]["title"], format!("Private note · {id}"));
    assert_eq!(entries[0]["hasRecovery"], false);
    assert_eq!(db.handle(&json!({"op":"canResetLocally","id":id}))?, true);
    assert_eq!(entries[0]["locked"], true);
    assert_eq!(entries[0]["preview"], "");
    for q in [
        "First private title",
        "private-test-phrase",
        "inspiration",
        "rough-sketch",
    ] {
        assert!(search(&mut db, q)?.is_empty());
    }
    assert!(db.asset(id, asset).is_err());
    assert!(db.handle(&json!({"op":"duplicate","id":id})).is_err());
    assert!(
        db.handle(&json!({"op":"unlock","id":id,"password":"incorrect test input"}))
            .is_err()
    );
    assert!(db.handle(&json!({"op":"read","id":id})).is_err());
    doc["privateTitle"] = json!("First private title");
    assert_eq!(db.handle(&unlock)?, doc);
    assert_eq!(db.asset(id, asset)?, bytes);
    doc["tags"] = json!("changed-secret-tag");
    db.handle(&json!({"op":"save","id":id,"title":"Edited private title","body":doc}))?;
    doc["privateTitle"] = json!("Edited private title");
    drop(db);

    let raw = fs::read(tmp.db())?;
    let salt: Vec<u8> =
        Connection::open(tmp.db())?
            .query_row("SELECT salt FROM notes WHERE id=?", [id], |r| r.get(0))?;
    let note_key = legacy_key(password, &salt);
    assert!(!raw.windows(note_key.len()).any(|w| w == note_key));
    for token in [
        "private-test-phrase",
        "changed-secret-tag",
        "private-attachment-bytes",
        "First private title",
        "Edited private title",
        password,
    ] {
        assert!(
            !raw.windows(token.len())
                .any(|window| window == token.as_bytes())
        );
    }
    let mut db = tmp.open()?;
    assert!(db.handle(&json!({"op":"read","id":id})).is_err());
    assert_eq!(db.handle(&unlock)?, doc);
    db.handle(&json!({"op":"unprotect","id":id}))?;
    let remaining: i64 = Connection::open(tmp.db())?.query_row(
        "SELECT count(*) FROM note_local_reset",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(remaining, 0);
    let listed = search(&mut db, "edited private title")?;
    assert_eq!(listed[0]["title"], "Edited private title");
    assert_eq!(listed[0]["hasRecovery"], false);
    assert!(
        db.handle(&json!({"op":"read","id":id}))?
            .get("privateTitle")
            .is_none()
    );
    assert_eq!(search(&mut db, "changed-secret-tag")?[0]["locked"], false);
    assert_eq!(db.asset(id, asset)?, bytes);
    Ok(())
}

#[test]
fn backup_round_trips_wallpaper_preferences_and_notes_with_safety_copy() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    db.handle(&json!({"op":"init"}))?;
    let id = db.handle(&json!({"op":"new"}))?;
    let before = body("before backup");
    let after = body("after backup");
    db.handle(&json!({"op":"save","id":id,"title":"Original","body":before}))?;
    let prefs = json!({"theme":"dark","bg":"custom","blur":9});
    db.handle(&json!({"op":"settings","value":prefs}))?;
    let wallpaper = b"\x89PNG placeholder for storage";
    db.handle(&json!({"op":"wallpaper","data":STANDARD.encode(wallpaper)}))?;
    let path = tmp.0.join("copy.noteplus");
    db.backup(&path)?;
    db.handle(&json!({"op":"wallpaper","data":null}))?;
    db.handle(&json!({"op":"settings","value":{}}))?;
    db.handle(&json!({"op":"save","id":id,"title":"Later","body":after}))?;
    assert!(db.backup(&path).is_err());
    let safety = db.restore(&path)?;
    let restored = db.handle(&json!({"op":"init"}))?;
    assert_eq!(restored["prefs"], prefs);
    assert_eq!(restored["custom"], true);
    assert_eq!(db.media("/background")?, wallpaper);
    assert_eq!(db.handle(&json!({"op":"read","id":id}))?, before);
    let mut saved = Store::open(safety)?;
    assert_eq!(saved.handle(&json!({"op":"read","id":id}))?, after);
    assert!(saved.media("/background").is_err());
    Ok(())
}

#[test]
fn animated_wallpapers_preserve_the_original_and_poster_across_restarts_and_restore() -> Result<()>
{
    // Two-frame 1x1 fixtures and two distinct still WebP images.
    const GIF: &str = "R0lGODlhAQABAIAAAGVZkWpelyH/C05FVFNDQVBFMi4wAwEAAAAh+QQAZAAAACwAAAAAAQABAAACAkQBACH5BABkAAAALAAAAAABAAEAAAICTAEAOw==";
    const WEBP: &str = "UklGRogAAABXRUJQVlA4WAoAAAASAAAAAAAAAAAAQU5JTQYAAAAAAAAAAABBTk1GLgAAAAAAAAAAAAAAAAAAAJABAAJWUDggFgAAADABAJ0BKgEAAQAOwP4lpAADcAAAAABBTk1GJgAAAAAAAAAAAAAAAAAAAJABAAJWUDhMDQAAAC8AAAAQBxAREYiI/gcA";
    const POSTER: &str = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
    const STILL: &str = "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
    let init = json!({"op":"init"});
    for image in [GIF, WEBP] {
        let tmp = Scratch::new()?;
        let mut db = tmp.open()?;
        db.handle(&init)?;
        db.handle(&json!({"op":"wallpaper","data":image,"poster":POSTER}))?;
        drop(db);

        let mut db = tmp.open()?;
        let check = |db: &mut Store| -> Result<()> {
            let state = db.handle(&init)?;
            assert_eq!(state["custom"], true);
            assert_eq!(state["gif"], true);
            assert_eq!(db.media("/background")?, STANDARD.decode(image)?);
            assert_eq!(db.media("/poster")?, STANDARD.decode(POSTER)?);
            Ok(())
        };
        check(&mut db)?;
        let backup = tmp.0.join("animation.noteplus");
        db.backup(&backup)?;
        db.handle(&json!({"op":"wallpaper","data":STILL,"poster":null}))?;
        assert_eq!(db.handle(&init)?["gif"], false);
        assert!(db.media("/poster").is_err());
        assert_eq!(db.media("/background")?, STANDARD.decode(STILL)?);

        db.restore(&backup)?;
        check(&mut db)?;
        db.handle(&json!({"op":"wallpaper","data":null}))?;
        assert_eq!(db.handle(&init)?["custom"], false);
        assert!(db.media("/background").is_err());
        assert!(db.media("/poster").is_err());
    }
    Ok(())
}

#[test]
fn a_riff_header_alone_does_not_enable_wallpaper_animation() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    for data in [
        b"RIFF".as_slice(),
        b"RIFF\x04\0\0\0WAVE",
        b"NOPE\x04\0\0\0WEBP",
    ] {
        db.handle(&json!({"op":"wallpaper","data":STANDARD.encode(data),"poster":"AQID"}))?;
        assert_eq!(db.handle(&json!({"op":"init"}))?["gif"], false);
        assert!(db.media("/poster").is_err());
    }
    Ok(())
}

#[test]
fn rejects_garbage_and_self_restore_without_changing_live_notes() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?;
    let doc = body("keep this");
    db.handle(&json!({"op":"save","id":id,"body":doc}))?;
    assert!(
        db.handle(&json!({"op":"add","id":id,"data":"invalid!"}))
            .is_err()
    );
    assert!(db.media("/media/nonsense").is_err());
    assert!(db.restore(&tmp.db()).is_err());
    let bad = tmp.0.join("bad.noteplus");
    fs::write(&bad, b"unrelated data")?;
    assert!(db.restore(&bad).is_err());
    let other = tmp.0.join("unrelated.sqlite");
    Connection::open(&other)?.execute_batch("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)")?;
    assert!(db.restore(&other).is_err());
    assert_eq!(db.handle(&json!({"op":"read","id":id}))?, doc);
    Ok(())
}

#[test]
fn untouched_notes_are_valid_documents_for_copy_and_lock() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?;
    let mut blank = db.handle(&json!({"op":"read","id":id}))?;
    assert_eq!(blank["doc"]["type"], "doc");
    assert_eq!(blank["doc"]["content"][0]["type"], "paragraph");
    let copy = db.handle(&json!({"op":"duplicate","id":id}))?;
    assert_eq!(db.handle(&json!({"op":"read","id":copy}))?, blank);
    let password = "new note test";
    db.handle(&json!({"op":"lock","id":id,"password":password}))?;
    blank["privateTitle"] = json!("");
    assert_eq!(
        db.handle(&json!({"op":"unlock","id":id,"password":password}))?,
        blank
    );
    Ok(())
}

#[test]
fn removed_files_remain_undoable_until_leaving_and_are_omitted_from_backups() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    let mut keep = body("Keep one");
    let a = attach(&mut db, id, &mut keep, b"first")?;
    let mut both = keep.clone();
    let b = attach(&mut db, id, &mut both, b"second")?;
    let full = json!({"op":"save","id":id,"body":both});
    let short = json!({"op":"save","id":id,"body":keep});
    db.handle(&full)?;
    db.handle(&short)?;
    assert_eq!(db.asset(id, b)?, b"second");
    let saved = tmp.0.join("active.noteplus");
    db.backup(&saved)?;
    let copy = Store::open(saved)?;
    assert_eq!(copy.asset(id, a)?, b"first");
    assert!(copy.asset(id, b).is_err());

    // Undo the removal, then try to save a broken reference. Neither operation
    // should leave a live attachment scheduled for deletion.
    db.handle(&full)?;
    let mut invalid = full.clone();
    invalid["body"]["doc"]["content"][1]["attrs"]["id"] = json!(9999);
    assert!(db.handle(&invalid).is_err());
    db.handle(&json!({"op":"forget"}))?;
    assert_eq!(db.asset(id, a)?, b"first");
    assert_eq!(db.asset(id, b)?, b"second");
    assert_eq!(db.handle(&json!({"op":"read","id":id}))?, both);

    db.handle(&short)?;
    db.handle(&json!({"op":"forget"}))?;
    assert_eq!(db.asset(id, a)?, b"first");
    assert!(db.asset(id, b).is_err());

    db.handle(&json!({"op":"save","id":id,"body":body("No files")}))?;
    drop(db);
    let mut reopened = tmp.open()?;
    assert!(reopened.asset(id, a).is_err());
    assert_eq!(search(&mut reopened, "")?[0]["files"], false);
    Ok(())
}

#[test]
fn local_reset_relocks_after_restart_and_preserves_attachments() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    let mut doc = body("test with attachments");
    let asset = attach(&mut db, id, &mut doc, b"test attachment")?;
    db.handle(&json!({"op":"save","id":id,"title":"vault sample","body":doc}))?;
    assert!(
        db.handle(&json!({"op":"lock","id":id,"password":"ééééééé"}))
            .is_err()
    );
    assert_eq!(db.handle(&json!({"op":"read","id":id}))?, doc);
    let initial = "first test passphrase";
    db.handle(&json!({"op":"lock","id":id,"password":initial}))?;
    doc["privateTitle"] = json!("vault sample");
    let copied = tmp.0.join("recovery.noteplus");
    db.backup(&copied)?;
    drop(db);
    let mut db = Store::open(copied.clone())?;
    let reset = |password: &str| json!({"op":"resetPassword","id":id,"password":password});
    let unlock = |password: &str| json!({"op":"unlock","id":id,"password":password});
    assert_eq!(db.handle(&json!({"op":"canResetLocally","id":id}))?, true);
    let before = fs::read(&copied)?;
    let mut wrong = reset("another password");
    wrong["credential"] = json!("incorrect credential");
    assert!(db.handle(&wrong).is_err());
    assert!(db.handle(&reset("short")).is_err());
    assert!(db.handle(&reset(initial)).is_err());
    assert_eq!(before, fs::read(&copied)?);
    // Reset directly while locked, then reset a second time while open.
    let mut old = initial;
    for new in ["second test passphrase", "third test passphrase"] {
        assert!(db.handle(&reset(new))?.is_null());
        assert!(db.handle(&json!({"op":"read","id":id})).is_err());
        assert!(db.asset(id, asset).is_err());
        assert!(db.handle(&unlock(old)).is_err());
        assert!(search(&mut db, "vault sample")?.is_empty());
        assert_eq!(db.handle(&unlock(new))?, doc);
        assert_eq!(db.asset(id, asset)?, b"test attachment");
        old = new;
    }
    db.handle(&json!({"op":"trash","id":id,"value":true}))?;
    db.handle(&json!({"op":"delete","id":id}))?;
    let remaining: i64 =
        Connection::open(copied)?
            .query_row("SELECT count(*) FROM note_local_reset", [], |r| r.get(0))?;
    assert_eq!(remaining, 0);
    Ok(())
}

fn legacy_key(password: &str, salt: &[u8]) -> [u8; 32] {
    use argon2::{Algorithm, Argon2, Params, Version};
    let mut key = [0; 32];
    Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        Params::new(32768, 3, 1, Some(32)).unwrap(),
    )
    .hash_password_into(password.as_bytes(), salt, &mut key)
    .unwrap();
    key
}

fn legacy_seal(key: &[u8; 32], nonce: [u8; 24], msg: &[u8], context: &str) -> Vec<u8> {
    use chacha20poly1305::{
        KeyInit, XChaCha20Poly1305, XNonce,
        aead::{Aead, Payload},
    };
    let cipher = XChaCha20Poly1305::new(key.into());
    let mut data = nonce.to_vec();
    let payload = Payload {
        msg,
        aad: context.as_bytes(),
    };
    data.extend(cipher.encrypt(XNonce::from_slice(&nonce), payload).unwrap());
    data
}

#[test]
fn old_notes_without_recovery_envelopes_migrate_on_unlock_or_password_change() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    let second = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    drop(db);
    // Reproduce the old storage format: plaintext title, encrypted body and no recovery table.
    let db = Connection::open(tmp.db())?;
    db.execute_batch("DROP TABLE note_recovery; DROP TABLE note_local_reset")?;
    let mut doc = body("Legacy note");
    let password = "legacy fixture";
    let salt = [7u8; 16];
    let key = legacy_key(password, &salt);
    for n in [id, second] {
        let data = legacy_seal(
            &key,
            [n as u8; 24],
            &serde_json::to_vec(&doc)?,
            &format!("note/{n}"),
        );
        db.execute(
            "UPDATE notes SET title='legacy secret title',search='legacy secret title',body=?,salt=? WHERE id=?",
            rusqlite::params![data,salt.as_slice(),n],
        )?;
    }
    drop(db);
    let mut db = tmp.open()?;
    assert!(search(&mut db, "legacy")?.is_empty());
    assert_eq!(search(&mut db, "")?[0]["hasRecovery"], false);
    let can_reset = |note| json!({"op":"canResetLocally","id":note});
    assert_eq!(db.handle(&can_reset(id))?, false);
    assert!(
        db.handle(&json!({"op":"unlock","id":id,"password":"wrong password"}))
            .is_err()
    );
    assert_eq!(db.handle(&can_reset(id))?, false);
    doc["privateTitle"] = json!("legacy secret title");
    assert_eq!(
        db.handle(&json!({"op":"unlock","id":id,"password":password}))?,
        doc
    );
    assert_eq!(db.handle(&can_reset(id))?, true);
    // These notes deliberately share a salt and password. A local reset
    // envelope still belongs to only one note.
    Connection::open(tmp.db())?.execute(
        "INSERT INTO note_local_reset SELECT ?1, envelope FROM note_local_reset WHERE note=?2",
        [second, id],
    )?;
    assert_eq!(db.handle(&can_reset(second))?, false);
    let mut reset = json!({"op":"resetPassword","id":second,"password":"new passphrase"});
    assert!(db.handle(&reset).is_err());
    reset["credential"] = json!(password);
    assert!(db.handle(&reset)?.is_null());
    assert_eq!(db.handle(&can_reset(second))?, true);
    assert_eq!(
        db.handle(&json!({"op":"unlock","id":second,"password":"new passphrase"}))?,
        doc
    );
    let exposed: i64 = Connection::open(tmp.db())?.query_row(
        "SELECT count(*) FROM notes WHERE title<>'' OR search<>''",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(exposed, 0);
    Ok(())
}

#[test]
fn legacy_recovery_key_can_enable_local_reset_once() -> Result<()> {
    let tmp = Scratch::new()?;
    let mut db = tmp.open()?;
    let id = db.handle(&json!({"op":"new"}))?.as_i64().unwrap();
    let password = "legacy password";
    let mut doc = body("unseen contents");
    db.handle(&json!({"op":"save","id":id,"title":"legacy","body":doc}))?;
    db.handle(&json!({"op":"lock","id":id,"password":password}))?;
    drop(db);

    // Recreate the v0.1.0 envelope using a deterministic test-only key.
    let sql = Connection::open(tmp.db())?;
    sql.execute_batch("DROP TABLE note_local_reset")?;
    let salt: Vec<u8> = sql.query_row("SELECT salt FROM notes WHERE id=?", [id], |r| r.get(0))?;
    let key = legacy_key(password, &salt);
    let code = format!("NP{}", "-ABABABAB".repeat(8));
    let envelope = legacy_seal(&[0xab; 32], [7; 24], &key, &format!("recovery/v1/{id}"));
    sql.execute(
        "INSERT INTO note_recovery(note,envelope) VALUES(?,?)",
        rusqlite::params![id, envelope],
    )?;
    drop(sql);

    let mut db = tmp.open()?;
    let can_reset = json!({"op":"canResetLocally","id":id});
    let mut reset = json!({"op":"resetPassword","id":id,"password":"replacement password"});
    assert_eq!(db.handle(&can_reset)?, false);
    assert_eq!(search(&mut db, "")?[0]["hasRecovery"], true);
    assert!(db.handle(&reset).is_err());
    reset["credential"] = json!(code);
    assert!(db.handle(&reset)?.is_null());
    assert!(db.handle(&json!({"op":"read","id":id})).is_err());
    assert_eq!(search(&mut db, "")?[0]["hasRecovery"], false);
    assert_eq!(db.handle(&can_reset)?, true);
    reset["password"] = json!("next password");
    assert!(db.handle(&reset).is_err());
    db.handle(&json!({"op":"resetPassword","id":id,"password":"next password"}))?;
    doc["privateTitle"] = json!("legacy");
    assert_eq!(
        db.handle(&json!({"op":"unlock","id":id,"password":"next password"}))?,
        doc
    );
    Ok(())
}
