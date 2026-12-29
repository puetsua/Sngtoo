//! Embedded Streamable HTTP MCP server hosted inside `sngtoo.exe` at `http://127.0.0.1:<mcp_port>/mcp`.

use crate::commands::list_gallery_dir;
use crate::config::AppConfig;
use crate::detailer::{detailer_model_catalog, DetailerCropProgress, DetailerOptions};
use crate::engine::{ensure_engine_ready_for_model, is_server_alive, EngineState};
use crate::pipeline::{
    fetch_resolved_models, run_full_generation_sync, run_refine_pipeline, GenerateRequest,
    HiresOptions, LoraSelection, RefineParams, ResolvedModelInfo,
};
use crate::util::get_json;
use base64::Engine as _;
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};

fn installed_detailer_model(cfg: &AppConfig, kind: &str) -> Option<String> {
    detailer_model_catalog(&cfg.detectors_dir()).into_iter().find(|m| m.kind == kind && m.installed).map(|m| m.file)
}

#[derive(Default)]
pub struct WorkspaceBridge {
    next_id: AtomicU64,
    pending: std::sync::Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
}

pub type SharedWorkspaceBridge = Arc<WorkspaceBridge>;

struct PendingRequest<'a> {
    pending: &'a std::sync::Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    id: u64,
}

impl Drop for PendingRequest<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&self.id);
        }
    }
}

impl WorkspaceBridge {
    pub async fn request(&self, app: &AppHandle, action: &str, args: &Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = oneshot::channel();
        self.pending.lock().map_err(|_| "Workspace bridge is unavailable".to_string())?.insert(id, tx);
        let _pending = PendingRequest { pending: &self.pending, id };
        let payload = json!({ "requestId": id, "action": action, "args": args });
        if let Err(e) = app.emit("mcp-workspace-request", payload) {
            return Err(format!("Failed to contact the Sngtoo workspace window: {e}"));
        }
        match tokio::time::timeout(Duration::from_secs(15), rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("Sngtoo workspace request was cancelled.".into()),
            Err(_) => Err("Timed out waiting for the Sngtoo workspace window to respond.".into()),
        }
    }

    pub fn respond(&self, request_id: u64, ok: bool, data: Option<Value>, error: Option<String>) {
        let sender = self.pending.lock().ok().and_then(|mut p| p.remove(&request_id));
        if let Some(tx) = sender {
            let result = if ok { Ok(data.unwrap_or(Value::Null)) } else { Err(error.unwrap_or_else(|| "Workspace request failed".into())) };
            let _ = tx.send(result);
        }
    }
}

#[derive(Clone)]
pub struct McpServerContext {
    pub app: AppHandle,
    pub config: Arc<Mutex<AppConfig>>,
    pub engine: Arc<Mutex<EngineState>>,
    pub client: reqwest::Client,
    pub workspace: SharedWorkspaceBridge,
}

