use crate::config::AppConfig;
use crate::util::{decode_base64_bytes, decode_image_data_url, encode_png_data_url, load_onnx_model};
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, GrayImage, Luma, Rgb, RgbImage};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;
use tract_onnx::prelude::*;

static DEPTH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static DEPTH_LATEST: AtomicU64 = AtomicU64::new(0);
static WD14_CACHE: OnceLock<Mutex<VecDeque<(String, Vec<Wd14Tag>)>>> = OnceLock::new();
static WD14_DOWNLOADING: AtomicBool = AtomicBool::new(false);

pub const RMBG_FILE: &str = "rmbg.onnx";
pub const DEPTH_FILE: &str = "depth_anything_small.onnx";
pub const WD14_ONNX_FILE: &str = "wd14_tagger.onnx";
pub const WD14_CSV_FILE: &str = "wd14_tagger.csv";
pub const WD14_ONNX_URL: &str = "https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/resolve/main/model.onnx";
pub const WD14_CSV_URL: &str = "https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/resolve/main/selected_tags.csv";

const WD14_INPUT_SIZE: u32 = 448;
const WD14_MIN_ONNX_BYTES: u64 = 10_000_000;
const WD14_MAX_ONNX_BYTES: u64 = 700 * 1024 * 1024;
const WD14_MAX_CSV_BYTES: u64 = 16 * 1024 * 1024;
const WD14_MIN_CONFIDENCE: f32 = 0.10;
const WD14_MAX_RESULTS: usize = 250;
const WD14_CACHE_CAPACITY: usize = 32;

