use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static CONFIG_SAVE_SEQ: AtomicU64 = AtomicU64::new(1);

fn backup_corrupt_config(path: &Path) -> Result<PathBuf, String> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    for attempt in 0..100 {
        let name = if attempt == 0 {
            format!("sngtoo.json.bak-{stamp}")
        } else {
            format!("sngtoo.json.bak-{stamp}-{attempt}")
        };
        let backup = path.with_file_name(name);
        if backup.exists() {
            continue;
        }
        std::fs::rename(path, &backup)
            .map_err(|e| format!("Failed to back up corrupt config: {e}"))?;
        return Ok(backup);
    }
    Err("Failed to choose a backup filename for corrupt config".to_string())
}

fn write_config_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let seq = CONFIG_SAVE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!(
        ".sngtoo.json.tmp-{}-{}",
        std::process::id(),
        seq
    ));
    if let Err(e) = std::fs::write(&tmp_path, content) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to write {}: {e}", tmp_path.display()));
    }
    if let Err(rename_err) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(path, content).map_err(|e| {
            format!(
                "Failed to save {} (rename: {rename_err}; write: {e})",
                path.display()
            )
        })?;
    }
    Ok(())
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
    pub output_dir: String,
    #[serde(default = "default_filename_template")]
    pub filename_template: String,
    /// Keep pre-detailer intermediate images when Face/Hand Fix runs automatically.
    #[serde(default)]
    pub save_intermediate_images: bool,
    /// Reopen the previous session's tabs and drafts on launch.
    #[serde(default = "default_true")]
    pub restore_session_on_launch: bool,
    #[serde(default = "default_language")]
    pub language: String,
    /// UI font-size multiplier (1.0 = default).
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
    /// Favorite LoRA paths/keys shown with a star in the LoRA browser.
    #[serde(default)]
    pub lora_favorites: Vec<String>,
    /// Recently used LoRAs, most recent first.
    #[serde(default)]
    pub lora_recent: Vec<LoraRecent>,
    /// Optional user-specified cover image path keyed by normalized LoRA path.
    #[serde(default)]
    pub lora_covers: HashMap<String, String>,
    /// Allow fetching LoRA metadata, preview images, and links from Civitai.
    #[serde(default = "default_true")]
    pub civitai_enabled: bool,
    /// Recently opened .sngtoo files, most recent first.
    #[serde(default)]
    pub recent_files: Vec<String>,
    /// Width of the control sidebar in CSS pixels.
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: u32,
    /// Whether the gallery filmstrip is collapsed.
    #[serde(default)]
    pub filmstrip_collapsed: bool,
    /// Whether the prompt editors are hidden in merged-preview-only mode.
    #[serde(default)]
    pub merged_preview_only: bool,
    /// LoRA browser left filter panel visibility.
    #[serde(default = "default_true")]
    pub lora_browser_left_open: bool,
    /// LoRA browser right detail panel visibility.
    #[serde(default = "default_true")]
    pub lora_browser_right_open: bool,
    /// Default live preview mode for new documents.
    #[serde(default = "default_preview_mode")]
    pub preview_mode: String,
}

fn default_sidebar_width() -> u32 {
    480
}

fn default_preview_mode() -> String {
    "proj".to_string()
}

fn default_true() -> bool {
    true
}

fn default_ui_scale() -> f32 {
    1.0
}

fn default_mcp_port() -> u16 {
    17861
}

fn default_filename_template() -> String {
    "{date}/{seq:5d}_{seed}".to_string()
}

fn default_language() -> String {
    "en".to_string()
}

impl AppConfig {
    pub fn resolve_base_dir() -> PathBuf {
        if let Ok(cwd) = std::env::current_dir() {
            if cwd.join("engine").join("sd-server.exe").exists() {
                return cwd;
            }
            if let Some(parent) = cwd.parent() {
                if parent.join("engine").join("sd-server.exe").exists() {
                    return parent.to_path_buf();
                }
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if dir.join("engine").join("sd-server.exe").exists() {
                    return dir.to_path_buf();
                }
                for ancestor in dir.ancestors().take(4) {
                    if ancestor.join("engine").join("sd-server.exe").exists() {
                        return ancestor.to_path_buf();
                    }
                }
                return dir.to_path_buf();
            }
        }
        PathBuf::from(".")
    }

