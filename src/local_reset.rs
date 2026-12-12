//! Windows-user protection for the reset copy of a note's encryption key.
use crate::crypto::Key;
use anyhow::{Context, Result};
use std::{ptr, slice};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB as Blob, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};
use zeroize::Zeroize;

const MAX_BLOB: usize = 16 * 1024;

// Only DPAPI-owned output buffers enter this wrapper. In particular, the
// unprotected key must be wiped even when its length is invalid.
#[derive(Default)]
struct Output(Blob);

impl Output {
    fn bytes(&mut self) -> &mut [u8] {
        if self.0.pbData.is_null() {
            return &mut [];
        }
        // SAFETY: DPAPI allocated cbData bytes and this wrapper owns them.
        unsafe { slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize) }
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        self.bytes().zeroize();
        unsafe { LocalFree(self.0.pbData.cast()) };
    }
}

fn input(bytes: &[u8]) -> Blob {
    Blob {
        cbData: bytes.len() as u32,
        // The Windows input structure uses a mutable pointer for read-only data.
        pbData: bytes.as_ptr().cast_mut(),
    }
}

fn entropy(id: i64, salt: &[u8]) -> Option<Vec<u8>> {
    (salt.len() == 16).then(|| {
        [
            b"noteplus/local-reset/v1".as_slice(),
            &id.to_le_bytes(),
            salt,
        ]
        .concat()
    })
}

pub fn wrap(id: i64, salt: &[u8], key: &Key) -> Result<Vec<u8>> {
    let context = entropy(id, salt).context("Invalid note salt.")?;
    let mut out = Output::default();
    // Both inputs live through the call. Omitting LOCAL_MACHINE scopes this
    // operation to the current Windows user.
    let ok = unsafe {
        CryptProtectData(
            &input(key.as_ref()),
            ptr::null(),
            &input(&context),
            ptr::null(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out.0,
        )
    };
    let bytes = out.bytes();
    anyhow::ensure!(
        ok != 0 && (1..=MAX_BLOB).contains(&bytes.len()),
        "Windows could not enable password reset for this note."
    );
    Ok(bytes.to_vec())
}

pub fn unwrap(id: i64, salt: &[u8], data: &[u8]) -> Option<Key> {
    if !(1..=MAX_BLOB).contains(&data.len()) {
        return None;
    }
    let context = entropy(id, salt)?;
    let mut out = Output::default();
    let ok = unsafe {
        CryptUnprotectData(
            &input(data),
            ptr::null_mut(),
            &input(&context),
            ptr::null(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out.0,
        )
    };
    let mut key = Key::default();
    if ok == 0 || out.bytes().len() != key.len() {
        return None;
    }
    key.copy_from_slice(out.bytes());
    Some(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reset_is_bound_to_one_note_and_salt() -> Result<()> {
        let key = Key::new([42; 32]);
        let salt = [11; 16];
        let data = wrap(7, &salt, &key)?;
        assert_ne!(data.as_slice(), key.as_slice());
        assert_eq!(unwrap(7, &salt, &data), Some(key));
        assert!(unwrap(8, &salt, &data).is_none());
        assert!(unwrap(7, &[12; 16], &data).is_none());
        Ok(())
    }

    #[test]
    fn malformed_reset_data_is_rejected() -> Result<()> {
        let key = Key::default();
        let salt = [3; 16];
        let mut data = wrap(1, &salt, &key)?;
        assert!(wrap(1, &[], &key).is_err());
        assert!(unwrap(1, &[], &data).is_none());
        assert!(unwrap(1, &salt, &[]).is_none());
        assert!(unwrap(1, &salt, &[0; MAX_BLOB + 1]).is_none());
        assert!(unwrap(1, &salt, &data[..8]).is_none());
        *data.last_mut().unwrap() ^= 1;
        assert!(unwrap(1, &salt, &data).is_none());
        Ok(())
    }
}
