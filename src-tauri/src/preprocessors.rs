use crate::config::AppConfig;
use crate::util::{decode_image_data_url, encode_png_data_url, load_onnx_model};
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, GrayImage, Luma};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tract_onnx::prelude::*;

static DEPTH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static DEPTH_LATEST: AtomicU64 = AtomicU64::new(0);

pub const RMBG_FILE: &str = "rmbg.onnx";
pub const DEPTH_FILE: &str = "depth_anything_small.onnx";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreprocessorsStatus {
    pub rmbg: bool,
    pub depth: bool,
    pub dir: String,
}

fn is_model_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 1_000_000)
}

pub fn status(cfg: &AppConfig) -> PreprocessorsStatus {
    let dir = cfg.preprocessors_dir();
    PreprocessorsStatus {
        rmbg: is_model_file(&dir.join(RMBG_FILE)),
        depth: is_model_file(&dir.join(DEPTH_FILE)),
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
