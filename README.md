<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="112" alt="Sngtoo icon">
</p>

<h1 align="center">Sngtoo</h1>

<p align="center">
  A lightweight desktop app for local AI image generation, built with Tauri, Rust, and React on top of <a href="https://github.com/leejet/stable-diffusion.cpp">stable-diffusion.cpp</a>.
</p>

> **Beta:** Sngtoo is still in beta and has only been tested on NVIDIA GPUs (Windows, CUDA 12).

## Features

- **Local image generation** — supports Anima (1.0 & 2.9B), SDXL / IllustriousXL / NoobAI-XL, Qwen-Image, FLUX / FLUX.2, Chroma, and Z-Image models, and reads your existing model folders without duplicating weights.
- **Img2Img & drafting** — sketch pad, OpenPose editor, ControlNet, reference images, and inpainting with an interactive mask canvas.
- **LoRAs, Hires Fix & upscaling** — pick local LoRAs by model family, run an optional second-pass upscale, or upscale images on their own.
- **Face & Hand Fix** — automatic or on-demand detection and img2img refinement.
- **Gallery & presets** — configurable save templates and reusable prompt/parameter presets.
- **Multi-language UI** — English, 正體中文 (臺灣), and 日本語.
- **Built-in [MCP server](docs/mcp.md)** — lets local AI agents generate and refine images while the app is open, with live progress shown in the app.

## Download

Get the latest Windows build from [Releases](https://github.com/puetsua/Sngtoo/releases):

- **Installer** (`Sngtoo_x.x.x_x64-setup.exe`)
- **Portable** (`Sngtoo-x.x.x-windows-x64-portable.zip`) — unzip and run `sngtoo.exe`

## Getting started

1. Install Sngtoo and launch it.
2. In **Settings → Engine**, set **Engine Folder** to a Windows build from [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp/releases), and add your model folders under **Model Directories**.
3. Pick a model and start generating.

For optional extras like Face & Hand Fix or ONNX preprocessors, see [docs/setup.md](docs/setup.md).
