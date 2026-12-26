//! Converts ComfyUI split TAESD `.pth` files into Diffusers `.safetensors` for `stable-diffusion.cpp`.

use crate::util::{write_atomic, write_atomic_strict};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Clone, Debug)]
struct TensorData {
    dtype: &'static str,
    shape: Vec<usize>,
    bytes: Vec<u8>,
}

fn le16(d: &[u8], o: usize) -> usize { u16::from_le_bytes([d[o], d[o + 1]]) as usize }
fn le32(d: &[u8], o: usize) -> usize { u32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]) as usize }

fn read_stored_zip(data: &[u8]) -> Result<HashMap<String, Vec<u8>>, String> {
    if data.len() < 22 {
        return Err("File too small to be a ZIP archive".into());
    }
    let min_eocd = data.len().saturating_sub(65_557);
    let eocd = (min_eocd..=data.len() - 22)
        .rev()
        .find(|&i| data[i..i + 4] == [0x50, 0x4b, 0x05, 0x06])
        .ok_or("ZIP EOCD header not found")?;
    let (total_entries, mut pos) = (le16(data, eocd + 10), le32(data, eocd + 16));
    let mut entries = HashMap::with_capacity(total_entries);
    for _ in 0..total_entries {
        if pos + 46 > data.len() || data[pos..pos + 4] != [0x50, 0x4b, 0x01, 0x02] {
            return Err("Invalid ZIP central directory entry".into());
        }
        let (method, comp_size, name_len, extra_len, comment_len, local_offset) = (
            le16(data, pos + 10), le32(data, pos + 20), le16(data, pos + 28),
            le16(data, pos + 30), le16(data, pos + 32), le32(data, pos + 42),
        );
        if pos + 46 + name_len > data.len() {
            return Err("Truncated ZIP entry name".into());
        }
        let name = String::from_utf8_lossy(&data[pos + 46..pos + 46 + name_len]).to_string();
        pos += 46 + name_len + extra_len + comment_len;
        if name.ends_with('/') { continue; }
        if method != 0 {
            return Err(format!("Unsupported ZIP compression method {method} for '{name}'"));
        }
        if local_offset + 30 > data.len() || data[local_offset..local_offset + 4] != [0x50, 0x4b, 0x03, 0x04] {
            return Err(format!("Invalid ZIP local header for '{name}'"));
        }
        let data_start = local_offset + 30 + le16(data, local_offset + 26) + le16(data, local_offset + 28);
        let data_end = data_start.checked_add(comp_size).ok_or("ZIP entry size overflow")?;
        if data_end > data.len() {
            return Err(format!("Truncated ZIP payload for '{name}'"));
        }
        entries.insert(name, data[data_start..data_end].to_vec());
    }
    Ok(entries)
}

#[derive(Clone, Debug)]
enum PyVal {
    Mark, None, Bool, Int(i64), Str(String), Global(String),
    Tuple(Vec<PyVal>), List(Vec<PyVal>), Dict(Vec<(String, PyVal)>),
    PersId(Box<PyVal>), Tensor(TensorData), Opaque,
}

fn storage_dtype(global_name: &str) -> Option<(&'static str, usize)> {
    match global_name {
        "torch FloatStorage" => Some(("F32", 4)),
        "torch HalfStorage" => Some(("F16", 2)),
        "torch BFloat16Storage" => Some(("BF16", 2)),
        "torch DoubleStorage" => Some(("F64", 8)),
        _ => None,
    }
}

fn parse_signed_le(bytes: &[u8]) -> i64 {
    let neg = bytes.last().is_some_and(|b| (b & 0x80) != 0);
    bytes.iter().rev().fold(if neg { -1 } else { 0 }, |acc, &b| (acc << 8) | b as i64)
}

struct Pkl<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Pkl<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.pos.checked_add(n).ok_or("Pickle offset overflow")?;
        if end > self.buf.len() {
            return Err("Unexpected EOF in pickle stream".into());
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }
    fn u8(&mut self) -> Result<u8, String> { Ok(self.take(1)?[0]) }
    fn u16(&mut self) -> Result<u16, String> { Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap())) }
    fn u32(&mut self) -> Result<u32, String> { Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap())) }
    fn i32(&mut self) -> Result<i32, String> { Ok(i32::from_le_bytes(self.take(4)?.try_into().unwrap())) }
    fn str_n(&mut self, n: usize) -> Result<String, String> { Ok(String::from_utf8_lossy(self.take(n)?).to_string()) }
    fn line(&mut self) -> Result<String, String> {
        let start = self.pos;
        while self.pos < self.buf.len() && self.buf[self.pos] != b'\n' { self.pos += 1; }
        if self.pos >= self.buf.len() { return Err("Unexpected EOF reading pickle line".into()); }
        let s = String::from_utf8_lossy(&self.buf[start..self.pos]).trim_end_matches('\r').to_string();
        self.pos += 1;
        Ok(s)
    }
}

