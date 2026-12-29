use crate::config::AppConfig;
use crate::util::decode_base64_bytes;
use base64::Engine as _;
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
const MAX_TRIGGERS: usize = 8;
const THUMB_MAX: u32 = 384;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraEntry {
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub display_path: String,
    #[serde(default)]
    pub relative_path: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default = "unknown_base_model")]
    pub base_model: String,
    #[serde(default)]
    pub anima_layout: String,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub modified: String,
    #[serde(default)]
    pub modified_ts: u64,
    #[serde(default)]
    pub triggers: Vec<String>,
    #[serde(default)]
    pub output_name: Option<String>,
    #[serde(default)]
    pub has_thumbnail: bool,
    #[serde(default)]
    pub thumbnail_source: Option<String>,
    #[serde(default)]
    pub has_custom_cover: bool,
    #[serde(default)]
    pub missing: bool,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub last_used: Option<u64>,
}

fn unknown_base_model() -> String { "unknown".into() }

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LoraIndex {
    pub entries: Vec<LoraEntry>,
    pub scanned_at: String,
    #[serde(default)]
    pub from_cache: bool,
    #[serde(default)]
    pub roots: Vec<String>,
}

const LORA_INDEX_CACHE_VERSION: u32 = 3;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LoraIndexCache {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    entries: Vec<LoraEntry>,
}

pub fn normalize_key(path: &str) -> String { path.trim().replace('\\', "/").to_lowercase() }
fn cache_dir() -> PathBuf { AppConfig::resolve_base_dir().join("cache") }
fn index_cache_path() -> PathBuf { cache_dir().join("lora_index.json") }
fn thumbs_cache_dir() -> PathBuf { cache_dir().join("lora_thumbs") }

pub fn lora_roots(model_dirs: &[String]) -> Vec<PathBuf> {
    let (mut roots, mut seen) = (Vec::new(), HashSet::new());
    for dir in model_dirs {
        let base = Path::new(dir);
        let mut cands = vec![base.join("loras"), base.join("lora")];
        if base
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("loras") || n.eq_ignore_ascii_case("lora"))
        {
            cands.push(base.to_path_buf());
        }
        for c in cands {
            if c.is_dir() && seen.insert(normalize_key(&c.to_string_lossy())) {
                roots.push(c);
            }
        }
    }
    roots
}

fn load_cache() -> HashMap<String, LoraEntry> {
    std::fs::read_to_string(index_cache_path())
        .ok()
        .and_then(|s| serde_json::from_str::<LoraIndexCache>(&s).ok())
        .filter(|c| c.version == LORA_INDEX_CACHE_VERSION)
        .map(|c| c.entries.into_iter().map(|e| (normalize_key(&e.path), e)).collect())
        .unwrap_or_default()
}

fn save_cache(entries: &[LoraEntry]) {
    let path = index_cache_path();
    if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string_pretty(&LoraIndexCache { version: LORA_INDEX_CACHE_VERSION, entries: entries.to_vec() }) {
        let _ = std::fs::write(path, json);
    }
}

fn collect_safetensors(dir: &Path, root: &Path, depth: usize, out: &mut Vec<(PathBuf, String)>) {
    if depth > 10 { return; }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            if path.file_name().and_then(|n| n.to_str()) == Some(crate::lora_remap::REMAP_CACHE_DIR) { continue; }
            collect_safetensors(&path, root, depth + 1, out);
        } else if ft.is_file() && path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("safetensors")) {
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            out.push((path, rel));
        }
    }
}

pub fn lora_roots_for_config(cfg: &AppConfig) -> Vec<PathBuf> {
    let (mut roots, mut seen) = (Vec::new(), HashSet::new());
    let custom = cfg.lora_dir.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        if p.is_dir() && seen.insert(normalize_key(&p.to_string_lossy())) {
            roots.push(p);
        }
    }
    for r in lora_roots(&cfg.model_dirs) {
        if seen.insert(normalize_key(&r.to_string_lossy())) {
            roots.push(r);
        }
    }
    roots
}

pub fn resolve_lora_path(cfg: &AppConfig, lora_path: &str) -> Option<PathBuf> {
    resolve_engine_path(lora_path, &lora_roots_for_config(cfg))
}

