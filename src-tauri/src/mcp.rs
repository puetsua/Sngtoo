//! Embedded Streamable HTTP MCP server hosted inside `sngtoo.exe`.
//! Listens on `http://127.0.0.1:<mcp_port>/mcp` only while the Sngtoo app is running.

use crate::commands::list_gallery_dir;
use crate::config::AppConfig;
use crate::detailer::{
    detailer_model_catalog, run_detailer_pass, upscale_with_sd_cli, DetailerContext,
    DetailerOptions,
};
use crate::engine::{ensure_engine_circular_mode, is_server_alive, EngineState};
use crate::pipeline::{
    build_lora_json, fetch_resolved_models, resolve_seed, run_full_generation_sync,
    save_png_and_meta, strip_layer_comments, strip_prompt_comments, GenerateRequest,
    GenerationMeta, HiresOptions,
    LoraSelection,
};
use base64::Engine as _;
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

/// First installed catalog model for a detailer kind, so MCP calls match the
/// UI's default (segmentation models are listed first).
fn installed_detailer_model(cfg: &AppConfig, kind: &str) -> Option<String> {
    detailer_model_catalog(&cfg.detectors_dir())
        .into_iter()
        .find(|m| m.kind == kind && m.installed)
        .map(|m| m.file)
}

#[derive(Clone)]
pub struct McpServerContext {
    pub app: AppHandle,
    pub config: Arc<Mutex<AppConfig>>,
    pub engine: Arc<Mutex<EngineState>>,
    pub client: reqwest::Client,
}

struct McpActivityGuard {
    ctx: McpServerContext,
    active: bool,
    tool: &'static str,
}

impl McpActivityGuard {
    fn new(ctx: &McpServerContext, tool: &'static str) -> Self {
        Self {
            ctx: ctx.clone(),
            active: true,
            tool,
        }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for McpActivityGuard {
    fn drop(&mut self) {
        if self.active {
            self.ctx.emit_activity(json!({
                "active": false,
                "tool": self.tool,
            }));
        }
    }
}

impl McpServerContext {
    fn emit_activity(&self, payload: Value) {
        let _ = self.app.emit("mcp-activity", payload);
    }
    async fn engine_base_url(&self) -> Result<String, String> {
        let eng = self.engine.lock().await;
        let port = eng.port;
        let state = eng.state.clone();
        drop(eng);
        if state == "ready" || is_server_alive(port, &self.client).await {
            Ok(format!("http://127.0.0.1:{port}"))
        } else {
            Err(format!("Sngtoo engine is not ready yet (state: {state})."))
        }
    }
}

pub fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_models",
            "description": "List available local image generation models (Anima, IllustriousXL/SDXL, Qwen), LoRAs, and upscalers discovered by Sngtoo.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "lora_filter": {
                        "type": "string",
                        "description": "Optional substring filter for LoRA names/paths."
                    }
                }
            }
        },
        {
            "name": "generate_image",
            "description": "Generate one or more local images using Sngtoo's running stable-diffusion.cpp engine (Anima, IllustriousXL, SDXL, Qwen). Supports LoRAs, img2img, optional Hires Fix, Face Fix, and Hand Fix. Returns absolute PNG file paths.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": { "type": "string", "description": "Positive prompt describing the image." },
                    "negative_prompt": { "type": "string", "description": "Negative prompt (optional)." },
                    "model": { "type": "string", "description": "Model name or substring (e.g. 'waiANIMA_pw3', 'novaKemonoXL_v80', 'novaKemonoAM_v1029B'). Defaults to first Anima or SDXL model." },
                    "width": { "type": "integer", "description": "Image width (default 832)." },
                    "height": { "type": "integer", "description": "Image height (default 1216)." },
                    "steps": { "type": "integer", "description": "Sampling steps (default 24)." },
                    "cfg_scale": { "type": "number", "description": "CFG guidance scale (defaults to model family preset)." },
                    "sampler": { "type": "string", "description": "Sampler name (e.g. 'euler', 'euler_a', 'dpm++2m')." },
                    "scheduler": { "type": "string", "description": "Scheduler name (e.g. 'discrete', 'karras')." },
                    "seed": { "type": "integer", "description": "Random seed (-1 for random)." },
                    "batch_count": { "type": "integer", "description": "Number of images (1-4, default 1)." },
                    "loras": {
                        "type": "array",
                        "description": "Optional LoRA entries.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" },
                                "multiplier": { "type": "number" },
                                "enabled": { "type": "boolean", "description": "Whether this LoRA is applied (default true); disabled entries are kept in the list but not sent to the engine." }
                            },
                            "required": ["path"]
                        }
                    },
                    "init_image_path": { "type": "string", "description": "Optional local image path for img2img." },
                    "strength": { "type": "number", "description": "Img2img denoising strength (default 0.65)." },
                    "control_image_path": { "type": "string", "description": "Optional local ControlNet guide image path (e.g. OpenPose, Canny, Scribble, Depth)." },
                    "control_net": { "type": "string", "description": "Optional ControlNet model name or substring (SDXL models; auto-switches to sdxl-controlnet)." },
                    "control_type": { "type": "string", "description": "Optional ControlNet Union type (openpose, scribble, canny, anime_lineart, depth, normal, tile, repaint)." },
                    "control_strength": { "type": "number", "description": "ControlNet strength (default 0.9)." },
                    "hires_fix": { "type": "boolean", "description": "Enable Hires Fix second pass (default false)." },
                    "hires_scale": { "type": "number", "description": "Hires Fix scale factor (default 1.5)." },
                    "hires_upscaler": { "type": "string", "description": "Hires upscaler (e.g. '4x-AnimeSharp', 'RealESRGAN_x2', 'Latent')." },
                    "hires_denoise": { "type": "number", "description": "Hires Fix denoising strength (default 0.45)." },
                    "face_fix": { "type": "boolean", "description": "Auto-detect and refine faces after generation (default false)." },
                    "hand_fix": { "type": "boolean", "description": "Auto-detect and refine hands after generation (default false)." },
                    "vae_tiling": { "type": "boolean", "description": "Enable spatial VAE tiling to save VRAM on high-resolution outputs (default false)." },
                    "circular_mode": { "type": "string", "enum": ["none", "both", "x", "y"], "description": "Seamless tileable texture generation via circular padding: 'none' (default), 'both' (XY seamless), 'x' (horizontal), or 'y' (vertical)." }
                },
                "required": ["prompt"]
            }
        },
        {
            "name": "refine_image",
            "description": "Post-process an existing image with automatic Face Fix, Hand Fix, and/or standalone ESRGAN/AnimeSharp upscaling.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "image_path": { "type": "string", "description": "Absolute path to an existing PNG/JPG/WebP image." },
                    "prompt": { "type": "string", "description": "Prompt guiding face/hand detail (optional if companion .json exists)." },
                    "negative_prompt": { "type": "string" },
                    "model": { "type": "string", "description": "Model name for face/hand inpainting (optional)." },
                    "face_fix": { "type": "boolean", "description": "Run YOLOv8 face detection + refinement." },
                    "hand_fix": { "type": "boolean", "description": "Run YOLOv8 hand detection + refinement." },
                    "upscaler": { "type": "string", "description": "Optional standalone upscaler (e.g. '4x-AnimeSharp', 'RealESRGAN_x2', 'RealESRGAN_x4')." },
                    "denoising_strength": { "type": "number", "description": "Denoising strength for face/hand fix (default 0.38)." }
                },
                "required": ["image_path"]
            }
        },
        {
            "name": "list_gallery",
            "description": "List recent images generated by Sngtoo along with their file paths, prompts, models, and seeds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "description": "Maximum items to return (default 20)." }
                }
            }
        },
        {
            "name": "get_engine_status",
            "description": "Check Sngtoo engine health, active ports, model directories, and ONNX detector availability.",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}

