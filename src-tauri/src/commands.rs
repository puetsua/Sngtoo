use crate::config::AppConfig;
use crate::detailer::{
    detailer_model_catalog, detect_detailer_crops, DetailerCrop, DetailerCropProgress,
    DetailerModelInfo, DetailerOptions,
};
use crate::engine::{ensure_engine_ready_for_model, start_engine, stop_engine, EngineState, ServerStatus};
use crate::pipeline::{
    attach_detected_arch, decode_data_url_image, resolve_seed, run_refine_pipeline, save_png_and_meta,
    GalleryItem, GenerateRequest, GenerationMeta, LoraSelection, PromptLayer, RefineParams,
};
use crate::project::{
    find_launch_sngtoo_file, pick_open_sngtoo_dialog, pick_sngtoo_dialog, read_session_document, read_sngtoo_document,
    sngtoo_file_stamp, write_session_document, write_sngtoo_document, SngtooFilePayload,
    SngtooFileStamp,
};
use crate::util::get_json;
use base64::Engine as _;
use chrono::Local;
use image::GenericImageView;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

pub struct AppState {
    pub config: Arc<Mutex<AppConfig>>,
    pub engine: Arc<Mutex<EngineState>>,
    pub client: reqwest::Client,
    pub pending_meta: Arc<Mutex<HashMap<String, GenerationMeta>>>,
    pub saved_jobs: Arc<Mutex<HashMap<String, (Vec<GalleryItem>, Vec<String>)>>>,
    pub saving_jobs: Arc<Mutex<HashSet<String>>>,
    pub mcp: crate::mcp::SharedMcpController,
    pub mcp_workspace: crate::mcp::SharedWorkspaceBridge,
    pub startup_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogResponse {
    pub recipes: Value,
    pub files: Value,
    pub capabilities: Value,
    pub model_status: Value,
    pub detectors_ready: DetectorsReady,
    pub preprocessors_ready: crate::preprocessors::PreprocessorsStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectorsReady { pub face: bool, pub hand: bool }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerModelsResponse { pub dir: String, pub models: Vec<DetailerModelInfo> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaesdModelsResponse { pub dir: String, pub models: Vec<crate::taesd_convert::TaesdCatalogEntry> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollJobResponse {
    pub raw: Value,
    pub saved_items: Vec<GalleryItem>,
    pub save_errors: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefineRequest {
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub image_data_url: Option<String>,
    pub recipe: String,
    pub model_label: String,
    pub model_slots: HashMap<String, String>,
    pub prompt: String,
    pub negative_prompt: String,
    #[serde(default)]
    pub prompt_layers: Option<Vec<PromptLayer>>,
    #[serde(default)]
    pub negative_prompt_layers: Option<Vec<PromptLayer>>,
    #[serde(default)]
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
    pub upscale_tile_size: Option<u32>,
    #[serde(default)]
    pub delete_source: bool,
    #[serde(default)]
    pub skip_if_unchanged: bool,
    #[serde(default)]
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DetailerStepProgress {
    stage: String,
    step: u32,
    total_steps: u32,
    preview_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefineResponse {
    pub item: GalleryItem,
    pub faces_fixed: usize,
    pub hands_fixed: usize,
    pub upscaled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectDetailerCropsRequest {
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub image_data_url: Option<String>,
    pub face_fix: Option<DetailerOptions>,
    pub hand_fix: Option<DetailerOptions>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectDetailerCropsResponse {
    pub file_path: String,
    pub width: u32,
    pub height: u32,
    pub crops: Vec<DetailerCrop>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    pub enabled: bool,
    pub running: bool,
    pub error: Option<String>,
    pub url: String,
    pub snippet: String,
    pub tools: Vec<String>,
}

async fn engine_base_url(state: &State<'_, AppState>) -> Result<String, String> {
    let eng = state.engine.lock().await;
    if eng.state != "ready" {
        return Err(format!("Engine is not ready (state: {})", eng.state));
    }
    Ok(format!("http://127.0.0.1:{}", eng.port))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub version: String,
    pub git_hash: String,
    pub is_dev: bool,
}

#[tauri::command]
pub fn get_build_info() -> BuildInfo {
    let is_dev = cfg!(debug_assertions) || env!("SNGTOO_DEV_BUILD") == "1";
    let version = if is_dev {
        env!("SNGTOO_DEV_VERSION")
    } else {
        env!("CARGO_PKG_VERSION")
    };
    BuildInfo {
        version: version.to_string(),
        git_hash: env!("SNGTOO_GIT_HASH").to_string(),
        is_dev,
    }
}

#[tauri::command]
pub fn mcp_workspace_response(state: State<'_, AppState>, request_id: u64, ok: bool, data: Option<Value>, error: Option<String>) -> Result<(), String> {
    state.mcp_workspace.respond(request_id, ok, data, error);
    Ok(())
}

#[tauri::command]
pub async fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    Ok(state.config.lock().await.clone())
}

#[tauri::command]
pub async fn get_startup_warning(state: State<'_, AppState>) -> Result<Option<String>, String> {
    Ok(state.startup_warning.clone())
}

#[tauri::command]
pub async fn take_pending_open_files() -> Result<Vec<String>, String> {
    Ok(crate::take_pending_open_files())
}

#[tauri::command]
pub async fn save_config(state: State<'_, AppState>, mut config: AppConfig, restart: bool) -> Result<ServerStatus, String> {
    {
        let mut g = state.config.lock().await;
        config.recent_files = g.recent_files.clone();
        config.sidebar_width = g.sidebar_width;
        config.filmstrip_collapsed = g.filmstrip_collapsed;
        config.merged_preview_only = g.merged_preview_only;
        config.lora_browser_left_open = g.lora_browser_left_open;
        config.lora_browser_right_open = g.lora_browser_right_open;
        config.preview_mode = g.preview_mode.clone();
        config.lora_favorites = g.lora_favorites.clone();
        config.lora_recent = g.lora_recent.clone();
        config.lora_covers = g.lora_covers.clone();
        config.steps = g.steps;
        config.cfg_scale = g.cfg_scale;
        config.sampling_method = g.sampling_method.clone();
        config.scheduler = g.scheduler.clone();
        config.clip_skip = g.clip_skip;
        config.model_arch_overrides = g.model_arch_overrides.clone();
        config.save()?;
        *g = config.clone();
    }
    let _ = state.mcp.lock().await.sync_with_config().await;
    if restart { start_engine(&state.engine, &config, &state.client).await } else { Ok(state.engine.lock().await.snapshot()) }
}

#[tauri::command]
pub async fn get_server_status(state: State<'_, AppState>) -> Result<ServerStatus, String> {
    Ok(state.engine.lock().await.snapshot())
}

#[tauri::command]
pub async fn restart_server(state: State<'_, AppState>) -> Result<ServerStatus, String> {
    let cfg = state.config.lock().await.clone();
    start_engine(&state.engine, &cfg, &state.client).await
}

#[tauri::command]
pub async fn get_model_status(state: State<'_, AppState>) -> Result<Value, String> {
    let base = engine_base_url(&state).await?;
    get_json(&state.client, &format!("{base}/sdcpp/v1/models/status")).await
}

#[tauri::command]
pub async fn unload_model(state: State<'_, AppState>) -> Result<ServerStatus, String> {
    restart_server(state).await
}

#[tauri::command]
pub async fn prepare_for_update(state: State<'_, AppState>) -> Result<(), String> {
    stop_engine(&state.engine).await;
    Ok(())
}

#[tauri::command]
pub async fn get_logs(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    Ok(state.engine.lock().await.logs.iter().cloned().collect())
}

async fn build_mcp_info(state: &State<'_, AppState>) -> McpInfo {
    let (running, error) = { let c = state.mcp.lock().await; (c.is_running(), c.last_error()) };
    let cfg = state.config.lock().await;
    let url = format!("http://127.0.0.1:{}/mcp", cfg.mcp_port);
    let snippet = format!("{{\n  \"mcpServers\": {{\n    \"sngtoo\": {{\n      \"url\": \"{url}\"\n    }}\n  }}\n}}");
    let tools = crate::mcp::tool_definitions().as_array().into_iter().flatten()
        .filter_map(|t| t.get("name")?.as_str().map(String::from)).collect();
    McpInfo { enabled: cfg.mcp_enabled, running, error, url, snippet, tools }
}

#[tauri::command]
pub async fn get_mcp_info(state: State<'_, AppState>) -> Result<McpInfo, String> {
    Ok(build_mcp_info(&state).await)
}

#[tauri::command]
pub async fn set_mcp_enabled(state: State<'_, AppState>, enabled: bool) -> Result<McpInfo, String> {
    { let mut cfg = state.config.lock().await; cfg.mcp_enabled = enabled; cfg.save()?; }
    let _ = state.mcp.lock().await.sync_with_config().await;
    Ok(build_mcp_info(&state).await)
}

#[tauri::command]
pub async fn get_catalog(state: State<'_, AppState>) -> Result<CatalogResponse, String> {
    let base = engine_base_url(&state).await?;
    let c = &state.client;
    let (recipes, files, capabilities, model_status) = tokio::try_join!(
        get_json(c, format!("{base}/sdcpp/v1/recipes")),
        get_json(c, format!("{base}/sdcpp/v1/model-files")),
        get_json(c, format!("{base}/sdcpp/v1/capabilities")),
        get_json(c, format!("{base}/sdcpp/v1/models/status")),
    )?;
    let cfg = state.config.lock().await.clone();
    let mut files = files;
    attach_detected_arch(&mut files, &cfg.model_dirs);
    let models = detailer_model_catalog(&cfg.detectors_dir());
    let detectors_ready = DetectorsReady {
        face: models.iter().any(|m| m.kind == "face" && m.installed),
        hand: models.iter().any(|m| m.kind == "hand" && m.installed),
    };
    Ok(CatalogResponse { recipes, files, capabilities, model_status, detectors_ready, preprocessors_ready: crate::preprocessors::status(&cfg) })
}

#[tauri::command]
pub async fn refresh_catalog(state: State<'_, AppState>) -> Result<CatalogResponse, String> {
    let (model_dirs, taesd_dir) = {
        let cfg = state.config.lock().await;
        (cfg.model_dirs.clone(), cfg.taesd_dir.clone())
    };
    let cache_root = AppConfig::resolve_base_dir().join("cache").join("taesd");
    let _ = tokio::task::spawn_blocking(move || crate::taesd_convert::sync_taesd_cache_with_override(&model_dirs, &taesd_dir, &cache_root)).await;
    let base = engine_base_url(&state).await?;
    let _ = state.client.post(format!("{base}/sdcpp/v1/models/refresh")).send().await;
    get_catalog(state).await
}

#[tauri::command]
pub async fn get_lora_index(state: State<'_, AppState>, force: Option<bool>) -> Result<crate::lora::LoraIndex, String> {
    let cfg = state.config.lock().await.clone();
    let engine_loras = match engine_base_url(&state).await {
        Ok(base) => get_json::<Value>(&state.client, &format!("{base}/sdcpp/v1/capabilities")).await
            .ok().and_then(|c| c.get("loras")?.as_array().cloned()).unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let force = force.unwrap_or(false);
    tokio::task::spawn_blocking(move || crate::lora::build_index(&cfg, &engine_loras, force))
        .await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_lora_thumbnail(state: State<'_, AppState>, path: String) -> Result<Option<String>, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || crate::lora::get_thumbnail_data_url(&cfg, &path))
        .await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_lora_favorite(state: State<'_, AppState>, path: String, favorite: bool) -> Result<Vec<String>, String> {
    let mut cfg = state.config.lock().await;
    let key = crate::lora::normalize_key(&path);
    cfg.lora_favorites.retain(|p| crate::lora::normalize_key(p) != key);
    if favorite { cfg.lora_favorites.push(path); }
    cfg.save()?;
    Ok(cfg.lora_favorites.clone())
}

#[tauri::command]
pub async fn set_lora_cover(state: State<'_, AppState>, path: String, cover_path: Option<String>) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    let mut next_cover = None;
    if let Some(cover) = cover_path.filter(|c| !c.trim().is_empty()) {
        let cover_path = PathBuf::from(cover.trim());
        if !cover_path.is_file() {
            return Err(format!("Image file not found: {}", cover_path.display()));
        }
        let bytes = std::fs::read(&cover_path).map_err(|e| format!("Failed to read image: {e}"))?;
        image::load_from_memory(&bytes).map_err(|e| format!("Unsupported or invalid image: {e}"))?;
        next_cover = Some(cover_path.to_string_lossy().to_string());
    }
    let keys = crate::lora::cover_keys(&cfg, &path, "");
    cfg.lora_covers.retain(|k, _| !keys.contains(&crate::lora::normalize_key(k)));
    if let Some(cover) = next_cover {
        cfg.lora_covers.insert(crate::lora::normalize_key(&path), cover);
    }
    cfg.save()
}

#[tauri::command]
pub async fn pick_lora_cover_path(window: tauri::Window, title: String) -> Result<Option<String>, String> {
    #[cfg(windows)]
    let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let hwnd = 0isize;
    let _ = &window;
    tauri::async_runtime::spawn_blocking(move || crate::project::pick_image_dialog(hwnd, &title))
        .await.map_err(|e| format!("Dialog task failed: {e}"))?
}

#[tauri::command]
pub async fn get_lora_civitai_info(state: State<'_, AppState>, path: String) -> Result<Option<crate::civitai::CivitaiInfo>, String> {
    let cfg = state.config.lock().await.clone();
    if !cfg.civitai_enabled { return Ok(None); }
    crate::civitai::get_info(&cfg, &state.client, &path).await
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) || !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http(s) URLs are allowed".into());
    }
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let verb: Vec<u16> = "open\0".encode_utf16().collect();
        let target: Vec<u16> = trimmed.encode_utf16().chain(std::iter::once(0)).collect();
        let code = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), 1) } as isize;
        return if code <= 32 { Err(format!("Failed to open URL (ShellExecuteW returned {code})")) } else { Ok(()) };
    }
    #[cfg(target_os = "macos")]
    { std::process::Command::new("open").arg(trimmed).spawn().map_err(|e| e.to_string())?; return Ok(()); }
    #[cfg(all(unix, not(target_os = "macos")))]
    { std::process::Command::new("xdg-open").arg(trimmed).spawn().map_err(|e| e.to_string())?; return Ok(()); }
    #[allow(unreachable_code)]
    Err("Unsupported platform".into())
}

#[tauri::command]
pub async fn submit_generation(state: State<'_, AppState>, mut req: GenerateRequest) -> Result<Value, String> {
    req.prepare()?;
    let cfg = state.config.lock().await.clone();
    ensure_engine_ready_for_model(&state.engine, &cfg, &state.client, &req.circular_mode, &req.model_slots).await?;
    let base = engine_base_url(&state).await?;
    let actual_seed = resolve_seed(req.seed);
    let payload = crate::dgl_schedule::submit_generation_job(&cfg, &base, &state.client, &req, actual_seed).await?;

    let Some(job_id) = payload.get("id").and_then(Value::as_str) else {
        return Err("sd-server accepted the generation request but returned no job id; the job cannot be tracked. Restart the engine and try again.".into());
    };
    let used_loras: Vec<String> = req.loras.iter().filter(|l| l.enabled && l.multiplier.abs() > 0.001).map(|l| l.path.clone()).collect();
    if !used_loras.is_empty() {
        let mut cfg_mut = state.config.lock().await;
        crate::lora::record_recent(&mut cfg_mut, &used_loras);
        let _ = cfg_mut.save();
    }
    let meta = GenerationMeta::from_request(&req, actual_seed, req.width, req.height, None, 0, 0);
    state.pending_meta.lock().await.insert(job_id.to_string(), meta);
    Ok(payload)
}

#[tauri::command]
pub async fn poll_job(state: State<'_, AppState>, job_id: String) -> Result<PollJobResponse, String> {
    let base = engine_base_url(&state).await?;
    let resp = state.client.get(format!("{base}/sdcpp/v1/jobs/{job_id}")).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let st = resp.status();
        return Err(format!("Engine job poll failed (HTTP {st}): {}", resp.text().await.unwrap_or_default()));
    }
    let raw: Value = resp.json().await.map_err(|e| e.to_string())?;
    let status = raw.get("status").and_then(Value::as_str).unwrap_or("");
    if !matches!(status, "queued" | "loading" | "generating" | "running" | "completed" | "failed" | "cancelled") {
        return Err(format!("Unknown engine job status: {status:?}"));
    }

    let (mut saved_items, mut save_errors) = (Vec::new(), Vec::new());
    if status == "completed" {
        {
            if let Some((items, errors)) = state.saved_jobs.lock().await.get(&job_id) {
                return Ok(PollJobResponse { raw, saved_items: items.clone(), save_errors: errors.clone() });
            }
            if !state.saving_jobs.lock().await.insert(job_id.clone()) {
                let mut pending = raw;
                pending["status"] = Value::String("generating".into());
                return Ok(PollJobResponse { raw: pending, saved_items, save_errors });
            }
        }
        let (output_dir, filename_template) = { let c = state.config.lock().await; (c.output_dir.clone(), c.filename_template.clone()) };
        let mut meta = state.pending_meta.lock().await.remove(&job_id);
        if let (Some(m), Some(s), Some(c)) = (meta.as_mut(), raw.get("started").and_then(Value::as_u64), raw.get("completed").and_then(Value::as_u64)) {
            if c >= s { m.elapsed_ms = Some(c - s); }
        }
        let images = crate::dgl_schedule::extract_job_image_b64s(&raw);
        if images.is_empty() {
            save_errors.push("Generation completed with no images".into());
        }
        for (idx, b64) in images.iter().enumerate() {
            let bytes = match base64::engine::general_purpose::STANDARD.decode(b64) {
                Ok(b) => b,
                Err(e) => { save_errors.push(format!("Image {idx}: failed to decode: {e}")); continue; }
            };
            let dims = image::load_from_memory(&bytes).ok().map(|im| (im.width(), im.height()));
            let item_meta = meta.as_ref().map(|m| {
                let mut c = m.clone();
                c.seed = m.seed.wrapping_add(idx as i64);
                if let Some((w, h)) = dims { (c.width, c.height) = (w, h); }
                c
            });
            match save_png_and_meta(&output_dir, &filename_template, &bytes, item_meta, &idx.to_string()) {
                Ok(item) => saved_items.push(item),
                Err(e) => save_errors.push(format!("Image {idx}: failed to save: {e}")),
            }
        }
        if !(saved_items.is_empty() && !save_errors.is_empty()) {
            state.saved_jobs.lock().await.insert(job_id.clone(), (saved_items.clone(), save_errors.clone()));
        }
        state.saving_jobs.lock().await.remove(&job_id);
    } else if matches!(status, "failed" | "cancelled") {
        state.pending_meta.lock().await.remove(&job_id);
    }
    Ok(PollJobResponse { raw, saved_items, save_errors })
}

#[tauri::command]
pub async fn cancel_job(state: State<'_, AppState>, job_id: String) -> Result<Value, String> {
    let base = engine_base_url(&state).await?;
    let resp = state.client.post(format!("{base}/sdcpp/v1/jobs/{job_id}/cancel")).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let st = resp.status();
        return Err(format!("Cancel job failed (HTTP {st}): {}", resp.text().await.unwrap_or_default()));
    }
    resp.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn detect_detailer_crops_cmd(state: State<'_, AppState>, req: DetectDetailerCropsRequest) -> Result<DetectDetailerCropsResponse, String> {
    let cfg = state.config.lock().await.clone();
    let fp = req.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let img = match (fp, req.image_data_url.as_deref().map(str::trim).filter(|s| !s.is_empty())) {
        (Some(p), _) => {
            let src_path = PathBuf::from(p);
            if !src_path.exists() { return Err(format!("Source image not found: {}", src_path.display())); }
            image::open(&src_path).map_err(|e| format!("Failed to open {}: {e}", src_path.display()))?
        }
        (None, Some(data_url)) => decode_data_url_image(data_url)?,
        (None, None) => return Err("Missing source image (filePath or imageDataUrl required).".into()),
    };
    let (width, height) = img.dimensions();
    let mut kinds = Vec::new();
    if let Some(f) = req.face_fix.as_ref().filter(|o| o.enabled) { kinds.push(("face", f)); }
    if let Some(h) = req.hand_fix.as_ref().filter(|o| o.enabled) { kinds.push(("hand", h)); }
    let crops = detect_detailer_crops(&img, &cfg, &kinds).await?;
    Ok(DetectDetailerCropsResponse { file_path: fp.unwrap_or_default().to_string(), width, height, crops })
}

#[tauri::command]
pub async fn refine_image(app: AppHandle, state: State<'_, AppState>, req: RefineRequest) -> Result<RefineResponse, String> {
    let cfg = state.config.lock().await.clone();
    ensure_engine_ready_for_model(&state.engine, &cfg, &state.client, "none", &req.model_slots).await?;
    let base = engine_base_url(&state).await?;
    let progress_path = req.file_path.clone().unwrap_or_default();
    let on_progress = |mut p: DetailerCropProgress| {
        p.file_path = progress_path.clone();
        let _ = app.emit("detailer-progress", p);
    };
    let on_step = |u: crate::pipeline::ProgressUpdate| {
        let _ = app.emit("detailer-step-progress", DetailerStepProgress {
            stage: u.stage,
            step: u.step,
            total_steps: u.total_steps,
            preview_b64: u.preview_b64,
        });
    };
    let out = run_refine_pipeline(&cfg, &base, &state.client, RefineParams {
        file_path: req.file_path, image_data_url: req.image_data_url, recipe: req.recipe, model_label: req.model_label, model_slots: req.model_slots,
        prompt: req.prompt, negative_prompt: req.negative_prompt, prompt_layers: req.prompt_layers,
        negative_prompt_layers: req.negative_prompt_layers, prompt_layer_joiner: req.prompt_layer_joiner,
        cfg_scale: req.cfg_scale, sampling_method: req.sampling_method, scheduler: req.scheduler,
        clip_skip: req.clip_skip, seed: req.seed, loras: req.loras, face_fix: req.face_fix, hand_fix: req.hand_fix,
        upscaler: req.upscaler, upscale_tile_size: req.upscale_tile_size.unwrap_or(128),
        delete_source: req.delete_source, skip_if_unchanged: req.skip_if_unchanged, track_elapsed: true,
        preview: req.preview,
    }, Some(&on_progress), Some(&on_step)).await?;
    Ok(RefineResponse { item: out.item, faces_fixed: out.faces_fixed, hands_fixed: out.hands_fixed, upscaled: out.upscaled_with.is_some() })
}

#[tauri::command]
pub async fn list_gallery(state: State<'_, AppState>) -> Result<Vec<GalleryItem>, String> {
    list_gallery_dir(&state.config.lock().await.output_dir, 200)
}

fn collect_gallery_recursive(root: &Path, dir: &Path, entries: &mut Vec<(std::time::SystemTime, GalleryItem)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        if path.is_dir() { collect_gallery_recursive(root, &path, entries); continue; }
        let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if fname.starts_with("_tmp_") || !matches!(ext.as_str(), "png" | "webp" | "jpg" | "jpeg") { continue; }
        let mtime = entry.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
        let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        let meta = crate::png_meta::read_meta_for_image(&path);
        let created_at = meta.as_ref().map_or_else(|| chrono::DateTime::<Local>::from(mtime).to_rfc3339(), |m| m.created_at.clone());
        entries.push((mtime, GalleryItem { id: rel, file_path: path.to_string_lossy().into(), file_name: fname.into(), created_at, meta }));
    }
}

pub fn list_gallery_dir(output_dir: &str, limit: usize) -> Result<Vec<GalleryItem>, String> {
    let dir = PathBuf::from(output_dir);
    if !dir.exists() { return Ok(Vec::new()); }
    let mut entries = Vec::new();
    collect_gallery_recursive(&dir, &dir, &mut entries);
    entries.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(entries.into_iter().take(limit).map(|(_, item)| item).collect())
}

#[tauri::command]
pub async fn delete_gallery_item(state: State<'_, AppState>, file_path: String) -> Result<(), String> {
    let canon_out = std::fs::canonicalize(&state.config.lock().await.output_dir).map_err(|e| e.to_string())?;
    let canon_target = std::fs::canonicalize(&file_path).map_err(|e| e.to_string())?;
    if !canon_target.starts_with(&canon_out) {
        return Err("Refusing to delete file outside output directory".into());
    }
    std::fs::remove_file(&canon_target).map_err(|e| format!("Failed to delete {}: {e}", canon_target.display()))?;
    let _ = std::fs::remove_file(canon_target.with_extension("json"));
    Ok(())
}

#[tauri::command]
pub async fn remove_background(state: State<'_, AppState>, image: String) -> Result<String, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || crate::preprocessors::run_bg_removal(&cfg, &image))
        .await.map_err(|e| format!("Background removal thread failed: {e}"))?
}

#[tauri::command]
pub async fn generate_depth_map(state: State<'_, AppState>, image: String) -> Result<String, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || crate::preprocessors::run_depth_map(&cfg, &image))
        .await.map_err(|e| format!("Depth map thread failed: {e}"))?
}

#[tauri::command]
pub async fn get_preprocessors_status(state: State<'_, AppState>) -> Result<crate::preprocessors::PreprocessorsStatus, String> {
    Ok(crate::preprocessors::status(&*state.config.lock().await))
}

#[tauri::command]
pub async fn inspect_image_meta(image: Option<String>, file_path: Option<String>) -> Result<Option<GenerationMeta>, String> {
    tokio::task::spawn_blocking(move || {
        if let Some(p) = file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(crate::png_meta::read_meta_for_image(Path::new(p)));
        }
        let bytes = crate::preprocessors::load_image_bytes(image.as_deref(), None)?;
        Ok(crate::png_meta::read_meta_from_bytes(&bytes))
    })
    .await
    .map_err(|e| format!("Metadata inspection thread failed: {e}"))?
}

#[tauri::command]
pub async fn interrogate_image(
    state: State<'_, AppState>,
    image: Option<String>,
    file_path: Option<String>,
) -> Result<crate::preprocessors::Wd14TaggerResult, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || {
        let bytes = crate::preprocessors::load_image_bytes(image.as_deref(), file_path.as_deref())?;
        crate::preprocessors::run_wd14_tagger(&cfg, &bytes)
    })
    .await
    .map_err(|e| format!("WD14 tagger thread failed: {e}"))?
}