fn rebuild_tensor(args: PyVal, prefix: &str, zip: &HashMap<String, Vec<u8>>) -> Result<TensorData, String> {
    let PyVal::Tuple(arg_list) = args else { return Err("Expected tuple args for _rebuild_tensor".into()) };
    if arg_list.len() < 3 { return Err("Too few args for _rebuild_tensor".into()); }
    let PyVal::PersId(inner) = &arg_list[0] else { return Err("Expected BINPERSID storage".into()) };
    let PyVal::Tuple(st) = inner.as_ref() else { return Err("Expected tuple inside BINPERSID".into()) };
    if st.len() < 5 { return Err("Invalid storage tuple length".into()); }
    let PyVal::Global(stype) = &st[1] else { return Err("Invalid storage dtype".into()) };
    let (dtype, itemsize) = storage_dtype(stype).ok_or_else(|| format!("Unsupported tensor storage '{stype}'"))?;
    let PyVal::Str(data_id) = &st[2] else { return Err("Invalid storage data_id".into()) };
    let PyVal::Int(off) = arg_list[1] else { return Err("Invalid tensor storage_offset".into()) };
    let offset = usize::try_from(off).map_err(|_| "Invalid tensor storage_offset")?;
    let PyVal::Tuple(dims) = &arg_list[2] else { return Err("Expected shape tuple".into()) };
    let shape: Vec<usize> = dims.iter().map(|d| match d {
        PyVal::Int(n) if *n >= 0 => Ok(*n as usize),
        _ => Err("Invalid tensor shape dim".to_string()),
    }).collect::<Result<_, _>>()?;
    let numel = shape.iter().try_fold(1usize, |a, &d| a.checked_mul(d)).ok_or("Tensor numel overflow")?;
    let start = offset.checked_mul(itemsize).ok_or("Tensor offset overflow")?;
    let end = numel.checked_mul(itemsize).and_then(|l| start.checked_add(l)).ok_or("Tensor range overflow")?;
    let key = format!("{prefix}data/{data_id}");
    let raw = zip.get(&key).ok_or_else(|| format!("Missing tensor storage '{key}'"))?;
    if end > raw.len() {
        return Err(format!("Tensor slice {start}..{end} exceeds storage size {}", raw.len()));
    }
    Ok(TensorData { dtype, shape, bytes: raw[start..end].to_vec() })
}

fn pop_mark(st: &mut Vec<PyVal>) -> Result<Vec<PyVal>, String> {
    let idx = st.iter().rposition(|v| matches!(v, PyVal::Mark)).ok_or("Pickle MARK not found on stack")?;
    let items = st.split_off(idx + 1);
    st.pop();
    Ok(items)
}