async fn handle_tool_call(
    ctx: &McpServerContext,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let cfg = ctx.config.lock().await.clone();

    match name {
        "get_engine_status" => {
            let eng = ctx.engine.lock().await.snapshot();
            let det = cfg.detectors_dir();
            Ok(json!({
                "available": eng.state == "ready",
                "engineState": eng.state,
                "enginePort": eng.port,
                "mcpPort": cfg.mcp_port,
                "modelDirs": cfg.model_dirs,
                "upscalerDir": cfg.upscaler_dir,
                "outputDir": cfg.output_dir,
                "faceDetectorReady": det.join("face_yolov8n.onnx").exists(),
                "handDetectorReady": det.join("hand_yolov8n.onnx").exists(),
            }))
        }

        "list_gallery" => {
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 100) as usize;
            let items = list_gallery_dir(&cfg.output_dir, limit)?;
            Ok(json!({ "count": items.len(), "items": items }))
        }

        "list_models" => {
            let base = ctx.engine_base_url().await?;
            let models = fetch_resolved_models(&base, &ctx.client).await?;
            let cap: Value = ctx
                .client
                .get(format!("{base}/sdcpp/v1/capabilities"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .json()
                .await
                .map_err(|e| e.to_string())?;

            let lora_filter = args
                .get("lora_filter")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let engine_loras: Vec<Value> = cap
                .get("loras")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            // Enrich the engine's LoRA list with the same metadata index the UI
            // browser uses (base model, triggers, size, favorites, missing state).
            let cfg_for_index = cfg.clone();
            let index = tokio::task::spawn_blocking(move || {
                crate::lora::build_index(&cfg_for_index, &engine_loras, false)
            })
            .await
            .unwrap_or_default();
            let loras: Vec<Value> = index
                .entries
                .into_iter()
                .filter(|l| {
                    if lora_filter.is_empty() {
                        true
                    } else {
                        let hay = format!(
                            "{} {} {} {}",
                            l.name,
                            l.path,
                            l.display_path,
                            l.triggers.join(" ")
                        )
                        .to_lowercase();
                        hay.contains(&lora_filter)
                    }
                })
                .take(50)
                .map(|l| {
                    json!({
                        "name": l.name,
                        "path": l.path,
                        "display_path": l.display_path,
                        "relativePath": l.relative_path,
                        "folder": l.folder,
                        "baseModel": l.base_model,
                        "sizeBytes": l.size_bytes,
                        "modified": l.modified,
                        "triggers": l.triggers,
                        "outputName": l.output_name,
                        "hasThumbnail": l.has_thumbnail,
                        "favorite": l.favorite,
                        "missing": l.missing,
                        "lastUsed": l.last_used,
                    })
                })
                .collect();

            let upscalers = cap.get("upscalers").cloned().unwrap_or(json!([]));
            let files_val: Value = ctx
                .client
                .get(format!("{base}/sdcpp/v1/model-files"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .json()
                .await
                .unwrap_or(json!({}));
            let control_nets: Vec<Value> = files_val
                .get("files")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter(|f| f.get("category").and_then(|c| c.as_str()) == Some("controlnet"))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();

            Ok(json!({
                "models": models,
                "controlNets": control_nets,
                "loras": loras,
                "upscalers": upscalers,
            }))
        }

        "generate_image" => {
            let prompt = args
                .get("prompt")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'prompt'".to_string())?
                .to_string();

            let base = ctx.engine_base_url().await?;
            let models = fetch_resolved_models(&base, &ctx.client).await?;
            if models.is_empty() {
                return Err("No local models found in configured model directories.".into());
            }

            let requested_model = args.get("model").and_then(|v| v.as_str()).unwrap_or("");
            let chosen = if !requested_model.is_empty() {
                let needle = requested_model.to_lowercase();
                models
                    .iter()
                    .find(|m| {
                        m.name.to_lowercase().contains(&needle)
                            || m.file_id.to_lowercase().contains(&needle)
                    })
                    .cloned()
                    .ok_or_else(|| {
                        format!(
                            "Model '{}' not found. Available: {}",
                            requested_model,
                            models
                                .iter()
                                .map(|m| m.name.as_str())
                                .collect::<Vec<_>>()
                                .join(", ")
                        )
                    })?
            } else {
                models
                    .iter()
                    .find(|m| m.family == "anima")
                    .or_else(|| models.first())
                    .cloned()
                    .unwrap()
            };

            let negative_prompt = args
                .get("negative_prompt")
                .and_then(|v| v.as_str())
                .unwrap_or("lowres, bad anatomy, bad hands, worst quality, low quality, blurry")
                .to_string();

            let width = args.get("width").and_then(|v| v.as_u64()).unwrap_or(832) as u32;
            let height = args.get("height").and_then(|v| v.as_u64()).unwrap_or(1216) as u32;
            let steps = args
                .get("steps")
                .and_then(|v| v.as_u64())
                .unwrap_or(chosen.default_steps as u64) as u32;
            let cfg_scale = args
                .get("cfg_scale")
                .and_then(|v| v.as_f64())
                .map(|v| v as f32)
                .unwrap_or(chosen.default_cfg);
            let sampling_method = args
                .get("sampler")
                .and_then(|v| v.as_str())
                .unwrap_or(&chosen.default_sampler)
                .to_string();
            let scheduler = args
                .get("scheduler")
                .and_then(|v| v.as_str())
                .unwrap_or(&chosen.default_scheduler)
                .to_string();
            let seed = args.get("seed").and_then(|v| v.as_i64()).unwrap_or(-1);
            let batch_count = args
                .get("batch_count")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .clamp(1, 4) as u32;

            let mut loras = Vec::new();
            if let Some(arr) = args.get("loras").and_then(|v| v.as_array()) {
                for l in arr {
                    if let Some(p) = l.get("path").and_then(|v| v.as_str()) {
                        let mult = l
                            .get("multiplier")
                            .and_then(|v| v.as_f64())
                            .unwrap_or(0.8) as f32;
                        loras.push(LoraSelection {
                            path: p.to_string(),
                            multiplier: mult,
                            enabled: l
                                .get("enabled")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(true),
                        });
                    }
                }
            }

            let init_image = if let Some(img_path) =
                args.get("init_image_path").and_then(|v| v.as_str())
            {
                let bytes = std::fs::read(img_path)
                    .map_err(|e| format!("Failed to read init_image_path '{img_path}': {e}"))?;
                Some(base64::engine::general_purpose::STANDARD.encode(bytes))
            } else {
                None
            };
            let strength = args
                .get("strength")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.65) as f32;

            let hires_enabled = args
                .get("hires_fix")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let hires = if hires_enabled {
                Some(HiresOptions {
                    enabled: true,
                    upscaler: args
                        .get("hires_upscaler")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Latent")
                        .to_string(),
                    scale: args
                        .get("hires_scale")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(1.5) as f32,
                    steps: args
                        .get("hires_steps")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(14) as u32,
                    denoising_strength: args
                        .get("hires_denoise")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.45) as f32,
                    upscale_tile_size: 128,
                })
            } else {
                None
            };

            let face_fix = args
                .get("face_fix")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                .then(|| DetailerOptions {
                    enabled: true,
                    confidence: 0.35,
                    denoising_strength: 0.38,
                    steps: 16,
                    padding: 1.55,
                    crop_size: 768,
                    max_detections: 3,
                    prompt_override: String::new(),
                    model: installed_detailer_model(&cfg, "face"),
                });

            let hand_fix = args
                .get("hand_fix")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                .then(|| DetailerOptions {
                    enabled: true,
                    confidence: 0.30,
                    denoising_strength: 0.42,
                    steps: 18,
                    padding: 1.75,
                    crop_size: 768,
                    max_detections: 4,
                    prompt_override: String::new(),
                    model: installed_detailer_model(&cfg, "hand"),
                });

            let model_name_for_ui = chosen.name.clone();
            let prompt_for_ui = prompt.clone();
            let neg_for_ui = negative_prompt.clone();
            let loras_for_ui: Vec<String> = loras
                .iter()
                .map(|l| {
                    l.path
                        .split(['/', '\\'])
                        .next_back()
                        .unwrap_or(&l.path)
                        .trim_end_matches(".safetensors")
                        .to_string()
                })
                .collect();
            let hires_ui = hires.as_ref().map(|h| h.enabled).unwrap_or(false);
            let face_ui = face_fix.as_ref().map(|f| f.enabled).unwrap_or(false);
            let hand_ui = hand_fix.as_ref().map(|h| h.enabled).unwrap_or(false);

            let control_image = if let Some(ctrl_path) =
                args.get("control_image_path").and_then(|v| v.as_str())
            {
                let bytes = std::fs::read(ctrl_path)
                    .map_err(|e| format!("Failed to read control_image_path '{ctrl_path}': {e}"))?;
                Some(base64::engine::general_purpose::STANDARD.encode(bytes))
            } else {
                None
            };
            let control_strength = args
                .get("control_strength")
                .and_then(|v| v.as_f64())
                .map(|v| v as f32)
                .or_else(|| control_image.as_ref().map(|_| 0.9));
            let control_type = args
                .get("control_type")
                .and_then(|v| v.as_str())
                .map(String::from);

            let mut chosen_recipe = chosen.recipe.clone();
            let mut chosen_slots = chosen.slots.clone();
            if control_image.is_some() && chosen.family == "sdxl" {
                if let Some(req_cn) = args.get("control_net").and_then(|v| v.as_str()) {
                    let files_val: Value = ctx
                        .client
                        .get(format!("{base}/sdcpp/v1/model-files"))
                        .send()
                        .await
                        .map_err(|e| e.to_string())?
                        .json()
                        .await
                        .unwrap_or(json!({}));
                    let needle = req_cn.to_lowercase();
                    let found_cn = files_val
                        .get("files")
                        .and_then(|v| v.as_array())
                        .and_then(|arr| {
                            arr.iter().find(|f| {
                                f.get("category").and_then(|c| c.as_str()) == Some("controlnet")
                                    && (f
                                        .get("id")
                                        .and_then(|s| s.as_str())
                                        .unwrap_or("")
                                        .to_lowercase()
                                        .contains(&needle)
                                        || f.get("name")
                                            .and_then(|s| s.as_str())
                                            .unwrap_or("")
                                            .to_lowercase()
                                            .contains(&needle))
                            })
                        })
                        .and_then(|f| f.get("id").and_then(|s| s.as_str()))
                        .map(String::from);
                    if let Some(cn_id) = found_cn {
                        chosen_recipe = "sdxl-controlnet".into();
                        chosen_slots.insert("control_net".into(), cn_id);
                    }
                }
            }

            let vae_tiling = args
                .get("vae_tiling")
                .and_then(|v| v.as_bool())
                .unwrap_or(cfg.vae_tiling);
            let circular_mode = args
                .get("circular_mode")
                .and_then(|v| v.as_str())
                .unwrap_or("none")
                .to_string();

            ensure_engine_circular_mode(&ctx.engine, &cfg, &ctx.client, &circular_mode).await?;

            let req = GenerateRequest {
                prompt,
                negative_prompt,
                prompt_layers: None,
                negative_prompt_layers: None,
                prompt_layer_joiner: None,
                recipe: chosen_recipe,
                model_label: chosen.name,
                model_slots: chosen_slots,
                width,
                height,
                steps,
                cfg_scale,
                sampling_method,
                scheduler,
                clip_skip: chosen.default_clip_skip,
                seed,
                batch_count,
                loras,
                init_image,
                mask_image: None,
                ref_images: Vec::new(),
                control_image,
                control_strength,
                control_type,
                strength,
                preview: "proj".into(),
                hires,
                face_fix,
                hand_fix,
                vae_tiling,
                circular_mode,
            };

            ctx.emit_activity(json!({
                "active": true,
                "tool": "generate_image",
                "model": model_name_for_ui,
                "prompt": prompt_for_ui,
                "negativePrompt": neg_for_ui,
                "loras": loras_for_ui,
                "hires": hires_ui,
                "faceFix": face_ui,
                "handFix": hand_ui,
                "width": width,
                "height": height,
                "stage": "starting",
                "step": 0,
                "totalSteps": steps,
                "previewB64": null,
            }));

            let ctx_prog = ctx.clone();
            let m_prog = model_name_for_ui.clone();
            let p_prog = prompt_for_ui.clone();
            let n_prog = neg_for_ui.clone();
            let l_prog = loras_for_ui.clone();
            let mut activity_guard = McpActivityGuard::new(ctx, "generate_image");
            let res = run_full_generation_sync(&cfg, &base, &ctx.client, req, move |upd| {
                ctx_prog.emit_activity(json!({
                    "active": true,
                    "tool": "generate_image",
                    "model": m_prog,
                    "prompt": p_prog,
                    "negativePrompt": n_prog,
                    "loras": l_prog,
                    "hires": hires_ui,
                    "faceFix": face_ui,
                    "handFix": hand_ui,
                    "width": width,
                    "height": height,
                    "stage": upd.stage,
                    "step": upd.step,
                    "totalSteps": upd.total_steps,
                    "previewB64": upd.preview_b64,
                }));
            })
            .await;
            activity_guard.disarm();

            match res {
                Ok((items, warnings)) => {
                    ctx.emit_activity(json!({
                        "active": false,
                        "tool": "generate_image",
                        "model": model_name_for_ui,
                        "prompt": prompt_for_ui,
                        "savedItems": items,
                    }));
                    if warnings.is_empty() {
                        Ok(json!({ "images": items }))
                    } else {
                        Ok(json!({ "images": items, "warnings": warnings }))
                    }
                }
                Err(e) => {
                    ctx.emit_activity(json!({
                        "active": false,
                        "tool": "generate_image",
                        "error": e,
                    }));
                    Err(e)
                }
            }
        }

        "refine_image" => {
            let base = ctx.engine_base_url().await?;
            let image_path = args
                .get("image_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'image_path'".to_string())?;
            let src = PathBuf::from(image_path);
            if !src.exists() {
                return Err(format!("Image not found: {image_path}"));
            }

            let face_enabled = args
                .get("face_fix")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let hand_enabled = args
                .get("hand_fix")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let upscaler = args.get("upscaler").and_then(|v| v.as_str()).unwrap_or("");

            if !face_enabled && !hand_enabled && upscaler.is_empty() {
                return Err("Enable at least one of face_fix, hand_fix, or upscaler.".into());
            }

            let existing_meta = crate::png_meta::read_meta_for_image(&src);

            let mut cur_img = image::open(&src).map_err(|e| e.to_string())?;
            let mut faces_fixed = 0usize;
            let mut hands_fixed = 0usize;

            ctx.emit_activity(json!({
                "active": true,
                "tool": "refine_image",
                "model": existing_meta.as_ref().map(|m| m.model_label.as_str()).unwrap_or("Refine"),
                "prompt": args.get("prompt").and_then(|v| v.as_str()).or_else(|| existing_meta.as_ref().map(|m| m.prompt.as_str())).unwrap_or("Refining image via MCP..."),
                "stage": "refining",
                "step": 0,
                "totalSteps": 0,
            }));
            let mut activity_guard = McpActivityGuard::new(ctx, "refine_image");

            let prompt = strip_prompt_comments(
                &args
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .or_else(|| existing_meta.as_ref().map(|m| m.prompt.clone()))
                    .unwrap_or_else(|| "masterpiece, best quality, detailed".into()),
            );
            let negative_prompt = strip_prompt_comments(
                &args
                    .get("negative_prompt")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .or_else(|| existing_meta.as_ref().map(|m| m.negative_prompt.clone()))
                    .unwrap_or_else(|| "lowres, bad anatomy, bad hands, blurry".into()),
            );

            let mut used_model_label = existing_meta
                .as_ref()
                .map(|m| m.model_label.clone())
                .unwrap_or_else(|| "upscale".into());
            let mut used_recipe = existing_meta
                .as_ref()
                .map(|m| m.recipe.clone())
                .unwrap_or_else(|| "anima".into());
            let mut used_slots = existing_meta
                .as_ref()
                .map(|m| m.model_slots.clone())
                .unwrap_or_default();

            let mut used_face_opts: Option<DetailerOptions> = None;
            let mut used_hand_opts: Option<DetailerOptions> = None;

            if face_enabled || hand_enabled {
                let models = fetch_resolved_models(&base, &ctx.client).await?;
                let req_model = args.get("model").and_then(|v| v.as_str()).unwrap_or("");
                let chosen = if !req_model.is_empty() {
                    let needle = req_model.to_lowercase();
                    models
                        .iter()
                        .find(|m| m.name.to_lowercase().contains(&needle))
                        .cloned()
                } else if !used_slots.is_empty() {
                    None
                } else {
                    models
                        .iter()
                        .find(|m| m.family == "anima")
                        .or_else(|| models.first())
                        .cloned()
                };

                if let Some(m) = chosen {
                    used_model_label = m.name;
                    used_recipe = m.recipe;
                    used_slots = m.slots;
                }

                let denoise = args
                    .get("denoising_strength")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.38) as f32;
                let loras = existing_meta
                    .as_ref()
                    .map(|m| m.loras.clone())
                    .unwrap_or_default();
                let lora_val = build_lora_json(&loras);
                let seed = resolve_seed(existing_meta.as_ref().map(|m| m.seed).unwrap_or(-1));

                let dctx = DetailerContext {
                    base_url: &base,
                    client: &ctx.client,
                    recipe: &used_recipe,
                    model_slots: &used_slots,
                    base_prompt: &prompt,
                    negative_prompt: &negative_prompt,
                    cfg_scale: existing_meta.as_ref().map(|m| m.cfg_scale).unwrap_or(4.5),
                    sampling_method: existing_meta
                        .as_ref()
                        .map(|m| m.sampling_method.as_str())
                        .unwrap_or("euler"),
                    scheduler: existing_meta
                        .as_ref()
                        .map(|m| m.scheduler.as_str())
                        .unwrap_or("discrete"),
                    clip_skip: existing_meta.as_ref().map(|m| m.clip_skip).unwrap_or(-1),
                    seed,
                    loras: &lora_val,
                };

                if face_enabled {
                    let opts = DetailerOptions {
                        enabled: true,
                        confidence: 0.35,
                        denoising_strength: denoise,
                        steps: 16,
                        padding: 1.55,
                        crop_size: 768,
                        max_detections: 3,
                        prompt_override: String::new(),
                        model: existing_meta
                            .as_ref()
                            .and_then(|m| m.face_fix.as_ref())
                            .and_then(|f| f.model.clone())
                            .or_else(|| installed_detailer_model(&cfg, "face")),
                    };
                    let (next, cnt) = run_detailer_pass(cur_img, "face", &cfg, &opts, &dctx, None).await?;
                    cur_img = next;
                    faces_fixed = cnt;
                    used_face_opts = Some(opts);
                }
                if hand_enabled {
                    let opts = DetailerOptions {
                        enabled: true,
                        confidence: 0.30,
                        denoising_strength: (denoise + 0.04).min(0.6),
                        steps: 18,
                        padding: 1.75,
                        crop_size: 768,
                        max_detections: 4,
                        prompt_override: String::new(),
                        model: existing_meta
                            .as_ref()
                            .and_then(|m| m.hand_fix.as_ref())
                            .and_then(|h| h.model.clone())
                            .or_else(|| installed_detailer_model(&cfg, "hand")),
                    };
                    let (next, cnt) = run_detailer_pass(cur_img, "hand", &cfg, &opts, &dctx, None).await?;
                    cur_img = next;
                    hands_fixed = cnt;
                    used_hand_opts = Some(opts);
                }
            }

            let final_bytes = if !upscaler.is_empty() {
                let tmp_in = PathBuf::from(&cfg.output_dir).join(format!(
                    "_tmp_mcp_in_{}.png",
                    chrono::Local::now().timestamp_millis()
                ));
                let tmp_out = PathBuf::from(&cfg.output_dir).join(format!(
                    "_tmp_mcp_out_{}.png",
                    chrono::Local::now().timestamp_millis()
                ));
                let _ = std::fs::create_dir_all(&cfg.output_dir);
                cur_img.save(&tmp_in).map_err(|e| e.to_string())?;
                let r = upscale_with_sd_cli(&cfg, &tmp_in, &tmp_out, upscaler, 128).await;
                let _ = std::fs::remove_file(&tmp_in);
                r?;
                let bytes = std::fs::read(&tmp_out).map_err(|e| e.to_string())?;
                let _ = std::fs::remove_file(&tmp_out);
                bytes
            } else {
                let mut buf = std::io::Cursor::new(Vec::new());
                cur_img
                    .write_to(&mut buf, image::ImageFormat::Png)
                    .map_err(|e| e.to_string())?;
                buf.into_inner()
            };

            let (fw, fh) = image::load_from_memory(&final_bytes)
                .map(|im| (im.width(), im.height()))
                .unwrap_or((cur_img.width(), cur_img.height()));

            let meta = GenerationMeta {
                prompt,
                negative_prompt,
                prompt_layers: existing_meta.as_ref().and_then(|m| {
                    m.prompt_layers.clone().map(|mut ls| {
                        strip_layer_comments(&mut ls);
                        ls
                    })
                }),
                negative_prompt_layers: existing_meta.as_ref().and_then(|m| {
                    m.negative_prompt_layers.clone().map(|mut ls| {
                        strip_layer_comments(&mut ls);
                        ls
                    })
                }),
                prompt_layer_joiner: existing_meta
                    .as_ref()
                    .and_then(|m| m.prompt_layer_joiner.clone()),
                recipe: used_recipe,
                model_label: used_model_label,
                model_slots: used_slots,
                width: fw,
                height: fh,
                base_width: existing_meta
                    .as_ref()
                    .and_then(|m| m.base_width.or(Some(m.width))),
                base_height: existing_meta
                    .as_ref()
                    .and_then(|m| m.base_height.or(Some(m.height))),
                steps: existing_meta.as_ref().map(|m| m.steps).unwrap_or(16),
                cfg_scale: existing_meta.as_ref().map(|m| m.cfg_scale).unwrap_or(4.5),
                sampling_method: existing_meta
                    .as_ref()
                    .map(|m| m.sampling_method.clone())
                    .unwrap_or_else(|| "euler".into()),
                scheduler: existing_meta
                    .as_ref()
                    .map(|m| m.scheduler.clone())
                    .unwrap_or_else(|| "discrete".into()),
                clip_skip: existing_meta.as_ref().map(|m| m.clip_skip).unwrap_or(-1),
                seed: existing_meta.as_ref().map(|m| m.seed).unwrap_or(0),
                batch_count: existing_meta.as_ref().map(|m| m.batch_count).unwrap_or(1),
                strength: existing_meta.as_ref().map(|m| m.strength).unwrap_or(0.38),
                loras: existing_meta
                    .as_ref()
                    .map(|m| m.loras.clone())
                    .unwrap_or_default(),
                created_at: chrono::Local::now().to_rfc3339(),
                elapsed_ms: existing_meta.as_ref().and_then(|m| m.elapsed_ms),
                hires_enabled: existing_meta.as_ref().map(|m| m.hires_enabled).unwrap_or(false),
                hires: existing_meta.as_ref().and_then(|m| m.hires.clone()),
                faces_fixed: existing_meta.as_ref().map(|m| m.faces_fixed).unwrap_or(0) + faces_fixed,
                face_fix: used_face_opts
                    .or_else(|| existing_meta.as_ref().and_then(|m| m.face_fix.clone())),
                hands_fixed: existing_meta.as_ref().map(|m| m.hands_fixed).unwrap_or(0) + hands_fixed,
                hand_fix: used_hand_opts
                    .or_else(|| existing_meta.as_ref().and_then(|m| m.hand_fix.clone())),
                upscaled_with: if upscaler.is_empty() {
                    existing_meta.as_ref().and_then(|m| m.upscaled_with.clone())
                } else {
                    Some(upscaler.to_string())
                },
                control_net_label: existing_meta
                    .as_ref()
                    .and_then(|m| m.control_net_label.clone()),
                control_type: existing_meta.as_ref().and_then(|m| m.control_type.clone()),
                control_strength: existing_meta.as_ref().and_then(|m| m.control_strength),
                vae_tiling: existing_meta.as_ref().map(|m| m.vae_tiling).unwrap_or(false),
                circular_mode: existing_meta.as_ref().and_then(|m| m.circular_mode.clone()),
            };

            let item = save_png_and_meta(
                &cfg.output_dir,
                &cfg.filename_template,
                &final_bytes,
                Some(meta),
                "0",
            )?;
            activity_guard.disarm();
            ctx.emit_activity(json!({
                "active": false,
                "tool": "refine_image",
                "savedItems": [item],
            }));
            Ok(json!({
                "image": item,
                "facesFixed": faces_fixed,
                "handsFixed": hands_fixed,
                "upscaledWith": if upscaler.is_empty() { Value::Null } else { json!(upscaler) },
            }))
        }

        _ => Err(format!("Unknown tool: {name}")),
    }
}

