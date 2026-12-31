use crate::config::AppConfig;
use crate::detailer::{
    run_detailer_pass, upscale_with_sd_cli, DetailerContext, DetailerOptions, DetailerProgressFn,
};
use crate::util::{default_true, encode_png_bytes, get_json, write_atomic_strict};
use base64::Engine as _;
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

const MCP_JOB_POLL_INTERVAL: Duration = Duration::from_millis(350);
const MCP_JOB_CANCEL_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraSelection {
    pub path: String,
    pub multiplier: f32,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiresOptions {
    pub enabled: bool,
    #[serde(default = "default_hires_upscaler")]
    pub upscaler: String,
    #[serde(default = "default_hires_scale")]
    pub scale: f32,
    #[serde(default = "default_hires_steps")]
    pub steps: u32,
    #[serde(default = "default_hires_denoise")]
    pub denoising_strength: f32,
    #[serde(default = "default_tile_size")]
    pub upscale_tile_size: u32,
}

fn default_hires_upscaler() -> String { "Latent".into() }
fn default_hires_scale() -> f32 { 1.5 }
fn default_hires_steps() -> u32 { 14 }
fn default_hires_denoise() -> f32 { 0.45 }
fn default_tile_size() -> u32 { 128 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptLayer {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub collapsed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub textarea_height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationMeta {
    pub prompt: String,
    pub negative_prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_layers: Option<Vec<PromptLayer>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_prompt_layers: Option<Vec<PromptLayer>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_layer_joiner: Option<String>,
    pub recipe: String,
    pub model_label: String,
    pub model_slots: HashMap<String, String>,
    pub width: u32,
    pub height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_height: Option<u32>,
    pub steps: u32,
    pub cfg_scale: f32,
    pub sampling_method: String,
    pub scheduler: String,
    pub clip_skip: i32,
    pub seed: i64,
    pub strength: f32,
    pub loras: Vec<LoraSelection>,
    pub created_at: String,
    pub elapsed_ms: Option<u64>,
    #[serde(default)]
    pub hires_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hires: Option<HiresOptions>,
    #[serde(default)]
    pub faces_fixed: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_fix: Option<DetailerOptions>,
    #[serde(default)]
    pub hands_fixed: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_fix: Option<DetailerOptions>,
    #[serde(default)]
    pub upscaled_with: Option<String>,
    #[serde(default)]
    pub control_net_label: Option<String>,
    #[serde(default)]
    pub control_type: Option<String>,
    #[serde(default)]
    pub control_strength: Option<f32>,
    #[serde(default)]
    pub vae_tiling: bool,
    #[serde(default)]
    pub circular_mode: Option<String>,
}

impl GenerationMeta {
    pub fn from_request(
        req: &GenerateRequest,
        seed: i64,
        width: u32,
        height: u32,
        elapsed_ms: Option<u64>,
        faces_fixed: usize,
        hands_fixed: usize,
    ) -> Self {
        let circular = crate::engine::normalize_circular_mode(&req.circular_mode);
        Self {
            prompt: req.prompt.clone(),
            negative_prompt: req.negative_prompt.clone(),
            prompt_layers: req.prompt_layers.clone(),
            negative_prompt_layers: req.negative_prompt_layers.clone(),
            prompt_layer_joiner: req.prompt_layer_joiner.clone(),
            recipe: req.recipe.clone(),
            model_label: req.model_label.clone(),
            model_slots: req.model_slots.clone(),
            width,
            height,
            base_width: Some(req.width),
            base_height: Some(req.height),
            steps: req.steps,
            cfg_scale: req.cfg_scale,
            sampling_method: req.sampling_method.clone(),
            scheduler: req.scheduler.clone(),
            clip_skip: req.clip_skip,
            seed,
            strength: req.strength,
            loras: req.loras.clone(),
            created_at: Local::now().to_rfc3339(),
            elapsed_ms,
            hires_enabled: req.hires.as_ref().is_some_and(|h| h.enabled),
            hires: req.hires.clone().filter(|h| h.enabled),
            faces_fixed,
            face_fix: req.face_fix.clone().filter(|f| f.enabled),
            hands_fixed,
            hand_fix: req.hand_fix.clone().filter(|h| h.enabled),
            upscaled_with: None,
            control_net_label: req.model_slots.get("control_net").cloned(),
            control_type: req.control_type.clone(),
            control_strength: req.control_image.as_ref().and(req.control_strength),
            vae_tiling: req.vae_tiling,
            circular_mode: (circular != "none").then(|| circular.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateRequest {
    pub prompt: String,
    pub negative_prompt: String,
    #[serde(default)]
    pub prompt_layers: Option<Vec<PromptLayer>>,
    #[serde(default)]
    pub negative_prompt_layers: Option<Vec<PromptLayer>>,
    #[serde(default)]
    pub prompt_layer_joiner: Option<String>,
    pub recipe: String,
    pub model_label: String,
    pub model_slots: HashMap<String, String>,
    pub width: u32,
    pub height: u32,
    pub steps: u32,
    pub cfg_scale: f32,
    pub sampling_method: String,
    pub scheduler: String,
    pub clip_skip: i32,
    pub seed: i64,
    pub loras: Vec<LoraSelection>,
    pub init_image: Option<String>,
    #[serde(default)]
    pub mask_image: Option<String>,
    #[serde(default)]
    pub ref_images: Vec<String>,
    #[serde(default)]
    pub control_image: Option<String>,
    #[serde(default)]
    pub control_strength: Option<f32>,
    #[serde(default)]
    pub control_type: Option<String>,
    pub strength: f32,
    pub preview: String,
    #[serde(default)]
    pub hires: Option<HiresOptions>,
    #[serde(default)]
    pub face_fix: Option<DetailerOptions>,
    #[serde(default)]
    pub hand_fix: Option<DetailerOptions>,
    #[serde(default)]
    pub vae_tiling: bool,
    #[serde(default)]
    pub circular_mode: String,
}

impl GenerateRequest {
    pub fn prepare(&mut self) -> Result<(), String> {
        self.prompt = strip_prompt_comments(&self.prompt);
        self.negative_prompt = strip_prompt_comments(&self.negative_prompt);
        if let Some(l) = self.prompt_layers.as_mut() { strip_layer_comments(l); }
        if let Some(l) = self.negative_prompt_layers.as_mut() { strip_layer_comments(l); }
        if let Some(f) = self.face_fix.as_mut() { f.prompt_override = strip_prompt_comments(&f.prompt_override); }
        if let Some(h) = self.hand_fix.as_mut() { h.prompt_override = strip_prompt_comments(&h.prompt_override); }
        self.width = self.width.clamp(64, 4096);
        self.height = self.height.clamp(64, 4096);
        self.steps = self.steps.clamp(1, 150);
        self.cfg_scale = if self.cfg_scale.is_finite() { self.cfg_scale.clamp(0.0, 30.0) } else { 7.0 };
        if self.prompt.is_empty() {
            return Err("Prompt is empty after removing comments.".into());
        }
        for (field, val) in [
            ("init_image", &self.init_image),
            ("mask_image", &self.mask_image),
            ("control_image", &self.control_image),
        ] {
            if let Some(s) = val.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if Self::is_url_like(s) {
                    return Err(format!("{field} must be base64 image data, not a URL."));
                }
            }
        }
        for s in &self.ref_images {
            let trimmed = s.trim();
            if !trimmed.is_empty() && Self::is_url_like(trimmed) {
                return Err("ref_images must contain base64 image data, not a URL.".into());
            }
        }
        Ok(())
    }

    fn is_url_like(s: &str) -> bool {
        let lower = s.to_ascii_lowercase();
        ["http://", "https://", "asset://", "tauri://", "blob:", "file://"]
            .iter()
            .any(|scheme| lower.starts_with(scheme))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryItem {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub created_at: String,
    pub meta: Option<GenerationMeta>,
}

pub fn resolve_seed(seed: i64) -> i64 {
    if seed >= 0 { return seed; }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(42, |d| d.as_nanos() as u64);
    let mut z = now.wrapping_add(0x9e3779b97f4a7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
    ((z ^ (z >> 31)) % 2_147_483_646 + 1) as i64
}

pub fn build_lora_json(loras: &[LoraSelection]) -> Value {
    Value::Array(
        loras
            .iter()
            .filter(|l| l.enabled && !l.path.trim().is_empty() && l.multiplier.is_finite() && l.multiplier.abs() > 0.001)
            .map(|l| json!({ "path": l.path, "multiplier": l.multiplier.clamp(-3.0, 3.0), "is_high_noise": false }))
            .collect(),
    )
}

pub fn strip_prompt_comments(raw: &str) -> String {
    let (mut lines, mut current, mut in_block, mut i) = (Vec::new(), String::new(), false, 0usize);
    let bytes = raw.as_bytes();
    let flush = |lines: &mut Vec<String>, cur: &mut String| {
        let cleaned = cur.trim();
        if !cleaned.is_empty() { lines.push(cleaned.to_string()); }
        cur.clear();
    };
    while i < bytes.len() {
        if in_block {
            if bytes.get(i..i + 2) == Some(b"*/") { in_block = false; i += 2; continue; }
            let ch = raw[i..].chars().next().unwrap();
            if ch == '\n' { flush(&mut lines, &mut current); }
            i += ch.len_utf8();
            continue;
        }
        if bytes.get(i..i + 2) == Some(b"\r\n") { flush(&mut lines, &mut current); i += 2; continue; }
        if bytes[i] == b'\n' { flush(&mut lines, &mut current); i += 1; continue; }
        if (bytes[i] == b'#' && current.trim().is_empty())
            || (bytes.get(i..i + 2) == Some(b"//") && !(i > 0 && bytes[i - 1] == b':'))
        {
            while i < bytes.len() && bytes[i] != b'\n' { i += 1; }
            continue;
        }
        if bytes.get(i..i + 2) == Some(b"/*") { in_block = true; i += 2; continue; }
        let ch = raw[i..].chars().next().unwrap();
        if ch != '\r' { current.push(ch); }
        i += ch.len_utf8();
    }
    flush(&mut lines, &mut current);

    let joined = lines.join("\n");
    let (mut out, mut prev_comma) = (String::with_capacity(joined.len()), false);
    for ch in joined.chars() {
        if ch == ',' {
            if prev_comma { continue; }
            prev_comma = true;
        } else if ch != ' ' && ch != '\t' {
            prev_comma = false;
        }
        out.push(ch);
    }
    out.trim().to_string()
}

pub fn strip_layer_comments(layers: &mut [PromptLayer]) {
    for l in layers { l.content = strip_prompt_comments(&l.content); }
}

pub fn build_img_gen_payload(req: &GenerateRequest, actual_seed: i64) -> Value {
    let clean_slots: serde_json::Map<String, Value> = req.model_slots.iter()
        .filter(|(_, v)| !v.trim().is_empty())
        .map(|(k, v)| (k.clone(), Value::String(v.clone())))
        .collect();
    let mut body = json!({
        "prompt": req.prompt, "negative_prompt": req.negative_prompt,
        "width": req.width, "height": req.height, "seed": actual_seed,
        "batch_count": 1, "embed_image_metadata": true,
        "lora": build_lora_json(&req.loras), "preview": req.preview, "preview_interval": 2,
        "output_format": "png", "output_compression": 100,
        "model": { "recipe": req.recipe, "models": clean_slots },
        "sample_params": {
            "sample_method": req.sampling_method, "scheduler": req.scheduler,
            "sample_steps": req.steps, "guidance": { "txt_cfg": req.cfg_scale }
        },
        "vae_tiling_params": {
            "enabled": req.vae_tiling, "tile_size_w": 0, "tile_size_h": 0,
            "target_overlap": 0.5, "rel_size_w": 0, "rel_size_h": 0
        }
    });
    if req.clip_skip > 0 { body["clip_skip"] = json!(req.clip_skip); }
    if req.recipe.starts_with("flux") && req.cfg_scale <= 1.5 {
        body["sample_params"]["guidance"]["distilled_guidance"] = json!(3.5);
    }
    if let Some(s) = req.init_image.as_deref().filter(|s| !s.trim().is_empty()) {
        body["init_image"] = json!(s);
        body["strength"] = json!(req.strength);
    }
    if let Some(s) = req.mask_image.as_deref().filter(|s| !s.trim().is_empty()) {
        body["mask_image"] = json!(s);
    }
    if !req.ref_images.is_empty() { body["ref_images"] = json!(req.ref_images); }
    if let Some(s) = req.control_image.as_deref().filter(|s| !s.trim().is_empty()) {
        body["control_image"] = json!(s);
        body["control_strength"] = json!(req.control_strength.unwrap_or(0.9).clamp(0.0, 2.0));
        if let Some(ct) = req.control_type.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "auto") {
            body["control_type"] = json!(ct);
        }
    }
    if let Some(h) = req.hires.as_ref().filter(|h| h.enabled && !h.upscaler.trim().is_empty()) {
        body["hires"] = json!({
            "enabled": true, "upscaler": h.upscaler, "scale": h.scale.clamp(1.1, 4.0),
            "target_width": 0, "target_height": 0, "steps": h.steps.clamp(1, 100),
            "denoising_strength": h.denoising_strength.clamp(0.1, 0.95),
            "upscale_tile_size": h.upscale_tile_size.clamp(64, 512),
        });
    }
    body
}

fn sanitize_segment(raw: &str) -> String {
    const RESERVED: [&str; 22] = [
        "CON","PRN","AUX","NUL","COM1","COM2","COM3","COM4","COM5","COM6","COM7","COM8","COM9",
        "LPT1","LPT2","LPT3","LPT4","LPT5","LPT6","LPT7","LPT8","LPT9",
    ];
    let cleaned: String = raw.chars().map(|c| if matches!(c, '<'|'>'|':'|'"'|'|'|'?'|'*'|'\0'|'\r'|'\n') { '_' } else { c }).collect();
    let trimmed = cleaned.trim().trim_matches('.');
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    let named = if RESERVED.contains(&stem.as_str()) { format!("_{trimmed}") } else { trimmed.to_string() };
    named.chars().take(200).collect()
}

fn seq_token_width(token: &str) -> usize {
    token.strip_prefix("seq:").and_then(|s| s.trim_end_matches('d').parse::<usize>().ok()).unwrap_or(5).clamp(1, 10)
}

fn replace_seq_tokens(template: &str, seq: u64) -> String {
    let (mut out, mut i) = (String::with_capacity(template.len() + 8), 0usize);
    while i < template.len() {
        if template[i..].starts_with("{seq") {
            if let Some(end) = template[i..].find('}') {
                let width = seq_token_width(&template[i + 1..i + end]);
                out.push_str(&format!("{seq:0>width$}"));
                i += end + 1;
                continue;
            }
        }
        let ch = template[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

enum SeqPart { Literal(String), Seq(usize), Wildcard }
const SEQ_WILDCARDS: [&str; 8] = ["date", "time", "year", "month", "day", "seed", "model", "suffix"];

fn parse_seq_template(template: &str) -> Vec<SeqPart> {
    let (mut parts, mut lit, mut i) = (Vec::new(), String::new(), 0usize);
    while i < template.len() {
        if template[i..].starts_with('{') {
            if let Some(end) = template[i..].find('}') {
                let tok = &template[i + 1..i + end];
                let kind = if tok == "seq" || tok.starts_with("seq:") { Some(SeqPart::Seq(seq_token_width(tok))) }
                    else if SEQ_WILDCARDS.contains(&tok) { Some(SeqPart::Wildcard) }
                    else { None };
                if let Some(p) = kind {
                    if !lit.is_empty() { parts.push(SeqPart::Literal(std::mem::take(&mut lit))); }
                    parts.push(p);
                    i += end + 1;
                    continue;
                }
            }
        }
        let ch = template[i..].chars().next().unwrap();
        lit.push(ch);
        i += ch.len_utf8();
    }
    if !lit.is_empty() { parts.push(SeqPart::Literal(lit)); }
    parts
}

fn match_seq_at(parts: &[SeqPart], idx: usize, stem: &str, off: usize, cap: Option<u64>, failed: &mut HashSet<(usize, usize, Option<u64>)>) -> Option<u64> {
    if !failed.insert((idx, off, cap)) { return None; }
    let rest = &stem[off..];
    let res = match parts.get(idx) {
        None => (rest.is_empty() || (rest.starts_with('_') && rest.len() > 1)).then_some(cap).flatten(),
        Some(SeqPart::Literal(lit)) => rest.strip_prefix(lit.as_str()).and_then(|_| match_seq_at(parts, idx + 1, stem, off + lit.len(), cap, failed)),
        Some(SeqPart::Wildcard) => (0..=rest.len()).filter(|&l| rest.is_char_boundary(l))
            .find_map(|l| match_seq_at(parts, idx + 1, stem, off + l, cap, failed)),
        Some(SeqPart::Seq(w)) => {
            let min_d = (*w).max(1);
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            (min_d..=digits).find_map(|l| {
                let v = rest[..l].parse::<u64>().ok()?;
                if cap.is_some_and(|prev| prev != v) { return None; }
                match_seq_at(parts, idx + 1, stem, off + l, Some(v), failed)
            })
        }
    };
    if res.is_some() { failed.remove(&(idx, off, cap)); }
    res
}

fn next_sequence_for_template(dir: &Path, file_tpl: Option<&str>) -> u64 {
    let parts = file_tpl.map(parse_seq_template);
    let mut max_seq = 0u64;
    if let Ok(rd) = std::fs::read_dir(dir) {
        for path in rd.flatten().map(|e| e.path()).filter(|p| p.is_file()) {
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
            let seq = if let Some(ref p) = parts {
                if ext != "png" { continue; }
                match_seq_at(p, 0, stem, 0, None, &mut HashSet::new())
            } else {
                if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") { continue; }
                let digits: String = stem.chars().take_while(char::is_ascii_digit).collect();
                (!digits.is_empty() && digits.len() <= 8).then(|| digits.parse::<u64>().ok()).flatten()
            };
            if let Some(n) = seq { max_seq = max_seq.max(n); }
        }
    }
    max_seq + 1
}

pub fn save_png_and_meta(output_dir: &str, filename_template: &str, png_bytes: &[u8], meta: Option<GenerationMeta>, suffix: &str) -> Result<GalleryItem, String> {
    let now = Local::now();
    let seed = meta.as_ref().map_or(0, |m| m.seed);
    let model_clean = sanitize_segment(meta.as_ref().map_or("image", |m| m.model_label.as_str()));
    let tpl = if filename_template.trim().is_empty() { "{date}/{seq:5d}_{seed}" } else { filename_template.trim() };
    let pre = tpl
        .replace("{date}", &now.format("%Y-%m-%d").to_string())
        .replace("{time}", &now.format("%H%M%S").to_string())
        .replace("{year}", &now.format("%Y").to_string())
        .replace("{month}", &now.format("%m").to_string())
        .replace("{day}", &now.format("%d").to_string())
        .replace("{seed}", &seed.to_string())
        .replace("{model}", &model_clean)
        .replace("{suffix}", suffix);

    let mut raw_parts: Vec<String> = pre.replace('\\', "/").split('/').map(sanitize_segment)
        .filter(|s| !s.is_empty() && s != "." && s != "..").collect();
    if let Some(last) = raw_parts.last_mut() { *last = last.replace("{seq_", "{seq:"); }

    let (dir_parts, file_tpl) = match raw_parts.len() {
        0 => (vec![now.format("%Y-%m-%d").to_string()], format!("{{seq:5d}}_{seed}")),
        1 => (Vec::new(), raw_parts[0].clone()),
        n => (raw_parts[..n - 1].to_vec(), raw_parts[n - 1].clone()),
    };

    let mut target_dir = PathBuf::from(output_dir);
    for seg in &dir_parts { target_dir.push(seg); }
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Failed to create output directory {}: {e}", target_dir.display()))?;

    let has_suffix_token = tpl.contains("{suffix}");
    let has_seq = file_tpl.find("{seq").is_some_and(|s| file_tpl[s..].contains('}'));
    let file_match_tpl = tpl.replace('\\', "/").split('/').map(|s| sanitize_segment(s).replace("{seq_", "{seq:"))
        .filter(|s| !s.is_empty() && s != "." && s != "..").last().unwrap_or_else(|| file_tpl.clone());
    let mut seq = next_sequence_for_template(&target_dir, has_seq.then_some(file_match_tpl.as_str()));
    let base_candidate = (!has_seq).then(|| replace_seq_tokens(&file_tpl, 0)).filter(|s| !s.is_empty());

    let (mut collision_index, mut attempts) = (1u64, 0u64);
    let (png_path, stem) = loop {
        if attempts >= 10_000 {
            return Err(format!("Could not find a unique filename in {} after 10000 attempts", target_dir.display()));
        }
        let mut cand = match &base_candidate {
            Some(base) if attempts == 0 => base.clone(),
            Some(base) => { let n = format!("{base}_{collision_index}"); collision_index += 1; n }
            None => replace_seq_tokens(&file_tpl, seq),
        };
        if !suffix.is_empty() && !has_suffix_token && suffix != "0" {
            cand.push('_');
            cand.push_str(suffix);
        }
        let cand = sanitize_segment(&cand);
        let cand = if cand.is_empty() { format!("{seq:05}_{seed}") } else { cand };
        let p = target_dir.join(format!("{cand}.png"));
        if !p.exists() { break (p, cand); }
        if base_candidate.is_none() { seq += 1; }
        attempts += 1;
    };

    let meta_json = meta.as_ref().and_then(|m| serde_json::to_string(m).ok());
    let embedded = meta_json.as_deref().and_then(|mj| crate::png_meta::embed_json(png_bytes, mj));
    std::fs::write(&png_path, embedded.as_deref().unwrap_or(png_bytes))
        .map_err(|e| format!("Failed to save {}: {e}", png_path.display()))?;
    if meta_json.is_some() && embedded.is_none() {
        if let Some(mj) = meta.as_ref().and_then(|m| serde_json::to_string_pretty(m).ok()) {
            let _ = std::fs::write(png_path.with_extension("json"), mj);
        }
    }

    let rel_id = if dir_parts.is_empty() { format!("{stem}.png") } else { format!("{}/{stem}.png", dir_parts.join("/")) };
    Ok(GalleryItem { id: rel_id, file_path: png_path.to_string_lossy().into(), file_name: format!("{stem}.png"), created_at: now.to_rfc3339(), meta })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelInfo {
    pub name: String,
    pub family: String,
    pub recipe: String,
    pub file_id: String,
    pub slots: HashMap<String, String>,
    pub default_steps: u32,
    pub default_cfg: f32,
    pub default_sampler: String,
    pub default_scheduler: String,
    pub default_clip_skip: i32,
}

fn canonical_model_name(raw: &str) -> String {
    raw.chars().filter(|c| !matches!(c, '_' | '-' | '.' | ' ')).flat_map(char::to_lowercase).collect()
}

fn select_flux2_llm<'a>(lower: &str, dev: &'a Option<String>, k4: &'a Option<String>, k9: &'a Option<String>) -> Option<&'a String> {
    if lower.contains("klein") { if lower.contains("9b") { k9.as_ref() } else { k4.as_ref() } } else { dev.as_ref() }
}

fn make_slots(primary: (&str, &str), extras: &[(&str, Option<&String>)]) -> HashMap<String, String> {
    let mut m = HashMap::from([(primary.0.into(), primary.1.into())]);
    for &(k, v) in extras { if let Some(s) = v { m.insert(k.into(), s.clone()); } }
    m
}

/// Architecture ids understood by the classifiers (header detection,
/// filename fallback and Components-panel overrides all speak these).
pub const KNOWN_ARCHES: &[&str] = &["anima", "sdxl", "sd1", "qwen", "flux", "flux2", "sd3", "chroma", "zimage"];

/// Detect an architecture from safetensors tensor-key signatures. Only
/// confident patterns match; anything else returns None so the caller
/// falls back to filename heuristics. Turbo/distilled variants share the
/// base architecture tensors and are intentionally indistinguishable here
/// (sampling is a global setting now, so they no longer need telling apart).
pub fn detect_arch_from_keys(keys: &[String]) -> Option<&'static str> {
    let has = |pat: &str| keys.iter().any(|k| k.contains(pat));
    if has(".adaln_modulation") { return Some("anima"); }
    if keys.iter().any(|k| k.contains("single_transformer_blocks.") || k.contains(".double_blocks.") || k.contains(".single_blocks.")) { return Some("flux"); }
    if has("conditioner.embedders.1.") { return Some("sdxl"); }
    if has("conditioner.embedders.0.") { return Some("sd1"); }
    if keys.iter().any(|k| k.starts_with("transformer_blocks.")) { return Some("qwen"); }
    None
}

fn safetensors_header_keys(path: &Path) -> Option<Vec<String>> {
    if path.extension().and_then(|e| e.to_str()).map(|e| !e.eq_ignore_ascii_case("safetensors")).unwrap_or(true) { return None; }
    let mut file = std::fs::File::open(path).ok()?;
    let mut len_buf = [0u8; 8];
    file.read_exact(&mut len_buf).ok()?;
    let header_len = u64::from_le_bytes(len_buf);
    if header_len == 0 || header_len > 16 * 1024 * 1024 { return None; }
    let mut buf = vec![0u8; header_len as usize];
    file.read_exact(&mut buf).ok()?;
    let value: Value = serde_json::from_slice(&buf).ok()?;
    let obj = value.as_object()?;
    Some(obj.keys().filter(|k| k.as_str() != "__metadata__").cloned().collect())
}

pub fn detect_arch_from_safetensors(path: &Path) -> Option<&'static str> {
    detect_arch_from_keys(&safetensors_header_keys(path)?)
}

/// Resolve a model-files entry to a local path: explicit path field first,
/// then model-dir-relative candidates, then a filename lookup map.
pub(crate) fn resolve_model_file_path(f: &Value, model_dirs: &[String], by_filename: &HashMap<String, PathBuf>) -> Option<PathBuf> {
    if let Some(p) = f.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()) {
        let pb = PathBuf::from(p);
        if pb.exists() { return Some(pb); }
    }
    let mut rel_candidates: Vec<String> = Vec::new();
    if let Some(rel) = f.get("relative_path").and_then(Value::as_str).filter(|p| !p.is_empty()) {
        rel_candidates.push(rel.to_string());
    }
    if let Some(id) = f.get("id").and_then(Value::as_str) {
        let stripped = id.split_once('/').map(|(_, rest)| rest.to_string()).unwrap_or_else(|| id.to_string());
        rel_candidates.push(stripped);
        if let Some(cat) = f.get("category").and_then(Value::as_str) {
            if let Some(file_name) = id.rsplit('/').next() {
                rel_candidates.push(format!("{cat}/{file_name}"));
            }
        }
    }
    for rel in &rel_candidates {
        for dir in model_dirs {
            let candidate = Path::new(dir).join(rel);
            if candidate.exists() { return Some(candidate); }
        }
    }
    let name = f.get("name").and_then(Value::as_str).unwrap_or_default();
    let file_name = name.rsplit(['/', '\\']).next().unwrap_or(name).to_lowercase();
    by_filename.get(&file_name).cloned()
}

pub(crate) fn collect_model_file_map(model_dirs: &[String]) -> HashMap<String, PathBuf> {
    let mut map: HashMap<String, PathBuf> = HashMap::new();
    let mut stack: Vec<(PathBuf, usize)> = model_dirs.iter().map(|d| (PathBuf::from(d), 0)).filter(|(p, _)| p.is_dir()).collect();
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if depth < 3 { stack.push((path, depth + 1)); }
            } else if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("safetensors")).unwrap_or(false) {
                if let Some(file_name) = path.file_name().and_then(|n| n.to_str()) {
                    map.entry(file_name.to_lowercase()).or_insert(path);
                }
            }
        }
    }
    map
}

/// Attach a detected `arch` to each diffusion/checkpoint entry in a
/// model-files payload (used by the frontend classifier in get_catalog).
pub fn attach_detected_arch(files_val: &mut Value, model_dirs: &[String]) {
    let Some(arr) = files_val.get_mut("files").and_then(Value::as_array_mut) else { return };
    let by_filename = collect_model_file_map(model_dirs);
    for f in arr.iter_mut() {
        let cat = f.get("category").and_then(Value::as_str).unwrap_or("");
        if cat != "diffusion_models" && cat != "checkpoints" { continue; }
        let Some(path) = resolve_model_file_path(f, model_dirs, &by_filename) else { continue };
        let header_arch = detect_arch_from_safetensors(&path);
        if let Some(arch) = header_arch {
            f["arch"] = json!(arch);
        }
        if header_arch == Some("anima") {
            if let Some(layout) = crate::lora_remap::model_layout_from_path(&path) {
                f["anima_layout"] = json!(layout);
            }
        } else if header_arch.is_none() {
            let name = f.get("name").and_then(Value::as_str).unwrap_or("");
            if let Some(layout) = crate::lora_remap::anima_layout_from_name(name) {
                f["anima_layout"] = json!(layout);
            }
        }
    }
}

pub async fn fetch_resolved_models(base_url: &str, client: &reqwest::Client, model_dirs: &[String], arch_overrides: &HashMap<String, String>) -> Result<Vec<ResolvedModelInfo>, String> {
    let files_val: Value = get_json(client, &format!("{base_url}/sdcpp/v1/model-files")).await?;
    let files = files_val.get("files").and_then(Value::as_array).cloned().unwrap_or_default();
    let by_filename = collect_model_file_map(model_dirs);

    let find = |cats: &[&str], pats: &[&str]| -> Option<String> {
        for pat in pats {
            let cp = canonical_model_name(pat);
            for f in &files {
                let cat = f.get("category").and_then(Value::as_str).unwrap_or("");
                if !cats.contains(&cat) { continue; }
                let raw_id = f.get("id").and_then(Value::as_str).unwrap_or("");
                let name = canonical_model_name(f.get("name").and_then(Value::as_str).unwrap_or(""));
                if name.contains(&cp) || canonical_model_name(raw_id).contains(&cp) {
                    return Some(raw_id.into());
                }
            }
        }
        None
    };

    let tc = &["text_encoders", "clip"];
    let (anima_llm, zimage_llm, anima_vae) = (find(tc, &["qwen_3_06b", "qwen3"]), find(tc, &["qwen_3_4b", "qwen3"]), find(&["vae"], &["qwen_image_vae", "wan_2.1_vae"]));
    let qwen21_llm = find(tc, &["qwen3.5", "qwen_image_2.1", "qwen_2.5_vl", "qwen3vl", "qwen25"]);
    let qwen21_vae = find(&["vae"], &["qwen_image_2.1_vae", "qwen_image_vae"]);
    let (clip_l, clip_g, t5xxl) = (find(tc, &["clip_l"]), find(tc, &["clip_g"]), find(tc, &["t5xxl", "t5-v1_1", "umt5"]));
    let flux_vae = find(&["vae"], &["ae.safetensors", "flux_vae", "flux-vae", "ae.sft"]);
    let (f2_dev, f2_4b, f2_9b) = (find(tc, &["mistral", "qwen3"]), find(tc, &["qwen_3_4b", "qwen3"]), find(tc, &["qwen_3_8b", "qwen3"]));
    let (flux2_vae, sd3_vae) = (find(&["vae"], &["flux2", "ae.safetensors", "ae.sft"]), find(&["vae"], &["sd3", "sd35"]));

    let any_in = |s: &str, pats: &[&str]| pats.iter().any(|p| s.contains(p));
    let mut models = Vec::new();
    for f in &files {
        let cat = f.get("category").and_then(Value::as_str).unwrap_or("");
        let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let raw_name = f.get("name").and_then(Value::as_str).unwrap_or("");
        let stem = raw_name.trim_end_matches(".safetensors").trim_end_matches(".gguf").trim_end_matches(".ckpt").to_string();
        let lower = raw_name.to_lowercase();

        // Architecture resolution: explicit per-model override (Components
        // panel) wins, then the safetensors header signature, then the
        // filename heuristics below as fallback.
        let header_arch = resolve_model_file_path(f, model_dirs, &by_filename)
            .and_then(|p| detect_arch_from_safetensors(&p));
        let arch = arch_overrides.get(&id).map(|s| s.as_str()).filter(|a| KNOWN_ARCHES.contains(a)).or(header_arch);
        let arch_spec = match arch {
            Some("sdxl") => {
                let turbo = lower.contains("turbo");
                let recipe = if lower.contains("inpaint") { "sdxl-inpainting" } else if turbo { "sdxl-turbo" } else { "sdxl-checkpoint" };
                Some(("sdxl", recipe, HashMap::from([("model".into(), id.clone())]), if turbo { 6 } else { 24 }, if turbo { 2.0 } else { 5.5 }, "euler_a", "karras", 2))
            }
            Some("sd1") => Some(("sd1", if lower.contains("inpaint") { "sd1-inpainting" } else { "sd1-checkpoint" }, HashMap::from([("model".into(), id.clone())]), 24, 7.0, "euler_a", "karras", 2)),
            Some("anima") => {
                let turbo = lower.contains("turbo");
                Some(("anima", "anima", make_slots(("diffusion_model", &id), &[("llm", anima_llm.as_ref()), ("vae", anima_vae.as_ref())]), if turbo { 8 } else { 24 }, if turbo { 1.0 } else { 4.5 }, "euler", "discrete", -1))
            }
            Some("qwen") => {
                let recipe = if lower.contains("edit") {
                    if lower.contains("2511") { "qwen-image-edit-2511" } else if lower.contains("2509") { "qwen-image-edit-2509" } else { "qwen-image-edit" }
                } else if any_in(&lower, &["2.1", "2_1"]) {
                    if lower.contains("turbo") { "qwen-image-21-turbo" } else { "qwen-image-21" }
                } else { "qwen-image" };
                let cfg = if any_in(&lower, &["2.1", "2_1", "turbo"]) { 1.0 } else { 4.0 };
                Some(("qwen", recipe, make_slots(("diffusion_model", &id), &[("llm", qwen21_llm.as_ref()), ("vae", qwen21_vae.as_ref())]), if lower.contains("turbo") { 8 } else { 20 }, cfg, "euler", "discrete", -1))
            }
            Some("flux") => {
                let is_schnell = lower.contains("schnell");
                let recipe = if is_schnell { "flux1-schnell" } else if lower.contains("kontext") { "flux1-kontext" } else if lower.contains("fill") { "flux1-fill" } else if lower.contains("canny") { "flux1-canny" } else if lower.contains("depth") { "flux1-depth" } else { "flux1-dev" };
                Some(("flux", recipe, make_slots(("diffusion_model", &id), &[("clip_l", clip_l.as_ref()), ("t5xxl", t5xxl.as_ref()), ("vae", flux_vae.as_ref())]), if is_schnell { 4 } else { 20 }, 1.0, "euler", "discrete", -1))
            }
            Some("flux2") => {
                let recipe = if lower.contains("klein") && lower.contains("4b") { if lower.contains("base") { "flux2-klein-base-4b" } else { "flux2-klein-4b" } }
                    else if lower.contains("klein") && lower.contains("9b") { if lower.contains("base") { "flux2-klein-base-9b" } else { "flux2-klein-9b" } }
                    else { "flux2-dev" };
                let llm = select_flux2_llm(&lower, &f2_dev, &f2_4b, &f2_9b);
                let steps = if lower.contains("klein") && !lower.contains("base") { 4 } else { 20 };
                Some(("flux", recipe, make_slots(("diffusion_model", &id), &[("llm", llm), ("vae", flux2_vae.as_ref())]), steps, 1.0, "euler", "discrete", -1))
            }
            Some("sd3") => {
                let recipe = if lower.contains("medium") { "sd35-medium" } else if lower.contains("3.5") || lower.contains("35") { "sd35-large" } else { "sd3-medium" };
                if cat == "checkpoints" {
                    Some(("sd3", recipe, HashMap::from([("model".into(), id.clone())]), 24, 4.5, "euler", "discrete", -1))
                } else {
                    Some(("sd3", recipe, make_slots(("diffusion_model", &id), &[("clip_l", clip_l.as_ref()), ("clip_g", clip_g.as_ref()), ("t5xxl", t5xxl.as_ref()), ("vae", sd3_vae.as_ref())]), 24, 4.5, "euler", "discrete", -1))
                }
            }
            Some("chroma") => {
                let rad = lower.contains("radiance");
                Some(("chroma", if rad { "chroma-radiance" } else { "chroma" }, make_slots(("diffusion_model", &id), &[("t5xxl", t5xxl.as_ref()), ("vae", (!rad).then_some(flux_vae.as_ref()).flatten())]), 24, 4.0, "euler", "beta", -1))
            }
            Some("zimage") => {
                let turbo = lower.contains("turbo");
                Some(("zimage", if turbo { "z-image-turbo" } else { "z-image" }, make_slots(("diffusion_model", &id), &[("llm", zimage_llm.as_ref()), ("vae", flux_vae.as_ref())]), if turbo { 8 } else { 24 }, if turbo { 1.0 } else { 4.0 }, "euler", "discrete", -1))
            }
            _ => None,
        };

        let filename_spec = if cat == "diffusion_models" {
            if lower.contains("qwen") {
                let recipe = if lower.contains("edit") {
                    if lower.contains("2511") { "qwen-image-edit-2511" } else if lower.contains("2509") { "qwen-image-edit-2509" } else { "qwen-image-edit" }
                } else if any_in(&lower, &["2.1", "2_1"]) {
                    if lower.contains("turbo") { "qwen-image-21-turbo" } else { "qwen-image-21" }
                } else { "qwen-image" };
                let cfg = if any_in(&lower, &["2.1", "2_1", "turbo"]) { 1.0 } else { 4.0 };
                Some(("qwen", recipe, make_slots(("diffusion_model", &id), &[("llm", qwen21_llm.as_ref()), ("vae", qwen21_vae.as_ref())]), if lower.contains("turbo") { 8 } else { 20 }, cfg, "euler", "discrete", -1))
            } else if any_in(&lower, &["flux2", "flux-2", "flux_2", "flux.2"]) {
                let recipe = if lower.contains("klein") && lower.contains("4b") { if lower.contains("base") { "flux2-klein-base-4b" } else { "flux2-klein-4b" } }
                    else if lower.contains("klein") && lower.contains("9b") { if lower.contains("base") { "flux2-klein-base-9b" } else { "flux2-klein-9b" } }
                    else { "flux2-dev" };
                let llm = select_flux2_llm(&lower, &f2_dev, &f2_4b, &f2_9b);
                let steps = if lower.contains("klein") && !lower.contains("base") { 4 } else { 20 };
                Some(("flux", recipe, make_slots(("diffusion_model", &id), &[("llm", llm), ("vae", flux2_vae.as_ref())]), steps, 1.0, "euler", "discrete", -1))
            } else if lower.contains("flux") {
                let is_schnell = lower.contains("schnell");
                let recipe = if is_schnell { "flux1-schnell" } else if lower.contains("kontext") { "flux1-kontext" } else if lower.contains("fill") { "flux1-fill" } else if lower.contains("canny") { "flux1-canny" } else if lower.contains("depth") { "flux1-depth" } else { "flux1-dev" };
                Some(("flux", recipe, make_slots(("diffusion_model", &id), &[("clip_l", clip_l.as_ref()), ("t5xxl", t5xxl.as_ref()), ("vae", flux_vae.as_ref())]), if is_schnell { 4 } else { 20 }, 1.0, "euler", "discrete", -1))
            } else if any_in(&lower, &["sd3.5", "sd35", "sd3_5"]) {
                let recipe = if lower.contains("medium") { "sd35-medium" } else { "sd35-large" };
                Some(("sd3", recipe, make_slots(("diffusion_model", &id), &[("clip_l", clip_l.as_ref()), ("clip_g", clip_g.as_ref()), ("t5xxl", t5xxl.as_ref()), ("vae", sd3_vae.as_ref())]), 24, 4.5, "euler", "discrete", -1))
            } else if lower.contains("chroma") {
                let rad = lower.contains("radiance");
                Some(("chroma", if rad { "chroma-radiance" } else { "chroma" }, make_slots(("diffusion_model", &id), &[("t5xxl", t5xxl.as_ref()), ("vae", (!rad).then_some(flux_vae.as_ref()).flatten())]), 24, 4.0, "euler", "beta", -1))
            } else if any_in(&lower, &["z-image", "z_image", "zimage"]) {
                let turbo = lower.contains("turbo");
                Some(("zimage", if turbo { "z-image-turbo" } else { "z-image" }, make_slots(("diffusion_model", &id), &[("llm", zimage_llm.as_ref()), ("vae", flux_vae.as_ref())]), if turbo { 8 } else { 24 }, if turbo { 1.0 } else { 4.0 }, "euler", "discrete", -1))
            } else {
                let turbo = lower.contains("turbo");
                Some(("anima", "anima", make_slots(("diffusion_model", &id), &[("llm", anima_llm.as_ref()), ("vae", anima_vae.as_ref())]), if turbo { 8 } else { 24 }, if turbo { 1.0 } else { 4.5 }, "euler", "discrete", -1))
            }
        } else if cat == "checkpoints" {
            let slots = HashMap::from([("model".into(), id.clone())]);
            let is_sd35 = any_in(&lower, &["sd3.5", "sd35", "sd3_5", "sd3-5"]);
            let is_sd1 = any_in(&lower, &[
                "sd1.5", "sd15", "v1-5", "v1_5", "anythingv", "anything-v", "anything_v",
                "anything3", "anything4", "anything5", "anything_3", "anything_4", "anything_5",
                "anything-3", "anything-4", "anything-5", "dreamshaper8", "dreamshaperv8",
                "dreamshaper_8", "dreamshaper-8", "dreamshaper-v8", "dreamshaper_v8", "counterfeit",
            ]);
            if is_sd35 {
                Some(("sd3", if lower.contains("medium") { "sd35-medium" } else { "sd35-large" }, slots, 24, 4.5, "euler", "discrete", -1))
            } else if lower.contains("sd3") {
                Some(("sd3", "sd3-medium", slots, 24, 4.5, "euler", "discrete", -1))
            } else if is_sd1 {
                Some(("sd1", if lower.contains("inpaint") { "sd1-inpainting" } else { "sd1-checkpoint" }, slots, 24, 7.0, "euler_a", "karras", 2))
            } else {
                let turbo = lower.contains("turbo");
                let recipe = if lower.contains("inpaint") { "sdxl-inpainting" } else if turbo { "sdxl-turbo" } else { "sdxl-checkpoint" };
                Some(("sdxl", recipe, slots, if turbo { 6 } else { 24 }, if turbo { 2.0 } else { 5.5 }, "euler_a", "karras", 2))
            }
        } else {
            None
        };
        let spec = arch_spec.or(filename_spec);
        if let Some((family, recipe, slots, default_steps, default_cfg, sampler, sched, clip_skip)) = spec {
            models.push(ResolvedModelInfo {
                name: stem, family: family.into(), recipe: recipe.into(), file_id: id, slots,
                default_steps, default_cfg, default_sampler: sampler.into(), default_scheduler: sched.into(), default_clip_skip: clip_skip,
            });
        }
    }
    Ok(models)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressUpdate {
    pub stage: String,
    pub step: u32,
    pub total_steps: u32,
    pub preview_b64: Option<String>,
}

pub fn job_error(payload: &Value) -> Option<&str> {
    let err = payload.get("error")?;
    err.as_str().or_else(|| err.get("message")?.as_str())
}

pub async fn submit_img_gen(client: &reqwest::Client, base_url: &str, body: &Value, timeout_secs: u64) -> Result<Value, String> {
    let resp = client.post(format!("{base_url}/sdcpp/v1/img_gen"))
        .timeout(Duration::from_secs(timeout_secs)).json(body).send().await
        .map_err(|e| format!("Request to sd-server failed: {e}"))?;
    let status = resp.status();
    let payload: Value = resp.json().await.map_err(|e| format!("Invalid JSON response from sd-server: {e}"))?;
    if !status.is_success() {
        return Err(format!("HTTP {status}: {}", job_error(&payload).map(String::from).unwrap_or_else(|| payload.to_string())));
    }
    Ok(payload)
}

pub async fn wait_for_generation_job(
    client: &reqwest::Client,
    base_url: &str,
    job_id: &str,
    default_total_steps: u32,
    timeout: Duration,
    poll_interval: Duration,
    on_progress: impl Fn(ProgressUpdate),
) -> Result<Value, String> {
    let url = format!("{base_url}/sdcpp/v1/jobs/{job_id}");
    let poll_job = async {
        loop {
            tokio::time::sleep(poll_interval).await;
            let resp = client.get(&url).send().await.map_err(|e| format!("Job polling failed: {e}"))?;
            let status_code = resp.status();
            if !status_code.is_success() {
                let body = resp.text().await.unwrap_or_default();
                let parsed = serde_json::from_str::<Value>(&body).ok();
                let msg = parsed.as_ref().and_then(job_error).map(str::to_string).unwrap_or_else(|| {
                    let t = body.trim();
                    if t.is_empty() { "Job unavailable".into() } else { t.into() }
                });
                return Err(format!("Job polling failed (HTTP {status_code}): {msg}"));
            }
            let poll: Value = resp.json().await.map_err(|e| format!("Invalid job response: {e}"))?;
            let st = poll.get("status").and_then(Value::as_str).unwrap_or("");
            match st {
                "completed" => return Ok(poll),
                "failed" => return Err(job_error(&poll).unwrap_or("Generation failed").into()),
                "cancelled" => return Err("Job cancelled".into()),
                "" => return Err(job_error(&poll).unwrap_or("Job polling returned no status").into()),
                "queued" | "loading" | "generating" | "running" => {}
                other => return Err(format!("Unexpected job status: {other}")),
            }
            let prog = poll.get("progress");
            on_progress(ProgressUpdate {
                stage: prog.and_then(|p| p.get("stage")).and_then(Value::as_str).unwrap_or(st).into(),
                step: prog.and_then(|p| p.get("completed").or_else(|| p.get("step"))).and_then(Value::as_u64).unwrap_or(0) as u32,
                total_steps: prog.and_then(|p| p.get("total").or_else(|| p.get("steps"))).and_then(Value::as_u64).unwrap_or(default_total_steps as u64) as u32,
                preview_b64: poll.get("preview").and_then(|p| p.as_str().or_else(|| p.get("b64_json")?.as_str()).map(String::from)),
            });
        }
    };
    match tokio::time::timeout(timeout, poll_job).await {
        Ok(res) => res,
        Err(_) => {
            let msg = format!("Generation timed out after {}s (job {job_id} may have stalled or the engine restarted)", timeout.as_secs());
            match client.post(format!("{url}/cancel")).timeout(MCP_JOB_CANCEL_TIMEOUT).send().await.and_then(reqwest::Response::error_for_status) {
                Ok(_) => Err(msg),
                Err(e) => Err(format!("{msg}; cancellation failed: {e}")),
            }
        }
    }
}

pub async fn run_full_generation_sync<F>(
    cfg: &AppConfig,
    base_url: &str,
    client: &reqwest::Client,
    mut req: GenerateRequest,
    on_progress: F,
    on_detailer_progress: Option<DetailerProgressFn<'_>>,
    on_detailer_step: Option<&(dyn Fn(ProgressUpdate) + Send + Sync)>,
) -> Result<(Vec<GalleryItem>, Vec<String>), String>
where
    F: Fn(ProgressUpdate) + Send + Sync,
{
    req.prepare()?;
    let actual_seed = resolve_seed(req.seed);
    on_progress(ProgressUpdate { stage: "queued".into(), step: 0, total_steps: req.steps, preview_b64: None });

    let payload = crate::dgl_schedule::submit_generation_job(cfg, base_url, client, &req, actual_seed).await?;
    let job_id = payload.get("id").and_then(Value::as_str).ok_or("Missing job id")?;
    let started_wall = std::time::Instant::now();
    let timeout_secs = 600u64
        .saturating_add((req.steps as u64).saturating_mul(20))
        .saturating_add(if req.hires.as_ref().is_some_and(|h| h.enabled) { 300 } else { 0 })
        .saturating_add(if req.face_fix.as_ref().is_some_and(|f| f.enabled) { 300 } else { 0 })
        .saturating_add(if req.hand_fix.as_ref().is_some_and(|f| f.enabled) { 300 } else { 0 });

    let final_job = wait_for_generation_job(client, base_url, job_id, req.steps, Duration::from_secs(timeout_secs), MCP_JOB_POLL_INTERVAL, &on_progress).await?;
    let images = crate::dgl_schedule::extract_job_image_b64s(&final_job);
    if images.is_empty() { return Err("Generation completed with no images".into()); }

    let lora_val = build_lora_json(&crate::lora_remap::prepare_loras_for_target_async(cfg, &req.recipe, &req.model_slots, &req.loras).await?);
    let (mut saved, mut item_errors) = (Vec::new(), Vec::new());
    for (idx, b64) in images.iter().enumerate() {
        let mut cur_img = match base64::engine::general_purpose::STANDARD.decode(b64)
            .map_err(|e| format!("failed to decode: {e}"))
            .and_then(|b| image::load_from_memory(&b).map_err(|e| format!("failed to decode generated PNG: {e}")))
        {
            Ok(img) => img,
            Err(e) => { item_errors.push(format!("Image {idx}: {e}")); continue; }
        };
        let item_seed = actual_seed.wrapping_add(idx as i64);
        let (mut faces_fixed, mut hands_fixed) = (0, 0);
        for (kind, stage, opt, out_cnt) in [
            ("face", "refining faces", &req.face_fix, &mut faces_fixed),
            ("hand", "refining hands", &req.hand_fix, &mut hands_fixed),
        ] {
            if let Some(o) = opt.as_ref().filter(|o| o.enabled) {
                let stage_preview = if on_detailer_progress.is_some() {
                    crate::detailer::encode_png_b64(&cur_img).ok()
                } else {
                    None
                };
                on_progress(ProgressUpdate { stage: stage.into(), step: 0, total_steps: 0, preview_b64: stage_preview });
                let on_step = |mut u: ProgressUpdate| {
                    u.stage = stage.into();
                    if let Some(cb) = on_detailer_step {
                        cb(u.clone());
                    }
                    on_progress(ProgressUpdate {
                        stage: u.stage,
                        step: u.step,
                        total_steps: u.total_steps,
                        preview_b64: if on_detailer_progress.is_some() { None } else { u.preview_b64 },
                    });
                };
                let ctx = DetailerContext {
                    base_url, client, recipe: &req.recipe, model_slots: &req.model_slots,
                    base_prompt: &req.prompt, negative_prompt: &req.negative_prompt, cfg_scale: req.cfg_scale,
                    sampling_method: &req.sampling_method, scheduler: &req.scheduler, clip_skip: req.clip_skip,
                    seed: item_seed, loras: &lora_val, preview_mode: &req.preview, on_step: Some(&on_step),
                };
                match run_detailer_pass(cur_img.clone(), kind, cfg, o, &ctx, on_detailer_progress).await {
                    Ok((next, cnt)) => { cur_img = next; *out_cnt = cnt; }
                    Err(e) => item_errors.push(format!("Image {idx} {kind} fix: {e}")),
                }
            }
        }
        let out_bytes = encode_png_bytes(&cur_img)?;
        let meta = GenerationMeta::from_request(&req, item_seed, cur_img.width(), cur_img.height(), Some(started_wall.elapsed().as_millis() as u64), faces_fixed, hands_fixed);
        match save_png_and_meta(&cfg.output_dir, &cfg.filename_template, &out_bytes, Some(meta), &idx.to_string()) {
            Ok(item) => saved.push(item),
            Err(e) => item_errors.push(format!("Image {idx}: failed to save: {e}")),
        }
    }
    if saved.is_empty() && !item_errors.is_empty() { return Err(item_errors.join("; ")); }
    if !item_errors.is_empty() {
        on_progress(ProgressUpdate { stage: format!("Completed with warnings: {}", item_errors.join("; ")), step: 0, total_steps: 0, preview_b64: None });
    }
    Ok((saved, item_errors))
}

pub fn decode_data_url_image(raw: &str) -> Result<image::DynamicImage, String> {
    let b64 = raw.trim();
    let b64 = match b64.split_once(";base64,") {
        Some((_, rest)) => rest,
        None => b64,
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("Invalid image base64: {e}"))?;
    image::load_from_memory(&bytes).map_err(|e| format!("Failed to decode image data: {e}"))
}

pub struct RefineParams {
    pub file_path: Option<String>,
    pub image_data_url: Option<String>,
    pub recipe: String,
    pub model_label: String,
    pub model_slots: HashMap<String, String>,
    pub prompt: String,
    pub negative_prompt: String,
    pub prompt_layers: Option<Vec<PromptLayer>>,
    pub negative_prompt_layers: Option<Vec<PromptLayer>>,
    pub prompt_layer_joiner: Option<String>,
    pub cfg_scale: f32,
    pub sampling_method: String,
    pub scheduler: String,
    pub clip_skip: i32,
    pub seed: i64,
    pub loras: Vec<LoraSelection>,
    pub face_fix: Option<DetailerOptions>,
    pub hand_fix: Option<DetailerOptions>,
    pub upscaler: Option<String>,
    pub upscale_tile_size: u32,
    pub delete_source: bool,
    pub skip_if_unchanged: bool,
    pub track_elapsed: bool,
    pub preview: Option<String>,
}

pub struct RefineOutcome {
    pub item: GalleryItem,
    pub faces_fixed: usize,
    pub hands_fixed: usize,
    pub upscaled_with: Option<String>,
}

pub async fn run_refine_pipeline(
    cfg: &AppConfig,
    base_url: &str,
    client: &reqwest::Client,
    mut p: RefineParams,
    on_progress: Option<DetailerProgressFn<'_>>,
    on_step: Option<&(dyn Fn(ProgressUpdate) + Send + Sync)>,
) -> Result<RefineOutcome, String> {
    p.prompt = strip_prompt_comments(&p.prompt);
    p.negative_prompt = strip_prompt_comments(&p.negative_prompt);
    if let Some(f) = p.face_fix.as_mut() { f.prompt_override = strip_prompt_comments(&f.prompt_override); }
    if let Some(h) = p.hand_fix.as_mut() { h.prompt_override = strip_prompt_comments(&h.prompt_override); }
    if let Some(l) = p.prompt_layers.as_mut() { strip_layer_comments(l); }
    if let Some(l) = p.negative_prompt_layers.as_mut() { strip_layer_comments(l); }

    let src_path = p.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from);
    let started = std::time::Instant::now();
    let mut cur_img = match (&src_path, p.image_data_url.as_deref().map(str::trim).filter(|s| !s.is_empty())) {
        (Some(sp), _) => {
            if !sp.exists() {
                return Err(format!("Source image not found: {}", sp.display()));
            }
            image::open(sp).map_err(|e| format!("Failed to open {}: {e}", sp.display()))?
        }
        (None, Some(data_url)) => decode_data_url_image(data_url)?,
        (None, None) => return Err("Missing source image (filePath or imageDataUrl required).".into()),
    };
    let lora_val = build_lora_json(&crate::lora_remap::prepare_loras_for_target_async(cfg, &p.recipe, &p.model_slots, &p.loras).await?);
    let actual_seed = resolve_seed(p.seed);
    let preview_mode = p.preview.as_deref().unwrap_or("none");
    let ctx = DetailerContext {
        base_url, client, recipe: &p.recipe, model_slots: &p.model_slots,
        base_prompt: &p.prompt, negative_prompt: &p.negative_prompt, cfg_scale: p.cfg_scale,
        sampling_method: &p.sampling_method, scheduler: &p.scheduler, clip_skip: p.clip_skip,
        seed: actual_seed, loras: &lora_val, preview_mode, on_step,
    };

    let mut faces_fixed = 0usize;
    if let Some(ff) = p.face_fix.as_ref().filter(|f| f.enabled) {
        let (next, cnt) = run_detailer_pass(cur_img, "face", cfg, ff, &ctx, on_progress).await?;
        (cur_img, faces_fixed) = (next, cnt);
    }
    let mut hands_fixed = 0usize;
    if let Some(hf) = p.hand_fix.as_ref().filter(|h| h.enabled) {
        let (next, cnt) = run_detailer_pass(cur_img, "hand", cfg, hf, &ctx, on_progress).await?;
        (cur_img, hands_fixed) = (next, cnt);
    }

    let upscaler_name = p.upscaler.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "None");
    let (final_bytes, upscaled_with) = if let Some(up) = upscaler_name {
        static TMP_UP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let tag = format!("{}_{}_{}", Local::now().timestamp_millis(), std::process::id(), TMP_UP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let (tmp_in, tmp_out) = (PathBuf::from(&cfg.output_dir).join(format!("_tmp_up_in_{tag}.png")), PathBuf::from(&cfg.output_dir).join(format!("_tmp_up_out_{tag}.png")));
        let _ = std::fs::create_dir_all(&cfg.output_dir);
        cur_img.save(&tmp_in).map_err(|e| format!("Failed to write temp upscale input: {e}"))?;
        let res = upscale_with_sd_cli(cfg, &tmp_in, &tmp_out, up, p.upscale_tile_size).await;
        let _ = std::fs::remove_file(&tmp_in);
        if let Err(e) = res {
            let _ = std::fs::remove_file(&tmp_out);
            return Err(e);
        }
        let bytes = std::fs::read(&tmp_out).map_err(|e| { let _ = std::fs::remove_file(&tmp_out); e.to_string() })?;
        let _ = std::fs::remove_file(&tmp_out);
        (bytes, Some(up.to_string()))
    } else {
        (encode_png_bytes(&cur_img)?, None)
    };

    let (fw, fh) = image::load_from_memory(&final_bytes).map(|im| (im.width(), im.height())).unwrap_or((cur_img.width(), cur_img.height()));
    let existing = src_path.as_deref().and_then(crate::png_meta::read_meta_for_image);
    let file_name = src_path.as_deref().and_then(|s| s.file_name()).and_then(|s| s.to_str()).unwrap_or("").to_string();

    if p.skip_if_unchanged && faces_fixed == 0 && hands_fixed == 0 && upscaled_with.is_none() {
        if let Some(sp) = src_path.as_ref() {
            let rel = sp.strip_prefix(&cfg.output_dir).unwrap_or(sp).to_string_lossy().replace('\\', "/");
            let created_at = existing.as_ref().map_or_else(|| Local::now().to_rfc3339(), |m| m.created_at.clone());
            return Ok(RefineOutcome {
                item: GalleryItem { id: rel, file_path: sp.to_string_lossy().into(), file_name, created_at, meta: existing },
                faces_fixed: 0, hands_fixed: 0, upscaled_with: None,
            });
        }
    }

    let elapsed_ms = if p.track_elapsed {
        let ms = started.elapsed().as_millis() as u64;
        existing.as_ref().and_then(|m| m.elapsed_ms).map(|prev| prev.saturating_add(ms)).or(Some(ms))
    } else {
        existing.as_ref().and_then(|m| m.elapsed_ms)
    };
    let strip_opt = |ls: Option<Vec<PromptLayer>>| ls.map(|mut v| { strip_layer_comments(&mut v); v });
    let meta = GenerationMeta {
        prompt: p.prompt, negative_prompt: p.negative_prompt,
        prompt_layers: p.prompt_layers.or_else(|| strip_opt(existing.as_ref().and_then(|m| m.prompt_layers.clone()))),
        negative_prompt_layers: p.negative_prompt_layers.or_else(|| strip_opt(existing.as_ref().and_then(|m| m.negative_prompt_layers.clone()))),
        prompt_layer_joiner: p.prompt_layer_joiner.or_else(|| existing.as_ref().and_then(|m| m.prompt_layer_joiner.clone())),
        recipe: p.recipe, model_label: p.model_label, model_slots: p.model_slots,
        width: fw, height: fh,
        base_width: existing.as_ref().and_then(|m| m.base_width.or(Some(m.width))),
        base_height: existing.as_ref().and_then(|m| m.base_height.or(Some(m.height))),
        steps: existing.as_ref().map_or_else(|| p.face_fix.as_ref().map_or(16, |f| f.steps), |m| m.steps),
        cfg_scale: p.cfg_scale, sampling_method: p.sampling_method, scheduler: p.scheduler, clip_skip: p.clip_skip,
        seed: if p.track_elapsed { actual_seed } else { existing.as_ref().map_or(0, |m| m.seed) },
        strength: existing.as_ref().map_or_else(|| p.face_fix.as_ref().map_or(0.38, |f| f.denoising_strength), |m| m.strength),
        loras: p.loras, created_at: Local::now().to_rfc3339(), elapsed_ms,
        hires_enabled: existing.as_ref().is_some_and(|m| m.hires_enabled),
        hires: existing.as_ref().and_then(|m| m.hires.clone()),
        faces_fixed: existing.as_ref().map_or(0, |m| m.faces_fixed) + faces_fixed,
        face_fix: p.face_fix.filter(|f| f.enabled).or_else(|| existing.as_ref().and_then(|m| m.face_fix.clone())),
        hands_fixed: existing.as_ref().map_or(0, |m| m.hands_fixed) + hands_fixed,
        hand_fix: p.hand_fix.filter(|h| h.enabled).or_else(|| existing.as_ref().and_then(|m| m.hand_fix.clone())),
        upscaled_with: upscaled_with.clone().or_else(|| existing.as_ref().and_then(|m| m.upscaled_with.clone())),
        control_net_label: existing.as_ref().and_then(|m| m.control_net_label.clone()),
        control_type: existing.as_ref().and_then(|m| m.control_type.clone()),
        control_strength: existing.as_ref().and_then(|m| m.control_strength),
        vae_tiling: existing.as_ref().is_some_and(|m| m.vae_tiling),
        circular_mode: existing.as_ref().and_then(|m| m.circular_mode.clone()),
    };

    let canon_out = std::fs::canonicalize(&cfg.output_dir).ok();
    let canon_src = src_path.as_deref().and_then(|sp| std::fs::canonicalize(sp).ok());
    let in_output = matches!((&canon_out, &canon_src), (Some(out), Some(src)) if src.starts_with(out));
    let item = match (p.delete_source && in_output, src_path.as_ref()) {
        (true, Some(sp)) => {
            let meta_json = serde_json::to_string(&meta).map_err(|e| e.to_string())?;
            let embedded = crate::png_meta::embed_json(&final_bytes, &meta_json);
            write_atomic_strict(sp, embedded.as_deref().unwrap_or(&final_bytes))?;
            if embedded.is_none() {
                let _ = std::fs::write(sp.with_extension("json"), serde_json::to_string_pretty(&meta).unwrap_or_default());
            }
            let rel_id = match (&canon_out, &canon_src) {
                (Some(out), Some(src)) => src.strip_prefix(out).unwrap_or(src).to_string_lossy().replace('\\', "/"),
                _ => sp.strip_prefix(&cfg.output_dir).unwrap_or(sp).to_string_lossy().replace('\\', "/"),
            };
            GalleryItem { id: rel_id, file_path: sp.to_string_lossy().into(), file_name, created_at: meta.created_at.clone(), meta: Some(meta) }
        }
        _ => save_png_and_meta(&cfg.output_dir, &cfg.filename_template, &final_bytes, Some(meta), "0")?,
    };

    if p.delete_source {
        if let (Some(out), Some(src), Ok(saved)) = (&canon_out, &canon_src, std::fs::canonicalize(&item.file_path)) {
            if src.starts_with(out) && *src != saved {
                let _ = std::fs::remove_file(src);
                let _ = std::fs::remove_file(src.with_extension("json"));
            }
        }
    }
    Ok(RefineOutcome { item, faces_fixed, hands_fixed, upscaled_with })
}

#[cfg(test)]
mod generation_job_tests {
    use super::wait_for_generation_job;
    use http_body_util::Full;
    use hyper::body::Incoming;
    use hyper::server::conn::http1;
    use hyper::service::service_fn;
    use hyper::{Request, Response, StatusCode};
    use hyper_util::rt::TokioIo;
    use serde_json::json;
    use std::convert::Infallible;
    use std::sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Arc};
    use std::time::Duration;
    use tokio::net::TcpListener;

    async fn start_server<F>(handler: F) -> (String, tokio::task::JoinHandle<()>)
    where F: Fn(Request<Incoming>) -> Response<Full<bytes::Bytes>> + Send + Sync + 'static {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let h = Arc::clone(&handler);
                tokio::spawn(async move {
                    let svc = service_fn(move |r| { let h = Arc::clone(&h); async move { Ok::<_, Infallible>(h(r)) } });
                    let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), svc).await;
                });
            }
        });
        (format!("http://{addr}"), task)
    }

    #[tokio::test]
    async fn terminal_errors_do_not_prevent_the_next_job_from_completing() {
        let polls = AtomicUsize::new(0);
        let (base_url, server) = start_server(move |_| {
            let body = match polls.fetch_add(1, Ordering::SeqCst) {
                0 => json!({}),
                1 => json!({"status":"unknown"}),
                2 => json!({"status":"failed", "error":{"message":"engine stopped"}}),
                3 => json!({"status":"cancelled"}),
                4 => json!({"status":"queued"}),
                5 => json!({"status":"generating", "progress":{"step":2, "steps":5}, "preview":{"b64_json":"preview"}}),
                _ => json!({"status":"completed", "result":{"images":["done"]}}),
            };
            Response::new(Full::new(bytes::Bytes::from(body.to_string())))
        }).await;
        let client = reqwest::Client::new();
        let progress = std::sync::Mutex::new(Vec::new());
        let wait = |id| wait_for_generation_job(&client, &base_url, id, 4, Duration::from_secs(3), Duration::ZERO, |u| progress.lock().unwrap().push(u));
        assert!(wait("a").await.unwrap_err().contains("no status"));
        assert!(wait("b").await.unwrap_err().contains("unknown"));
        assert_eq!(wait("c").await.unwrap_err(), "engine stopped");
        assert_eq!(wait("d").await.unwrap_err(), "Job cancelled");
        assert_eq!(wait("e").await.unwrap()["result"]["images"][0], "done");
        server.abort();
        let updates = progress.into_inner().unwrap();
        assert_eq!(updates.len(), 2);
        assert_eq!((updates[0].stage.as_str(), updates[0].total_steps), ("queued", 4));
        assert_eq!((updates[1].step, updates[1].total_steps, updates[1].preview_b64.as_deref()), (2, 5, Some("preview")));
    }

    #[tokio::test]
    async fn generation_stops_when_the_job_disappears() {
        let (base_url, server) = start_server(|req| {
            if req.method() == hyper::Method::POST {
                assert_eq!(req.uri().path(), "/sdcpp/v1/img_gen");
                return Response::new(Full::new(bytes::Bytes::from(r#"{"id":"job-2"}"#)));
            }
            assert_eq!(req.uri().path(), "/sdcpp/v1/jobs/job-2");
            Response::builder().status(StatusCode::NOT_FOUND)
                .body(Full::new(bytes::Bytes::from(json!({"error": "job not found"}).to_string()))).unwrap()
        }).await;
        let request = serde_json::from_value(json!({
            "prompt": "clouds", "negativePrompt": "", "recipe": "sdxl", "modelLabel": "demo",
            "modelSlots": {}, "width": 512, "height": 512, "steps": 4, "cfgScale": 7.0,
            "samplingMethod": "euler", "scheduler": "default", "clipSkip": 1, "seed": 1,
            "loras": [], "strength": 0.7, "preview": "none"
        })).unwrap();
        let res = tokio::time::timeout(Duration::from_secs(3), super::run_full_generation_sync(&super::AppConfig::default_config(), &base_url, &reqwest::Client::new(), request, |_| {}, None, None)).await.expect("still polling");
        server.abort();
        let err = res.unwrap_err();
        assert!(err.contains("HTTP 404") && err.contains("job not found"));
    }

    #[tokio::test]
    async fn poll_failure_preserves_plain_text_body() {
        let (base_url, server) = start_server(|_| {
            Response::builder().status(StatusCode::BAD_GATEWAY).body(Full::new(bytes::Bytes::from("engine exploded"))).unwrap()
        }).await;
        let err = wait_for_generation_job(&reqwest::Client::new(), &base_url, "job-4", 4, Duration::from_secs(3), Duration::ZERO, |_| {}).await.unwrap_err();
        server.abort();
        assert!(err.contains("HTTP 502") && err.contains("engine exploded"));
    }

    #[tokio::test]
    async fn timeout_requests_job_cancellation() {
        let cancelled = Arc::new(AtomicBool::new(false));
        let c2 = Arc::clone(&cancelled);
        let (base_url, server) = start_server(move |req| {
            if req.uri().path() == "/sdcpp/v1/jobs/job-3/cancel" {
                assert_eq!(req.method(), hyper::Method::POST);
                assert!(!c2.swap(true, Ordering::SeqCst));
                Response::builder().status(StatusCode::SERVICE_UNAVAILABLE).body(Full::new(bytes::Bytes::new())).unwrap()
            } else {
                Response::new(Full::new(bytes::Bytes::from(json!({"status": "running"}).to_string())))
            }
        }).await;
        let err = wait_for_generation_job(&reqwest::Client::new(), &base_url, "job-3", 4, Duration::from_millis(100), Duration::from_millis(5), |_| {}).await.unwrap_err();
        assert!(err.contains("timed out") && err.contains("cancellation failed") && cancelled.load(Ordering::SeqCst));
        server.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn arch_detection_from_tensor_signatures() {
        let keys = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(detect_arch_from_keys(&keys(&["model.diffusion_model.blocks.0.adaln_modulation_cross_attn.1.weight"])), Some("anima"));
        assert_eq!(detect_arch_from_keys(&keys(&["conditioner.embedders.0.transformer.text_model.encoder.layers.0.layer_norm1.bias", "conditioner.embedders.1.transformer.text_model.encoder.layers.0.layer_norm1.bias"])), Some("sdxl"));
        assert_eq!(detect_arch_from_keys(&keys(&["conditioner.embedders.0.transformer.text_model.encoder.layers.0.layer_norm1.bias"])), Some("sd1"));
        assert_eq!(detect_arch_from_keys(&keys(&["transformer_blocks.0.attn.to_k.weight"])), Some("qwen"));
        assert_eq!(detect_arch_from_keys(&keys(&["transformer_blocks.0.attn.to_k.weight", "single_transformer_blocks.0.proj.weight"])), Some("flux"));
        assert_eq!(detect_arch_from_keys(&keys(&["diffusion_model.double_blocks.0.img_attn.proj.weight"])), Some("flux"));
        assert_eq!(detect_arch_from_keys(&keys(&["some.unknown.tensor"])), None);
        assert_eq!(detect_arch_from_keys(&[]), None);
    }

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    fn test_output_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sngtoo_pipeline_{name}_{}_{}", std::process::id(), TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn save_png_and_meta_sequence_rules() {
        let dir = test_output_dir("no_seq");
        let od = dir.to_string_lossy().to_string();
        assert_eq!(save_png_and_meta(&od, "{seed}", b"one", None, "0").unwrap().file_name, "0.png");
        assert_eq!(save_png_and_meta(&od, "{seed}", b"two", None, "0").unwrap().file_name, "0_1.png");
        assert_eq!(save_png_and_meta(&od, "{seed}", b"three", None, "0").unwrap().file_name, "0_2.png");
        assert_eq!(std::fs::read(dir.join("0.png")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("0_1.png")).unwrap(), b"two");
        assert_eq!(std::fs::read(dir.join("0_2.png")).unwrap(), b"three");
        let _ = std::fs::remove_dir_all(&dir);

        let dir = test_output_dir("with_seq");
        let od = dir.to_string_lossy().to_string();
        assert_eq!(save_png_and_meta(&od, "{seed}_{seq:5d}", b"one", None, "0").unwrap().file_name, "0_00001.png");
        assert_eq!(save_png_and_meta(&od, "{seed}_{seq:5d}", b"two", None, "0").unwrap().file_name, "0_00002.png");
        let _ = std::fs::remove_dir_all(&dir);

        let dir = test_output_dir("non_leading_seq");
        for f in ["0_00001.png", "0_00005.png", "猫猫.png"] { std::fs::write(dir.join(f), b"old").unwrap(); }
        assert_eq!(save_png_and_meta(&dir.to_string_lossy(), "{seed}_{seq:5d}", b"new", None, "0").unwrap().file_name, "0_00006.png");
        let _ = std::fs::remove_dir_all(&dir);

        let dir = test_output_dir("seq_across_seeds");
        let od = dir.to_string_lossy().to_string();
        for f in ["00001_11111111.png", "00007_22222222.png", "00003_33333333_1.png", "unrelated.png"] { std::fs::write(dir.join(f), b"old").unwrap(); }
        assert_eq!(save_png_and_meta(&od, "{seq:5d}_{seed}", b"new", None, "0").unwrap().file_name, "00008_0.png");
        assert_eq!(save_png_and_meta(&od, "{seq:5d}_{seed}", b"new2", None, "1").unwrap().file_name, "00009_0_1.png");
        let _ = std::fs::remove_dir_all(&dir);

        let dir = test_output_dir("seq_suffixed");
        for f in ["0_00005_1.png", "0_00002.png"] { std::fs::write(dir.join(f), b"old").unwrap(); }
        assert_eq!(save_png_and_meta(&dir.to_string_lossy(), "{seed}_{seq:5d}", b"new", None, "1").unwrap().file_name, "0_00006_1.png");
        let _ = std::fs::remove_dir_all(&dir);

        let dir = test_output_dir("seq_in_dir");
        let item = save_png_and_meta(&dir.to_string_lossy(), "{seq:5d}/{seed}", b"new", None, "0").unwrap();
        assert_eq!(item.file_name, "0.png");
        assert!(dir.join("{seq_5d}").join("0.png").exists());
        let _ = std::fs::remove_dir_all(&dir);

        let dir = test_output_dir("seq_consecutive_wildcards");
        std::fs::write(dir.join("20260101120000_00009.png"), b"old").unwrap();
        let next = save_png_and_meta(&dir.to_string_lossy(), "{date}{time}_{seq:5d}", b"new", None, "0").unwrap();
        assert!(next.file_name.ends_with("_00010.png"), "unexpected: {}", next.file_name);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn strips_comments_from_prompts_and_layers() {
        let input = "// character\n1girl, solo, // main subject\n# outfit note\nwhite shirt, /* red dress, */ purple hair,\n/* multi-line\n   experiment */\n(ears up:1.1)";
        assert_eq!(strip_prompt_comments(input), "1girl, solo,\nwhite shirt,  purple hair,\n(ears up:1.1)");
        assert_eq!(strip_prompt_comments("1girl, color #ff00aa, (detail:1.2)"), "1girl, color #ff00aa, (detail:1.2)");
        assert_eq!(strip_prompt_comments("// only comment\n# another"), "");
        assert_eq!(strip_prompt_comments("1girl /* unclosed"), "1girl");
        assert_eq!(strip_prompt_comments("// note: /* opens a block\n1girl, solo"), "1girl, solo");
        assert_eq!(strip_prompt_comments("# see /*\n1girl, solo"), "1girl, solo");
        assert_eq!(strip_prompt_comments("1girl // /* x\nsolo"), "1girl\nsolo");

        let mut layers = vec![
            PromptLayer { id: "a".into(), name: "L1".into(), content: "// secret note\n1girl".into(), enabled: true, collapsed: true, textarea_height: None },
            PromptLayer { id: "b".into(), name: "L2".into(), content: "solo /* note */".into(), enabled: true, collapsed: true, textarea_height: None },
        ];
        strip_layer_comments(&mut layers);
        assert_eq!((layers[0].content.as_str(), layers[1].content.as_str()), ("1girl", "solo"));
    }

    #[test]
    fn encoder_selection_and_canonicalization() {
        let (dev, k4, k9) = (Some("mistral".into()), Some("qwen_3_4b".into()), Some("qwen_3_8b".into()));
        assert_eq!(select_flux2_llm("flux-2-klein-4b", &dev, &k4, &k9).map(String::as_str), Some("qwen_3_4b"));
        assert_eq!(select_flux2_llm("flux-2-klein-9b", &dev, &k4, &k9).map(String::as_str), Some("qwen_3_8b"));
        assert_eq!(select_flux2_llm("flux-2-dev", &dev, &k4, &k9).map(String::as_str), Some("mistral"));
        assert_eq!(canonical_model_name("qwen_2.5_vl_7b_fp8_scaled.safetensors"), "qwen25vl7bfp8scaledsafetensors");
        assert!(canonical_model_name("qwen_3_4b.safetensors").contains(&canonical_model_name("qwen_3_4b")));
        assert!(canonical_model_name("qwen_3_8b_fp8mixed.safetensors").contains(&canonical_model_name("qwen_3_8b")));
    }

    #[test]
    fn prepare_rejects_url_in_image_fields() {
        let mut req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "1girl", "negativePrompt": "", "recipe": "sdxl-checkpoint", "modelLabel": "demo",
            "modelSlots": {}, "width": 512, "height": 512, "steps": 4, "cfgScale": 5.0,
            "samplingMethod": "euler", "scheduler": "simple", "clipSkip": -1, "seed": 1,
            "loras": [], "initImage": "http://asset.localhost/foo.png", "maskImage": "data:image/png;base64,eA==",
            "strength": 0.75, "preview": "none"
        })).unwrap();
        assert!(req.prepare().unwrap_err().contains("init_image must be base64"));
        req.init_image = Some("ASSET://localhost/foo.png".into());
        assert!(req.prepare().unwrap_err().contains("init_image must be base64"));
        req.init_image = Some("data:image/png;base64,eA==".into());
        req.ref_images = vec!["blob:http://localhost/123".into()];
        assert!(req.prepare().unwrap_err().contains("ref_images must contain base64"));
        req.ref_images = vec!["data:image/png;base64,eA==".into()];
        assert!(req.prepare().is_ok());
    }
}
