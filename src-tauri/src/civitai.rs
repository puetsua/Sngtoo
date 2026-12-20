use crate::config::AppConfig;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CivitaiInfo {
    pub model_id: u64,
    pub model_version_id: u64,
    pub model_name: String,
    pub version_name: String,
    #[serde(default)]
    pub base_model: Option<String>,
    #[serde(default)]
    pub trained_words: Vec<String>,
    #[serde(default)]
    pub images: Vec<String>,
    pub page_url: String,
    #[serde(default)]
    pub nsfw: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CivitaiCacheEntry {
    size_bytes: u64,
    modified_ts: u64,
    #[serde(default)]
    info: Option<CivitaiInfo>,
}

fn cache_path() -> PathBuf { AppConfig::resolve_base_dir().join("cache").join("civitai.json") }
static CACHE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn load_cache() -> HashMap<String, CivitaiCacheEntry> {
    std::fs::read_to_string(cache_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn store_cache_entry(key: String, entry: CivitaiCacheEntry) {
    let _guard = CACHE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut cache = load_cache();
    cache.insert(key, entry);
    let path = cache_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&cache) {
        let _ = std::fs::write(path, json);
    }
}

fn sha256_file(path: &PathBuf) -> Result<String, String> {
    use std::io::Read;
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65_536];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelVersionResponse {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    model_id: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    base_model: Option<String>,
    #[serde(default)]
    trained_words: Vec<String>,
    #[serde(default)]
    images: Vec<ImageResponse>,
    #[serde(default)]
    model: Option<ModelResponse>,
}

#[derive(Debug, Deserialize)]
struct ImageResponse {
    #[serde(default)]
    url: String,
    #[serde(default, rename = "type")]
    kind: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct ModelResponse {
    #[serde(default)]
    name: String,
    #[serde(default)]
    nsfw: bool,
}

fn parse_response(resp: ModelVersionResponse) -> CivitaiInfo {
    let model = resp.model.unwrap_or_default();
    let images = resp
        .images
        .into_iter()
        .filter(|img| !img.url.is_empty() && img.kind.as_deref() != Some("video"))
        .map(|img| img.url)
        .take(12)
        .collect();
    let page_url = if resp.model_id > 0 {
        format!("https://civitai.com/models/{}?modelVersionId={}", resp.model_id, resp.id)
    } else {
        String::new()
    };
    CivitaiInfo {
        model_id: resp.model_id,
        model_version_id: resp.id,
        model_name: model.name,
        version_name: resp.name,
        base_model: resp.base_model,
        trained_words: resp.trained_words,
        images,
        page_url,
        nsfw: model.nsfw,
    }
}

pub async fn get_info(
    cfg: &AppConfig,
    client: &reqwest::Client,
    lora_path: &str,
) -> Result<Option<CivitaiInfo>, String> {
    let Some(file_path) = crate::lora::resolve_lora_path(cfg, lora_path) else {
        return Ok(None);
    };
    let meta = std::fs::metadata(&file_path).map_err(|e| e.to_string())?;
    let size_bytes = meta.len();
    let modified_ts = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    let key = crate::lora::normalize_key(lora_path);

    if let Some(entry) = load_cache().get(&key) {
        if entry.size_bytes == size_bytes && entry.modified_ts == modified_ts {
            return Ok(entry.info.clone());
        }
    }

    let hash = tokio::task::spawn_blocking(move || sha256_file(&file_path))
        .await
        .map_err(|e| e.to_string())??;
    let resp = client
        .get(format!("https://civitai.com/api/v1/model-versions/by-hash/{hash}"))
        .header("Accept", "application/json")
        .header("User-Agent", "Sngtoo/0.4")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("Civitai request failed: {e}"))?;

    let info = if resp.status().as_u16() == 404 {
        None
    } else if !resp.status().is_success() {
        return Err(format!("Civitai HTTP {}", resp.status()));
    } else {
        Some(parse_response(
            resp.json::<ModelVersionResponse>()
                .await
                .map_err(|e| format!("Invalid Civitai response: {e}"))?,
        ))
    };

    store_cache_entry(key, CivitaiCacheEntry { size_bytes, modified_ts, info: info.clone() });
    Ok(info)
}