async fn handle_jsonrpc(ctx: &McpServerContext, req: Value) -> Option<Value> {
    let id = req.get("id").cloned()?;
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(json!({}));

    let resp = match method {
        "initialize" => {
            let client_proto = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2025-03-26");
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": client_proto,
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": "sngtoo",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            })
        }
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "tools": tool_definitions() }
        }),
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let tool_args = params.get("arguments").cloned().unwrap_or(json!({}));
            match handle_tool_call(ctx, tool_name, &tool_args).await {
                Ok(res) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": serde_json::to_string_pretty(&res).unwrap_or_default()
                        }]
                    }
                }),
                Err(err) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "isError": true,
                        "content": [{
                            "type": "text",
                            "text": err
                        }]
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        }),
    };

    Some(resp)
}

/// Browser origins allowed to talk to the embedded MCP server. Non-browser
/// MCP clients (Claude Desktop, Claude Code, etc.) do not send an `Origin`
/// header and are allowed separately.
const ALLOWED_APP_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

#[cfg(debug_assertions)]
const ALLOWED_DEV_ORIGINS: &[&str] = &["http://localhost:1420", "http://127.0.0.1:1420"];

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim().trim_end_matches('/');
    if ALLOWED_APP_ORIGINS
        .iter()
        .any(|allowed| trimmed.eq_ignore_ascii_case(allowed))
    {
        return true;
    }
    #[cfg(debug_assertions)]
    if ALLOWED_DEV_ORIGINS
        .iter()
        .any(|allowed| trimmed.eq_ignore_ascii_case(allowed))
    {
        return true;
    }
    false
}

