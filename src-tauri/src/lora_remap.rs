//! Anima 1.0 (28 DiT blocks) vs Anima 2.9B (40 DiT blocks) LoRA layout detection,
//! automatic 28 -> 40 block-index remapping, and 40-on-28 incompatibility guard.
//!
//! Anima 2.9B keeps Anima 1.0's 28 transformer blocks and inserts 12 new blocks
//! between them. A 28-block LoRA loaded unmodified onto 40 blocks applies its
//! deltas to the wrong layers because indices 0..27 still exist. Remapping only
//! renames block indices in tensor keys; tensor bytes are copied verbatim into
//! an isolated cache copy. Original LoRA files are never modified.

use crate::config::AppConfig;
use crate::pipeline::LoraSelection;
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const ANIMA_28_TO_40: [usize; 28] = [
    0, 1, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19, 20, 22, 23, 25, 26, 28, 29, 31, 32, 34, 35, 37, 38, 39,
];

/// Hidden cache folder inside the primary LoRA root. Keeping it under the
/// primary root lets `/sdcpp/v1/img_gen` reference cached files by plain
/// relative path (sd-server rejects absolute / non-primary relative paths).
pub const REMAP_CACHE_DIR: &str = ".sngtoo-cache";
const MAX_SAFETENSORS_HEADER: u64 = 64 * 1024 * 1024;
static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn is_remap_cache_path(path: &str) -> bool {
    path.split(['/', '\\']).any(|seg| seg == REMAP_CACHE_DIR)
}

/// Text-encoder / LLM-adapter / connector keys must never be remapped.
fn is_aux_block_key(key: &str) -> bool {
    key.starts_with("lora_te")
        || key.starts_with("lora_clip")
        || key.contains("text_encoder")
        || key.contains("llm_adapter")
        || key.contains("semantic_connector")
}

/// Locate the numeric DiT block index span (start, end, index) in an Anima
/// tensor key. Supports kohya `lora_unet_blocks_<N>_...` and diffusers/ComfyUI
/// `diffusion_model.blocks.<N>....` (including `model.diffusion_model.blocks.`).
fn dit_block_span(key: &str) -> Option<(usize, usize, usize)> {
    if is_aux_block_key(key) {
        return None;
    }
    const KOHYA: &str = "lora_unet_blocks_";
    if let Some(rest) = key.strip_prefix(KOHYA) {
        let digits: usize = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits == 0 || rest.as_bytes().get(digits) != Some(&b'_') {
            return None;
        }
        let idx: usize = rest[..digits].parse().ok()?;
        return Some((KOHYA.len(), KOHYA.len() + digits, idx));
    }
    const DOT: &str = ".blocks.";
    let start = if key.starts_with("blocks.") {
        "blocks.".len()
    } else if let Some(pos) = key.find(DOT) {
        pos + DOT.len()
    } else {
        return None;
    };
    let rest = &key[start..];
    let digits: usize = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 || rest.as_bytes().get(digits) != Some(&b'.') {
        return None;
    }
    let idx: usize = rest[..digits].parse().ok()?;
    Some((start, start + digits, idx))
}

/// Anima-specific tensor signature: DiT block attention / MLP / adaLN LoRA keys
/// in either kohya or diffusers naming (dit_block_span already excludes text
/// encoders, llm_adapter and connector keys, and plain `transformer_blocks` /
/// `down_blocks` / `input_blocks` do not match).
pub fn has_anima_lora_keys(keys: &[String]) -> bool {
    keys.iter().any(|k| {
        dit_block_span(k).is_some()
            && (k.contains("adaln_modulation")
                || k.contains("cross_attn")
                || k.contains("self_attn")
                || k.contains("mlp"))
    })
}

pub fn remap_key_28_to_40(key: &str) -> String {
    if let Some((s, e, idx)) = dit_block_span(key) {
        if idx < ANIMA_28_TO_40.len() {
            let mapped = ANIMA_28_TO_40[idx];
            if mapped != idx {
                return format!("{}{}{}", &key[..s], mapped, &key[e..]);
            }
        }
    }
    key.to_string()
}

