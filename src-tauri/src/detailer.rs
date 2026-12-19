use crate::config::AppConfig;
use crate::engine::CREATE_NO_WINDOW;
use base64::Engine as _;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgb, RgbImage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tract_onnx::prelude::*;

type RunnableYolo = TypedRunnableModel;

static MODEL_CACHE: OnceLock<Mutex<HashMap<PathBuf, std::sync::Arc<RunnableYolo>>>> =
    OnceLock::new();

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
}

fn default_conf() -> f32 {
    0.35
}
fn default_strength() -> f32 {
    0.38
}
fn default_steps() -> u32 {
    16
}
fn default_padding() -> f32 {
    1.55
}
fn default_crop_size() -> u32 {
    768
}
fn default_max_det() -> usize {
    3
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
    fn area(&self) -> f32 {
        (self.x2 - self.x1).max(0.0) * (self.y2 - self.y1).max(0.0)
    }

    fn iou(&self, other: &Self) -> f32 {
        let ix1 = self.x1.max(other.x1);
        let iy1 = self.y1.max(other.y1);
        let ix2 = self.x2.min(other.x2);
        let iy2 = self.y2.min(other.y2);
        let inter = (ix2 - ix1).max(0.0) * (iy2 - iy1).max(0.0);
        let union = self.area() + other.area() - inter;
        if union <= 0.0 {
            0.0
        } else {
            inter / union
        }
    }
}

/// A square crop region (in source-image pixels) that the detailer pass
/// would refine for one detection: the detection box expanded by the
/// configured padding around its center, clamped inside the image.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailerCrop {
    pub kind: String,
    pub x: u32,
    pub y: u32,
    pub size: u32,
}

pub fn crop_rects_for_boxes(
    img_w: u32,
    img_h: u32,
    kind: &str,
    boxes: &[DetectedBox],
    opts: &DetailerOptions,
) -> Vec<DetailerCrop> {
    let padding = opts.padding.clamp(1.1, 2.5);
    let mut crops = Vec::with_capacity(boxes.len());
    for b in boxes {
        let cx = (b.x1 + b.x2) * 0.5;
        let cy = (b.y1 + b.y2) * 0.5;
        let side = (b.x2 - b.x1).max(b.y2 - b.y1) * padding;
        let side = side.max(96.0).min(img_w.min(img_h) as f32);
        let mut x0 = (cx - side * 0.5).round() as i32;
        let mut y0 = (cy - side * 0.5).round() as i32;
        let side_u = (side.round() as u32).clamp(1, img_w.min(img_h).max(1));
        if x0 < 0 {
            x0 = 0;
        }
        if y0 < 0 {
            y0 = 0;
        }
        if (x0 as u32) + side_u > img_w {
            x0 = (img_w - side_u) as i32;
        }
        if (y0 as u32) + side_u > img_h {
            y0 = (img_h - side_u) as i32;
        }
        crops.push(DetailerCrop {
            kind: kind.to_string(),
            x: x0 as u32,
            y: y0 as u32,
            size: side_u,
        });
    }
    crops
}

fn load_yolo_model(onnx_path: &Path) -> Result<std::sync::Arc<RunnableYolo>, String> {
    let cache = MODEL_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    {
        let guard = cache.lock().map_err(|e| e.to_string())?;
        if let Some(m) = guard.get(onnx_path) {
            return Ok(std::sync::Arc::clone(m));
        }
    }

    if !onnx_path.exists() {
        return Err(format!(
            "ONNX detector not found at {}",
            onnx_path.display()
        ));
    }

    let model = tract_onnx::onnx()
        .model_for_path(onnx_path)
        .map_err(|e| format!("Failed to load ONNX {}: {e}", onnx_path.display()))?
        .with_input_fact(0, f32::fact([1, 3, 640, 640]).into())
        .map_err(|e| format!("ONNX input fact error: {e}"))?
        .into_optimized()
        .map_err(|e| format!("ONNX optimize error: {e}"))?
        .into_runnable()
        .map_err(|e| format!("ONNX runnable error: {e}"))?;

    let mut guard = cache.lock().map_err(|e| e.to_string())?;
    guard.insert(onnx_path.to_path_buf(), std::sync::Arc::clone(&model));
    Ok(model)
}

