use crate::config::AppConfig;
use crate::detailer::{run_detailer_pass, DetailerContext, DetailerOptions};
use base64::Engine as _;
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

const MCP_JOB_POLL_INTERVAL: Duration = Duration::from_millis(350);
const MCP_JOB_CANCEL_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraSelection {
    pub path: String,
    pub multiplier: f32,
    /// Disabled LoRAs stay selected in the UI but are not sent to the engine.
    #[serde(default = "default_layer_enabled")]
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

fn default_hires_upscaler() -> String {
    "Latent".to_string()
}
fn default_hires_scale() -> f32 {
    1.5
}
fn default_hires_steps() -> u32 {
    14
}
fn default_hires_denoise() -> f32 {
    0.45
}
fn default_tile_size() -> u32 {
    128
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptLayer {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_layer_enabled")]
    pub enabled: bool,
    #[serde(default = "default_layer_collapsed")]
    pub collapsed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub textarea_height: Option<u32>,
}

fn default_layer_enabled() -> bool {
    true
}

fn default_layer_collapsed() -> bool {
    true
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
    pub batch_count: u32,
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
    pub batch_count: u32,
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
    if seed >= 0 {
        return seed;
    }
    let now_nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(42);
    let mut z = now_nanos.wrapping_add(0x9e3779b97f4a7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
    ((z ^ (z >> 31)) % 2_147_483_646 + 1) as i64
}

pub fn build_lora_json(loras: &[LoraSelection]) -> Value {
    let mut arr = Vec::new();
    for l in loras {
        if l.enabled
            && !l.path.trim().is_empty()
            && l.multiplier.is_finite()
            && l.multiplier.abs() > 0.001
        {
            arr.push(json!({
                "path": l.path,
                "multiplier": l.multiplier.clamp(-3.0, 3.0),
                "is_high_noise": false
            }));
        }
    }
    Value::Array(arr)
}

/// Clamps generation parameters to sane ranges before they reach the
/// engine, regardless of what the frontend (or an MCP client) sent.
pub fn sanitize_generate_request(req: &mut GenerateRequest) {
    req.width = req.width.clamp(64, 4096);
    req.height = req.height.clamp(64, 4096);
    req.steps = req.steps.clamp(1, 150);
    if req.cfg_scale.is_finite() {
        req.cfg_scale = req.cfg_scale.clamp(0.0, 30.0);
    } else {
        req.cfg_scale = 7.0;
    }
    req.batch_count = req.batch_count.clamp(1, 8);
}

/// Strips user comments from a prompt so they are never sent to the engine or
/// embedded into generated PNG metadata.
///
/// Supported syntax:
/// - `/* ... */` inline or multi-line block comments (unclosed strips to EOF)
/// - `// ...` line comments (preserving `://` such as URLs)
/// - `# ...` full-line comments (leading optional whitespace)
pub fn strip_prompt_comments(raw: &str) -> String {
    // Single pass so comment openers inside // or # comments are ignored.
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_block = false;
    let mut i = 0;
    let bytes = raw.as_bytes();
    let flush_line = |lines: &mut Vec<String>, current: &mut String| {
        let cleaned = current.trim();
        if !cleaned.is_empty() {
            lines.push(cleaned.to_string());
        }
        current.clear();
    };
    while i < bytes.len() {
        if in_block {
            if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                in_block = false;
                i += 2;
                continue;
            }
            let ch = raw[i..].chars().next().unwrap();
            if ch == '\n' {
                flush_line(&mut lines, &mut current);
            }
            i += ch.len_utf8();
            continue;
        }
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            flush_line(&mut lines, &mut current);
            i += 2;
            continue;
        }
        if bytes[i] == b'\n' {
            flush_line(&mut lines, &mut current);
            i += 1;
            continue;
        }
        if bytes[i] == b'#' && current.trim().is_empty() {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            let is_url = i > 0 && bytes[i - 1] == b':';
            if !is_url {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            in_block = true;
            i += 2;
            continue;
        }
        let ch = raw[i..].chars().next().unwrap();
        if ch != '\r' {
            current.push(ch);
        }
        i += ch.len_utf8();
    }
    flush_line(&mut lines, &mut current);

    // Collapse accidental duplicate commas left by inline /* ... */ removals.
    let joined = lines.join("\n");
    let mut out = String::with_capacity(joined.len());
    let mut prev_comma = false;
    for ch in joined.chars() {
        if ch == ',' {
            if prev_comma {
                continue;
            }
            prev_comma = true;
            out.push(',');
        } else if ch == ' ' || ch == '\t' {
            out.push(ch);
        } else {
            prev_comma = false;
            out.push(ch);
        }
    }
    out.trim().to_string()
}

/// Strips comments from every layer's content so layer text stored in PNG
/// metadata matches the stripped prompt (comments must never be saved).
pub fn strip_layer_comments(layers: &mut [PromptLayer]) {
    for layer in layers.iter_mut() {
        layer.content = strip_prompt_comments(&layer.content);
    }
}

pub fn strip_request_layer_comments(req: &mut GenerateRequest) {
    if let Some(layers) = req.prompt_layers.as_mut() {
        strip_layer_comments(layers);
    }
    if let Some(layers) = req.negative_prompt_layers.as_mut() {
        strip_layer_comments(layers);
    }
}

pub fn build_img_gen_payload(req: &GenerateRequest, actual_seed: i64) -> Value {
    let mut clean_slots = serde_json::Map::new();
    for (k, v) in &req.model_slots {
        if !v.trim().is_empty() {
            clean_slots.insert(k.clone(), Value::String(v.clone()));
        }
    }

    let mut body = json!({
        "prompt": req.prompt,
        "negative_prompt": req.negative_prompt,
        "width": req.width,
        "height": req.height,
        "seed": actual_seed,
        "batch_count": req.batch_count.clamp(1, 8),
        "embed_image_metadata": true,
        "lora": build_lora_json(&req.loras),
        "preview": req.preview,
        "preview_interval": 2,
        "output_format": "png",
        "output_compression": 100,
        "model": {
            "recipe": req.recipe,
            "models": clean_slots,
        },
        "sample_params": {
            "sample_method": req.sampling_method,
            "scheduler": req.scheduler,
            "sample_steps": req.steps,
            "guidance": {
                "txt_cfg": req.cfg_scale,
            }
        }
    });

    if req.clip_skip > 0 {
        body["clip_skip"] = json!(req.clip_skip);
    }

    if req.recipe.starts_with("flux") && req.cfg_scale <= 1.5 {
        body["sample_params"]["guidance"]["distilled_guidance"] = json!(3.5);
    }

    body["vae_tiling_params"] = json!({
        "enabled": req.vae_tiling,
        "tile_size_w": 0,
        "tile_size_h": 0,
        "target_overlap": 0.5,
        "rel_size_w": 0,
        "rel_size_h": 0,
    });

    if let Some(init_img) = &req.init_image {
        if !init_img.trim().is_empty() {
            body["init_image"] = json!(init_img);
            body["strength"] = json!(req.strength);
        }
    }

    if let Some(mask_img) = &req.mask_image {
        if !mask_img.trim().is_empty() {
            body["mask_image"] = json!(mask_img);
        }
    }

    if !req.ref_images.is_empty() {
        body["ref_images"] = json!(req.ref_images);
    }

    if let Some(ctrl_img) = &req.control_image {
        if !ctrl_img.trim().is_empty() {
            body["control_image"] = json!(ctrl_img);
            body["control_strength"] = json!(req.control_strength.unwrap_or(0.9).clamp(0.0, 2.0));
            if let Some(ct) = &req.control_type {
                let trimmed = ct.trim();
                if !trimmed.is_empty() && trimmed != "auto" {
                    body["control_type"] = json!(trimmed);
                }
            }
        }
    }

    if let Some(hires) = &req.hires {
        if hires.enabled && !hires.upscaler.trim().is_empty() {
            body["hires"] = json!({
                "enabled": true,
                "upscaler": hires.upscaler,
                "scale": hires.scale.clamp(1.1, 4.0),
                "target_width": 0,
                "target_height": 0,
                "steps": hires.steps.clamp(1, 100),
                "denoising_strength": hires.denoising_strength.clamp(0.1, 0.95),
                "upscale_tile_size": hires.upscale_tile_size.clamp(64, 512),
            });
        }
    }

    body
}

fn sanitize_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\0' | '\r' | '\n' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    // Windows reserved device names cannot be used as path segments.
    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6",
        "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6",
        "LPT7", "LPT8", "LPT9",
    ];
    let named = if RESERVED.contains(&stem.as_str()) {
        format!("_{trimmed}")
    } else {
        trimmed
    };
    named.chars().take(200).collect()
}