const KAOMOJI_TAGS: &[&str] = &[
    "0_0", "(o)_(o)", "+_+", "+_-", "._.", "<o>_<o>", "<|>_<|>", "=_=", ">_<",
    "3_3", "6_9", ">_o", "@_@", "^_^", "o_o", "u_u", "x_x", "|_|", "||_||",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreprocessorsStatus {
    pub rmbg: bool,
    pub depth: bool,
    pub wd14: bool,
    pub dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wd14Tag {
    pub name: String,
    pub prompt: String,
    pub category: String,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wd14TaggerResult {
    pub tags: Vec<Wd14Tag>,
    pub cached: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wd14DownloadProgress {
    pub file: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
}

fn is_model_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 1_000_000)
}

fn is_wd14_ready(dir: &Path) -> bool {
    std::fs::metadata(dir.join(WD14_ONNX_FILE)).is_ok_and(|m| m.is_file() && m.len() > WD14_MIN_ONNX_BYTES)
        && std::fs::metadata(dir.join(WD14_CSV_FILE)).is_ok_and(|m| m.is_file() && m.len() > 100)
}

pub fn status(cfg: &AppConfig) -> PreprocessorsStatus {
    let dir = cfg.preprocessors_dir();
    PreprocessorsStatus {
        rmbg: is_model_file(&dir.join(RMBG_FILE)),
        depth: is_model_file(&dir.join(DEPTH_FILE)),
        wd14: is_wd14_ready(&dir),
        dir: dir.to_string_lossy().to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
fn run_grayscale_onnx(
    onnx_path: &Path,
    image_data_url: &str,
    target: u32,
    filter: FilterType,
    mean: [f32; 3],
    std: [f32; 3],
    normalize_minmax: bool,
    label: &str,
) -> Result<String, String> {
    let img = decode_image_data_url(image_data_url)?;
    let (orig_w, orig_h) = img.dimensions();
    if orig_w == 0 || orig_h == 0 {
        return Err("Empty image".into());
    }
    let s = target as usize;
    let model = load_onnx_model(onnx_path, [1, 3, s, s], 1_000_000, "ONNX preprocessor")?;
    let resized = img.resize_exact(target, target, filter).to_rgb8();
    let hw = s * s;
    let mut data = vec![0f32; 3 * hw];
    for (x, y, px) in resized.enumerate_pixels() {
        let idx = y as usize * s + x as usize;
        for c in 0..3 {
            data[c * hw + idx] = (px[c] as f32 / 255.0 - mean[c]) / std[c];
        }
    }
    let tensor: Tensor = tract_ndarray::Array4::from_shape_vec((1, 3, s, s), data)
        .map_err(|e| e.to_string())?
        .into();
    let outputs = model.run(tvec!(tensor.into())).map_err(|e| format!("{label} inference failed: {e}"))?;
    let out = outputs[0].to_plain_array_view::<f32>().map_err(|e| format!("{label} output decode error: {e}"))?;

    let (mut mn, mut mx) = (f32::MAX, f32::MIN);
    for &v in out.iter() {
        mn = mn.min(v);
        mx = mx.max(v);
    }
    let shape = out.shape();
    let flat: Vec<f32> = out.iter().copied().collect();
    if flat.len() != hw || shape.len() < 2 || shape[shape.len() - 1] != s || shape[shape.len() - 2] != s {
        return Err(format!("Unexpected {label} output shape: {shape:?}"));
    }

    let range = (mx - mn).max(1e-6);
    let apply_sigmoid = !normalize_minmax && (mx > 1.001 || mn < -0.001);
    let mut gray = GrayImage::new(target, target);
    for (i, &v) in flat.iter().enumerate() {
        let p = if normalize_minmax {
            (v - mn) / range
        } else if apply_sigmoid {
            1.0 / (1.0 + (-v).exp())
        } else {
            v
        };
        gray.put_pixel((i % s) as u32, (i / s) as u32, Luma([(p.clamp(0.0, 1.0) * 255.0).round() as u8]));
    }
    let full = DynamicImage::ImageLuma8(gray).resize_exact(orig_w, orig_h, FilterType::Lanczos3);
    encode_png_data_url(&full)
}

pub fn run_bg_removal(cfg: &AppConfig, image_data_url: &str) -> Result<String, String> {
    run_grayscale_onnx(
        &cfg.preprocessors_dir().join(RMBG_FILE),
        image_data_url,
        1024,
        FilterType::Triangle,
        [0.5; 3],
        [1.0; 3],
        false,
        "RMBG",
    )
}

pub fn run_depth_map(cfg: &AppConfig, image_data_url: &str) -> Result<String, String> {
    let job_id = DEPTH_LATEST.fetch_add(1, Ordering::SeqCst) + 1;
    let _guard = DEPTH_LOCK.get_or_init(|| Mutex::new(())).lock().map_err(|e| e.to_string())?;
    if DEPTH_LATEST.load(Ordering::SeqCst) != job_id {
        return Err("Depth map request superseded".into());
    }
    run_grayscale_onnx(
        &cfg.preprocessors_dir().join(DEPTH_FILE),
        image_data_url,
        518,
        FilterType::CatmullRom,
        [0.485, 0.456, 0.406],
        [0.229, 0.224, 0.225],
        true,
        "Depth",
    )
}

#[derive(Debug, Clone)]
struct CsvTagEntry {
    name: String,
    category: &'static str,
}

fn parse_csv_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut chars = line.chars().peekable();
    let mut in_quotes = false;
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == ',' {
            fields.push(std::mem::take(&mut cur));
        } else if ch == '"' && cur.is_empty() {
            in_quotes = true;
        } else {
            cur.push(ch);
        }
    }
    fields.push(cur);
    fields
}

fn parse_wd14_csv(text: &str) -> Result<Vec<CsvTagEntry>, String> {
    let mut lines = text.lines().map(|l| l.trim_end_matches('\r')).filter(|l| !l.trim().is_empty());
    let header_line = lines.next().ok_or("WD14 tag CSV is empty")?;
    let header = parse_csv_fields(header_line.trim_start_matches('\u{feff}'));
    let name_idx = header.iter().position(|h| h.trim().eq_ignore_ascii_case("name"))
        .ok_or("WD14 tag CSV missing 'name' column")?;
    let cat_idx = header.iter().position(|h| h.trim().eq_ignore_ascii_case("category"))
        .ok_or("WD14 tag CSV missing 'category' column")?;

    let mut out = Vec::new();
    for line in lines {
        let cols = parse_csv_fields(line);
        let Some(raw_name) = cols.get(name_idx).map(|s| s.trim()).filter(|s| !s.is_empty()) else {
            continue;
        };
        let cat = match cols.get(cat_idx).map(|s| s.trim()).unwrap_or("0") {
            "4" => "character",
            "9" => "rating",
            _ => "general",
        };
        out.push(CsvTagEntry { name: raw_name.to_string(), category: cat });
    }
    if out.is_empty() {
        return Err("WD14 tag CSV contains no tag rows".into());
    }
    Ok(out)
}

pub fn format_wd14_tag(raw: &str) -> String {
    let trimmed = raw.trim();
    let spaced = if KAOMOJI_TAGS.contains(&trimmed) {
        trimmed.to_string()
    } else {
        trimmed.replace('_', " ")
    };
    let mut escaped = String::with_capacity(spaced.len() + 4);
    for ch in spaced.chars() {
        match ch {
            '(' => escaped.push_str(r"\("),
            ')' => escaped.push_str(r"\)"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

/// Standard SmilingWolf WD14 preprocessing:
/// composite alpha onto white -> pad to square with white -> bicubic 448x448 -> NHWC BGR f32 [0..255].
fn preprocess_wd14_image(img: &DynamicImage) -> Result<Vec<f32>, String> {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("Empty image".into());
    }
    let rgba = img.to_rgba8();
    let side = w.max(h);
    let mut padded = RgbImage::from_pixel(side, side, Rgb([255, 255, 255]));
    let off_x = (side - w) / 2;
    let off_y = (side - h) / 2;
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as f32 / 255.0;
        let inv = 1.0 - a;
        let r = (px[0] as f32 * a + 255.0 * inv).round().clamp(0.0, 255.0) as u8;
        let g = (px[1] as f32 * a + 255.0 * inv).round().clamp(0.0, 255.0) as u8;
        let b = (px[2] as f32 * a + 255.0 * inv).round().clamp(0.0, 255.0) as u8;
        padded.put_pixel(x + off_x, y + off_y, Rgb([r, g, b]));
    }
    let resized = DynamicImage::ImageRgb8(padded)
        .resize_exact(WD14_INPUT_SIZE, WD14_INPUT_SIZE, FilterType::CatmullRom)
        .to_rgb8();
    let s = WD14_INPUT_SIZE as usize;
    let mut data = Vec::with_capacity(s * s * 3);
    for px in resized.pixels() {
        data.push(px[2] as f32);
        data.push(px[1] as f32);
        data.push(px[0] as f32);
    }
    Ok(data)
}

fn file_stamp(path: &Path) -> String {
    let Ok(md) = std::fs::metadata(path) else { return String::new() };
    let mtime = md.modified().ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}:{mtime}", md.len())
}

pub fn run_wd14_tagger(cfg: &AppConfig, image_bytes: &[u8]) -> Result<Wd14TaggerResult, String> {
    let started = Instant::now();
    let dir = cfg.preprocessors_dir();
    let onnx_path = dir.join(WD14_ONNX_FILE);
    let csv_path = dir.join(WD14_CSV_FILE);
    if !is_wd14_ready(&dir) {
        return Err(format!(
            "WD14 Tagger model not found in {}. Download it in Settings → Paths.",
            dir.display()
        ));
    }

    let mut hasher = Sha256::new();
    hasher.update(image_bytes);
    let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let cache_key = format!(
        "{digest}|{}|{}",
        file_stamp(&onnx_path),
        file_stamp(&csv_path),
    );
    {
        let cache = WD14_CACHE.get_or_init(|| Mutex::new(VecDeque::new()));
        if let Ok(guard) = cache.lock() {
            if let Some((_, tags)) = guard.iter().find(|(k, _)| k == &cache_key) {
                return Ok(Wd14TaggerResult {
                    tags: tags.clone(),
                    cached: true,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                });
            }
        }
    }

    let csv_text = std::fs::read_to_string(&csv_path)
        .map_err(|e| format!("Failed to read {}: {e}", csv_path.display()))?;
    let csv_tags = parse_wd14_csv(&csv_text)?;
    let img = image::load_from_memory(image_bytes)
        .map_err(|e| format!("Image decode error: {e}"))?;
    let input_data = preprocess_wd14_image(&img)?;
    let s = WD14_INPUT_SIZE as usize;
    let model = load_onnx_model(&onnx_path, [1, s, s, 3], WD14_MIN_ONNX_BYTES, "WD14 Tagger")?;
    let tensor: Tensor = tract_ndarray::Array4::from_shape_vec((1, s, s, 3), input_data)
        .map_err(|e| e.to_string())?
        .into();
    let outputs = model.run(tvec!(tensor.into()))
        .map_err(|e| format!("WD14 Tagger inference failed: {e}"))?;
    let out = outputs
        .first()
        .ok_or("WD14 Tagger produced no outputs")?
        .to_plain_array_view::<f32>()
        .map_err(|e| format!("WD14 Tagger output decode error: {e}"))?;
    let probs: Vec<f32> = out.iter().copied().collect();
    if probs.len() < csv_tags.len() {
        return Err(format!(
            "WD14 output length ({}) is smaller than tag list ({})",
            probs.len(),
            csv_tags.len()
        ));
    }

    let mut tags: Vec<Wd14Tag> = csv_tags.into_iter().zip(probs.into_iter())
        .filter(|(_, p)| p.is_finite() && *p >= WD14_MIN_CONFIDENCE)
        .map(|(entry, p)| {
            let prompt = format_wd14_tag(&entry.name);
            Wd14Tag {
                name: entry.name,
                prompt,
                category: entry.category.to_string(),
                confidence: (p.clamp(0.0, 1.0) * 10000.0).round() / 10000.0,
            }
        })
        .collect();
    tags.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
    tags.truncate(WD14_MAX_RESULTS);

    {
        let cache = WD14_CACHE.get_or_init(|| Mutex::new(VecDeque::new()));
        if let Ok(mut guard) = cache.lock() {
            if let Some(pos) = guard.iter().position(|(k, _)| k == &cache_key) {
                guard.remove(pos);
            }
            if guard.len() >= WD14_CACHE_CAPACITY {
                guard.pop_front();
            }
            guard.push_back((cache_key, tags.clone()));
        }
    }

    Ok(Wd14TaggerResult {
        tags,
        cached: false,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

pub fn load_image_bytes(image: Option<&str>, file_path: Option<&str>) -> Result<Vec<u8>, String> {
    if let Some(p) = file_path.map(str::trim).filter(|s| !s.is_empty()) {
        return std::fs::read(p).map_err(|e| format!("Failed to read image {p}: {e}"));
    }
    if let Some(data_url) = image.map(str::trim).filter(|s| !s.is_empty()) {
        return decode_base64_bytes(data_url);
    }
    Err("Missing source image (image or filePath required).".into())
}

async fn stream_download_to_temp(
    client: &reqwest::Client,
    url: &str,
    tmp_path: &Path,
    max_bytes: u64,
    label: &str,
    on_progress: &(impl Fn(Wd14DownloadProgress) + Send + Sync),
) -> Result<u64, String> {
    let mut resp = client
        .get(url)
        .timeout(Duration::from_secs(900))
        .send()
        .await
        .map_err(|e| format!("WD14 download request failed ({label}): {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} from {url}", resp.status()));
    }
    let total = resp.content_length();
    if total.is_some_and(|len| len > max_bytes) {
        return Err(format!("Downloaded {label} exceeds size limit"));
    }
    let mut file = tokio::fs::File::create(tmp_path)
        .await
        .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;
    let mut downloaded = 0u64;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut last_pct: Option<u8> = None;
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("WD14 download failed ({label}): {e}"))? {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > max_bytes {
            return Err(format!("Downloaded {label} exceeds size limit"));
        }
        file.write_all(&chunk).await.map_err(|e| format!("Failed writing {label}: {e}"))?;
        let pct = total.filter(|&t| t > 0).map(|t| ((downloaded.saturating_mul(100)) / t).min(99) as u8);
        if pct != last_pct || last_emit.elapsed() >= Duration::from_millis(250) {
            last_pct = pct;
            last_emit = Instant::now();
            on_progress(Wd14DownloadProgress {
                file: label.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: total,
                percent: pct,
            });
        }
    }
    file.flush().await.map_err(|e| format!("Failed flushing {label}: {e}"))?;
    on_progress(Wd14DownloadProgress {
        file: label.to_string(),
        downloaded_bytes: downloaded,
        total_bytes: total.or(Some(downloaded)),
        percent: Some(100),
    });
    Ok(downloaded)
}

fn replace_file_atomic(tmp: &Path, dst: &Path) -> Result<(), String> {
    if let Err(err) = std::fs::rename(tmp, dst) {
        #[cfg(windows)]
        {
            if dst.exists() {
                let _ = std::fs::remove_file(dst);
                if std::fs::rename(tmp, dst).is_ok() {
                    return Ok(());
                }
            }
        }
        return Err(format!("Failed to install {}: {err}", dst.display()));
    }
    Ok(())
}

pub async fn download_wd14_model<F>(
    client: &reqwest::Client,
    cfg: &AppConfig,
    on_progress: F,
) -> Result<PreprocessorsStatus, String>
where
    F: Fn(Wd14DownloadProgress) + Send + Sync,
{
    if WD14_DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err("WD14 Tagger download is already in progress.".into());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) { WD14_DOWNLOADING.store(false, Ordering::SeqCst); }
    }
    let _guard = Guard;

    let dir = cfg.preprocessors_dir();
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create preprocessors folder {}: {e}", dir.display()))?;

    let pid = std::process::id();
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_csv: PathBuf = dir.join(format!(".{WD14_CSV_FILE}.tmp-{pid}-{stamp}"));
    let tmp_onnx: PathBuf = dir.join(format!(".{WD14_ONNX_FILE}.tmp-{pid}-{stamp}"));
    let cleanup = |a: &Path, b: &Path| {
        let _ = std::fs::remove_file(a);
        let _ = std::fs::remove_file(b);
    };

    let res: Result<(), String> = async {
        stream_download_to_temp(client, WD14_CSV_URL, &tmp_csv, WD14_MAX_CSV_BYTES, "csv", &on_progress).await?;
        let csv_text = std::fs::read_to_string(&tmp_csv)
            .map_err(|e| format!("Failed to validate downloaded WD14 CSV: {e}"))?;
        let parsed = parse_wd14_csv(&csv_text)?;
        if parsed.len() < 100 {
            return Err("Downloaded WD14 tag CSV looks incomplete".into());
        }

        let onnx_bytes = stream_download_to_temp(client, WD14_ONNX_URL, &tmp_onnx, WD14_MAX_ONNX_BYTES, "onnx", &on_progress).await?;
        if onnx_bytes <= WD14_MIN_ONNX_BYTES {
            return Err("Downloaded WD14 ONNX model is unexpectedly small".into());
        }

        replace_file_atomic(&tmp_csv, &dir.join(WD14_CSV_FILE))?;
        replace_file_atomic(&tmp_onnx, &dir.join(WD14_ONNX_FILE))?;
        Ok(())
    }.await;

    if let Err(err) = res {
        cleanup(&tmp_csv, &tmp_onnx);
        return Err(err);
    }
    Ok(status(cfg))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    #[test]
    fn formats_wd14_tags_with_spaces_kaomoji_and_escaped_parens() {
        assert_eq!(format_wd14_tag("1girl"), "1girl");
        assert_eq!(format_wd14_tag("blue_eyes"), "blue eyes");
        assert_eq!(format_wd14_tag("hatsune_miku_(vocaloid)"), r"hatsune miku \(vocaloid\)");
        assert_eq!(format_wd14_tag("^_^"), "^_^");
        assert_eq!(format_wd14_tag("o_o"), "o_o");
        assert_eq!(format_wd14_tag("(o)_(o)"), r"\(o\)_\(o\)");
    }

    #[test]
    fn parses_wd14_csv_categories_and_quoted_fields() {
        let csv = "\u{feff}tag_id,name,category,count\n\
            0,general,9,0\n\
            4,1girl,0,5000000\n\
            100,\"foo,bar\",0,12\n\
            200,hatsune_miku,4,250000\n";
        let tags = parse_wd14_csv(csv).expect("csv should parse");
        assert_eq!(tags.len(), 4);
        assert_eq!(tags[0].category, "rating");
        assert_eq!(tags[1].name, "1girl");
        assert_eq!(tags[1].category, "general");
        assert_eq!(tags[2].name, "foo,bar");
        assert_eq!(tags[3].name, "hatsune_miku");
        assert_eq!(tags[3].category, "character");
    }

    #[test]
    fn preprocesses_wd14_image_to_nhwc_bgr_with_white_padding_and_alpha() {
        // 16x32 opaque red image with transparent top-left block -> padded to 32x32 white square
        let mut rgba = RgbaImage::from_pixel(16, 32, Rgba([255, 0, 0, 255]));
        for y in 0..8 {
            for x in 0..8 {
                rgba.put_pixel(x, y, Rgba([0, 0, 0, 0]));
            }
        }
        let data = preprocess_wd14_image(&DynamicImage::ImageRgba8(rgba)).expect("preprocess ok");
        assert_eq!(data.len(), 448 * 448 * 3);
        // Top-left corner is deep inside the white padding band -> BGR = [255, 255, 255]
        assert_eq!((data[0], data[1], data[2]), (255.0, 255.0, 255.0));
        // Transparent top-left of source (around x=10, y=2 in 32x32 -> ~140, 28 in 448x448) composites to white
        let trans = (28 * 448 + 140) * 3;
        assert!(data[trans] > 250.0 && data[trans + 1] > 250.0 && data[trans + 2] > 250.0);
        // Center pixel is opaque red -> BGR = [0, 0, 255]
        let mid = (224 * 448 + 224) * 3;
        assert!(data[mid] < 5.0 && data[mid + 1] < 5.0 && data[mid + 2] > 250.0);
    }

    #[test]
    fn wd14_ready_requires_both_onnx_and_csv() {
        let dir = std::env::temp_dir().join(format!("sngtoo_wd14_status_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!is_wd14_ready(&dir));
        std::fs::write(dir.join(WD14_CSV_FILE), "tag_id,name,category,count\n".repeat(10)).unwrap();
        assert!(!is_wd14_ready(&dir));
        let f = std::fs::File::create(dir.join(WD14_ONNX_FILE)).unwrap();
        f.set_len(WD14_MIN_ONNX_BYTES + 1).unwrap();
        assert!(is_wd14_ready(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