pub fn detect_boxes(
    img: &DynamicImage,
    onnx_path: &Path,
    conf_threshold: f32,
    max_detections: usize,
) -> Result<Vec<DetectedBox>, String> {
    let model = load_yolo_model(onnx_path)?;
    let (orig_w, orig_h) = img.dimensions();
    if orig_w == 0 || orig_h == 0 {
        return Ok(Vec::new());
    }

    // Letterbox into 640x640
    let target = 640u32;
    let scale = (target as f32 / orig_w as f32).min(target as f32 / orig_h as f32);
    let new_w = ((orig_w as f32 * scale).round() as u32).clamp(1, target);
    let new_h = ((orig_h as f32 * scale).round() as u32).clamp(1, target);
    let pad_x = (target - new_w) / 2;
    let pad_y = (target - new_h) / 2;

    let resized = img.resize_exact(new_w, new_h, FilterType::Triangle).to_rgb8();
    let mut canvas = RgbImage::from_pixel(target, target, Rgb([114, 114, 114]));
    for y in 0..new_h {
        for x in 0..new_w {
            canvas.put_pixel(x + pad_x, y + pad_y, *resized.get_pixel(x, y));
        }
    }

    // NCHW float32 tensor in [0, 1]
    let hw = (target * target) as usize;
    let mut input_data = vec![0f32; 3 * hw];
    for y in 0..target as usize {
        for x in 0..target as usize {
            let px = canvas.get_pixel(x as u32, y as u32);
            let idx = y * target as usize + x;
            input_data[idx] = px[0] as f32 / 255.0;
            input_data[hw + idx] = px[1] as f32 / 255.0;
            input_data[2 * hw + idx] = px[2] as f32 / 255.0;
        }
    }

    let tensor: Tensor =
        tract_onnx::prelude::tract_ndarray::Array4::from_shape_vec((1, 3, 640, 640), input_data)
            .map_err(|e| e.to_string())?
            .into();

    let outputs = model
        .run(tvec!(tensor.into()))
        .map_err(|e| format!("ONNX inference failed: {e}"))?;

    let out = outputs[0]
        .to_plain_array_view::<f32>()
        .map_err(|e| format!("ONNX output decode error: {e}"))?;
    let shape = out.shape();

    // Standard YOLOv8 export shape: [1, 4+C, N] (e.g. [1, 5, 8400])
    // Also handle [1, N, 4+C] if exported transposed.
    let mut candidates: Vec<DetectedBox> = Vec::new();
    if shape.len() == 3 && shape[1] >= 5 && shape[2] > shape[1] {
        let channels = shape[1];
        let num_anchors = shape[2];
        for i in 0..num_anchors {
            let mut best_score = 0.0f32;
            for c in 4..channels {
                let s = out[[0, c, i]];
                if s > best_score {
                    best_score = s;
                }
            }
            if best_score < conf_threshold {
                continue;
            }
            let cx = out[[0, 0, i]];
            let cy = out[[0, 1, i]];
            let bw = out[[0, 2, i]];
            let bh = out[[0, 3, i]];

            let x1 = ((cx - bw * 0.5 - pad_x as f32) / scale).clamp(0.0, orig_w as f32);
            let y1 = ((cy - bh * 0.5 - pad_y as f32) / scale).clamp(0.0, orig_h as f32);
            let x2 = ((cx + bw * 0.5 - pad_x as f32) / scale).clamp(0.0, orig_w as f32);
            let y2 = ((cy + bh * 0.5 - pad_y as f32) / scale).clamp(0.0, orig_h as f32);
            if x2 - x1 >= 12.0 && y2 - y1 >= 12.0 {
                candidates.push(DetectedBox {
                    x1,
                    y1,
                    x2,
                    y2,
                    score: best_score,
                });
            }
        }
    } else if shape.len() == 3 && shape[2] >= 5 {
        let num_anchors = shape[1];
        let channels = shape[2];
        for i in 0..num_anchors {
            let mut best_score = 0.0f32;
            for c in 4..channels {
                let s = out[[0, i, c]];
                if s > best_score {
                    best_score = s;
                }
            }
            if best_score < conf_threshold {
                continue;
            }
            let cx = out[[0, i, 0]];
            let cy = out[[0, i, 1]];
            let bw = out[[0, i, 2]];
            let bh = out[[0, i, 3]];

            let x1 = ((cx - bw * 0.5 - pad_x as f32) / scale).clamp(0.0, orig_w as f32);
            let y1 = ((cy - bh * 0.5 - pad_y as f32) / scale).clamp(0.0, orig_h as f32);
            let x2 = ((cx + bw * 0.5 - pad_x as f32) / scale).clamp(0.0, orig_w as f32);
            let y2 = ((cy + bh * 0.5 - pad_y as f32) / scale).clamp(0.0, orig_h as f32);
            if x2 - x1 >= 12.0 && y2 - y1 >= 12.0 {
                candidates.push(DetectedBox {
                    x1,
                    y1,
                    x2,
                    y2,
                    score: best_score,
                });
            }
        }
    }

    // Greedy NMS (IoU 0.45)
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<DetectedBox> = Vec::new();
    for cand in candidates {
        if kept.iter().all(|k| k.iou(&cand) < 0.45) {
            kept.push(cand);
        }
    }

    // Keep largest detections first so main character faces/hands get priority
    kept.sort_by(|a, b| b.area().total_cmp(&a.area()));
    kept.truncate(max_detections.max(1));
    Ok(kept)
}