#[tauri::command]
pub async fn download_wd14_model(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<crate::preprocessors::PreprocessorsStatus, String> {
    let (client, cfg) = {
        let cfg = state.config.lock().await.clone();
        (state.client.clone(), cfg)
    };
    crate::preprocessors::download_wd14_model(&client, &cfg, move |p| {
        let _ = app.emit("wd14-download-progress", p);
    })
    .await
}

#[tauri::command]
pub async fn get_detailer_models(state: State<'_, AppState>) -> Result<DetailerModelsResponse, String> {
    let dir = state.config.lock().await.detectors_dir();
    Ok(DetailerModelsResponse { models: detailer_model_catalog(&dir), dir: dir.to_string_lossy().into() })
}

#[tauri::command]
pub async fn get_taesd_models(state: State<'_, AppState>) -> Result<TaesdModelsResponse, String> {
    let cfg = state.config.lock().await.clone();
    let cache_root = AppConfig::resolve_base_dir().join("cache").join("taesd");
    let model_dirs = cfg.model_dirs.clone();
    let taesd_dir = cfg.taesd_dir.clone();
    let cache_root_for_sync = cache_root.clone();
    let _ = tokio::task::spawn_blocking(move || crate::taesd_convert::sync_taesd_cache_with_override(&model_dirs, &taesd_dir, &cache_root_for_sync)).await;
    Ok(TaesdModelsResponse {
        dir: crate::taesd_convert::taesd_target_dir_with_override(&cfg.model_dirs, &cfg.taesd_dir)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        models: crate::taesd_convert::taesd_catalog_with_override(&cfg.model_dirs, &cfg.taesd_dir, &cache_root),
    })
}

#[tauri::command]
pub async fn download_taesd_model(state: State<'_, AppState>, id: String) -> Result<String, String> {
    let (client, model_dirs, taesd_dir) = {
        let cfg = state.config.lock().await;
        (state.client.clone(), cfg.model_dirs.clone(), cfg.taesd_dir.clone())
    };
    let path = crate::taesd_convert::download_taesd_model_with_override(&client, &model_dirs, &taesd_dir, &id).await?;
    let cache_root = AppConfig::resolve_base_dir().join("cache").join("taesd");
    let dirs_for_cache = model_dirs.clone();
    let taesd_for_cache = taesd_dir.clone();
    let cache_root_for_sync = cache_root.clone();
    let (_, logs) = tokio::task::spawn_blocking(move || crate::taesd_convert::sync_taesd_cache_with_override(&dirs_for_cache, &taesd_for_cache, &cache_root_for_sync))
        .await
        .unwrap_or((None, vec!["TAESD conversion task failed".to_string()]));
    let installed = crate::taesd_convert::taesd_catalog_with_override(&model_dirs, &taesd_dir, &cache_root).iter().any(|e| e.id == id && e.installed);
    if !installed {
        return Err(logs.last().cloned().unwrap_or_else(|| "TAESD conversion failed".to_string()));
    }
    Ok(path.to_string_lossy().into())
}

fn open_folder(dir: PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer").arg(&dir).creation_flags(crate::engine::CREATE_NO_WINDOW).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    { std::process::Command::new("open").arg(&dir).spawn().map_err(|e| e.to_string())?; }
    #[cfg(all(unix, not(target_os = "macos")))]
    { std::process::Command::new("xdg-open").arg(&dir).spawn().map_err(|e| e.to_string())?; }
    Ok(())
}

#[tauri::command]
pub async fn open_detectors_folder(state: State<'_, AppState>) -> Result<(), String> {
    open_folder(state.config.lock().await.detectors_dir())
}

#[tauri::command]
pub async fn open_preprocessors_folder(state: State<'_, AppState>) -> Result<(), String> {
    open_folder(state.config.lock().await.preprocessors_dir())
}

#[tauri::command]
pub async fn open_taesd_folder(state: State<'_, AppState>) -> Result<(), String> {
    let cfg = state.config.lock().await;
    let dir = crate::taesd_convert::taesd_target_dir_with_override(&cfg.model_dirs, &cfg.taesd_dir)
        .ok_or_else(|| "No model folder configured. Add one in Settings → Paths first.".to_string())?;
    open_folder(dir)
}

#[tauri::command]
pub async fn open_output_folder(state: State<'_, AppState>) -> Result<(), String> {
    open_folder(PathBuf::from(&state.config.lock().await.output_dir))
}

#[tauri::command]
pub async fn reveal_file(file_path: String) -> Result<(), String> {
    let p = Path::new(&file_path);
    if !p.exists() { return Err("File does not exist".into()); }
    #[cfg(windows)]
    std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_launch_file() -> Result<Option<String>, String> { Ok(find_launch_sngtoo_file()) }

async fn resolve_sngtoo_dialog_ctx(
    window: tauri::Window,
    state: State<'_, AppState>,
    default_dir: Option<String>,
) -> (isize, Option<String>) {
    let dir = match default_dir.filter(|d| !d.trim().is_empty()) {
        Some(d) => Some(d),
        None => Some(state.config.lock().await.output_dir.clone()),
    };
    #[cfg(windows)]
    let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let hwnd = 0isize;
    (hwnd, dir)
}

async fn pick_sngtoo_path(window: tauri::Window, state: State<'_, AppState>, save: bool, default_name: Option<String>, default_dir: Option<String>) -> Result<Option<String>, String> {
    let (hwnd, dir) = resolve_sngtoo_dialog_ctx(window, state, default_dir).await;
    tauri::async_runtime::spawn_blocking(move || pick_sngtoo_dialog(hwnd, save, default_name, dir))
        .await.map_err(|e| format!("Dialog task failed: {e}"))?
}

#[tauri::command]
pub async fn pick_sngtoo_open_path(window: tauri::Window, state: State<'_, AppState>, default_dir: Option<String>) -> Result<Vec<String>, String> {
    let (hwnd, dir) = resolve_sngtoo_dialog_ctx(window, state, default_dir).await;
    tauri::async_runtime::spawn_blocking(move || pick_open_sngtoo_dialog(hwnd, dir))
        .await.map_err(|e| format!("Dialog task failed: {e}"))?
}

#[tauri::command]
pub async fn pick_sngtoo_save_path(window: tauri::Window, state: State<'_, AppState>, default_name: Option<String>, default_dir: Option<String>) -> Result<Option<String>, String> {
    pick_sngtoo_path(window, state, true, default_name, default_dir).await
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPrefsPatch {
    pub recent_files: Option<Vec<String>>,
    pub sidebar_width: Option<u32>,
    pub filmstrip_collapsed: Option<bool>,
    pub merged_preview_only: Option<bool>,
    pub lora_browser_left_open: Option<bool>,
    pub lora_browser_right_open: Option<bool>,
    pub preview_mode: Option<String>,
    pub steps: Option<u32>,
    pub cfg_scale: Option<f32>,
    pub sampling_method: Option<String>,
    pub scheduler: Option<String>,
    pub clip_skip: Option<i32>,
    pub model_arch_overrides: Option<HashMap<String, String>>,
}

#[tauri::command]
pub async fn update_ui_prefs(state: State<'_, AppState>, patch: UiPrefsPatch) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    if let Some(v) = patch.recent_files { cfg.recent_files = v; }
    if let Some(v) = patch.sidebar_width { cfg.sidebar_width = v; }
    if let Some(v) = patch.filmstrip_collapsed { cfg.filmstrip_collapsed = v; }
    if let Some(v) = patch.merged_preview_only { cfg.merged_preview_only = v; }
    if let Some(v) = patch.lora_browser_left_open { cfg.lora_browser_left_open = v; }
    if let Some(v) = patch.lora_browser_right_open { cfg.lora_browser_right_open = v; }
    if let Some(v) = patch.preview_mode.filter(|s| matches!(s.as_str(), "none" | "proj" | "tae" | "vae")) {
        cfg.preview_mode = v;
    }
    if let Some(v) = patch.steps {
        cfg.steps = Some(v.clamp(1, 100));
    }
    if let Some(v) = patch.cfg_scale.filter(|v| v.is_finite()) {
        cfg.cfg_scale = Some(v.clamp(0.0, 30.0));
    }
    if let Some(v) = patch.sampling_method.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.len() <= 64) {
        cfg.sampling_method = Some(v);
    }
    if let Some(v) = patch.scheduler.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.len() <= 64) {
        cfg.scheduler = Some(v);
    }
    if let Some(v) = patch.clip_skip {
        cfg.clip_skip = Some(v.clamp(-1, 4));
    }
    if let Some(map) = patch.model_arch_overrides {
        cfg.model_arch_overrides = map.into_iter().filter_map(|(key, arch)| {
            let arch = arch.trim().to_lowercase();
            if key.trim().is_empty() || !crate::pipeline::KNOWN_ARCHES.contains(&arch.as_str()) { return None; }
            Some((key, arch))
        }).collect();
    }
    cfg.save()
}

#[tauri::command]
pub fn read_session() -> Result<Option<Value>, String> { read_session_document() }

#[tauri::command]
pub fn write_session(data: Value) -> Result<(), String> { write_session_document(&data) }

#[tauri::command]
pub async fn read_sngtoo_file(path: String) -> Result<SngtooFilePayload, String> {
    let p = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || read_sngtoo_document(&p)).await.map_err(|e| format!("Read task failed: {e}"))?
}

#[tauri::command]
pub async fn write_sngtoo_file(path: String, data: Value) -> Result<SngtooFilePayload, String> {
    let p = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || write_sngtoo_document(&p, &data)).await.map_err(|e| format!("Write task failed: {e}"))?
}

#[tauri::command]
pub async fn get_sngtoo_file_stamps(paths: Vec<String>) -> Result<Vec<Option<SngtooFileStamp>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths.iter().map(|path| sngtoo_file_stamp(Path::new(path))).collect()
    }).await.map_err(|e| format!("File stamp task failed: {e}"))
}
