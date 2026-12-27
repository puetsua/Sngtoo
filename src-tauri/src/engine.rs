use crate::config::AppConfig;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
fn assign_to_kill_on_close_job(child: &Child) {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: OnceLock<usize> = OnceLock::new();
    let raw = *JOB.get_or_init(|| unsafe {
        let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if h.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            CloseHandle(h);
            return 0;
        }
        h as usize
    });
    if raw != 0 {
        if let Some(handle) = child.raw_handle() {
            unsafe {
                let _ = AssignProcessToJobObject(raw as HANDLE, handle);
            }
        }
    }
}

const MAX_LOG_LINES: usize = 500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub state: String,
    pub port: u16,
    pub base_url: String,
    pub error: Option<String>,
    pub engine_path: String,
    pub circular_mode: String,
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
        Self {
            child: None,
            state: "stopped".into(),
            port: cfg.port,
            error: None,
            engine_path: PathBuf::from(&cfg.engine_dir).join("sd-server.exe").to_string_lossy().into(),
            circular_mode: "none".into(),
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

    fn recent_log_tail(&self) -> String {
        let mut tail: Vec<&str> = self.logs.iter().rev().take(8).map(String::as_str).collect();
        tail.reverse();
        tail.join("\n")
    }

    fn set_error(&mut self, msg: String) -> String {
        self.state = "error".into();
        self.error = Some(msg.clone());
        self.child = None;
        msg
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

fn spawn_log_reader<R: AsyncRead + Unpin + Send + 'static>(engine: Arc<Mutex<EngineState>>, pipe: Option<R>) {
    if let Some(p) = pipe {
        tokio::spawn(async move {
            let mut lines = BufReader::new(p).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                engine.lock().await.push_log(line);
            }
        });
    }
}

pub async fn is_server_alive(port: u16, client: &reqwest::Client) -> bool {
    let url = format!("http://127.0.0.1:{port}/sdcpp/v1/capabilities");
    matches!(
        client.get(&url).timeout(std::time::Duration::from_millis(800)).send().await,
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
    guard.state = "stopped".into();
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
                None => Some("process handle missing".into()),
            };
            if let Some(detail) = exit_detail {
                let msg = format!("sd-server exited unexpectedly ({detail}). Recent logs:\n{}", guard.recent_log_tail());
                guard.set_error(msg.clone());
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

fn normalize_model_ref(value: &str) -> String {
    let norm = value.trim().replace('\\', "/");
    #[cfg(windows)]
    {
        return norm.to_ascii_lowercase();
    }
    #[cfg(not(windows))]
    {
        norm
    }
}

fn non_empty_str(s: &str) -> Option<&str> {
    let trimmed = s.trim();
    if trimmed.is_empty() { None } else { Some(trimmed) }
}

fn primary_base_model_key<'a>(slots: &'a HashMap<String, String>) -> Option<&'a str> {
    slots
        .get("diffusion_model")
        .and_then(|s| non_empty_str(s))
        .or_else(|| slots.get("model").and_then(|s| non_empty_str(s)))
}

fn should_unload_for_model_switch(status: &serde_json::Value, requested_slots: &HashMap<String, String>) -> bool {
    let state = status.get("state").and_then(serde_json::Value::as_str).unwrap_or("empty");
    if state == "empty" {
        return false;
    }
    let loaded = status.get("models").and_then(|m| {
        m.get("diffusion_model")
            .and_then(serde_json::Value::as_str)
            .and_then(non_empty_str)
            .or_else(|| m.get("model").and_then(serde_json::Value::as_str).and_then(non_empty_str))
    });
    let requested = primary_base_model_key(requested_slots);
    match (loaded, requested) {
        (Some(l), Some(r)) => normalize_model_ref(l) != normalize_model_ref(r),
        _ => false,
    }
}

