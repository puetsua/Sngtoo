// The MCP tool schema `json!` literal exceeds the default macro recursion limit.
#![recursion_limit = "512"]

pub mod civitai;
pub mod commands;
pub mod config;
pub mod detailer;
pub mod dgl_schedule;
pub mod engine;
pub mod lora;
pub mod lora_remap;
pub mod mcp;
pub mod pipeline;
pub mod png_meta;
pub mod prompt_schedule;
pub mod preprocessors;
pub mod project;
pub mod taesd_convert;
pub mod util;

use commands::AppState;
use config::AppConfig;
use engine::{start_engine, stop_engine, EngineState};
use mcp::{McpController, McpServerContext};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tauri::{Emitter, Manager, RunEvent};
use tokio::sync::Mutex;

static PENDING_OPEN_FILES: OnceLock<StdMutex<Vec<String>>> = OnceLock::new();

fn pending_open_files() -> &'static StdMutex<Vec<String>> {
    PENDING_OPEN_FILES.get_or_init(|| StdMutex::new(Vec::new()))
}

pub fn take_pending_open_files() -> Vec<String> {
    pending_open_files().lock().map(|mut p| std::mem::take(&mut *p)).unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            let cwd_path = std::path::Path::new(&cwd);
            for arg in args.iter().skip(1) {
                let p = std::path::Path::new(arg);
                let resolved = if p.is_absolute() { p.to_path_buf() } else { cwd_path.join(p) };
                if util::is_sngtoo_path(&resolved) {
                    let path_str = resolved.to_string_lossy().to_string();
                    if let Ok(mut pending) = pending_open_files().lock() {
                        pending.push(path_str.clone());
                    }
                    let _ = app.emit("open-sngtoo-file", path_str);
                    break;
                }
            }
        }))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(debug_assertions)]
    {
        builder = builder.plugin(
            tauri_plugin_mcp_bridge::Builder::new().bind_address("127.0.0.1").build(),
        );
    }

    let app = builder
        .setup(move |app| {
            let (cfg, startup_warning) = AppConfig::load_with_warning();
            let engine = Arc::new(Mutex::new(EngineState::new(&cfg)));
            let config_arc = Arc::new(Mutex::new(cfg.clone()));
            let client = reqwest::Client::new();
            let mcp = Arc::new(Mutex::new(McpController::default()));
            let mcp_workspace = Arc::new(crate::mcp::WorkspaceBridge::default());
            app.manage(AppState {
                config: Arc::clone(&config_arc),
                engine: Arc::clone(&engine),
                client: client.clone(),
                pending_meta: Arc::new(Mutex::new(HashMap::new())),
                saved_jobs: Arc::new(Mutex::new(HashMap::new())),
                saving_jobs: Arc::new(Mutex::new(HashSet::new())),
                mcp: Arc::clone(&mcp),
                mcp_workspace: Arc::clone(&mcp_workspace),
                startup_warning,
            });

            let (eng, cfg_clone, cli) = (Arc::clone(&engine), cfg.clone(), client.clone());
            tauri::async_runtime::spawn(async move {
                let _ = start_engine(&eng, &cfg_clone, &cli).await;
            });
            let mcp_ctx = McpServerContext {
                app: app.handle().clone(),
                config: config_arc,
                engine,
                client,
                workspace: mcp_workspace,
            };
            tauri::async_runtime::spawn(async move {
                let mut ctrl = mcp.lock().await;
                ctrl.set_context(mcp_ctx);
                let _ = ctrl.sync_with_config().await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_build_info, commands::get_config, commands::get_startup_warning, commands::take_pending_open_files,
            commands::mcp_workspace_response,
            commands::save_config, commands::get_server_status, commands::restart_server,
            commands::get_model_status, commands::unload_model, commands::prepare_for_update,
            commands::get_logs, commands::get_mcp_info, commands::set_mcp_enabled,
            commands::get_catalog, commands::refresh_catalog, commands::get_lora_index,
            commands::get_lora_thumbnail, commands::set_lora_favorite, commands::set_lora_cover, commands::pick_lora_cover_path,
            commands::get_lora_civitai_info, commands::open_external_url, commands::submit_generation,
            commands::poll_job, commands::cancel_job, commands::refine_image,
            commands::detect_detailer_crops_cmd, commands::remove_background, commands::generate_depth_map,
            commands::get_preprocessors_status, commands::open_preprocessors_folder,
            commands::inspect_image_meta, commands::interrogate_image, commands::download_wd14_model,
            commands::get_detailer_models, commands::open_detectors_folder, commands::list_gallery,
            commands::get_taesd_models, commands::download_taesd_model, commands::open_taesd_folder,
            commands::delete_gallery_item, commands::open_output_folder, commands::reveal_file,
            commands::get_launch_file, commands::pick_sngtoo_open_path, commands::pick_sngtoo_save_path,
            commands::read_sngtoo_file, commands::write_sngtoo_file, commands::get_sngtoo_file_stamps, commands::update_ui_prefs,
            commands::read_session, commands::write_session,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Sngtoo");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let eng = Arc::clone(&app_handle.state::<AppState>().engine);
            tauri::async_runtime::block_on(async move { stop_engine(&eng).await; });
        }
    });
}
