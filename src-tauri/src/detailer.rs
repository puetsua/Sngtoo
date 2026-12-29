use crate::config::AppConfig;
#[cfg(windows)]
use crate::engine::CREATE_NO_WINDOW;
use crate::util::{encode_png_bytes, load_onnx_model};
use base64::Engine as _;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, Rgb, RgbImage, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tract_onnx::prelude::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerOptions {
    pub enabled: bool,
    #[serde(default = "default_conf")]
    pub confidence: f32,
    #[serde(default = "default_strength")]
    pub denoising_strength: f32,
    #[serde(default = "default_steps")]
    pub steps: u32,
    #[serde(default = "default_padding")]
    pub padding: f32,
    #[serde(default = "default_crop_size")]
    pub crop_size: u32,
    #[serde(default = "default_max_det")]
    pub max_detections: usize,
    #[serde(default)]
    pub prompt_override: String,
    #[serde(default)]
    pub model: Option<String>,
}

fn default_conf() -> f32 { 0.35 }
fn default_strength() -> f32 { 0.38 }
fn default_steps() -> u32 { 16 }
fn default_padding() -> f32 { 1.55 }
fn default_crop_size() -> u32 { 768 }
fn default_max_det() -> usize { 3 }

impl DetailerOptions {
    pub fn default_with(enabled: bool, confidence: f32, denoising_strength: f32, steps: u32, padding: f32, crop_size: u32, max_detections: usize) -> Self {
        Self { enabled, confidence, denoising_strength, steps, padding, crop_size, max_detections, prompt_override: String::new(), model: None }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerModelInfo {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub file: String,
    pub seg: bool,
    pub installed: bool,
    pub url: String,
    pub requires: Option<String>,
}

pub const FACE_DEFAULT_MODEL: &str = "face_yolov8n.onnx";
pub const HAND_DEFAULT_MODEL: &str = "hand_yolov8n.onnx";
pub const HAND_SEG_MODEL: &str = "hand_seg_y26m.onnx";

pub fn detailer_model_catalog(detectors_dir: &Path) -> Vec<DetailerModelInfo> {
    [
        ("face_seg_y11n.onnx", "face", "Face Seg YOLO11n", true, "https://raw.githubusercontent.com/puetsua/Sngtoo/main/resources/detailer/face_seg_y11n.onnx"),
        (FACE_DEFAULT_MODEL, "face", "Face Detect YOLOv8n", false, ""),
        (HAND_SEG_MODEL, "hand", "Hand Seg YOLO26m", true, "https://huggingface.co/NightingaleCen/YOLO26m-seg-hand/resolve/main/yolo26m-seg-hand.onnx"),
        (HAND_DEFAULT_MODEL, "hand", "Hand Detect YOLOv8n", false, ""),
    ]
    .into_iter()
    .map(|(file, kind, name, seg, url)| {
        let requires = (file == HAND_SEG_MODEL).then_some(HAND_DEFAULT_MODEL);
        let installed = detectors_dir.join(file).exists()
            && requires.is_none_or(|r| detectors_dir.join(r).exists());
        DetailerModelInfo {
            id: file.into(), kind: kind.into(), name: name.into(), file: file.into(),
            seg, installed, url: url.into(), requires: requires.map(str::to_string),
        }
    })
    .collect()
}

pub fn resolve_model_file(kind: &str, opts: &DetailerOptions) -> String {
    let fallback = if kind == "face" { FACE_DEFAULT_MODEL } else { HAND_DEFAULT_MODEL };
    opts.model
        .as_deref()
        .map(str::trim)
        .filter(|raw| {
            !raw.is_empty()
                && !raw.contains(['/', '\\'])
                && !raw.contains("..")
                && Path::new(raw).file_name().and_then(|s| s.to_str()) == Some(*raw)
                && raw.to_ascii_lowercase().ends_with(".onnx")
        })
        .unwrap_or(fallback)
        .to_string()
}

pub fn is_seg_model_file(file: &str) -> bool {
    Path::new(file)
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|stem| stem.split(['_', '-']).any(|p| p.eq_ignore_ascii_case("seg")))
}

#[derive(Debug, Clone, Copy)]
pub struct DetectedBox {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub score: f32,
}

impl DetectedBox {
    fn area(&self) -> f32 { (self.x2 - self.x1).max(0.0) * (self.y2 - self.y1).max(0.0) }