fn extract_pth_tensors(path: &Path) -> Result<BTreeMap<String, TensorData>, String> {
    let raw_zip = fs::read(path).map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let zip = read_stored_zip(&raw_zip)?;
    let pkl_name = zip.keys().find(|k| k.ends_with("data.pkl")).cloned()
        .ok_or_else(|| format!("No data.pkl found inside {}", path.display()))?;
    let prefix = &pkl_name[..pkl_name.len() - "data.pkl".len()];
    let mut p = Pkl { buf: zip.get(&pkl_name).ok_or("Missing data.pkl bytes")?, pos: 0 };
    let (mut stack, mut memo): (Vec<PyVal>, HashMap<usize, PyVal>) = (Vec::new(), HashMap::new());

    while p.pos < p.buf.len() {
        let op = p.u8()?;
        match op {
            0x80 => { p.take(1)?; }
            0x95 => { p.take(8)?; }
            b'(' => stack.push(PyVal::Mark),
            b'.' => break,
            b'N' => stack.push(PyVal::None),
            0x88 | 0x89 => stack.push(PyVal::Bool),
            b'K' => { let v = p.u8()? as i64; stack.push(PyVal::Int(v)); }
            b'M' => { let v = p.u16()? as i64; stack.push(PyVal::Int(v)); }
            b'J' => { let v = p.i32()? as i64; stack.push(PyVal::Int(v)); }
            0x8a | 0x8b => {
                let n = if op == 0x8a { p.u8()? as usize } else { p.i32()?.max(0) as usize };
                stack.push(PyVal::Int(parse_signed_le(p.take(n)?)));
            }
            b'X' | b'T' | 0x8c | b'U' => {
                let n = if matches!(op, b'X' | b'T') { p.u32()? as usize } else { p.u8()? as usize };
                stack.push(PyVal::Str(p.str_n(n)?));
            }
            b'c' => { let (m, n) = (p.line()?, p.line()?); stack.push(PyVal::Global(format!("{m} {n}"))); }
            0x93 => {
                let Some(PyVal::Str(n)) = stack.pop() else { return Err("Invalid STACK_GLOBAL name".into()) };
                let Some(PyVal::Str(m)) = stack.pop() else { return Err("Invalid STACK_GLOBAL module".into()) };
                stack.push(PyVal::Global(format!("{m} {n}")));
            }
            b')' => stack.push(PyVal::Tuple(Vec::new())),
            b'}' => stack.push(PyVal::Dict(Vec::new())),
            b']' => stack.push(PyVal::List(Vec::new())),
            b't' => { let items = pop_mark(&mut stack)?; stack.push(PyVal::Tuple(items)); }
            0x85..=0x87 => {
                let count = (op - 0x84) as usize;
                let start = stack.len().checked_sub(count).ok_or("Stack underflow on TUPLEn")?;
                let items = stack.split_off(start);
                stack.push(PyVal::Tuple(items));
            }
            b'q' | b'r' => {
                let idx = if op == b'q' { p.u8()? as usize } else { p.u32()? as usize };
                if let Some(top) = stack.last() { memo.insert(idx, top.clone()); }
            }
            0x94 => { if let Some(top) = stack.last() { memo.insert(memo.len(), top.clone()); } }
            b'h' | b'j' => {
                let idx = if op == b'h' { p.u8()? as usize } else { p.u32()? as usize };
                stack.push(memo.get(&idx).cloned().unwrap_or(PyVal::Opaque));
            }
            b'Q' => { let pid = stack.pop().ok_or("Stack underflow on BINPERSID")?; stack.push(PyVal::PersId(Box::new(pid))); }
            b'R' => {
                let args = stack.pop().ok_or("Stack underflow on REDUCE args")?;
                let func = stack.pop().ok_or("Stack underflow on REDUCE func")?;
                match func {
                    PyVal::Global(ref g) if g == "collections OrderedDict" => stack.push(PyVal::Dict(Vec::new())),
                    PyVal::Global(ref g) if g == "torch._utils _rebuild_tensor_v2" || g == "torch._utils _rebuild_tensor" => {
                        stack.push(PyVal::Tensor(rebuild_tensor(args, prefix, &zip)?));
                    }
                    _ => stack.push(PyVal::Opaque),
                }
            }
            b's' => {
                let val = stack.pop().ok_or("Stack underflow on SETITEM val")?;
                let key = stack.pop().ok_or("Stack underflow on SETITEM key")?;
                if let (Some(PyVal::Dict(e)), PyVal::Str(k)) = (stack.last_mut(), key) { e.push((k, val)); }
            }
            b'u' => {
                let items = pop_mark(&mut stack)?;
                if let Some(PyVal::Dict(e)) = stack.last_mut() {
                    let mut it = items.into_iter();
                    while let (Some(k), Some(v)) = (it.next(), it.next()) {
                        if let PyVal::Str(ks) = k { e.push((ks, v)); }
                    }
                }
            }
            b'a' => {
                let val = stack.pop().ok_or("Stack underflow on APPEND")?;
                if let Some(PyVal::List(l)) = stack.last_mut() { l.push(val); }
            }
            b'e' => {
                let items = pop_mark(&mut stack)?;
                if let Some(PyVal::List(l)) = stack.last_mut() { l.extend(items); }
            }
            b'b' | b'0' => { let _ = stack.pop(); }
            b'1' => { let _ = pop_mark(&mut stack)?; }
            b'2' => { if let Some(top) = stack.last().cloned() { stack.push(top); } }
            other => return Err(format!("Unsupported pickle opcode 0x{other:02x} at byte {}", p.pos - 1)),
        }
    }

    let mut out = BTreeMap::new();
    if let Some(PyVal::Dict(entries)) = stack.pop() {
        for (k, v) in entries {
            if let PyVal::Tensor(t) = v { out.insert(k, t); }
        }
    }
    if out.is_empty() {
        return Err(format!("No tensors found in {}", path.display()));
    }
    Ok(out)
}

fn remap_decoder_key(key: &str, shift_by_one: bool) -> String {
    if key.starts_with("decoder.") { return key.into(); }
    if shift_by_one {
        if let Some((head, rest)) = key.split_once('.') {
            if let Some(idx) = head.parse::<usize>().ok().filter(|&i| i >= 1) {
                return format!("decoder.layers.{}.{rest}", idx - 1);
            }
        }
    }
    format!("decoder.layers.{key}")
}

