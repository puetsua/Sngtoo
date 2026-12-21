use base64::Engine as _;
use image::{DynamicImage, ImageFormat};
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;
use tract_onnx::prelude::*;

static ATOMIC_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn default_true() -> bool { true }

pub fn is_sngtoo_path(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("sngtoo"))
}

fn write_atomic_inner(path: &Path, content: &[u8], allow_fallback: bool) -> Result<(), String> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create folder {}: {e}", parent.display()))?;
    }
    let stem = path.file_name().and_then(|s| s.to_str()).unwrap_or("sngtoo");
    let seq = ATOMIC_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_file_name(format!(".{stem}.tmp-{}-{seq}", std::process::id()));
    if let Err(e) = std::fs::write(&tmp, content) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Failed to write {}: {e}", path.display()));
    }
    if let Err(rename_err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        if !allow_fallback {
            return Err(format!("Failed to replace {} atomically: {rename_err}", path.display()));
        }
        std::fs::write(path, content)
            .map_err(|e| format!("Failed to save {} (rename: {rename_err}; write: {e})", path.display()))?;
    }
    Ok(())
}

/// Crash-safe atomic write via a unique sibling temp file, with direct-write fallback.
pub fn write_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    write_atomic_inner(path, content, true)
}

/// Strict atomic replace via a unique sibling temp file; never truncates the target on rename failure.
pub fn write_atomic_strict(path: &Path, content: &[u8]) -> Result<(), String> {
    write_atomic_inner(path, content, false)
}

pub fn decode_base64_bytes(input: &str) -> Result<Vec<u8>, String> {
    let b64 = input.split_once(',').map(|(_, r)| r).unwrap_or(input).trim();
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Image base64 decode error: {e}"))
}

pub fn decode_image_data_url(input: &str) -> Result<DynamicImage, String> {
    let bytes = decode_base64_bytes(input)?;
    image::load_from_memory(&bytes).map_err(|e| format!("Image decode error: {e}"))
}

pub fn encode_png_bytes(img: &DynamicImage) -> Result<Vec<u8>, String> {
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, ImageFormat::Png).map_err(|e| format!("PNG encode error: {e}"))?;
    Ok(buf.into_inner())
}

pub fn encode_png_data_url(img: &DynamicImage) -> Result<String, String> {
    let b64 = base64::engine::general_purpose::STANDARD.encode(encode_png_bytes(img)?);
    Ok(format!("data:image/png;base64,{b64}"))
}

pub async fn get_json<T: DeserializeOwned>(client: &reqwest::Client, url: impl AsRef<str>) -> Result<T, String> {
    let url = url.as_ref();
    let resp = client.get(url).send().await.map_err(|e| format!("Request failed ({url}): {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} from {url}", resp.status()));
    }
    resp.json::<T>().await.map_err(|e| format!("JSON decode failed ({url}): {e}"))
}

type OnnxKey = (PathBuf, u64, u64, [usize; 4]);
static ONNX_CACHE: OnceLock<Mutex<HashMap<OnnxKey, Arc<TypedRunnableModel>>>> = OnceLock::new();

pub fn load_onnx_model(
    path: &Path,
    input_shape: [usize; 4],
    min_bytes: u64,
    kind_label: &str,
) -> Result<Arc<TypedRunnableModel>, String> {
    let md = std::fs::metadata(path)
        .map_err(|_| format!("{kind_label} not found at {}", path.display()))?;
    if !md.is_file() || (min_bytes > 0 && md.len() <= min_bytes) {
        return Err(format!("{kind_label} looks incomplete: {}", path.display()));
    }
    let mtime = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let key = (path.to_path_buf(), md.len(), mtime, input_shape);
    let cache = ONNX_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = cache.lock().map_err(|e| e.to_string())?;
    if let Some(m) = guard.get(&key) {
        return Ok(Arc::clone(m));
    }
    let model = tract_onnx::onnx()
        .model_for_path(path)
        .map_err(|e| format!("Failed to load ONNX {}: {e}", path.display()))?
        .with_input_fact(0, f32::fact(input_shape).into())
        .map_err(|e| format!("ONNX input fact error: {e}"))?
        .into_optimized()
        .map_err(|e| format!("ONNX optimize error: {e}"))?
        .into_runnable()
        .map_err(|e| format!("ONNX runnable error: {e}"))?;
    guard.insert(key, Arc::clone(&model));
    Ok(model)
}