/// Sanitize a template segment without munging the `{seq:Nd}` token
/// (sanitize_segment would turn its `:` into `_`, hiding the width spec).
fn sanitize_template_segment(raw: &str) -> String {
    sanitize_segment(raw).replace("{seq_", "{seq:")
}

fn next_sequence_in_dir(dir: &std::path::Path) -> u64 {
    let mut max_seq: u64 = 0;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if ext != "png" && ext != "jpg" && ext != "jpeg" && ext != "webp" {
                continue;
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                let leading: String = stem.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !leading.is_empty() && leading.len() <= 8 {
                    if let Ok(num) = leading.parse::<u64>() {
                        if num > max_seq {
                            max_seq = num;
                        }
                    }
                }
            }
        }
    }
    max_seq + 1
}

fn has_seq_token(template: &str) -> bool {
    match template.find("{seq") {
        Some(start) => template[start..].contains('}'),
        None => false,
    }
}

fn seq_token_width(token: &str) -> usize {
    if let Some(spec) = token.strip_prefix("seq:") {
        spec.trim_end_matches('d')
            .parse::<usize>()
            .unwrap_or(5)
            .clamp(1, 10)
    } else {
        5
    }
}

fn replace_seq_tokens(template: &str, seq: u64) -> String {
    let mut out = String::with_capacity(template.len() + 8);
    let bytes = template.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if template[i..].starts_with("{seq") {
            if let Some(rel_end) = template[i..].find('}') {
                let token = &template[i + 1..i + rel_end]; // e.g. "seq" or "seq:5d"
                let width = seq_token_width(token);
                out.push_str(&format!("{seq:0>width$}"));
                i += rel_end + 1;
                continue;
            }
        }
        let ch = template[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

enum SeqTemplatePart {
    Literal(String),
    Seq(usize),
    /// A non-seq template token ({seed}, {model}, ...). Its rendered value
    /// varies per image, so during sequence scanning it must match any
    /// text instead of one literal value — otherwise the sequence resets
    /// whenever e.g. the seed changes (almost always 00001).
    Wildcard,
}

const SEQ_WILDCARD_TOKENS: [&str; 8] = [
    "date", "time", "year", "month", "day", "seed", "model", "suffix",
];

fn parse_seq_template(template: &str) -> Vec<SeqTemplatePart> {
    let mut parts = Vec::new();
    let mut literal = String::new();
    let bytes = template.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if template[i..].starts_with("{seq") {
            if let Some(rel_end) = template[i..].find('}') {
                if !literal.is_empty() {
                    parts.push(SeqTemplatePart::Literal(std::mem::take(&mut literal)));
                }
                let token = &template[i + 1..i + rel_end];
                parts.push(SeqTemplatePart::Seq(seq_token_width(token)));
                i += rel_end + 1;
                continue;
            }
        }
        if template[i..].starts_with('{') {
            if let Some(rel_end) = template[i..].find('}') {
                let token = &template[i + 1..i + rel_end];
                if SEQ_WILDCARD_TOKENS.contains(&token) {
                    if !literal.is_empty() {
                        parts.push(SeqTemplatePart::Literal(std::mem::take(&mut literal)));
                    }
                    parts.push(SeqTemplatePart::Wildcard);
                    i += rel_end + 1;
                    continue;
                }
            }
        }
        let ch = template[i..].chars().next().unwrap();
        literal.push(ch);
        i += ch.len_utf8();
    }
    if !literal.is_empty() {
        parts.push(SeqTemplatePart::Literal(literal));
    }
    parts
}

fn match_seq_template(
    parts: &[SeqTemplatePart],
    rest: &str,
    captured: Option<u64>,
) -> Option<u64> {
    // Memoize failed (part, offset, captured) states: consecutive wildcards
    // would otherwise re-try every split combination for every file scanned.
    let mut failed = std::collections::HashSet::new();
    match_seq_template_at(parts, 0, rest, 0, captured, &mut failed)
}

fn match_seq_template_at(
    parts: &[SeqTemplatePart],
    part_idx: usize,
    stem: &str,
    offset: usize,
    captured: Option<u64>,
    failed: &mut std::collections::HashSet<(usize, usize, Option<u64>)>,
) -> Option<u64> {
    let key = (part_idx, offset, captured);
    if failed.contains(&key) {
        return None;
    }
    let rest = &stem[offset..];
    let result = match parts.get(part_idx) {
        None => {
            // Accept a trailing `_<suffix>` appended by the save loop
            // (batch index / refine tags) when the template does not end
            // in a wildcard, so suffixed files still count for the sequence.
            if rest.is_empty() || (rest.starts_with('_') && rest.len() > 1) {
                captured
            } else {
                None
            }
        }
        Some(SeqTemplatePart::Literal(lit)) => rest
            .strip_prefix(lit.as_str())
            .and_then(|_| {
                match_seq_template_at(parts, part_idx + 1, stem, offset + lit.len(), captured, failed)
            }),
        Some(SeqTemplatePart::Wildcard) => {
            let mut found = None;
            for len in 0..=rest.len() {
                if !rest.is_char_boundary(len) {
                    continue;
                }
                if let Some(value) =
                    match_seq_template_at(parts, part_idx + 1, stem, offset + len, captured, failed)
                {
                    found = Some(value);
                    break;
                }
            }
            found
        }
        Some(SeqTemplatePart::Seq(width)) => {
            let min_digits = (*width).max(1);
            let digit_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
            let mut found = None;
            if digit_len >= min_digits {
                for len in min_digits..=digit_len {
                    let Ok(value) = rest[..len].parse::<u64>() else {
                        continue;
                    };
                    if let Some(prev) = captured {
                        if prev != value {
                            continue;
                        }
                    }
                    if let Some(seq) = match_seq_template_at(
                        parts,
                        part_idx + 1,
                        stem,
                        offset + len,
                        Some(value),
                        failed,
                    ) {
                        found = Some(seq);
                        break;
                    }
                }
            }
            found
        }
    };
    if result.is_none() {
        failed.insert(key);
    }
    result
}

fn next_sequence_for_template(dir: &std::path::Path, file_tpl: &str) -> u64 {
    let parts = parse_seq_template(file_tpl);
    let mut max_seq = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if ext != "png" {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if let Some(seq) = match_seq_template(&parts, stem, None) {
                if seq > max_seq {
                    max_seq = seq;
                }
            }
        }
    }
    max_seq + 1
}