fn resolve_engine_path(raw: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    let p = Path::new(raw);
    if p.is_file() { return Some(p.to_path_buf()); }
    roots.iter().map(|r| r.join(raw)).find(|p| p.is_file())
}

fn file_info(path: &Path) -> (u64, u64, String) {
    let meta = std::fs::metadata(path).ok();
    let size = meta.as_ref().map_or(0, |m| m.len());
    let mtime = meta.and_then(|m| m.modified().ok()).unwrap_or(SystemTime::UNIX_EPOCH);
    let ts = mtime.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    (size, ts, DateTime::<Local>::from(mtime).format("%Y-%m-%d").to_string())
}

fn read_safetensors_header(path: &Path) -> Option<Value> {
    crate::lora_remap::read_header_value(path).map(|(_, v)| v)
}

fn metadata_from_header(header: Option<&Value>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(obj) = header.and_then(|v| v.get("__metadata__")).and_then(Value::as_object) {
        for (k, v) in obj {
            out.insert(k.clone(), match v { Value::String(s) => s.clone(), other => other.to_string() });
        }
    }
    out
}

fn derive_triggers(meta: &HashMap<String, String>) -> Vec<String> {
    let (mut out, mut seen) = (Vec::new(), HashSet::new());
    let mut push = |tag: String| -> bool {
        if !tag.is_empty() && tag.len() <= 80 && seen.insert(tag.to_lowercase()) {
            out.push(tag);
        }
        out.len() >= MAX_TRIGGERS
    };
    for key in ["ss_trigger_words", "modelspec.trigger_phrase", "trigger_words", "ss_activation_text"] {
        if let Some(raw) = meta.get(key) {
            for tag in raw.split([',', '\n', ';']).map(|s| s.trim().trim_matches('"').trim().to_string()) {
                push(tag);
            }
        }
    }
    if let Some(obj) = meta.get("ss_tag_frequency").and_then(|r| serde_json::from_str::<Value>(r).ok()).and_then(|v| v.as_object().cloned()) {
        let mut counts: HashMap<String, u64> = HashMap::new();
        for group in obj.values().filter_map(Value::as_object) {
            for (tag, count) in group {
                *counts.entry(tag.clone()).or_insert(0) += count.as_u64().unwrap_or(0);
            }
        }
        let mut ranked: Vec<_> = counts.into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        for (tag, _) in ranked {
            if push(tag) { break; }
        }
    }
    out.truncate(MAX_TRIGGERS);
    out
}

pub(crate) fn detect_base_model(meta: &HashMap<String, String>, name_hint: &str, keys: &[String]) -> String {
    let hint = name_hint.to_lowercase();
    let mut both = hint.clone();
    for key in ["ss_base_model_version", "modelspec.architecture", "ss_sd_model_name", "ss_network_args"] {
        if let Some(v) = meta.get(key) { both.push(' '); both.push_str(&v.to_lowercase()); }
    }
    // Avoid matching unrelated words like "animal" / "animation" in file names.
    let both_clean = both.replace("animal", "").replace("animation", "");
    let hint_clean = hint.replace("animal", "").replace("animation", "");
    if both_clean.contains("anima") || hint_clean.contains("am29") || hint_clean.contains("anima29") || crate::lora_remap::has_anima_lora_keys(keys) { "anima" }
    else if both.contains("noobai") || hint.contains("noobai") {
        if both.contains("vpred") || both.contains("v-pred") || both.contains("v_pred") { "noobai_vpred" } else { "noobai" }
    }
    else if both.contains("illustrious") || hint.contains("ilxl") { "illustrious" }
    else if both.contains("pony") || both.contains("sdxl") || both.contains("stable-diffusion-xl") { "sdxl" }
    else if both.contains("sd_v1") || both.contains("stable-diffusion-v1") || both.contains("sd1") { "sd1" }
    else { "unknown" }
    .into()
}

fn find_sidecar(path: &Path) -> Option<PathBuf> {
    let (dir, stem) = (path.parent()?, path.file_stem()?.to_string_lossy());
    ["preview.png", "preview.jpg", "preview.jpeg", "preview.webp", "png", "jpg", "jpeg", "webp"]
        .into_iter()
        .map(|ext| dir.join(format!("{stem}.{ext}")))
        .find(|p| p.is_file())
}

