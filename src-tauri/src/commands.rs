use crate::config::AppConfig;
use crate::project::{
    find_launch_sngtoo_file, pick_open_sngtoo_dialog, pick_save_sngtoo_dialog,
    read_session_document, read_sngtoo_document, write_session_document,
    write_sngtoo_document, SngtooFilePayload,
};
use crate::detailer::{
    detailer_model_catalog, detect_detailer_crops, run_detailer_pass, upscale_with_sd_cli,
    DetailerContext, DetailerCrop, DetailerCropProgress, DetailerModelInfo, DetailerOptions,
};
use crate::engine::{
    ensure_engine_circular_mode, normalize_circular_mode, start_engine, stop_engine, EngineState,
    ServerStatus,
};
use crate::pipeline::{
    build_img_gen_payload, build_lora_json, resolve_seed, sanitize_generate_request,
    save_png_and_meta, strip_layer_comments, strip_prompt_comments,
    strip_request_layer_comments, GalleryItem, GenerateRequest, GenerationMeta,
    LoraSelection, PromptLayer,
};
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
pub struct DetectorsReady {
    pub face: bool,
    pub hand: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerModelsResponse {
    pub dir: String,
    pub models: Vec<DetailerModelInfo>,
}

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
    pub file_path: String,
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
    /// When true, remove the intermediate source image once refined output is saved.
    #[serde(default)]
    pub delete_source: bool,
    /// When true and nothing was modified (0 detections & no upscaler), skip writing a duplicate file.
    #[serde(default)]
    pub skip_if_unchanged: bool,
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
    pub file_path: String,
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
pub async fn save_config(
    state: State<'_, AppState>,
    mut config: AppConfig,
    restart: bool,
) -> Result<ServerStatus, String> {
    {
        let mut guard = state.config.lock().await;
        // Preserve fields managed outside the settings modal so concurrent
        // updates (UI prefs, LoRA favorites) are not overwritten by a stale
        // frontend config snapshot.
        config.recent_files = guard.recent_files.clone();
        config.sidebar_width = guard.sidebar_width;
        config.filmstrip_collapsed = guard.filmstrip_collapsed;
        config.merged_preview_only = guard.merged_preview_only;
        config.lora_browser_left_open = guard.lora_browser_left_open;
        config.lora_browser_right_open = guard.lora_browser_right_open;
        config.preview_mode = guard.preview_mode.clone();
        config.lora_favorites = guard.lora_favorites.clone();
        config.lora_recent = guard.lora_recent.clone();
        config.lora_covers = guard.lora_covers.clone();
        config.save()?;
        *guard = config.clone();
    }
    // Apply MCP enable/port changes immediately. Bind errors are surfaced via
    // get_mcp_info rather than failing the whole save.
    let _ = state.mcp.lock().await.sync_with_config().await;
    if restart {
        start_engine(&state.engine, &config, &state.client).await
    } else {
        Ok(state.engine.lock().await.snapshot())
    }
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
    let resp = state
        .client
        .get(format!("{base}/sdcpp/v1/models/status"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn unload_model(state: State<'_, AppState>) -> Result<ServerStatus, String> {
    let cfg = state.config.lock().await.clone();
    let circular = {
        let g = state.engine.lock().await;
        g.circular_mode.clone()
    };
    crate::engine::start_engine_with_circular(&state.engine, &cfg, &state.client, &circular).await
}

#[tauri::command]
pub async fn prepare_for_update(state: State<'_, AppState>) -> Result<(), String> {
    stop_engine(&state.engine).await;
    Ok(())
}

#[tauri::command]
pub async fn get_logs(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let eng = state.engine.lock().await;
    Ok(eng.logs.iter().cloned().collect())
}

#[tauri::command]
pub async fn get_mcp_info(state: State<'_, AppState>) -> Result<McpInfo, String> {
    Ok(build_mcp_info(&state).await)
}

#[tauri::command]
pub async fn set_mcp_enabled(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<McpInfo, String> {
    {
        let mut cfg = state.config.lock().await;
        cfg.mcp_enabled = enabled;
        cfg.save()?;
    }
    let _ = state.mcp.lock().await.sync_with_config().await;
    Ok(build_mcp_info(&state).await)
}

async fn build_mcp_info(state: &State<'_, AppState>) -> McpInfo {
    let (running, error) = {
        let ctrl = state.mcp.lock().await;
        (ctrl.is_running(), ctrl.last_error())
    };
    let cfg = state.config.lock().await;
    let url = format!("http://127.0.0.1:{}/mcp", cfg.mcp_port);
    let snippet = format!(
        "{{\n  \"mcpServers\": {{\n    \"sngtoo\": {{\n      \"url\": \"{url}\"\n    }}\n  }}\n}}"
    );

    McpInfo {
        enabled: cfg.mcp_enabled,
        running,
        error,
        url,
        snippet,
        tools: vec![
            "list_models".into(),
            "generate_image".into(),
            "refine_image".into(),
            "list_gallery".into(),
            "get_engine_status".into(),
        ],
    }
}

#[tauri::command]
pub async fn get_catalog(state: State<'_, AppState>) -> Result<CatalogResponse, String> {
    let base = engine_base_url(&state).await?;
    let c = &state.client;

    let (recipes_res, files_res, cap_res, status_res) = tokio::join!(
        c.get(format!("{base}/sdcpp/v1/recipes")).send(),
        c.get(format!("{base}/sdcpp/v1/model-files")).send(),
        c.get(format!("{base}/sdcpp/v1/capabilities")).send(),
        c.get(format!("{base}/sdcpp/v1/models/status")).send(),
    );

    let recipes: Value = recipes_res
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let files: Value = files_res
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let capabilities: Value = cap_res
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let model_status: Value = status_res
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let cfg = state.config.lock().await.clone();
    let det_dir = cfg.detectors_dir();
    let models = detailer_model_catalog(&det_dir);
    let detectors_ready = DetectorsReady {
        face: models.iter().any(|m| m.kind == "face" && m.installed),
        hand: models.iter().any(|m| m.kind == "hand" && m.installed),
    };
    let preprocessors_ready = crate::preprocessors::status(&cfg);

    Ok(CatalogResponse {
        recipes,
        files,
        capabilities,
        model_status,
        detectors_ready,
        preprocessors_ready,
    })
}

#[tauri::command]
pub async fn refresh_catalog(state: State<'_, AppState>) -> Result<CatalogResponse, String> {
    let model_dirs = state.config.lock().await.model_dirs.clone();
    let cache_root = AppConfig::resolve_base_dir().join("cache").join("taesd");
    let _ = tokio::task::spawn_blocking(move || {
        crate::taesd_convert::sync_comfy_taesd_cache(&model_dirs, &cache_root)
    })
    .await;
    let base = engine_base_url(&state).await?;
    let _ = state
        .client
        .post(format!("{base}/sdcpp/v1/models/refresh"))
        .send()
        .await;
    get_catalog(state).await
}

async fn engine_capabilities_loras(state: &State<'_, AppState>) -> Vec<Value> {
    let Ok(base) = engine_base_url(state).await else {
        return Vec::new();
    };
    let Ok(resp) = state
        .client
        .get(format!("{base}/sdcpp/v1/capabilities"))
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(cap) = resp.json::<Value>().await else {
        return Vec::new();
    };
    cap.get("loras")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
}

fn build_lora_index_for_config(
    cfg: &AppConfig,
    engine_loras: &[Value],
    force: bool,
) -> crate::lora::LoraIndex {
    crate::lora::build_index(cfg, engine_loras, force)
}

#[tauri::command]
pub async fn get_lora_index(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<crate::lora::LoraIndex, String> {
    let cfg = state.config.lock().await.clone();
    let engine_loras = engine_capabilities_loras(&state).await;
    let force = force.unwrap_or(false);
    tokio::task::spawn_blocking(move || build_lora_index_for_config(&cfg, &engine_loras, force))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_lora_thumbnail(
    state: State<'_, AppState>,
    path: String,
) -> Result<Option<String>, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || crate::lora::get_thumbnail_data_url(&cfg, &path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_lora_favorite(
    state: State<'_, AppState>,
    path: String,
    favorite: bool,
) -> Result<Vec<String>, String> {
    let mut cfg = state.config.lock().await;
    let key = crate::lora::normalize_key(&path);
    cfg.lora_favorites
        .retain(|p| crate::lora::normalize_key(p) != key);
    if favorite {
        cfg.lora_favorites.push(path);
    }
    cfg.save()?;
    Ok(cfg.lora_favorites.clone())
}

#[tauri::command]
pub async fn set_lora_cover(
    state: State<'_, AppState>,
    path: String,
    cover_path: Option<String>,
) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    let key = crate::lora::normalize_key(&path);
    cfg.lora_covers.remove(&key);
    if let Some(cover) = cover_path.filter(|c| !c.trim().is_empty()) {
        cfg.lora_covers.insert(key, cover);
    }
    cfg.save()
}

#[tauri::command]
pub async fn get_lora_civitai_info(
    state: State<'_, AppState>,
    path: String,
) -> Result<Option<crate::civitai::CivitaiInfo>, String> {
    let cfg = state.config.lock().await.clone();
    if !cfg.civitai_enabled {
        return Ok(None);
    }
    crate::civitai::get_info(&cfg, &state.client, &path).await
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(|c| c.is_control())
        || !(trimmed.starts_with("https://") || trimmed.starts_with("http://"))
    {
        return Err("Only http(s) URLs are allowed".into());
    }
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let verb: Vec<u16> = "open\0".encode_utf16().collect();
        let target: Vec<u16> = trimmed.encode_utf16().chain(std::iter::once(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        let code = result as isize;
        if code <= 32 {
            return Err(format!("Failed to open URL (ShellExecuteW returned {code})"));
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("Unsupported platform".into())
}

#[tauri::command]
pub async fn submit_generation(
    state: State<'_, AppState>,
    mut req: GenerateRequest,
) -> Result<Value, String> {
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
    let cfg = state.config.lock().await.clone();
    ensure_engine_circular_mode(&state.engine, &cfg, &state.client, &req.circular_mode).await?;
    let base = engine_base_url(&state).await?;
    let actual_seed = resolve_seed(req.seed);
    let body = build_img_gen_payload(&req, actual_seed);

    let resp = state
        .client
        .post(format!("{base}/sdcpp/v1/img_gen"))
        .timeout(std::time::Duration::from_secs(120))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request to sd-server failed: {e}"))?;

    let status = resp.status();
    let payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON response from sd-server: {e}"))?;

    if !status.is_success() {
        let err_msg = payload
            .get("error")
            .and_then(|v| {
                v.as_str()
                    .map(String::from)
                    .or_else(|| v.get("message").and_then(|m| m.as_str()).map(String::from))
            })
            .unwrap_or_else(|| payload.to_string());
        return Err(format!("HTTP {status}: {err_msg}"));
    }

    if let Some(job_id) = payload.get("id").and_then(|v| v.as_str()) {
        let used_lora_paths: Vec<String> = req
            .loras
            .iter()
            .filter(|l| l.enabled && l.multiplier.abs() > 0.001)
            .map(|l| l.path.clone())
            .collect();
        if !used_lora_paths.is_empty() {
            let mut cfg_mut = state.config.lock().await;
            crate::lora::record_recent(&mut cfg_mut, &used_lora_paths);
            let _ = cfg_mut.save();
        }
        let control_net_label = req.model_slots.get("control_net").cloned();
        let meta = GenerationMeta {
            prompt: req.prompt,
            negative_prompt: req.negative_prompt,
            prompt_layers: req.prompt_layers.clone(),
            negative_prompt_layers: req.negative_prompt_layers.clone(),
            prompt_layer_joiner: req.prompt_layer_joiner.clone(),
            recipe: req.recipe,
            model_label: req.model_label,
            model_slots: req.model_slots,
            width: req.width,
            height: req.height,
            base_width: Some(req.width),
            base_height: Some(req.height),
            steps: req.steps,
            cfg_scale: req.cfg_scale,
            sampling_method: req.sampling_method,
            scheduler: req.scheduler,
            clip_skip: req.clip_skip,
            seed: actual_seed,
            batch_count: req.batch_count,
            strength: req.strength,
            loras: req.loras,
            created_at: Local::now().to_rfc3339(),
            elapsed_ms: None,
            hires_enabled: req.hires.as_ref().map(|h| h.enabled).unwrap_or(false),
            hires: req.hires.clone().filter(|h| h.enabled),
            faces_fixed: 0,
            face_fix: req.face_fix.clone().filter(|f| f.enabled),
            hands_fixed: 0,
            hand_fix: req.hand_fix.clone().filter(|h| h.enabled),
            upscaled_with: None,
            control_net_label,
            control_type: req.control_type.clone(),
            control_strength: req.control_image.as_ref().and_then(|_| req.control_strength),
            vae_tiling: req.vae_tiling,
            circular_mode: {
                let m = normalize_circular_mode(&req.circular_mode);
                if m == "none" {
                    None
                } else {
                    Some(m.to_string())
                }
            },
        };
        state
            .pending_meta
            .lock()
            .await
            .insert(job_id.to_string(), meta);
    } else {
        return Err(
            "sd-server accepted the generation request but returned no job id; \
             the job cannot be tracked. Restart the engine and try again."
                .into(),
        );
    }

    Ok(payload)
}

#[tauri::command]
pub async fn poll_job(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<PollJobResponse, String> {
    let base = engine_base_url(&state).await?;
    let resp = state
        .client
        .get(format!("{base}/sdcpp/v1/jobs/{job_id}"))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let http_status = resp.status();
    if !http_status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Engine job poll failed (HTTP {http_status}): {body}"
        ));
    }
    let raw: Value = resp.json().await.map_err(|e| e.to_string())?;
    let status = raw.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(
        status,
        "queued" | "loading" | "generating" | "running" | "completed" | "failed"
            | "cancelled"
    ) {
        return Err(format!("Unknown engine job status: {status:?}"));
    }

    let mut saved_items = Vec::new();
    let mut save_errors: Vec<String> = Vec::new();
    if status == "completed" {
        {
            let saved = state.saved_jobs.lock().await;
            if let Some((items, errors)) = saved.get(&job_id) {
                return Ok(PollJobResponse {
                    raw,
                    saved_items: items.clone(),
                    save_errors: errors.clone(),
                });
            }
            let mut saving = state.saving_jobs.lock().await;
            if !saving.insert(job_id.clone()) {
                // Another poll is currently saving this completed job; wait for it to finish.
                let mut pending_raw = raw;
                pending_raw["status"] = Value::String("generating".to_string());
                return Ok(PollJobResponse {
                    raw: pending_raw,
                    saved_items: Vec::new(),
                    save_errors: Vec::new(),
                });
            }
        }

        let (output_dir, filename_template) = {
            let cfg = state.config.lock().await;
            (cfg.output_dir.clone(), cfg.filename_template.clone())
        };
        let mut meta = state.pending_meta.lock().await.remove(&job_id);
        let started = raw.get("started").and_then(|v| v.as_u64());
        let completed = raw.get("completed").and_then(|v| v.as_u64());
        if let (Some(m), Some(s), Some(c)) = (meta.as_mut(), started, completed) {
            if c >= s {
                m.elapsed_ms = Some(c - s);
            }
        }

        if let Some(images) = raw
            .get("result")
            .and_then(|r| r.get("images"))
            .and_then(|i| i.as_array())
        {
            if images.is_empty() {
                save_errors.push("Generation completed with no images".to_string());
            }
            for (idx, img) in images.iter().enumerate() {
                if let Some(b64) = img.get("b64_json").and_then(|v| v.as_str()) {
                    let bytes = match base64::engine::general_purpose::STANDARD.decode(b64) {
                        Ok(b) => b,
                        Err(e) => {
                            save_errors.push(format!("Image {idx}: failed to decode: {e}"));
                            continue;
                        }
                    };
                    {
                        let actual_dims = image::load_from_memory(&bytes)
                            .ok()
                            .map(|im| (im.width(), im.height()));
                        let item_meta = meta.as_ref().map(|m| {
                            let mut cloned = m.clone();
                            cloned.seed = m.seed.wrapping_add(idx as i64);
                            if let Some((w, h)) = actual_dims {
                                cloned.width = w;
                                cloned.height = h;
                            }
                            cloned
                        });
                        match save_png_and_meta(
                            &output_dir,
                            &filename_template,
                            &bytes,
                            item_meta,
                            &idx.to_string(),
                        ) {
                            Ok(item) => saved_items.push(item),
                            Err(e) => {
                                save_errors.push(format!("Image {idx}: failed to save: {e}"))
                            }
                        }
                    }
                } else {
                    save_errors.push(format!("Image {idx}: missing image data"));
                }
            }
        } else {
            save_errors.push("Generation completed with no images".to_string());
        }

        {
            // Don't cache total failures (the UI treats `completed` as
            // terminal, so there is no retry poll to serve them to).
            let total_failure = saved_items.is_empty() && !save_errors.is_empty();
            if !total_failure {
                let mut saved = state.saved_jobs.lock().await;
                saved.insert(
                    job_id.clone(),
                    (saved_items.clone(), save_errors.clone()),
                );
            }
            state.saving_jobs.lock().await.remove(&job_id);
        }
    } else if status == "failed" || status == "cancelled" {
        state.pending_meta.lock().await.remove(&job_id);
    }

    Ok(PollJobResponse {
        raw,
        saved_items,
        save_errors,
    })
}

#[tauri::command]
pub async fn cancel_job(state: State<'_, AppState>, job_id: String) -> Result<Value, String> {
    let base = engine_base_url(&state).await?;
    let resp = state
        .client
        .post(format!("{base}/sdcpp/v1/jobs/{job_id}/cancel"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let http_status = resp.status();
    if !http_status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Cancel job failed (HTTP {http_status}): {body}"));
    }
    resp.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn detect_detailer_crops_cmd(
    state: State<'_, AppState>,
    req: DetectDetailerCropsRequest,
) -> Result<DetectDetailerCropsResponse, String> {
    let cfg = state.config.lock().await.clone();
    let src_path = PathBuf::from(&req.file_path);
    if !src_path.exists() {
        return Err(format!("Source image not found: {}", src_path.display()));
    }
    let img = image::open(&src_path)
        .map_err(|e| format!("Failed to open {}: {e}", src_path.display()))?;
    let (width, height) = img.dimensions();
    let mut kinds: Vec<(&str, &DetailerOptions)> = Vec::new();
    if let Some(ref ff) = req.face_fix {
        if ff.enabled {
            kinds.push(("face", ff));
        }
    }
    if let Some(ref hf) = req.hand_fix {
        if hf.enabled {
            kinds.push(("hand", hf));
        }
    }
    let crops = detect_detailer_crops(&img, &cfg, &kinds).await?;
    Ok(DetectDetailerCropsResponse {
        file_path: req.file_path.clone(),
        width,
        height,
        crops,
    })
}

#[tauri::command]
pub async fn refine_image(
    app: AppHandle,
    state: State<'_, AppState>,
    mut req: RefineRequest,
) -> Result<RefineResponse, String> {
    req.prompt = strip_prompt_comments(&req.prompt);
    req.negative_prompt = strip_prompt_comments(&req.negative_prompt);
    if let Some(ref mut ff) = req.face_fix {
        ff.prompt_override = strip_prompt_comments(&ff.prompt_override);
    }
    if let Some(ref mut hf) = req.hand_fix {
        hf.prompt_override = strip_prompt_comments(&hf.prompt_override);
    }
    if let Some(ref mut layers) = req.prompt_layers {
        strip_layer_comments(layers);
    }
    if let Some(ref mut layers) = req.negative_prompt_layers {
        strip_layer_comments(layers);
    }
    let base = engine_base_url(&state).await?;
    let cfg = state.config.lock().await.clone();

    let src_path = PathBuf::from(&req.file_path);
    if !src_path.exists() {
        return Err(format!("Source image not found: {}", src_path.display()));
    }

    let started = std::time::Instant::now();
    let mut cur_img = image::open(&src_path)
        .map_err(|e| format!("Failed to open {}: {e}", src_path.display()))?;

    let lora_val = build_lora_json(&req.loras);
    let actual_seed = resolve_seed(req.seed);
    let ctx = DetailerContext {
        base_url: &base,
        client: &state.client,
        recipe: &req.recipe,
        model_slots: &req.model_slots,
        base_prompt: &req.prompt,
        negative_prompt: &req.negative_prompt,
        cfg_scale: req.cfg_scale,
        sampling_method: &req.sampling_method,
        scheduler: &req.scheduler,
        clip_skip: req.clip_skip,
        seed: actual_seed,
        loras: &lora_val,
    };

    let mut faces_fixed = 0usize;
    let mut hands_fixed = 0usize;
    let progress_path = req.file_path.clone();
    let on_progress = |mut p: DetailerCropProgress| {
        p.file_path = progress_path.clone();
        let _ = app.emit("detailer-progress", p);
    };

    if let Some(ref ff) = req.face_fix {
        if ff.enabled {
            let (next, cnt) =
                run_detailer_pass(cur_img, "face", &cfg, ff, &ctx, Some(&on_progress)).await?;
            cur_img = next;
            faces_fixed = cnt;
        }
    }

    if let Some(ref hf) = req.hand_fix {
        if hf.enabled {
            let (next, cnt) =
                run_detailer_pass(cur_img, "hand", &cfg, hf, &ctx, Some(&on_progress)).await?;
            cur_img = next;
            hands_fixed = cnt;
        }
    }

    let mut upscaled_with: Option<String> = None;
    let final_bytes: Vec<u8> = if let Some(ref upscaler_name) = req.upscaler {
        if !upscaler_name.trim().is_empty() && upscaler_name != "None" {
            let tmp_in = PathBuf::from(&cfg.output_dir).join(format!(
                "_tmp_up_in_{}.png",
                Local::now().timestamp_millis()
            ));
            let tmp_out = PathBuf::from(&cfg.output_dir).join(format!(
                "_tmp_up_out_{}.png",
                Local::now().timestamp_millis()
            ));
            let _ = std::fs::create_dir_all(&cfg.output_dir);
            cur_img
                .save(&tmp_in)
                .map_err(|e| format!("Failed to write temp upscale input: {e}"))?;

            let res = upscale_with_sd_cli(
                &cfg,
                &tmp_in,
                &tmp_out,
                upscaler_name,
                req.upscale_tile_size.unwrap_or(128),
            )
            .await;
            let _ = std::fs::remove_file(&tmp_in);
            res?;

            let bytes = std::fs::read(&tmp_out).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&tmp_out);
            upscaled_with = Some(upscaler_name.clone());
            bytes
        } else {
            let mut buf = std::io::Cursor::new(Vec::new());
            cur_img
                .write_to(&mut buf, image::ImageFormat::Png)
                .map_err(|e| e.to_string())?;
            buf.into_inner()
        }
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

    let existing_meta = crate::png_meta::read_meta_for_image(&src_path);

    if req.skip_if_unchanged && faces_fixed == 0 && hands_fixed == 0 && upscaled_with.is_none() {
        let out_root = PathBuf::from(&cfg.output_dir);
        let rel = src_path
            .strip_prefix(&out_root)
            .unwrap_or(&src_path)
            .to_string_lossy()
            .replace('\\', "/");
        let file_name = src_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let created_at = existing_meta
            .as_ref()
            .map(|m| m.created_at.clone())
            .unwrap_or_else(|| Local::now().to_rfc3339());
        return Ok(RefineResponse {
            item: GalleryItem {
                id: rel,
                file_path: src_path.to_string_lossy().to_string(),
                file_name,
                created_at,
                meta: existing_meta,
            },
            faces_fixed: 0,
            hands_fixed: 0,
            upscaled: false,
        });
    }

    let refine_ms = started.elapsed().as_millis() as u64;
    let total_elapsed = existing_meta
        .as_ref()
        .and_then(|m| m.elapsed_ms)
        .map(|prev| prev.saturating_add(refine_ms))
        .or(Some(refine_ms));

    let meta = GenerationMeta {
        prompt: req.prompt,
        negative_prompt: req.negative_prompt,
        prompt_layers: req.prompt_layers.or_else(|| {
            existing_meta.as_ref().and_then(|m| {
                m.prompt_layers.clone().map(|mut ls| {
                    strip_layer_comments(&mut ls);
                    ls
                })
            })
        }),
        negative_prompt_layers: req.negative_prompt_layers.or_else(|| {
            existing_meta.as_ref().and_then(|m| {
                m.negative_prompt_layers.clone().map(|mut ls| {
                    strip_layer_comments(&mut ls);
                    ls
                })
            })
        }),
        prompt_layer_joiner: req.prompt_layer_joiner.or_else(|| {
            existing_meta
                .as_ref()
                .and_then(|m| m.prompt_layer_joiner.clone())
        }),
        recipe: req.recipe,
        model_label: req.model_label,
        model_slots: req.model_slots,
        width: fw,
        height: fh,
        base_width: existing_meta
            .as_ref()
            .and_then(|m| m.base_width.or(Some(m.width))),
        base_height: existing_meta
            .as_ref()
            .and_then(|m| m.base_height.or(Some(m.height))),
        steps: existing_meta
            .as_ref()
            .map(|m| m.steps)
            .unwrap_or_else(|| req.face_fix.as_ref().map(|f| f.steps).unwrap_or(16)),
        cfg_scale: req.cfg_scale,
        sampling_method: req.sampling_method,
        scheduler: req.scheduler,
        clip_skip: req.clip_skip,
        seed: actual_seed,
        batch_count: existing_meta.as_ref().map(|m| m.batch_count).unwrap_or(1),
        strength: existing_meta
            .as_ref()
            .map(|m| m.strength)
            .unwrap_or_else(|| {
                req.face_fix
                    .as_ref()
                    .map(|f| f.denoising_strength)
                    .unwrap_or(0.38)
            }),
        loras: req.loras,
        created_at: Local::now().to_rfc3339(),
        elapsed_ms: total_elapsed,
        hires_enabled: existing_meta.as_ref().map(|m| m.hires_enabled).unwrap_or(false),
        hires: existing_meta.as_ref().and_then(|m| m.hires.clone()),
        faces_fixed: existing_meta.as_ref().map(|m| m.faces_fixed).unwrap_or(0) + faces_fixed,
        face_fix: req
            .face_fix
            .clone()
            .filter(|f| f.enabled)
            .or_else(|| existing_meta.as_ref().and_then(|m| m.face_fix.clone())),
        hands_fixed: existing_meta.as_ref().map(|m| m.hands_fixed).unwrap_or(0) + hands_fixed,
        hand_fix: req
            .hand_fix
            .clone()
            .filter(|h| h.enabled)
            .or_else(|| existing_meta.as_ref().and_then(|m| m.hand_fix.clone())),
        upscaled_with: upscaled_with
            .clone()
            .or_else(|| existing_meta.as_ref().and_then(|m| m.upscaled_with.clone())),
        control_net_label: existing_meta
            .as_ref()
            .and_then(|m| m.control_net_label.clone()),
        control_type: existing_meta.as_ref().and_then(|m| m.control_type.clone()),
        control_strength: existing_meta.as_ref().and_then(|m| m.control_strength),
        vae_tiling: existing_meta.as_ref().map(|m| m.vae_tiling).unwrap_or(false),
        circular_mode: existing_meta.as_ref().and_then(|m| m.circular_mode.clone()),
    };

    // When the source is being replaced anyway (post-generation detailer
    // pass with intermediate drops), write the refined image back onto the
    // source path instead of consuming the next filename sequence number
    // for a second file that then deletes the first.
    let canon_out = std::fs::canonicalize(&cfg.output_dir).ok();
    let canon_src = std::fs::canonicalize(&src_path).ok();
    let replace_in_place = req.delete_source
        && matches!(
            (&canon_out, &canon_src),
            (Some(out), Some(src)) if src.starts_with(out)
        );
    let item = if replace_in_place {
        let meta_json = serde_json::to_string(&meta).map_err(|e| e.to_string())?;
        let embedded = crate::png_meta::embed_json(&final_bytes, &meta_json);
        let bytes: &[u8] = embedded.as_deref().unwrap_or(&final_bytes);
        let mut tmp_path = src_path.clone();
        tmp_path.set_extension("png.tmp");
        // Rename within the same directory: the source stays intact until
        // the replace succeeds, and the tmp sibling is cleaned up on error.
        if let Err(e) = std::fs::write(&tmp_path, bytes).and_then(|()| std::fs::rename(&tmp_path, &src_path)) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Failed to write refined image over source: {e}"));
        }
        if embedded.is_none() {
            let _ = std::fs::write(
                src_path.with_extension("json"),
                serde_json::to_string_pretty(&meta).unwrap_or_default(),
            );
        }
        // Derive the gallery id from the canonical paths so it matches
        // list_gallery's relative id even for non-normalized output dirs.
        let rel_id = match (&canon_out, &canon_src) {
            (Some(out), Some(src)) => src
                .strip_prefix(out)
                .unwrap_or(src.as_path())
                .to_string_lossy()
                .replace('\\', "/"),
            _ => src_path
                .strip_prefix(&cfg.output_dir)
                .unwrap_or(&src_path)
                .to_string_lossy()
                .replace('\\', "/"),
        };
        GalleryItem {
            id: rel_id,
            file_path: src_path.to_string_lossy().to_string(),
            file_name: src_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string(),
            created_at: meta.created_at.clone(),
            meta: Some(meta),
        }
    } else {
        // Pass "0" (the no-suffix sentinel): refined outputs keep the plain
        // templated name without a descriptive suffix like `_face_hand`.
        save_png_and_meta(
            &cfg.output_dir,
            &cfg.filename_template,
            &final_bytes,
            Some(meta),
            "0",
        )?
    };

    if req.delete_source {
        if let (Ok(canon_out), Ok(canon_src), Ok(canon_saved)) = (
            std::fs::canonicalize(&cfg.output_dir),
            std::fs::canonicalize(&src_path),
            std::fs::canonicalize(&item.file_path),
        ) {
            if canon_src.starts_with(&canon_out) && canon_src != canon_saved {
                let _ = std::fs::remove_file(&canon_src);
                let legacy_json = canon_src.with_extension("json");
                if legacy_json.exists() {
                    let _ = std::fs::remove_file(&legacy_json);
                }
            }
        }
    }

    Ok(RefineResponse {
        item,
        faces_fixed,
        hands_fixed,
        upscaled: upscaled_with.is_some(),
    })
}

#[tauri::command]
pub async fn list_gallery(state: State<'_, AppState>) -> Result<Vec<GalleryItem>, String> {
    let output_dir = state.config.lock().await.output_dir.clone();
    list_gallery_dir(&output_dir, 200)
}

fn collect_gallery_recursive(
    root: &Path,
    dir: &Path,
    entries: &mut Vec<(std::time::SystemTime, GalleryItem)>,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_gallery_recursive(root, &path, entries);
            continue;
        }
        let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if fname.starts_with("_tmp_") {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if ext != "png" && ext != "webp" && ext != "jpg" && ext != "jpeg" {
            continue;
        }
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);

        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");

        let meta = crate::png_meta::read_meta_for_image(&path);

        let created_at = meta
            .as_ref()
            .map(|m| m.created_at.clone())
            .unwrap_or_else(|| {
                let dt: chrono::DateTime<Local> = mtime.into();
                dt.to_rfc3339()
            });

        entries.push((
            mtime,
            GalleryItem {
                id: rel,
                file_path: path.to_string_lossy().to_string(),
                file_name: fname.to_string(),
                created_at,
                meta,
            },
        ));
    }
}

pub fn list_gallery_dir(output_dir: &str, limit: usize) -> Result<Vec<GalleryItem>, String> {
    let dir = PathBuf::from(output_dir);
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut entries: Vec<(std::time::SystemTime, GalleryItem)> = Vec::new();
    collect_gallery_recursive(&dir, &dir, &mut entries);

    entries.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(entries
        .into_iter()
        .take(limit)
        .map(|(_, item)| item)
        .collect())
}

#[tauri::command]
pub async fn delete_gallery_item(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<(), String> {
    let output_dir = state.config.lock().await.output_dir.clone();
    let canonical_out = std::fs::canonicalize(&output_dir).map_err(|e| e.to_string())?;
    let target = PathBuf::from(&file_path);
    let canonical_target = std::fs::canonicalize(&target).map_err(|e| e.to_string())?;

    if !canonical_target.starts_with(&canonical_out) {
        return Err("Refusing to delete file outside output directory".to_string());
    }

    std::fs::remove_file(&canonical_target)
        .map_err(|e| format!("Failed to delete {}: {e}", canonical_target.display()))?;
    let json_path = canonical_target.with_extension("json");
    if json_path.exists() {
        // Companion JSON is best-effort: the image is already gone, so
        // failing here would leave a phantom entry in the gallery.
        let _ = std::fs::remove_file(&json_path);
    }
    Ok(())
}

#[tauri::command]
pub async fn remove_background(
    state: State<'_, AppState>,
    image: String,
) -> Result<String, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || crate::preprocessors::run_bg_removal(&cfg, &image))
        .await
        .map_err(|e| format!("Background removal thread failed: {e}"))?
}

#[tauri::command]
pub async fn generate_depth_map(
    state: State<'_, AppState>,
    image: String,
) -> Result<String, String> {
    let cfg = state.config.lock().await.clone();
    tokio::task::spawn_blocking(move || crate::preprocessors::run_depth_map(&cfg, &image))
        .await
        .map_err(|e| format!("Depth map thread failed: {e}"))?
}

#[tauri::command]
pub async fn get_preprocessors_status(
    state: State<'_, AppState>,
) -> Result<crate::preprocessors::PreprocessorsStatus, String> {
    let cfg = state.config.lock().await.clone();
    Ok(crate::preprocessors::status(&cfg))
}

#[tauri::command]
pub async fn get_detailer_models(
    state: State<'_, AppState>,
) -> Result<DetailerModelsResponse, String> {
    let cfg = state.config.lock().await.clone();
    let dir = cfg.detectors_dir();
    let models = detailer_model_catalog(&dir);
    Ok(DetailerModelsResponse {
        dir: dir.to_string_lossy().to_string(),
        models,
    })
}

async fn open_folder(dir: std::path::PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .arg(&dir)
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Ok(())
}

#[tauri::command]
pub async fn open_detectors_folder(state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.config.lock().await.detectors_dir();
    open_folder(dir).await
}

#[tauri::command]
pub async fn open_preprocessors_folder(state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.config.lock().await.preprocessors_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .arg(&dir)
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("Unsupported platform".into())
}

#[tauri::command]
pub async fn open_output_folder(state: State<'_, AppState>) -> Result<(), String> {
    let output_dir = state.config.lock().await.output_dir.clone();
    let _ = std::fs::create_dir_all(&output_dir);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&output_dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn reveal_file(file_path: String) -> Result<(), String> {
    let p = Path::new(&file_path);
    if !p.exists() {
        return Err("File does not exist".to_string());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", p.display()))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_launch_file() -> Result<Option<String>, String> {
    Ok(find_launch_sngtoo_file())
}

#[tauri::command]
pub async fn pick_sngtoo_open_path(
    window: tauri::Window,
    state: State<'_, AppState>,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    let fallback_dir = default_dir
        .filter(|d| !d.trim().is_empty())
        .or_else(|| {
            state
                .config
                .try_lock()
                .ok()
                .map(|c| c.output_dir.clone())
        });
    #[cfg(windows)]
    let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let hwnd = 0isize;

    tauri::async_runtime::spawn_blocking(move || pick_open_sngtoo_dialog(hwnd, fallback_dir))
        .await
        .map_err(|e| format!("Dialog task failed: {}", e))?
}

#[tauri::command]
pub async fn pick_sngtoo_save_path(
    window: tauri::Window,
    state: State<'_, AppState>,
    default_name: Option<String>,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    let fallback_dir = default_dir
        .filter(|d| !d.trim().is_empty())
        .or_else(|| {
            state
                .config
                .try_lock()
                .ok()
                .map(|c| c.output_dir.clone())
        });
    #[cfg(windows)]
    let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let hwnd = 0isize;

    tauri::async_runtime::spawn_blocking(move || {
        pick_save_sngtoo_dialog(hwnd, default_name, fallback_dir)
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?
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
}

#[tauri::command]
pub async fn update_ui_prefs(
    state: State<'_, AppState>,
    patch: UiPrefsPatch,
) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    if let Some(v) = patch.recent_files {
        cfg.recent_files = v;
    }
    if let Some(v) = patch.sidebar_width {
        cfg.sidebar_width = v;
    }
    if let Some(v) = patch.filmstrip_collapsed {
        cfg.filmstrip_collapsed = v;
    }
    if let Some(v) = patch.merged_preview_only {
        cfg.merged_preview_only = v;
    }
    if let Some(v) = patch.lora_browser_left_open {
        cfg.lora_browser_left_open = v;
    }
    if let Some(v) = patch.lora_browser_right_open {
        cfg.lora_browser_right_open = v;
    }
    if let Some(v) = patch.preview_mode {
        if matches!(v.as_str(), "none" | "proj" | "tae" | "vae") {
            cfg.preview_mode = v;
        }
    }
    cfg.save()
}

#[tauri::command]
pub fn read_session() -> Result<Option<Value>, String> {
    read_session_document()
}

#[tauri::command]
pub fn write_session(data: Value) -> Result<(), String> {
    write_session_document(&data)
}

#[tauri::command]
pub async fn read_sngtoo_file(path: String) -> Result<SngtooFilePayload, String> {
    let p = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || read_sngtoo_document(&p))
        .await
        .map_err(|e| format!("Read task failed: {}", e))?
}

#[tauri::command]
pub async fn write_sngtoo_file(path: String, data: Value) -> Result<SngtooFilePayload, String> {
    let p = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || write_sngtoo_document(&p, &data))
        .await
        .map_err(|e| format!("Write task failed: {}", e))?
}