fn write_safetensors(out_path: &Path, tensors: &BTreeMap<String, TensorData>) -> Result<(), String> {
    let mut header = Map::new();
    let mut offset = 0usize;
    let total_bytes: usize = tensors.values().map(|t| t.bytes.len()).sum();
    for (name, t) in tensors {
        let end = offset + t.bytes.len();
        header.insert(name.clone(), json!({ "dtype": t.dtype, "shape": t.shape, "data_offsets": [offset, end] }));
        offset = end;
    }
    let header_bytes = serde_json::to_vec(&Value::Object(header))
        .map_err(|e| format!("Failed to serialize safetensors header: {e}"))?;
    let mut out = Vec::with_capacity(8 + header_bytes.len() + total_bytes);
    out.extend_from_slice(&(header_bytes.len() as u64).to_le_bytes());
    out.extend_from_slice(&header_bytes);
    for t in tensors.values() { out.extend_from_slice(&t.bytes); }
    write_atomic(out_path, &out)
}

pub fn convert_comfy_taesd_to_safetensors(decoder_pth: &Path, encoder_pth: Option<&Path>, out_safetensors: &Path) -> Result<usize, String> {
    let dec = extract_pth_tensors(decoder_pth)?;
    let shift = dec.contains_key("1.weight") && !dec.contains_key("0.weight");
    let mut merged: BTreeMap<String, TensorData> = dec.into_iter().map(|(k, v)| (remap_decoder_key(&k, shift), v)).collect();
    if let Some(Ok(enc)) = encoder_pth.map(extract_pth_tensors) {
        for (k, v) in enc {
            let key = if k.starts_with("encoder.") { k } else { format!("encoder.layers.{k}") };
            merged.insert(key, v);
        }
    }
    let count = merged.len();
    write_safetensors(out_safetensors, &merged)?;
    Ok(count)
}

fn file_mtime(path: &Path) -> Option<SystemTime> { fs::metadata(path).ok()?.modified().ok() }

const TAESD_SUBDIR_CANDIDATES: &[&str] = &["vae_approx", "taesd", "tae"];

pub fn sync_comfy_taesd_cache(model_dirs: &[String], cache_root: &Path) -> (Option<PathBuf>, Vec<String>) {
    sync_taesd_cache_with_override(model_dirs, "", cache_root)
}

fn sync_taesd_dir(vae_dir: &Path, out_dir: &Path, copy_safetensors: bool, logs: &mut Vec<String>, any_available: &mut bool) {
    let Ok(rd) = fs::read_dir(vae_dir) else { return };
    for path in rd.flatten().map(|e| e.path()).filter(|p| p.is_file()) {
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else { continue };
        let lower = fname.to_ascii_lowercase();
        if copy_safetensors && lower.ends_with(".safetensors") {
            let out_path = out_dir.join(fname);
            let up_to_date = file_mtime(&out_path).zip(file_mtime(&path)).is_some_and(|(om, dm)| om >= dm);
            if up_to_date {
                *any_available = true;
                continue;
            }
            let _ = fs::create_dir_all(out_dir);
            match fs::copy(&path, &out_path) {
                Ok(_) => { *any_available = true; logs.push(format!("[taesd] Linked {fname} -> {}", out_path.display())); }
                Err(e) => logs.push(format!("[taesd] Skipped {fname}: {e}")),
            }
            continue;
        }
        if !lower.ends_with("_decoder.pth") { continue; }
        let stem = &fname[..fname.len() - "_decoder.pth".len()];
        if stem.is_empty() { continue; }
        let enc = vae_dir.join(format!("{stem}_encoder.pth"));
        let enc_opt = enc.is_file().then_some(enc.as_path());
        let out_path = out_dir.join(format!("{stem}.safetensors"));
        let up_to_date = file_mtime(&out_path).zip(file_mtime(&path))
            .is_some_and(|(om, dm)| om >= dm && enc_opt.and_then(file_mtime).is_none_or(|em| om >= em));
        if up_to_date {
            *any_available = true;
            continue;
        }
        match convert_comfy_taesd_to_safetensors(&path, enc_opt, &out_path) {
            Ok(n) => { *any_available = true; logs.push(format!("[taesd] Converted {fname} -> {} ({n} tensors)", out_path.display())); }
            Err(e) => logs.push(format!("[taesd] Skipped {fname}: {e}")),
        }
    }
}

