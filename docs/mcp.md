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
- `set_prompt` updates positive/negative prompt text or prompt layer stacks.
- `set_loras` replaces the selected LoRA list or patches selected entries in place (toggle `enabled`, change `multiplier`).
- `set_generation_params` updates model, dimensions, steps, CFG, sampler, scheduler, seed, batch count, preview mode, Hires Fix, Face/Hand Fix, VAE tiling, circular mode, img2img, ControlNet, and inpaint settings.

Each edit returns the updated workspace state. The app window must be open to handle workspace requests.
