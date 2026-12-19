use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};

const AAD: &[u8] = b"oort-chatgpt-vault-v1";

#[derive(Serialize, Deserialize)]
struct Envelope {
    version: u8,
    nonce: String,
    ciphertext: String,
}

pub fn new_key() -> Vec<u8> {
    Aes256Gcm::generate_key(OsRng).to_vec()
}

pub fn seal(key: &[u8], data: &[u8]) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "Invalid ChatGPT encryption key")?;
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: data,
                aad: AAD,
            },
        )
        .map_err(|_| "Could not encrypt ChatGPT credentials")?;
    let encoded = serde_json::to_string(&Envelope {
        version: 1,
        nonce: STANDARD.encode(nonce),
        ciphertext: STANDARD.encode(ciphertext),
    })
    .map_err(|_| "Could not encode the ChatGPT vault".to_string())?;
    if encoded.len() > 4 * 1024 * 1024 {
        return Err("ChatGPT vault exceeded its size limit".into());
    }
    Ok(encoded)
}

pub fn unseal(key: &[u8], encoded: &str) -> Result<Vec<u8>, String> {
    if encoded.len() > 4 * 1024 * 1024 {
        return Err("ChatGPT vault exceeded its size limit".into());
    }
    let envelope: Envelope =
        serde_json::from_str(encoded).map_err(|_| "The ChatGPT vault is invalid")?;
    let nonce = STANDARD
        .decode(envelope.nonce)
        .map_err(|_| "The ChatGPT vault nonce is invalid")?;
    if envelope.version != 1 || nonce.len() != 12 {
        return Err("Unsupported ChatGPT vault format".into());
    }
    let ciphertext = STANDARD
        .decode(envelope.ciphertext)
        .map_err(|_| "The ChatGPT vault ciphertext is invalid")?;
    Aes256Gcm::new_from_slice(key)
        .map_err(|_| "Invalid ChatGPT encryption key")?
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: AAD,
            },
        )
        .map_err(|_| "ChatGPT vault authentication failed; credentials were not overwritten".into())
}