pub fn encode_png_b64(img: &DynamicImage) -> Result<String, String> {
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("PNG encode error: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(buf.into_inner()))
}

fn composite_feathered(base: &mut RgbImage, patch: &RgbImage, dst_x: u32, dst_y: u32) {
    let pw = patch.width();
    let ph = patch.height();
    let bw = base.width();
    let bh = base.height();
    if pw == 0 || ph == 0 {
        return;
    }

    // Smooth 22% inward feather on all four sides (plus soft corners) so seams vanish
    let feather_x = (pw as f32 * 0.22).max(8.0);
    let feather_y = (ph as f32 * 0.22).max(8.0);

    for py in 0..ph {
        let by = dst_y + py;
        if by >= bh {
            continue;
        }
        let dist_y = (py as f32).min((ph - 1 - py) as f32);
        let ay = (dist_y / feather_y).clamp(0.0, 1.0);
        // Smoothstep curve
        let sy = ay * ay * (3.0 - 2.0 * ay);

        for px in 0..pw {
            let bx = dst_x + px;
            if bx >= bw {
                continue;
            }
            let dist_x = (px as f32).min((pw - 1 - px) as f32);
            let ax = (dist_x / feather_x).clamp(0.0, 1.0);
            let sx = ax * ax * (3.0 - 2.0 * ax);
            let alpha = sx * sy;

            let src = patch.get_pixel(px, py);
            let dst = base.get_pixel(bx, by);
            let r = (src[0] as f32 * alpha + dst[0] as f32 * (1.0 - alpha)).round() as u8;
            let g = (src[1] as f32 * alpha + dst[1] as f32 * (1.0 - alpha)).round() as u8;
            let b = (src[2] as f32 * alpha + dst[2] as f32 * (1.0 - alpha)).round() as u8;
            base.put_pixel(bx, by, Rgb([r, g, b]));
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
    let mut clean_slots = serde_json::Map::new();
    for (k, v) in ctx.model_slots {
        if !v.trim().is_empty() {
            clean_slots.insert(k.clone(), Value::String(v.clone()));
        }
    }

    let mut body = json!({
        "prompt": prompt,
        "negative_prompt": ctx.negative_prompt,
        "width": crop_size,
        "height": crop_size,
        "seed": seed,
        "batch_count": 1,
        "init_image": crop_b64,
        "strength": strength,
        "embed_image_metadata": false,
        "lora": ctx.loras,
        "preview": "none",
        "output_format": "png",
        "output_compression": 100,
        "model": {
            "recipe": ctx.recipe,
            "models": clean_slots,
        },
        "sample_params": {
            "sample_method": ctx.sampling_method,
            "scheduler": ctx.scheduler,
            "sample_steps": steps,
            "guidance": {
                "txt_cfg": ctx.cfg_scale,
            }
        }
    });

    if ctx.clip_skip > 0 {
        body["clip_skip"] = json!(ctx.clip_skip);
    }

    let sub_resp = ctx
        .client
        .post(format!("{}/sdcpp/v1/img_gen", ctx.base_url))
        .timeout(std::time::Duration::from_secs(60))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Detailer submit failed: {e}"))?;

    let status = sub_resp.status();
    let payload: Value = sub_resp.json().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("Detailer submit HTTP {status}: {payload}"));
    }
    let job_id = payload
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Detailer response missing job id".to_string())?;

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(180);
    for _ in 0..600 {
        if tokio::time::Instant::now() >= deadline {
            let _ = ctx
                .client
                .post(format!("{}/sdcpp/v1/jobs/{job_id}/cancel", ctx.base_url))
                .timeout(std::time::Duration::from_secs(10))
                .send()
                .await;
            return Err("Detailer timed out".to_string());
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let poll_resp = ctx
            .client
            .get(format!("{}/sdcpp/v1/jobs/{job_id}", ctx.base_url))
            .timeout(std::time::Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| format!("Detailer poll failed: {e}"))?;
        let poll_status = poll_resp.status();
        if poll_status == reqwest::StatusCode::NOT_FOUND {
            return Err(
                "Detailer job disappeared (engine restarted or job expired)".to_string(),
            );
        }
        if !poll_status.is_success() {
            let body = poll_resp.text().await.unwrap_or_default();
            return Err(format!("Detailer poll HTTP {poll_status}: {body}"));
        }
        let poll: Value = poll_resp
            .json()
            .await
            .map_err(|e| format!("Invalid detailer job response: {e}"))?;
        let poll_st = poll.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if poll_st.is_empty() {
            return Err(
                "Detailer job response is missing status (job may have disappeared)"
                    .to_string(),
            );
        }

        match poll_st {
            "completed" => {
                let b64 = poll
                    .get("result")
                    .and_then(|r| r.get("images"))
                    .and_then(|arr| arr.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|img| img.get("b64_json"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Detailer job returned no image".to_string())?;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .map_err(|e| e.to_string())?;
                return image::load_from_memory(&bytes)
                    .map_err(|e| format!("Detailer PNG decode failed: {e}"));
            }
            "failed" => {
                let msg = poll
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|m| m.as_str())
                    .unwrap_or("Detailer generation failed");
                return Err(msg.to_string());
            }
            "cancelled" => return Err("Detailer job was cancelled".to_string()),
            _ => continue,
        }
    }

    Err("Detailer timed out".to_string())
}

pub async fn run_detailer_pass(
    img: DynamicImage,
    kind: &str, // "face" | "hand"
    cfg: &AppConfig,
    opts: &DetailerOptions,
    ctx: &DetailerContext<'_>,
) -> Result<(DynamicImage, usize), String> {
    if !opts.enabled {
        return Ok((img, 0));
    }

    let onnx_name = match kind {
        "face" => "face_yolov8n.onnx",
        "hand" => "hand_yolov8n.onnx",
        _ => return Err(format!("Unknown detailer kind: {kind}")),
    };
    let onnx_path = cfg.detectors_dir().join(onnx_name);

    let img_for_det = img.clone();
    let conf = opts.confidence.clamp(0.1, 0.95);
    let max_det = opts.max_detections.clamp(1, 6);
    let boxes = tokio::task::spawn_blocking(move || {
        detect_boxes(&img_for_det, &onnx_path, conf, max_det)
    })
    .await
    .map_err(|e| format!("Detector thread failed: {e}"))??;

    if boxes.is_empty() {
        return Ok((img, 0));
    }

    let (img_w, img_h) = img.dimensions();
    let mut canvas = img.to_rgb8();

    let detail_prompt = if !opts.prompt_override.trim().is_empty() {
        opts.prompt_override.trim().to_string()
    } else if kind == "face" {
        format!(
            "{}, detailed face, crisp eyes, sharp focus",
            ctx.base_prompt.trim()
        )
    } else {
        format!(
            "{}, detailed hands, natural fingers, accurate anatomy",
            ctx.base_prompt.trim()
        )
    };

    let crop_size = (opts.crop_size / 64).clamp(8, 16) * 64; // 512..1024 multiple of 64
    let mut fixed = 0usize;
    let crops = crop_rects_for_boxes(img_w, img_h, kind, &boxes, opts);

    for (idx, crop) in crops.iter().enumerate() {
        let x0 = crop.x as i32;
        let y0 = crop.y as i32;
        let side_u = crop.size;

        let crop_rgb = image::imageops::crop_imm(&canvas, x0 as u32, y0 as u32, side_u, side_u)
            .to_image();
        let crop_dyn = DynamicImage::ImageRgb8(crop_rgb);
        let crop_resized = crop_dyn.resize_exact(crop_size, crop_size, FilterType::Lanczos3);
        let crop_b64 = encode_png_b64(&crop_resized)?;

        let refined = run_crop_img2img(
            ctx,
            &crop_b64,
            crop_size,
            &detail_prompt,
            opts.steps.clamp(6, 40),
            opts.denoising_strength.clamp(0.15, 0.85),
            ctx.seed.wrapping_add(1000 + idx as i64),
        )
        .await?;

        let patch_back = refined
            .resize_exact(side_u, side_u, FilterType::Lanczos3)
            .to_rgb8();
        composite_feathered(&mut canvas, &patch_back, x0 as u32, y0 as u32);
        fixed += 1;
    }

    Ok((DynamicImage::ImageRgb8(canvas), fixed))
}

/// Detection-only preview: run the same detectors and crop-rectangle math
/// as `run_detailer_pass` without refining anything, so the UI can show
/// exactly which regions a refine run would touch.
pub async fn detect_detailer_crops(
    img: &DynamicImage,
    cfg: &AppConfig,
    kinds: &[(&str, &DetailerOptions)],
) -> Result<Vec<DetailerCrop>, String> {
    let (img_w, img_h) = img.dimensions();
    let mut all = Vec::new();
    for (kind, opts) in kinds {
        if !opts.enabled {
            continue;
        }
        let onnx_name = match *kind {
            "face" => "face_yolov8n.onnx",
            "hand" => "hand_yolov8n.onnx",
            _ => return Err(format!("Unknown detailer kind: {kind}")),
        };
        let onnx_path = cfg.detectors_dir().join(onnx_name);
        let conf = opts.confidence.clamp(0.1, 0.95);
        let max_det = opts.max_detections.clamp(1, 6);
        let img_for_det = img.clone();
        let boxes = tokio::task::spawn_blocking(move || {
            detect_boxes(&img_for_det, &onnx_path, conf, max_det)
        })
        .await
        .map_err(|e| format!("Detector thread failed: {e}"))??;
        all.extend(crop_rects_for_boxes(img_w, img_h, kind, &boxes, opts));
    }
    Ok(all)
}

pub async fn upscale_with_sd_cli(
    cfg: &AppConfig,
    input_path: &Path,
    output_path: &Path,
    upscaler_name: &str,
    tile_size: u32,
) -> Result<(), String> {
    let sd_cli = PathBuf::from(&cfg.engine_dir).join("sd-cli.exe");
    if !sd_cli.exists() {
        return Err(format!("sd-cli.exe not found at {}", sd_cli.display()));
    }

    let upscaler_dir = PathBuf::from(&cfg.upscaler_dir);
    if !upscaler_dir.exists() {
        return Err(format!(
            "Upscaler directory not found: {}",
            upscaler_dir.display()
        ));
    }

    // Match upscaler by stem or full filename
    let mut model_path: Option<PathBuf> = None;
    if let Ok(entries) = std::fs::read_dir(&upscaler_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if fname.eq_ignore_ascii_case(upscaler_name) || stem.eq_ignore_ascii_case(upscaler_name)
            {
                model_path = Some(p);
                break;
            }
        }
    }

    let model_path = model_path.ok_or_else(|| {
        format!(
            "Upscaler '{}' not found in {}",
            upscaler_name,
            upscaler_dir.display()
        )
    })?;

    let mut cmd = tokio::process::Command::new(&sd_cli);
    cmd.args([
        "-M",
        "upscale",
        "--upscale-model",
        &model_path.to_string_lossy(),
        "--upscale-tile-size",
        &tile_size.clamp(64, 512).to_string(),
        "-i",
        &input_path.to_string_lossy(),
        "-o",
        &output_path.to_string_lossy(),
    ])
    .current_dir(&cfg.engine_dir);

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run sd-cli upscale: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        return Err(format!(
            "sd-cli upscale failed ({}): {}{}",
            output.status, stderr, stdout
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(padding: f32) -> DetailerOptions {
        DetailerOptions {
            enabled: true,
            confidence: 0.35,
            denoising_strength: 0.38,
            steps: 16,
            padding,
            crop_size: 768,
            max_detections: 3,
            prompt_override: String::new(),
        }
    }

    #[test]
    fn crop_rect_expands_detection_by_padding_around_center() {
        // 100x80 box centered at (300, 300) in a 1000x1000 image,
        // padding 2.0 -> 200x200 square at (200, 200).
        let b = DetectedBox {
            x1: 250.0,
            y1: 260.0,
            x2: 350.0,
            y2: 340.0,
            score: 0.9,
        };
        let crops = crop_rects_for_boxes(1000, 1000, "face", &[b], &opts(2.0));
        assert_eq!(crops.len(), 1);
        assert_eq!(crops[0].kind, "face");
        assert_eq!((crops[0].x, crops[0].y, crops[0].size), (200, 200, 200));
    }

    #[test]
    fn crop_rect_clamps_to_image_edges_and_enforces_min_size() {
        // Tiny box at the corner: side clamps to the 96px floor, then the
        // square is shifted back inside the image.
        let b = DetectedBox {
            x1: 0.0,
            y1: 0.0,
            x2: 20.0,
            y2: 20.0,
            score: 0.9,
        };
        let crops = crop_rects_for_boxes(500, 400, "hand", &[b], &opts(1.55));
        assert_eq!((crops[0].x, crops[0].y, crops[0].size), (0, 0, 96));
    }
}
