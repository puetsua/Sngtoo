//! Anima 1.0 (28 DiT blocks) vs Anima 2.9B (40 DiT blocks) LoRA layout detection
//! and automatic 28 -> 40 block-index remapping.
//!
//! Anima 2.9B keeps Anima 1.0's 28 transformer blocks and inserts 12 new blocks
//! between them. A 28-block LoRA loaded unmodified onto 40 blocks applies its
//! deltas to the wrong layers because indices 0..27 still exist. Remapping only
//! renames block indices in tensor keys; tensor bytes are copied verbatim into
//! an isolated cache copy. Original LoRA files are never modified.

use crate::config::AppConfig;
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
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

/// Anima-specific tensor signature: DiT blocks carrying adaLN modulation, or
/// plain DiT block cross-attention LoRA keys (Anima/Cosmos DiT naming).
pub fn has_anima_lora_keys(keys: &[String]) -> bool {
    keys.iter().any(|k| {
        dit_block_span(k).is_some()
            && (k.contains("adaln_modulation")
                || (k.starts_with("lora_unet_blocks_") && k.contains("cross_attn")))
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
/// `"anima29"` (40-block layout, either native 40-block or already remapped).
pub fn detect_lora_layout(keys: &[String], meta: &HashMap<String, String>, hint: &str) -> &'static str {
    if meta.get("anima_lora_remap").is_some_and(|v| v.contains("40")) {
        return "anima29";
    }
    let set: BTreeSet<usize> = keys.iter().filter_map(|k| dit_block_span(k).map(|(_, _, i)| i)).collect();
    if let Some(max) = set.last().copied() {
        if max >= 28 {
            return "anima29";
        }
        let all_in_map = set.iter().all(|i| ANIMA_28_TO_40.contains(i));
        let contiguous = (0..=max).all(|i| set.contains(&i));
        if all_in_map && !contiguous {
            return "anima29";
        }
        return "anima";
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
    if l.contains("anima29") || l.contains("am29") || l.contains("2.9b") || l.contains("2_9b") || l.contains("29b") {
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
    let raw = model_slots
        .get("diffusion_model")
        .or_else(|| model_slots.get("model"))?
        .trim();
    if raw.is_empty() {
        return None;
    }
    let by_filename = crate::pipeline::collect_model_file_map(&cfg.model_dirs);
    let path = crate::dgl_schedule::resolve_slot_file(raw, &[], &cfg.model_dirs, &by_filename)?;
    model_layout_from_path(&path)
}

/// Return `loras` with 28-block Anima LoRA paths swapped to cached 28->40
/// remapped copies when the target model is Anima 2.9B (40 blocks). Non-anima
/// targets, non-Anima LoRAs, already-40-layout LoRAs and disabled LoRAs are
/// untouched. Returned paths remain relative to the primary LoRA root so both
/// `/img_gen` and DGL `load_loras` can load them.
pub fn remap_loras_for_target(
    cfg: &AppConfig,
    recipe: &str,
    model_slots: &HashMap<String, String>,
    loras: &[crate::pipeline::LoraSelection],
) -> Vec<crate::pipeline::LoraSelection> {
    let mut out = loras.to_vec();
    let any_enabled = out.iter().any(|l| l.enabled && l.multiplier.is_finite() && l.multiplier.abs() > 0.001);
    if !any_enabled || target_model_layout(cfg, recipe, model_slots) != Some("anima29") {
        return out;
    }

    let roots = crate::lora::lora_roots(&cfg.model_dirs);
    let Some(primary_root) = roots.first() else { return out };

    for l in out.iter_mut().filter(|l| l.enabled && l.multiplier.is_finite() && l.multiplier.abs() > 0.001) {
        if is_remap_cache_path(&l.path) {
            continue;
        }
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
        if detect_lora_layout(&keys, &meta, &hint) != "anima" {
            continue;
        }
        match cache_file_for(cfg, &src, header_len, obj) {
            Ok(abs_cached) => {
                if let Ok(rel) = abs_cached.strip_prefix(primary_root) {
                    l.path = rel.to_string_lossy().replace('\\', "/");
                }
            }
            Err(e) => eprintln!("[lora_remap] Failed to remap {}: {e}", src.display()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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

        // Early-only contiguous prefix is assigned to the smaller layout, while
        // a remapped subset with interleaved gaps maps to 40 layout.
        let early28: Vec<String> = (0..5).map(|i| format!("diffusion_model.blocks.{i}.cross_attn.k.lora_A.weight")).collect();
        assert_eq!(detect_lora_layout(&early28, &meta, "x"), "anima");
        let early_remapped: Vec<String> = early28.iter().map(|k| remap_key_28_to_40(k)).collect();
        assert_eq!(detect_lora_layout(&early_remapped, &meta, "x"), "anima29");
        assert_eq!(detect_lora_layout(&[], &meta, "Anima29/foo"), "anima29");
        assert_eq!(detect_lora_layout(&[], &meta, "Anima/foo"), "anima");
    }

    #[test]
    fn model_block_count_distinguishes_base_and_29b() {
        let keys28: Vec<String> = (0..28).map(|i| format!("model.diffusion_model.blocks.{i}.adaln_modulation_mlp.1.weight")).collect();
        let keys40: Vec<String> = (0..40).map(|i| format!("model.diffusion_model.blocks.{i}.adaln_modulation_mlp.1.weight")).collect();
        assert_eq!(model_layout_from_keys(&keys28), Some("anima"));
        assert_eq!(model_layout_from_keys(&keys40), Some("anima29"));
        assert_eq!(model_layout_from_keys(&[]), None);
        assert_eq!(anima_layout_from_name("novaKemonoAM_v1029B.safetensors"), Some("anima29"));
        assert_eq!(anima_layout_from_name("anima-base-v1.0.safetensors"), None);
    }

    #[test]
    fn writes_valid_remapped_safetensors_with_identical_payload_and_cache_reuse() {
        let tmp = std::env::temp_dir().join(format!("sngtoo_remap_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("models/loras")).unwrap();

        let header = json!({
            "lora_unet_blocks_2_cross_attn_q_proj.lora_down.weight": { "dtype": "F32", "shape": [1], "data_offsets": [0, 4] },
            "lora_unet_blocks_5_cross_attn_q_proj.lora_down.weight": { "dtype": "F32", "shape": [1], "data_offsets": [4, 8] },
            "lora_te_layers_2_mlp.lora_up.weight": { "dtype": "F32", "shape": [1], "data_offsets": [8, 12] },
            "__metadata__": { "ss_base_model_version": "anima", "custom": "keep" }
        });
        let hbytes = serde_json::to_vec(&header).unwrap();
        let src = tmp.join("models/loras/anima_style.safetensors");
        let payload: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        {
            let mut f = File::create(&src).unwrap();
            f.write_all(&(hbytes.len() as u64).to_le_bytes()).unwrap();
            f.write_all(&hbytes).unwrap();
            f.write_all(&payload).unwrap();
        }

        let cfg = AppConfig { model_dirs: vec![tmp.join("models").to_string_lossy().to_string()], ..AppConfig::default_config() };
        let slots = HashMap::from([("diffusion_model".into(), "diffusion_models/am29_model.safetensors".to_string())]);
        // Non-Anima or missing model path: no remap.
        let loras = vec![crate::pipeline::LoraSelection { path: "anima_style.safetensors".into(), multiplier: 1.0, enabled: true }];
        assert_eq!(remap_loras_for_target(&cfg, "anima", &slots, &loras)[0].path, "anima_style.safetensors");

        // Real 40-block model header on disk triggers remap.
        fs::create_dir_all(tmp.join("models/diffusion_models")).unwrap();
        let model_keys: serde_json::Map<String, Value> = (0..40)
            .map(|i| (format!("model.diffusion_model.blocks.{i}.adaln_modulation_mlp.1.weight"), json!({"dtype":"F32","shape":[1],"data_offsets":[0,0]})))
            .collect();
        let mh = serde_json::to_vec(&Value::Object(model_keys)).unwrap();
        let mp = tmp.join("models/diffusion_models/am29_model.safetensors");
        {
            let mut f = File::create(&mp).unwrap();
            f.write_all(&(mh.len() as u64).to_le_bytes()).unwrap();
            f.write_all(&mh).unwrap();
        }

        let out = remap_loras_for_target(&cfg, "anima", &slots, &loras);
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

        // Relative cache path resolves back to the cached file for DGL load_loras.
        let resolved = crate::lora::resolve_lora_path(&cfg, &out[0].path).unwrap();
        assert!(resolved.ends_with(&out[0].path.replace('/', "\\")) || resolved.is_file());

        // Already-remapped path is idempotent and not re-converted.
        let again = remap_loras_for_target(&cfg, "anima", &slots, &out);
        assert_eq!(again[0].path, out[0].path);

        let _ = fs::remove_dir_all(&tmp);
    }
}