struct McpActivityGuard { ctx: McpServerContext, active: bool, tool: &'static str }
impl McpActivityGuard {
    fn new(ctx: &McpServerContext, tool: &'static str) -> Self { Self { ctx: ctx.clone(), active: true, tool } }
    fn disarm(&mut self) { self.active = false; }
}
impl Drop for McpActivityGuard {
    fn drop(&mut self) {
        if self.active { self.ctx.emit_activity(json!({ "active": false, "tool": self.tool })); }
    }
}

impl McpServerContext {
    fn emit_activity(&self, payload: Value) { let _ = self.app.emit("mcp-activity", payload); }
    async fn engine_base_url(&self) -> Result<String, String> {
        let (port, state) = { let e = self.engine.lock().await; (e.port, e.state.clone()) };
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
            "description": "List available local image generation models (Anima, SDXL, IllustriousXL, NoobAI-XL, Qwen-Image, FLUX, Chroma, Z-Image), LoRAs, and upscalers discovered by Sngtoo.",
            "inputSchema": { "type": "object", "properties": { "lora_filter": { "type": "string", "description": "Optional substring filter for LoRA names/paths." } } }
        },
        {
            "name": "generate_image",
            "description": "Generate one or more local images using Sngtoo's running stable-diffusion.cpp engine (Anima, SDXL, IllustriousXL, NoobAI-XL, Qwen-Image, FLUX, Chroma, Z-Image). Supports LoRAs, img2img, optional Hires Fix, Face Fix, and Hand Fix. Returns absolute PNG file paths.",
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
                    "loras": {
                        "type": "array", "description": "Optional LoRA entries.",
                        "items": { "type": "object", "properties": {
                            "path": { "type": "string" }, "multiplier": { "type": "number" },
                            "enabled": { "type": "boolean", "description": "Whether this LoRA is applied (default true); disabled entries are kept in the list but not sent to the engine." }
                        }, "required": ["path"] }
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
            "inputSchema": { "type": "object", "properties": { "limit": { "type": "integer", "description": "Maximum items to return (default 20)." } } }
        },
        {
            "name": "get_engine_status",
            "description": "Check Sngtoo engine health, active ports, model directories, and ONNX detector availability.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "get_workspace_state",
            "description": "Read the workspace currently open in Sngtoo: active tab/document info, selected model and components, positive/negative prompt text and layers, selected LoRAs with multipliers/enabled flags, and generation parameters (dimensions, steps, CFG, sampler, scheduler, clip skip, seed, preview mode, Hires Fix, Face/Hand Fix, VAE tiling, circular mode, img2img, ControlNet, inpaint). Call this before editing the user's current setup.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "set_prompt",
            "description": "Rewrite the positive and/or negative prompt in the user's current Sngtoo workspace. Use positive/negative to replace a whole prompt with a single layer, or positive_layers/negative_layers to provide an explicit prompt layer stack. Returns the updated workspace state.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "positive": { "type": "string", "description": "Replacement positive prompt text; replaces the positive layers with a single layer." },
                    "negative": { "type": "string", "description": "Replacement negative prompt text; replaces the negative layers with a single layer." },
                    "positive_layers": {
                        "type": "array", "description": "Replacement positive prompt layer stack.",
                        "items": { "type": "object", "properties": {
                            "id": { "type": "string" }, "name": { "type": "string" }, "content": { "type": "string" },
                            "enabled": { "type": "boolean" }, "collapsed": { "type": "boolean" }
                        }, "required": ["content"] }
                    },
                    "negative_layers": {
                        "type": "array", "description": "Replacement negative prompt layer stack.",
                        "items": { "type": "object", "properties": {
                            "id": { "type": "string" }, "name": { "type": "string" }, "content": { "type": "string" },
                            "enabled": { "type": "boolean" }, "collapsed": { "type": "boolean" }
                        }, "required": ["content"] }
                    },
                    "layer_joiner": { "type": "string", "enum": ["comma", "newline"], "description": "Join enabled prompt layers with commas or newlines." }
                }
            }
        },
        {
            "name": "set_loras",
            "description": "Edit selected LoRAs in the user's current Sngtoo workspace. Use loras to replace the whole selection (add/remove entries), or updates to toggle enabled or change the multiplier of matching selected LoRAs by path or name. Returns the updated workspace state.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "loras": {
                        "type": "array", "description": "Full replacement list of selected LoRAs. Pass [] to clear.",
                        "items": { "type": "object", "properties": {
                            "path": { "type": "string", "description": "LoRA path from the index or workspace state." },
                            "multiplier": { "type": "number", "description": "LoRA weight (-3 to 3, default keeps existing or 1.0)." },
                            "enabled": { "type": "boolean", "description": "Whether this LoRA is applied (default true)." }
                        }, "required": ["path"] }
                    },
                    "updates": {
                        "type": "array", "description": "Patch existing selected LoRAs in place without resending the whole list.",
                        "items": { "type": "object", "properties": {
                            "path": { "type": "string", "description": "Exact path, filename, or display name of a selected LoRA." },
                            "name": { "type": "string", "description": "Display name or unique name substring of a selected LoRA." },
                            "multiplier": { "type": "number", "description": "New weight (-3 to 3)." },
                            "enabled": { "type": "boolean", "description": "New enabled state." }
                        } }
                    }
                }
            }
        },
        {
            "name": "set_generation_params",
            "description": "Update generation settings in the user's current Sngtoo workspace without generating. All fields are optional; only provided fields change. Switching to a different model resets to that model's default steps, CFG, sampler, scheduler, and clip skip (selecting the current model again is a no-op). Unknown fields, empty nested patches, and ambiguous model/ControlNet selectors are rejected. Returns the updated workspace state.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "model": { "type": "string", "description": "Model key, label, file id, or unique substring to switch to." },
                    "width": { "type": "integer", "description": "Image width in pixels (rounded to 64, 256-2048)." },
                    "height": { "type": "integer", "description": "Image height in pixels (rounded to 64, 256-2048)." },
                    "steps": { "type": "integer", "description": "Sampling steps (1-100)." },
                    "cfg_scale": { "type": "number", "description": "CFG guidance scale (greater than 0, at most 30)." },
                    "sampler": { "type": "string", "description": "Sampler name (e.g. 'euler', 'euler_a', 'dpm++2m')." },
                    "scheduler": { "type": "string", "description": "Scheduler name (e.g. 'discrete', 'karras', 'beta')." },
                    "clip_skip": { "type": "integer", "description": "CLIP skip (-1 to 4)." },
                    "seed": { "type": "integer", "description": "Seed (-1 for random)." },
                    "preview_mode": { "type": "string", "enum": ["none", "proj", "tae", "vae"], "description": "Live preview mode." },
                    "hires_fix": {
                        "type": "object", "description": "Hires Fix settings (partial update).",
                        "properties": {
                            "enabled": { "type": "boolean" }, "upscaler": { "type": "string" },
                            "scale": { "type": "number" }, "steps": { "type": "integer" },
                            "denoising_strength": { "type": "number" }, "upscale_tile_size": { "type": "integer" }
                        }
                    },
                    "face_fix": {
                        "type": "object", "description": "Face Fix detailer settings (partial update).",
                        "properties": {
                            "enabled": { "type": "boolean" }, "confidence": { "type": "number" },
                            "denoising_strength": { "type": "number" }, "steps": { "type": "integer" },
                            "padding": { "type": "number" }, "crop_size": { "type": "integer" },
                            "max_detections": { "type": "integer" }, "prompt_override": { "type": "string" },
                            "model": { "type": ["string", "null"], "description": "Installed face detailer model id or name; null clears it." }
                        }
                    },
                    "hand_fix": {
                        "type": "object", "description": "Hand Fix detailer settings (partial update).",
                        "properties": {
                            "enabled": { "type": "boolean" }, "confidence": { "type": "number" },
                            "denoising_strength": { "type": "number" }, "steps": { "type": "integer" },
                            "padding": { "type": "number" }, "crop_size": { "type": "integer" },
                            "max_detections": { "type": "integer" }, "prompt_override": { "type": "string" },
                            "model": { "type": ["string", "null"], "description": "Installed hand detailer model id or name; null clears it." }
                        }
                    },
                    "vae_tiling": { "type": "boolean", "description": "Enable spatial VAE tiling." },
                    "circular_mode": { "type": "string", "enum": ["none", "both", "x", "y"], "description": "Seamless circular tiling mode." },
                    "img2img_strength": { "type": "number", "description": "Img2img denoising strength (0-1)." },
                    "use_init_image": { "type": "boolean", "description": "Whether img2img uses the current draft image." },
                    "control_net": {
                        "type": "object", "description": "ControlNet settings (partial update).",
                        "properties": {
                            "enabled": { "type": "boolean" },
                            "id": { "type": "string", "description": "ControlNet model id or label from the catalog." },
                            "type": { "type": "string", "description": "ControlNet type: openpose, scribble, canny, anime_lineart, depth, normal, tile, repaint." },
                            "strength": { "type": "number" },
                            "preprocessor": { "type": "string", "enum": ["none", "canny", "invert_lineart", "scribble", "depth"] },
                            "canny_low": { "type": "integer" }, "canny_high": { "type": "integer" }
                        }
                    },
                    "inpaint_strength": { "type": "number", "description": "Inpaint strength (0-1)." },
                    "inpaint_invert_mask": { "type": "boolean" },
                    "inpaint_mask_feather": { "type": "number" }
                }
            }
        }
    ])
}

