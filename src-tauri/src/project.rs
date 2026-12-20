use crate::config::AppConfig;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SngtooFilePayload {
    pub path: String,
    pub file_name: String,
    pub data: Value,
}

/// Ensures a save path has the `.sngtoo` extension unless already ending with `.sngtoo`.
pub fn ensure_sngtoo_extension(path: &Path) -> PathBuf {
    let has_sngtoo = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("sngtoo"))
        .unwrap_or(false);
    if has_sngtoo {
        path.to_path_buf()
    } else {
        let mut os = path.as_os_str().to_os_string();
        os.push(".sngtoo");
        PathBuf::from(os)
    }
}

pub fn read_sngtoo_document(path: &Path) -> Result<SngtooFilePayload, String> {
    if !path.is_file() {
        return Err(format!("File not found: {}", path.display()));
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    let data: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid .sngtoo file ({}): {}", path.display(), e))?;
    if !data.is_object() {
        return Err("Invalid .sngtoo file: root must be a JSON object".to_string());
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled.sngtoo")
        .to_string();
    Ok(SngtooFilePayload {
        path: path.to_string_lossy().to_string(),
        file_name,
        data,
    })
}

pub fn write_sngtoo_document(path: &Path, data: &Value) -> Result<SngtooFilePayload, String> {
    if !data.is_object() {
        return Err("Invalid .sngtoo document: root must be a JSON object".to_string());
    }
    let target = ensure_sngtoo_extension(path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create folder {}: {}", parent.display(), e))?;
        }
    }
    let serialized =
        serde_json::to_string_pretty(data).map_err(|e| format!("Serialize error: {}", e))?;

    // Write via unique sibling temp file then replace for crash-safe saves
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        ".{}.tmp-{}-{}",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("sngtoo"),
        std::process::id(),
        seq
    );
    let tmp_path = target.with_file_name(tmp_name);
    if let Err(e) = std::fs::write(&tmp_path, serialized.as_bytes()) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to write {}: {}", target.display(), e));
    }
    if let Err(rename_err) = std::fs::rename(&tmp_path, &target) {
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(&target, serialized.as_bytes()).map_err(|e| {
            format!(
                "Failed to save {} (rename: {}; write: {})",
                target.display(),
                rename_err,
                e
            )
        })?;
    }

    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled.sngtoo")
        .to_string();
    Ok(SngtooFilePayload {
        path: target.to_string_lossy().to_string(),
        file_name,
        data: data.clone(),
    })
}

pub fn session_file_path() -> PathBuf {
    AppConfig::resolve_base_dir().join("sngtoo.session.json")
}

pub fn read_session_document() -> Result<Option<Value>, String> {
    let path = session_file_path();
    if !path.is_file() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    if trimmed.trim().is_empty() {
        return Ok(None);
    }
    let data: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid session file ({}): {}", path.display(), e))?;
    if !data.is_object() {
        return Ok(None);
    }
    Ok(Some(data))
}

pub fn write_session_document(data: &Value) -> Result<(), String> {
    if !data.is_object() {
        return Err("Invalid session document: root must be a JSON object".to_string());
    }
    let target = session_file_path();
    let serialized =
        serde_json::to_string(data).map_err(|e| format!("Serialize error: {}", e))?;
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = target.with_file_name(format!(
        ".{}.tmp-{}-{}",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("sngtoo.session"),
        std::process::id(),
        seq
    ));
    if let Err(e) = std::fs::write(&tmp_path, serialized.as_bytes()) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to write session: {e}"));
    }
    if let Err(rename_err) = std::fs::rename(&tmp_path, &target) {
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(&target, serialized.as_bytes())
            .map_err(|e| format!("Failed to write session (rename: {rename_err}; write: {e})"))?;
    }
    Ok(())
}

/// Inspects process launch arguments for a `.sngtoo` file path (e.g. double-clicked in Explorer).
pub fn find_launch_sngtoo_file() -> Option<String> {
    for arg in std::env::args_os().skip(1) {
        let p = PathBuf::from(&arg);
        let is_sngtoo = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("sngtoo"))
            .unwrap_or(false);
        if is_sngtoo && p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    None
}

#[cfg(windows)]
mod win_dialog {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
    const OFN_EXPLORER: u32 = 0x0008_0000;

    #[repr(C)]
    pub(super) struct OpenFileNameW {
        l_struct_size: u32,
        hwnd_owner: isize,
        h_instance: isize,
        lpstr_filter: *const u16,
        lpstr_custom_filter: *mut u16,
        n_max_cust_filter: u32,
        n_filter_index: u32,
        lpstr_file: *mut u16,
        n_max_file: u32,
        lpstr_file_title: *mut u16,
        n_max_file_title: u32,
        lpstr_initial_dir: *const u16,
        lpstr_title: *const u16,
        flags: u32,
        n_file_offset: u16,
        n_file_extension: u16,
        lpstr_def_ext: *const u16,
        l_cust_data: isize,
        lpfn_hook: isize,
        lp_template_name: *const u16,
        pv_reserved: *mut std::ffi::c_void,
        dw_reserved: u32,
        flags_ex: u32,
    }