fn model_switch_lock() -> &'static Mutex<()> {
    static LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub async fn ensure_engine_ready_for_model(
    engine: &Arc<Mutex<EngineState>>,
    cfg: &AppConfig,
    client: &reqwest::Client,
    requested_mode: &str,
    requested_slots: &HashMap<String, String>,
) -> Result<(), String> {
    let _switch_guard = model_switch_lock().lock().await;
    let target = normalize_circular_mode(requested_mode);
    for _ in 0..120 {
        let (state_str, mode) = {
            let g = engine.lock().await;
            (g.state.clone(), g.circular_mode.clone())
        };
        if state_str == "ready" && mode == target {
            if cfg.unload_on_model_switch {
                let url = format!("http://127.0.0.1:{}/sdcpp/v1/models/status", cfg.port);
                if let Ok(resp) = client.get(url).timeout(std::time::Duration::from_secs(3)).send().await {
                    if let Ok(status) = resp.json::<serde_json::Value>().await {
                        if should_unload_for_model_switch(&status, requested_slots) {
                            let next = primary_base_model_key(requested_slots).unwrap_or("unknown");
                            engine.lock().await.push_log(format!(
                                "[sngtoo] unloading current base model before loading '{next}'"
                            ));
                            start_engine_with_circular(engine, cfg, client, target).await?;
                        }
                    }
                }
            }
            return Ok(());
        }
        if state_str != "starting" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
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
    let exe_str = exe_path.to_string_lossy().to_string();
    {
        let mut guard = engine.lock().await;
        guard.state = "starting".into();
        guard.error = None;
        guard.port = cfg.port;
        guard.engine_path = exe_str.clone();
        if !exe_path.exists() {
            return Err(guard.set_error(format!("sd-server.exe not found at {}", exe_path.display())));
        }
    }

    let _ = std::fs::create_dir_all(&cfg.output_dir);
    let mut args: Vec<String> = vec![
        "--listen-ip".into(), "127.0.0.1".into(),
        "--listen-port".into(), cfg.port.to_string(),
        "--output-dir".into(), cfg.output_dir.clone(),
        "--completed-ttl-seconds".into(), "1800".into(),
        "--taesd-preview-only".into(),
    ];
    for dir in &cfg.model_dirs {
        let t = dir.trim();
        if !t.is_empty() && PathBuf::from(t).exists() {
            args.extend(["--model-dir".into(), t.to_string()]);
        }
    }

    let taesd_root = AppConfig::resolve_base_dir().join("cache").join("taesd");
    let _ = std::fs::create_dir_all(taesd_root.join("vae_approx"));
    let (dirs_c, taesd_override, root_c) = (cfg.model_dirs.clone(), cfg.taesd_dir.clone(), taesd_root.clone());
    let (_, taesd_logs) = tokio::task::spawn_blocking(move || {
        crate::taesd_convert::sync_taesd_cache_with_override(&dirs_c, &taesd_override, &root_c)
    })
    .await
    .unwrap_or_else(|_| (None, Vec::new()));
    let taesd_str = taesd_root.to_string_lossy().to_string();
    if !cfg.model_dirs.iter().any(|d| d.trim().eq_ignore_ascii_case(&taesd_str)) {
        args.extend(["--model-dir".into(), taesd_str]);
    }

    for (flag, val) in [
        ("--lora-model-dir", &cfg.lora_dir),
        ("--hires-upscalers-dir", &cfg.upscaler_dir),
        ("--embd-dir", &cfg.embd_dir),
    ] {
        let t = val.trim();
        if !t.is_empty() && PathBuf::from(t).exists() {
            args.extend([flag.into(), t.to_string()]);
        }
    }
    for (enabled, flag) in [
        (cfg.offload_to_cpu, "--offload-to-cpu"),
        (cfg.vae_on_cpu, "--vae-on-cpu"),
        (cfg.clip_on_cpu, "--clip-on-cpu"),
        (cfg.flash_attn, "--diffusion-fa"),
        (cfg.vae_tiling, "--vae-tiling"),
    ] {
        if enabled {
            args.push(flag.into());
        }
    }
    match norm_circular.as_str() {
        "both" => args.push("--circular".into()),
        "x" => args.push("--circularx".into()),
        "y" => args.push("--circulary".into()),
        _ => {}
    }
    args.extend(cfg.extra_args.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).map(String::from));

    let mut cmd = Command::new(&exe_path);
    cmd.args(&args).current_dir(&cfg.engine_dir).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return Err(engine.lock().await.set_error(format!("Failed to spawn sd-server.exe: {e}"))),
    };
    #[cfg(windows)]
    assign_to_kill_on_close_job(&child);

    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let run_id = {
        let mut g = engine.lock().await;
        g.child = Some(child);
        g.state = "starting".into();
        g.port = cfg.port;
        g.error = None;
        g.engine_path = exe_str;
        g.circular_mode = norm_circular;
        g.run_id = g.run_id.wrapping_add(1);
        for line in taesd_logs {
            g.push_log(line);
        }
        g.push_log(format!("[sngtoo] launching {} {}", exe_path.display(), args.join(" ")));
        g.run_id
    };
    spawn_log_reader(Arc::clone(engine), stdout);
    spawn_log_reader(Arc::clone(engine), stderr);

    for _ in 0..60 {
        {
            let mut g = engine.lock().await;
            if let Some(Ok(Some(exit))) = g.child.as_mut().map(Child::try_wait) {
                let msg = format!("sd-server exited early ({exit}). Recent logs:\n{}", g.recent_log_tail());
                return Err(g.set_error(msg));
            }
        }
        if is_server_alive(cfg.port, client).await {
            let snapshot = {
                let mut g = engine.lock().await;
                g.state = "ready".into();
                g.error = None;
                g.snapshot()
            };
            spawn_engine_watcher(Arc::clone(engine), run_id);
            return Ok(snapshot);
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }

    let mut g = engine.lock().await;
    if let Some(mut child) = g.child.take() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    Err(g.set_error("Timed out waiting for sd-server to become ready.".into()))
}