#[derive(Deserialize)]
struct McpLoraArg {
    path: String,
    multiplier: Option<f32>,
    enabled: Option<bool>,
}

#[derive(Deserialize)]
struct McpGenerateArgs {
    prompt: String,
    negative_prompt: Option<String>,
    model: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    steps: Option<u32>,
    cfg_scale: Option<f32>,
    sampler: Option<String>,
    scheduler: Option<String>,
    seed: Option<i64>,
    loras: Option<Vec<McpLoraArg>>,
    init_image_path: Option<String>,
    strength: Option<f32>,
    control_image_path: Option<String>,
    control_net: Option<String>,
    control_type: Option<String>,
    control_strength: Option<f32>,
    hires_fix: Option<bool>,
    hires_upscaler: Option<String>,
    hires_scale: Option<f32>,
    hires_steps: Option<u32>,
    hires_denoise: Option<f32>,
    face_fix: Option<bool>,
    hand_fix: Option<bool>,
    vae_tiling: Option<bool>,
    circular_mode: Option<String>,
}

#[derive(Deserialize)]
struct McpRefineArgs {
    image_path: String,
    prompt: Option<String>,
    negative_prompt: Option<String>,
    model: Option<String>,
    face_fix: Option<bool>,
    hand_fix: Option<bool>,
    upscaler: Option<String>,
    denoising_strength: Option<f32>,
}

fn pick_model(models: &[ResolvedModelInfo], requested: Option<&str>) -> Result<ResolvedModelInfo, String> {
    if models.is_empty() { return Err("No local models found in configured model directories.".into()); }
    if let Some(req) = requested.filter(|s| !s.is_empty()) {
        let needle = req.to_lowercase();
        return models.iter().find(|m| m.name.to_lowercase().contains(&needle) || m.file_id.to_lowercase().contains(&needle))
            .cloned()
            .ok_or_else(|| format!("Model '{req}' not found. Available: {}", models.iter().map(|m| m.name.as_str()).collect::<Vec<_>>().join(", ")));
    }
    Ok(models.iter().find(|m| m.family == "anima").or_else(|| models.first()).cloned().unwrap())
}

fn read_file_b64(path: Option<&str>, field: &str) -> Result<Option<String>, String> {
    let Some(p) = path else { return Ok(None) };
    let bytes = std::fs::read(p).map_err(|e| format!("Failed to read {field} '{p}': {e}"))?;
    Ok(Some(base64::engine::general_purpose::STANDARD.encode(bytes)))
}

