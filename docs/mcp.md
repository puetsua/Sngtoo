# MCP Server

While the app is open, Sngtoo serves a local MCP endpoint at `http://127.0.0.1:17861/mcp`:

```json
{
  "mcpServers": {
    "sngtoo": {
      "url": "http://127.0.0.1:17861/mcp"
    }
  }
}
```

Available tools:

- `list_models`
- `generate_image`
- `refine_image`
- `list_gallery`
- `get_engine_status`
- `get_workspace_state`
- `set_prompt`
- `set_loras`
- `set_generation_params`

Workspace tools act on the document currently open in the Sngtoo window:

- `get_workspace_state` returns the active tab, selected model, positive/negative prompts and layers, selected LoRAs (path, name, multiplier, enabled), and all generation parameters.
- `set_prompt` updates positive/negative prompt text or prompt layer stacks. Passing an empty layer array clears that prompt to a single empty layer.
- `set_loras` replaces the selected LoRA list (paths must resolve through the LoRA index or current selection) or patches selected entries in place (toggle `enabled`, change `multiplier`). Selectors must match exactly or uniquely.
- `set_generation_params` updates model, dimensions, steps, CFG, sampler, scheduler, clip skip, seed, batch count, preview mode, Hires Fix, Face/Hand Fix, VAE tiling, circular mode, img2img, ControlNet, and inpaint settings. Selecting the already-active model is a no-op; switching models applies that model's defaults.

Each edit applies immediately to the open document, marks its tab dirty, is recorded in undo history, and returns the updated workspace state. Outputs use nested camelCase fields (for example `model.key`, `parameters.cfgScale`, `prompt.positiveLayers`); tool inputs use flat snake_case fields (for example `model`, `cfg_scale`, `hires_fix`, `control_net`). Unknown fields, empty nested patches, and ambiguous selectors are rejected. The app window must be open to handle workspace requests.