fn is_allowed_host(host: &str) -> bool {
    let host = host.trim().to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    let host_only = if host.starts_with('[') {
        match host.find(']') {
            Some(end) => &host[..=end],
            None => return false,
        }
    } else {
        match host.rfind(':') {
            Some(idx) => &host[..idx],
            None => &host,
        }
    };
    matches!(host_only, "127.0.0.1" | "localhost" | "[::1]")
}

fn apply_cors_headers(
    mut builder: hyper::http::response::Builder,
    cors_origin: Option<&str>,
) -> hyper::http::response::Builder {
    builder = builder.header("Vary", "Origin");
    if let Some(origin) = cors_origin {
        builder = builder
            .header("Access-Control-Allow-Origin", origin)
            .header("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id")
            .header("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
    }
    builder
}

fn json_response(
    status: StatusCode,
    body: &Value,
    cors_origin: Option<&str>,
) -> Response<Full<Bytes>> {
    let bytes = serde_json::to_vec(body).unwrap_or_default();
    apply_cors_headers(
        Response::builder()
            .status(status)
            .header("Content-Type", "application/json"),
        cors_origin,
    )
    .body(Full::new(Bytes::from(bytes)))
    .unwrap()
}

fn empty_response(status: StatusCode, cors_origin: Option<&str>) -> Response<Full<Bytes>> {
    apply_cors_headers(Response::builder().status(status), cors_origin)
        .body(Full::new(Bytes::new()))
        .unwrap()
}

async fn handle_http(
    req: Request<Incoming>,
    ctx: McpServerContext,
) -> Result<Response<Full<Bytes>>, hyper::Error> {
    let path = req.uri().path();
    let method = req.method().clone();

    // Reject DNS-rebinding Host headers.
    let host_ok = req
        .headers()
        .get("host")
        .and_then(|v| v.to_str().ok())
        .is_some_and(is_allowed_host);
    if !host_ok {
        return Ok(json_response(
            StatusCode::FORBIDDEN,
            &json!({ "error": "Forbidden: invalid Host header" }),
            None,
        ));
    }

    // Only allow same-app origins (or no Origin for native MCP clients).
    let cors_origin: Option<String> = match req.headers().get("origin") {
        Some(value) => match value.to_str() {
            Ok(origin) if is_allowed_origin(origin) => {
                Some(origin.trim().trim_end_matches('/').to_string())
            }
            _ => {
                return Ok(json_response(
                    StatusCode::FORBIDDEN,
                    &json!({ "error": "Forbidden: invalid Origin header" }),
                    None,
                ));
            }
        },
        None => None,
    };
    let cors = cors_origin.as_deref();

    if method == Method::OPTIONS {
        return Ok(empty_response(StatusCode::NO_CONTENT, cors));
    }

    if path != "/mcp" && path != "/" {
        return Ok(json_response(
            StatusCode::NOT_FOUND,
            &json!({ "error": "Not found. Use POST /mcp." }),
            cors,
        ));
    }

    match method {
        Method::DELETE => Ok(empty_response(StatusCode::OK, cors)),
        Method::GET => Ok(empty_response(StatusCode::METHOD_NOT_ALLOWED, cors)),
        Method::POST => {
            // Cap request bodies so a runaway local client cannot exhaust
            // memory by streaming an unbounded payload.
            const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
            let body_bytes = match Limited::new(req.into_body(), MAX_BODY_BYTES)
                .collect()
                .await
            {
                Ok(collected) => collected.to_bytes(),
                Err(_) => {
                    return Ok(json_response(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": null,
                            "error": { "code": -32000, "message": "Request body too large" }
                        }),
                        cors,
                    ));
                }
            };
            let parsed: Value = match serde_json::from_slice(&body_bytes) {
                Ok(v) => v,
                Err(e) => {
                    return Ok(json_response(
                        StatusCode::BAD_REQUEST,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": null,
                            "error": { "code": -32700, "message": format!("Parse error: {e}") }
                        }),
                        cors,
                    ));
                }
            };

            // Support both single request and JSON-RPC batch array
            if let Some(batch) = parsed.as_array() {
                let mut responses = Vec::new();
                for item in batch {
                    if let Some(r) = handle_jsonrpc(&ctx, item.clone()).await {
                        responses.push(r);
                    }
                }
                if responses.is_empty() {
                    Ok(empty_response(StatusCode::ACCEPTED, cors))
                } else {
                    Ok(json_response(StatusCode::OK, &Value::Array(responses), cors))
                }
            } else if let Some(resp) = handle_jsonrpc(&ctx, parsed).await {
                Ok(json_response(StatusCode::OK, &resp, cors))
            } else {
                Ok(empty_response(StatusCode::ACCEPTED, cors))
            }
        }
        _ => Ok(empty_response(StatusCode::METHOD_NOT_ALLOWED, cors)),
    }
}