async fn handle_tool_call(ctx: &McpServerContext, name: &str, args: &Value) -> Result<Value, String> {
    let cfg = ctx.config.lock().await.clone();
    match name {
        "get_engine_status" => {
            let eng = ctx.engine.lock().await.snapshot();
            let det = cfg.detectors_dir();
            Ok(json!({
                "available": eng.state == "ready", "engineState": eng.state, "enginePort": eng.port,
                "mcpPort": cfg.mcp_port, "modelDirs": cfg.model_dirs, "upscalerDir": cfg.upscaler_dir,
                "outputDir": cfg.output_dir,
                "faceDetectorReady": det.join("face_yolov8n.onnx").exists(),
                "handDetectorReady": det.join("hand_yolov8n.onnx").exists(),
            }))
        }

        "get_workspace_state" => ctx.workspace.request(&ctx.app, "get_workspace_state", args).await,
        "set_prompt" => ctx.workspace.request(&ctx.app, "set_prompt", args).await,
        "set_loras" => ctx.workspace.request(&ctx.app, "set_loras", args).await,
        "set_generation_params" => ctx.workspace.request(&ctx.app, "set_generation_params", args).await,

        "list_gallery" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, 100) as usize;
            let items = list_gallery_dir(&cfg.output_dir, limit)?;
            Ok(json!({ "count": items.len(), "items": items }))
        }

        "list_models" => {
            let base = ctx.engine_base_url().await?;
            let (models, cap, files_val) = tokio::try_join!(
                fetch_resolved_models(&base, &ctx.client, &cfg.model_dirs, &cfg.model_arch_overrides),
                get_json::<Value>(&ctx.client, format!("{base}/sdcpp/v1/capabilities")),
                async { Ok(get_json::<Value>(&ctx.client, format!("{base}/sdcpp/v1/model-files")).await.unwrap_or(json!({}))) },
            )?;
            let filter = args.get("lora_filter").and_then(Value::as_str).unwrap_or("").to_lowercase();
            let engine_loras = cap.get("loras").and_then(Value::as_array).cloned().unwrap_or_default();
            let cfg_idx = cfg.clone();
            let index = tokio::task::spawn_blocking(move || crate::lora::build_index(&cfg_idx, &engine_loras, false))
                .await.unwrap_or_default();
            let loras: Vec<Value> = index.entries.into_iter()
                .filter(|l| filter.is_empty() || format!("{} {} {} {}", l.name, l.path, l.display_path, l.triggers.join(" ")).to_lowercase().contains(&filter))
                .take(50)
                .map(|l| json!({
                    "name": l.name, "path": l.path, "display_path": l.display_path,
                    "relativePath": l.relative_path, "folder": l.folder, "baseModel": l.base_model,
                    "sizeBytes": l.size_bytes, "modified": l.modified, "triggers": l.triggers,
                    "outputName": l.output_name, "hasThumbnail": l.has_thumbnail,
                    "favorite": l.favorite, "missing": l.missing, "lastUsed": l.last_used,
                })).collect();
            let control_nets: Vec<Value> = files_val.get("files").and_then(Value::as_array).into_iter().flatten()
                .filter(|f| f.get("category").and_then(Value::as_str) == Some("controlnet")).cloned().collect();
            Ok(json!({ "models": models, "controlNets": control_nets, "loras": loras, "upscalers": cap.get("upscalers").cloned().unwrap_or(json!([])) }))
        }

        "generate_image" => {
            if args.get("prompt").and_then(Value::as_str).is_none() {
                return Err("Missing required parameter 'prompt'".into());
            }
            let a: McpGenerateArgs = serde_json::from_value(args.clone()).map_err(|e| format!("Invalid arguments: {e}"))?;
            let base = ctx.engine_base_url().await?;
            let chosen = pick_model(&fetch_resolved_models(&base, &ctx.client, &cfg.model_dirs, &cfg.model_arch_overrides).await?, a.model.as_deref())?;

            let negative_prompt = a.negative_prompt.unwrap_or_else(|| "lowres, bad anatomy, bad hands, worst quality, low quality, blurry".into());
            let (width, height) = (a.width.unwrap_or(832), a.height.unwrap_or(1216));
            // One global sampling set saved in config wins over the
            // filename-derived family defaults when the caller omits them.
            let steps = a.steps.or(cfg.steps).unwrap_or(chosen.default_steps);
            let loras: Vec<LoraSelection> = a.loras.unwrap_or_default().into_iter().map(|l| LoraSelection {
                path: l.path, multiplier: l.multiplier.unwrap_or(1.0), enabled: l.enabled.unwrap_or(true),
            }).collect();
            let init_image = read_file_b64(a.init_image_path.as_deref(), "init_image_path")?;
            let control_image = read_file_b64(a.control_image_path.as_deref(), "control_image_path")?;
            let hires = a.hires_fix.unwrap_or(false).then(|| HiresOptions {
                enabled: true, upscaler: a.hires_upscaler.unwrap_or_else(|| "Latent".into()),
                scale: a.hires_scale.unwrap_or(1.5), steps: a.hires_steps.unwrap_or(14),
                denoising_strength: a.hires_denoise.unwrap_or(0.45), upscale_tile_size: 128,
            });
            let face_fix = a.face_fix.unwrap_or(false).then(|| {
                let mut o = DetailerOptions::default_with(true, 0.35, 0.38, 16, 1.55, 768, 3);
                o.model = installed_detailer_model(&cfg, "face");
                o
            });
            let hand_fix = a.hand_fix.unwrap_or(false).then(|| {
                let mut o = DetailerOptions::default_with(true, 0.30, 0.42, 18, 1.75, 768, 4);
                o.model = installed_detailer_model(&cfg, "hand");
                o
            });

            let (mut chosen_recipe, mut chosen_slots) = (chosen.recipe.clone(), chosen.slots.clone());
            if control_image.is_some() && chosen.family == "sdxl" {
                if let Some(req_cn) = a.control_net.as_deref() {
                    let needle = req_cn.to_lowercase();
                    let files_val = get_json::<Value>(&ctx.client, &format!("{base}/sdcpp/v1/model-files")).await.unwrap_or(json!({}));
                    if let Some(cn_id) = files_val.get("files").and_then(Value::as_array).into_iter().flatten()
                        .find(|f| f.get("category").and_then(Value::as_str) == Some("controlnet") && (
                            f.get("id").and_then(Value::as_str).unwrap_or("").to_lowercase().contains(&needle)
                            || f.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase().contains(&needle)
                        ))
                        .and_then(|f| f.get("id")?.as_str()).map(String::from)
                    {
                        chosen_recipe = "sdxl-controlnet".into();
                        chosen_slots.insert("control_net".into(), cn_id);
                    }
                }
            }
            let circular_mode = a.circular_mode.unwrap_or_else(|| "none".into());
            ensure_engine_ready_for_model(&ctx.engine, &cfg, &ctx.client, &circular_mode, &chosen_slots).await?;

            let loras_ui: Vec<String> = loras.iter().map(|l| l.path.split(['/', '\\']).next_back().unwrap_or(&l.path).trim_end_matches(".safetensors").into()).collect();
            let (model_ui, prompt_ui, neg_ui) = (chosen.name.clone(), a.prompt.clone(), negative_prompt.clone());
            let (hires_ui, face_ui, hand_ui) = (hires.is_some(), face_fix.is_some(), hand_fix.is_some());

            let req_preview = match cfg.preview_mode.trim() {
                "none" => "none",
                "vae" => "vae",
                "tae" if chosen_slots.get("tae").is_some_and(|v| !v.trim().is_empty()) => "tae",
                _ => "proj",
            };
            let req = GenerateRequest {
                prompt: a.prompt, negative_prompt, prompt_layers: None, negative_prompt_layers: None, prompt_layer_joiner: None,
                recipe: chosen_recipe, model_label: chosen.name, model_slots: chosen_slots,
                width, height, steps, cfg_scale: a.cfg_scale.or(cfg.cfg_scale).unwrap_or(chosen.default_cfg),
                sampling_method: a.sampler.or(cfg.sampling_method.clone()).unwrap_or(chosen.default_sampler), scheduler: a.scheduler.or(cfg.scheduler.clone()).unwrap_or(chosen.default_scheduler),
                clip_skip: cfg.clip_skip.unwrap_or(chosen.default_clip_skip), seed: a.seed.unwrap_or(-1),
                loras, init_image, mask_image: None, ref_images: Vec::new(),
                control_strength: a.control_strength.or_else(|| control_image.as_ref().map(|_| 0.9)),
                control_image, control_type: a.control_type, strength: a.strength.unwrap_or(0.65),
                preview: req_preview.into(), hires, face_fix, hand_fix,
                vae_tiling: a.vae_tiling.unwrap_or(cfg.vae_tiling), circular_mode,
            };

            let emit_prog = {
                let (ctx_p, m, p, n, l) = (ctx.clone(), model_ui.clone(), prompt_ui.clone(), neg_ui.clone(), loras_ui);
                move |stage: String, step: u32, total: u32, preview: Option<String>| {
                    ctx_p.emit_activity(json!({
                        "active": true, "tool": "generate_image", "model": m, "prompt": p, "negativePrompt": n,
                        "loras": l, "hires": hires_ui, "faceFix": face_ui, "handFix": hand_ui,
                        "width": width, "height": height, "stage": stage, "step": step, "totalSteps": total, "previewB64": preview,
                    }));
                }
            };
            let on_detailer_progress = |p: DetailerCropProgress| {
                let stage = if !p.active {
                    "refining"
                } else if p.kind == "face" {
                    "refining faces"
                } else {
                    "refining hands"
                };
                let _ = ctx.app.emit("detailer-progress", p);
                emit_prog(stage.into(), 0, 0, None);
            };
            let on_detailer_step = |u: crate::pipeline::ProgressUpdate| {
                let _ = ctx.app.emit("detailer-step-progress", u);
            };
            emit_prog("starting".into(), 0, steps, None);
            let mut guard = McpActivityGuard::new(ctx, "generate_image");
            let res = run_full_generation_sync(
                &cfg,
                &base,
                &ctx.client,
                req,
                |u| emit_prog(u.stage, u.step, u.total_steps, u.preview_b64),
                Some(&on_detailer_progress),
                Some(&on_detailer_step),
            ).await;
            guard.disarm();
            match res {
                Ok((items, warnings)) => {
                    ctx.emit_activity(json!({ "active": false, "tool": "generate_image", "model": model_ui, "prompt": prompt_ui, "savedItems": items }));
                    if warnings.is_empty() { Ok(json!({ "images": items })) } else { Ok(json!({ "images": items, "warnings": warnings })) }
                }
                Err(e) => { ctx.emit_activity(json!({ "active": false, "tool": "generate_image", "error": e })); Err(e) }
            }
        }

        "refine_image" => {
            let base = ctx.engine_base_url().await?;
            if args.get("image_path").and_then(Value::as_str).is_none() {
                return Err("Missing required parameter 'image_path'".into());
            }
            let a: McpRefineArgs = serde_json::from_value(args.clone()).map_err(|e| format!("Invalid arguments: {e}"))?;
            let src = PathBuf::from(&a.image_path);
            if !src.exists() { return Err(format!("Image not found: {}", a.image_path)); }
            let upscaler = a.upscaler.as_deref().unwrap_or("");
            let (face_on, hand_on) = (a.face_fix.unwrap_or(false), a.hand_fix.unwrap_or(false));
            if !face_on && !hand_on && upscaler.is_empty() {
                return Err("Enable at least one of face_fix, hand_fix, or upscaler.".into());
            }
            let existing = crate::png_meta::read_meta_for_image(&src);
            let refine_model_ui = existing.as_ref().map_or("Refine", |m| m.model_label.as_str()).to_string();
            let refine_prompt_ui = a.prompt.as_deref().or_else(|| existing.as_ref().map(|m| m.prompt.as_str())).unwrap_or("Refining image via MCP...").to_string();
            ctx.emit_activity(json!({
                "active": true, "tool": "refine_image",
                "model": refine_model_ui,
                "prompt": refine_prompt_ui,
                "faceFix": face_on, "handFix": hand_on,
                "sourceFilePath": a.image_path,
                "stage": "refining", "step": 0, "totalSteps": 0,
            }));
            let mut guard = McpActivityGuard::new(ctx, "refine_image");

            let (mut model_label, mut recipe, mut slots) = (
                existing.as_ref().map_or_else(|| "upscale".into(), |m| m.model_label.clone()),
                existing.as_ref().map_or_else(|| "anima".into(), |m| m.recipe.clone()),
                existing.as_ref().map(|m| m.model_slots.clone()).unwrap_or_default(),
            );
            if face_on || hand_on {
                let models = fetch_resolved_models(&base, &ctx.client, &cfg.model_dirs, &cfg.model_arch_overrides).await?;
                let chosen = if let Some(req_m) = a.model.as_deref().filter(|s| !s.is_empty()) {
                    let needle = req_m.to_lowercase();
                    models.into_iter().find(|m| m.name.to_lowercase().contains(&needle))
                } else if !slots.is_empty() {
                    None
                } else {
                    models.iter().find(|m| m.family == "anima").or_else(|| models.first()).cloned()
                };
                if let Some(m) = chosen { (model_label, recipe, slots) = (m.name, m.recipe, m.slots); }
            }
            let denoise = a.denoising_strength.unwrap_or(0.38);
            let face_fix = face_on.then(|| {
                let mut o = DetailerOptions::default_with(true, 0.35, denoise, 16, 1.55, 768, 3);
                o.model = existing.as_ref().and_then(|m| m.face_fix.as_ref()?.model.clone()).or_else(|| installed_detailer_model(&cfg, "face"));
                o
            });
            let hand_fix = hand_on.then(|| {
                let mut o = DetailerOptions::default_with(true, 0.30, (denoise + 0.04).min(0.6), 18, 1.75, 768, 4);
                o.model = existing.as_ref().and_then(|m| m.hand_fix.as_ref()?.model.clone()).or_else(|| installed_detailer_model(&cfg, "hand"));
                o
            });
            ensure_engine_ready_for_model(&ctx.engine, &cfg, &ctx.client, "none", &slots).await?;
            let req_preview = match cfg.preview_mode.trim() {
                "none" => "none",
                "vae" => "vae",
                "tae" if slots.get("tae").is_some_and(|v| !v.trim().is_empty()) => "tae",
                _ => "proj",
            };
            let progress_path = a.image_path.clone();
            let active_stage = std::sync::Mutex::new("refining".to_string());
            let on_progress = |mut p: DetailerCropProgress| {
                p.file_path = progress_path.clone();
                let next_stage = if !p.active {
                    "refining"
                } else if p.kind == "face" {
                    "refining faces"
                } else {
                    "refining hands"
                };
                if let Ok(mut s) = active_stage.lock() {
                    *s = next_stage.to_string();
                }
                let _ = ctx.app.emit("detailer-progress", p);
                ctx.emit_activity(json!({
                    "active": true, "tool": "refine_image",
                    "model": refine_model_ui, "prompt": refine_prompt_ui,
                    "faceFix": face_on, "handFix": hand_on,
                    "sourceFilePath": progress_path,
                    "stage": next_stage, "step": 0, "totalSteps": 0,
                }));
            };
            let on_step = |u: crate::pipeline::ProgressUpdate| {
                let stage = active_stage.lock().map(|s| s.clone()).unwrap_or_else(|_| "refining".to_string());
                let _ = ctx.app.emit("detailer-step-progress", &u);
                ctx.emit_activity(json!({
                    "active": true, "tool": "refine_image",
                    "model": refine_model_ui, "prompt": refine_prompt_ui,
                    "faceFix": face_on, "handFix": hand_on,
                    "sourceFilePath": progress_path,
                    "stage": stage, "step": u.step, "totalSteps": u.total_steps,
                }));
            };
            let out = run_refine_pipeline(&cfg, &base, &ctx.client, RefineParams {
                file_path: Some(a.image_path), image_data_url: None, recipe, model_label, model_slots: slots,
                prompt: a.prompt.or_else(|| existing.as_ref().map(|m| m.prompt.clone())).unwrap_or_else(|| "masterpiece, best quality, detailed".into()),
                negative_prompt: a.negative_prompt.or_else(|| existing.as_ref().map(|m| m.negative_prompt.clone())).unwrap_or_else(|| "lowres, bad anatomy, bad hands, blurry".into()),
                prompt_layers: None, negative_prompt_layers: None, prompt_layer_joiner: None,
                cfg_scale: existing.as_ref().map_or(4.5, |m| m.cfg_scale),
                sampling_method: existing.as_ref().map_or_else(|| "euler".into(), |m| m.sampling_method.clone()),
                scheduler: existing.as_ref().map_or_else(|| "discrete".into(), |m| m.scheduler.clone()),
                clip_skip: existing.as_ref().map_or(-1, |m| m.clip_skip),
                seed: existing.as_ref().map_or(-1, |m| m.seed),
                loras: existing.as_ref().map(|m| m.loras.clone()).unwrap_or_default(),
                face_fix, hand_fix, upscaler: (!upscaler.is_empty()).then(|| upscaler.to_string()),
                upscale_tile_size: 128, delete_source: false, skip_if_unchanged: false, track_elapsed: false, preview: Some(req_preview.into()),
            }, Some(&on_progress), Some(&on_step)).await?;
            guard.disarm();
            ctx.emit_activity(json!({ "active": false, "tool": "refine_image", "savedItems": [out.item] }));
            Ok(json!({
                "image": out.item, "facesFixed": out.faces_fixed, "handsFixed": out.hands_fixed,
                "upscaledWith": if upscaler.is_empty() { Value::Null } else { json!(upscaler) },
            }))
        }

        _ => Err(format!("Unknown tool: {name}")),
    }
}

