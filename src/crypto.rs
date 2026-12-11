use anyhow::{Context, Result, ensure};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, AeadCore, OsRng, Payload, rand_core::RngCore},
};
use std::fmt::Write;
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;

pub fn salt() -> [u8; 16] {
    let mut value = [0; 16];
    OsRng.fill_bytes(&mut value);
    value
}

pub fn derive(password: &str, salt: &[u8]) -> Result<Key> {
    ensure!(
        salt.len() == 16 && !password.is_empty(),
        "Enter your password."
    );
    let mut key = Zeroizing::new([0u8; 32]);
    let params = Params::new(32768, 3, 1, Some(32)).expect("fixed Argon2 parameters");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, key.as_mut())
        .map_err(|_| anyhow::anyhow!("Could not derive a key."))?;
    Ok(key)
}

// Each lock or password change gets an independent 256-bit wrapping key.
// Only the authenticated envelope is stored alongside the note.
pub fn issue_recovery(id: i64, note_key: &Key) -> Result<(String, Vec<u8>)> {
    let mut wrapping = Key::default();
    OsRng
        .try_fill_bytes(wrapping.as_mut())
        .map_err(|_| anyhow::anyhow!("Could not generate a recovery key."))?;
    let envelope = seal(
        Some(&wrapping),
        note_key.as_ref(),
        &format!("recovery/v1/{id}"),
    )?;
    let mut printable = String::with_capacity(74);
    printable.push_str("NP");
    for chunk in wrapping.chunks_exact(4) {
        printable.push('-');
        for byte in chunk {
            write!(printable, "{byte:02X}")?;
        }
    }
    Ok((printable, envelope))
}

pub fn recover(id: i64, credential: &str, envelope: &[u8]) -> Option<Key> {
    let code = credential.trim();
    if !code.is_ascii() || code.len() != 74 || !code[..3].eq_ignore_ascii_case("NP-") {
        return None;
    }
    let mut wrapping = Key::default();
    let mut parts = code[3..].split('-');
    for chunk in wrapping.chunks_exact_mut(4) {
        let part = parts.next()?;
        if part.len() != 8 || !part.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        chunk.copy_from_slice(&u32::from_str_radix(part, 16).ok()?.to_be_bytes());
    }
    let plain = Zeroizing::new(open(Some(&wrapping), envelope, &format!("recovery/v1/{id}")).ok()?);
    let mut key = Key::default();
    if plain.len() != key.len() {
        return None;
    }
    key.copy_from_slice(&plain);
    Some(key)
}

pub fn seal(key: Option<&Key>, bytes: &[u8], context: &str) -> Result<Vec<u8>> {
    let Some(key) = key else {
        return Ok(bytes.to_vec());
    };
    let cipher = XChaCha20Poly1305::new((&**key).into());
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let encrypted = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: bytes,
                aad: context.as_bytes(),
            },
        )
        .ok()
        .context("Could not protect this note.")?;
    let mut stored = nonce.to_vec();
    stored.extend(encrypted);
    Ok(stored)
}

pub fn open(key: Option<&Key>, stored: &[u8], context: &str) -> Result<Vec<u8>> {
    let Some(key) = key else {
        return Ok(stored.to_vec());
    };
    ensure!(stored.len() >= 40, "Incomplete encrypted data.");
    let cipher = XChaCha20Poly1305::new((&**key).into());
    cipher
        .decrypt(
            XNonce::from_slice(&stored[..24]),
            Payload {
                msg: &stored[24..],
                aad: context.as_bytes(),
            },
        )
        .ok()
        .context("Incorrect password or damaged note.")
}
