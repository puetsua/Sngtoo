use crate::config::AppConfig;
use serde::Serialize;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Create (once) a Job Object configured to terminate every assigned child
/// process when the last handle to the job closes — including when Sngtoo is
/// killed abruptly or crashes and never gets to run its exit cleanup.
#[cfg(windows)]
fn kill_on_close_job() -> Option<windows_sys::Win32::Foundation::HANDLE> {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    static JOB: OnceLock<usize> = OnceLock::new();
    let raw = *JOB.get_or_init(|| unsafe {
        let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if handle.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            CloseHandle(handle);
            return 0;
        }
        handle as usize
    });
    if raw == 0 {
        None
    } else {
        Some(raw as HANDLE)
    }
}

#[cfg(windows)]
fn assign_to_kill_on_close_job(child: &Child) {
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    if let (Some(job), Some(handle)) = (kill_on_close_job(), child.raw_handle()) {
        unsafe {
            let _ = AssignProcessToJobObject(job, handle);
        }
    }
}

const MAX_LOG_LINES: usize = 500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub state: String, // "stopped" | "starting" | "ready" | "error"
    pub port: u16,
    pub base_url: String,
    pub error: Option<String>,
    pub engine_path: String,
    pub circular_mode: String, // "none" | "both" | "x" | "y"
}

pub struct EngineState {
    pub child: Option<Child>,
    pub state: String,
    pub port: u16,
    pub error: Option<String>,
    pub engine_path: String,
    pub circular_mode: String,
    pub logs: VecDeque<String>,
    pub run_id: u64,
}

pub fn normalize_circular_mode(raw: &str) -> &'static str {
    match raw.trim().to_lowercase().as_str() {
        "both" | "xy" | "all" | "circular" => "both",
        "x" | "horizontal" | "circularx" => "x",
        "y" | "vertical" | "circulary" => "y",
        _ => "none",
    }
}

impl EngineState {
    pub fn new(cfg: &AppConfig) -> Self {
        let engine_path = PathBuf::from(&cfg.engine_dir)
            .join("sd-server.exe")
            .to_string_lossy()
            .to_string();
        Self {
            child: None,
            state: "stopped".to_string(),
            port: cfg.port,
            error: None,
            engine_path,
            circular_mode: "none".to_string(),
            logs: VecDeque::with_capacity(MAX_LOG_LINES),
            run_id: 0,
        }
    }

    pub fn push_log(&mut self, line: String) {
        if self.logs.len() >= MAX_LOG_LINES {
            self.logs.pop_front();
        }
        self.logs.push_back(line);
    }

    pub fn snapshot(&self) -> ServerStatus {
        ServerStatus {
            state: self.state.clone(),
            port: self.port,
            base_url: format!("http://127.0.0.1:{}", self.port),
            error: self.error.clone(),
            engine_path: self.engine_path.clone(),
            circular_mode: self.circular_mode.clone(),
        }
    }
}

pub async fn is_server_alive(port: u16, client: &reqwest::Client) -> bool {
    let url = format!("http://127.0.0.1:{port}/sdcpp/v1/capabilities");
    matches!(
        client
            .get(&url)
            .timeout(std::time::Duration::from_millis(800))
            .send()
            .await,
        Ok(r) if r.status().is_success()
    )
}

pub async fn stop_engine(engine: &Arc<Mutex<EngineState>>) {
    let mut guard = engine.lock().await;
    guard.run_id = guard.run_id.wrapping_add(1);
    if let Some(mut child) = guard.child.take() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    guard.state = "stopped".to_string();
}

