# Setup

## Engine

Download a Windows release from [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp/releases) and extract `sd-server.exe`, `sd-cli.exe`, and the runtime DLLs into an `engine/` folder next to `sngtoo.exe` (or point **Settings → Engine Folder** to where you extracted them):

```text
Sngtoo/engine/
```

## Optional: Face & Hand Fix detectors

Place the ONNX weights in `engine/detectors/`. The face/hand fix panels list
the installed models from the built-in catalog (custom ONNX files are not
scanned); catalog entries can be downloaded from **Settings → Paths →
Detailer Models** or placed in the folder manually:

- `engine/detectors/face_yolov8n.onnx` — face detection (bbox)
- `engine/detectors/hand_yolov8n.onnx` — hand detection (bbox)
- `engine/detectors/face_seg_y11n.onnx` — face shape mask (Anzhc Face seg 640 v4 y11n, YOLO11n-seg); only the face contour is regenerated
- `engine/detectors/hand_seg_y26m.onnx` — hand shape mask (YOLO26m-seg-hand); hand crops are located with `hand_yolov8n.onnx`, so keep both installed

## Optional: ONNX preprocessors

Place these in `engine/preprocessors/`:

- `engine/preprocessors/rmbg.onnx` — [RMBG-1.4](https://huggingface.co/briaai/RMBG-1.4/blob/main/onnx/model.onnx) for automatic subject selection
- `engine/preprocessors/depth_anything_small.onnx` — [Depth Anything Small](https://huggingface.co/yuvraj108c/Depth-Anything-Onnx/blob/main/depth_anything_vits14.onnx) for ControlNet depth
