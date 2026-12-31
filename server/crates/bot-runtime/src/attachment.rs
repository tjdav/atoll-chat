//! C2SP chunked attachment encryption compatible with the Atoll client upload format.

use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use hkdf::Hkdf;
use rand::RngCore;
use sha2::{Digest, Sha256};

pub const CHUNK_SIZE: usize = 16384;
pub const DEFAULT_BUCKETS: &[usize] = &[
    65_536,
    524_288,
    2_097_152,
    4_194_304,
    16_777_216,
    33_554_432,
    67_108_864,
    134_217_728,
];

#[derive(Debug, thiserror::Error)]
pub enum AttachmentCryptoError {
    #[error("attachment too large for standard upload buckets: {0} bytes")]
    TooLarge(usize),
    #[error("attachment plaintext is empty")]
    Empty,
    #[error("crypto operation failed: {0}")]
    Crypto(String),
}

#[derive(Debug, Clone)]
pub struct EncryptedAttachment {
    pub ciphertext: Vec<u8>,
    pub file_id: String,
    pub input_key: [u8; 32],
    pub padded_size: usize,
    pub original_size: usize,
    pub chunk_count: usize,
    pub nonce_prefix: [u8; 7],
    pub base_counter: i64,
    pub encrypted_size: usize,
}

fn pad_to_bucket(size: usize) -> Result<usize, AttachmentCryptoError> {
    DEFAULT_BUCKETS
        .iter()
        .copied()
        .find(|bucket| size <= *bucket)
        .ok_or(AttachmentCryptoError::TooLarge(size))
}

fn c2sp_info(salt: &[u8], purpose: &str, room_id: &str) -> Vec<u8> {
    let mut info = b"c2sp.org/chunked-encryption@v1+AEAD_AES_256_GCM".to_vec();
    info.push(0);
    info.extend_from_slice(salt);
    info.extend_from_slice(b"attachment");
    info.push(0);
    info.extend_from_slice(purpose.as_bytes());
    info.push(0);
    info.extend_from_slice(room_id.as_bytes());
    info
}

fn xor_counter_nonce(base: &[u8; 12], counter: u32) -> [u8; 12] {
    let mut nonce = *base;
    let counter_bytes = counter.to_be_bytes();
    for i in 0..4 {
        nonce[8 + i] ^= counter_bytes[i];
    }
    nonce
}

pub fn encrypt_attachment(
    plaintext: &[u8],
    purpose: &str,
    room_id: &str,
) -> Result<EncryptedAttachment, AttachmentCryptoError> {
    if plaintext.is_empty() {
        return Err(AttachmentCryptoError::Empty);
    }
    let padded_size = pad_to_bucket(plaintext.len())?;
    let mut padded = vec![0u8; padded_size];
    padded[..plaintext.len()].copy_from_slice(plaintext);

    let mut salt = [0u8; 24];
    let mut input_key = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut input_key);

    let hk = Hkdf::<Sha256>::new(None, &input_key);
    let mut material = [0u8; 76];
    hk.expand(&c2sp_info(&salt, purpose, room_id), &mut material)
        .map_err(|_| AttachmentCryptoError::Crypto("hkdf expand failed".into()))?;
    let file_key = &material[0..32];
    let mut base_nonce = [0u8; 12];
    base_nonce.copy_from_slice(&material[32..44]);
    let commitment = &material[44..76];

    let cipher = Aes256Gcm::new_from_slice(file_key)
        .map_err(|e| AttachmentCryptoError::Crypto(e.to_string()))?;
    let chunk_count = padded_size.div_ceil(CHUNK_SIZE);
    let mut ciphertext = Vec::with_capacity(56 + padded_size + 16 * chunk_count);
    ciphertext.extend_from_slice(&salt);
    ciphertext.extend_from_slice(commitment);
    for index in 0..chunk_count {
        let start = index * CHUNK_SIZE;
        let end = ((index + 1) * CHUNK_SIZE).min(padded_size);
        let chunk = &padded[start..end];
        let nonce_bytes = xor_counter_nonce(&base_nonce, index as u32);
        let encrypted = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), chunk)
            .map_err(|e| AttachmentCryptoError::Crypto(e.to_string()))?;
        ciphertext.extend_from_slice(&encrypted);
    }

    let digest = Sha256::digest(&ciphertext);
    let file_id: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let mut nonce_prefix = [0u8; 7];
    nonce_prefix.copy_from_slice(&salt[0..7]);

    Ok(EncryptedAttachment {
        encrypted_size: ciphertext.len(),
        ciphertext,
        file_id,
        input_key,
        padded_size,
        original_size: plaintext.len(),
        chunk_count,
        nonce_prefix,
        base_counter: 0,
    })
}

impl EncryptedAttachment {
    pub fn input_key_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.input_key)
    }

    pub fn nonce_prefix_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.nonce_prefix)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypts_c2sp_attachment_with_expected_manifest() {
        let plaintext = vec![7u8; 1000];
        let enc = encrypt_attachment(&plaintext, "message", "room_1").unwrap();
        assert_eq!(enc.padded_size, 65_536);
        assert_eq!(enc.original_size, 1000);
        assert_eq!(enc.chunk_count, 4);
        assert_eq!(enc.encrypted_size, 56 + 4 * (16_384 + 16));
        assert_eq!(enc.ciphertext.len(), enc.encrypted_size);
        assert_eq!(&enc.ciphertext[..7], &enc.nonce_prefix);
        assert_eq!(enc.file_id.len(), 64);
        assert!(enc
            .file_id
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_eq!(enc.nonce_prefix_b64().len(), 10);
        assert!(encrypt_attachment(&[], "message", "room_1").is_err());
    }

    #[test]
    fn pads_to_the_two_mib_bucket_before_the_four_mib_bucket() {
        let two_mib = vec![3u8; 2 * 1024 * 1024];
        let enc = encrypt_attachment(&two_mib, "message", "room_1").unwrap();
        assert_eq!(enc.padded_size, 2_097_152);
        assert_eq!(enc.chunk_count, 128);

        let above = vec![3u8; 2 * 1024 * 1024 + 1];
        let enc_above = encrypt_attachment(&above, "message", "room_1").unwrap();
        assert_eq!(enc_above.padded_size, 4_194_304);
    }
}