pub fn sync_taesd_cache_with_override(model_dirs: &[String], taesd_dir: &str, cache_root: &Path) -> (Option<PathBuf>, Vec<String>) {
    let out_dir = cache_root.join("vae_approx");
    let (mut logs, mut any_available) = (Vec::new(), false);
    let custom = taesd_dir.trim();
    if !custom.is_empty() {
        sync_taesd_dir(Path::new(custom), &out_dir, true, &mut logs, &mut any_available);
    }
    for dir in model_dirs.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        for sub in TAESD_SUBDIR_CANDIDATES {
            let vae_dir = PathBuf::from(dir).join(sub);
            sync_taesd_dir(&vae_dir, &out_dir, false, &mut logs, &mut any_available);
        }
    }
    if !any_available {
        any_available = fs::read_dir(&out_dir).ok().is_some_and(|rd| {
            rd.flatten().any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("safetensors"))
        });
    }
    (any_available.then(|| cache_root.to_path_buf()), logs)
}

pub const WAN_TAESD_FILE: &str = "taew2_1.safetensors";

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaesdCatalogEntry {
    pub id: String,
    pub name: String,
    pub file: String,
    pub installed: bool,
}

struct TaesdVariant {
    id: &'static str,
    name: &'static str,
    file_label: &'static str,
    stem: &'static str,
    base_url: &'static str,
    files: &'static [&'static str],
}

const TAESD_PTH_BASE: &str = "https://raw.githubusercontent.com/madebyollin/taesd/main";
const TAESD_VARIANTS: &[TaesdVariant] = &[
    TaesdVariant { id: "wan", name: "TAESD for Anima / Qwen Image · Wan 2.1", file_label: "taew2_1.safetensors", stem: "taew2_1", base_url: "https://raw.githubusercontent.com/madebyollin/taehv/main/safetensors", files: &["taew2_1.safetensors"] },
    TaesdVariant { id: "sd1", name: "TAESD · SD 1.x", file_label: "taesd_decoder.pth + taesd_encoder.pth", stem: "taesd", base_url: TAESD_PTH_BASE, files: &["taesd_decoder.pth", "taesd_encoder.pth"] },
    TaesdVariant { id: "sdxl", name: "TAESD · SDXL", file_label: "taesdxl_decoder.pth + taesdxl_encoder.pth", stem: "taesdxl", base_url: TAESD_PTH_BASE, files: &["taesdxl_decoder.pth", "taesdxl_encoder.pth"] },
    TaesdVariant { id: "sd3", name: "TAESD · SD 3", file_label: "taesd3_decoder.pth + taesd3_encoder.pth", stem: "taesd3", base_url: TAESD_PTH_BASE, files: &["taesd3_decoder.pth", "taesd3_encoder.pth"] },
    TaesdVariant { id: "flux1", name: "TAESD · FLUX.1", file_label: "taef1_decoder.pth + taef1_encoder.pth", stem: "taef1", base_url: TAESD_PTH_BASE, files: &["taef1_decoder.pth", "taef1_encoder.pth"] },
    TaesdVariant { id: "flux2", name: "TAESD · FLUX.2", file_label: "taef2_decoder.pth + taef2_encoder.pth", stem: "taef2", base_url: TAESD_PTH_BASE, files: &["taef2_decoder.pth", "taef2_encoder.pth"] },
];

fn taesd_variant_matches(variant: &TaesdVariant, file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    if variant.id == "wan" {
        if !lower.ends_with(".safetensors") {
            return false;
        }
        let stripped: String = lower.chars().filter(|c| *c != '_' && *c != '-').collect();
        return stripped.contains("taew") || stripped.contains("taewan") || stripped.contains("taeqwen");
    }
    // Only converted/usable safetensors count; raw Comfy `.pth` pairs must first
    // pass through `sync_comfy_taesd_cache`.
    lower == format!("{}.safetensors", variant.stem)
}

fn list_dir_names(dir: &Path) -> Vec<String> {
    fs::read_dir(dir).map(|rd| rd.flatten().filter_map(|e| e.file_name().into_string().ok()).collect::<Vec<_>>())
        .unwrap_or_default()
}

pub fn taesd_catalog(model_dirs: &[String], cache_root: &Path) -> Vec<TaesdCatalogEntry> {
    taesd_catalog_with_override(model_dirs, "", cache_root)
}