pub fn save_png_and_meta(
    output_dir: &str,
    filename_template: &str,
    png_bytes: &[u8],
    meta: Option<GenerationMeta>,
    suffix: &str,
) -> Result<GalleryItem, String> {
    let now = Local::now();
    let date_str = now.format("%Y-%m-%d").to_string();
    let time_str = now.format("%H%M%S").to_string();
    let year_str = now.format("%Y").to_string();
    let month_str = now.format("%m").to_string();
    let day_str = now.format("%d").to_string();
    let seed = meta.as_ref().map(|m| m.seed).unwrap_or(0);
    let model_raw = meta
        .as_ref()
        .map(|m| m.model_label.as_str())
        .unwrap_or("image");
    let model_clean = sanitize_segment(model_raw);

    let tpl = if filename_template.trim().is_empty() {
        "{date}/{seq:5d}_{seed}"
    } else {
        filename_template.trim()
    };

    let pre = tpl
        .replace("{date}", &date_str)
        .replace("{time}", &time_str)
        .replace("{year}", &year_str)
        .replace("{month}", &month_str)
        .replace("{day}", &day_str)
        .replace("{seed}", &seed.to_string())
        .replace("{model}", &model_clean)
        .replace("{suffix}", suffix);

    // Split normalized path segments safely (prevent escaping output_dir)
    let normalized = pre.replace('\\', "/");
    let mut raw_parts: Vec<String> = normalized
        .split('/')
        .map(sanitize_segment)
        .filter(|s| !s.is_empty() && s != "." && s != "..")
        .collect();
    // Restore the {seq:Nd} colon on the filename segment only: directory
    // segments are never seq-expanded, and a literal ':' in a Windows
    // directory name would make create_dir_all fail.
    if let Some(last) = raw_parts.last_mut() {
        *last = last.replace("{seq_", "{seq:");
    }

    let (dir_parts, file_tpl) = if raw_parts.is_empty() {
        (vec![date_str.clone()], format!("{{seq:5d}}_{seed}"))
    } else if raw_parts.len() == 1 {
        (Vec::new(), raw_parts[0].clone())
    } else {
        (
            raw_parts[..raw_parts.len() - 1].to_vec(),
            raw_parts[raw_parts.len() - 1].clone(),
        )
    };

    let mut target_dir = PathBuf::from(output_dir);
    for seg in &dir_parts {
        target_dir.push(seg);
    }
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Failed to create output directory {}: {e}", target_dir.display()))?;

    let has_suffix_token = tpl.contains("{suffix}");
    let has_seq_token = has_seq_token(&file_tpl);
    // Sequence matching runs against the raw template (other tokens still
    // present, matched as wildcards) so the counter continues across
    // different seeds/models/suffixes instead of resetting to 1.
    let file_match_tpl = tpl
        .replace('\\', "/")
        .split('/')
        .map(sanitize_template_segment)
        .filter(|s| !s.is_empty() && s != "." && s != "..")
        .last()
        .unwrap_or_else(|| file_tpl.clone());
    let mut seq = if has_seq_token {
        next_sequence_for_template(&target_dir, &file_match_tpl)
    } else {
        next_sequence_in_dir(&target_dir)
    };
    let base_render = replace_seq_tokens(&file_tpl, 0);
    let base_candidate = if has_seq_token || base_render.is_empty() {
        None
    } else {
        Some(base_render)
    };
    let mut collision_index: u64 = 1;
    let mut attempts: u64 = 0;
    const MAX_FILENAME_ATTEMPTS: u64 = 10_000;

    let (png_path, stem) = loop {
        if attempts >= MAX_FILENAME_ATTEMPTS {
            return Err(format!(
                "Could not find a unique filename in {} after {} attempts",
                target_dir.display(),
                MAX_FILENAME_ATTEMPTS
            ));
        }
        let mut candidate = match &base_candidate {
            Some(base) if attempts == 0 => base.clone(),
            Some(base) => {
                let name = format!("{base}_{collision_index}");
                collision_index += 1;
                name
            }
            None => replace_seq_tokens(&file_tpl, seq),
        };
        if !suffix.is_empty() && !has_suffix_token && suffix != "0" {
            candidate.push('_');
            candidate.push_str(suffix);
        }
        let candidate = sanitize_segment(&candidate);
        let candidate = if candidate.is_empty() {
            format!("{seq:05}_{seed}")
        } else {
            candidate
        };
        let p = target_dir.join(format!("{candidate}.png"));
        if !p.exists() {
            break (p, candidate);
        }
        if base_candidate.is_none() {
            seq += 1;
        }
        attempts += 1;
    };

    // Embed metadata directly into the PNG (iTXt chunk). Only fall back to a
    // companion .json file if the bytes are not a PNG we can rewrite.
    let meta_json = meta.as_ref().and_then(|m| serde_json::to_string(m).ok());
    let embedded = meta_json
        .as_deref()
        .and_then(|mj| crate::png_meta::embed_json(png_bytes, mj));
    let needs_sidecar = meta_json.is_some() && embedded.is_none();

    std::fs::write(&png_path, embedded.as_deref().unwrap_or(png_bytes))
        .map_err(|e| format!("Failed to save {}: {e}", png_path.display()))?;

    if needs_sidecar {
        if let Some(ref m) = meta {
            if let Ok(mj) = serde_json::to_string_pretty(m) {
                let _ = std::fs::write(png_path.with_extension("json"), mj);
            }
        }
    }

    let rel_id = if dir_parts.is_empty() {
        format!("{stem}.png")
    } else {
        format!("{}/{stem}.png", dir_parts.join("/"))
    };

    Ok(GalleryItem {
        id: rel_id,
        file_path: png_path.to_string_lossy().to_string(),
        file_name: format!("{stem}.png"),
        created_at: now.to_rfc3339(),
        meta,
    })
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
    raw.chars()
        .filter(|c| !matches!(c, '_' | '-' | '.' | ' '))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn select_flux2_llm<'a>(
    lower_model_name: &str,
    dev_llm: &'a Option<String>,
    klein_4b_llm: &'a Option<String>,
    klein_9b_llm: &'a Option<String>,
) -> Option<&'a String> {
    if lower_model_name.contains("klein") {
        if lower_model_name.contains("9b") {
            klein_9b_llm.as_ref()
        } else {
            klein_4b_llm.as_ref()
        }
    } else {
        dev_llm.as_ref()
    }
}

