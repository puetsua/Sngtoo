use crate::util::{default_true, write_atomic};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const UPSCALER_SUBDIR_CANDIDATES: &[&str] = &["upscale_models", "upscalers", "esrgan", "realesrgan"];
const EMBD_SUBDIR_CANDIDATES: &[&str] = &["embeddings", "textual_inversion", "embd"];

fn backup_corrupt_config(path: &Path) -> Result<PathBuf, String> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    for attempt in 0..100 {
        let name = if attempt == 0 {
            format!("sngtoo.json.bak-{stamp}")
        } else {
            format!("sngtoo.json.bak-{stamp}-{attempt}")
        };
        let backup = path.with_file_name(name);
        if !backup.exists() {
            std::fs::rename(path, &backup)
                .map_err(|e| format!("Failed to back up corrupt config: {e}"))?;
            return Ok(backup);
        }
    }
    Err("Failed to choose a backup filename for corrupt config".into())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraRecent {
    pub path: String,
    #[serde(default)]
    pub used_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub engine_dir: String,
    pub model_dirs: Vec<String>,
    #[serde(default)]
    pub upscaler_dir: String,
    #[serde(default)]
    pub embd_dir: String,
    #[serde(default)]
    pub lora_dir: String,
    #[serde(default)]
    pub taesd_dir: String,
    #[serde(default)]
    pub detectors_dir: String,
    #[serde(default)]
    pub preprocessors_dir: String,
    pub output_dir: String,
    #[serde(default = "default_filename_template")]
    pub filename_template: String,
    #[serde(default)]
    pub save_intermediate_images: bool,
    #[serde(default = "default_true")]
    pub restore_session_on_launch: bool,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_ui_scale")]
    pub ui_scale: f32,
    pub port: u16,
    #[serde(default = "default_true")]
    pub mcp_enabled: bool,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default)]
    pub extra_args: Vec<String>,
    #[serde(default)]
    pub offload_to_cpu: bool,
    #[serde(default)]
    pub vae_on_cpu: bool,
    #[serde(default)]
    pub clip_on_cpu: bool,
    #[serde(default = "default_true")]
    pub flash_attn: bool,
    #[serde(default)]
    pub vae_tiling: bool,
    #[serde(default = "default_true")]
    pub unload_on_model_switch: bool,
    #[serde(default)]
    pub lora_favorites: Vec<String>,
    #[serde(default)]
    pub lora_recent: Vec<LoraRecent>,
    #[serde(default)]
    pub lora_covers: HashMap<String, String>,
    #[serde(default = "default_true")]
    pub civitai_enabled: bool,
    #[serde(default)]
    pub recent_files: Vec<String>,
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: u32,
    #[serde(default)]
    pub filmstrip_collapsed: bool,
    #[serde(default)]
    pub merged_preview_only: bool,
    #[serde(default = "default_true")]
    pub lora_browser_left_open: bool,
    #[serde(default = "default_true")]
    pub lora_browser_right_open: bool,
    #[serde(default = "default_preview_mode")]
    pub preview_mode: String,
    /// The one global sampling set, saved like other UI settings.
    /// Switching base models never changes it; None until first edited.
    #[serde(default)]
    pub steps: Option<u32>,
    #[serde(default)]
    pub cfg_scale: Option<f32>,
    #[serde(default)]
    pub sampling_method: Option<String>,
    #[serde(default)]
    pub scheduler: Option<String>,
    #[serde(default)]
    pub clip_skip: Option<i32>,
    /// Per-model architecture overrides keyed by model file id, chosen in
    /// the Components panel when header/filename detection disagrees.
    #[serde(default)]
    pub model_arch_overrides: HashMap<String, String>,
}

fn default_sidebar_width() -> u32 { 480 }
fn default_preview_mode() -> String { "proj".into() }
fn default_ui_scale() -> f32 { 1.0 }
fn default_mcp_port() -> u16 { 17861 }
fn default_filename_template() -> String { "{date}/{seq:5d}_{seed}".into() }
fn default_language() -> String { "en".into() }