    pub fn config_path() -> PathBuf {
        Self::resolve_base_dir().join("sngtoo.json")
    }

    pub fn detectors_dir(&self) -> PathBuf {
        PathBuf::from(&self.engine_dir).join("detectors")
    }

    pub fn preprocessors_dir(&self) -> PathBuf {
        PathBuf::from(&self.engine_dir).join("preprocessors")
    }

    pub fn default_config() -> Self {
        let base = Self::resolve_base_dir();
        let engine_dir = base.join("engine").to_string_lossy().to_string();
        let output_dir = base.join("outputs").to_string_lossy().to_string();

        let mut model_dirs = Vec::new();
        for candidate in [r"E:\Projects\ComfyUI\models", r"F:\models"] {
            if Path::new(candidate).exists() {
                model_dirs.push(candidate.to_string());
            }
        }
        if model_dirs.is_empty() {
            model_dirs.push(base.join("models").to_string_lossy().to_string());
        }

        let upscaler_dir = if Path::new(r"E:\Projects\ComfyUI\models\upscale_models").exists() {
            r"E:\Projects\ComfyUI\models\upscale_models".to_string()
        } else {
            String::new()
        };

        let embd_dir = model_dirs
            .iter()
            .map(|d| Path::new(d).join("embeddings"))
            .find(|p| p.exists())
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();

        Self {
            engine_dir,
            model_dirs,
            upscaler_dir,
            embd_dir,
            output_dir,
            filename_template: default_filename_template(),
            save_intermediate_images: false,
            restore_session_on_launch: true,
            language: default_language(),
            ui_scale: default_ui_scale(),
            port: 17860,
            mcp_enabled: true,
            mcp_port: 17861,
            extra_args: Vec::new(),
            offload_to_cpu: false,
            vae_on_cpu: false,
            clip_on_cpu: false,
            flash_attn: true,
            vae_tiling: false,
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
        }
    }

    pub fn load() -> Self {
        Self::load_with_warning().0
    }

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
                    if cfg.upscaler_dir.is_empty()
                        && Path::new(r"E:\Projects\ComfyUI\models\upscale_models").exists()
                    {
                        cfg.upscaler_dir =
                            r"E:\Projects\ComfyUI\models\upscale_models".to_string();
                    }
                    if cfg.embd_dir.is_empty() {
                        if let Some(found) = cfg
                            .model_dirs
                            .iter()
                            .map(|d| Path::new(d).join("embeddings"))
                            .find(|p| p.exists())
                        {
                            cfg.embd_dir = found.to_string_lossy().to_string();
                        }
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
                        let msg = format!(
                            "sngtoo.json could not be parsed ({e}); the corrupt file was backed up to {} and default settings were restored.",
                            backup.display()
                        );
                        (cfg, Some(msg))
                    }
                    Err(backup_err) => {
                        let msg = format!(
                            "sngtoo.json could not be parsed ({e}) and could not be backed up ({backup_err}); using defaults without overwriting the file."
                        );
                        (Self::default_config(), Some(msg))
                    }
                },
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let cfg = Self::default_config();
                let _ = cfg.save();
                (cfg, None)
            }
            Err(e) => (
                Self::default_config(),
                Some(format!(
                    "Failed to read sngtoo.json: {e}. Using default settings."
                )),
            ),
        }
    }

    pub fn save(&self) -> Result<(), String> {
        let path = Self::config_path();
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        write_config_atomic(&path, json.as_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sngtoo_config_{name}_{}",
            std::process::id()
        ));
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
        write_config_atomic(&path, br#"{"ok":true}"#).expect("atomic save should succeed");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"ok":true}"#);
        let mut entries: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        entries.sort();
        assert_eq!(entries, vec!["sngtoo.json".to_string()]);
        write_config_atomic(&path, br#"{"ok":false}"#).expect("overwrite should succeed");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"ok":false}"#);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