fn spawn_engine_watcher(engine: Arc<Mutex<EngineState>>, run_id: u64) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            let mut guard = engine.lock().await;
            if guard.run_id != run_id || guard.state != "ready" {
                break;
            }
            let exit_detail = match guard.child.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => Some(format!("exit status {status}")),
                    Ok(None) => None,
                    Err(e) => Some(format!("wait error: {e}")),
                },
                None => Some("process handle missing".to_string()),
            };
            if let Some(detail) = exit_detail {
                let tail: Vec<String> = guard.logs.iter().rev().take(8).cloned().collect();
                let msg = format!(
                    "sd-server exited unexpectedly ({detail}). Recent logs:\n{}",
                    tail.into_iter().rev().collect::<Vec<_>>().join("\n")
                );
                guard.state = "error".to_string();
                guard.error = Some(msg.clone());
                guard.child = None;
                guard.push_log(format!("[sngtoo] {msg}"));
                break;
            }
        }
    });
}

pub async fn start_engine(
    engine: &Arc<Mutex<EngineState>>,
    cfg: &AppConfig,
    client: &reqwest::Client,
) -> Result<ServerStatus, String> {
    let cur_mode = engine.lock().await.circular_mode.clone();
    start_engine_with_circular(engine, cfg, client, &cur_mode).await
}

pub async fn ensure_engine_circular_mode(
    engine: &Arc<Mutex<EngineState>>,
    cfg: &AppConfig,
    client: &reqwest::Client,
    requested_mode: &str,
) -> Result<(), String> {
    let target = normalize_circular_mode(requested_mode);
    // If the engine is already starting (with any mode), wait for it to
    // settle instead of killing it and restarting a second time.
    let mut waited = 0;
    loop {
        let (state_str, mode) = {
            let g = engine.lock().await;
            (g.state.clone(), g.circular_mode.clone())
        };
        if state_str == "ready" && mode == target {
            return Ok(());
        }
        if state_str == "starting" && waited < 120 {
            waited += 1;
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            continue;
        }
        break;
    }
    start_engine_with_circular(engine, cfg, client, target).await?;
    Ok(())
}

