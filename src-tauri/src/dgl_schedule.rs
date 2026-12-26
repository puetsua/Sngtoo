//! True in-trajectory prompt scheduling via sd-server's DGL engine.
//!
//! `/sdcpp/v1/img_gen` only accepts a single static prompt per pass, but the same
//! `sd-server` process exposes `/sdcpp/v1/dgl/jobs` and the built-in
//! `switch_predictor(before, after, after_steps)` node. We compile multi-stage
//! prompts into pre-encoded conditioning branches switched inside ONE `sample()`
//! trajectory (same sigmas, same RNG, no VAE round-trip).

use crate::config::AppConfig;
use crate::pipeline::{
    build_img_gen_payload, collect_model_file_map, job_error, resolve_model_file_path, submit_img_gen,
    GenerateRequest,
};
use crate::prompt_schedule::{expand_prompt_stages, localize_stages, LocalStage, PromptStage};
use base64::Engine as _;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

fn dstr(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

fn fnumber(v: f32) -> String {
    serde_json::to_string(&v).unwrap_or_else(|_| "0.0".into())
}

fn strip_data_url_b64(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let b64 = if trimmed.starts_with("data:") {
        trimmed
            .split_once(',')
            .map(|(_, rest)| rest)
            .ok_or_else(|| "Invalid image data URL in request".to_string())?
    } else {
        trimmed
    };
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid base64 image data: {e}"))?;
    Ok(b64.to_string())
}

pub(crate) fn resolve_slot_file(
    raw: &str,
    files: &[Value],
    model_dirs: &[String],
    by_filename: &HashMap<String, PathBuf>,
) -> Option<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let direct = PathBuf::from(raw);
    if direct.is_file() {
        return Some(direct);
    }
    if let Some(entry) = files.iter().find(|f| {
        f.get("id").and_then(Value::as_str) == Some(raw)
            || f.get("relative_path").and_then(Value::as_str) == Some(raw)
            || f.get("path").and_then(Value::as_str) == Some(raw)
    }) {
        if let Some(p) = resolve_model_file_path(entry, model_dirs, by_filename) {
            return Some(p);
        }
    }
    let stripped = raw.split_once('/').map(|(_, r)| r).unwrap_or(raw);
    for rel in [raw, stripped] {
        for dir in model_dirs {
            let cand = Path::new(dir).join(rel);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).to_lowercase();
    by_filename.get(&base).cloned()
}

struct ArchSpec {
    family: String,
    model_loader: &'static str,
    is_unet: bool,
    sdxl_zero: bool,
    is_inpaint: bool,
}

fn arch_spec_for_recipe(recipe: &str) -> Result<ArchSpec, String> {
    let r = recipe.to_ascii_lowercase();
    let is_inpaint = r.contains("inpaint");
    let spec = if r.starts_with("sdxl") {
        ArchSpec {
            family: if is_inpaint { "sdxl_inpaint" } else { "sdxl" }.into(),
            model_loader: "load_unet",
            is_unet: true,
            sdxl_zero: true,
            is_inpaint,
        }
    } else if r.starts_with("sd1") || r.starts_with("sd-1") {
        ArchSpec {
            family: if is_inpaint { "sd1_inpaint" } else { "sd1" }.into(),
            model_loader: "load_unet",
            is_unet: true,
            sdxl_zero: false,
            is_inpaint,
        }
    } else if r.starts_with("anima") {
        ArchSpec { family: "anima".into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else if r.starts_with("qwen") {
        let fam = if r.contains("2.1") || r.contains("image-21") { "qwen_image_2_1" } else { "qwen_image" };
        ArchSpec { family: fam.into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else if r.starts_with("flux2") {
        let fam = if r.contains("klein") { "flux2_klein" } else { "flux2" };
        ArchSpec { family: fam.into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else if r.starts_with("flux") {
        if r == "flux1-fill" {
            return Err("Prompt scheduling is not supported on Flux Fill inpaint yet.".into());
        }
        ArchSpec { family: "flux".into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else if r.starts_with("sd3") {
        ArchSpec { family: "sd3".into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else if r.starts_with("chroma") {
        let fam = if r.contains("radiance") { "chroma_radiance" } else { "chroma" };
        ArchSpec { family: fam.into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else if r.starts_with("z-image") || r.starts_with("zimage") {
        ArchSpec { family: "z_image".into(), model_loader: "load_dit", is_unet: false, sdxl_zero: false, is_inpaint: false }
    } else {
        return Err(format!("Prompt scheduling is not supported for model recipe '{recipe}' yet."));
    };
    Ok(spec)
}

fn switch_chain(var_prefix: &str, count: usize, stages: &[LocalStage]) -> String {
    if count <= 1 {
        return format!("{var_prefix}0");
    }
    let mut expr = format!("{var_prefix}{}", count - 1);
    for k in (0..count.saturating_sub(1)).rev() {
        expr = format!("switch_predictor({var_prefix}{k}, {expr}, after_steps = {})", stages[k].after_steps);
    }
    expr
}

#[derive(Clone)]
enum HiresUpscaler {
    Latent { mode: &'static str, antialias: bool },
    Pixels { mode: &'static str, model_path: Option<PathBuf> },
}

struct HiresPlan {
    target_w: u32,
    target_h: u32,
    steps: u32,
    scheduler_steps: u32,
    vae_scale: u32,
    upscale_tile_size: u32,
    upscaler: HiresUpscaler,
}

fn vae_geometry(spec: &ArchSpec) -> (u32, u32) {
    // (VAE spatial scale, diffusion_down_factor) matching sd-server's model definitions.
    match spec.family.as_str() {
        "sdxl" | "sdxl_inpaint" | "sd1" | "sd1_inpaint" => (8, 8),
        "qwen_image_2_1" => (16, 2),
        "qwen_image" | "flux" | "sd3" | "z_image" | "chroma" | "anima" => (8, 1),
        "flux2" | "flux2_klein" => (16, 1),
        "chroma_radiance" => (1, 1),
        _ => (8, 1),
    }
}

fn align_image_dimension(size: i64, multiple: i64) -> i64 {
    let remainder = size % multiple;
    let rounded = size - remainder;
    if remainder >= multiple - remainder {
        rounded + multiple
    } else {
        rounded.max(multiple)
    }
}

fn is_upscaler_model_file(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "gguf" | "pt" | "pth" | "safetensors"))
}

fn find_upscaler_model_path(cfg: &AppConfig, name: &str) -> Option<PathBuf> {
    std::fs::read_dir(&cfg.upscaler_dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.is_file()
                && is_upscaler_model_file(p)
                && [p.file_name(), p.file_stem()]
                    .into_iter()
                    .flatten()
                    .filter_map(|s| s.to_str())
                    .any(|s| s.eq_ignore_ascii_case(name))
        })
}

// Mirrors sd-server's prepare_hires_program for the image recipes routed through DGL:
// target dimensions align to the VAE spatial scale, and the second pass keeps the last
// `steps + 1` sigmas of a `floor(steps / denoising_strength)` scheduler.
fn plan_hires(cfg: &AppConfig, req: &GenerateRequest, spec: &ArchSpec) -> Result<Option<HiresPlan>, String> {
    let Some(h) = req
        .hires
        .as_ref()
        .filter(|h| h.enabled && !h.upscaler.trim().is_empty() && !h.upscaler.trim().eq_ignore_ascii_case("none"))
    else {
        return Ok(None);
    };
    let name = h.upscaler.trim();
    let upscaler = match name.to_ascii_lowercase().as_str() {
        "latent" => HiresUpscaler::Latent { mode: "bilinear", antialias: false },
        "latent (nearest)" => HiresUpscaler::Latent { mode: "nearest", antialias: false },
        "latent (nearest-exact)" => HiresUpscaler::Latent { mode: "nearest_exact", antialias: false },
        "latent (antialiased)" => HiresUpscaler::Latent { mode: "bilinear", antialias: true },
        "latent (bicubic)" => HiresUpscaler::Latent { mode: "bicubic", antialias: false },
        "latent (bicubic antialiased)" => HiresUpscaler::Latent { mode: "bicubic", antialias: true },
        "lanczos" => HiresUpscaler::Pixels { mode: "lanczos", model_path: None },
        "nearest" => HiresUpscaler::Pixels { mode: "nearest", model_path: None },
        _ => {
            let model_path = find_upscaler_model_path(cfg, name).ok_or_else(|| {
                format!("Unknown hires upscaler '{name}' for prompt scheduling. Pick a built-in upscaler or place the model in the upscalers folder.")
            })?;
            HiresUpscaler::Pixels { mode: "nearest", model_path: Some(model_path) }
        }
    };
    let scale = if h.scale.is_finite() { h.scale.clamp(1.1, 4.0) } else { 1.5 };
    let (vae_scale, down_factor) = vae_geometry(spec);
    let multiple = (vae_scale * down_factor) as i64;
    let base_w = align_image_dimension(req.width as i64, multiple);
    let base_h = align_image_dimension(req.height as i64, multiple);
    let target_w = align_image_dimension((base_w as f64 * scale as f64).round() as i64, multiple);
    let target_h = align_image_dimension((base_h as f64 * scale as f64).round() as i64, multiple);
    if target_w < 1 || target_h < 1 || target_w > 16384 || target_h > 16384 {
        return Err("Hires target dimensions for prompt scheduling must be in 1..16384.".into());
    }
    let steps = h.steps.clamp(1, 100);
    let denoise = if h.denoising_strength.is_finite() { h.denoising_strength.clamp(0.1, 0.95) } else { 0.45 };
    let raw_scheduler_steps = steps as f64 / denoise as f64;
    if raw_scheduler_steps > 10000.0 {
        return Err("Hires steps / denoising strength is too large for prompt scheduling.".into());
    }
    let mut scheduler_steps = (raw_scheduler_steps as u32).clamp(1, 10000);
    if denoise < 1.0 && scheduler_steps == steps {
        scheduler_steps += 1;
    }
    Ok(Some(HiresPlan {
        target_w: target_w as u32,
        target_h: target_h as u32,
        steps,
        scheduler_steps,
        vae_scale,
        upscale_tile_size: h.upscale_tile_size.clamp(64, 512),
        upscaler,
    }))
}

#[derive(Debug)]
pub struct ScheduledDgl {
    pub source: String,
    pub inputs: Map<String, Value>,
    pub preview_mode: String,
}

#[derive(Debug)]
pub enum ScheduledBuild {
    Dgl(ScheduledDgl),
    /// All executed steps collapse to one static prompt (e.g. img2img strength cuts
    /// off the pre-switch steps); use the normal `/img_gen` endpoint with this text.
    Static { prompt: String, negative_prompt: String },
}

pub fn build_scheduled_dgl(
    cfg: &AppConfig,
    req: &GenerateRequest,
    actual_seed: i64,
    files: &[Value],
) -> Result<ScheduledBuild, String> {
    let spec = arch_spec_for_recipe(&req.recipe)?;
    if !req.ref_images.is_empty() {
        return Err("Prompt scheduling with reference images is not supported yet; remove reference images or clear prompt scheduling.".into());
    }
    if (req.recipe.eq_ignore_ascii_case("flux1-canny") || req.recipe.eq_ignore_ascii_case("flux1-depth"))
        && req.control_image.as_deref().is_some_and(|s| !s.trim().is_empty())
    {
        return Err("Prompt scheduling with native Flux Control is not supported yet; use an external ControlNet model or clear prompt scheduling.".into());
    }
    if req.mask_image.as_deref().is_some_and(|s| !s.trim().is_empty()) && req.init_image.as_deref().is_none_or(|s| s.trim().is_empty()) {
        return Err("mask_image requires init_image".into());
    }

    let by_filename = collect_model_file_map(&cfg.model_dirs);
    let resolve_slot = |key: &str| -> Option<PathBuf> {
        req.model_slots.get(key).and_then(|v| resolve_slot_file(v, files, &cfg.model_dirs, &by_filename))
    };
    let primary = resolve_slot("model").or_else(|| resolve_slot("diffusion_model")).ok_or_else(|| {
        "Could not resolve the selected model file on disk for prompt scheduling. Check model directories in Settings.".to_string()
    })?;
    let text_path = resolve_slot("llm")
        .or_else(|| resolve_slot("model"))
        .or_else(|| resolve_slot("clip_l"))
        .or_else(|| resolve_slot("t5xxl"))
        .or_else(|| resolve_slot("clip_g"))
        .ok_or_else(|| "Could not resolve a text encoder for prompt scheduling.".to_string())?;
    let has_separate_vae = resolve_slot("vae").is_some();
    let vae_path = resolve_slot("vae").unwrap_or_else(|| primary.clone());

    let mut te_extra_args = String::new();
    if let Some(p) = resolve_slot("clip_l") { te_extra_args.push_str(&format!(", clip_l_path = {}", dstr(&p.to_string_lossy()))); }
    if let Some(p) = resolve_slot("t5xxl") { te_extra_args.push_str(&format!(", t5_path = {}", dstr(&p.to_string_lossy()))); }
    if let Some(p) = resolve_slot("clip_g") { te_extra_args.push_str(&format!(", clip_g_path = {}", dstr(&p.to_string_lossy()))); }

    let has_init = req.init_image.as_deref().is_some_and(|s| !s.trim().is_empty());
    let has_mask = req.mask_image.as_deref().is_some_and(|s| !s.trim().is_empty());
    let mask_stage = has_mask || spec.is_inpaint;
    let has_control = req.control_image.as_deref().is_some_and(|s| !s.trim().is_empty());
    let control_path = if has_control {
        Some(resolve_slot("control_net").ok_or_else(|| {
            "Control image is set but no ControlNet model could be resolved for prompt scheduling.".to_string()
        })?)
    } else {
        None
    };
    let is_z_control = spec.family == "z_image";
    let requested_preview = req.preview.trim();
    let tae_path = if requested_preview == "tae" { resolve_slot("tae") } else { None };
    if requested_preview == "tae" && tae_path.is_none() {
        eprintln!("Warning: TAESD preview requested for prompt scheduling, but no TAESD slot resolved; falling back to proj.");
    }
    let effective_preview = match requested_preview {
        "none" => "none",
        "vae" => "vae",
        "tae" if tae_path.is_some() => "tae",
        _ => "proj",
    };

    let circular = crate::engine::normalize_circular_mode(&req.circular_mode);
    let circular_x = circular == "both" || circular == "x";
    let circular_y = circular == "both" || circular == "y";

    let mut inputs = Map::new();
    let mut main_params: Vec<String> = Vec::new();
    let mut byte_input = |param: &str, raw: &str| -> Result<(), String> {
        let b64 = strip_data_url_b64(raw)?;
        main_params.push(param.to_string());
        inputs.insert(param.to_string(), json!({ "type": "bytes", "value": b64 }));
        Ok(())
    };
    if let Some(init) = req.init_image.as_deref().filter(|s| !s.trim().is_empty()) {
        byte_input("input_image", init)?;
    }
    if has_mask {
        byte_input("input_mask", req.mask_image.as_deref().unwrap_or_default())?;
    }
    if let Some(ctrl) = req.control_image.as_deref().filter(|s| !s.trim().is_empty()) {
        byte_input("input_control", ctrl)?;
    }

    // Localize schedule stages onto the executed logical steps of sample().
    let steps_total = req.steps.clamp(1, 150);
    let strength_lit = fnumber(req.strength.clamp(0.0, 1.0));
    let (local_steps, offset) = if has_init {
        // Parse the exact same shortest-decimal literal DGL parses as f64 (e.g. "0.7"
        // -> 0.7f64, not 0.7f32 as f64 = 0.699999988...) so floor(steps * strength)
        // matches the DGL slice_sigmas_by_strength boundary bit-for-bit.
        let strength_dgl: f64 = strength_lit.parse().unwrap_or(1.0);
        // Upstream slice_sigmas_by_strength slices `sigmas[steps - retained:]` where
        // `retained = min(floor(steps*strength) + 1, steps)` is the number of local steps
        // (the returned sigma tensor has `retained + 1` entries, hence `retained` intervals).
        let retained_steps = ((steps_total as f64 * strength_dgl).floor() as u32).saturating_add(1).min(steps_total).max(1);
        (retained_steps, steps_total.saturating_sub(retained_steps))
    } else {
        (steps_total, 0)
    };

    let pos_expanded = crate::prompt_schedule::expand_wildcards(&req.prompt, actual_seed);
    let neg_expanded = crate::prompt_schedule::expand_wildcards(&req.negative_prompt, actual_seed);
    let pos_full: Vec<PromptStage> = expand_prompt_stages(&pos_expanded, steps_total);
    let neg_full: Vec<PromptStage> = expand_prompt_stages(&neg_expanded, steps_total);
    let pos_local = localize_stages(&pos_full, offset, local_steps);
    let neg_local = localize_stages(&neg_full, offset, local_steps);
    if pos_local.len() <= 1 && neg_local.len() <= 1 {
        return Ok(ScheduledBuild::Static {
            prompt: pos_local[0].prompt.clone(),
            negative_prompt: neg_local[0].prompt.clone(),
        });
    }
    let hires = plan_hires(cfg, req, &spec)?;

    let mut src = String::from("# version: 0.0.0\n\n");
    if spec.sdxl_zero {
        src.push_str(
            "fn sdxl_zero_text(cond) {\n\
             \x20   zeroed = zero_out(cond, fields = [\"crossattn\"])\n\
             \x20   pooled_zeros = tensor::zeros_like(cond.vector[:1280])\n\
             \x20   adm = tensor::replace_slice(cond.vector, pooled_zeros, axis = 0, start = 0)\n\
             \x20   return {crossattn = zeroed.crossattn, vector = adm}\n\
             }\n\n",
        );
    }
    // image::to_f32 produces F32 pixels in `[width, height, channels, 1]` layout.
    src.push_str(
        "fn fit_canvas(input, width, height, mode) {\n\
         \x20   shape = tensor::shape(input)\n\
         \x20   crop_width = math::min(shape[0], math::floor(shape[1] * width / height))\n\
         \x20   crop_height = math::min(shape[1], math::floor(shape[0] * height / width))\n\
         \x20   start = [math::floor((shape[0] - crop_width) / 2), math::floor((shape[1] - crop_height) / 2)]\n\
         \x20   cropped = tensor::crop(input, axes = [0, 1], start = start, size = [crop_width, crop_height])\n\
         \x20   return tensor::interpolate(cropped, size = [width, height], axes = [0, 1], mode = mode)\n\
         }\n\n\
         fn slice_sigmas_by_strength(sigmas, strength) {\n\
         \x20   steps = tensor::numel(sigmas) - 1\n\
         \x20   retained = math::min(math::floor(steps * strength) + 1, steps)\n\
         \x20   return sigmas[steps - retained:]\n\
         }\n\n",
    );

    let line = |s: &mut String, text: String| {
        s.push_str("    ");
        s.push_str(&text);
        s.push('\n');
    };

    src.push_str(&format!("fn main({}) {{\n", main_params.join(", ")));
    let fam_lit = dstr(&spec.family);
    line(&mut src, format!("base_model = {}({}, family = {fam_lit})", spec.model_loader, dstr(&primary.to_string_lossy())));
    line(&mut src, format!("base_text = load_text_encoder({}, family = {fam_lit}{te_extra_args})", dstr(&text_path.to_string_lossy())));
    let vae_conv = if spec.is_unet && spec.family.starts_with("sdxl") && !has_separate_vae { ", conv_scale = 0.03125" } else { "" };
    line(&mut src, format!("vae = load_vae({}, family = {fam_lit}{vae_conv})", dstr(&vae_path.to_string_lossy())));
    let mut preview_args: Vec<String> = Vec::new();
    match effective_preview {
        "tae" => {
            let tp = tae_path.as_ref().unwrap();
            let tae_family = spec.family.trim_end_matches("_inpaint");
            line(&mut src, format!("preview_tae = load_tae({}, family = {}, decode_only = true)", dstr(&tp.to_string_lossy()), dstr(tae_family)));
            preview_args.push("decoder = preview_tae".into());
        }
        "vae" => preview_args.push("decoder = vae".into()),
        _ => {}
    }
    let observer_opt = if effective_preview != "none" {
        if circular_x { preview_args.push("circular_x = true".into()); }
        if circular_y { preview_args.push("circular_y = true".into()); }
        line(&mut src, format!("preview_observer = preview({})", preview_args.join(", ")));
        ", observer = preview_observer"
    } else {
        ""
    };

    let mut owned_loras: Vec<(PathBuf, f32)> = Vec::new();
    for l in req.loras.iter().filter(|l| l.enabled && l.multiplier.is_finite() && l.multiplier.abs() > 0.001) {
        let resolved = crate::lora::resolve_lora_path(cfg, &l.path)
            .ok_or_else(|| format!("Could not resolve LoRA path '{}' for prompt scheduling.", l.path))?;
        owned_loras.push((resolved, l.multiplier.clamp(-3.0, 3.0)));
    }
    if !owned_loras.is_empty() {
        let paths = owned_loras.iter().map(|(p, _)| dstr(&p.to_string_lossy())).collect::<Vec<_>>().join(", ");
        let weights = owned_loras.iter().map(|(_, w)| fnumber(*w)).collect::<Vec<_>>().join(", ");
        line(&mut src, format!("lora_list = load_loras([{paths}])"));
        line(&mut src, format!("model = apply_loras(base_model, lora_list, weights = [{weights}], require_match = false)"));
        line(&mut src, format!("text = apply_loras(base_text, lora_list, weights = [{weights}], require_match = false)"));
    } else {
        line(&mut src, "model = base_model".into());
        line(&mut src, "text = base_text".into());
    }

    line(&mut src, format!("encode_rng = make_rng(\"cuda\", seed = {actual_seed})"));
    if has_init {
        line(&mut src, format!("source_pixels = fit_canvas(image::to_f32(image::decode(input_image), channels = 3), {}, {}, mode = \"nearest\")", req.width, req.height));
        let from_vae = if spec.is_unet { "vae_to_unet_latents" } else { "vae_to_dit_latents" };
        line(&mut src, format!("image_base = {from_vae}(vae, vae_encode(vae, source_pixels, rng = encode_rng))"));
    } else {
        line(&mut src, format!("image_base = tensor::zeros(latent_shape(vae, width = {}, height = {}))", req.width, req.height));
    }
    line(&mut src, "base = image_base".into());

    if has_control {
        let cp = control_path.as_ref().unwrap();
        let cn_family = spec.family.trim_end_matches("_inpaint");
        line(&mut src, format!("control_model = controlnet::load({}, family = {})", dstr(&cp.to_string_lossy()), dstr(cn_family)));
        line(&mut src, format!("control_pixels = fit_canvas(image::to_f32(image::decode(input_control), channels = 3), {}, {}, mode = \"nearest\")", req.width, req.height));
        if is_z_control {
            let from_vae = if spec.is_unet { "vae_to_unet_latents" } else { "vae_to_dit_latents" };
            line(&mut src, format!("control_encoded = {from_vae}(vae, vae_encode(vae, control_pixels, rng = encode_rng, posterior = \"mode\"))"));
            line(&mut src, "control_hint = tensor::pad(control_encoded, [0, 0, 0, 0, 0, 33 - tensor::shape(control_encoded)[2]])".into());
        } else {
            line(&mut src, "control_hint = control_pixels".into());
        }
    }
    if has_control {
        if let Some(hp) = hires.as_ref() {
            line(&mut src, format!("hires_control_pixels = fit_canvas(image::to_f32(image::decode(input_control), channels = 3), {}, {}, mode = \"nearest\")", hp.target_w, hp.target_h));
            if is_z_control {
                let from_vae = if spec.is_unet { "vae_to_unet_latents" } else { "vae_to_dit_latents" };
                line(&mut src, format!("hires_control_encoded = {from_vae}(vae, vae_encode(vae, hires_control_pixels, rng = encode_rng, posterior = \"mode\"))"));
                line(&mut src, "hires_control_hint = tensor::pad(hires_control_encoded, [0, 0, 0, 0, 0, 33 - tensor::shape(hires_control_encoded)[2]])".into());
            } else {
                line(&mut src, "hires_control_hint = hires_control_pixels".into());
            }
        }
    }

    if mask_stage {
        if has_mask {
            line(&mut src, "mask_gray = tensor::grayscale(image::to_f32(image::decode(input_mask)), axis = 2)".into());
            line(&mut src, format!("mask_resized = tensor::interpolate(mask_gray, size = [{}, {}], axes = [0, 1], mode = \"nearest_exact\")", req.width, req.height));
            line(&mut src, "mask_pixels = tensor::threshold(mask_resized, threshold = 0.5)".into());
        } else {
            line(&mut src, format!("mask_pixels = tensor::full([{}, {}, 1, 1], 1)", req.width, req.height));
        }
        line(&mut src, "base_shape = tensor::shape(base)".into());
        line(&mut src, format!("mask_scale = [math::floor({} / base_shape[0]), math::floor({} / base_shape[1])]", req.width, req.height));
        line(&mut src, "mask_latent = tensor::max_pool2d(mask_pixels, kernel = mask_scale, stride = mask_scale)".into());
        if spec.is_inpaint {
            if has_init {
                let from_vae = if spec.is_unet { "vae_to_unet_latents" } else { "vae_to_dit_latents" };
                line(&mut src, "masked_pixels = tensor::lerp(source_pixels, 0.5, mask_pixels)".into());
                line(&mut src, format!("masked_latent = {from_vae}(vae, vae_encode(vae, masked_pixels, rng = encode_rng))"));
            } else {
                line(&mut src, "masked_latent = tensor::zeros_like(base)".into());
            }
            line(&mut src, "inpaint_condition = tensor::concat([mask_latent, masked_latent], axis = 2)".into());
            line(&mut src, "denoise_mask = tensor::max_pool2d(mask_latent, kernel = [3, 3], padding_before = [1, 1], padding_after = [1, 1])".into());
        }
    }
    if spec.is_inpaint && mask_stage {
        if let Some(hp) = hires.as_ref() {
            let (lw, lh) = (hp.target_w / hp.vae_scale, hp.target_h / hp.vae_scale);
            line(&mut src, format!("hires_inpaint_condition = tensor::interpolate(inpaint_condition, size = [{lw}, {lh}])"));
        }
    }

    let predictor_opts = format!(
        "circular_x = {circular_x}, circular_y = {circular_y}, guidance = 3.5, prediction = \"auto\"{}",
        if spec.is_inpaint && mask_stage { ", concat = inpaint_condition" } else { "" }
    );
    let hires_predictor_opts = format!(
        "circular_x = {circular_x}, circular_y = {circular_y}, guidance = 3.5, prediction = \"auto\"{}",
        if spec.is_inpaint && mask_stage { ", concat = hires_inpaint_condition" } else { "" }
    );
    let control_strength = req.control_strength.unwrap_or(0.9).clamp(0.0, 2.0);
    let control_type = req.control_type.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "auto").unwrap_or("none");
    let apply_ctrl = |s: &mut String, var_name: &str, cond_var: &str| -> String {
        if has_control {
            let out = format!("{var_name}_ctrl");
            line(s, format!("{out} = controlnet::apply({cond_var}, control_model, control_hint, strength = {}, type = {})", fnumber(control_strength), dstr(control_type)));
            out
        } else {
            cond_var.to_string()
        }
    };

    // Positive stages
    for (i, st) in pos_local.iter().enumerate() {
        line(&mut src, format!("pos_text_{i} = encode_prompt(text, {}, width = {}, height = {}, clip_skip = {})", dstr(&st.prompt), req.width, req.height, req.clip_skip));
    }
    for i in 0..pos_local.len() {
        let cond = format!("pos_text_{i}");
        let used = apply_ctrl(&mut src, &format!("pos_{i}"), &cond);
        line(&mut src, format!("pos_{i} = predictor(model, {used}, {predictor_opts})"));
    }
    let pos_sel = switch_chain("pos_", pos_local.len(), &pos_local);

    // Negative stages
    for (i, st) in neg_local.iter().enumerate() {
        line(&mut src, format!("neg_text_{i} = encode_prompt(text, {}, width = {}, height = {}, clip_skip = {})", dstr(&st.prompt), req.width, req.height, req.clip_skip));
    }
    for (i, st) in neg_local.iter().enumerate() {
        let base_cond = format!("neg_text_{i}");
        let cond_ref = if spec.sdxl_zero && st.prompt.trim().is_empty() {
            line(&mut src, format!("neg_zero_{i} = sdxl_zero_text({base_cond})"));
            format!("neg_zero_{i}")
        } else {
            base_cond
        };
        let used = apply_ctrl(&mut src, &format!("neg_{i}"), &cond_ref);
        line(&mut src, format!("neg_{i} = predictor(model, {used}, {predictor_opts})"));
    }
    let neg_sel = switch_chain("neg_", neg_local.len(), &neg_local);

    let cfg_lit = fnumber(req.cfg_scale);
    line(&mut src, format!("guided = cfg({pos_sel}, {neg_sel}, scale = {cfg_lit})"));
    if let Some(hp) = hires.as_ref() {
        let last_pos_text = format!("pos_text_{}", pos_local.len() - 1);
        let last_neg_idx = neg_local.len() - 1;
        let last_neg_cond = if spec.sdxl_zero && neg_local[last_neg_idx].prompt.trim().is_empty() {
            format!("neg_zero_{last_neg_idx}")
        } else {
            format!("neg_text_{last_neg_idx}")
        };
        let pos_cond = if has_control {
            line(&mut src, format!("hires_controlled_pos = controlnet::apply({last_pos_text}, control_model, hires_control_hint, strength = {}, type = {})", fnumber(control_strength), dstr(control_type)));
            "hires_controlled_pos".to_string()
        } else {
            last_pos_text
        };
        let neg_cond = if has_control {
            line(&mut src, format!("hires_controlled_neg = controlnet::apply({last_neg_cond}, control_model, hires_control_hint, strength = {}, type = {})", fnumber(control_strength), dstr(control_type)));
            "hires_controlled_neg".to_string()
        } else {
            last_neg_cond
        };
        line(&mut src, format!("hires_pos = predictor(model, {pos_cond}, {hires_predictor_opts})"));
        line(&mut src, format!("hires_neg = predictor(model, {neg_cond}, {hires_predictor_opts})"));
        line(&mut src, format!("hires_guided = cfg(hires_pos, hires_neg, scale = {cfg_lit})"));
        if let HiresUpscaler::Pixels { model_path: Some(path), .. } = &hp.upscaler {
            line(&mut src, format!("hires_upscaler_model = load_upscaler({}, tile_size = {})", dstr(&path.to_string_lossy()), hp.upscale_tile_size));
        }
    }
    let sched_lit = dstr(&req.scheduler);
    line(&mut src, format!("full_sigmas = make_sigmas(guided, latent = base, steps = {}, scheduler = {sched_lit})", steps_total));
    if has_init {
        line(&mut src, format!("sigmas = slice_sigmas_by_strength(full_sigmas, {strength_lit})"));
    } else {
        line(&mut src, "sigmas = full_sigmas".into());
    }

    let method_lit = dstr(&req.sampling_method);
    let eta = match req.sampling_method.as_str() {
        "euler_a" | "dpm++2s_a" | "er_sde" | "euler_cfg_pp" | "euler_a_cfg_pp" | "dpm++2m_sde" | "dpm++2m_sde_bt" => 1.0,
        _ => 0.0,
    };
    let batch = req.batch_count.clamp(1, 8);
    let to_vae = if spec.is_unet { "unet_to_vae_latents" } else { "dit_to_vae_latents" };
    let from_vae = if spec.is_unet { "vae_to_unet_latents" } else { "vae_to_dit_latents" };
    for b in 0..batch {
        let p = format!("b{b}_");
        let seed = actual_seed.wrapping_add(b as i64);
        line(&mut src, format!("{p}rng = make_rng(\"cuda\", seed = {seed})"));
        line(&mut src, format!("{p}start = add_noise(guided, base, tensor::randn_like(base, rng = {p}rng), sigma = sigmas[0])"));
        let mask_opts = if spec.is_inpaint && mask_stage {
            ", base = base, denoise_mask = denoise_mask"
        } else if mask_stage {
            ", base = base, denoise_mask = mask_latent"
        } else {
            ""
        };
        line(&mut src, format!("{p}latent = sample({p}start, sigmas, predict = guided, method = {method_lit}, rng = {p}rng, eta = {}{mask_opts}{observer_opt})", fnumber(eta)));
        if let Some(hp) = hires.as_ref() {
            let hr = format!("{p}hires_rng");
            let hb = format!("{p}hires_base");
            line(&mut src, format!("{hr} = make_rng(\"cuda\", seed = {seed})"));
            match &hp.upscaler {
                HiresUpscaler::Latent { mode, antialias } => {
                    let (lw, lh) = (hp.target_w / hp.vae_scale, hp.target_h / hp.vae_scale);
                    line(&mut src, format!("{hb} = tensor::interpolate({p}latent, size = [{lw}, {lh}], mode = {}, antialias = {antialias})", dstr(mode)));
                }
                HiresUpscaler::Pixels { mode, model_path } => {
                    line(&mut src, format!("{p}hires_pixels = vae_decode(vae, {to_vae}(vae, {p}latent), dtype = \"f32\")"));
                    if model_path.is_some() {
                        line(&mut src, format!("{p}hires_upscaled = upscale(hires_upscaler_model, image::to_u8({p}hires_pixels))"));
                        line(&mut src, format!("{p}hires_resized = image::to_f32(tensor::interpolate({p}hires_upscaled, size = [{}, {}], axes = [1, 2], mode = {}), channels = 3)", hp.target_w, hp.target_h, dstr(mode)));
                    } else {
                        line(&mut src, format!("{p}hires_resized = tensor::interpolate({p}hires_pixels, size = [{}, {}], mode = {})", hp.target_w, hp.target_h, dstr(mode)));
                    }
                    line(&mut src, format!("{p}hires_encoded = vae_encode(vae, {p}hires_resized, rng = {hr})"));
                    line(&mut src, format!("{hb} = {from_vae}(vae, {p}hires_encoded)"));
                }
            }
            if mask_stage {
                let mask_var = if spec.is_inpaint { "denoise_mask" } else { "mask_latent" };
                line(&mut src, format!("{p}hires_mask = tensor::interpolate({mask_var}, size = tensor::shape({hb})[:2], mode = \"nearest_max\")"));
            }
            line(&mut src, format!("{p}hires_schedule = make_sigmas(hires_guided, latent = {hb}, steps = {}, scheduler = {sched_lit})", hp.scheduler_steps));
            line(&mut src, format!("{p}hires_sigmas = {p}hires_schedule[-({} + 1):]", hp.steps));
            line(&mut src, format!("{p}hires_start = add_noise(hires_guided, {hb}, tensor::randn_like({hb}, rng = {hr}), sigma = {p}hires_sigmas[0])"));
            let hires_mask_opts = if mask_stage {
                format!(", base = {hb}, denoise_mask = {p}hires_mask")
            } else {
                String::new()
            };
            line(&mut src, format!("{p}hires_latent = sample({p}hires_start, {p}hires_sigmas, predict = hires_guided, method = {method_lit}, rng = {hr}, eta = {}{hires_mask_opts}{observer_opt})", fnumber(eta)));
        }
        let final_latent = if hires.is_some() { format!("{p}hires_latent") } else { format!("{p}latent") };
        line(&mut src, format!("{p}image = vae_decode(vae, {to_vae}(vae, {final_latent}))"));
        line(&mut src, format!("{p}out = image::encode({p}image, format = \"png\")"));
    }
    if batch == 1 {
        src.push_str("    return b0_out\n}\n");
    } else {
        let fields = (0..batch).map(|i| format!("image_{i} = b{i}_out")).collect::<Vec<_>>().join(", ");
        src.push_str(&format!("    return {{{fields}}}\n}}\n"));
    }

    Ok(ScheduledBuild::Dgl(ScheduledDgl {
        source: src,
        inputs,
        preview_mode: effective_preview.to_string(),
    }))
}

/// Submit a generation request to the right engine endpoint:
/// - Non-scheduled (or single effective stage): ordinary `/sdcpp/v1/img_gen` with expanded text.
/// - Multi-stage schedule: `/sdcpp/v1/dgl/jobs` using `switch_predictor` in one trajectory.
pub async fn submit_generation_job(
    cfg: &AppConfig,
    base_url: &str,
    client: &reqwest::Client,
    req: &GenerateRequest,
    actual_seed: i64,
) -> Result<Value, String> {
    let mut remapped_req = req.clone();
    remapped_req.loras = crate::lora_remap::prepare_loras_for_target_async(cfg, &req.recipe, &req.model_slots, &req.loras).await?;
    let req = &remapped_req;
    let pos_expanded = crate::prompt_schedule::expand_wildcards(&req.prompt, actual_seed);
    let neg_expanded = crate::prompt_schedule::expand_wildcards(&req.negative_prompt, actual_seed);
    let pos_stages = expand_prompt_stages(&pos_expanded, req.steps);
    let neg_stages = expand_prompt_stages(&neg_expanded, req.steps);
    if pos_stages.len() <= 1 && neg_stages.len() <= 1 {
        let mut static_req = req.clone();
        static_req.prompt = pos_stages[0].prompt.clone();
        static_req.negative_prompt = neg_stages[0].prompt.clone();
        return submit_img_gen(client, base_url, &build_img_gen_payload(&static_req, actual_seed), 60).await;
    }

    let mf_resp = client
        .get(format!("{base_url}/sdcpp/v1/model-files"))
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("Failed to list model files for prompt scheduling: {e}"))?;
    let mf: Value = mf_resp.json().await.map_err(|e| format!("Invalid model-files response: {e}"))?;
    let files = mf.get("files").and_then(Value::as_array).cloned().unwrap_or_default();

    let built = match build_scheduled_dgl(cfg, req, actual_seed, &files)? {
        ScheduledBuild::Dgl(b) => b,
        ScheduledBuild::Static { prompt, negative_prompt } => {
            let mut static_req = req.clone();
            static_req.prompt = prompt;
            static_req.negative_prompt = negative_prompt;
            return submit_img_gen(client, base_url, &build_img_gen_payload(&static_req, actual_seed), 60).await;
        }
    };
    let body = json!({
        "source": built.source,
        "inputs": built.inputs,
        "preview": built.preview_mode,
        "preview_interval": 2,
    });
    let resp = client
        .post(format!("{base_url}/sdcpp/v1/dgl/jobs"))
        .timeout(Duration::from_secs(60))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request to sd-server DGL endpoint failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let payload: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));
    if !status.is_success() {
        return Err(format!(
            "Prompt scheduling job rejected by sd-server (HTTP {status}): {}",
            job_error(&payload).map(str::to_string).unwrap_or_else(|| payload.to_string())
        ));
    }
    Ok(payload)
}

/// Extract base64 PNG strings from either an `/img_gen` result or a DGL job result.
pub fn extract_job_image_b64s(payload: &Value) -> Vec<String> {
    if let Some(images) = payload.pointer("/result/images").and_then(Value::as_array) {
        if !images.is_empty() {
            return images.iter().filter_map(|v| v.get("b64_json").and_then(Value::as_str).map(str::to_string)).collect();
        }
    }
    let mut media: Vec<(u32, String)> = Vec::new();
    if let Some(items) = payload.pointer("/result/media").and_then(Value::as_array) {
        for (idx, m) in items.iter().enumerate() {
            let mime = m.get("mime_type").and_then(Value::as_str).unwrap_or("");
            if !mime.starts_with("image/") {
                continue;
            }
            let Some(b64) = m.get("b64_json").and_then(Value::as_str) else { continue };
            let name = m.get("name").and_then(Value::as_str).unwrap_or("");
            let key = name.rsplit('_').next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(idx as u32);
            media.push((key, b64.to_string()));
        }
    }
    media.sort_by_key(|(k, _)| *k);
    media.into_iter().map(|(_, b)| b).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dgl_source_builds_switch_chain_for_anima() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["diff.safetensors", "llm.safetensors", "vae.safetensors"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let s = |p: &str| dir.join(p).to_string_lossy().to_string();
        let files = vec![
            json!({"id": "diffusion_models/diff.safetensors", "path": s("diff.safetensors"), "category": "diffusion_models"}),
            json!({"id": "text_encoders/llm.safetensors", "path": s("llm.safetensors"), "category": "text_encoders"}),
            json!({"id": "vae/vae.safetensors", "path": s("vae.safetensors"), "category": "vae"}),
        ];
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "[red hair:blue hair:0.5] [glasses:12]",
            "negativePrompt": "bad, [fog::0.5]",
            "recipe": "anima", "modelLabel": "demo",
            "modelSlots": {
                "diffusion_model": "diffusion_models/diff.safetensors",
                "llm": "text_encoders/llm.safetensors",
                "vae": "vae/vae.safetensors"
            },
            "width": 512, "height": 512, "steps": 20, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
            "seed": 42, "batchCount": 2, "loras": [], "strength": 1.0, "preview": "none"
        })).unwrap();
        let cfg = AppConfig::default_config();
        let ScheduledBuild::Dgl(built) = build_scheduled_dgl(&cfg, &req, 1234, &files).unwrap() else {
            panic!("expected multi-stage DGL build");
        };
        assert!(built.source.contains("switch_predictor("), "{}", built.source);
        assert!(built.source.contains("after_steps = 10"));
        assert!(built.source.contains("pos_sel") || built.source.contains("cfg(switch_predictor("));
        assert!(built.source.contains("image_0 = b0_out, image_1 = b1_out"));
        assert_eq!(built.inputs.len(), 0);
        // Balanced braces/parens outside strings is a quick sanity check on emitted source.
        let (mut braces, mut parens) = (0i32, 0i32);
        for line in built.source.lines() {
            let code = line.split('"').enumerate().filter(|(i, _)| i % 2 == 0).map(|(_, s)| s).collect::<String>();
            for ch in code.chars() {
                match ch {
                    '{' => braces += 1,
                    '}' => braces -= 1,
                    '(' => parens += 1,
                    ')' => parens -= 1,
                    _ => {}
                }
            }
        }
        assert_eq!((braces, parens), (0, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn img2img_late_switch_uses_exact_retained_local_steps() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-i2i-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("diff.safetensors"), b"x").unwrap();
        let dp = dir.join("diff.safetensors").to_string_lossy().to_string();
        let llm_p = dir.join("llm.safetensors");
        std::fs::write(&llm_p, b"x").unwrap();
        let files2 = vec![
            json!({"id": "diffusion_models/diff.safetensors", "path": dp}),
            json!({"id": "llm.safetensors", "path": llm_p.to_string_lossy().to_string()}),
        ];
        // steps=10, strength=0.65 -> retained_steps = floor(6.5)+1 = 7 local steps,
        // offset = 10 - 7 = 3 -> global steps 4..10; boundary 9 maps to local after_steps = 6.
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "[red hair:blue hair:9]", "negativePrompt": "", "recipe": "anima", "modelLabel": "m",
            "modelSlots": {"diffusion_model": "diffusion_models/diff.safetensors", "llm": "llm.safetensors"},
            "width": 512, "height": 512, "steps": 10, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
            "seed": 1, "batchCount": 1, "loras": [], "initImage": "eA==",
            "strength": 0.65, "preview": "none"
        })).unwrap();

        let res = build_scheduled_dgl(&AppConfig::default_config(), &req, 1, &files2).unwrap();
        let ScheduledBuild::Dgl(b) = res else { panic!("expected DGL switch for boundary inside retained window"); };
        assert!(b.source.contains("switch_predictor(") && b.source.contains("after_steps = 6"), "{}", b.source);

        // Low strength (0.05 -> retained_steps = 1, offset = 9) maps local step 1 to global step 10,
        // which is after boundary 9 -> selects `b`. (Boundary 10 would still select `a`.)
        let mut req_low = req.clone();
        req_low.prompt = "[a:b:9]".into();
        req_low.strength = 0.05;
        let low = build_scheduled_dgl(&AppConfig::default_config(), &req_low, 1, &files2).unwrap();
        assert!(matches!(low, ScheduledBuild::Static { ref prompt, .. } if prompt == "b"),
            "global step 10 must select `b`: expected single static stage b");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn img2img_strength_decimal_matches_dgl_floor() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-str-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dp = dir.join("diff.safetensors").to_string_lossy().to_string();
        let lp = dir.join("llm.safetensors").to_string_lossy().to_string();
        std::fs::write(dir.join("diff.safetensors"), b"x").unwrap();
        std::fs::write(dir.join("llm.safetensors"), b"x").unwrap();
        let files = vec![
            json!({"id": "diffusion_models/diff.safetensors", "path": dp}),
            json!({"id": "llm.safetensors", "path": lp}),
        ];
        // steps=10, strength=0.7 -> DGL floor(10*0.7)=7 -> retained=8 local steps -> slice sigmas[2:]
        // (9 sigmas = 8 steps). First local step = global step 3 -> `a` for `[a:b:3]`, so only
        // local step 1 is `a` and local steps 2..8 are `b` (switch after_steps = 1).
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "[a:b:3]", "negativePrompt": "", "recipe": "anima", "modelLabel": "m",
            "modelSlots": {"diffusion_model": "diffusion_models/diff.safetensors", "llm": "llm.safetensors"},
            "width": 512, "height": 512, "steps": 10, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
            "seed": 1, "batchCount": 1, "loras": [], "initImage": "eA==",
            "strength": 0.7, "preview": "none"
        })).unwrap();
        let ScheduledBuild::Dgl(b) = build_scheduled_dgl(&AppConfig::default_config(), &req, 1, &files).unwrap() else {
            panic!("expected DGL switch at local step 1 vs 2");
        };
        assert!(b.source.contains("switch_predictor(pos_0, pos_1, after_steps = 1)"), "{}", b.source);
        assert!(!b.source.contains("pos_2 = predictor"), "expected exactly 2 local stages");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sdxl_vae_conv_scale_only_for_embedded_vae() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-vae-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["ckpt.safetensors", "vae.safetensors"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let s = |n: &str| dir.join(n).to_string_lossy().to_string();
        let files = vec![
            json!({"id": "checkpoints/ckpt.safetensors", "path": s("ckpt.safetensors")}),
            json!({"id": "vae/vae.safetensors", "path": s("vae.safetensors")}),
        ];
        let mut req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "[red:blue:0.5]", "negativePrompt": "", "recipe": "sdxl-checkpoint", "modelLabel": "m",
            "modelSlots": {"model": "checkpoints/ckpt.safetensors"},
            "width": 512, "height": 512, "steps": 10, "cfgScale": 5.5,
            "samplingMethod": "euler_a", "scheduler": "karras", "clipSkip": 2,
            "seed": 1, "batchCount": 1, "loras": [], "strength": 1.0, "preview": "none"
        })).unwrap();
        let ScheduledBuild::Dgl(embedded) = build_scheduled_dgl(&AppConfig::default_config(), &req, 1, &files).unwrap() else { panic!() };
        assert!(embedded.source.contains("conv_scale = 0.03125"));

        req.model_slots.insert("vae".into(), "vae/vae.safetensors".into());
        let ScheduledBuild::Dgl(separate) = build_scheduled_dgl(&AppConfig::default_config(), &req, 1, &files).unwrap() else { panic!() };
        assert!(!separate.source.contains("conv_scale = 0.03125"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mask_script_uses_f32_pixel_axes_and_mask_input() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-mask-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["diff.safetensors", "llm.safetensors", "vae.safetensors"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let s = |p: &str| dir.join(p).to_string_lossy().to_string();
        let files = vec![
            json!({"id": "diffusion_models/diff.safetensors", "path": s("diff.safetensors")}),
            json!({"id": "text_encoders/llm.safetensors", "path": s("llm.safetensors")}),
            json!({"id": "vae/vae.safetensors", "path": s("vae.safetensors")}),
        ];
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "[a:b:0.5]", "negativePrompt": "", "recipe": "anima", "modelLabel": "m",
            "modelSlots": {"diffusion_model": "diffusion_models/diff.safetensors", "llm": "text_encoders/llm.safetensors"},
            "width": 512, "height": 512, "steps": 12, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
            "seed": 1, "batchCount": 1, "loras": [], "initImage": "eA==", "maskImage": "eA==",
            "strength": 0.8, "preview": "none"
        })).unwrap();
        let ScheduledBuild::Dgl(b) = build_scheduled_dgl(&AppConfig::default_config(), &req, 1, &files).unwrap() else { panic!() };
        assert_eq!(b.inputs.len(), 2);
        assert!(b.source.contains("fn main(input_image, input_mask)"), "{}", b.source);
        assert!(b.source.contains("tensor::grayscale(image::to_f32(image::decode(input_mask)), axis = 2)"));
        assert!(b.source.contains("axes = [0, 1]"));
        assert!(b.source.contains("denoise_mask = mask_latent"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hires_uses_final_stage_prompt_and_builds_second_pass() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-hires-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["diff.safetensors", "llm.safetensors", "vae.safetensors"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let s = |p: &str| dir.join(p).to_string_lossy().to_string();
        let files = vec![
            json!({"id": "diffusion_models/diff.safetensors", "path": s("diff.safetensors"), "category": "diffusion_models"}),
            json!({"id": "text_encoders/llm.safetensors", "path": s("llm.safetensors"), "category": "text_encoders"}),
            json!({"id": "vae/vae.safetensors", "path": s("vae.safetensors"), "category": "vae"}),
        ];
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "1girl, [red hair:blue hair:0.5]",
            "negativePrompt": "lowres",
            "recipe": "anima", "modelLabel": "demo",
            "modelSlots": {
                "diffusion_model": "diffusion_models/diff.safetensors",
                "llm": "text_encoders/llm.safetensors",
                "vae": "vae/vae.safetensors"
            },
            "width": 512, "height": 512, "steps": 10, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
            "seed": 42, "batchCount": 1, "loras": [], "strength": 1.0, "preview": "none",
            "hires": {"enabled": true, "upscaler": "Latent", "scale": 1.5, "steps": 4, "denoisingStrength": 0.45, "upscaleTileSize": 128}
        })).unwrap();
        let ScheduledBuild::Dgl(built) = build_scheduled_dgl(&AppConfig::default_config(), &req, 1234, &files).unwrap() else {
            panic!("expected DGL build");
        };
        let src = &built.source;
        assert!(src.contains("hires_pos = predictor(model, pos_text_1, "), "{src}");
        assert!(src.contains("hires_neg = predictor(model, neg_text_0, "), "{src}");
        assert!(src.contains("hires_guided = cfg(hires_pos, hires_neg, scale = 4.5)"), "{src}");
        assert!(src.contains("b0_hires_base = tensor::interpolate(b0_latent, size = [96, 96], mode = \"bilinear\", antialias = false)"), "{src}");
        assert!(src.contains("b0_hires_schedule = make_sigmas(hires_guided, latent = b0_hires_base, steps = 8, scheduler = \"discrete\")"), "{src}");
        assert!(src.contains("b0_hires_sigmas = b0_hires_schedule[-(4 + 1):]"), "{src}");
        assert!(src.contains("b0_hires_latent = sample(b0_hires_start, b0_hires_sigmas, predict = hires_guided, method = \"euler\""), "{src}");
        assert!(src.contains("b0_image = vae_decode(vae, dit_to_vae_latents(vae, b0_hires_latent))"), "{src}");
        assert_eq!(built.inputs.len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hires_alignment_uses_diffusion_down_factor_and_pixel_path() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-hires-align-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ckpt.safetensors"), b"x").unwrap();
        let ckpt = dir.join("ckpt.safetensors").to_string_lossy().to_string();
        let files = vec![json!({"id": "checkpoints/ckpt.safetensors", "path": ckpt})];
        let mut req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "1girl, [red hair:blue hair:0.5]",
            "negativePrompt": "", "recipe": "sdxl-checkpoint", "modelLabel": "sdxl",
            "modelSlots": {"model": "checkpoints/ckpt.safetensors"},
            "width": 512, "height": 512, "steps": 10, "cfgScale": 5.5,
            "samplingMethod": "euler_a", "scheduler": "karras", "clipSkip": 2,
            "seed": 1, "batchCount": 1, "loras": [], "strength": 1.0, "preview": "none",
            "hires": {"enabled": true, "upscaler": "Latent", "scale": 1.45, "steps": 4, "denoisingStrength": 0.45, "upscaleTileSize": 128}
        })).unwrap();
        let cfg = AppConfig::default_config();
        let ScheduledBuild::Dgl(latent) = build_scheduled_dgl(&cfg, &req, 1, &files).unwrap() else { panic!("expected DGL build") };
        // 512 * 1.45 = 742.4 -> 742, aligned to 8 * diffusion_down_factor(8) = 64 -> 768.
        assert!(latent.source.contains("b0_hires_base = tensor::interpolate(b0_latent, size = [96, 96], mode = \"bilinear\", antialias = false)"), "{}", latent.source);

        req.hires.as_mut().unwrap().upscaler = "Lanczos".into();
        let ScheduledBuild::Dgl(pixel) = build_scheduled_dgl(&cfg, &req, 1, &files).unwrap() else { panic!("expected DGL build") };
        assert!(pixel.source.contains("b0_hires_pixels = vae_decode(vae, unet_to_vae_latents(vae, b0_latent), dtype = \"f32\")"), "{}", pixel.source);
        assert!(pixel.source.contains("b0_hires_resized = tensor::interpolate(b0_hires_pixels, size = [768, 768], mode = \"lanczos\")"), "{}", pixel.source);
        assert!(pixel.source.contains("b0_hires_base = vae_to_unet_latents(vae, b0_hires_encoded)"), "{}", pixel.source);

        let ups = dir.join("upscalers");
        std::fs::create_dir_all(&ups).unwrap();
        std::fs::write(ups.join("same.png"), b"x").unwrap();
        let mut up_cfg = AppConfig::default_config();
        up_cfg.upscaler_dir = ups.to_string_lossy().to_string();
        assert!(find_upscaler_model_path(&up_cfg, "same").is_none());
        std::fs::write(ups.join("same.safetensors"), b"x").unwrap();
        assert!(find_upscaler_model_path(&up_cfg, "same").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hires_inpaint_mask_uses_denoise_mask_and_rebuilds_condition() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-hires-inpaint-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ckpt.safetensors"), b"x").unwrap();
        let ckpt = dir.join("ckpt.safetensors").to_string_lossy().to_string();
        let files = vec![json!({"id": "checkpoints/ckpt.safetensors", "path": ckpt})];
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "1girl, [red hair:blue hair:0.5]",
            "negativePrompt": "", "recipe": "sdxl-inpaint", "modelLabel": "sdxl-inpaint",
            "modelSlots": {"model": "checkpoints/ckpt.safetensors"},
            "width": 512, "height": 512, "steps": 12, "cfgScale": 5.5,
            "samplingMethod": "euler_a", "scheduler": "karras", "clipSkip": 2,
            "seed": 1, "batchCount": 1, "loras": [], "initImage": "eA==", "maskImage": "eA==",
            "strength": 0.8, "preview": "none",
            "hires": {"enabled": true, "upscaler": "Latent", "scale": 1.5, "steps": 4, "denoisingStrength": 0.45, "upscaleTileSize": 128}
        })).unwrap();
        let ScheduledBuild::Dgl(built) = build_scheduled_dgl(&AppConfig::default_config(), &req, 1, &files).unwrap() else { panic!("expected DGL build") };
        let src = &built.source;
        assert!(src.contains("hires_inpaint_condition = tensor::interpolate(inpaint_condition, size = [96, 96])"), "{src}");
        assert!(src.contains("concat = hires_inpaint_condition"), "{src}");
        assert!(src.contains("b0_hires_mask = tensor::interpolate(denoise_mask, size = tensor::shape(b0_hires_base)[:2], mode = \"nearest_max\")"), "{src}");
        assert!(src.contains("b0_hires_latent = sample(b0_hires_start, b0_hires_sigmas, predict = hires_guided, method = \"euler_a\", rng = b0_hires_rng, eta = 1.0, base = b0_hires_base, denoise_mask = b0_hires_mask)"), "{src}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hires_rejects_unknown_upscaler() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-hires-bad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["diff.safetensors", "llm.safetensors", "vae.safetensors"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let s = |p: &str| dir.join(p).to_string_lossy().to_string();
        let files = vec![
            json!({"id": "diffusion_models/diff.safetensors", "path": s("diff.safetensors")}),
            json!({"id": "text_encoders/llm.safetensors", "path": s("llm.safetensors")}),
            json!({"id": "vae/vae.safetensors", "path": s("vae.safetensors")}),
        ];
        let req: GenerateRequest = serde_json::from_value(json!({
            "prompt": "1girl, [red hair:blue hair:0.5]",
            "negativePrompt": "", "recipe": "anima", "modelLabel": "demo",
            "modelSlots": {
                "diffusion_model": "diffusion_models/diff.safetensors",
                "llm": "text_encoders/llm.safetensors",
                "vae": "vae/vae.safetensors"
            },
            "width": 512, "height": 512, "steps": 10, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
            "seed": 42, "batchCount": 1, "loras": [], "strength": 1.0, "preview": "none",
            "hires": {"enabled": true, "upscaler": "NoSuchUpscaler", "scale": 1.5, "steps": 4, "denoisingStrength": 0.45, "upscaleTileSize": 128}
        })).unwrap();
        let err = build_scheduled_dgl(&AppConfig::default_config(), &req, 1234, &files).unwrap_err();
        assert!(err.contains("Unknown hires upscaler 'NoSuchUpscaler'"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preview_observer_emitted_for_all_modes_and_hires() {
        let dir = std::env::temp_dir().join(format!("sngtoo-dgl-preview-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["model.safetensors", "tae.safetensors"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let s = |p: &str| dir.join(p).to_string_lossy().to_string();
        let files = vec![
            json!({"id": "checkpoints/model.safetensors", "path": s("model.safetensors")}),
            json!({"id": "vae_approx/tae.safetensors", "path": s("tae.safetensors")}),
        ];
        let build = |preview: &str, with_tae: bool, circular: &str, with_hires: bool| {
            let mut slots = json!({"model": "checkpoints/model.safetensors"});
            if with_tae {
                slots["tae"] = json!("vae_approx/tae.safetensors");
            }
            let mut req_val = json!({
                "prompt": "1girl, [red hair:blue hair:0.5]",
                "negativePrompt": "", "recipe": "sdxl-inpaint", "modelLabel": "demo",
                "modelSlots": slots,
                "width": 512, "height": 512, "steps": 10, "cfgScale": 5.0,
                "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1,
                "seed": 42, "batchCount": 1, "loras": [], "strength": 1.0,
                "preview": preview, "circularMode": circular,
            });
            if with_hires {
                req_val["hires"] = json!({"enabled": true, "upscaler": "Latent", "scale": 1.5, "steps": 4, "denoisingStrength": 0.45, "upscaleTileSize": 128});
            }
            let req: GenerateRequest = serde_json::from_value(req_val).unwrap();
            match build_scheduled_dgl(&AppConfig::default_config(), &req, 42, &files).unwrap() {
                ScheduledBuild::Dgl(d) => d,
                other => panic!("expected Dgl, got {other:?}"),
            }
        };

        let none = build("none", false, "none", false);
        assert_eq!(none.preview_mode, "none");
        assert!(!none.source.contains("preview_observer"));

        let proj = build("proj", false, "x", true);
        assert_eq!(proj.preview_mode, "proj");
        assert!(proj.source.contains("preview_observer = preview(circular_x = true)"), "{}", proj.source);
        assert_eq!(proj.source.matches(", observer = preview_observer").count(), 2, "{}", proj.source);

        let vae = build("vae", false, "both", false);
        assert_eq!(vae.preview_mode, "vae");
        assert!(vae.source.contains("preview_observer = preview(decoder = vae, circular_x = true, circular_y = true)"), "{}", vae.source);

        let tae = build("tae", true, "none", false);
        assert_eq!(tae.preview_mode, "tae");
        assert!(tae.source.contains("preview_tae = load_tae("), "{}", tae.source);
        assert!(tae.source.contains("family = \"sdxl\", decode_only = true)"), "{}", tae.source);
        assert!(tae.source.contains("preview_observer = preview(decoder = preview_tae)"), "{}", tae.source);

        let tae_fallback = build("tae", false, "none", false);
        assert_eq!(tae_fallback.preview_mode, "proj");
        assert!(!tae_fallback.source.contains("load_tae("), "{}", tae_fallback.source);
        assert!(tae_fallback.source.contains("preview_observer = preview()"), "{}", tae_fallback.source);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn extracts_media_sorted_by_index() {
        let v = json!({"result": {"media": [
            {"name": "image_1", "mime_type": "image/png", "b64_json": "b"},
            {"name": "image_0", "mime_type": "image/png", "b64_json": "a"}
        ]}});
        assert_eq!(extract_job_image_b64s(&v), vec!["a".to_string(), "b".to_string()]);
    }
}