pub async fn fetch_resolved_models(
    base_url: &str,
    client: &reqwest::Client,
) -> Result<Vec<ResolvedModelInfo>, String> {
    let files_val: Value = client
        .get(format!("{base_url}/sdcpp/v1/model-files"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let files = files_val
        .get("files")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let find_by_cat = |cats: &[&str], pats: &[&str]| -> Option<String> {
        for pat in pats {
            let canon_pat = canonical_model_name(pat);
            for f in &files {
                let cat = f.get("category").and_then(|v| v.as_str()).unwrap_or("");
                if !cats.contains(&cat) {
                    continue;
                }
                let raw_id = f.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let name = canonical_model_name(
                    f.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                );
                let id = canonical_model_name(raw_id);
                if name.contains(&canon_pat) || id.contains(&canon_pat) {
                    return Some(raw_id.to_string());
                }
            }
        }
        None
    };

    let anima_llm = find_by_cat(&["text_encoders", "clip"], &["qwen_3_06b", "qwen3"]);
    let zimage_llm = find_by_cat(&["text_encoders", "clip"], &["qwen_3_4b", "qwen3"]);
    let anima_vae = find_by_cat(&["vae"], &["qwen_image_vae", "wan_2.1_vae"]);
    let qwen21_llm = find_by_cat(
        &["text_encoders", "clip"],
        &["qwen3.5", "qwen_image_2.1", "qwen_2.5_vl", "qwen3vl", "qwen25"],
    );
    let qwen21_vae = find_by_cat(&["vae"], &["qwen_image_2.1_vae", "qwen_image_vae"]);
    let clip_l = find_by_cat(&["text_encoders", "clip"], &["clip_l"]);
    let clip_g = find_by_cat(&["text_encoders", "clip"], &["clip_g"]);
    let t5xxl = find_by_cat(&["text_encoders", "clip"], &["t5xxl", "t5-v1_1", "umt5"]);
    let flux_vae = find_by_cat(&["vae"], &["ae.safetensors", "flux_vae", "flux-vae", "ae.sft"]);
    let flux2_dev_llm = find_by_cat(&["text_encoders", "clip"], &["mistral", "qwen3"]);
    let flux2_klein_4b_llm = find_by_cat(&["text_encoders", "clip"], &["qwen_3_4b", "qwen3"]);
    let flux2_klein_9b_llm = find_by_cat(&["text_encoders", "clip"], &["qwen_3_8b", "qwen3"]);
    let flux2_vae = find_by_cat(&["vae"], &["flux2", "ae.safetensors", "ae.sft"]);
    let sd3_vae = find_by_cat(&["vae"], &["sd3", "sd35"]);

    let mut models = Vec::new();
    for f in &files {
        let cat = f.get("category").and_then(|v| v.as_str()).unwrap_or("");
        let id = f.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let raw_name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let stem = raw_name
            .trim_end_matches(".safetensors")
            .trim_end_matches(".gguf")
            .trim_end_matches(".ckpt")
            .to_string();
        let lower = raw_name.to_lowercase();

        if cat == "diffusion_models" {
            if lower.contains("qwen") {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                if let Some(ref llm) = qwen21_llm {
                    slots.insert("llm".into(), llm.clone());
                }
                if let Some(ref vae) = qwen21_vae {
                    slots.insert("vae".into(), vae.clone());
                }
                let recipe = if lower.contains("edit") {
                    if lower.contains("2511") {
                        "qwen-image-edit-2511"
                    } else if lower.contains("2509") {
                        "qwen-image-edit-2509"
                    } else {
                        "qwen-image-edit"
                    }
                } else if lower.contains("2.1") || lower.contains("2_1") {
                    if lower.contains("turbo") {
                        "qwen-image-21-turbo"
                    } else {
                        "qwen-image-21"
                    }
                } else {
                    "qwen-image"
                };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "qwen".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: if lower.contains("turbo") { 8 } else { 20 },
                    default_cfg: if lower.contains("2.1") || lower.contains("2_1") || lower.contains("turbo") {
                        1.0
                    } else {
                        4.0
                    },
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else if lower.contains("flux2") || lower.contains("flux-2") || lower.contains("flux_2") || lower.contains("flux.2") {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                let flux2_llm = select_flux2_llm(
                    &lower,
                    &flux2_dev_llm,
                    &flux2_klein_4b_llm,
                    &flux2_klein_9b_llm,
                );
                if let Some(llm) = flux2_llm {
                    slots.insert("llm".into(), llm.clone());
                }
                if let Some(ref vae) = flux2_vae {
                    slots.insert("vae".into(), vae.clone());
                }
                let recipe = if lower.contains("klein") && lower.contains("4b") {
                    if lower.contains("base") { "flux2-klein-base-4b" } else { "flux2-klein-4b" }
                } else if lower.contains("klein") && lower.contains("9b") {
                    if lower.contains("base") { "flux2-klein-base-9b" } else { "flux2-klein-9b" }
                } else {
                    "flux2-dev"
                };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "flux".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: if lower.contains("klein") && !lower.contains("base") { 4 } else { 20 },
                    default_cfg: 1.0,
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else if lower.contains("flux") {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                if let Some(ref cl) = clip_l {
                    slots.insert("clip_l".into(), cl.clone());
                }
                if let Some(ref t5) = t5xxl {
                    slots.insert("t5xxl".into(), t5.clone());
                }
                if let Some(ref vae) = flux_vae {
                    slots.insert("vae".into(), vae.clone());
                }
                let is_schnell = lower.contains("schnell");
                let recipe = if is_schnell {
                    "flux1-schnell"
                } else if lower.contains("kontext") {
                    "flux1-kontext"
                } else if lower.contains("fill") {
                    "flux1-fill"
                } else if lower.contains("canny") {
                    "flux1-canny"
                } else if lower.contains("depth") {
                    "flux1-depth"
                } else {
                    "flux1-dev"
                };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "flux".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: if is_schnell { 4 } else { 20 },
                    default_cfg: 1.0,
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else if lower.contains("sd3.5") || lower.contains("sd35") || lower.contains("sd3_5") {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                if let Some(ref cl) = clip_l {
                    slots.insert("clip_l".into(), cl.clone());
                }
                if let Some(ref cg) = clip_g {
                    slots.insert("clip_g".into(), cg.clone());
                }
                if let Some(ref t5) = t5xxl {
                    slots.insert("t5xxl".into(), t5.clone());
                }
                if let Some(ref vae) = sd3_vae {
                    slots.insert("vae".into(), vae.clone());
                }
                let recipe = if lower.contains("medium") { "sd35-medium" } else { "sd35-large" };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "sd3".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: 24,
                    default_cfg: 4.5,
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else if lower.contains("chroma") {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                if let Some(ref t5) = t5xxl {
                    slots.insert("t5xxl".into(), t5.clone());
                }
                if !lower.contains("radiance") {
                    if let Some(ref vae) = flux_vae {
                        slots.insert("vae".into(), vae.clone());
                    }
                }
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "chroma".into(),
                    recipe: if lower.contains("radiance") { "chroma-radiance".into() } else { "chroma".into() },
                    file_id: id,
                    slots,
                    default_steps: 24,
                    default_cfg: 4.0,
                    default_sampler: "euler".into(),
                    default_scheduler: "beta".into(),
                    default_clip_skip: -1,
                });
            } else if lower.contains("z-image") || lower.contains("z_image") || lower.contains("zimage") {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                if let Some(ref llm) = zimage_llm {
                    slots.insert("llm".into(), llm.clone());
                }
                if let Some(ref vae) = flux_vae {
                    slots.insert("vae".into(), vae.clone());
                }
                let is_turbo = lower.contains("turbo");
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "zimage".into(),
                    recipe: if is_turbo { "z-image-turbo".into() } else { "z-image".into() },
                    file_id: id,
                    slots,
                    default_steps: if is_turbo { 8 } else { 24 },
                    default_cfg: if is_turbo { 1.0 } else { 4.0 },
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else {
                let mut slots = HashMap::new();
                slots.insert("diffusion_model".into(), id.clone());
                if let Some(ref llm) = anima_llm {
                    slots.insert("llm".into(), llm.clone());
                }
                if let Some(ref vae) = anima_vae {
                    slots.insert("vae".into(), vae.clone());
                }
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "anima".into(),
                    recipe: "anima".into(),
                    file_id: id,
                    slots,
                    default_steps: 24,
                    default_cfg: 4.5,
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            }
        } else if cat == "checkpoints" {
            let mut slots = HashMap::new();
            slots.insert("model".into(), id.clone());
            let is_sd35 = lower.contains("sd3.5")
                || lower.contains("sd35")
                || lower.contains("sd3_5")
                || lower.contains("sd3-5");
            let is_sd3 = lower.contains("sd3") && !is_sd35;
            let is_sd1 = lower.contains("sd1.5")
                || lower.contains("sd15")
                || lower.contains("v1-5")
                || lower.contains("v1_5")
                || lower.contains("anythingv")
                || lower.contains("anything-v")
                || lower.contains("anything_v")
                || lower.contains("anything3")
                || lower.contains("anything4")
                || lower.contains("anything5")
                || lower.contains("anything_3")
                || lower.contains("anything_4")
                || lower.contains("anything_5")
                || lower.contains("anything-3")
                || lower.contains("anything-4")
                || lower.contains("anything-5")
                || lower.contains("dreamshaper8")
                || lower.contains("dreamshaperv8")
                || lower.contains("dreamshaper_8")
                || lower.contains("dreamshaper-8")
                || lower.contains("dreamshaper-v8")
                || lower.contains("dreamshaper_v8")
                || lower.contains("counterfeit");
            if is_sd35 {
                let recipe = if lower.contains("medium") {
                    "sd35-medium"
                } else {
                    "sd35-large"
                };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "sd3".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: 24,
                    default_cfg: 4.5,
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else if is_sd3 {
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "sd3".into(),
                    recipe: "sd3-medium".into(),
                    file_id: id,
                    slots,
                    default_steps: 24,
                    default_cfg: 4.5,
                    default_sampler: "euler".into(),
                    default_scheduler: "discrete".into(),
                    default_clip_skip: -1,
                });
            } else if is_sd1 {
                let recipe = if lower.contains("inpaint") {
                    "sd1-inpainting"
                } else {
                    "sd1-checkpoint"
                };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "sd1".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: 24,
                    default_cfg: 7.0,
                    default_sampler: "euler_a".into(),
                    default_scheduler: "karras".into(),
                    default_clip_skip: 2,
                });
            } else {
                let is_turbo = lower.contains("turbo");
                let recipe = if lower.contains("inpaint") {
                    "sdxl-inpainting"
                } else if is_turbo {
                    "sdxl-turbo"
                } else {
                    "sdxl-checkpoint"
                };
                models.push(ResolvedModelInfo {
                    name: stem,
                    family: "sdxl".into(),
                    recipe: recipe.into(),
                    file_id: id,
                    slots,
                    default_steps: if is_turbo { 6 } else { 24 },
                    default_cfg: if is_turbo { 2.0 } else { 5.5 },
                    default_sampler: "euler_a".into(),
                    default_scheduler: "karras".into(),
                    default_clip_skip: 2,
                });
            }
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

async fn wait_for_generation_job(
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
            let response = client
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("Job polling failed: {e}"))?;
            let http_status = response.status();
            if !http_status.is_success() {
                let body = response.text().await.unwrap_or_default();
                let parsed = serde_json::from_str::<Value>(&body).ok();
                let message = parsed
                    .as_ref()
                    .and_then(job_error)
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        let trimmed = body.trim();
                        if trimmed.is_empty() {
                            "Job unavailable".to_string()
                        } else {
                            trimmed.to_string()
                        }
                    });
                return Err(format!(
                    "Job polling failed (HTTP {http_status}): {message}"
                ));
            }
            let poll = response
                .json::<Value>()
                .await
                .map_err(|e| format!("Invalid job response: {e}"))?;
            let status = poll.get("status").and_then(Value::as_str).unwrap_or("");
            match status {
                "completed" => return Ok(poll),
                "failed" => {
                    return Err(job_error(&poll).unwrap_or("Generation failed").to_string())
                }
                "cancelled" => return Err("Job cancelled".to_string()),
                "" => {
                    return Err(job_error(&poll)
                        .unwrap_or("Job polling returned no status")
                        .to_string())
                }
                "queued" | "loading" | "generating" | "running" => {}
                other => return Err(format!("Unexpected job status: {other}")),
            }
            let stage = poll
                .get("progress")
                .and_then(|progress| progress.get("stage"))
                .and_then(|value| value.as_str())
                .unwrap_or(status)
                .to_string();
            let step = poll
                .get("progress")
                .and_then(|progress| progress.get("completed").or_else(|| progress.get("step")))
                .and_then(|value| value.as_u64())
                .unwrap_or(0) as u32;
            let total = poll
                .get("progress")
                .and_then(|progress| progress.get("total").or_else(|| progress.get("steps")))
                .and_then(|value| value.as_u64())
                .unwrap_or(default_total_steps as u64) as u32;
            let preview_b64 = poll.get("preview").and_then(|preview| {
                preview.as_str().map(String::from).or_else(|| {
                    preview
                        .get("b64_json")
                        .and_then(|value| value.as_str())
                        .map(String::from)
                })
            });
            on_progress(ProgressUpdate {
                stage,
                step,
                total_steps: total,
                preview_b64,
            });
        }
    };

    // One deadline includes the sleeps, the HTTP requests and reading their bodies.
    match tokio::time::timeout(timeout, poll_job).await {
        Ok(result) => result,
        Err(_) => {
            let message = format!(
                "Generation timed out after {}s (job {job_id} may have stalled or the engine restarted)",
                timeout.as_secs()
            );
            let cancel = client
                .post(format!("{url}/cancel"))
                .timeout(MCP_JOB_CANCEL_TIMEOUT)
                .send()
                .await
                .and_then(reqwest::Response::error_for_status);
            match cancel {
                Ok(_) => Err(message),
                Err(e) => Err(format!("{message}; cancellation failed: {e}")),
            }
        }
    }
}