fn metadata_preview_bytes(meta: &HashMap<String, String>) -> Option<Vec<u8>> {
    for (key, value) in meta {
        let lower = key.to_lowercase();
        if !(lower.contains("preview") || lower.contains("thumbnail") || lower.contains("cover")) { continue; }
        let trimmed = value.trim();
        if trimmed.len() < 64 { continue; }
        if let Ok(bytes) = decode_base64_bytes(trimmed) {
            if image::load_from_memory(&bytes).is_ok() {
                return Some(bytes);
            }
        }
    }
    None
}

fn copy_cached_meta(entry: &mut LoraEntry, c: &LoraEntry, include_file_info: bool) {
    entry.base_model = c.base_model.clone();
    entry.anima_layout = c.anima_layout.clone();
    entry.triggers = c.triggers.clone();
    entry.output_name = c.output_name.clone();
    entry.has_thumbnail = c.has_thumbnail;
    entry.thumbnail_source = c.thumbnail_source.clone();
    if include_file_info {
        entry.size_bytes = c.size_bytes;
        entry.modified = c.modified.clone();
        entry.modified_ts = c.modified_ts;
    }
}

fn populate_entry(entry: &mut LoraEntry, fs_path: &Path, cached: Option<&LoraEntry>) {
    if !fs_path.is_file() {
        entry.missing = true;
        if let Some(c) = cached { copy_cached_meta(entry, c, true); }
        return;
    }
    let (size, ts, date) = file_info(fs_path);
    (entry.size_bytes, entry.modified_ts, entry.modified) = (size, ts, date);
    if let Some(c) = cached.filter(|c| c.size_bytes == size && c.modified_ts == ts) {
        copy_cached_meta(entry, c, false);
        return;
    }
    let header = read_safetensors_header(fs_path);
    let meta = metadata_from_header(header.as_ref());
    let hint = format!("{} {}", entry.name, entry.path);
    let keys: Vec<String> = header.as_ref().and_then(Value::as_object)
        .map(|obj| obj.keys().filter(|k| k.as_str() != "__metadata__").cloned().collect())
        .unwrap_or_default();
    entry.base_model = detect_base_model(&meta, &hint, &keys);
    entry.anima_layout = if entry.base_model == "anima" {
        crate::lora_remap::detect_lora_layout(&keys, &meta, &hint).to_string()
    } else {
        String::new()
    };
    entry.triggers = derive_triggers(&meta);
    entry.output_name = meta.get("ss_output_name").cloned();
    let has_sidecar = find_sidecar(fs_path).is_some();
    let has_meta = !has_sidecar && metadata_preview_bytes(&meta).is_some();
    entry.has_thumbnail = has_sidecar || has_meta;
    entry.thumbnail_source = if has_sidecar { Some("sidecar".into()) } else if has_meta { Some("metadata".into()) } else { None };
}

fn make_entry(name: String, path: String, display_path: String, rel: String) -> LoraEntry {
    let folder = rel.rsplit_once('/').map_or(String::new(), |(f, _)| f.into());
    LoraEntry { name, path, display_path, relative_path: rel, folder, base_model: unknown_base_model(), ..Default::default() }
}