struct McpRunning {
    port: u16,
    shutdown: tokio::sync::watch::Sender<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

/// Owns the embedded MCP HTTP server so it can be started / stopped at
/// runtime whenever `mcp_enabled` or `mcp_port` changes.
#[derive(Default)]
pub struct McpController {
    ctx: Option<McpServerContext>,
    running: Option<McpRunning>,
    last_error: Option<String>,
}

pub type SharedMcpController = Arc<Mutex<McpController>>;

impl McpController {
    pub fn set_context(&mut self, ctx: McpServerContext) {
        self.ctx = Some(ctx);
    }

    pub fn is_running(&self) -> bool {
        self.running.is_some()
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.clone()
    }

    /// Starts, stops or rebinds the server to match the current config.
    pub async fn sync_with_config(&mut self) -> Result<(), String> {
        let Some(ctx) = self.ctx.clone() else {
            return Err("MCP server is not initialized yet".into());
        };
        let (enabled, port) = {
            let cfg = ctx.config.lock().await;
            (cfg.mcp_enabled, cfg.mcp_port)
        };

        if !enabled {
            self.stop(&ctx).await;
            self.last_error = None;
            return Ok(());
        }
        if self.running.as_ref().is_some_and(|r| r.port == port) {
            return Ok(());
        }
        self.stop(&ctx).await;

        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let listener = match TcpListener::bind(addr).await {
            Ok(l) => l,
            Err(e) => {
                let msg = format!("Failed to bind MCP HTTP server on {addr}: {e}");
                ctx.engine.lock().await.push_log(format!("[sngtoo] {msg}"));
                self.last_error = Some(msg.clone());
                return Err(msg);
            }
        };
        ctx.engine.lock().await.push_log(format!(
            "[sngtoo] MCP HTTP server listening on http://127.0.0.1:{port}/mcp"
        ));

        let (shutdown, shutdown_rx) = tokio::sync::watch::channel(false);
        let task = tauri::async_runtime::spawn(accept_loop(listener, ctx, shutdown_rx));
        self.running = Some(McpRunning {
            port,
            shutdown,
            task,
        });
        self.last_error = None;
        Ok(())
    }