    #[link(name = "comdlg32")]
    extern "system" {
        fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        fn CommDlgExtendedError() -> u32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn build_filter(save: bool) -> Vec<u16> {
        // Double-NUL terminated filter pairs for Win32 GetOpenFileNameW / GetSaveFileNameW.
        // For Save, restrict to *.sngtoo so OFN_OVERWRITEPROMPT always validates the exact
        // `.sngtoo` path that write_sngtoo_document will write.
        let mut out: Vec<u16> = Vec::new();
        let parts: &[&str] = if save {
            &["Sngtoo File (*.sngtoo)", "*.sngtoo"]
        } else {
            &[
                "Sngtoo File (*.sngtoo)",
                "*.sngtoo",
                "All Files (*.*)",
                "*.*",
            ]
        };
        for part in parts {
            out.extend(OsStr::new(part).encode_wide());
            out.push(0);
        }
        out.push(0);
        out
    }

    fn sanitize_default_name(raw: &str) -> String {
        let trimmed = raw.trim();
        let base = Path::new(trimmed)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled.sngtoo");
        if base.is_empty() {
            "Untitled.sngtoo".to_string()
        } else {
            base.to_string()
        }
    }

    pub fn pick_file(
        hwnd_owner: isize,
        save: bool,
        default_name: Option<String>,
        default_dir: Option<String>,
        title: &str,
    ) -> Result<Option<String>, String> {
        let filter = build_filter(save);
        let def_ext = to_wide_null("sngtoo");
        let title_w = to_wide_null(title);
        let init_dir_w = default_dir
            .as_deref()
            .filter(|d| !d.trim().is_empty() && Path::new(d).is_dir())
            .map(to_wide_null);

        let mut file_buf = vec![0u16; 4096];
        if save {
            if let Some(name) = default_name.as_deref() {
                let clean = sanitize_default_name(name);
                let encoded: Vec<u16> = OsStr::new(&clean).encode_wide().collect();
                let copy_len = encoded.len().min(file_buf.len() - 1);
                file_buf[..copy_len].copy_from_slice(&encoded[..copy_len]);
            }
        }

        let flags = if save {
            OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR
        } else {
            OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR
        };

        let mut ofn = OpenFileNameW {
            l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
            hwnd_owner,
            h_instance: 0,
            lpstr_filter: filter.as_ptr(),
            lpstr_custom_filter: std::ptr::null_mut(),
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: file_buf.as_mut_ptr(),
            n_max_file: file_buf.len() as u32,
            lpstr_file_title: std::ptr::null_mut(),
            n_max_file_title: 0,
            lpstr_initial_dir: init_dir_w
                .as_ref()
                .map(|v| v.as_ptr())
                .unwrap_or(std::ptr::null()),
            lpstr_title: title_w.as_ptr(),
            flags,
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: def_ext.as_ptr(),
            l_cust_data: 0,
            lpfn_hook: 0,
            lp_template_name: std::ptr::null(),
            pv_reserved: std::ptr::null_mut(),
            dw_reserved: 0,
            flags_ex: 0,
        };

        let ok = unsafe {
            if save {
                GetSaveFileNameW(&mut ofn)
            } else {
                GetOpenFileNameW(&mut ofn)
            }
        };

        if ok != 0 {
            let nul_pos = file_buf
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(file_buf.len());
            let selected = String::from_utf16_lossy(&file_buf[..nul_pos]);
            if selected.trim().is_empty() {
                Ok(None)
            } else {
                Ok(Some(selected))
            }
        } else {
            let err = unsafe { CommDlgExtendedError() };
            if err == 0 {
                // User cancelled dialog
                Ok(None)
            } else {
                Err(format!("Windows file dialog error (code 0x{:X})", err))
            }
        }
    }

    #[cfg(test)]
    pub(super) fn ofn_struct_size() -> usize {
        std::mem::size_of::<OpenFileNameW>()
    }
}

pub fn pick_open_sngtoo_dialog(
    hwnd_owner: isize,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        win_dialog::pick_file(hwnd_owner, false, None, default_dir, "Open Sngtoo File")
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd_owner, default_dir);
        Err("Native file dialog is only implemented on Windows".to_string())
    }
}

pub fn pick_save_sngtoo_dialog(
    hwnd_owner: isize,
    default_name: Option<String>,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        win_dialog::pick_file(
            hwnd_owner,
            true,
            default_name,
            default_dir,
            "Save Sngtoo File",
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd_owner, default_name, default_dir);
        Err("Native file dialog is only implemented on Windows".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn appends_sngtoo_extension_when_missing() {
        assert_eq!(
            ensure_sngtoo_extension(Path::new("demo")),
            PathBuf::from("demo.sngtoo")
        );
        assert_eq!(
            ensure_sngtoo_extension(Path::new("demo.sngtoo")),
            PathBuf::from("demo.sngtoo")
        );
        assert_eq!(
            ensure_sngtoo_extension(Path::new("demo.SNGTOO")),
            PathBuf::from("demo.SNGTOO")
        );
        assert_eq!(
            ensure_sngtoo_extension(Path::new("v1.2")),
            PathBuf::from("v1.2.sngtoo")
        );
    }

    #[test]
    fn round_trip_write_and_read_sngtoo_document() {
        let dir = std::env::temp_dir().join(format!("sngtoo_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let raw_path = dir.join("character_sheet");
        let doc = json!({
            "format": "sngtoo",
            "version": 1,
            "prompt": "1girl, anime",
            "steps": 28
        });

        let saved = write_sngtoo_document(&raw_path, &doc).expect("write failed");
        assert!(saved.path.ends_with(".sngtoo"));
        assert_eq!(saved.file_name, "character_sheet.sngtoo");

        let loaded = read_sngtoo_document(Path::new(&saved.path)).expect("read failed");
        assert_eq!(loaded.data["prompt"], "1girl, anime");
        assert_eq!(loaded.data["steps"], 28);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn openfilenamew_size_matches_win64() {
        assert_eq!(win_dialog::ofn_struct_size(), 152);
    }
}