pub async fn start_engine_with_circular(
    engine: &Arc<Mutex<EngineState>>,
    cfg: &AppConfig,
    client: &reqwest::Client,
    circular_mode: &str,
) -> Result<ServerStatus, String> {
    let norm_circular = normalize_circular_mode(circular_mode).to_string();
    stop_engine(engine).await;

    let exe_path = PathBuf::from(&cfg.engine_dir).join("sd-server.exe");
    {
        let mut guard = engine.lock().await;
        guard.state = "starting".to_string();
        guard.error = None;
        guard.port = cfg.port;
        guard.engine_path = exe_path.to_string_lossy().to_string();
    }
    if !exe_path.exists() {
        let msg = format!("sd-server.exe not found at {}", exe_path.display());
        let mut guard = engine.lock().await;
        guard.state = "error".to_string();
        guard.error = Some(msg.clone());
        guard.engine_path = exe_path.to_string_lossy().to_string();
        return Err(msg);
    }

    let _ = std::fs::create_dir_all(&cfg.output_dir);

    let mut args: Vec<String> = vec![
        "--listen-ip".into(),
        "127.0.0.1".into(),
        "--listen-port".into(),
        cfg.port.to_string(),
        "--output-dir".into(),
        cfg.output_dir.clone(),
        "--completed-ttl-seconds".into(),
        "1800".into(),
        "--taesd-preview-only".into(),
    ];

    for dir in &cfg.model_dirs {
        let trimmed = dir.trim();
        if !trimmed.is_empty() && PathBuf::from(trimmed).exists() {
            args.push("--model-dir".into());
            args.push(trimmed.to_string());
        }
    }

    let taesd_cache_root = AppConfig::resolve_base_dir().join("cache").join("taesd");
    let _ = std::fs::create_dir_all(taesd_cache_root.join("vae_approx"));
    let model_dirs_clone = cfg.model_dirs.clone();
    let cache_root_clone = taesd_cache_root.clone();
    let (_, taesd_logs) = tokio::task::spawn_blocking(move || {
        crate::taesd_convert::sync_comfy_taesd_cache(&model_dirs_clone, &cache_root_clone)
    })
    .await
    .unwrap_or_else(|_| (None, Vec::new()));
    let taesd_str = taesd_cache_root.to_string_lossy().to_string();
    if !cfg
        .model_dirs
        .iter()
        .any(|d| d.trim().eq_ignore_ascii_case(&taesd_str))
    {
        args.push("--model-dir".into());
        args.push(taesd_str);
    }

    if !cfg.upscaler_dir.trim().is_empty() && PathBuf::from(cfg.upscaler_dir.trim()).exists() {
        args.push("--hires-upscalers-dir".into());
        args.push(cfg.upscaler_dir.trim().to_string());
    }

    if !cfg.embd_dir.trim().is_empty() && PathBuf::from(cfg.embd_dir.trim()).exists() {
        args.push("--embd-dir".into());
        args.push(cfg.embd_dir.trim().to_string());
    }

    if cfg.offload_to_cpu {
        args.push("--offload-to-cpu".into());
    }
    if cfg.vae_on_cpu {
        args.push("--vae-on-cpu".into());
    }
    if cfg.clip_on_cpu {
        args.push("--clip-on-cpu".into());
    }
    if cfg.flash_attn {
        args.push("--diffusion-fa".into());
    }
    if cfg.vae_tiling {
        args.push("--vae-tiling".into());
    }
    match norm_circular.as_str() {
        "both" => args.push("--circular".into()),
        "x" => args.push("--circularx".into()),
        "y" => args.push("--circulary".into()),
        _ => {}
    }
    for extra in &cfg.extra_args {
        let t = extra.trim();
        if !t.is_empty() {
            args.push(t.to_string());
        }
    }

    let mut cmd = Command::new(&exe_path);
    cmd.args(&args)
        .current_dir(&cfg.engine_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            let msg = format!("Failed to spawn sd-server.exe: {e}");
            let mut guard = engine.lock().await;
            guard.state = "error".to_string();
            guard.error = Some(msg.clone());
            guard.child = None;
            return Err(msg);
        }
    };

    #[cfg(windows)]
    assign_to_kill_on_close_job(&child);

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let run_id = {
        let mut guard = engine.lock().await;
        guard.child = Some(child);
        guard.state = "starting".to_string();
        guard.port = cfg.port;
        guard.error = None;
        guard.engine_path = exe_path.to_string_lossy().to_string();
        guard.circular_mode = norm_circular.clone();
        guard.run_id = guard.run_id.wrapping_add(1);
        for line in taesd_logs {
            guard.push_log(line);
        }
        guard.push_log(format!(
            "[sngtoo] launching {} {}",
            exe_path.display(),
            args.join(" ")
        ));
        guard.run_id
    };

    if let Some(out) = stdout {
        let eng = Arc::clone(engine);
        tokio::spawn(async move {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let mut g = eng.lock().await;
                g.push_log(line);
            }
        });
    }
    if let Some(err) = stderr {
        let eng = Arc::clone(engine);
        tokio::spawn(async move {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let mut g = eng.lock().await;
                g.push_log(line);
            }
        });
    }

    for _ in 0..60 {
        {
            let mut guard = engine.lock().await;
            if let Some(ch) = guard.child.as_mut() {
                if let Ok(Some(exit)) = ch.try_wait() {
                    let tail: Vec<String> = guard.logs.iter().rev().take(8).cloned().collect();
                    let msg = format!(
                        "sd-server exited early ({exit}). Recent logs:\n{}",
                        tail.into_iter().rev().collect::<Vec<_>>().join("\n")
                    );
                    guard.state = "error".to_string();
                    guard.error = Some(msg.clone());
                    guard.child = None;
                    return Err(msg);
                }
            }
        }

        if is_server_alive(cfg.port, client).await {
            let snapshot = {
                let mut guard = engine.lock().await;
                guard.state = "ready".to_string();
                guard.error = None;
                guard.snapshot()
            };
            spawn_engine_watcher(Arc::clone(engine), run_id);
            return Ok(snapshot);
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }

    let msg = "Timed out waiting for sd-server to become ready.".to_string();
    let mut guard = engine.lock().await;
    if let Some(mut child) = guard.child.take() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    guard.state = "error".to_string();
    guard.error = Some(msg.clone());
    Err(msg)
}