pub fn taesd_catalog_with_override(model_dirs: &[String], taesd_dir: &str, cache_root: &Path) -> Vec<TaesdCatalogEntry> {
    let mut names: Vec<String> = Vec::new();
    let custom = taesd_dir.trim();
    if !custom.is_empty() {
        names.extend(list_dir_names(Path::new(custom)));
    }
    for dir in model_dirs.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        for sub in TAESD_SUBDIR_CANDIDATES {
            names.extend(list_dir_names(&Path::new(dir).join(sub)));
        }
        // `.pth` files under `vae/` are never converted by `sync_comfy_taesd_cache`.
        names.extend(list_dir_names(&Path::new(dir).join("vae")).into_iter().filter(|n| n.to_ascii_lowercase().ends_with(".safetensors")));
    }
    names.extend(list_dir_names(&cache_root.join("vae_approx")));
    TAESD_VARIANTS.iter().map(|v| TaesdCatalogEntry {
        id: v.id.into(),
        name: v.name.into(),
        file: v.file_label.into(),
        installed: names.iter().any(|n| taesd_variant_matches(v, n)),
    }).collect()
}

pub fn taesd_target_dir(model_dirs: &[String]) -> Option<PathBuf> {
    taesd_target_dir_with_override(model_dirs, "")
}

pub fn taesd_target_dir_with_override(model_dirs: &[String], taesd_dir: &str) -> Option<PathBuf> {
    let custom = taesd_dir.trim();
    if !custom.is_empty() {
        return Some(PathBuf::from(custom));
    }
    let dirs: Vec<&str> = model_dirs.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    let chosen = dirs.iter().find(|d| Path::new(d).exists()).copied().or_else(|| dirs.first().copied())?;
    Some(Path::new(chosen).join("vae_approx"))
}

fn validate_safetensors_header(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 16 {
        return Err("Downloaded TAESD file is unexpectedly small".into());
    }
    let header_len = u64::from_le_bytes(bytes[0..8].try_into().unwrap()) as usize;
    if header_len == 0 || header_len > bytes.len() - 8 {
        return Err("Downloaded file is not a valid safetensors file".into());
    }
    serde_json::from_slice::<Value>(&bytes[8..8 + header_len])
        .map_err(|_| "Downloaded file is not a valid safetensors file".to_string())?;
    Ok(())
}

const TAESD_REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
const TAESD_MAX_DOWNLOAD_BYTES: usize = 128 * 1024 * 1024;

