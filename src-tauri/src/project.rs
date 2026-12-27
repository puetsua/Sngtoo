use crate::config::AppConfig;
use crate::util::{is_sngtoo_path, write_atomic};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SngtooFileStamp {
    pub modified: String,
    pub size: u64,
}

pub fn sngtoo_file_stamp(path: &Path) -> Option<SngtooFileStamp> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(SngtooFileStamp {
        modified: format!("{}.{:09}", modified.as_secs(), modified.subsec_nanos()),
        size: meta.len(),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SngtooFilePayload {
    pub path: String,
    pub file_name: String,
    pub data: Value,
    pub stamp: Option<SngtooFileStamp>,
}

pub fn ensure_sngtoo_extension(path: &Path) -> PathBuf {
    if is_sngtoo_path(path) {
        path.to_path_buf()
    } else {
        let mut os = path.as_os_str().to_os_string();
        os.push(".sngtoo");
        PathBuf::from(os)
    }
}

fn read_json_object(path: &Path, label: &str, allow_empty: bool) -> Result<Option<Value>, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    if allow_empty && trimmed.trim().is_empty() {
        return Ok(None);
    }
    let data: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid {label} ({}): {e}", path.display()))?;
    Ok(data.is_object().then_some(data))
}

fn file_name_or_default(path: &Path) -> String {
    path.file_name().and_then(|s| s.to_str()).unwrap_or("Untitled.sngtoo").to_string()
}

pub fn read_sngtoo_document(path: &Path) -> Result<SngtooFilePayload, String> {
    if !path.is_file() {
        return Err(format!("File not found: {}", path.display()));
    }
    let data = read_json_object(path, ".sngtoo file", false)?
        .ok_or_else(|| "Invalid .sngtoo file: root must be a JSON object".to_string())?;
    Ok(SngtooFilePayload {
        path: path.to_string_lossy().to_string(),
        file_name: file_name_or_default(path),
        data,
        stamp: sngtoo_file_stamp(path),
    })
}

pub fn write_sngtoo_document(path: &Path, data: &Value) -> Result<SngtooFilePayload, String> {
    if !data.is_object() {
        return Err("Invalid .sngtoo document: root must be a JSON object".into());
    }
    let target = ensure_sngtoo_extension(path);
    let serialized = serde_json::to_string_pretty(data).map_err(|e| format!("Serialize error: {e}"))?;
    write_atomic(&target, serialized.as_bytes())?;
    Ok(SngtooFilePayload {
        path: target.to_string_lossy().to_string(),
        file_name: file_name_or_default(&target),
        data: data.clone(),
        stamp: sngtoo_file_stamp(&target),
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
    read_json_object(&path, "session file", true)
}

pub fn write_session_document(data: &Value) -> Result<(), String> {
    if !data.is_object() {
        return Err("Invalid session document: root must be a JSON object".into());
    }
    let serialized = serde_json::to_string(data).map_err(|e| format!("Serialize error: {e}"))?;
    write_atomic(&session_file_path(), serialized.as_bytes())
}

pub fn find_launch_sngtoo_file() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| is_sngtoo_path(p) && p.is_file())
        .map(|p| p.to_string_lossy().to_string())
}

#[cfg(windows)]
mod win_dialog {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_ALLOWMULTISELECT: u32 = 0x0000_0200;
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

    fn build_filter(save: bool, images: bool) -> Vec<u16> {
        let parts: &[&str] = if images {
            &["Image Files (*.png;*.jpg;*.jpeg;*.webp)", "*.png;*.jpg;*.jpeg;*.webp", "All Files (*.*)", "*.*"]
        } else if save {
            &["Sngtoo File (*.sngtoo)", "*.sngtoo"]
        } else {
            &["Sngtoo File (*.sngtoo)", "*.sngtoo", "All Files (*.*)", "*.*"]
        };
        let mut out: Vec<u16> = parts
            .iter()
            .flat_map(|p| OsStr::new(p).encode_wide().chain(std::iter::once(0)))
            .collect();
        out.push(0);
        out
    }

    pub(super) fn parse_multi_select_buf(buf: &[u16]) -> Vec<String> {
        let mut parts: Vec<String> = Vec::new();
        let mut start = 0;
        while start < buf.len() {
            let rel_nul = buf[start..].iter().position(|&c| c == 0).unwrap_or(buf.len() - start);
            if rel_nul == 0 {
                break;
            }
            let s = String::from_utf16_lossy(&buf[start..start + rel_nul]);
            if !s.trim().is_empty() {
                parts.push(s);
            }
            start += rel_nul + 1;
        }
        match parts.len() {
            0 => Vec::new(),
            1 => parts,
            _ => {
                let dir = Path::new(&parts[0]);
                parts[1..].iter().map(|name| dir.join(name).to_string_lossy().to_string()).collect()
            }
        }
    }

    pub fn pick_files(
        hwnd_owner: isize,
        save: bool,
        default_name: Option<String>,
        default_dir: Option<String>,
        title: &str,
        images: bool,
        allow_multi: bool,
    ) -> Result<Vec<String>, String> {
        let filter = build_filter(save, images);
        let def_ext = to_wide_null(if images { "" } else { "sngtoo" });
        let title_w = to_wide_null(title);
        let init_dir_w = default_dir
            .as_deref()
            .filter(|d| !d.trim().is_empty() && Path::new(d).is_dir())
            .map(to_wide_null);

        let multi = allow_multi && !save;
        let mut file_buf = vec![0u16; if multi { 65536 } else { 4096 }];
        if save {
            if let Some(name) = default_name.as_deref() {
                let base = Path::new(name.trim())
                    .file_name()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Untitled.sngtoo");
                let encoded: Vec<u16> = OsStr::new(base).encode_wide().collect();
                let n = encoded.len().min(file_buf.len() - 1);
                file_buf[..n].copy_from_slice(&encoded[..n]);
            }
        }

        let mut ofn: OpenFileNameW = unsafe { std::mem::zeroed() };
        ofn.l_struct_size = std::mem::size_of::<OpenFileNameW>() as u32;
        ofn.hwnd_owner = hwnd_owner;
        ofn.lpstr_filter = filter.as_ptr();
        ofn.n_filter_index = 1;
        ofn.lpstr_file = file_buf.as_mut_ptr();
        ofn.n_max_file = file_buf.len() as u32;
        ofn.lpstr_initial_dir = init_dir_w.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());
        ofn.lpstr_title = title_w.as_ptr();
        ofn.flags = OFN_EXPLORER | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR
            | if save { OFN_OVERWRITEPROMPT } else { OFN_FILEMUSTEXIST }
            | if multi { OFN_ALLOWMULTISELECT } else { 0 };
        ofn.lpstr_def_ext = def_ext.as_ptr();

        let ok = unsafe { if save { GetSaveFileNameW(&mut ofn) } else { GetOpenFileNameW(&mut ofn) } };
        if ok != 0 {
            if multi {
                Ok(parse_multi_select_buf(&file_buf))
            } else {
                let nul = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
                let selected = String::from_utf16_lossy(&file_buf[..nul]);
                Ok(if !selected.trim().is_empty() { vec![selected] } else { Vec::new() })
            }
        } else {
            let err = unsafe { CommDlgExtendedError() };
            if err == 0 { Ok(Vec::new()) } else { Err(format!("Windows file dialog error (code 0x{err:X})")) }
        }
    }

    pub fn pick_file(
        hwnd_owner: isize,
        save: bool,
        default_name: Option<String>,
        default_dir: Option<String>,
        title: &str,
        images: bool,
    ) -> Result<Option<String>, String> {
        Ok(pick_files(hwnd_owner, save, default_name, default_dir, title, images, false)?.pop())
    }

    #[cfg(test)]
    pub(super) fn ofn_struct_size() -> usize { std::mem::size_of::<OpenFileNameW>() }
}