fn detect_subdir(model_dirs: &[String], candidates: &[&str]) -> String {
    for dir in model_dirs.iter().map(|d| d.trim()).filter(|d| !d.is_empty()) {
        for sub in candidates {
            let p = Path::new(dir).join(sub);
            if p.is_dir() {
                return p.to_string_lossy().to_string();
            }
        }
    }
    String::new()
}

fn detect_upscaler_dir(model_dirs: &[String]) -> String {
    detect_subdir(model_dirs, UPSCALER_SUBDIR_CANDIDATES)
}

fn detect_embd_dir(model_dirs: &[String]) -> String {
    detect_subdir(model_dirs, EMBD_SUBDIR_CANDIDATES)
}

impl AppConfig {
    pub fn resolve_base_dir() -> PathBuf {
        let has_server = |p: &Path| p.join("engine").join("sd-server.exe").exists();
        if let Ok(cwd) = std::env::current_dir() {
            if has_server(&cwd) {
                return cwd;
            }
            if let Some(parent) = cwd.parent().filter(|p| has_server(p)) {
                return parent.to_path_buf();
            }
        }
        if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
            if let Some(found) = dir.ancestors().take(4).find(|a| has_server(a)) {
                return found.to_path_buf();
            }
            return dir;
        }
        PathBuf::from(".")
    }

    pub fn config_path() -> PathBuf { Self::resolve_base_dir().join("sngtoo.json") }
    pub fn detectors_dir(&self) -> PathBuf {
        let t = self.detectors_dir.trim();
        if !t.is_empty() { PathBuf::from(t) } else { PathBuf::from(&self.engine_dir).join("detectors") }
    }
    pub fn preprocessors_dir(&self) -> PathBuf {
        let t = self.preprocessors_dir.trim();
        if !t.is_empty() { PathBuf::from(t) } else { PathBuf::from(&self.engine_dir).join("preprocessors") }
    }

    pub fn default_config() -> Self {
        let base = Self::resolve_base_dir();
        let model_dirs = vec![base.join("models").to_string_lossy().to_string()];
        let upscaler_dir = detect_upscaler_dir(&model_dirs);
        let embd_dir = detect_embd_dir(&model_dirs);
        Self {
            engine_dir: base.join("engine").to_string_lossy().to_string(),
            model_dirs,
            upscaler_dir,
            embd_dir,
            lora_dir: String::new(),
            taesd_dir: String::new(),
            detectors_dir: String::new(),
            preprocessors_dir: String::new(),
            output_dir: base.join("outputs").to_string_lossy().to_string(),
            filename_template: default_filename_template(),
            save_intermediate_images: false,
            restore_session_on_launch: true,
            language: default_language(),
            ui_scale: default_ui_scale(),
            port: 17860,
            mcp_enabled: true,
            mcp_port: default_mcp_port(),
            extra_args: Vec::new(),
            offload_to_cpu: false,
            vae_on_cpu: false,
            clip_on_cpu: false,
            flash_attn: true,
            vae_tiling: false,
            unload_on_model_switch: true,
            lora_favorites: Vec::new(),
            lora_recent: Vec::new(),
            lora_covers: HashMap::new(),
            civitai_enabled: true,
            recent_files: Vec::new(),
            sidebar_width: default_sidebar_width(),
            filmstrip_collapsed: false,
            merged_preview_only: false,
            lora_browser_left_open: true,
            lora_browser_right_open: true,
            preview_mode: default_preview_mode(),
            steps: None,
            cfg_scale: None,
            sampling_method: None,
            scheduler: None,
            clip_skip: None,
            model_arch_overrides: HashMap::new(),
        }
    }

    pub fn load() -> Self { Self::load_with_warning().0 }

    pub fn load_with_warning() -> (Self, Option<String>) {
        let base = Self::resolve_base_dir();
        let path = Self::config_path();
        match std::fs::read_to_string(&path) {
            Ok(content) => match serde_json::from_str::<Self>(&content) {
                Ok(mut cfg) => {
                    let mut healed = false;
                    if !Path::new(&cfg.engine_dir).join("sd-server.exe").exists() {
                        let fallback = base.join("engine");
                        if fallback.join("sd-server.exe").exists() {
                            cfg.engine_dir = fallback.to_string_lossy().to_string();
                            healed = true;
                        }
                    }
                    if cfg.output_dir.trim().is_empty() {
                        cfg.output_dir = base.join("outputs").to_string_lossy().to_string();
                        healed = true;
                    } else {
                        let _ = std::fs::create_dir_all(&cfg.output_dir);
                    }
                    if cfg.upscaler_dir.is_empty() {
                        cfg.upscaler_dir = detect_upscaler_dir(&cfg.model_dirs);
                    }
                    if cfg.embd_dir.is_empty() {
                        cfg.embd_dir = detect_embd_dir(&cfg.model_dirs);
                    }
                    if healed {
                        let _ = cfg.save();
                    }
                    (cfg, None)
                }
                Err(e) => match backup_corrupt_config(&path) {
                    Ok(backup) => {
                        let cfg = Self::default_config();
                        let _ = cfg.save();
                        (cfg, Some(format!(
                            "sngtoo.json could not be parsed ({e}); the corrupt file was backed up to {} and default settings were restored.",
                            backup.display()
                        )))
                    }
                    Err(backup_err) => (Self::default_config(), Some(format!(
                        "sngtoo.json could not be parsed ({e}) and could not be backed up ({backup_err}); using defaults without overwriting the file."
                    ))),
                },
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let cfg = Self::default_config();
                let _ = cfg.save();
                (cfg, None)
            }
            Err(e) => (
                Self::default_config(),
                Some(format!("Failed to read sngtoo.json: {e}. Using default settings.")),
            ),
        }
    }

    pub fn save(&self) -> Result<(), String> {
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        write_atomic(&Self::config_path(), json.as_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sngtoo_config_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn backs_up_corrupt_config_file() {
        let dir = test_dir("backup");
        let path = dir.join("sngtoo.json");
        std::fs::write(&path, "{broken").unwrap();
        let backup = backup_corrupt_config(&path).expect("backup should succeed");
        assert!(!path.exists());
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), "{broken");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_config_atomically() {
        let dir = test_dir("atomic");
        let path = dir.join("sngtoo.json");
        write_atomic(&path, br#"{"ok":true}"#).expect("atomic save should succeed");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"ok":true}"#);
        let mut entries: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        entries.sort();
        assert_eq!(entries, vec!["sngtoo.json".to_string()]);
        write_atomic(&path, br#"{"ok":false}"#).expect("overwrite should succeed");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"ok":false}"#);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn detects_generic_upscaler_and_embedding_subdirs() {
        let dir = test_dir("subdirs");
        let models = dir.join("models");
        let upscalers = models.join("upscalers");
        let embd = models.join("textual_inversion");
        std::fs::create_dir_all(&upscalers).unwrap();
        std::fs::create_dir_all(&embd).unwrap();
        let dirs = vec![models.to_string_lossy().to_string()];
        assert_eq!(detect_upscaler_dir(&dirs), upscalers.to_string_lossy());
        assert_eq!(detect_embd_dir(&dirs), embd.to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn default_config_uses_app_local_models_dir() {
        let cfg = AppConfig::default_config();
        let expected = AppConfig::resolve_base_dir().join("models").to_string_lossy().to_string();
        assert_eq!(cfg.model_dirs, vec![expected]);
        assert!(!cfg.upscaler_dir.to_ascii_lowercase().contains("comfyui"));
    }

    #[test]
    fn custom_detectors_and_preprocessors_dirs_override_engine_defaults() {
        let mut cfg = AppConfig::default_config();
        assert_eq!(cfg.detectors_dir(), PathBuf::from(&cfg.engine_dir).join("detectors"));
        assert_eq!(cfg.preprocessors_dir(), PathBuf::from(&cfg.engine_dir).join("preprocessors"));
        cfg.detectors_dir = r"D:\custom\det".into();
        cfg.preprocessors_dir = r"D:\custom\prep".into();
        assert_eq!(cfg.detectors_dir(), PathBuf::from(r"D:\custom\det"));
        assert_eq!(cfg.preprocessors_dir(), PathBuf::from(r"D:\custom\prep"));
    }
}