async fn handle_jsonrpc(ctx: &McpServerContext, req: Value) -> Option<Value> {
    let id = req.get("id").cloned()?;
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(json!({}));
    let body = match method {
        "initialize" => json!({ "result": {
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or("2025-03-26"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "sngtoo", "version": env!("CARGO_PKG_VERSION") }
        }}),
        "ping" => json!({ "result": {} }),
        "tools/list" => json!({ "result": { "tools": tool_definitions() } }),
        "tools/call" => {
            let tool = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match handle_tool_call(ctx, tool, &args).await {
                Ok(res) => json!({ "result": { "content": [{ "type": "text", "text": serde_json::to_string_pretty(&res).unwrap_or_default() }] } }),
                Err(err) => json!({ "result": { "isError": true, "content": [{ "type": "text", "text": err }] } }),
            }
        }
        _ => json!({ "error": { "code": -32601, "message": format!("Method not found: {method}") } }),
    };
    let mut obj = body.as_object().cloned().unwrap_or_default();
    obj.insert("jsonrpc".into(), json!("2.0"));
    obj.insert("id".into(), id);
    Some(Value::Object(obj))
}

const ALLOWED_APP_ORIGINS: &[&str] = &["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
#[cfg(debug_assertions)]
const ALLOWED_DEV_ORIGINS: &[&str] = &["http://localhost:1420", "http://127.0.0.1:1420"];

fn is_allowed_origin(origin: &str) -> bool {
    let t = origin.trim().trim_end_matches('/');
    if ALLOWED_APP_ORIGINS.iter().any(|a| t.eq_ignore_ascii_case(a)) { return true; }
    #[cfg(debug_assertions)]
    if ALLOWED_DEV_ORIGINS.iter().any(|a| t.eq_ignore_ascii_case(a)) { return true; }
    false
}

fn is_allowed_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    let host_only = if h.starts_with('[') {
        match h.find(']') { Some(end) => &h[..=end], None => return false }
    } else {
        h.rfind(':').map_or(h.as_str(), |i| &h[..i])
    };
    matches!(host_only, "127.0.0.1" | "localhost" | "[::1]")
}