/// Infer the DiT block layout a LoRA targets: `"anima"` (28-block layout) or
/// `"anima29"` (40-block layout). Indices above 27 or an explicit remap tag are
/// unambiguous 40-layout evidence. Ambiguous partial sets whose highest index is
/// below 28 default to `"anima"` so native 28-block LoRAs are never blocked on
/// their own architecture or skipped for remapping on 40-block models.
pub fn detect_lora_layout(keys: &[String], meta: &HashMap<String, String>, hint: &str) -> &'static str {
    if meta.get("anima_lora_remap").is_some_and(|v| v.contains("40")) {
        return "anima29";
    }
    let set: BTreeSet<usize> = keys.iter().filter_map(|k| dit_block_span(k).map(|(_, _, i)| i)).collect();
    if let Some(max) = set.last().copied() {
        return if max >= 28 { "anima29" } else { "anima" };
    }
    let h = hint.to_lowercase();
    if h.contains("anima29") || h.contains("am29") || h.contains("2.9b") || h.contains("2_9b") {
        "anima29"
    } else {
        "anima"
    }
}

pub fn anima_layout_from_name(name: &str) -> Option<&'static str> {
    let l = name.to_lowercase();
    if l.contains("am29")
        || l.contains("anima29")
        || l.contains("anima-29")
        || l.contains("anima_29")
        || l.contains("anima 29")
        || l.contains("2.9b")
        || l.contains("2_9b")
        || l.contains("29b")
    {
        Some("anima29")
    } else {
        None
    }
}

pub fn model_layout_from_keys(keys: &[String]) -> Option<&'static str> {
    let set: BTreeSet<usize> = keys
        .iter()
        .filter(|k| k.contains("adaln_modulation"))
        .filter_map(|k| dit_block_span(k).map(|(_, _, i)| i))
        .collect();
    let max = set.last().copied()?;
    Some(if max < 28 { "anima" } else { "anima29" })
}

pub(crate) fn read_header_value(path: &Path) -> Option<(u64, Value)> {
    let mut file = File::open(path).ok()?;
    let mut len_buf = [0u8; 8];
    file.read_exact(&mut len_buf).ok()?;
    let len = u64::from_le_bytes(len_buf);
    if len == 0 || len > MAX_SAFETENSORS_HEADER {
        return None;
    }
    let mut buf = vec![0u8; len as usize];
    file.read_exact(&mut buf).ok()?;
    let val = serde_json::from_slice::<Value>(&buf).ok()?;
    Some((len, val))
}

pub fn model_layout_from_path(path: &Path) -> Option<&'static str> {
    if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("safetensors")) {
        if let Some((_, val)) = read_header_value(path) {
            if let Some(obj) = val.as_object() {
                let keys: Vec<String> = obj.keys().filter(|k| k.as_str() != "__metadata__").cloned().collect();
                if let Some(layout) = model_layout_from_keys(&keys) {
                    return Some(layout);
                }
            }
        }
    }
    path.file_name().and_then(|n| n.to_str()).and_then(anima_layout_from_name)
}

fn model_layout_from_path_cached(path: &Path) -> Option<&'static str> {
    static CACHE: OnceLock<Mutex<HashMap<String, (u64, u64, Option<&'static str>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = path.to_string_lossy().to_lowercase();
    let meta_fs = fs::metadata(path).ok();
    let size = meta_fs.as_ref().map_or(0, |m| m.len());
    let mtime = meta_fs
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    if let Ok(c) = cache.lock() {
        if let Some(&(s, t, l)) = c.get(&key) {
            if s == size && t == mtime {
                return l;
            }
        }
    }
    let layout = model_layout_from_path(path);
    if let Ok(mut c) = cache.lock() {
        if c.len() > 128 {
            c.clear();
        }
        c.insert(key, (size, mtime, layout));
    }
    layout
}