    async fn stop(&mut self, ctx: &McpServerContext) {
        if let Some(r) = self.running.take() {
            let _ = r.shutdown.send(true);
            let _ = r.task.await;
            ctx.engine
                .lock()
                .await
                .push_log(format!("[sngtoo] MCP HTTP server on port {} stopped", r.port));
        }
    }
}

async fn accept_loop(
    listener: TcpListener,
    ctx: McpServerContext,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
) {
    loop {
        let stream = tokio::select! {
            res = listener.accept() => match res {
                Ok((stream, _)) => stream,
                Err(_) => continue,
            },
            _ = shutdown_rx.wait_for(|stop| *stop) => break,
        };
        let io = TokioIo::new(stream);
        let ctx_clone = ctx.clone();
        let mut rx = shutdown_rx.clone();
        tokio::spawn(async move {
            let svc = service_fn(move |req| handle_http(req, ctx_clone.clone()));
            let conn = http1::Builder::new().serve_connection(io, svc);
            // Dropping the connection future on shutdown closes the socket and
            // cancels any in-flight tool call.
            tokio::select! {
                _ = conn => {}
                _ = rx.wait_for(|stop| *stop) => {}
            }
        });
    }
    drop(listener);
}

#[cfg(test)]
mod tests {
    use super::{is_allowed_host, is_allowed_origin};

    #[test]
    fn rejects_foreign_browser_origins() {
        assert!(!is_allowed_origin("https://evil.example"));
        assert!(!is_allowed_origin("http://evil.example:17861"));
        assert!(!is_allowed_origin("null"));
        assert!(!is_allowed_origin("http://localhost:3000"));
    }

    #[test]
    fn allows_app_and_dev_origins() {
        assert!(is_allowed_origin("tauri://localhost"));
        assert!(is_allowed_origin("http://tauri.localhost"));
        assert!(is_allowed_origin("https://tauri.localhost"));
        assert_eq!(
            is_allowed_origin("http://localhost:1420"),
            cfg!(debug_assertions)
        );
    }

    #[test]
    fn validates_loopback_host_headers() {
        assert!(is_allowed_host("127.0.0.1:17861"));
        assert!(is_allowed_host("localhost:17861"));
        assert!(is_allowed_host("LOCALHOST"));
        assert!(is_allowed_host("[::1]:17861"));
        assert!(!is_allowed_host("evil.example:17861"));
        assert!(!is_allowed_host("127.0.0.1.evil.example"));
        assert!(!is_allowed_host(""));
    }
}