pub fn build_index(cfg: &AppConfig, engine_loras: &[Value], force: bool) -> LoraIndex {
    let roots = lora_roots_for_config(cfg);
    let cached = load_cache();
    let favorites: HashSet<String> = cfg.lora_favorites.iter().map(|p| normalize_key(p)).collect();
    let recent_map: HashMap<String, u64> = cfg.lora_recent.iter().map(|r| (normalize_key(&r.path), r.used_at)).collect();
    let lookup_cached = |key: &str, rel: &str| (!force).then(|| cached.get(key).or_else(|| cached.get(&normalize_key(rel)))).flatten();

    let mut by_fs_path: HashMap<String, LoraEntry> = HashMap::new();
    for root in &roots {
        let mut found = Vec::new();
        collect_safetensors(root, root, 0, &mut found);
        for (fs_path, rel) in found {
            let key = normalize_key(&fs_path.to_string_lossy());
            if by_fs_path.contains_key(&key) { continue; }
            let name = fs_path.file_stem().map_or_else(|| rel.clone(), |s| s.to_string_lossy().into());
            let mut entry = make_entry(name, rel.clone(), rel.clone(), rel.clone());
            populate_entry(&mut entry, &fs_path, lookup_cached(&key, &rel));
            by_fs_path.insert(key, entry);
        }
    }

    for value in engine_loras {
        let Some(path_str) = value.get("path").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else { continue };
        if crate::lora_remap::is_remap_cache_path(path_str) { continue; }
        let fs_path = resolve_engine_path(path_str, &roots).unwrap_or_else(|| PathBuf::from(path_str));
        let key = normalize_key(&fs_path.to_string_lossy());
        let name = value.get("name").and_then(Value::as_str).map(String::from).unwrap_or_else(|| {
            fs_path.file_stem().map_or_else(|| path_str.into(), |s| s.to_string_lossy().into())
        });
        let display = value.get("display_path").and_then(Value::as_str).map(String::from).unwrap_or_else(|| name.clone());
        let rel = roots.iter().find_map(|r| fs_path.strip_prefix(r).ok())
            .map(|s| s.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| display.replace('\\', "/"));
        let mut entry = make_entry(name, path_str.into(), display, rel.clone());
        populate_entry(&mut entry, &fs_path, lookup_cached(&key, &rel));
        by_fs_path.insert(key, entry);
    }

    let existing_rel: HashSet<String> = by_fs_path.values().map(|e| normalize_key(&e.relative_path)).collect();
    let existing_paths: HashSet<String> = by_fs_path.values().map(|e| normalize_key(&e.path)).collect();
    for (key, c) in &cached {
        if by_fs_path.contains_key(key) || existing_paths.contains(key) || existing_rel.contains(&normalize_key(&c.relative_path)) {
            continue;
        }
        let mut entry = c.clone();
        entry.missing = true;
        by_fs_path.insert(key.clone(), entry);
    }

    let mut entries: Vec<LoraEntry> = by_fs_path.into_values().map(|mut e| {
        let (pk, rk) = (normalize_key(&e.path), normalize_key(&e.relative_path));
        e.favorite = favorites.contains(&pk) || favorites.contains(&rk);
        e.last_used = recent_map.get(&pk).or_else(|| recent_map.get(&rk)).copied();
        e
    }).collect();
    entries.sort_by(|a, b| a.missing.cmp(&b.missing).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));

    let cache_entries: Vec<LoraEntry> = entries.iter().map(|e| {
        let mut c = e.clone();
        (c.favorite, c.last_used, c.has_custom_cover) = (false, None, false);
        c
    }).collect();
    save_cache(&cache_entries);

    for entry in &mut entries {
        let Some(cover) = lora_cover(cfg, &entry.path, &entry.relative_path) else { continue };
        entry.has_custom_cover = true;
        if !Path::new(cover).is_file() { continue; }
        entry.has_thumbnail = true;
        entry.thumbnail_source = Some(format!("cover:{cover}"));
    }

    LoraIndex {
        entries,
        scanned_at: Local::now().to_rfc3339(),
        from_cache: false,
        roots: roots.iter().map(|r| r.to_string_lossy().into()).collect(),
    }
}

fn thumbnail_cache_key(source: &Path, kind: &str) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    source.to_string_lossy().hash(&mut h);
    kind.hash(&mut h);
    if let Ok(m) = std::fs::metadata(source) {
        m.len().hash(&mut h);
        if let Some(s) = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()) { s.as_secs().hash(&mut h); }
    }
    format!("{:016x}.jpg", h.finish())
}

fn cached_or_encode(source: &Path, kind: &str, raw: &[u8]) -> Option<String> {
    let dir = thumbs_cache_dir();
    let _ = std::fs::create_dir_all(&dir);
    let cache_file = dir.join(thumbnail_cache_key(source, kind));
    let bytes = if cache_file.is_file() {
        std::fs::read(&cache_file).ok()?
    } else {
        let thumb = image::load_from_memory(raw).ok()?.thumbnail(THUMB_MAX, THUMB_MAX);
        let mut buf = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 82).encode_image(&thumb).ok()?;
        if let Ok(mut f) = File::create(&cache_file) { let _ = f.write_all(&buf); }
        buf
    };
    Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