fn write_remapped_file(src: &Path, header_len: u64, src_obj: &Map<String, Value>, target: &Path, cache_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(cache_dir).map_err(|e| format!("Failed to create LoRA remap cache dir: {e}"))?;
    let mut new_obj = Map::new();
    for (k, v) in src_obj {
        if k == "__metadata__" {
            continue;
        }
        new_obj.insert(remap_key_28_to_40(k), v.clone());
    }
    let mut meta = src_obj
        .get("__metadata__")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    meta.insert("anima_lora_remap".into(), Value::String("28_to_40".into()));
    new_obj.insert("__metadata__".into(), Value::Object(meta));

    let mut header = serde_json::to_vec(&Value::Object(new_obj)).map_err(|e| format!("Failed to serialize LoRA header: {e}"))?;
    while header.len() % 8 != 0 {
        header.push(b' ');
    }

    let mut input = File::open(src).map_err(|e| format!("Failed to open LoRA {}: {e}", src.display()))?;
    input
        .seek(SeekFrom::Start(8 + header_len))
        .map_err(|e| format!("Failed to seek LoRA tensor data: {e}"))?;

    let tmp = cache_dir.join(format!(
        ".remap-{}-{}.tmp",
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let write_res = (|| -> Result<(), String> {
        let mut out = File::create(&tmp).map_err(|e| format!("Failed to create cache LoRA: {e}"))?;
        out.write_all(&(header.len() as u64).to_le_bytes()).map_err(|e| format!("Failed to write LoRA header length: {e}"))?;
        out.write_all(&header).map_err(|e| format!("Failed to write LoRA header: {e}"))?;
        std::io::copy(&mut input, &mut out).map_err(|e| format!("Failed to copy LoRA tensor data: {e}"))?;
        out.flush().map_err(|e| format!("Failed to flush cache LoRA: {e}"))?;
        drop(out);
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        if target.is_file() {
            return Ok(());
        }
        return Err(format!("Failed to finalize cache LoRA: {e}"));
    }
    prune_cache_dir(cache_dir);
    Ok(())
}

fn prune_cache_dir(cache_dir: &Path) {
    let Ok(rd) = fs::read_dir(cache_dir) else { return };
    let now = SystemTime::now();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let age = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| now.duration_since(t).ok());
        let Some(age) = age else { continue };
        let limit = if name.ends_with(".tmp") { 3600 } else { 14 * 24 * 3600 };
        if age.as_secs() > limit {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn cache_file_for(cfg: &AppConfig, src: &Path, header_len: u64, src_obj: &Map<String, Value>) -> Result<PathBuf, String> {
    let root = crate::lora::lora_roots(&cfg.model_dirs)
        .into_iter()
        .next()
        .ok_or_else(|| "No LoRA root available for Anima LoRA remap cache".to_string())?;
    let cache_dir = root.join(REMAP_CACHE_DIR);
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    fs::canonicalize(src)
        .unwrap_or_else(|_| src.to_path_buf())
        .to_string_lossy()
        .to_lowercase()
        .hash(&mut hasher);
    let meta_fs = fs::metadata(src).ok();
    let size = meta_fs.as_ref().map_or(0, |m| m.len());
    let mtime = meta_fs
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    size.hash(&mut hasher);
    mtime.hash(&mut hasher);
    header_len.hash(&mut hasher);
    "28to40-v1".hash(&mut hasher);
    let name = format!("anima28_{:016x}.safetensors", hasher.finish());
    let target = cache_dir.join(name);
    if !target.is_file() {
        write_remapped_file(src, header_len, src_obj, &target, &cache_dir)?;
    }
    Ok(target)
}

/// Resolve target model layout from the generation request's model slots.
fn target_model_layout(cfg: &AppConfig, recipe: &str, model_slots: &HashMap<String, String>) -> Option<&'static str> {
    if !recipe.to_ascii_lowercase().starts_with("anima") {
        return None;
    }
    let raw = ["diffusion_model", "model"]
        .iter()
        .filter_map(|k| model_slots.get(*k))
        .map(String::as_str)
        .map(str::trim)
        .find(|s| !s.is_empty())?;

    // Fast path: direct or model-dir relative candidates (no directory walk).
    let direct = PathBuf::from(raw);
    if direct.is_file() {
        return model_layout_from_path_cached(&direct);
    }
    let stripped = raw.split_once('/').map(|(_, r)| r).unwrap_or(raw);
    for dir in &cfg.model_dirs {
        for rel in [raw, stripped] {
            let p = Path::new(dir).join(rel);
            if p.is_file() {
                return model_layout_from_path_cached(&p);
            }
        }
    }

    // Fallback: filename lookup map (only when direct/relative lookup missed).
    let by_filename = crate::pipeline::collect_model_file_map(&cfg.model_dirs);
    let path = crate::dgl_schedule::resolve_slot_file(raw, &[], &cfg.model_dirs, &by_filename)?;
    model_layout_from_path_cached(&path)
}

struct EnabledLoraInfo {
    idx: usize,
    src: PathBuf,
    header_len: u64,
    obj: Map<String, Value>,
    layout: &'static str,
    has_dit_blocks: bool,
    display_path: String,
}

fn inspect_enabled_anima_loras(cfg: &AppConfig, loras: &[LoraSelection]) -> Vec<EnabledLoraInfo> {
    let mut infos = Vec::new();
    for (idx, l) in loras
        .iter()
        .enumerate()
        .filter(|(_, l)| l.enabled && l.multiplier.is_finite() && l.multiplier.abs() > 0.001)
    {
        let Some(src) = crate::lora::resolve_lora_path(cfg, &l.path) else { continue };
        let Some((header_len, header_val)) = read_header_value(&src) else { continue };
        let Some(obj) = header_val.as_object() else { continue };
        let meta: HashMap<String, String> = obj
            .get("__metadata__")
            .and_then(Value::as_object)
            .map(|m| {
                m.iter()
                    .map(|(k, v)| (k.clone(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        let keys: Vec<String> = obj.keys().filter(|k| k.as_str() != "__metadata__").cloned().collect();
        let hint = format!("{} {}", l.path, src.display());
        if crate::lora::detect_base_model(&meta, &hint, &keys) != "anima" {
            continue;
        }
        infos.push(EnabledLoraInfo {
            idx,
            src,
            header_len,
            obj: obj.clone(),
            layout: detect_lora_layout(&keys, &meta, &hint),
            has_dit_blocks: keys.iter().any(|k| dit_block_span(k).is_some()),
            display_path: l.path.clone(),
        });
    }
    infos
}

/// Validate layout compatibility and prepare LoRA selections for generation.
/// - Native 40-layout Anima LoRAs on a 28-block target return a descriptive error.
/// - 28-layout Anima LoRAs on a 40-block target are swapped to cached remapped
///   relative paths under the primary LoRA root (loadable by `/img_gen` and DGL).
/// - Non-Anima recipes, non-Anima LoRAs and matching layouts pass through unchanged.
pub fn prepare_loras_for_target(
    cfg: &AppConfig,
    recipe: &str,
    model_slots: &HashMap<String, String>,
    loras: &[LoraSelection],
) -> Result<Vec<LoraSelection>, String> {
    let mut out = loras.to_vec();
    if !recipe.to_ascii_lowercase().starts_with("anima") {
        return Ok(out);
    }
    let infos = inspect_enabled_anima_loras(cfg, loras);
    if infos.is_empty() {
        return Ok(out);
    }
    let target_layout = target_model_layout(cfg, recipe, model_slots);
    if target_layout == Some("anima") {
        // Only guard on real DiT block index evidence, never on folder/name hints
        // (text-encoder-only LoRAs have no DiT block mismatch to guard against).
        let incompatible: Vec<&str> = infos
            .iter()
            .filter(|i| i.layout == "anima29" && i.has_dit_blocks)
            .map(|i| i.display_path.as_str())
            .collect();
        if !incompatible.is_empty() {
            return Err(format!(
                "Anima 2.9B (40-block) LoRA is not compatible with Anima 1.0 (28-block) model: {}. Switch to an Anima 2.9B model or use a 28-block LoRA.",
                incompatible.join(", ")
            ));
        }
        return Ok(out);
    }
    if target_layout == Some("anima29") {
        let Some(primary_root) = crate::lora::lora_roots(&cfg.model_dirs).into_iter().next() else { return Ok(out) };
        for info in infos.into_iter().filter(|i| i.layout == "anima" && i.has_dit_blocks && !is_remap_cache_path(&i.display_path)) {
            match cache_file_for(cfg, &info.src, info.header_len, &info.obj) {
                Ok(abs_cached) => {
                    if let Ok(rel) = abs_cached.strip_prefix(&primary_root) {
                        out[info.idx].path = rel.to_string_lossy().replace('\\', "/");
                    }
                }
                Err(e) => eprintln!("[lora_remap] Failed to remap {}: {e}", info.src.display()),
            }
        }
    }
    Ok(out)
}

/// Async wrapper that runs header I/O and first-time cache file copies off the
/// async runtime thread pool.
pub async fn prepare_loras_for_target_async(
    cfg: &AppConfig,
    recipe: &str,
    model_slots: &HashMap<String, String>,
    loras: &[LoraSelection],
) -> Result<Vec<LoraSelection>, String> {
    let cfg_c = cfg.clone();
    let recipe_c = recipe.to_string();
    let slots_c = model_slots.clone();
    let loras_c = loras.to_vec();
    tokio::task::spawn_blocking(move || prepare_loras_for_target(&cfg_c, &recipe_c, &slots_c, &loras_c))
        .await
        .map_err(|e| format!("Anima LoRA layout task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write_st_header(path: &Path, obj: &serde_json::Map<String, Value>, payload: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let hbytes = serde_json::to_vec(&Value::Object(obj.clone())).unwrap();
        let mut f = File::create(path).unwrap();
        f.write_all(&(hbytes.len() as u64).to_le_bytes()).unwrap();
        f.write_all(&hbytes).unwrap();
        f.write_all(payload).unwrap();
    }

    fn anima_model_obj(blocks: usize) -> Map<String, Value> {
        (0..blocks)
            .map(|i| (format!("model.diffusion_model.blocks.{i}.adaln_modulation_mlp.1.weight"), json!({"dtype":"F32","shape":[1],"data_offsets":[0,0]})))
            .collect()
    }

    #[test]
    fn map_matches_verified_anima_block_positions() {
        assert_eq!(ANIMA_28_TO_40.len(), 28);
        assert_eq!(ANIMA_28_TO_40[0], 0);
        assert_eq!(ANIMA_28_TO_40[1], 1);
        assert_eq!(ANIMA_28_TO_40[2], 3);
        assert_eq!(ANIMA_28_TO_40[27], 39);
        let mut sorted = ANIMA_28_TO_40.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), 28);
    }

    #[test]
    fn remaps_kohya_and_diffusers_keys_without_touching_aux_keys() {
        assert_eq!(
            remap_key_28_to_40("lora_unet_blocks_2_cross_attn_q_proj.lora_down.weight"),
            "lora_unet_blocks_3_cross_attn_q_proj.lora_down.weight"
        );
        assert_eq!(
            remap_key_28_to_40("diffusion_model.blocks.27.mlp.layer1.lora_B.weight"),
            "diffusion_model.blocks.39.mlp.layer1.lora_B.weight"
        );
        assert_eq!(
            remap_key_28_to_40("model.diffusion_model.blocks.5.hada_w1_a"),
            "model.diffusion_model.blocks.7.hada_w1_a"
        );
        for keep in [
            "lora_te_layers_2_mlp_down_proj.lora_up.weight",
            "lora_te1_text_model_encoder_layers_0_mlp_fc1.lora_down.weight",
            "diffusion_model.llm_adapter.blocks.2.self_attn.q_proj.lora_A.weight",
            "final_layer.linear.lora_down.weight",
            "lora_unet_blocks_0_cross_attn_q_proj.alpha",
        ] {
            assert_eq!(remap_key_28_to_40(keep), keep, "key must stay unchanged: {keep}");
        }
    }

    #[test]
    fn detects_28_and_40_layouts_across_native_and_remapped_files() {
        let meta: HashMap<String, String> = HashMap::new();
        let base_keys: Vec<String> = (0..28).map(|i| format!("lora_unet_blocks_{i}_cross_attn_q_proj.lora_down.weight")).collect();
        assert_eq!(detect_lora_layout(&base_keys, &meta, "x"), "anima");

        let remapped_keys: Vec<String> = base_keys.iter().map(|k| remap_key_28_to_40(k)).collect();
        assert_eq!(detect_lora_layout(&remapped_keys, &meta, "x"), "anima29");
        assert_eq!(
            detect_lora_layout(&base_keys, &HashMap::from([("anima_lora_remap".into(), "28_to_40".into())]), "x"),
            "anima29"
        );

        let native_40: Vec<String> = (0..40).map(|i| format!("diffusion_model.blocks.{i}.mlp.layer1.lora_A.weight")).collect();
        assert_eq!(detect_lora_layout(&native_40, &meta, "x"), "anima29");

        // Ambiguous <28 partial sets default to 28 layout even if non-contiguous.
        for early in [(0..5).collect::<Vec<usize>>(), vec![0, 1, 3, 4]] {
            let keys: Vec<String> = early.iter().map(|i| format!("diffusion_model.blocks.{i}.cross_attn.k.lora_A.weight")).collect();
            assert_eq!(detect_lora_layout(&keys, &meta, "x"), "anima");
        }
        assert_eq!(detect_lora_layout(&[], &meta, "Anima29/foo"), "anima29");
        assert_eq!(detect_lora_layout(&[], &meta, "Anima/foo"), "anima");
    }

    #[test]
    fn has_anima_lora_keys_covers_partial_module_variants_and_formats() {
        let cases = [
            "diffusion_model.blocks.3.cross_attn.q_proj.lora_A.weight",
            "model.diffusion_model.blocks.3.self_attn.q_proj.lora_B.weight",
            "lora_unet_blocks_3_self_attn_q_proj.lora_down.weight",
            "lora_unet_blocks_7_mlp_layer1.lora_down.weight",
            "diffusion_model.blocks.0.mlp.layer2.lora_A.weight",
        ];
        for k in cases {
            assert!(has_anima_lora_keys(&[k.to_string()]), "expected Anima signature for {k}");
            assert_eq!(crate::lora::detect_base_model(&HashMap::new(), "plain_name.safetensors", &[k.to_string()]), "anima");
        }
        for non_anima in [
            "lora_unet_input_blocks_4_1_proj_in.lora_down.weight",
            "lora_unet_double_blocks_0_img_attn_qkv.lora_down.weight",
            "diffusion_model.transformer_blocks.0.attn.to_q.lora_A.weight",
            "diffusion_model.llm_adapter.blocks.0.self_attn.q_proj.lora_A.weight",
        ] {
            assert!(!has_anima_lora_keys(&[non_anima.to_string()]), "must not classify as Anima: {non_anima}");
        }
    }

    #[test]
    fn model_block_count_distinguishes_base_and_29b() {
        let keys28: Vec<String> = (0..28).map(|i| format!("model.diffusion_model.blocks.{i}.adaln_modulation_mlp.1.weight")).collect();
        let keys40: Vec<String> = (0..40).map(|i| format!("model.diffusion_model.blocks.{i}.adaln_modulation_mlp.1.weight")).collect();
        assert_eq!(model_layout_from_keys(&keys28), Some("anima"));
        assert_eq!(model_layout_from_keys(&keys40), Some("anima29"));
        assert_eq!(model_layout_from_keys(&[]), None);
        assert_eq!(anima_layout_from_name("novaKemonoAM_v1029B.safetensors"), Some("anima29"));
        assert_eq!(anima_layout_from_name("anima-29.safetensors"), Some("anima29"));
        assert_eq!(anima_layout_from_name("anima-base-v1.0.safetensors"), None);
    }

    #[test]
    fn writes_reuses_and_guards_remap_safetensors() {
        let tmp = std::env::temp_dir().join(format!("sngtoo_remap_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("models/loras")).unwrap();

        let header: Map<String, Value> = serde_json::from_value(json!({
            "lora_unet_blocks_2_cross_attn_q_proj.lora_down.weight": { "dtype": "F32", "shape": [1], "data_offsets": [0, 4] },
            "lora_unet_blocks_5_cross_attn_q_proj.lora_down.weight": { "dtype": "F32", "shape": [1], "data_offsets": [4, 8] },
            "lora_te_layers_2_mlp.lora_up.weight": { "dtype": "F32", "shape": [1], "data_offsets": [8, 12] },
            "__metadata__": { "ss_base_model_version": "anima", "custom": "keep" }
        })).unwrap();
        let src = tmp.join("models/loras/anima_style.safetensors");
        let payload: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        write_st_header(&src, &header, &payload);

        let model28 = tmp.join("models/diffusion_models/anima-base.safetensors");
        write_st_header(&model28, &anima_model_obj(28), &[]);
        let model40 = tmp.join("models/diffusion_models/am29_model.safetensors");
        write_st_header(&model40, &anima_model_obj(40), &[]);

        let cfg = AppConfig {
            model_dirs: vec![tmp.join("models").to_string_lossy().to_string()],
            ..AppConfig::default_config()
        };
        let slots40 = HashMap::from([
            ("diffusion_model".into(), "".to_string()),
            ("model".into(), "diffusion_models/am29_model.safetensors".to_string()),
        ]);
        let slots28 = HashMap::from([("diffusion_model".into(), "diffusion_models/anima-base.safetensors".to_string())]);
        let loras = vec![LoraSelection { path: "anima_style.safetensors".into(), multiplier: 1.0, enabled: true }];

        // Empty diffusion_model falls back to "model" slot (40 layout).
        let out = prepare_loras_for_target(&cfg, "anima", &slots40, &loras).unwrap();
        assert_eq!(out.len(), 1);
        assert!(out[0].path.starts_with(".sngtoo-cache/"), "expected relative cache path, got {}", out[0].path);
        assert_eq!(loras[0].path, "anima_style.safetensors", "input slice must not be mutated");

        let cached_path = tmp.join("models/loras").join(&out[0].path);
        let (len, val) = read_header_value(&cached_path).unwrap();
        let obj = val.as_object().unwrap();
        assert!(obj.get("lora_unet_blocks_3_cross_attn_q_proj.lora_down.weight").is_some());
        assert!(obj.get("lora_unet_blocks_7_cross_attn_q_proj.lora_down.weight").is_some());
        assert!(obj.get("lora_unet_blocks_2_cross_attn_q_proj.lora_down.weight").is_none());
        assert!(obj.get("lora_te_layers_2_mlp.lora_up.weight").is_some(), "text encoder key must stay unremapped");
        assert_eq!(obj["__metadata__"]["anima_lora_remap"], json!("28_to_40"));
        assert_eq!(obj["__metadata__"]["custom"], json!("keep"));

        let raw = fs::read(&cached_path).unwrap();
        assert_eq!(&raw[8 + len as usize..], &payload, "tensor payload must be byte-identical");

        // Cache-hit branch with ORIGINAL input path: reuses same file without rewriting.
        let mtime1 = fs::metadata(&cached_path).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        let out_cached_hit = prepare_loras_for_target(&cfg, "anima", &slots40, &loras).unwrap();
        assert_eq!(out_cached_hit[0].path, out[0].path);
        assert_eq!(fs::metadata(&cached_path).unwrap().modified().unwrap(), mtime1, "cache hit must not rewrite file");

        // Relative cache path resolves for DGL load_loras and is idempotent.
        assert!(crate::lora::resolve_lora_path(&cfg, &out[0].path).unwrap().is_file());
        let again = prepare_loras_for_target(&cfg, "anima", &slots40, &out).unwrap();
        assert_eq!(again[0].path, out[0].path);

        // Native 40-layout LoRA on a 28-block model target is rejected with an error.
        let native40_map: Map<String, Value> = (0..40)
            .map(|i| (format!("diffusion_model.blocks.{i}.self_attn.q_proj.lora_A.weight"), json!({"dtype":"F32","shape":[1],"data_offsets":[0,0]})))
            .collect();
        let native40_path = tmp.join("models/loras/native40.safetensors");
        write_st_header(&native40_path, &native40_map, &[]);
        let loras40 = vec![LoraSelection { path: "native40.safetensors".into(), multiplier: 1.0, enabled: true }];
        let err28 = prepare_loras_for_target(&cfg, "anima", &slots28, &loras40).unwrap_err();
        assert!(err28.contains("40-block") && err28.contains("28-block"), "unexpected error text: {err28}");
        // Same native40 LoRA passes unchanged on a 40-block model.
        assert_eq!(prepare_loras_for_target(&cfg, "anima", &slots40, &loras40).unwrap()[0].path, "native40.safetensors");
        // 28-layout LoRA on a 28-block model is NOT blocked and NOT remapped.
        assert_eq!(prepare_loras_for_target(&cfg, "anima", &slots28, &loras).unwrap()[0].path, "anima_style.safetensors");

        // Text-encoder-only LoRA inside an Anima29/ folder is neither rejected on 28
        // nor cached/remapped on 40 despite the folder-name hint.
        let te_map: Map<String, Value> = serde_json::from_value(json!({
            "lora_te_layers_0_mlp.lora_down.weight": { "dtype": "F32", "shape": [1], "data_offsets": [0, 4] },
            "__metadata__": { "ss_base_model_version": "anima" }
        })).unwrap();
        write_st_header(&tmp.join("models/loras/Anima29/te_only.safetensors"), &te_map, &[1, 2, 3, 4]);
        let loras_te = vec![LoraSelection { path: "Anima29/te_only.safetensors".into(), multiplier: 1.0, enabled: true }];
        assert_eq!(prepare_loras_for_target(&cfg, "anima", &slots28, &loras_te).unwrap()[0].path, "Anima29/te_only.safetensors");
        assert_eq!(prepare_loras_for_target(&cfg, "anima", &slots40, &loras_te).unwrap()[0].path, "Anima29/te_only.safetensors");

        let _ = fs::remove_dir_all(&tmp);
    }
}