    fn iou(&self, other: &Self) -> f32 {
        let inter = (self.x2.min(other.x2) - self.x1.max(other.x1)).max(0.0)
            * (self.y2.min(other.y2) - self.y1.max(other.y1)).max(0.0);
        let union = self.area() + other.area() - inter;
        if union <= 0.0 { 0.0 } else { inter / union }
    }

    fn from_center(cx: f32, cy: f32, bw: f32, bh: f32, pad_x: u32, pad_y: u32, scale: f32, w: u32, h: u32, score: f32) -> Option<Self> {
        let x1 = ((cx - bw * 0.5 - pad_x as f32) / scale).clamp(0.0, w as f32);
        let y1 = ((cy - bh * 0.5 - pad_y as f32) / scale).clamp(0.0, h as f32);
        let x2 = ((cx + bw * 0.5 - pad_x as f32) / scale).clamp(0.0, w as f32);
        let y2 = ((cy + bh * 0.5 - pad_y as f32) / scale).clamp(0.0, h as f32);
        (x2 - x1 >= 12.0 && y2 - y1 >= 12.0).then_some(Self { x1, y1, x2, y2, score })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerCrop {
    pub kind: String,
    pub x: u32,
    pub y: u32,
    pub size: u32,
    pub box_x: u32,
    pub box_y: u32,
    pub box_w: u32,
    pub box_h: u32,
    #[serde(skip)]
    pub alpha: Option<Vec<u8>>,
    pub mask_png: Option<String>,
}

fn clamp_box(img_w: u32, img_h: u32, x1: f32, y1: f32, x2: f32, y2: f32) -> (u32, u32, u32, u32) {
    let bx = (x1.clamp(0.0, img_w as f32).round() as u32).min(img_w.saturating_sub(1));
    let by = (y1.clamp(0.0, img_h as f32).round() as u32).min(img_h.saturating_sub(1));
    let bw = ((x2.clamp(0.0, img_w as f32) - x1.clamp(0.0, img_w as f32)).round().max(1.0) as u32).min(img_w - bx);
    let bh = ((y2.clamp(0.0, img_h as f32) - y1.clamp(0.0, img_h as f32)).round().max(1.0) as u32).min(img_h - by);
    (bx, by, bw, bh)
}

pub fn crop_rects_for_boxes(img_w: u32, img_h: u32, kind: &str, boxes: &[DetectedBox], opts: &DetailerOptions) -> Vec<DetailerCrop> {
    let padding = opts.padding.clamp(1.1, 2.5);
    let min_dim = img_w.min(img_h).max(1);
    boxes.iter().map(|b| {
        let side = ((b.x2 - b.x1).max(b.y2 - b.y1) * padding).clamp(96.0, min_dim as f32);
        let size = (side.round() as u32).clamp(1, min_dim);
        let x = (((b.x1 + b.x2) * 0.5 - side * 0.5).round() as i32).clamp(0, (img_w - size) as i32) as u32;
        let y = (((b.y1 + b.y2) * 0.5 - side * 0.5).round() as i32).clamp(0, (img_h - size) as i32) as u32;
        let (box_x, box_y, box_w, box_h) = clamp_box(img_w, img_h, b.x1, b.y1, b.x2, b.y2);
        DetailerCrop { kind: kind.into(), x, y, size, box_x, box_y, box_w, box_h, alpha: None, mask_png: None }
    }).collect()
}

fn load_detailer_model(onnx_path: &Path, fact: [usize; 4]) -> Result<std::sync::Arc<TypedRunnableModel>, String> {
    if !onnx_path.exists() {
        return Err(format!(
            "Detailer model not found: {}. Download it in Settings → Paths or place it in the detectors folder.",
            onnx_path.display()
        ));
    }
    load_onnx_model(onnx_path, fact, 0, "Detailer model")
}

fn letterbox_rgb(img: &DynamicImage, target: u32) -> (RgbImage, f32, u32, u32) {
    let (w, h) = img.dimensions();
    let scale = (target as f32 / w as f32).min(target as f32 / h as f32);
    let (nw, nh) = (((w as f32 * scale).round() as u32).clamp(1, target), ((h as f32 * scale).round() as u32).clamp(1, target));
    let (px, py) = ((target - nw) / 2, (target - nh) / 2);
    let resized = img.resize_exact(nw, nh, FilterType::Triangle).to_rgb8();
    let mut canvas = RgbImage::from_pixel(target, target, Rgb([114, 114, 114]));
    for y in 0..nh {
        for x in 0..nw {
            canvas.put_pixel(x + px, y + py, *resized.get_pixel(x, y));
        }
    }
    (canvas, scale, px, py)
}

fn rgb_to_nchw_tensor(rgb: &RgbImage, target: usize) -> Result<Tensor, String> {
    let hw = target * target;
    let mut data = vec![0f32; 3 * hw];
    for (x, y, px) in rgb.enumerate_pixels() {
        let idx = y as usize * target + x as usize;
        for c in 0..3 {
            data[c * hw + idx] = px[c] as f32 / 255.0;
        }
    }
    Ok(tract_ndarray::Array4::from_shape_vec((1, 3, target, target), data).map_err(|e| e.to_string())?.into())
}

fn nms_and_rank<T>(mut cands: Vec<(DetectedBox, T)>, max_det: usize) -> Vec<(DetectedBox, T)> {
    cands.sort_by(|a, b| b.0.score.total_cmp(&a.0.score));
    let mut kept: Vec<(DetectedBox, T)> = Vec::new();
    for c in cands {
        if kept.iter().all(|k| k.0.iou(&c.0) < 0.45) {
            kept.push(c);
        }
    }
    kept.sort_by(|a, b| b.0.area().total_cmp(&a.0.area()));
    kept.truncate(max_det.max(1));
    kept
}

fn proto_mask_bin(coeff: &[f32], proto: &tract_ndarray::ArrayViewD<'_, f32>, pw: usize, ph: usize) -> Vec<bool> {
    let mut mask = vec![false; pw * ph];
    for py in 0..ph {
        for px in 0..pw {
            let acc: f32 = (0..32).map(|k| coeff[k] * proto[[0, k, py, px]]).sum();
            mask[py * pw + px] = acc > 0.0;
        }
    }
    mask
}

fn finalize_crop_mask(crop: &mut DetailerCrop, raw_alpha: Vec<u8>) -> Result<(), String> {
    let side = crop.size as usize;
    let r = ((side as f32) * 0.012).round().max(2.0) as isize;
    let alpha = blur_mask(&blur_mask(&raw_alpha, side, side, r), side, side, r);
    crop.mask_png = Some(encode_mask_png(&alpha, crop.size, crop.size)?);
    crop.alpha = Some(alpha);
    Ok(())
}

pub fn detect_boxes(img: &DynamicImage, onnx_path: &Path, conf_threshold: f32, max_detections: usize) -> Result<Vec<DetectedBox>, String> {
    let (orig_w, orig_h) = img.dimensions();
    if orig_w == 0 || orig_h == 0 {
        return Ok(Vec::new());
    }
    let model = load_detailer_model(onnx_path, [1, 3, 640, 640])?;
    let (canvas, scale, pad_x, pad_y) = letterbox_rgb(img, 640);
    let outputs = model.run(tvec!(rgb_to_nchw_tensor(&canvas, 640)?.into())).map_err(|e| format!("ONNX inference failed: {e}"))?;
    let out = outputs[0].to_plain_array_view::<f32>().map_err(|e| format!("ONNX output decode error: {e}"))?;
    let shape = out.shape();

    let mut cands: Vec<(DetectedBox, ())> = Vec::new();
    if shape.len() == 3 && (shape[1] >= 5 || shape[2] >= 5) {
        let ch_first = shape[1] >= 5 && shape[2] > shape[1];
        let (channels, anchors) = if ch_first { (shape[1], shape[2]) } else { (shape[2], shape[1]) };
        if channels >= 5 {
            let at = |c: usize, i: usize| if ch_first { out[[0, c, i]] } else { out[[0, i, c]] };
            for i in 0..anchors {
                let score = (4..channels).map(|c| at(c, i)).fold(0.0f32, f32::max);
                if score >= conf_threshold {
                    if let Some(b) = DetectedBox::from_center(at(0, i), at(1, i), at(2, i), at(3, i), pad_x, pad_y, scale, orig_w, orig_h, score) {
                        cands.push((b, ()));
                    }
                }
            }
        }
    }
    Ok(nms_and_rank(cands, max_detections).into_iter().map(|(b, _)| b).collect())
}

fn detect_face_seg_crops(img: &DynamicImage, onnx_path: &Path, opts: &DetailerOptions) -> Result<Vec<DetailerCrop>, String> {
    let (orig_w, orig_h) = img.dimensions();
    if orig_w == 0 || orig_h == 0 {
        return Ok(Vec::new());
    }
    let model = load_detailer_model(onnx_path, [1, 3, 640, 640])?;
    let (canvas, scale, pad_x, pad_y) = letterbox_rgb(img, 640);
    let outputs = model.run(tvec!(rgb_to_nchw_tensor(&canvas, 640)?.into())).map_err(|e| format!("Face segmentation inference failed: {e}"))?;
    if outputs.len() < 2 {
        return Err("Face segmentation model returned unexpected outputs".into());
    }
    let out0 = outputs[0].to_plain_array_view::<f32>().map_err(|e| e.to_string())?;
    let proto = outputs[1].to_plain_array_view::<f32>().map_err(|e| e.to_string())?;
    let (s0, sp) = (out0.shape(), proto.shape());
    if s0.len() != 3 || s0[1] < 37 || sp.len() != 4 || sp[1] < 32 {
        return Err("Unsupported face segmentation model output shape".into());
    }
    let (pw, ph) = (sp[3], sp[2]);
    let conf = opts.confidence.clamp(0.1, 0.95);
    let mut cands = Vec::new();
    for i in 0..s0[2] {
        let score = out0[[0, 4, i]];
        if score < conf {
            continue;
        }
        if let Some(b) = DetectedBox::from_center(out0[[0, 0, i]], out0[[0, 1, i]], out0[[0, 2, i]], out0[[0, 3, i]], pad_x, pad_y, scale, orig_w, orig_h, score) {
            let coeff: Vec<f32> = (0..32).map(|k| out0[[0, 5 + k, i]]).collect();
            cands.push((b, coeff));
        }
    }
    let mut out = Vec::new();
    for (b, coeff) in nms_and_rank(cands, opts.max_detections.clamp(1, 6)) {
        let Some(mut crop) = crop_rects_for_boxes(orig_w, orig_h, "face", std::slice::from_ref(&b), opts).pop() else { continue };
        let mask_bin = proto_mask_bin(&coeff, &proto, pw, ph);
        let side = crop.size as usize;
        let mut alpha = vec![0u8; side * side];
        let (bx, by, bx2, by2) = (crop.box_x, crop.box_y, crop.box_x + crop.box_w, crop.box_y + crop.box_h);
        for py in 0..side {
            let oy = crop.y + py as u32;
            if oy < by || oy >= by2 { continue; }
            for px in 0..side {
                let ox = crop.x + px as u32;
                if ox < bx || ox >= bx2 { continue; }
                let mx = ((((ox as f32 + 0.5) * scale + pad_x as f32) / 4.0).floor().max(0.0) as usize).min(pw - 1);
                let my = ((((oy as f32 + 0.5) * scale + pad_y as f32) / 4.0).floor().max(0.0) as usize).min(ph - 1);
                if mask_bin[my * pw + mx] {
                    alpha[py * side + px] = 255;
                }
            }
        }
        finalize_crop_mask(&mut crop, alpha)?;
        out.push(crop);
    }
    Ok(out)
}

fn detect_hand_seg_crops(img: &DynamicImage, det_dir: &Path, opts: &DetailerOptions, seg_path: &Path) -> Result<Vec<DetailerCrop>, String> {
    let (img_w, img_h) = img.dimensions();
    let conf = opts.confidence.clamp(0.1, 0.95);
    let locator = det_dir.join(HAND_DEFAULT_MODEL);
    if !locator.exists() {
        return Err(format!("Hand segmentation requires {HAND_DEFAULT_MODEL} in the detectors folder as its locator."));
    }
    let boxes = detect_boxes(img, &locator, conf, opts.max_detections.clamp(1, 6))?;
    if boxes.is_empty() {
        return Ok(Vec::new());
    }
    let mut crops = crop_rects_for_boxes(img_w, img_h, "hand", &boxes, opts);
    let model = load_detailer_model(seg_path, [1, 3, 224, 224])?;
    for crop in &mut crops {
        let side = crop.size as usize;
        let resized = img.crop_imm(crop.x, crop.y, crop.size, crop.size).resize_exact(224, 224, FilterType::Lanczos3).to_rgb8();
        let outputs = model.run(tvec!(rgb_to_nchw_tensor(&resized, 224)?.into())).map_err(|e| format!("Hand segmentation inference failed: {e}"))?;
        if outputs.len() < 2 { continue; }
        let out0 = outputs[0].to_plain_array_view::<f32>().map_err(|e| e.to_string())?;
        let proto = outputs[1].to_plain_array_view::<f32>().map_err(|e| e.to_string())?;
        let (s0, sp) = (out0.shape(), proto.shape());
        if s0.len() != 3 || s0[2] < 38 || sp.len() != 4 || sp[1] < 32 { continue; }
        let Some((r, _)) = (0..s0[1])
            .map(|r| (r, out0[[0, r, 4]]))
            .filter(|&(_, sc)| sc >= conf)
            .max_by(|a, b| a.1.total_cmp(&b.1))
        else { continue };
        let (pw, ph) = (sp[3], sp[2]);
        let coeff: Vec<f32> = (0..32).map(|k| out0[[0, r, 6 + k]]).collect();
        let mask_bin = proto_mask_bin(&coeff, &proto, pw, ph);
        let sc = side as f32 / 224.0;
        let (cx1, cy1, cx2, cy2) = (
            (out0[[0, r, 0]].max(0.0) * sc).min(side as f32),
            (out0[[0, r, 1]].max(0.0) * sc).min(side as f32),
            (out0[[0, r, 2]].max(0.0) * sc).min(side as f32),
            (out0[[0, r, 3]].max(0.0) * sc).min(side as f32),
        );
        if cx2 - cx1 < 6.0 || cy2 - cy1 < 6.0 { continue; }
        let mut alpha = vec![0u8; side * side];
        for py in 0..side {
            let fy = py as f32 + 0.5;
            if fy < cy1 || fy >= cy2 { continue; }
            for px in 0..side {
                let fx = px as f32 + 0.5;
                if fx < cx1 || fx >= cx2 { continue; }
                let mx = ((fx / side as f32) * pw as f32).floor().min(pw as f32 - 1.0) as usize;
                let my = ((fy / side as f32) * ph as f32).floor().min(ph as f32 - 1.0) as usize;
                if mask_bin[my * pw + mx] {
                    alpha[py * side + px] = 255;
                }
            }
        }
        finalize_crop_mask(crop, alpha)?;
        let (bx, by, bw, bh) = clamp_box(img_w, img_h, crop.x as f32 + cx1, crop.y as f32 + cy1, crop.x as f32 + cx2, crop.y as f32 + cy2);
        (crop.box_x, crop.box_y, crop.box_w, crop.box_h) = (bx, by, bw, bh);
    }
    Ok(crops)
}

fn detect_crops_blocking(img: &DynamicImage, det_dir: &Path, kind: &str, opts: &DetailerOptions) -> Result<Vec<DetailerCrop>, String> {
    if !opts.enabled {
        return Ok(Vec::new());
    }
    let file = resolve_model_file(kind, opts);
    if is_seg_model_file(&file) {
        let seg_path = det_dir.join(&file);
        if kind == "face" { return detect_face_seg_crops(img, &seg_path, opts); }
        if kind == "hand" { return detect_hand_seg_crops(img, det_dir, opts, &seg_path); }
    }
    let (w, h) = img.dimensions();
    let boxes = detect_boxes(img, &det_dir.join(&file), opts.confidence.clamp(0.1, 0.95), opts.max_detections.clamp(1, 6))?;
    Ok(crop_rects_for_boxes(w, h, kind, &boxes, opts))
}

async fn detect_crops_async(img: DynamicImage, cfg: &AppConfig, kind: &str, opts: &DetailerOptions) -> Result<Vec<DetailerCrop>, String> {
    let (det_dir, kind, opts) = (cfg.detectors_dir(), kind.to_string(), opts.clone());
    tokio::task::spawn_blocking(move || detect_crops_blocking(&img, &det_dir, &kind, &opts))
        .await
        .map_err(|e| format!("Detector thread failed: {e}"))?
}

fn blur_mask(src: &[u8], w: usize, h: usize, radius: isize) -> Vec<u8> {
    if radius <= 0 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let r = radius as usize;
    let mut tmp = vec![0u32; w * h];
    for y in 0..h {
        for x in 0..w {
            let (x0, x1) = (x.saturating_sub(r), (x + r + 1).min(w));
            tmp[y * w + x] = (x0..x1).map(|xx| src[y * w + xx] as u32).sum::<u32>() / (x1 - x0) as u32;
        }
    }
    let mut out = vec![0u8; w * h];
    for y in 0..h {
        let (y0, y1) = (y.saturating_sub(r), (y + r + 1).min(h));
        let div = (y1 - y0) as u32;
        for x in 0..w {
            out[y * w + x] = ((y0..y1).map(|yy| tmp[yy * w + x]).sum::<u32>() / div) as u8;
        }
    }
    out
}

fn encode_mask_png(alpha: &[u8], w: u32, h: u32) -> Result<String, String> {
    let mut img = RgbaImage::new(w, h);
    for (i, &a) in alpha.iter().enumerate() {
        let (x, y) = ((i as u32) % w, (i as u32) / w);
        if x < w && y < h {
            img.put_pixel(x, y, Rgba([255, 255, 255, a]));
        }
    }
    encode_png_b64(&DynamicImage::ImageRgba8(img))
}

pub fn encode_png_b64(img: &DynamicImage) -> Result<String, String> {
    Ok(base64::engine::general_purpose::STANDARD.encode(encode_png_bytes(img)?))
}

fn composite_with(base: &mut RgbImage, patch: &RgbImage, dst_x: u32, dst_y: u32, alpha_at: impl Fn(u32, u32) -> f32) {
    let (pw, ph, bw, bh) = (patch.width(), patch.height(), base.width(), base.height());
    for py in 0..ph {
        let by = dst_y + py;
        if by >= bh { continue; }
        for px in 0..pw {
            let bx = dst_x + px;
            if bx >= bw { continue; }
            let a = alpha_at(px, py);
            if a <= 0.0 { continue; }
            let (src, dst) = (patch.get_pixel(px, py), base.get_pixel(bx, by));
            let blend = |c: usize| (src[c] as f32 * a + dst[c] as f32 * (1.0 - a)).round() as u8;
            base.put_pixel(bx, by, Rgb([blend(0), blend(1), blend(2)]));
        }
    }
}

pub struct DetailerContext<'a> {
    pub base_url: &'a str,
    pub client: &'a reqwest::Client,
    pub recipe: &'a str,
    pub model_slots: &'a HashMap<String, String>,
    pub base_prompt: &'a str,
    pub negative_prompt: &'a str,
    pub cfg_scale: f32,
    pub sampling_method: &'a str,
    pub scheduler: &'a str,
    pub clip_skip: i32,
    pub seed: i64,
    pub loras: &'a Value,
    pub preview_mode: &'a str,
    pub on_step: Option<&'a (dyn Fn(crate::pipeline::ProgressUpdate) + Send + Sync)>,
}

async fn run_crop_img2img(
    ctx: &DetailerContext<'_>,
    crop_b64: &str,
    crop_size: u32,
    prompt: &str,
    steps: u32,
    strength: f32,
    seed: i64,
) -> Result<DynamicImage, String> {
    let has_tae = ctx.model_slots.get("tae").is_some_and(|v| !v.trim().is_empty());
    let req_preview = match ctx.preview_mode.trim() {
        "tae" if has_tae => "tae",
        "tae" => "proj",
        "proj" | "vae" | "none" => ctx.preview_mode.trim(),
        _ => "none",
    };
    let include_tae = req_preview == "tae";
    let clean_slots: serde_json::Map<String, Value> = ctx
        .model_slots
        .iter()
        .filter(|(k, v)| (include_tae || k.as_str() != "tae") && !v.trim().is_empty())
        .map(|(k, v)| (k.clone(), Value::String(v.clone())))
        .collect();
    // Auxiliary crop passes run on /img_gen with a short step count; collapse any prompt
    // schedule to its final stage text so `[from:to:when]` never reaches attention parsing raw.
    let static_prompt = crate::prompt_schedule::final_stage_prompt(&crate::prompt_schedule::expand_wildcards(prompt, seed), steps);
    let static_neg = crate::prompt_schedule::final_stage_prompt(&crate::prompt_schedule::expand_wildcards(ctx.negative_prompt, seed), steps);
    let mut body = json!({
        "prompt": static_prompt, "negative_prompt": static_neg,
        "width": crop_size, "height": crop_size, "seed": seed, "batch_count": 1,
        "init_image": crop_b64, "strength": strength, "embed_image_metadata": false,
        "lora": ctx.loras, "preview": req_preview, "output_format": "png", "output_compression": 100,
        "model": { "recipe": ctx.recipe, "models": clean_slots },
        "sample_params": {
            "sample_method": ctx.sampling_method, "scheduler": ctx.scheduler,
            "sample_steps": steps, "guidance": { "txt_cfg": ctx.cfg_scale }
        }
    });
    if ctx.clip_skip > 0 {
        body["clip_skip"] = json!(ctx.clip_skip);
    }

    let payload = crate::pipeline::submit_img_gen(ctx.client, ctx.base_url, &body, 60).await?;
    let job_id = payload.get("id").and_then(|v| v.as_str()).ok_or("Detailer response missing job id")?;
    let poll = crate::pipeline::wait_for_generation_job(
        ctx.client,
        ctx.base_url,
        job_id,
        steps,
        std::time::Duration::from_secs(180),
        std::time::Duration::from_millis(300),
        |u| { if let Some(cb) = ctx.on_step { cb(u); } },
    )
    .await?;
    let b64 = poll.pointer("/result/images/0/b64_json").and_then(|v| v.as_str())
        .ok_or("Detailer job returned no image")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
    image::load_from_memory(&bytes).map_err(|e| format!("Detailer PNG decode failed: {e}"))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerCropProgress {
    pub active: bool,
    #[serde(default)]
    pub file_path: String,
    pub kind: String,
    pub x: u32,
    pub y: u32,
    pub size: u32,
    pub box_x: u32,
    pub box_y: u32,
    pub box_w: u32,
    pub box_h: u32,
    pub width: u32,
    pub height: u32,
    pub mask_png: Option<String>,
}

impl DetailerCropProgress {
    pub fn inactive(kind: &str, width: u32, height: u32) -> Self {
        Self { active: false, file_path: String::new(), kind: kind.into(), x: 0, y: 0, size: 0, box_x: 0, box_y: 0, box_w: 0, box_h: 0, width, height, mask_png: None }
    }
}

pub type DetailerProgressFn<'a> = &'a (dyn Fn(DetailerCropProgress) + Send + Sync);

pub async fn run_detailer_pass(
    img: DynamicImage,
    kind: &str,
    cfg: &AppConfig,
    opts: &DetailerOptions,
    ctx: &DetailerContext<'_>,
    on_progress: Option<DetailerProgressFn<'_>>,
) -> Result<(DynamicImage, usize), String> {
    if !opts.enabled {
        return Ok((img, 0));
    }
    if kind != "face" && kind != "hand" {
        return Err(format!("Unknown detailer kind: {kind}"));
    }
    let crops = detect_crops_async(img.clone(), cfg, kind, opts).await?;
    if crops.is_empty() {
        return Ok((img, 0));
    }
    let (img_w, img_h) = img.dimensions();
    let mut canvas = img.to_rgb8();
    let detail_prompt = if !opts.prompt_override.trim().is_empty() {
        opts.prompt_override.trim().to_string()
    } else if kind == "face" {
        format!("{}, detailed face, crisp eyes, sharp focus", ctx.base_prompt.trim())
    } else {
        format!("{}, detailed hands, natural fingers, accurate anatomy", ctx.base_prompt.trim())
    };
    let crop_size = (opts.crop_size / 64).clamp(8, 16) * 64;
    let mut fixed = 0usize;

    for (idx, crop) in crops.iter().enumerate() {
        if let Some(cb) = on_progress {
            cb(DetailerCropProgress {
                active: true, file_path: String::new(), kind: kind.into(),
                x: crop.x, y: crop.y, size: crop.size,
                box_x: crop.box_x, box_y: crop.box_y, box_w: crop.box_w, box_h: crop.box_h,
                width: img_w, height: img_h, mask_png: crop.mask_png.clone(),
            });
        }
        let crop_rgb = image::imageops::crop_imm(&canvas, crop.x, crop.y, crop.size, crop.size).to_image();
        let crop_b64 = match encode_png_b64(&DynamicImage::ImageRgb8(crop_rgb).resize_exact(crop_size, crop_size, FilterType::Lanczos3)) {
            Ok(b64) => b64,
            Err(e) => {
                if let Some(cb) = on_progress { cb(DetailerCropProgress::inactive(kind, img_w, img_h)); }
                return Err(e);
            }
        };
        let refined = match run_crop_img2img(
            ctx, &crop_b64, crop_size, &detail_prompt,
            opts.steps.clamp(1, 40), opts.denoising_strength.clamp(0.15, 0.85),
            ctx.seed.wrapping_add(1000 + idx as i64),
        ).await {
            Ok(im) => im,
            Err(e) => {
                if let Some(cb) = on_progress { cb(DetailerCropProgress::inactive(kind, img_w, img_h)); }
                return Err(e);
            }
        };
        let patch = refined.resize_exact(crop.size, crop.size, FilterType::Lanczos3).to_rgb8();
        if let Some(alpha) = crop.alpha.as_deref().filter(|a| a.len() == (patch.width() * patch.height()) as usize) {
            let pw = patch.width();
            composite_with(&mut canvas, &patch, crop.x, crop.y, |px, py| alpha[(py * pw + px) as usize] as f32 / 255.0);
        } else {
            let (pw, ph) = (patch.width(), patch.height());
            let (fx, fy) = ((pw as f32 * 0.22).max(8.0), (ph as f32 * 0.22).max(8.0));
            let smooth = |d: f32, f: f32| { let t = (d / f).clamp(0.0, 1.0); t * t * (3.0 - 2.0 * t) };
            composite_with(&mut canvas, &patch, crop.x, crop.y, |px, py| {
                smooth((px as f32).min((pw - 1 - px) as f32), fx) * smooth((py as f32).min((ph - 1 - py) as f32), fy)
            });
        }
        fixed += 1;
    }
    if let Some(cb) = on_progress {
        cb(DetailerCropProgress::inactive(kind, img_w, img_h));
    }
    Ok((DynamicImage::ImageRgb8(canvas), fixed))
}

pub async fn detect_detailer_crops(img: &DynamicImage, cfg: &AppConfig, kinds: &[(&str, &DetailerOptions)]) -> Result<Vec<DetailerCrop>, String> {
    let mut all = Vec::new();
    for &(kind, opts) in kinds {
        if !opts.enabled { continue; }
        if kind != "face" && kind != "hand" {
            return Err(format!("Unknown detailer kind: {kind}"));
        }
        all.extend(detect_crops_async(img.clone(), cfg, kind, opts).await?);
    }
    Ok(all)
}

pub async fn upscale_with_sd_cli(cfg: &AppConfig, input_path: &Path, output_path: &Path, upscaler_name: &str, tile_size: u32) -> Result<(), String> {
    let sd_cli = PathBuf::from(&cfg.engine_dir).join("sd-cli.exe");
    if !sd_cli.exists() {
        return Err(format!("sd-cli.exe not found at {}", sd_cli.display()));
    }
    let upscaler_dir = PathBuf::from(&cfg.upscaler_dir);
    if !upscaler_dir.exists() {
        return Err(format!("Upscaler directory not found: {}", upscaler_dir.display()));
    }
    let model_path = std::fs::read_dir(&upscaler_dir)
        .ok()
        .and_then(|rd| rd.flatten().map(|e| e.path()).find(|p| {
            p.is_file() && [p.file_name(), p.file_stem()].into_iter().flatten().filter_map(|s| s.to_str())
                .any(|s| s.eq_ignore_ascii_case(upscaler_name))
        }))
        .ok_or_else(|| format!("Upscaler '{upscaler_name}' not found in {}", upscaler_dir.display()))?;

    let mut cmd = tokio::process::Command::new(&sd_cli);
    cmd.args([
        "-M", "upscale",
        "--upscale-model", &model_path.to_string_lossy(),
        "--upscale-tile-size", &tile_size.clamp(64, 512).to_string(),
        "-i", &input_path.to_string_lossy(),
        "-o", &output_path.to_string_lossy(),
    ]).current_dir(&cfg.engine_dir);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output().await.map_err(|e| format!("Failed to run sd-cli upscale: {e}"))?;
    if !output.status.success() {
        return Err(format!("sd-cli upscale failed ({}): {}{}", output.status, String::from_utf8_lossy(&output.stderr), String::from_utf8_lossy(&output.stdout)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(padding: f32) -> DetailerOptions {
        DetailerOptions::default_with(true, 0.35, 0.38, 16, padding, 768, 3)
    }

    #[test]
    fn crop_rect_padding_clamping_and_min_size() {
        let b = DetectedBox { x1: 250.0, y1: 260.0, x2: 350.0, y2: 340.0, score: 0.9 };
        let crops = crop_rects_for_boxes(1000, 1000, "face", &[b], &opts(2.0));
        assert_eq!(crops.len(), 1);
        assert_eq!(crops[0].kind, "face");
        assert_eq!((crops[0].x, crops[0].y, crops[0].size), (200, 200, 200));

        let edge = DetectedBox { x1: 0.0, y1: 0.0, x2: 20.0, y2: 20.0, score: 0.9 };
        let crops = crop_rects_for_boxes(500, 400, "hand", &[edge], &opts(1.55));
        assert_eq!((crops[0].x, crops[0].y, crops[0].size), (0, 0, 96));
    }
}