pub fn pick_sngtoo_dialog(
    hwnd_owner: isize,
    save: bool,
    default_name: Option<String>,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let title = if save { "Save Sngtoo File" } else { "Open Sngtoo File" };
        win_dialog::pick_file(hwnd_owner, save, default_name, default_dir, title, false)
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd_owner, save, default_name, default_dir);
        Err("Native file dialog is only implemented on Windows".into())
    }
}

pub fn pick_image_dialog(hwnd_owner: isize, title: &str) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        win_dialog::pick_file(hwnd_owner, false, None, None, title, true)
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd_owner, title);
        Err("Native file dialog is only implemented on Windows".into())
    }
}

pub fn pick_open_sngtoo_dialog(hwnd_owner: isize, default_dir: Option<String>) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        win_dialog::pick_files(hwnd_owner, false, None, default_dir, "Open Sngtoo Files", false, true)
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd_owner, default_dir);
        Err("Native file dialog is only implemented on Windows".into())
    }
}

pub fn pick_save_sngtoo_dialog(
    hwnd_owner: isize,
    default_name: Option<String>,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    pick_sngtoo_dialog(hwnd_owner, true, default_name, default_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn appends_sngtoo_extension_when_missing() {
        assert_eq!(ensure_sngtoo_extension(Path::new("demo")), PathBuf::from("demo.sngtoo"));
        assert_eq!(ensure_sngtoo_extension(Path::new("demo.sngtoo")), PathBuf::from("demo.sngtoo"));
        assert_eq!(ensure_sngtoo_extension(Path::new("demo.SNGTOO")), PathBuf::from("demo.SNGTOO"));
        assert_eq!(ensure_sngtoo_extension(Path::new("v1.2")), PathBuf::from("v1.2.sngtoo"));
    }

    #[test]
    fn round_trip_write_and_read_sngtoo_document() {
        let dir = std::env::temp_dir().join(format!("sngtoo_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let doc = json!({ "format": "sngtoo", "version": 1, "prompt": "1girl, anime", "steps": 28 });
        let saved = write_sngtoo_document(&dir.join("character_sheet"), &doc).expect("write failed");
        assert!(saved.path.ends_with(".sngtoo"));
        assert_eq!(saved.file_name, "character_sheet.sngtoo");
        let loaded = read_sngtoo_document(Path::new(&saved.path)).expect("read failed");
        assert_eq!(loaded.data["prompt"], "1girl, anime");
        assert_eq!(loaded.data["steps"], 28);
        assert!(saved.stamp.is_some());
        assert_eq!(loaded.stamp, saved.stamp);
        let first_stamp = saved.stamp.expect("stamp missing");
        let larger = json!({ "format": "sngtoo", "version": 1, "prompt": "1girl, anime, longer content", "steps": 30 });
        let rewritten = write_sngtoo_document(Path::new(&saved.path), &larger).expect("rewrite failed");
        let second_stamp = rewritten.stamp.expect("stamp missing after rewrite");
        assert_ne!(first_stamp, second_stamp);
        assert_eq!(sngtoo_file_stamp(Path::new(&saved.path)), Some(second_stamp));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stamp_is_none_for_missing_or_directory_paths() {
        let dir = std::env::temp_dir().join(format!("sngtoo_stamp_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        assert_eq!(sngtoo_file_stamp(&dir), None);
        assert_eq!(sngtoo_file_stamp(&dir.join("missing.sngtoo")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn openfilenamew_size_matches_win64() {
        assert_eq!(win_dialog::ofn_struct_size(), 152);
    }

    #[cfg(windows)]
    #[test]
    fn parse_multi_select_buf_handles_empty_single_and_multiple() {
        let encode = |parts: &[&str]| -> Vec<u16> {
            let mut buf: Vec<u16> = parts
                .iter()
                .flat_map(|p| p.encode_utf16().chain(std::iter::once(0)))
                .collect();
            buf.push(0);
            buf.extend_from_slice(&[0u16; 4]);
            buf
        };

        assert_eq!(win_dialog::parse_multi_select_buf(&[0, 0, 0]), Vec::<String>::new());
        assert_eq!(
            win_dialog::parse_multi_select_buf(&encode(&[r"C:\work\one.sngtoo"])),
            vec![r"C:\work\one.sngtoo".to_string()]
        );
        assert_eq!(
            win_dialog::parse_multi_select_buf(&encode(&[r"C:\work", "a.sngtoo", "b.sngtoo"])),
            vec![r"C:\work\a.sngtoo".to_string(), r"C:\work\b.sngtoo".to_string()]
        );
        assert_eq!(
            win_dialog::parse_multi_select_buf(&encode(&[r"C:\", "root.sngtoo", "two.sngtoo"])),
            vec![r"C:\root.sngtoo".to_string(), r"C:\two.sngtoo".to_string()]
        );
    }
}