fn append_chunk_limited(buf: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<(), String> {
    if buf.len().saturating_add(chunk.len()) > limit {
        return Err("Downloaded TAESD file exceeds the size limit".into());
    }
    buf.extend_from_slice(chunk);
    Ok(())
}

fn write_downloaded_files(dir: &Path, files: Vec<(&str, Vec<u8>)>) -> Result<(), String> {
    let mut created: Vec<PathBuf> = Vec::new();
    for (file, bytes) in files {
        let path = dir.join(file);
        let existed = path.exists();
        if let Err(e) = write_atomic_strict(&path, &bytes) {
            for p in &created { let _ = fs::remove_file(p); }
            return Err(e);
        }
        if !existed { created.push(path); }
    }
    Ok(())
}

pub async fn download_taesd_model(client: &reqwest::Client, model_dirs: &[String], id: &str) -> Result<PathBuf, String> {
    download_taesd_model_with_override(client, model_dirs, "", id).await
}

pub async fn download_taesd_model_with_override(client: &reqwest::Client, model_dirs: &[String], taesd_dir: &str, id: &str) -> Result<PathBuf, String> {
    let variant = TAESD_VARIANTS.iter().find(|v| v.id == id)
        .ok_or_else(|| format!("Unknown TAESD model: {id}"))?;
    let dir = taesd_target_dir_with_override(model_dirs, taesd_dir)
        .ok_or_else(|| "No model folder configured. Add one in Settings → Paths first.".to_string())?;
    // Fetch and validate every file before touching disk so a failed multi-file
    // download (e.g. missing encoder) never leaves a partial install behind.
    let mut downloaded: Vec<(&str, Vec<u8>)> = Vec::with_capacity(variant.files.len());
    for file in variant.files {
        let url = format!("{}/{}", variant.base_url.trim_end_matches('/'), file);
        let mut resp = client.get(&url).timeout(TAESD_REQUEST_TIMEOUT).send().await.map_err(|e| format!("TAESD download request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {} from {}", resp.status(), url));
        }
        if resp.content_length().is_some_and(|len| len > TAESD_MAX_DOWNLOAD_BYTES as u64) {
            return Err("Downloaded TAESD file exceeds the size limit".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("TAESD download failed: {e}"))? {
            append_chunk_limited(&mut bytes, &chunk, TAESD_MAX_DOWNLOAD_BYTES)?;
        }
        if file.ends_with(".safetensors") {
            validate_safetensors_header(&bytes)?;
        } else if !bytes.starts_with(b"PK\x03\x04") {
            return Err("Downloaded file is not a valid TAESD .pth archive".into());
        }
        downloaded.push((file, bytes));
    }
    write_downloaded_files(&dir, downloaded)?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_stored_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let (mut out, mut cd) = (Vec::new(), Vec::new());
        for (name, content) in files {
            let (off, nb, sz) = (out.len() as u32, name.as_bytes(), content.len() as u32);
            out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            for v in [sz, sz] { out.extend_from_slice(&v.to_le_bytes()); }
            out.extend_from_slice(&(nb.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(nb);
            out.extend_from_slice(content);

            cd.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02, 20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            for v in [sz, sz] { cd.extend_from_slice(&v.to_le_bytes()); }
            cd.extend_from_slice(&(nb.len() as u16).to_le_bytes());
            cd.extend_from_slice(&[0; 12]);
            cd.extend_from_slice(&off.to_le_bytes());
            cd.extend_from_slice(nb);
        }
        let (cd_off, cd_sz) = (out.len() as u32, cd.len() as u32);
        out.extend_from_slice(&cd);
        out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0]);
        for _ in 0..2 { out.extend_from_slice(&(files.len() as u16).to_le_bytes()); }
        out.extend_from_slice(&cd_sz.to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    fn build_minimal_pth(prefix: &str, key: &str, vals: &[f32]) -> Vec<u8> {
        let mut pkl = Vec::new();
        let push_s = |b: &mut Vec<u8>, s: &str| { b.push(b'X'); b.extend_from_slice(&(s.len() as u32).to_le_bytes()); b.extend_from_slice(s.as_bytes()); };
        pkl.extend_from_slice(&[0x80, 2]);
        pkl.extend_from_slice(b"ccollections\nOrderedDict\n)R(");
        push_s(&mut pkl, key);
        pkl.extend_from_slice(b"ctorch._utils\n_rebuild_tensor_v2\n((");
        push_s(&mut pkl, "storage");
        pkl.extend_from_slice(b"ctorch\nFloatStorage\n");
        push_s(&mut pkl, "0");
        push_s(&mut pkl, "cpu");
        pkl.extend_from_slice(&[b'K', vals.len() as u8, b't', b'Q', b'K', 0, b'K', vals.len() as u8, 0x85, b'K', 1, 0x85, 0x89]);
        pkl.extend_from_slice(b"}tRu.");
        let raw: Vec<u8> = vals.iter().flat_map(|f| f.to_le_bytes()).collect();
        build_stored_zip(&[(&format!("{prefix}/data.pkl"), &pkl), (&format!("{prefix}/data/0"), &raw)])
    }

    #[test]
    fn converts_comfy_decoder_and_encoder_to_safetensors() {
        let tmp = std::env::temp_dir().join(format!("sngtoo_taesd_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let (dec, enc, out) = (tmp.join("taesdxl_decoder.pth"), tmp.join("taesdxl_encoder.pth"), tmp.join("taesdxl.safetensors"));
        fs::write(&dec, build_minimal_pth("taesdxl_decoder", "1.weight", &[1.5, -2.0])).unwrap();
        fs::write(&enc, build_minimal_pth("taesdxl_encoder", "0.weight", &[0.25])).unwrap();
        assert_eq!(convert_comfy_taesd_to_safetensors(&dec, Some(&enc), &out).unwrap(), 2);
        let bytes = fs::read(&out).unwrap();
        let hdr_len = u64::from_le_bytes(bytes[0..8].try_into().unwrap()) as usize;
        let hdr: Value = serde_json::from_slice(&bytes[8..8 + hdr_len]).unwrap();
        assert_eq!(hdr["decoder.layers.0.weight"]["dtype"], "F32");
        assert_eq!(hdr["decoder.layers.0.weight"]["shape"], json!([2]));
        assert_eq!(hdr["encoder.layers.0.weight"]["dtype"], "F32");
        assert_eq!(hdr["encoder.layers.0.weight"]["shape"], json!([1]));
        let off = 8 + hdr_len + hdr["decoder.layers.0.weight"]["data_offsets"][0].as_u64().unwrap() as usize;
        let f0 = f32::from_le_bytes(bytes[off..off + 4].try_into().unwrap());
        assert!((f0 - 1.5).abs() < 1e-6);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn detects_installed_taesd_variants() {
        let tmp = std::env::temp_dir().join(format!("sngtoo_taew_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vae_approx = tmp.join("vae_approx");
        fs::create_dir_all(&vae_approx).unwrap();
        let dirs = vec![tmp.to_string_lossy().into_owned()];
        let cache = tmp.join("cache");
        let installed = |entries: &[TaesdCatalogEntry], id: &str| entries.iter().find(|e| e.id == id).unwrap().installed;
        let cat = taesd_catalog(&dirs, &cache);
        assert!(cat.iter().all(|e| !installed(&cat, &e.id)));
        fs::write(vae_approx.join("taesdxl_decoder.pth"), b"x").unwrap();
        let cat = taesd_catalog(&dirs, &cache);
        assert!(!installed(&cat, "sdxl"));
        assert!(!installed(&cat, "sd1"));
        assert!(!installed(&cat, "wan"));
        let cache_approx = cache.join("vae_approx");
        fs::create_dir_all(&cache_approx).unwrap();
        fs::write(cache_approx.join("taesdxl.safetensors"), b"x").unwrap();
        let cat = taesd_catalog(&dirs, &cache);
        assert!(installed(&cat, "sdxl"));
        assert!(!installed(&cat, "sd1"));
        fs::write(vae_approx.join(WAN_TAESD_FILE), b"x").unwrap();
        let cat = taesd_catalog(&dirs, &cache);
        assert!(installed(&cat, "wan"));
        assert!(!installed(&cat, "flux1"));
        let vae = tmp.join("vae");
        fs::create_dir_all(&vae).unwrap();
        fs::write(vae.join("taesd3_decoder.pth"), b"x").unwrap();
        let cat = taesd_catalog(&dirs, &cache);
        assert!(!installed(&cat, "sd3"));
        fs::write(cache_approx.join("taef1.safetensors"), b"x").unwrap();
        let cat = taesd_catalog(&dirs, &cache);
        assert!(installed(&cat, "flux1"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validates_header_and_picks_target_dir() {
        let mut valid = Vec::new();
        let header = br#"{"w":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}}"#;
        valid.extend_from_slice(&(header.len() as u64).to_le_bytes());
        valid.extend_from_slice(header);
        valid.extend_from_slice(&[0; 4]);
        assert!(validate_safetensors_header(&valid).is_ok());
        assert!(validate_safetensors_header(b"short").is_err());
        assert!(validate_safetensors_header(&valid[..8]).is_err());
        assert!(validate_safetensors_header(&[0xff; 24]).is_err());

        let tmp = std::env::temp_dir().join(format!("sngtoo_taesd_target_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let missing = tmp.join("missing").to_string_lossy().into_owned();
        let existing = tmp.join("existing").to_string_lossy().into_owned();
        fs::create_dir_all(&existing).unwrap();
        assert_eq!(taesd_target_dir(&[missing.clone()]).unwrap(), Path::new(&missing).join("vae_approx"));
        assert_eq!(taesd_target_dir(&[missing, existing.clone()]).unwrap(), Path::new(&existing).join("vae_approx"));
        assert!(taesd_target_dir(&[]).is_none());
        assert!(taesd_target_dir(&["  ".into()]).is_none());
        let custom = tmp.join("custom_taesd");
        let custom_str = custom.to_string_lossy().into_owned();
        assert_eq!(taesd_target_dir_with_override(&[], &custom_str).unwrap(), custom);
        fs::create_dir_all(&custom).unwrap();
        let src_file = custom.join(WAN_TAESD_FILE);
        fs::write(&src_file, b"safetensors-stub").unwrap();
        let cache = tmp.join("cache");
        let (found, _logs) = sync_taesd_cache_with_override(&[], &custom_str, &cache);
        assert_eq!(found, Some(cache.clone()));
        assert!(cache.join("vae_approx").join(WAN_TAESD_FILE).is_file());
        assert!(taesd_catalog_with_override(&[], &custom_str, &cache).iter().any(|e| e.id == "wan" && e.installed));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn download_rejects_unknown_variant() {
        let client = reqwest::Client::new();
        let err = download_taesd_model(&client, &["/tmp".into()], "nope").await.unwrap_err();
        assert!(err.contains("Unknown TAESD model"));
    }

    #[test]
    fn enforces_chunk_limit_and_rolls_back_failed_writes() {
        let mut buf = Vec::new();
        append_chunk_limited(&mut buf, b"abc", 4).unwrap();
        assert_eq!(buf, b"abc");
        assert!(append_chunk_limited(&mut buf, b"de", 4).is_err());
        assert_eq!(buf, b"abc");

        let tmp = std::env::temp_dir().join(format!("sngtoo_taesd_rollback_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("b.bin")).unwrap();
        let files = vec![("a.bin", b"1".to_vec()), ("b.bin", b"2".to_vec())];
        assert!(write_downloaded_files(&tmp, files).is_err());
        assert!(!tmp.join("a.bin").exists());
        assert!(tmp.join("b.bin").is_dir());
        let _ = fs::remove_dir_all(&tmp);
    }
}
