import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  BuildInfo, AppConfig, CatalogResponse, CivitaiInfo, DetailerModelsResponse,
  DetectDetailerCropsRequest, DetectDetailerCropsResponse, FileStamp, GalleryItem,
  GenerateRequest, GenerationMeta, LoraIndex, McpInfo, ModelStatus, PollJobResponse,
  PreprocessorsStatus, RefineRequest, RefineResponse, ServerStatus, SngtooDocument,
  SngtooFilePayload, TaesdModelsResponse, UiPrefsPatch, Wd14TaggerResult,
} from "./types";

export const api = {
  getBuildInfo: () => invoke<BuildInfo>("get_build_info"),
  getConfig: () => invoke<AppConfig>("get_config"),
  getStartupWarning: () => invoke<string | null>("get_startup_warning"),
  saveConfig: (config: AppConfig, restart: boolean) => invoke<ServerStatus>("save_config", { config, restart }),
  updateUiPrefs: (patch: UiPrefsPatch) => invoke<void>("update_ui_prefs", { patch }),
  respondMcpWorkspace: (requestId: number, ok: boolean, data: unknown | null, error: string | null) =>
    invoke<void>("mcp_workspace_response", { requestId, ok, data, error }),
  readSession: () => invoke<Record<string, unknown> | null>("read_session"),
  writeSession: (data: unknown) => invoke<void>("write_session", { data }),
  getServerStatus: () => invoke<ServerStatus>("get_server_status"),
  restartServer: () => invoke<ServerStatus>("restart_server"),
  getModelStatus: () => invoke<ModelStatus>("get_model_status"),
  unloadModel: () => invoke<ServerStatus>("unload_model"),
  prepareForUpdate: () => invoke<void>("prepare_for_update"),
  getMcpInfo: () => invoke<McpInfo>("get_mcp_info"),
  setMcpEnabled: (enabled: boolean) => invoke<McpInfo>("set_mcp_enabled", { enabled }),
  getCatalog: () => invoke<CatalogResponse>("get_catalog"),
  refreshCatalog: () => invoke<CatalogResponse>("refresh_catalog"),
  getLoraIndex: (force = false) => invoke<LoraIndex>("get_lora_index", { force }),
  getLoraThumbnail: (path: string) => invoke<string | null>("get_lora_thumbnail", { path }),
  setLoraFavorite: (path: string, favorite: boolean) => invoke<string[]>("set_lora_favorite", { path, favorite }),
  setLoraCover: (path: string, coverPath: string | null) => invoke<void>("set_lora_cover", { path, coverPath }),
  pickLoraCoverPath: (title: string) => invoke<string | null>("pick_lora_cover_path", { title }),
  getLoraCivitaiInfo: (path: string) => invoke<CivitaiInfo | null>("get_lora_civitai_info", { path }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  submitGeneration: (req: GenerateRequest) => invoke<{ id: string; status: string }>("submit_generation", { req }),
  pollJob: (jobId: string) => invoke<PollJobResponse>("poll_job", { jobId }),
  cancelJob: (jobId: string) => invoke<unknown>("cancel_job", { jobId }),
  refineImage: (req: RefineRequest) => invoke<RefineResponse>("refine_image", { req }),
  detectDetailerCrops: (req: DetectDetailerCropsRequest) => invoke<DetectDetailerCropsResponse>("detect_detailer_crops_cmd", { req }),
  removeBackground: (image: string) => invoke<string>("remove_background", { image }),
  generateDepthMap: (image: string) => invoke<string>("generate_depth_map", { image }),
  getDetailerModels: () => invoke<DetailerModelsResponse>("get_detailer_models"),
  openDetectorsFolder: () => invoke<void>("open_detectors_folder"),
  getPreprocessorsStatus: () => invoke<PreprocessorsStatus>("get_preprocessors_status"),
  openPreprocessorsFolder: () => invoke<void>("open_preprocessors_folder"),
  inspectImageMeta: (args: { image?: string | null; filePath?: string | null }) =>
    invoke<GenerationMeta | null>("inspect_image_meta", { image: args.image ?? null, filePath: args.filePath ?? null }),
  interrogateImage: (args: { image?: string | null; filePath?: string | null }) =>
    invoke<Wd14TaggerResult>("interrogate_image", { image: args.image ?? null, filePath: args.filePath ?? null }),
  downloadWd14Model: () => invoke<PreprocessorsStatus>("download_wd14_model"),
  getTaesdModels: () => invoke<TaesdModelsResponse>("get_taesd_models"),
  downloadTaesdModel: (id: string) => invoke<string>("download_taesd_model", { id }),
  openTaesdFolder: () => invoke<void>("open_taesd_folder"),
  listGallery: () => invoke<GalleryItem[]>("list_gallery"),
  deleteGalleryItem: (filePath: string) => invoke<void>("delete_gallery_item", { filePath }),
  openOutputFolder: () => invoke<void>("open_output_folder"),
  revealFile: (filePath: string) => invoke<void>("reveal_file", { filePath }),
  getLaunchFile: () => invoke<string | null>("get_launch_file"),
  takePendingOpenFiles: () => invoke<string[]>("take_pending_open_files"),
  pickSngtooOpenPaths: (defaultDir?: string | null) => invoke<string[]>("pick_sngtoo_open_path", { defaultDir: defaultDir ?? null }),
  pickSngtooSavePath: (defaultName?: string | null, defaultDir?: string | null) =>
    invoke<string | null>("pick_sngtoo_save_path", { defaultName: defaultName ?? null, defaultDir: defaultDir ?? null }),
  readSngtooFile: (path: string) => invoke<SngtooFilePayload>("read_sngtoo_file", { path }),
  writeSngtooFile: (path: string, data: SngtooDocument) => invoke<SngtooFilePayload>("write_sngtoo_file", { path, data }),
  getSngtooFileStamps: (paths: string[]) => invoke<(FileStamp | null)[]>("get_sngtoo_file_stamps", { paths }),
};

/** Build a Tauri asset URL for a gallery item, cache-busted by `createdAt` so in-place refines reload immediately. */
export function galleryItemSrc(item: Pick<GalleryItem, "filePath" | "createdAt">): string {
  const base = convertFileSrc(item.filePath);
  return item.createdAt ? `${base}?v=${encodeURIComponent(item.createdAt)}` : base;
}

/** Compare a possibly cache-busted asset URL against a gallery file path. */
export function sameAssetFile(src: string | null, filePath: string): boolean {
  if (!src) return false;
  return src.split("?", 1)[0] === convertFileSrc(filePath);
}