fn build_response(status: StatusCode, body: Option<&Value>, cors_origin: Option<&str>) -> Response<Full<Bytes>> {
    let mut b = Response::builder().status(status).header("Vary", "Origin");
    if let Some(o) = cors_origin {
        b = b.header("Access-Control-Allow-Origin", o)
            .header("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id")
            .header("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
    }
    if let Some(v) = body {
        b = b.header("Content-Type", "application/json");
        b.body(Full::new(Bytes::from(serde_json::to_vec(v).unwrap_or_default()))).unwrap()
    } else {
        b.body(Full::new(Bytes::new())).unwrap()
    }
}

async fn handle_http(req: Request<Incoming>, ctx: McpServerContext) -> Result<Response<Full<Bytes>>, hyper::Error> {
    let (path, method) = (req.uri().path(), req.method().clone());
    if !req.headers().get("host").and_then(|v| v.to_str().ok()).is_some_and(is_allowed_host) {
        return Ok(build_response(StatusCode::FORBIDDEN, Some(&json!({ "error": "Forbidden: invalid Host header" })), None));
    }
    let cors_origin = match req.headers().get("origin") {
        Some(v) => match v.to_str() {
            Ok(o) if is_allowed_origin(o) => Some(o.trim().trim_end_matches('/').to_string()),
            _ => return Ok(build_response(StatusCode::FORBIDDEN, Some(&json!({ "error": "Forbidden: invalid Origin header" })), None)),
        },
        None => None,
    };
    let cors = cors_origin.as_deref();
    if method == Method::OPTIONS { return Ok(build_response(StatusCode::NO_CONTENT, None, cors)); }
    if path != "/mcp" && path != "/" {
        return Ok(build_response(StatusCode::NOT_FOUND, Some(&json!({ "error": "Not found. Use POST /mcp." })), cors));
    }
    match method {
        Method::DELETE => Ok(build_response(StatusCode::OK, None, cors)),
        Method::GET => Ok(build_response(StatusCode::METHOD_NOT_ALLOWED, None, cors)),
        Method::POST => {
            let Ok(collected) = Limited::new(req.into_body(), 16 * 1024 * 1024).collect().await else {
                return Ok(build_response(StatusCode::PAYLOAD_TOO_LARGE, Some(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32000, "message": "Request body too large" } })), cors));
            };
            let parsed: Value = match serde_json::from_slice(&collected.to_bytes()) {
                Ok(v) => v,
                Err(e) => return Ok(build_response(StatusCode::BAD_REQUEST, Some(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": format!("Parse error: {e}") } })), cors)),
            };
            if let Some(batch) = parsed.as_array() {
                let mut resps = Vec::new();
                for item in batch { if let Some(r) = handle_jsonrpc(&ctx, item.clone()).await { resps.push(r); } }
                if resps.is_empty() { Ok(build_response(StatusCode::ACCEPTED, None, cors)) }
                else { Ok(build_response(StatusCode::OK, Some(&Value::Array(resps)), cors)) }
            } else if let Some(resp) = handle_jsonrpc(&ctx, parsed).await {
                Ok(build_response(StatusCode::OK, Some(&resp), cors))
            } else {
                Ok(build_response(StatusCode::ACCEPTED, None, cors))
            }
        }
        _ => Ok(build_response(StatusCode::METHOD_NOT_ALLOWED, None, cors)),
    }
}

struct McpRunning {
    port: u16,
    shutdown: tokio::sync::watch::Sender<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
pub struct McpController {
    ctx: Option<McpServerContext>,
    running: Option<McpRunning>,
    last_error: Option<String>,
}

pub type SharedMcpController = Arc<Mutex<McpController>>;

impl McpController {
    pub fn set_context(&mut self, ctx: McpServerContext) { self.ctx = Some(ctx); }
    pub fn is_running(&self) -> bool { self.running.is_some() }
    pub fn last_error(&self) -> Option<String> { self.last_error.clone() }

    pub async fn sync_with_config(&mut self) -> Result<(), String> {
        let Some(ctx) = self.ctx.clone() else { return Err("MCP server is not initialized yet".into()); };
        let (enabled, port) = { let c = ctx.config.lock().await; (c.mcp_enabled, c.mcp_port) };
        if !enabled { self.stop(&ctx).await; self.last_error = None; return Ok(()); }
        if self.running.as_ref().is_some_and(|r| r.port == port) { return Ok(()); }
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
        ctx.engine.lock().await.push_log(format!("[sngtoo] MCP HTTP server listening on http://127.0.0.1:{port}/mcp"));
        let (shutdown, rx) = tokio::sync::watch::channel(false);
        let task = tauri::async_runtime::spawn(accept_loop(listener, ctx, rx));
        self.running = Some(McpRunning { port, shutdown, task });
        self.last_error = None;
        Ok(())
    }

    async fn stop(&mut self, ctx: &McpServerContext) {
        if let Some(r) = self.running.take() {
            let _ = r.shutdown.send(true);
            let _ = r.task.await;
            ctx.engine.lock().await.push_log(format!("[sngtoo] MCP HTTP server on port {} stopped", r.port));
        }
    }
}

async fn accept_loop(listener: TcpListener, ctx: McpServerContext, mut shutdown_rx: tokio::sync::watch::Receiver<bool>) {
    loop {
        let stream = tokio::select! {
            res = listener.accept() => match res { Ok((s, _)) => s, Err(_) => continue },
            _ = shutdown_rx.wait_for(|stop| *stop) => break,
        };
        let (ctx_c, mut rx) = (ctx.clone(), shutdown_rx.clone());
        tokio::spawn(async move {
            let svc = service_fn(move |req| handle_http(req, ctx_c.clone()));
            tokio::select! { _ = http1::Builder::new().serve_connection(TokioIo::new(stream), svc) => {} _ = rx.wait_for(|stop| *stop) => {} }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{is_allowed_host, is_allowed_origin, tool_definitions, PendingRequest};

    #[test]
    fn workspace_tools_args_and_guard() {
        let names: Vec<String> = tool_definitions().as_array().unwrap().iter()
            .filter_map(|t| t.get("name").and_then(|v| v.as_str()).map(String::from))
            .collect();
        for expected in ["get_workspace_state", "set_prompt", "set_loras", "set_generation_params"] {
            assert!(names.iter().any(|n| n == expected), "missing tool {expected}");
        }

        let pending: std::sync::Mutex<std::collections::HashMap<u64, tokio::sync::oneshot::Sender<Result<serde_json::Value, String>>>> = Default::default();
        let (tx, _rx) = tokio::sync::oneshot::channel::<Result<serde_json::Value, String>>();
        pending.lock().unwrap().insert(7, tx);
        {
            let _guard = PendingRequest { pending: &pending, id: 7 };
            assert!(pending.lock().unwrap().contains_key(&7));
        }
        assert!(pending.lock().unwrap().is_empty());

        let gen: super::McpGenerateArgs = serde_json::from_value(serde_json::json!({
            "prompt": "1girl",
            "loras": null,
            "hires_fix": null,
            "face_fix": null,
            "hand_fix": null,
        })).expect("generate args should accept nulls");
        assert!(gen.loras.is_none() && gen.hires_fix.is_none());

        let gen_lora: super::McpGenerateArgs = serde_json::from_value(serde_json::json!({
            "prompt": "1girl",
            "loras": [{ "path": "a.safetensors", "multiplier": null, "enabled": null }],
        })).expect("lora arg should accept nulls");
        assert_eq!(gen_lora.loras.unwrap().len(), 1);

        let ref_args: super::McpRefineArgs = serde_json::from_value(serde_json::json!({
            "image_path": "a.png",
            "face_fix": null,
            "hand_fix": null,
        })).expect("refine args should accept nulls");
        assert!(ref_args.face_fix.is_none() && ref_args.hand_fix.is_none());
    }

    #[test]
    fn validates_origins_and_host_headers() {
        for o in ["https://evil.example", "http://evil.example:17861", "null", "http://localhost:3000"] {
            assert!(!is_allowed_origin(o));
        }
        for o in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"] {
            assert!(is_allowed_origin(o));
        }
        assert_eq!(is_allowed_origin("http://localhost:1420"), cfg!(debug_assertions));
        for h in ["127.0.0.1:17861", "localhost:17861", "LOCALHOST", "[::1]:17861"] { assert!(is_allowed_host(h)); }
        for h in ["evil.example:17861", "127.0.0.1.evil.example", ""] { assert!(!is_allowed_host(h)); }
    }
}
