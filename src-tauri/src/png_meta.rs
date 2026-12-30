//! Embed / extract Sngtoo generation metadata directly inside PNG `iTXt` chunks.

use crate::pipeline::GenerationMeta;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const META_KEYWORD: &str = "sngtoo";
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n'];

fn crc32(chunk_type: &[u8], data: &[u8]) -> u32 {
    static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (n, slot) in t.iter_mut().enumerate() {
            let mut c = n as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            }
            *slot = c;
        }
        t
    });
    let crc = chunk_type.iter().chain(data).fold(0xFFFF_FFFFu32, |c, &b| {
        table[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8)
    });
    crc ^ 0xFFFF_FFFF
}

fn push_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc32(chunk_type, data).to_be_bytes());
}

fn text_keyword(data: &[u8]) -> &[u8] {
    &data[..data.iter().position(|&b| b == 0).unwrap_or(data.len())]
}

fn decode_text_chunk(chunk_type: &[u8], data: &[u8]) -> Option<String> {
    let rest = &data[data.iter().position(|&b| b == 0)? + 1..];
    match chunk_type {
        b"tEXt" => Some(rest.iter().map(|&b| b as char).collect()),
        b"iTXt" if rest.len() >= 2 && rest[0] == 0 => {
            let mut after = &rest[2..];
            for _ in 0..2 {
                after = &after[after.iter().position(|&b| b == 0)? + 1..];
            }
            String::from_utf8(after.to_vec()).ok()
        }
        _ => None,
    }
}

pub fn embed_json(png: &[u8], json: &str) -> Option<Vec<u8>> {
    if png.len() < 8 || png[..8] != PNG_SIGNATURE {
        return None;
    }
    let mut itxt = Vec::with_capacity(META_KEYWORD.len() + 5 + json.len());
    itxt.extend_from_slice(META_KEYWORD.as_bytes());
    itxt.extend_from_slice(&[0, 0, 0, 0, 0]);
    itxt.extend_from_slice(json.as_bytes());

    let mut out = Vec::with_capacity(png.len() + itxt.len() + 12);
    out.extend_from_slice(&PNG_SIGNATURE);
    let (mut pos, mut inserted, mut saw_iend) = (8usize, false, false);
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes(png[pos..pos + 4].try_into().ok()?) as usize;
        let end = pos.checked_add(12)?.checked_add(len)?;
        if end > png.len() {
            return None;
        }
        let ctype = &png[pos + 4..pos + 8];
        let data = &png[pos + 8..pos + 8 + len];
        let is_ours = matches!(ctype, b"iTXt" | b"tEXt" | b"zTXt")
            && text_keyword(data) == META_KEYWORD.as_bytes();
        if !is_ours {
            out.extend_from_slice(&png[pos..end]);
        }
        if ctype == b"IHDR" && !inserted {
            push_chunk(&mut out, b"iTXt", &itxt);
            inserted = true;
        }
        pos = end;
        if ctype == b"IEND" {
            saw_iend = true;
            break;
        }
    }
    (inserted && saw_iend).then_some(out)
}

pub fn read_embedded_json_from_bytes(png: &[u8]) -> Option<String> {
    if png.len() < 8 || png[..8] != PNG_SIGNATURE {
        return None;
    }
    let mut pos = 8usize;
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes(png[pos..pos + 4].try_into().ok()?) as usize;
        let end = pos.checked_add(12)?.checked_add(len)?;
        if end > png.len() {
            return None;
        }
        let ctype = &png[pos + 4..pos + 8];
        let data = &png[pos + 8..pos + 8 + len];
        match ctype {
            b"iTXt" | b"tEXt" if len <= 16 * 1024 * 1024 => {
                if text_keyword(data) == META_KEYWORD.as_bytes() {
                    return decode_text_chunk(ctype, data);
                }
            }
            b"IEND" => return None,
            _ => {}
        }
        pos = end;
    }
    None
}

pub fn read_meta_from_bytes(bytes: &[u8]) -> Option<GenerationMeta> {
    read_embedded_json_from_bytes(bytes)
        .and_then(|s| serde_json::from_str::<GenerationMeta>(&s).ok())
}

pub fn read_embedded_json(path: &Path) -> Option<String> {
    let mut f = std::fs::File::open(path).ok()?;
    let mut sig = [0u8; 8];
    f.read_exact(&mut sig).ok()?;
    if sig != PNG_SIGNATURE {
        return None;
    }
    let mut header = [0u8; 8];
    loop {
        f.read_exact(&mut header).ok()?;
        let len = u32::from_be_bytes(header[..4].try_into().ok()?) as usize;
        let ctype: [u8; 4] = header[4..8].try_into().ok()?;
        match &ctype {
            b"iTXt" | b"tEXt" if len <= 16 * 1024 * 1024 => {
                let mut data = vec![0u8; len];
                f.read_exact(&mut data).ok()?;
                f.seek(SeekFrom::Current(4)).ok()?;
                if text_keyword(&data) == META_KEYWORD.as_bytes() {
                    return decode_text_chunk(&ctype, &data);
                }
            }
            b"IEND" => return None,
            _ => {
                f.seek(SeekFrom::Current(len as i64 + 4)).ok()?;
            }
        }
    }
}

pub fn read_meta_for_image(path: &Path) -> Option<GenerationMeta> {
    read_embedded_json(path)
        .and_then(|s| serde_json::from_str::<GenerationMeta>(&s).ok())
        .or_else(|| {
            std::fs::read_to_string(path.with_extension("json"))
                .ok()
                .and_then(|s| serde_json::from_str::<GenerationMeta>(&s).ok())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_png() -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(2, 2, image::Rgba([1, 2, 3, 255]));
        crate::util::encode_png_bytes(&image::DynamicImage::ImageRgba8(img)).unwrap()
    }

    #[test]
    fn png_meta_roundtrip_replace_and_validation() {
        assert!(embed_json(b"not a png", "{}").is_none());
        let png = tiny_png();
        let first = embed_json(&png, r#"{"a":"一"}"#).unwrap();
        let second = embed_json(&first, r#"{"b":2}"#).unwrap();
        image::load_from_memory(&second).expect("still a valid PNG");
        let dir = std::env::temp_dir().join(format!("sngtoo_pngmeta_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("t.png");
        std::fs::write(&p, &first).unwrap();
        assert_eq!(read_embedded_json_from_bytes(&first).as_deref(), Some(r#"{"a":"一"}"#));
        assert_eq!(read_embedded_json_from_bytes(&second).as_deref(), Some(r#"{"b":2}"#));
        assert_eq!(read_embedded_json_from_bytes(b"not a png"), None);
        assert_eq!(read_embedded_json(&p).as_deref(), Some(r#"{"a":"一"}"#));
        std::fs::write(&p, &second).unwrap();
        assert_eq!(read_embedded_json(&p).as_deref(), Some(r#"{"b":2}"#));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
