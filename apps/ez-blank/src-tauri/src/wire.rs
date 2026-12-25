//! How the page and the app pass bytes to each other: a little JSON, then the bytes as they are.
//! Page updates and photos are binary, so nothing is turned into text on the way.
//!
//! `head length (u32, little endian) | JSON [head, sizes] | the byte strings, one after another`

use serde::{de::DeserializeOwned, Serialize};

pub fn encode(head: &impl Serialize, blobs: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let sizes: Vec<usize> = blobs.iter().map(Vec::len).collect();
    let json = serde_json::to_vec(&(head, &sizes)).map_err(|error| error.to_string())?;
    let mut message = Vec::with_capacity(4 + json.len() + sizes.iter().sum::<usize>());
    message.extend_from_slice(&(json.len() as u32).to_le_bytes());
    message.extend_from_slice(&json);
    for blob in blobs {
        message.extend_from_slice(blob);
    }
    Ok(message)
}

pub fn decode<T: DeserializeOwned>(message: &[u8]) -> Result<(T, Vec<&[u8]>), String> {
    let malformed = || "Malformed message.".to_string();
    let (length, rest) = message.split_first_chunk::<4>().ok_or_else(malformed)?;
    let length = u32::from_le_bytes(*length) as usize;
    let (json, mut bytes) = rest.split_at_checked(length).ok_or_else(malformed)?;
    let (head, sizes): (T, Vec<usize>) =
        serde_json::from_slice(json).map_err(|error| error.to_string())?;
    let mut blobs = Vec::with_capacity(sizes.len());
    for size in sizes {
        let (blob, after) = bytes.split_at_checked(size).ok_or_else(malformed)?;
        blobs.push(blob);
        bytes = after;
    }
    Ok((head, blobs))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn a_message_reads_back_as_it_was_written() {
        let blobs = vec![vec![1, 2, 3], vec![], vec![0, 255]];
        let message = encode(&json!({ "text": "héllo" }), &blobs).unwrap();
        let (head, read): (Value, _) = decode(&message).unwrap();
        assert_eq!(head, json!({ "text": "héllo" }));
        assert_eq!(read, blobs);
    }

    #[test]
    fn a_cut_or_foreign_message_is_refused() {
        let message = encode(&json!({}), &[vec![1, 2, 3]]).unwrap();
        for length in 0..message.len() {
            assert!(decode::<Value>(&message[..length]).is_err(), "{length}");
        }
        assert!(decode::<Value>(&[255, 255, 255, 255, 1]).is_err());
    }
}