#[cfg(test)]
mod model_switch_tests {
    use super::should_unload_for_model_switch;
    use serde_json::json;
    use std::collections::HashMap;

    fn slots(entries: &[(&str, &str)]) -> HashMap<String, String> {
        entries.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect()
    }

    #[test]
    fn unloads_only_when_loaded_base_model_differs() {
        let empty = json!({ "state": "empty", "models": {} });
        let req_a = slots(&[("model", "checkpoints/model_a.safetensors")]);
        assert!(!should_unload_for_model_switch(&empty, &req_a));

        let loaded_a = json!({ "state": "loaded", "models": { "model": "checkpoints\\model_a.safetensors" } });
        assert!(!should_unload_for_model_switch(&loaded_a, &req_a));

        let req_b = slots(&[("model", "checkpoints/model_b.safetensors")]);
        assert!(should_unload_for_model_switch(&loaded_a, &req_b));

        let loaded_diff = json!({ "state": "loaded", "models": { "diffusion_model": "diffusion_models/anima.safetensors" } });
        let req_same_diff = slots(&[("diffusion_model", "diffusion_models/anima.safetensors")]);
        let req_other_diff = slots(&[("diffusion_model", "diffusion_models/qwen.safetensors")]);
        assert!(!should_unload_for_model_switch(&loaded_diff, &req_same_diff));
        assert!(should_unload_for_model_switch(&loaded_diff, &req_other_diff));

        // Empty diffusion_model must fall back to model instead of returning None.
        let loaded_empty_diff = json!({ "state": "loaded", "models": { "diffusion_model": "", "model": "checkpoints/model_a.safetensors" } });
        let req_empty_diff_b = slots(&[("diffusion_model", "  "), ("model", "checkpoints/model_b.safetensors")]);
        assert!(should_unload_for_model_switch(&loaded_empty_diff, &req_empty_diff_b));

        #[cfg(windows)]
        {
            let loaded_upper = json!({ "state": "loaded", "models": { "model": "Checkpoints\\Model_A.safetensors" } });
            assert!(!should_unload_for_model_switch(&loaded_upper, &req_a));
        }
    }
}