fn job_error(payload: &Value) -> Option<&str> {
    let error = payload.get("error")?;
    error.as_str().or_else(|| error.get("message")?.as_str())
}

/// Complete end-to-end synchronous generation + optional Face/Hand detailer (used by embedded MCP server).
pub async fn run_full_generation_sync<F>(
    cfg: &AppConfig,
    base_url: &str,
    client: &reqwest::Client,
    mut req: GenerateRequest,
    on_progress: F,
) -> Result<(Vec<GalleryItem>, Vec<String>), String>
where
    F: Fn(ProgressUpdate) + Send + Sync,
{
    req.prompt = strip_prompt_comments(&req.prompt);
    req.negative_prompt = strip_prompt_comments(&req.negative_prompt);
    strip_request_layer_comments(&mut req);
    sanitize_generate_request(&mut req);
    if let Some(ref mut ff) = req.face_fix {
        ff.prompt_override = strip_prompt_comments(&ff.prompt_override);
    }
    if let Some(ref mut hf) = req.hand_fix {
        hf.prompt_override = strip_prompt_comments(&hf.prompt_override);
    }
    if req.prompt.is_empty() {
        return Err("Prompt is empty after removing comments.".into());
    }
    let actual_seed = resolve_seed(req.seed);
    let body = build_img_gen_payload(&req, actual_seed);

    on_progress(ProgressUpdate {
        stage: "queued".into(),
        step: 0,
        total_steps: req.steps,
        preview_b64: None,
    });

    let sub_resp = client
        .post(format!("{base_url}/sdcpp/v1/img_gen"))
        .timeout(std::time::Duration::from_secs(60))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("sd-server request failed: {e}"))?;

    let status = sub_resp.status();
    let payload: Value = sub_resp.json().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("HTTP {status}: {payload}"));
    }
    let job_id = payload
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing job id".to_string())?;

    let started_wall = std::time::Instant::now();
    let timeout_secs = 600u64
        .saturating_add((req.steps as u64).saturating_mul(20))
        .saturating_add(if req.batch_count > 1 {
            (req.batch_count as u64 - 1).saturating_mul(180)
        } else {
            0
        })
        .saturating_add(if req.hires.as_ref().is_some_and(|h| h.enabled) { 300 } else { 0 })
        .saturating_add(if req.face_fix.as_ref().is_some_and(|f| f.enabled) { 300 } else { 0 })
        .saturating_add(if req.hand_fix.as_ref().is_some_and(|f| f.enabled) { 300 } else { 0 });
    let final_job = wait_for_generation_job(
        client,
        base_url,
        job_id,
        req.steps,
        Duration::from_secs(timeout_secs),
        MCP_JOB_POLL_INTERVAL,
        &on_progress,
    )
    .await?;

    let images = final_job
        .get("result")
        .and_then(|r| r.get("images"))
        .and_then(|i| i.as_array())
        .cloned()
        .unwrap_or_default();
    if images.is_empty() {
        return Err("Generation completed with no images".into());
    }

    let lora_val = build_lora_json(&req.loras);
    let mut saved = Vec::new();
    let mut item_errors: Vec<String> = Vec::new();
    for (idx, img_val) in images.iter().enumerate() {
        let Some(b64) = img_val.get("b64_json").and_then(|v| v.as_str()) else {
            item_errors.push(format!("Image {idx}: missing image data"));
            continue;
        };
        let raw_bytes = match base64::engine::general_purpose::STANDARD.decode(b64) {
            Ok(b) => b,
            Err(e) => {
                item_errors.push(format!("Image {idx}: failed to decode: {e}"));
                continue;
            }
        };

        let mut cur_img = match image::load_from_memory(&raw_bytes) {
            Ok(img) => img,
            Err(e) => {
                item_errors.push(format!(
                    "Image {idx}: failed to decode generated PNG: {e}"
                ));
                continue;
            }
        };

        let item_seed = actual_seed.wrapping_add(idx as i64);
        let ctx = DetailerContext {
            base_url,
            client,
            recipe: &req.recipe,
            model_slots: &req.model_slots,
            base_prompt: &req.prompt,
            negative_prompt: &req.negative_prompt,
            cfg_scale: req.cfg_scale,
            sampling_method: &req.sampling_method,
            scheduler: &req.scheduler,
            clip_skip: req.clip_skip,
            seed: item_seed,
            loras: &lora_val,
        };

        let mut faces_fixed = 0;
        let mut hands_fixed = 0;
        if let Some(ref ff) = req.face_fix {
            if ff.enabled {
                on_progress(ProgressUpdate {
                    stage: "refining faces".into(),
                    step: 0,
                    total_steps: 0,
                    preview_b64: None,
                });
                match run_detailer_pass(cur_img.clone(), "face", cfg, ff, &ctx, None).await {
                    Ok((next_img, cnt)) => {
                        cur_img = next_img;
                        faces_fixed = cnt;
                    }
                    Err(e) => item_errors.push(format!("Image {idx} face fix: {e}")),
                }
            }
        }
        if let Some(ref hf) = req.hand_fix {
            if hf.enabled {
                on_progress(ProgressUpdate {
                    stage: "refining hands".into(),
                    step: 0,
                    total_steps: 0,
                    preview_b64: None,
                });
                match run_detailer_pass(cur_img.clone(), "hand", cfg, hf, &ctx, None).await {
                    Ok((next_img, cnt)) => {
                        cur_img = next_img;
                        hands_fixed = cnt;
                    }
                    Err(e) => item_errors.push(format!("Image {idx} hand fix: {e}")),
                }
            }
        }

        let mut out_bytes = std::io::Cursor::new(Vec::new());
        cur_img
            .write_to(&mut out_bytes, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;

        let (final_w, final_h) = (cur_img.width(), cur_img.height());
        let meta = GenerationMeta {
            prompt: req.prompt.clone(),
            negative_prompt: req.negative_prompt.clone(),
            prompt_layers: req.prompt_layers.clone(),
            negative_prompt_layers: req.negative_prompt_layers.clone(),
            prompt_layer_joiner: req.prompt_layer_joiner.clone(),
            recipe: req.recipe.clone(),
            model_label: req.model_label.clone(),
            model_slots: req.model_slots.clone(),
            width: final_w,
            height: final_h,
            base_width: Some(req.width),
            base_height: Some(req.height),
            steps: req.steps,
            cfg_scale: req.cfg_scale,
            sampling_method: req.sampling_method.clone(),
            scheduler: req.scheduler.clone(),
            clip_skip: req.clip_skip,
            seed: item_seed,
            batch_count: req.batch_count,
            strength: req.strength,
            loras: req.loras.clone(),
            created_at: Local::now().to_rfc3339(),
            elapsed_ms: Some(started_wall.elapsed().as_millis() as u64),
            hires_enabled: req.hires.as_ref().map(|h| h.enabled).unwrap_or(false),
            hires: req.hires.clone().filter(|h| h.enabled),
            faces_fixed,
            face_fix: req.face_fix.clone().filter(|f| f.enabled),
            hands_fixed,
            hand_fix: req.hand_fix.clone().filter(|h| h.enabled),
            upscaled_with: None,
            control_net_label: req.model_slots.get("control_net").cloned(),
            control_type: req.control_type.clone(),
            control_strength: req.control_image.as_ref().and_then(|_| req.control_strength),
            vae_tiling: req.vae_tiling,
            circular_mode: {
                let m = crate::engine::normalize_circular_mode(&req.circular_mode);
                if m == "none" { None } else { Some(m.to_string()) }
            },
        };

        match save_png_and_meta(
            &cfg.output_dir,
            &cfg.filename_template,
            &out_bytes.into_inner(),
            Some(meta),
            &idx.to_string(),
        ) {
            Ok(item) => saved.push(item),
            Err(e) => item_errors.push(format!("Image {idx}: failed to save: {e}")),
        }
    }

    if saved.is_empty() && !item_errors.is_empty() {
        return Err(item_errors.join("; "));
    }
    if !item_errors.is_empty() {
        on_progress(ProgressUpdate {
            stage: format!(
                "Completed with warnings: {}",
                item_errors.join("; ")
            ),
            step: 0,
            total_steps: 0,
            preview_b64: None,
        });
    }
    Ok((saved, item_errors))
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
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    };
    use std::time::Duration;
    use tokio::net::TcpListener;

    async fn start_server<F>(handler: F) -> (String, tokio::task::JoinHandle<()>)
    where
        F: Fn(Request<Incoming>) -> Response<Full<bytes::Bytes>> + Send + Sync + 'static,
    {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("bind mock server");
        let address = listener.local_addr().expect("mock server address");
        let handler = Arc::new(handler);
        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let handler = Arc::clone(&handler);
                tokio::spawn(async move {
                    let service = service_fn(move |request| {
                        let handler = Arc::clone(&handler);
                        async move { Ok::<_, Infallible>(handler(request)) }
                    });
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
            }
        });
        (format!("http://{address}"), task)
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
                5 => json!({"status":"generating", "progress":{"step":2, "steps":5},
                            "preview":{"b64_json":"preview"}}),
                _ => json!({"status":"completed", "result":{"images":["done"]}}),
            };
            Response::new(Full::new(bytes::Bytes::from(body.to_string())))
        })
        .await;
        let client = reqwest::Client::new();
        let progress = std::sync::Mutex::new(Vec::new());
        let wait = |id| {
            wait_for_generation_job(
                &client,
                &base_url,
                id,
                4,
                Duration::from_secs(3),
                Duration::ZERO,
                |update| progress.lock().unwrap().push(update),
            )
        };
        assert!(wait("a").await.unwrap_err().contains("no status"));
        assert!(wait("b").await.unwrap_err().contains("unknown"));
        assert_eq!(wait("c").await.unwrap_err(), "engine stopped");
        assert_eq!(wait("d").await.unwrap_err(), "Job cancelled");
        assert_eq!(wait("e").await.unwrap()["result"]["images"][0], "done");
        server.abort();
        let updates = progress.into_inner().unwrap();
        assert_eq!(updates.len(), 2);
        assert_eq!(updates[0].stage, "queued");
        assert_eq!(updates[0].total_steps, 4);
        assert_eq!((updates[1].step, updates[1].total_steps), (2, 5));
        assert_eq!(updates[1].preview_b64.as_deref(), Some("preview"));
    }

    #[tokio::test]
    async fn generation_stops_when_the_job_disappears() {
        let (base_url, server) = start_server(|request| {
            if request.method() == hyper::Method::POST {
                assert_eq!(request.uri().path(), "/sdcpp/v1/img_gen");
                return Response::new(Full::new(bytes::Bytes::from(r#"{"id":"job-2"}"#)));
            }
            assert_eq!(request.uri().path(), "/sdcpp/v1/jobs/job-2");
            Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Full::new(bytes::Bytes::from(
                    json!({"error": "job not found"}).to_string(),
                )))
                .expect("mock response")
        })
        .await;
        let request = serde_json::from_value(json!({
            "prompt": "clouds", "negativePrompt": "", "recipe": "sdxl", "modelLabel": "demo",
            "modelSlots": {}, "width": 512, "height": 512, "steps": 4, "cfgScale": 7.0,
            "samplingMethod": "euler", "scheduler": "default", "clipSkip": 1, "seed": 1,
            "batchCount": 1, "loras": [], "strength": 0.7, "preview": "none"
        }))
        .unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(3),
            super::run_full_generation_sync(
                &super::AppConfig::default_config(),
                &base_url,
                &reqwest::Client::new(),
                request,
                |_| {},
            ),
        )
        .await
        .expect("still polling a missing job");
        server.abort();
        let error = result.unwrap_err();
        assert!(error.contains("HTTP 404") && error.contains("job not found"));
    }

    #[tokio::test]
    async fn poll_failure_preserves_plain_text_body() {
        let (base_url, server) = start_server(|_| {
            Response::builder()
                .status(StatusCode::BAD_GATEWAY)
                .body(Full::new(bytes::Bytes::from("engine exploded")))
                .expect("mock response")
        })
        .await;
        let error = wait_for_generation_job(
            &reqwest::Client::new(),
            &base_url,
            "job-4",
            4,
            Duration::from_secs(3),
            Duration::ZERO,
            |_| {},
        )
        .await
        .unwrap_err();
        server.abort();
        assert!(error.contains("HTTP 502") && error.contains("engine exploded"));
    }

    #[tokio::test]
    async fn timeout_requests_job_cancellation() {
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancelled_for_server = Arc::clone(&cancelled);
        let (base_url, server) = start_server(move |request| {
            if request.uri().path() == "/sdcpp/v1/jobs/job-3/cancel" {
                assert_eq!(request.method(), hyper::Method::POST);
                assert!(!cancelled_for_server.swap(true, Ordering::SeqCst));
                Response::builder()
                    .status(StatusCode::SERVICE_UNAVAILABLE)
                    .body(Full::new(bytes::Bytes::new()))
                    .unwrap()
            } else {
                Response::new(Full::new(bytes::Bytes::from(
                    json!({"status": "running"}).to_string(),
                )))
            }
        })
        .await;
        let result = wait_for_generation_job(
            &reqwest::Client::new(),
            &base_url,
            "job-3",
            4,
            Duration::from_millis(100),
            Duration::from_millis(5),
            |_| {},
        )
        .await;
        let error = result.unwrap_err();
        assert!(error.contains("timed out") && error.contains("cancellation failed"));
        assert!(cancelled.load(Ordering::SeqCst));
        server.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::{
        canonical_model_name, save_png_and_meta, select_flux2_llm, strip_layer_comments,
        strip_prompt_comments, PromptLayer,
    };
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    fn test_output_dir(name: &str) -> std::path::PathBuf {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "sngtoo_pipeline_{name}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn save_png_and_meta_appends_suffix_when_template_has_no_seq() {
        let dir = test_output_dir("no_seq");
        let output_dir = dir.to_string_lossy().to_string();

        let first = save_png_and_meta(&output_dir, "{seed}", b"one", None, "0")
            .expect("first save should succeed");
        let second = save_png_and_meta(&output_dir, "{seed}", b"two", None, "0")
            .expect("second save should succeed");
        let third = save_png_and_meta(&output_dir, "{seed}", b"three", None, "0")
            .expect("third save should succeed");

        assert_eq!(first.file_name, "0.png");
        assert_eq!(second.file_name, "0_1.png");
        assert_eq!(third.file_name, "0_2.png");
        assert_eq!(std::fs::read(dir.join("0.png")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("0_1.png")).unwrap(), b"two");
        assert_eq!(std::fs::read(dir.join("0_2.png")).unwrap(), b"three");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_png_and_meta_still_expands_seq_tokens() {
        let dir = test_output_dir("with_seq");
        let output_dir = dir.to_string_lossy().to_string();

        let first = save_png_and_meta(&output_dir, "{seed}_{seq:5d}", b"one", None, "0")
            .expect("first save should succeed");
        let second = save_png_and_meta(&output_dir, "{seed}_{seq:5d}", b"two", None, "0")
            .expect("second save should succeed");

        assert_eq!(first.file_name, "0_00001.png");
        assert_eq!(second.file_name, "0_00002.png");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_png_and_meta_continues_non_leading_seq_from_existing_files() {
        let dir = test_output_dir("non_leading_seq");
        let output_dir = dir.to_string_lossy().to_string();
        std::fs::write(dir.join("0_00001.png"), b"old").unwrap();
        std::fs::write(dir.join("0_00005.png"), b"old").unwrap();
        std::fs::write(dir.join("猫猫.png"), b"other").unwrap();

        let next = save_png_and_meta(&output_dir, "{seed}_{seq:5d}", b"new", None, "0")
            .expect("save should succeed");

        assert_eq!(next.file_name, "0_00006.png");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_png_and_meta_sequence_continues_across_seeds_and_suffixes() {
        let dir = test_output_dir("seq_across_seeds");
        let output_dir = dir.to_string_lossy().to_string();
        // Files saved with other seeds (and a batch suffix variant) must
        // count toward the sequence; previously each new seed restarted
        // at 00001 because the seed was matched as a literal.
        std::fs::write(dir.join("00001_11111111.png"), b"old").unwrap();
        std::fs::write(dir.join("00007_22222222.png"), b"old").unwrap();
        std::fs::write(dir.join("00003_33333333_1.png"), b"old").unwrap();
        std::fs::write(dir.join("unrelated.png"), b"other").unwrap();

        let next = save_png_and_meta(&output_dir, "{seq:5d}_{seed}", b"new", None, "0")
            .expect("save should succeed");
        assert_eq!(next.file_name, "00008_0.png");

        let suffixed = save_png_and_meta(&output_dir, "{seq:5d}_{seed}", b"new2", None, "1")
            .expect("suffixed save should succeed");
        assert_eq!(suffixed.file_name, "00009_0_1.png");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_png_and_meta_sequence_counts_suffixed_files_for_seq_ending_template() {
        let dir = test_output_dir("seq_suffixed");
        let output_dir = dir.to_string_lossy().to_string();
        // Template ends with the seq token, but saved files carry the
        // appended batch suffix; those must still advance the sequence.
        std::fs::write(dir.join("0_00005_1.png"), b"old").unwrap();
        std::fs::write(dir.join("0_00002.png"), b"old").unwrap();

        let next = save_png_and_meta(&output_dir, "{seed}_{seq:5d}", b"new", None, "1")
            .expect("save should succeed");
        assert_eq!(next.file_name, "0_00006_1.png");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_png_and_meta_seq_token_in_dir_part_does_not_break_save() {
        let dir = test_output_dir("seq_in_dir");
        let output_dir = dir.to_string_lossy().to_string();

        // A ':' restored into a directory segment would fail create_dir_all
        // on Windows; only the filename segment may keep the seq colon.
        let item = save_png_and_meta(&output_dir, "{seq:5d}/{seed}", b"new", None, "0")
            .expect("save should succeed");
        assert_eq!(item.file_name, "0.png");
        assert!(dir.join("{seq_5d}").join("0.png").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_png_and_meta_sequence_with_consecutive_wildcard_tokens() {
        let dir = test_output_dir("seq_consecutive_wildcards");
        let output_dir = dir.to_string_lossy().to_string();
        std::fs::write(dir.join("20260101120000_00009.png"), b"old").unwrap();

        let next = save_png_and_meta(&output_dir, "{date}{time}_{seq:5d}", b"new", None, "0")
            .expect("save should succeed");
        assert!(
            next.file_name.ends_with("_00010.png"),
            "unexpected file_name: {}",
            next.file_name
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn strips_line_hash_and_block_comments() {
        let input = "\
// character
1girl, solo, // main subject
# outfit note
white shirt, /* red dress, */ purple hair,
/* multi-line
   experiment */
(ears up:1.1)";
        assert_eq!(
            strip_prompt_comments(input),
            "1girl, solo,\nwhite shirt,  purple hair,\n(ears up:1.1)"
        );
    }

    #[test]
    fn preserves_weights_and_midline_hash() {
        assert_eq!(
            strip_prompt_comments("1girl, color #ff00aa, (detail:1.2)"),
            "1girl, color #ff00aa, (detail:1.2)"
        );
    }

    #[test]
    fn handles_all_comments_and_unclosed_block() {
        assert_eq!(strip_prompt_comments("// only comment\n# another"), "");
        assert_eq!(strip_prompt_comments("1girl /* unclosed"), "1girl");
    }

    #[test]
    fn selects_flux2_klein_encoder_by_size() {
        let dev = Some("mistral".to_string());
        let klein_4b = Some("qwen_3_4b".to_string());
        let klein_9b = Some("qwen_3_8b".to_string());
        assert_eq!(
            select_flux2_llm("flux-2-klein-4b", &dev, &klein_4b, &klein_9b).map(String::as_str),
            Some("qwen_3_4b")
        );
        assert_eq!(
            select_flux2_llm("flux-2-klein-9b", &dev, &klein_4b, &klein_9b).map(String::as_str),
            Some("qwen_3_8b")
        );
        assert_eq!(
            select_flux2_llm("flux-2-dev", &dev, &klein_4b, &klein_9b).map(String::as_str),
            Some("mistral")
        );
    }

    #[test]
    fn canonicalizes_official_comfy_encoder_names() {
        assert_eq!(
            canonical_model_name("qwen_2.5_vl_7b_fp8_scaled.safetensors"),
            "qwen25vl7bfp8scaledsafetensors"
        );
        assert!(canonical_model_name("qwen_3_4b.safetensors")
            .contains(&canonical_model_name("qwen_3_4b")));
        assert!(canonical_model_name("qwen_3_8b_fp8mixed.safetensors")
            .contains(&canonical_model_name("qwen_3_8b")));
    }

    #[test]
    fn ignores_block_openers_inside_line_comments() {
        assert_eq!(
            strip_prompt_comments("// note: /* opens a block\n1girl, solo"),
            "1girl, solo"
        );
        assert_eq!(
            strip_prompt_comments("# see /*\n1girl, solo"),
            "1girl, solo"
        );
        assert_eq!(
            strip_prompt_comments("1girl // /* x\nsolo"),
            "1girl\nsolo"
        );
    }

    #[test]
    fn strip_layer_comments_removes_comments_from_layer_contents() {
        let mut layers = vec![
            PromptLayer {
                id: "a".into(),
                name: "L1".into(),
                content: "// secret note\n1girl".into(),
                enabled: true,
                collapsed: true,
                textarea_height: None,
            },
            PromptLayer {
                id: "b".into(),
                name: "L2".into(),
                content: "solo /* note */".into(),
                enabled: true,
                collapsed: true,
                textarea_height: None,
            },
        ];
        strip_layer_comments(&mut layers);
        assert_eq!(layers[0].content, "1girl");
        assert_eq!(layers[1].content, "solo");
    }
}