pub fn cover_keys(cfg: &AppConfig, path: &str, relative_path: &str) -> HashSet<String> {
    let mut keys = HashSet::new();
    let mut add = |value: &str| {
        let key = normalize_key(value);
        if !key.is_empty() { keys.insert(key); }
    };
    add(path);
    add(relative_path);
    if let Some(resolved) = resolve_lora_path(cfg, path) {
        add(&resolved.to_string_lossy());
        for root in lora_roots_for_config(cfg) {
            if let Ok(rel) = resolved.strip_prefix(&root) {
                add(&rel.to_string_lossy());
            }
        }
    }
    keys
}

fn lora_cover<'a>(cfg: &'a AppConfig, path: &str, relative_path: &str) -> Option<&'a str> {
    let keys = cover_keys(cfg, path, relative_path);
    cfg.lora_covers
        .iter()
        .find(|(k, _)| keys.contains(&normalize_key(k)))
        .map(|(_, v)| v.as_str())
}

pub fn get_thumbnail_data_url(cfg: &AppConfig, lora_path: &str) -> Option<String> {
    let lora = resolve_lora_path(cfg, lora_path)?;
    if let Some(cover) = lora_cover(cfg, lora_path, "").map(Path::new).filter(|p| p.is_file()) {
        if let Some(url) = std::fs::read(cover).ok().and_then(|b| cached_or_encode(cover, "cover", &b)) {
            return Some(url);
        }
    }
    if let Some(sidecar) = find_sidecar(&lora) {
        if let Some(url) = std::fs::read(&sidecar).ok().and_then(|b| cached_or_encode(&sidecar, "sidecar", &b)) {
            return Some(url);
        }
    }
    let meta = metadata_from_header(read_safetensors_header(&lora).as_ref());
    metadata_preview_bytes(&meta).and_then(|b| cached_or_encode(&lora, "metadata", &b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_base_model_ignores_animal_words_and_uses_tensor_keys() {
        let meta: HashMap<String, String> = HashMap::new();
        assert_eq!(detect_base_model(&meta, "IllustriousXL/Ankha-Animal Crossing-IL.safetensors", &[]), "illustrious");
        assert_eq!(detect_base_model(&meta, "NoobAI/style_noobai.safetensors", &[]), "noobai");
        assert_eq!(detect_base_model(&meta, "noobai-xl-vpred-lora.safetensors", &[]), "noobai_vpred");
        assert_eq!(detect_base_model(&meta, "Anima/some.safetensors", &[]), "anima");
        let anima_keys = vec!["lora_unet_blocks_0_cross_attn_q_proj.lora_down.weight".to_string()];
        assert_eq!(detect_base_model(&meta, "unlabeled_style.safetensors", &anima_keys), "anima");
    }

    #[test]
    fn lora_roots_supports_plural_and_singular_lora_dirs() {
        let tmp = std::env::temp_dir().join(format!("sngtoo_lora_roots_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let plural = tmp.join("m1").join("loras");
        let singular = tmp.join("m2").join("lora");
        let direct = tmp.join("lora");
        std::fs::create_dir_all(&plural).unwrap();
        std::fs::create_dir_all(&singular).unwrap();
        std::fs::create_dir_all(&direct).unwrap();
        let roots = lora_roots(&[
            tmp.join("m1").to_string_lossy().into_owned(),
            tmp.join("m2").to_string_lossy().into_owned(),
            direct.to_string_lossy().into_owned(),
        ]);
        assert_eq!(roots, vec![plural, singular, direct]);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn lora_roots_for_config_includes_custom_dir_first() {
        let tmp = std::env::temp_dir().join(format!("sngtoo_lora_custom_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let custom = tmp.join("my_styles");
        let models = tmp.join("models");
        let sub = models.join("loras");
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        let mut cfg = AppConfig::default_config();
        cfg.model_dirs = vec![models.to_string_lossy().into_owned()];
        cfg.lora_dir = custom.to_string_lossy().into_owned();
        assert_eq!(lora_roots_for_config(&cfg), vec![custom, sub]);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

pub fn record_recent(cfg: &mut AppConfig, paths: &[String]) {
    if paths.is_empty() { return; }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    for path in paths {
        let key = normalize_key(path);
        cfg.lora_recent.retain(|r| normalize_key(&r.path) != key);
        cfg.lora_recent.insert(0, crate::config::LoraRecent { path: path.clone(), used_at: now });
    }
    cfg.lora_recent.truncate(50);
}
