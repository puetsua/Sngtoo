export type LanguageCode = "en" | "zh-TW" | "ja";

export const LANGUAGES: { code: LanguageCode; label: string; short: string }[] = [
  { code: "en", label: "English", short: "EN" },
  { code: "zh-TW", label: "正體中文", short: "正體" },
  { code: "ja", label: "日本語", short: "日本語" },
];

export interface TranslationDict {
  // Modes
  modeCreate: string;
  modeImg2Img: string;
  modeInpaint: string;
  modeRefine: string;
  modeGallery: string;

  // Create / Img2Img tabs
  tabPrompt: string;
  tabDraft: string;
  tabParams: string;
  tabEnhance: string;

  // Top bar
  scanningModels: string;
  noModelsFound: string;
  untitledDoc: string;
  docNew: string;
  docOpen: string;
  docSave: string;
  docSaveAs: string;
  docRecent: string;
  docSaved: string;
  docOpened: string;
  docCreated: string;
  undoAction: string;
  redoAction: string;
  saveShortcutHint: string;
  unsavedChanges: string;
  fileMenu: string;
  editMenu: string;
  undoMenu: string;
  redoMenu: string;
  documentTabs: string;
  closeTab: string;
  reopenClosed: string;
  copyPath: string;
  cut: string;
  paste: string;
  selectAll: string;
  toggleComment: string;
  copyImage: string;
  imageCopied: string;
  layerEnable: string;
  layerDisable: string;
  moveLayerUp: string;
  moveLayerDown: string;
  saving: string;
  allChangesSaved: string;
  closeConfirmTitle: string;
  closeConfirmMessage: string;
  closeConfirmSave: string;
  closeConfirmDiscard: string;
  closeConfirmCancel: string;
  closeWindowTitle: string;
  closeWindowMessage: string;
  closeWindowSaveAll: string;
  components: string;
  llmTextEncoder: string;
  vae: string;
  optional: string;
  builtInAuto: string;
  none: string;
  rescanModels: string;
  aiActive: string;
  engineReady: string;
  engineBooting: string;
  engineOffline: string;
  restartEngine: string;
  updateShort: string;
  unloadModel: string;
  unloadingModel: string;
  noModelLoaded: string;
  modelUnloaded: string;
  openOutputs: string;
  engineLogs: string;
  settings: string;

  // Prompt tab
  promptLabel: string;
  inpaintPromptLabel: string;
  promptHelpTitle: string;
  promptHelpComments: string;
  promptHelpToggleComment: string;
  promptHelpGenerate: string;
  promptHelpWeight: string;
  promptHelpWeightShortcut: string;
  promptPlaceholderAnima: string;
  promptPlaceholderSdxl: string;
  promptPlaceholderInpaint: string;
  negativePlaceholder: string;
  promptLayersAdd: string;
  promptLayersNewName: string;
  promptLayersCopySuffix: string;
  promptLayersDuplicate: string;
  promptLayersDelete: string;
  promptLayersEmpty: string;
  promptLayersNamePlaceholder: string;
  promptLayersMergedPreview: string;
  promptLayersJoinerComma: string;
  promptLayersJoinerNewline: string;
  promptLayersPositiveDefault: string;
  promptLayersNegativeDefault: string;
  promptLayersDrag: string;
  inpaintStrength: string;
  inpaintStrengthHint: string;
  loras: string;
  clear: string;
  searchLoras: string;
  match: string;
  all: string;
  loraBrowser: string;
  loraOpenBrowser: string;
  loraSearchPlaceholder: string;
  loraLibrary: string;
  loraFavorites: string;
  loraRecent: string;
  loraBaseModel: string;
  loraBaseUnknown: string;
  loraFolder: string;
  loraFolderRoot: string;
  loraMatchCurrent: string;
  loraSortRecent: string;
  loraSortName: string;
  loraSortSize: string;
  loraSortModified: string;
  loraGrid: string;
  loraList: string;
  loraRescan: string;
  loraDetails: string;
  loraCompatible: string;
  loraIncompatible: string;
  loraMissing: string;
  loraMissingHint: string;
  loraTriggers: string;
  loraNoTriggers: string;
  loraAdd: string;
  loraRemove: string;
  loraSelected: string;
  loraDone: string;
  loraEmpty: string;
  loraLoading: string;
  loraScanInfo: string;
  loraShowLeft: string;
  loraShowRight: string;
  loraMissingInSelection: string;
  loraOpenCivitai: string;
  settingsCivitai: string;
  civitaiEnabledLabel: string;
  civitaiEnabledHint: string;
  img2img: string;
  active: string;
  chooseInitImage: string;
  strength: string;

  // Params tab
  aspectAndSize: string;
  swap: string;
  steps: string;
  cfg: string;
  sampler: string;
  scheduler: string;
  seedLabel: string;
  randomSeed: string;
  batch: string;
  livePreview: string;
  viewLivePreview: string;
  generatingBadge: string;
  previewProj: string;
  previewTae: string;
  previewOff: string;
  previewVae: string;
  taeSlot: string;
  taeMissingHint: string;
  clipSkip: string;

  // Enhance tab
  hiresFix: string;
  upscaler: string;
  scale: string;
  denoise: string;
  secondPassSteps: string;
  outputApprox: string;
  faceFix: string;
  handFix: string;
  optionalFacePrompt: string;
  optionalHandPrompt: string;
  detailerAddLayer: string;
  detailerPickLayers: string;
  detailerCustomText: string;
  detailerRemoveLayer: string;

  // Refine mode
  refineTitle: string;
  refineDesc: string;
  fixFacesYolo: string;
  fixHandsYolo: string;
  standaloneUpscale: string;
  keepResolution: string;
  detailDenoise: string;
  previewCrops: string;
  detectingCrops: string;
  runRefinePass: string;
  refining: string;
  refiningFaces: string;
  refiningHands: string;
  refiningFacesHands: string;
  stageSubmitting: string;
  stagePreparing: string;
  stageSampling: string;
  stageVaeDecode: string;
  stageVaeEncode: string;
  stageEncoding: string;
  stageLoading: string;
  stageQueued: string;
  stageCancelling: string;

  // Buttons & Status
  generate: string;
  addToQueue: string;
  queuedJobs: string;
  clearQueue: string;
  inpaintMasked: string;
  cancel: string;
  readyTitle: string;
  readySubtitle: string;
  working: string;
  aiControlling: string;
  copyAiPrompt: string;
  showAiPrompt: string;
  hideAiPrompt: string;

  // Image actions
  openInNewTab: string;
  viewPrompt: string;
  openedInNewTab: string;
  applyModelMissing: string;
  showInExplorer: string;
  enlargeImage: string;
  clearPreview: string;
  zoomFit: string;
  dragToResize: string;
  delete: string;

  // Gallery
  galleryTitle: string;
  galleryStrip: string;
  collapseFilmstrip: string;
  expandFilmstrip: string;
  filterGallery: string;
  openFolder: string;
  noMetadata: string;

  // Inpaint Canvas
  loadInpaintTitle: string;
  loadInpaintDesc: string;
  paintMask: string;
  erase: string;
  brush: string;
  clearMask: string;
  replace: string;
  invertMask: string;
  invertMaskHint: string;
  outpaintExpand: string;
  outpaintTitle: string;
  expandTop: string;
  expandBottom: string;
  expandLeft: string;
  expandRight: string;
  expandAll: string;
  expandWide: string;
  expandTall: string;
  resetExpand: string;
  maskFeather: string;
  maskFeatherHint: string;
  outpaintAction: string;

  // Seamless Tiling, VAE Tiling, Extra Model Slots
  seamlessTiling: string;
  seamlessOff: string;
  seamlessBoth: string;
  seamlessX: string;
  seamlessY: string;
  seamlessHint: string;
  vaeTilingLabel: string;
  vaeTilingHint: string;
  vaeTilingSetting: string;
  embdDirLabel: string;
  clipLSlot: string;
  clipGSlot: string;
  t5xxlSlot: string;

  // Draft / Img2Img / ControlNet / OpenPose
  draftSourceImage: string;
  draftSourceSketch: string;
  draftSourceOpenPose: string;
  viewDraft: string;
  viewSplit: string;
  viewResult: string;
  previewControlMap: string;
  controlMapLabel: string;
  dropDraftTitle: string;
  dropDraftDesc: string;
  useLatestOutput: string;
  matchSize: string;
  bgBlack: string;
  bgWhite: string;
  importUnderlay: string;
  undo: string;
  poseStanding: string;
  posePortrait: string;
  poseWaving: string;
  poseSitting: string;
  poseDynamic: string;
  openPoseDragHint: string;
  addPerson: string;
  removePerson: string;
  resultWillAppearHere: string;
  img2imgInitToggle: string;
  img2imgInitHint: string;
  controlNetTitle: string;
  controlNetModel: string;
  controlNetType: string;
  controlNetPreprocessor: string;
  controlNetStrength: string;
  controlNetSourceCanvas: string;
  controlNetSourceSeparate: string;
  controlNetUploadGuide: string;
  controlNetSdxlOnly: string;
  switchToSdxl: string;
  noControlNetsFound: string;
  prepNone: string;
  prepCanny: string;
  prepInvertLineart: string;
  prepScribble: string;
  prepDepth: string;
  autoMaskSubject: string;
  autoMaskRunning: string;
  rmbgModelMissing: string;
  depthModelMissing: string;
  depthProcessing: string;
  cannyLow: string;
  cannyHigh: string;
  refImagesTitle: string;
  addRefImage: string;
  refImagesHint: string;
  generateFromDraft: string;
  img2imgNeedInput: string;

  // Settings Modal
  settingsTitle: string;
  settingsPreprocessors: string;
  prepRmbg: string;
  prepDepthName: string;
  prepInstalled: string;
  prepDownload: string;
  prepOpenFolder: string;
  settingsDetailerModels: string;
  detailerManualDownload: string;
  detailerNoModels: string;
  settingsTabGeneral: string;
  settingsTabPaths: string;
  settingsTabEngine: string;
  settingsTabMcp: string;
  settingsTabAbout: string;
  settingsAppearance: string;
  settingsOutput: string;
  settingsPerformance: string;
  settingsAdvancedEngine: string;
  restartPromptTitle: string;
  restartPromptDesc: string;
  restartLater: string;
  restartNow: string;
  aboutTagline: string;
  languageLabel: string;
  uiScaleLabel: string;
  modelDirsLabel: string;
  add: string;
  upscalerDirLabel: string;
  engineDirLabel: string;
  outputDirLabel: string;
  filenameTemplateLabel: string;
  filenamePreview: string;
  saveIntermediateImages: string;
  saveIntermediateImagesHint: string;
  settingsStartup: string;
  restoreSessionOnLaunch: string;
  restoringSession: string;
  enginePort: string;
  mcpPort: string;
  enableMcp: string;
  extraCliFlags: string;
  memoryAndSpeed: string;
  flashAttn: string;
  offloadCpu: string;
  vaeCpu: string;
  clipCpu: string;
  saveOnly: string;
  saveAndRestart: string;
  restarting: string;

  // MCP Modal
  mcpModalTitle: string;
  mcpModalDesc: string;
  listening: string;
  disabled: string;
  mcpServer: string;
  mcpStopped: string;
  mcpToggleHint: string;
  mcpConfigSnippet: string;
  copyJson: string;
  copied: string;
  exposedTools: string;

  // Logs Drawer
  logsTitle: string;
  lines: string;
  copy: string;
  noLogs: string;

  // Auto Updater
  appUpdatesTitle: string;
  currentVersion: string;
  checkForUpdates: string;
  checkingUpdates: string;
  upToDate: string;
  updateAvailable: string;
  installAndRestart: string;
  downloadingUpdate: string;
  installingUpdate: string;
  updateCheckFailed: string;
  updateLater: string;
  viewReleaseNotes: string;
}

const en: TranslationDict = {
  modeCreate: "Create",
  modeImg2Img: "Img2Img",
  modeInpaint: "Inpaint",
  modeRefine: "Refine",
  modeGallery: "Gallery",

  tabPrompt: "Prompt",
  tabDraft: "Draft",
  tabParams: "Params",
  tabEnhance: "Enhance",

  scanningModels: "Scanning models...",
  noModelsFound: "No models found",
  untitledDoc: "Untitled.sngtoo",
  docNew: "New file",
  docOpen: "Open .sngtoo...",
  docSave: "Save",
  docSaveAs: "Save As...",
  docRecent: "Recent files",
  docSaved: "Saved {name}",
  docOpened: "Opened {name}",
  docCreated: "New untitled workspace",
  undoAction: "Undo (Ctrl+Z)",
  redoAction: "Redo (Ctrl+Y)",
  saveShortcutHint: "Save (Ctrl+S)",
  unsavedChanges: "Unsaved changes",
  fileMenu: "File",
  editMenu: "Edit",
  undoMenu: "Undo",
  redoMenu: "Redo",
  documentTabs: "Document tabs",
  closeTab: "Close tab",
  reopenClosed: "Reopen closed tab",
  copyPath: "Copy path",
  cut: "Cut",
  paste: "Paste",
  selectAll: "Select all",
  toggleComment: "Toggle comment",
  copyImage: "Copy image",
  imageCopied: "Image copied",
  layerEnable: "Enable layer",
  layerDisable: "Disable layer",
  moveLayerUp: "Move layer up",
  moveLayerDown: "Move layer down",
  saving: "Saving...",
  allChangesSaved: "All changes saved",
  closeConfirmTitle: "Save changes?",
  closeConfirmMessage: "Do you want to save the changes to \"{name}\" before closing?",
  closeConfirmSave: "Save",
  closeConfirmDiscard: "Don't Save",
  closeConfirmCancel: "Cancel",
  closeWindowTitle: "Close the app?",
  closeWindowMessage: "You have unsaved changes that will be lost if you close the app.",
  closeWindowSaveAll: "Save All",
  components: "Components",
  llmTextEncoder: "LLM / Text Encoder",
  vae: "VAE",
  optional: "(optional)",
  builtInAuto: "(built-in / auto)",
  none: "(none)",
  rescanModels: "Rescan models",
  aiActive: "AI Active",
  engineReady: "CUDA",
  engineBooting: "Booting",
  engineOffline: "Offline",
  restartEngine: "Restart Engine",
  updateShort: "Update",
  unloadModel: "Unload",
  unloadingModel: "Unloading...",
  noModelLoaded: "No model loaded",
  modelUnloaded: "Model unloaded",
  openOutputs: "Open outputs folder",
  engineLogs: "Engine logs",
  settings: "Settings",

  promptLabel: "Prompt",
  inpaintPromptLabel: "Inpaint Prompt",
  promptHelpTitle: "Prompt tips",
  promptHelpComments: "Line & block comments, stripped before generation and never saved in PNG",
  promptHelpToggleComment: "Toggle // comment on current or selected lines",
  promptHelpGenerate: "Generate now, or add to queue while busy",
  promptHelpWeight: "Adjust tag emphasis, e.g. (eyes:1.2) or (blur:0.8)",
  promptHelpWeightShortcut: "Increase or decrease the weight of selected text by 0.05",
  promptPlaceholderAnima: "1girl, solo, anime illustration, soft lighting...",
  promptPlaceholderSdxl: "masterpiece, best quality, 1girl, solo...",
  promptPlaceholderInpaint: "Describe what should replace the painted area...",
  negativePlaceholder: "Negative prompt...",
  promptLayersAdd: "Add layer",
  promptLayersNewName: "New layer",
  promptLayersCopySuffix: "copy",
  promptLayersDuplicate: "Duplicate layer",
  promptLayersDelete: "Delete layer",
  promptLayersEmpty: "Empty",
  promptLayersNamePlaceholder: "Layer name",
  promptLayersMergedPreview: "Merged preview",
  promptLayersJoinerComma: "Comma",
  promptLayersJoinerNewline: "Newline",
  promptLayersPositiveDefault: "Prompt",
  promptLayersNegativeDefault: "Negative prompt",
  promptLayersDrag: "Drag to reorder",
  inpaintStrength: "Inpaint Strength",
  inpaintStrengthHint: "Higher values replace masked content more freely; 0.55–0.75 preserves lighting & structure.",
  loras: "LoRAs",
  clear: "Clear",
  searchLoras: "Search LoRAs...",
  match: "Match",
  all: "All",
  loraBrowser: "LoRA Browser",
  loraOpenBrowser: "Browse LoRA library…",
  loraSearchPlaceholder: "Search name, folder, or trigger words…",
  loraLibrary: "Library",
  loraFavorites: "Favorites",
  loraRecent: "Recent",
  loraBaseModel: "Base model",
  loraBaseUnknown: "Unknown",
  loraFolder: "Folder",
  loraFolderRoot: "(root)",
  loraMatchCurrent: "Match current model",
  loraSortRecent: "Recently used",
  loraSortName: "Name A→Z",
  loraSortSize: "File size",
  loraSortModified: "Modified",
  loraGrid: "Grid",
  loraList: "List",
  loraRescan: "Rescan LoRA folder",
  loraDetails: "Details",
  loraCompatible: "Compatible",
  loraIncompatible: "Incompatible",
  loraMissing: "File missing",
  loraMissingHint: "File not found — it may have been moved or deleted.",
  loraTriggers: "Trigger words",
  loraNoTriggers: "No trigger word metadata",
  loraAdd: "Add",
  loraRemove: "Remove",
  loraSelected: "Selected",
  loraDone: "Done",
  loraEmpty: "No LoRAs match the current filters",
  loraLoading: "Scanning LoRA folder…",
  loraScanInfo: "Index updated",
  loraShowLeft: "Toggle filters",
  loraShowRight: "Toggle details",
  loraMissingInSelection: "Missing file",
  loraOpenCivitai: "Open on Civitai",
  settingsCivitai: "Civitai",
  civitaiEnabledLabel: "Fetch LoRA info from Civitai",
  civitaiEnabledHint: "Adds remote preview images, model info, and links using file hashes.",
  img2img: "Img2Img",
  active: "Active",
  chooseInitImage: "Choose init image",
  strength: "Strength",

  aspectAndSize: "Aspect Ratio & Size",
  swap: "Swap",
  steps: "Steps",
  cfg: "CFG",
  sampler: "Sampler",
  scheduler: "Scheduler",
  seedLabel: "Seed (-1 = random)",
  randomSeed: "Random seed",
  batch: "Batch",
  livePreview: "Live Preview",
  viewLivePreview: "Back to live preview",
  generatingBadge: "Generating",
  previewProj: "proj (fast)",
  previewTae: "TAESD (Fast HD)",
  previewOff: "Off",
  previewVae: "VAE (slow)",
  taeSlot: "TAESD Preview",
  taeMissingHint: "No TAESD selected — put models in vae_approx/ or pick one in Components.",
  clipSkip: "CLIP Skip",

  hiresFix: "Hires Fix",
  upscaler: "Upscaler",
  scale: "Scale",
  denoise: "Denoise",
  secondPassSteps: "2nd Pass Steps",
  outputApprox: "Output",
  faceFix: "Face Fix",
  handFix: "Hand Fix",
  optionalFacePrompt: "Face prompt",
  optionalHandPrompt: "Hand prompt",
  detailerAddLayer: "Add layer",
  detailerPickLayers: "Pick layers",
  detailerCustomText: "Custom text",
  detailerRemoveLayer: "Remove",

  refineTitle: "Post-Process Active Image",
  refineDesc: "Run face/hand detailing or crisp ESRGAN upscaling on the selected image without changing its composition.",
  fixFacesYolo: "Fix Faces",
  fixHandsYolo: "Fix Hands",
  standaloneUpscale: "Standalone Upscale (ESRGAN / AnimeSharp)",
  keepResolution: "Keep resolution",
  detailDenoise: "Detail Denoise",
  previewCrops: "Preview crops",
  detectingCrops: "Detecting crops…",
  runRefinePass: "Run Refine Pass",
  refining: "Refining...",
  refiningFaces: "Refining faces…",
  refiningHands: "Refining hands…",
  refiningFacesHands: "Refining faces and hands…",
  stageSubmitting: "Submitting",
  stagePreparing: "Preparing",
  stageSampling: "Generating",
  stageVaeDecode: "VAE decode",
  stageVaeEncode: "VAE encode",
  stageEncoding: "Encoding",
  stageLoading: "Loading model",
  stageQueued: "Queued",
  stageCancelling: "Cancelling…",

  generate: "Generate",
  addToQueue: "Add to Queue",
  queuedJobs: "Queued",
  clearQueue: "Clear queue",
  inpaintMasked: "Inpaint Masked Area",
  cancel: "Cancel",
  readyTitle: "Ready to generate",
  readySubtitle: "Pick an Anima or IllustriousXL model above, type your prompt, and hit Ctrl+Enter.",
  working: "Working",
  aiControlling: "AI Agent Controlling",
  copyAiPrompt: "Copy AI Prompt",
  showAiPrompt: "Show AI Prompt",
  hideAiPrompt: "Hide AI Prompt",

  openInNewTab: "Open in new tab",
  viewPrompt: "View prompt",
  openedInNewTab: "Opened in a new tab",
  applyModelMissing: "Original model \"{model}\" not found; using the current model",
  showInExplorer: "Show in Explorer",
  enlargeImage: "Enlarge image",
  clearPreview: "Clear preview",
  zoomFit: "Fit",
  dragToResize: "Drag to resize, double-click to reset",
  delete: "Delete",

  galleryTitle: "Gallery",
  galleryStrip: "Recent images",
  collapseFilmstrip: "Collapse gallery strip",
  expandFilmstrip: "Expand gallery strip",
  filterGallery: "Filter by prompt or model...",
  openFolder: "Open Folder",
  noMetadata: "No metadata",

  loadInpaintTitle: "Load an image to Inpaint / Outpaint",
  loadInpaintDesc: "Drag & drop, press Ctrl+V, click to browse, or click \"Inpaint\" on any image in your gallery.",
  paintMask: "Paint Mask",
  erase: "Erase",
  brush: "Brush",
  clearMask: "Clear Mask",
  replace: "Replace",
  invertMask: "Invert",
  invertMaskHint: "Keep painted area and regenerate everything else.",
  outpaintExpand: "Expand",
  outpaintTitle: "Outpaint Canvas",
  expandTop: "Top",
  expandBottom: "Bottom",
  expandLeft: "Left",
  expandRight: "Right",
  expandAll: "All",
  expandWide: "+Wide",
  expandTall: "+Tall",
  resetExpand: "Reset",
  maskFeather: "Feather",
  maskFeatherHint: "Softens mask edges for seamless blending.",
  outpaintAction: "Outpaint / Inpaint Canvas",

  seamlessTiling: "Seamless Texture",
  seamlessOff: "Off",
  seamlessBoth: "XY Tile",
  seamlessX: "X Only",
  seamlessY: "Y Only",
  seamlessHint: "Enables circular padding (--circular) for tileable game textures & patterns.",
  vaeTilingLabel: "VAE Tiling",
  vaeTilingHint: "Decode/encode VAE in spatial tiles to prevent OOM on large or outpainted images.",
  vaeTilingSetting: "Default VAE Tiling (--vae-tiling)",
  embdDirLabel: "Textual Inversion Embeddings Folder (--embd-dir, SD1.5 / SDXL)",
  clipLSlot: "CLIP-L",
  clipGSlot: "CLIP-G",
  t5xxlSlot: "T5-XXL",

  draftSourceImage: "Image",
  draftSourceSketch: "Sketch Pad",
  draftSourceOpenPose: "OpenPose 2D",
  viewDraft: "Draft",
  viewSplit: "Split",
  viewResult: "Result",
  previewControlMap: "Control Map",
  controlMapLabel: "Preprocessed Control Map",
  dropDraftTitle: "Drop or choose a draft / sketch",
  dropDraftDesc: "Drag & drop an image, click to browse, or press Ctrl+V to paste.",
  useLatestOutput: "Use Latest Output",
  matchSize: "Match Size",
  bgBlack: "BG: Black",
  bgWhite: "BG: White",
  importUnderlay: "Underlay",
  undo: "Undo",
  poseStanding: "Standing",
  posePortrait: "Portrait",
  poseWaving: "Waving",
  poseSitting: "Sitting",
  poseDynamic: "Dynamic",
  openPoseDragHint: "Drag joints · Shift+drag to move body",
  addPerson: "Person",
  removePerson: "Remove person",
  resultWillAppearHere: "Generated output will appear here for side-by-side comparison.",
  img2imgInitToggle: "Use Draft as Init Image",
  img2imgInitHint: "Turn off to use ControlNet alone, e.g. OpenPose skeleton + Text2Img.",
  controlNetTitle: "ControlNet",
  controlNetModel: "ControlNet Model",
  controlNetType: "Control Type (Union / ProMax)",
  controlNetPreprocessor: "Preprocessor",
  controlNetStrength: "Control Strength",
  controlNetSourceCanvas: "Use Draft Canvas",
  controlNetSourceSeparate: "Separate Guide",
  controlNetUploadGuide: "Upload guide image",
  controlNetSdxlOnly: "ControlNet currently uses SDXL checkpoints (sdxl-controlnet).",
  switchToSdxl: "Switch to SDXL",
  noControlNetsFound: "No ControlNet models found in controlnet/ folder.",
  prepNone: "Use as-is",
  prepCanny: "Canny Edge",
  prepInvertLineart: "Invert Lineart (Sketch)",
  prepScribble: "Binary Scribble",
  prepDepth: "Depth (ONNX)",
  autoMaskSubject: "Select subject",
  autoMaskRunning: "Analyzing…",
  rmbgModelMissing: "RMBG model is not installed. Add it in Settings → Paths.",
  depthModelMissing: "Depth model is not installed. Add it in Settings → Paths.",
  depthProcessing: "Generating depth map… Please wait.",
  cannyLow: "Low",
  cannyHigh: "High",
  refImagesTitle: "Reference Images",
  addRefImage: "Add Ref",
  refImagesHint: "Multi-image references for Anima Edit / Qwen Image Edit models.",
  generateFromDraft: "Generate from Draft",
  img2imgNeedInput: "Add a draft image, draw a sketch/pose, enable ControlNet, or add a reference image first.",

  settingsTitle: "Settings",
  settingsPreprocessors: "ONNX Preprocessors",
  prepRmbg: "Auto background removal",
  prepDepthName: "Depth map",
  prepInstalled: "Installed",
  prepDownload: "Download",
  prepOpenFolder: "Open folder",
  settingsDetailerModels: "Detailer Models",
  detailerManualDownload: "Download manually and place it in this folder",
  detailerNoModels:
    "No model installed. Download one in Settings → Paths, or place the file in engine/detectors.",
  settingsTabGeneral: "General",
  settingsTabPaths: "Paths",
  settingsTabEngine: "Engine",
  settingsTabMcp: "MCP",
  settingsTabAbout: "About",
  settingsAppearance: "Appearance",
  settingsOutput: "Output",
  settingsPerformance: "Performance",
  settingsAdvancedEngine: "Advanced",
  restartPromptTitle: "Restart engine?",
  restartPromptDesc: "You changed paths, port, or engine options. Restart the engine now to apply them.",
  restartLater: "Save only",
  restartNow: "Restart now",
  aboutTagline: "Local desktop studio for stable-diffusion.cpp",
  languageLabel: "Language / 語言 / 言語",
  uiScaleLabel: "Text size",
  modelDirsLabel: "Model Directories — read-only ComfyUI layout supported",
  add: "Add",
  upscalerDirLabel: "Upscaler Models Folder",
  engineDirLabel: "Engine Folder (sd-server.exe)",
  outputDirLabel: "Output Folder",
  filenameTemplateLabel: "Save Path & Filename Template",
  filenamePreview: "Preview",
  saveIntermediateImages: "Keep intermediate images",
  saveIntermediateImagesHint: "Also save the pre-detailer image before Face/Hand Fix runs",
  settingsStartup: "Startup",
  restoreSessionOnLaunch: "Reopen last session on launch",
  restoringSession: "Restoring last session...",
  enginePort: "Engine Port",
  mcpPort: "MCP HTTP Port",
  enableMcp: "Enable MCP",
  extraCliFlags: "Extra CLI Flags",
  memoryAndSpeed: "Memory & Speed",
  flashAttn: "Flash Attention (--diffusion-fa)",
  offloadCpu: "Offload to CPU (--offload-to-cpu)",
  vaeCpu: "VAE on CPU (--vae-on-cpu)",
  clipCpu: "Text Encoder on CPU (--clip-on-cpu)",
  saveOnly: "Save",
  saveAndRestart: "Save & Restart Engine",
  restarting: "Restarting...",

  mcpModalTitle: "Embedded Local MCP Server",
  mcpModalDesc: "Sngtoo hosts a built-in Streamable HTTP MCP server directly inside the app. It is only available while Sngtoo is open, and shuts down automatically when you close the window.",
  listening: "Listening",
  disabled: "Disabled",
  mcpServer: "MCP server",
  mcpStopped: "Stopped",
  mcpToggleHint: "Turn the built-in MCP server on or off",
  mcpConfigSnippet: "MCP Config Snippet",
  copyJson: "Copy JSON",
  copied: "Copied",
  exposedTools: "Exposed Tools",

  logsTitle: "sd-server.exe Logs",
  lines: "lines",
  copy: "Copy",
  noLogs: "No log output yet.",

  appUpdatesTitle: "App Updates",
  currentVersion: "Current version",
  checkForUpdates: "Check for Updates",
  checkingUpdates: "Checking...",
  upToDate: "You are on the latest version.",
  updateAvailable: "Update available",
  installAndRestart: "Download & Restart",
  downloadingUpdate: "Downloading update...",
  installingUpdate: "Installing & restarting...",
  updateCheckFailed: "Update check failed",
  updateLater: "Later",
  viewReleaseNotes: "View release notes",
};

const zhTW: TranslationDict = {
  modeCreate: "文生圖",
  modeImg2Img: "圖生圖",
  modeInpaint: "重繪",
  modeRefine: "精修",
  modeGallery: "圖庫",

  tabPrompt: "提示詞",
  tabDraft: "草稿控制",
  tabParams: "參數",
  tabEnhance: "增強",

  scanningModels: "正在掃描模型...",
  noModelsFound: "找不到模型",
  untitledDoc: "未命名.sngtoo",
  docNew: "新增檔案",
  docOpen: "開啟 .sngtoo...",
  docSave: "儲存",
  docSaveAs: "另存新檔...",
  docRecent: "最近開啟的檔案",
  docSaved: "已儲存 {name}",
  docOpened: "已開啟 {name}",
  docCreated: "已建立未命名工作檔",
  undoAction: "復原 (Ctrl+Z)",
  redoAction: "重做 (Ctrl+Y)",
  saveShortcutHint: "儲存 (Ctrl+S)",
  unsavedChanges: "有未儲存的變更",
  fileMenu: "檔案",
  editMenu: "編輯",
  undoMenu: "復原",
  redoMenu: "重做",
  documentTabs: "文件分頁",
  closeTab: "關閉分頁",
  reopenClosed: "重新開啟關閉的分頁",
  copyPath: "複製路徑",
  cut: "剪下",
  paste: "貼上",
  selectAll: "全選",
  toggleComment: "切換註解",
  copyImage: "複製圖片",
  imageCopied: "已複製圖片",
  layerEnable: "啟用圖層",
  layerDisable: "停用圖層",
  moveLayerUp: "上移圖層",
  moveLayerDown: "下移圖層",
  saving: "儲存中...",
  allChangesSaved: "所有變更皆已儲存",
  closeConfirmTitle: "要儲存變更嗎？",
  closeConfirmMessage: "關閉前要儲存對「{name}」的變更嗎？",
  closeConfirmSave: "儲存",
  closeConfirmDiscard: "不要儲存",
  closeConfirmCancel: "取消",
  closeWindowTitle: "要關閉應用程式嗎？",
  closeWindowMessage: "您有未儲存的變更，關閉應用程式將遺失這些變更。",
  closeWindowSaveAll: "全部儲存",
  components: "元件配置",
  llmTextEncoder: "LLM / 文字編碼器",
  vae: "VAE",
  optional: "（選填）",
  builtInAuto: "（內建 / 自動）",
  none: "（無）",
  rescanModels: "重新掃描模型",
  aiActive: "AI 控制中",
  engineReady: "CUDA",
  engineBooting: "啟動中",
  engineOffline: "離線",
  restartEngine: "重啟引擎",
  updateShort: "更新",
  unloadModel: "卸載",
  unloadingModel: "卸載中...",
  noModelLoaded: "未載入模型",
  modelUnloaded: "已卸載模型",
  openOutputs: "開啟輸出資料夾",
  engineLogs: "引擎日誌",
  settings: "設定",

  promptLabel: "正向提示詞",
  inpaintPromptLabel: "局部重繪提示詞",
  promptHelpTitle: "提示詞輸入說明",
  promptHelpComments: "支援行註解與區塊註解，算圖前會自動移除，不會存進 PNG",
  promptHelpToggleComment: "快速註解／取消註解目前行或選取行",
  promptHelpGenerate: "立即算圖，算圖中會自動加入佇列",
  promptHelpWeight: "括號權重調整，例：(eyes:1.2)、(blur:0.8)",
  promptHelpWeightShortcut: "將選取文字的權重增加或減少 0.05",
  promptPlaceholderAnima: "1girl, solo, anime illustration, soft lighting...",
  promptPlaceholderSdxl: "masterpiece, best quality, 1girl, solo...",
  promptPlaceholderInpaint: "描述要替換塗抹區域的內容...",
  negativePlaceholder: "負面提示詞...",
  promptLayersAdd: "新增圖層",
  promptLayersNewName: "新圖層",
  promptLayersCopySuffix: "複本",
  promptLayersDuplicate: "複製圖層",
  promptLayersDelete: "刪除圖層",
  promptLayersEmpty: "空白",
  promptLayersNamePlaceholder: "圖層名稱",
  promptLayersMergedPreview: "合併預覽",
  promptLayersJoinerComma: "逗號",
  promptLayersJoinerNewline: "換行",
  promptLayersPositiveDefault: "提示詞",
  promptLayersNegativeDefault: "負向提示詞",
  promptLayersDrag: "拖曳排序",
  inpaintStrength: "重繪強度",
  inpaintStrengthHint: "數值越高改動越大；0.55–0.75 可較自然地保留周圍光影與結構。",
  loras: "LoRA",
  clear: "清除",
  searchLoras: "搜尋 LoRA...",
  match: "符合模型",
  all: "全部",
  loraBrowser: "LoRA 瀏覽器",
  loraOpenBrowser: "瀏覽 LoRA 圖庫…",
  loraSearchPlaceholder: "搜尋名稱、資料夾或觸發詞…",
  loraLibrary: "收藏庫",
  loraFavorites: "收藏",
  loraRecent: "最近使用",
  loraBaseModel: "基底模型",
  loraBaseUnknown: "未知",
  loraFolder: "資料夾",
  loraFolderRoot: "(根目錄)",
  loraMatchCurrent: "符合目前模型",
  loraSortRecent: "最近使用",
  loraSortName: "名稱 A→Z",
  loraSortSize: "檔案大小",
  loraSortModified: "修改時間",
  loraGrid: "卡片",
  loraList: "清單",
  loraRescan: "重新掃描 LoRA 目錄",
  loraDetails: "詳情",
  loraCompatible: "相容",
  loraIncompatible: "不相容",
  loraMissing: "檔案遺失",
  loraMissingHint: "找不到檔案，可能已被移動或刪除。",
  loraTriggers: "觸發詞",
  loraNoTriggers: "無觸發詞中繼資料",
  loraAdd: "加入選取",
  loraRemove: "移除",
  loraSelected: "已選取",
  loraDone: "完成",
  loraEmpty: "沒有符合條件的 LoRA",
  loraLoading: "正在掃描 LoRA 目錄…",
  loraScanInfo: "索引更新於",
  loraShowLeft: "收合／展開篩選",
  loraShowRight: "收合／展開詳情",
  loraMissingInSelection: "檔案遺失",
  loraOpenCivitai: "在 Civitai 開啟",
  settingsCivitai: "Civitai",
  civitaiEnabledLabel: "從 Civitai 取得 LoRA 資訊與預覽圖",
  civitaiEnabledHint: "依檔案雜湊補上遠端預覽圖、模型資訊與連結。",
  img2img: "以圖生圖",
  active: "啟用中",
  chooseInitImage: "選擇參考底圖",
  strength: "重繪強度",

  aspectAndSize: "比例與解析度",
  swap: "對調",
  steps: "步數",
  cfg: "CFG",
  sampler: "採樣器",
  scheduler: "排程器",
  seedLabel: "種子碼（-1 為隨機）",
  randomSeed: "隨機生成",
  batch: "張數",
  livePreview: "即時預覽",
  viewLivePreview: "回到即時預覽",
  generatingBadge: "生成中",
  previewProj: "proj（快速）",
  previewTae: "TAESD（快速高畫質）",
  previewOff: "關閉",
  previewVae: "VAE（較慢）",
  taeSlot: "TAESD 預覽模型",
  taeMissingHint: "尚未選擇 TAESD — 請放入 models/vae_approx/ 或於模型組件指定。",
  clipSkip: "CLIP 跳層",

  hiresFix: "高解析修復",
  upscaler: "放大模型",
  scale: "倍率",
  denoise: "降噪強度",
  secondPassSteps: "二階段步數",
  outputApprox: "輸出約",
  faceFix: "臉部修復",
  handFix: "手部修復",
  optionalFacePrompt: "臉部專用提示詞",
  optionalHandPrompt: "手部專用提示詞",
  detailerAddLayer: "加入圖層",
  detailerPickLayers: "選取圖層",
  detailerCustomText: "自訂文字",
  detailerRemoveLayer: "移除",

  refineTitle: "目前圖片後製精修",
  refineDesc: "在不改變整體構圖的前提下，對目前選取的圖片執行臉部／手部細節修復或 ESRGAN 放大。",
  fixFacesYolo: "臉部修復",
  fixHandsYolo: "手部修復",
  standaloneUpscale: "獨立放大（ESRGAN / AnimeSharp）",
  keepResolution: "不放大",
  detailDenoise: "精修降噪強度",
  previewCrops: "預覽裁切範圍",
  detectingCrops: "偵測裁切範圍…",
  runRefinePass: "開始精修",
  refining: "精修處理中...",
  refiningFaces: "臉部修復中…",
  refiningHands: "手部修復中…",
  refiningFacesHands: "臉部與手部修復中…",
  stageSubmitting: "送出中",
  stagePreparing: "準備中",
  stageSampling: "生成中",
  stageVaeDecode: "VAE 解碼",
  stageVaeEncode: "VAE 編碼",
  stageEncoding: "編碼輸出",
  stageLoading: "載入模型中",
  stageQueued: "佇列中",
  stageCancelling: "取消中…",

  generate: "開始算圖",
  addToQueue: "加入佇列",
  queuedJobs: "排程佇列",
  clearQueue: "清空佇列",
  inpaintMasked: "重繪塗抹區域",
  cancel: "取消",
  readyTitle: "準備就緒",
  readySubtitle: "在上方挑選 Anima 或 IllustriousXL 模型，輸入提示詞後按 Ctrl+Enter 即可算圖。",
  working: "處理中",
  aiControlling: "AI 代理控制中",
  copyAiPrompt: "複製 AI 提示詞",
  showAiPrompt: "顯示 AI 提示詞",
  hideAiPrompt: "隱藏 AI 提示詞",

  openInNewTab: "在新分頁開啟",
  viewPrompt: "檢視提示詞",
  openedInNewTab: "已在新分頁開啟",
  applyModelMissing: "找不到原本的模型「{model}」，已改用目前模型",
  showInExplorer: "在檔案總管中顯示",
  enlargeImage: "放大檢視",
  clearPreview: "取消預覽",
  zoomFit: "符合視窗",
  dragToResize: "拖曳調整寬度，雙擊重設",
  delete: "刪除",

  galleryTitle: "圖庫",
  galleryStrip: "最近圖片",
  collapseFilmstrip: "收合底部圖片列",
  expandFilmstrip: "展開底部圖片列",
  filterGallery: "以提示詞或模型篩選...",
  openFolder: "開啟資料夾",
  noMetadata: "無中繼資料",

  loadInpaintTitle: "載入要局部重繪／擴圖的圖片",
  loadInpaintDesc: "可拖放檔案、按 Ctrl+V 貼上、點擊選取，或從下方圖庫點選「重繪」。",
  paintMask: "塗抹遮罩",
  erase: "橡皮擦",
  brush: "筆刷",
  clearMask: "清除遮罩",
  replace: "更換圖片",
  invertMask: "反轉遮罩",
  invertMaskHint: "保留塗抹區域、重繪其餘背景。",
  outpaintExpand: "擴展畫布",
  outpaintTitle: "外繪擴圖（Outpaint）",
  expandTop: "上",
  expandBottom: "下",
  expandLeft: "左",
  expandRight: "右",
  expandAll: "四邊",
  expandWide: "橫向加寬",
  expandTall: "縱向加高",
  resetExpand: "重設",
  maskFeather: "遮罩羽化",
  maskFeatherHint: "柔化遮罩邊緣，讓接縫過渡更自然。",
  outpaintAction: "執行擴圖／重繪",

  seamlessTiling: "無縫貼圖（Seamless）",
  seamlessOff: "關閉",
  seamlessBoth: "四方連續",
  seamlessX: "左右連續",
  seamlessY: "上下連續",
  seamlessHint: "啟用循環邊界填充（--circular），可直接生成無縫材質貼圖；切換模式會快速重載引擎。",
  vaeTilingLabel: "VAE 分塊解碼（省顯存）",
  vaeTilingHint: "高解析度算圖、Hires Fix 或大幅擴圖時可防止爆 VRAM。",
  vaeTilingSetting: "預設啟用 VAE 分塊（--vae-tiling）",
  embdDirLabel: "Textual Inversion 嵌入詞資料夾（--embd-dir，適用 SD1.5 / SDXL）",
  clipLSlot: "CLIP-L",
  clipGSlot: "CLIP-G",
  t5xxlSlot: "T5-XXL",

  draftSourceImage: "圖片草稿",
  draftSourceSketch: "塗鴉板",
  draftSourceOpenPose: "OpenPose 骨架",
  viewDraft: "草稿",
  viewSplit: "並排對比",
  viewResult: "成圖",
  previewControlMap: "預覽控制圖",
  controlMapLabel: "前處理控制圖",
  dropDraftTitle: "拖放或選擇草稿圖片",
  dropDraftDesc: "可拖曳檔案、點擊選取，或直接按 Ctrl+V 貼上剪貼簿圖片。",
  useLatestOutput: "載入最新成圖",
  matchSize: "套用比例尺寸",
  bgBlack: "底色：黑",
  bgWhite: "底色：白",
  importUnderlay: "匯入底圖",
  undo: "復原",
  poseStanding: "站姿",
  posePortrait: "半身",
  poseWaving: "揮手",
  poseSitting: "坐姿",
  poseDynamic: "動感",
  openPoseDragHint: "拖曳關節調整姿勢・按住 Shift 可移動整具骨架",
  addPerson: "新增人物",
  removePerson: "移除最後人物",
  resultWillAppearHere: "生成結果會顯示於此，方便與左側草稿並排對照。",
  img2imgInitToggle: "將草稿作為底圖重繪（Img2Img）",
  img2imgInitHint: "若只想純用 ControlNet，例如 OpenPose 骨架＋文生圖，可關閉此項。",
  controlNetTitle: "ControlNet 控制網路",
  controlNetModel: "ControlNet 模型",
  controlNetType: "控制類型（Union / ProMax）",
  controlNetPreprocessor: "前處理器",
  controlNetStrength: "控制強度",
  controlNetSourceCanvas: "使用左側草稿畫布",
  controlNetSourceSeparate: "獨立控制圖",
  controlNetUploadGuide: "上傳獨立控制圖",
  controlNetSdxlOnly: "ControlNet 目前需搭配 SDXL / IllustriousXL 模型（sdxl-controlnet）。",
  switchToSdxl: "切換至 SDXL",
  noControlNetsFound: "controlnet 資料夾內尚未找到 ControlNet 模型。",
  prepNone: "直接使用原圖",
  prepCanny: "Canny 邊緣線",
  prepInvertLineart: "反白線稿，適用白底鉛筆草稿",
  prepScribble: "二值塗鴉（Scribble）",
  prepDepth: "深度 (ONNX)",
  autoMaskSubject: "選取主體",
  autoMaskRunning: "分析中…",
  rmbgModelMissing: "尚未安裝 RMBG 模型，請至設定 → 路徑安裝。",
  depthModelMissing: "尚未安裝 Depth 模型，請至設定 → 路徑安裝。",
  depthProcessing: "正在產生深度圖，請稍候。",
  cannyLow: "低閾值",
  cannyHigh: "高閾值",
  refImagesTitle: "參考圖（Reference Images）",
  addRefImage: "新增參考圖",
  refImagesHint: "供 Anima Edit / Qwen Image Edit 等多圖參考模型使用。",
  generateFromDraft: "依草稿開始算圖",
  img2imgNeedInput: "請先載入草稿圖片、繪製塗鴉／骨架、啟用 ControlNet，或加入參考圖。",

  settingsTitle: "設定",
  settingsPreprocessors: "ONNX 前處理器",
  prepRmbg: "自動去背",
  prepDepthName: "深度圖",
  prepInstalled: "已安裝",
  prepDownload: "下載",
  prepOpenFolder: "開啟資料夾",
  settingsDetailerModels: "Detailer 模型",
  detailerManualDownload: "請自行下載並放到此資料夾",
  detailerNoModels:
    "尚未安裝模型，請到設定 → 路徑下載，或自行下載後放到 engine/detectors。",
  settingsTabGeneral: "一般",
  settingsTabPaths: "路徑",
  settingsTabEngine: "引擎",
  settingsTabMcp: "MCP",
  settingsTabAbout: "關於",
  settingsAppearance: "外觀",
  settingsOutput: "輸出",
  settingsPerformance: "效能",
  settingsAdvancedEngine: "進階",
  restartPromptTitle: "要重啟引擎嗎？",
  restartPromptDesc: "你變更了路徑、連接埠或引擎參數，需要重啟引擎才會生效。",
  restartLater: "稍後重啟",
  restartNow: "立即重啟",
  aboutTagline: "stable-diffusion.cpp 本機繪圖工作站",
  languageLabel: "介面語言",
  uiScaleLabel: "文字大小",
  modelDirsLabel: "模型資料夾 — 唯讀相容 ComfyUI 目錄結構",
  add: "新增",
  upscalerDirLabel: "放大模型資料夾",
  engineDirLabel: "引擎資料夾（sd-server.exe）",
  outputDirLabel: "輸出資料夾",
  filenameTemplateLabel: "存檔路徑與檔名格式",
  filenamePreview: "預覽",
  saveIntermediateImages: "保留中間圖",
  saveIntermediateImagesHint: "啟用臉部／手部修復時，額外保留修復前的原圖",
  settingsStartup: "啟動",
  restoreSessionOnLaunch: "開啟程式時還原上次的工作",
  restoringSession: "正在還原上次的工作...",
  enginePort: "引擎連接埠",
  mcpPort: "MCP 連接埠",
  enableMcp: "啟用 MCP",
  extraCliFlags: "額外啟動參數",
  memoryAndSpeed: "記憶體與加速",
  flashAttn: "Flash Attention（--diffusion-fa）",
  offloadCpu: "權重卸載至 CPU（--offload-to-cpu）",
  vaeCpu: "VAE 放於 CPU（--vae-on-cpu）",
  clipCpu: "文字編碼器放於 CPU（--clip-on-cpu）",
  saveOnly: "儲存",
  saveAndRestart: "儲存並重啟引擎",
  restarting: "重啟中...",

  mcpModalTitle: "內建本機 MCP 伺服器",
  mcpModalDesc: "Sngtoo 內建 Streamable HTTP MCP 伺服器，僅在開啟 Sngtoo 桌面程式時啟用，關閉視窗即自動停止。",
  listening: "監聽中",
  disabled: "已停用",
  mcpServer: "MCP 伺服器",
  mcpStopped: "已停止",
  mcpToggleHint: "開啟或關閉內建 MCP 伺服器",
  mcpConfigSnippet: "MCP 設定檔範例",
  copyJson: "複製 JSON",
  copied: "已複製",
  exposedTools: "提供的工具",

  logsTitle: "sd-server.exe 日誌",
  lines: "行",
  copy: "複製",
  noLogs: "目前尚無日誌輸出。",

  appUpdatesTitle: "軟體更新",
  currentVersion: "目前版本",
  checkForUpdates: "檢查更新",
  checkingUpdates: "檢查中...",
  upToDate: "目前已是最新版本。",
  updateAvailable: "發現新版本",
  installAndRestart: "下載並重啟更新",
  downloadingUpdate: "正在下載更新...",
  installingUpdate: "正在安裝並重新啟動...",
  updateCheckFailed: "檢查更新失敗",
  updateLater: "稍後再說",
  viewReleaseNotes: "查看更新內容",
};

const ja: TranslationDict = {
  modeCreate: "生成",
  modeImg2Img: "画像から",
  modeInpaint: "部分修正",
  modeRefine: "仕上げ",
  modeGallery: "ギャラリー",

  tabPrompt: "プロンプト",
  tabDraft: "下書き・制御",
  tabParams: "パラメータ",
  tabEnhance: "拡張",

  scanningModels: "モデルをスキャン中...",
  noModelsFound: "モデルが見つかりません",
  untitledDoc: "無題.sngtoo",
  docNew: "新規作成",
  docOpen: ".sngtoo を開く...",
  docSave: "保存",
  docSaveAs: "名前を付けて保存...",
  docRecent: "最近開いたファイル",
  docSaved: "{name} を保存しました",
  docOpened: "{name} を開きました",
  docCreated: "新規ワークスペースを作成しました",
  undoAction: "元に戻す (Ctrl+Z)",
  redoAction: "やり直す (Ctrl+Y)",
  saveShortcutHint: "保存 (Ctrl+S)",
  unsavedChanges: "未保存の変更があります",
  fileMenu: "ファイル",
  editMenu: "編集",
  undoMenu: "元に戻す",
  redoMenu: "やり直す",
  documentTabs: "ドキュメントタブ",
  closeTab: "タブを閉じる",
  reopenClosed: "閉じたタブを再度開く",
  copyPath: "パスをコピー",
  cut: "切り取り",
  paste: "貼り付け",
  selectAll: "すべて選択",
  toggleComment: "コメントを切り替え",
  copyImage: "画像をコピー",
  imageCopied: "画像をコピーしました",
  layerEnable: "レイヤーを有効化",
  layerDisable: "レイヤーを無効化",
  moveLayerUp: "レイヤーを上へ",
  moveLayerDown: "レイヤーを下へ",
  saving: "保存中...",
  allChangesSaved: "すべての変更を保存しました",
  closeConfirmTitle: "変更を保存しますか？",
  closeConfirmMessage: "閉じる前に「{name}」への変更を保存しますか？",
  closeConfirmSave: "保存",
  closeConfirmDiscard: "保存しない",
  closeConfirmCancel: "キャンセル",
  closeWindowTitle: "アプリを閉じますか？",
  closeWindowMessage: "保存されていない変更があります。アプリを閉じると破棄されます。",
  closeWindowSaveAll: "すべて保存",
  components: "コンポーネント",
  llmTextEncoder: "LLM / テキストエンコーダー",
  vae: "VAE",
  optional: "（任意）",
  builtInAuto: "（内蔵 / 自動）",
  none: "（なし）",
  rescanModels: "モデルを再スキャン",
  aiActive: "AI 実行中",
  engineReady: "CUDA",
  engineBooting: "起動中",
  engineOffline: "オフライン",
  restartEngine: "エンジン再起動",
  updateShort: "更新",
  unloadModel: "解除",
  unloadingModel: "解除中...",
  noModelLoaded: "モデル未読込",
  modelUnloaded: "モデルを解除しました",
  openOutputs: "出力フォルダを開く",
  engineLogs: "エンジンログ",
  settings: "設定",

  promptLabel: "プロンプト",
  inpaintPromptLabel: "インペイントプロンプト",
  promptHelpTitle: "プロンプト入力のヒント",
  promptHelpComments: "行・ブロックコメント対応。生成前に自動除去され PNG に残りません",
  promptHelpToggleComment: "現在行または選択行の // コメントを切り替え",
  promptHelpGenerate: "すぐに生成。生成中はキューに追加",
  promptHelpWeight: "重み付け構文：例 (eyes:1.2) / (blur:0.8)",
  promptHelpWeightShortcut: "選択したテキストの重みを 0.05 ずつ増減",
  promptPlaceholderAnima: "1girl, solo, anime illustration, soft lighting...",
  promptPlaceholderSdxl: "masterpiece, best quality, 1girl, solo...",
  promptPlaceholderInpaint: "マスク領域に描く内容を入力...",
  negativePlaceholder: "ネガティブプロンプト...",
  promptLayersAdd: "レイヤー追加",
  promptLayersNewName: "新しいレイヤー",
  promptLayersCopySuffix: "コピー",
  promptLayersDuplicate: "レイヤーを複製",
  promptLayersDelete: "レイヤーを削除",
  promptLayersEmpty: "空",
  promptLayersNamePlaceholder: "レイヤー名",
  promptLayersMergedPreview: "結合プレビュー",
  promptLayersJoinerComma: "カンマ",
  promptLayersJoinerNewline: "改行",
  promptLayersPositiveDefault: "プロンプト",
  promptLayersNegativeDefault: "ネガティブプロンプト",
  promptLayersDrag: "ドラッグで並び替え",
  inpaintStrength: "修正強度",
  inpaintStrengthHint: "高いほど自由に描き換えます。0.55–0.75 で周囲の光を保ちやすくなります。",
  loras: "LoRA",
  clear: "クリア",
  searchLoras: "LoRA を検索...",
  match: "一致のみ",
  all: "すべて",
  loraBrowser: "LoRA ブラウザー",
  loraOpenBrowser: "LoRA ライブラリを開く…",
  loraSearchPlaceholder: "名前・フォルダー・トリガーワードで検索…",
  loraLibrary: "ライブラリ",
  loraFavorites: "お気に入り",
  loraRecent: "最近使用",
  loraBaseModel: "ベースモデル",
  loraBaseUnknown: "不明",
  loraFolder: "フォルダー",
  loraFolderRoot: "(ルート)",
  loraMatchCurrent: "現在のモデルに一致",
  loraSortRecent: "最近使用順",
  loraSortName: "名前 A→Z",
  loraSortSize: "ファイルサイズ",
  loraSortModified: "更新日時",
  loraGrid: "グリッド",
  loraList: "リスト",
  loraRescan: "LoRA フォルダーを再スキャン",
  loraDetails: "詳細",
  loraCompatible: "互換",
  loraIncompatible: "非互換",
  loraMissing: "ファイルなし",
  loraMissingHint: "ファイルが見つかりません。移動または削除された可能性があります。",
  loraTriggers: "トリガーワード",
  loraNoTriggers: "トリガーワードのメタデータなし",
  loraAdd: "選択に追加",
  loraRemove: "削除",
  loraSelected: "選択中",
  loraDone: "完了",
  loraEmpty: "条件に合う LoRA がありません",
  loraLoading: "LoRA フォルダーをスキャン中…",
  loraScanInfo: "インデックス更新",
  loraShowLeft: "フィルターの表示切替",
  loraShowRight: "詳細の表示切替",
  loraMissingInSelection: "ファイルなし",
  loraOpenCivitai: "Civitai で開く",
  settingsCivitai: "Civitai",
  civitaiEnabledLabel: "Civitai から LoRA 情報とプレビューを取得",
  civitaiEnabledHint: "ファイルハッシュで遠隔プレビュー・モデル情報・リンクを補います。",
  img2img: "Img2Img",
  active: "有効",
  chooseInitImage: "元画像を選択",
  strength: "強度",

  aspectAndSize: "比率・解像度",
  swap: "入替",
  steps: "ステップ",
  cfg: "CFG",
  sampler: "サンプラー",
  scheduler: "スケジューラー",
  seedLabel: "シード（-1 = ランダム）",
  randomSeed: "ランダム",
  batch: "枚数",
  livePreview: "プレビュー",
  viewLivePreview: "ライブプレビューに戻る",
  generatingBadge: "生成中",
  previewProj: "proj (高速)",
  previewTae: "TAESD (高速・高画質)",
  previewOff: "オフ",
  previewVae: "VAE (低速)",
  taeSlot: "TAESD プレビュー",
  taeMissingHint: "TAESD 未選択 — models/vae_approx/ に配置するかモデル構成で選択してください。",
  clipSkip: "CLIP Skip",

  hiresFix: "高解像度修復 (Hires)",
  upscaler: "アップスケーラー",
  scale: "倍率",
  denoise: "ノイズ除去",
  secondPassSteps: "2パス目ステップ",
  outputApprox: "出力約",
  faceFix: "顔修復",
  handFix: "手修復",
  optionalFacePrompt: "顔用プロンプト",
  optionalHandPrompt: "手用プロンプト",
  detailerAddLayer: "レイヤーを追加",
  detailerPickLayers: "レイヤーを選択",
  detailerCustomText: "カスタムテキスト",
  detailerRemoveLayer: "削除",

  refineTitle: "表示中画像の仕上げ",
  refineDesc: "構図を保ったまま、顔・手の自動修復や ESRGAN アップスケーリングを実行します。",
  fixFacesYolo: "顔修復",
  fixHandsYolo: "手修復",
  standaloneUpscale: "単体アップスケール (ESRGAN / AnimeSharp)",
  keepResolution: "元の解像度を維持",
  detailDenoise: "修復ノイズ除去強度",
  previewCrops: "トリミング範囲をプレビュー",
  detectingCrops: "トリミング範囲を検出中…",
  runRefinePass: "仕上げを実行",
  refining: "処理中...",
  refiningFaces: "顔を修復中…",
  refiningHands: "手を修復中…",
  refiningFacesHands: "顔と手を修復中…",
  stageSubmitting: "送信中",
  stagePreparing: "準備中",
  stageSampling: "生成中",
  stageVaeDecode: "VAE デコード",
  stageVaeEncode: "VAE エンコード",
  stageEncoding: "エンコード",
  stageLoading: "モデル読み込み中",
  stageQueued: "キュー待ち",
  stageCancelling: "キャンセル中…",

  generate: "生成する",
  addToQueue: "キューに追加",
  queuedJobs: "待機キュー",
  clearQueue: "キューをクリア",
  inpaintMasked: "マスク領域を再生成",
  cancel: "キャンセル",
  readyTitle: "生成の準備ができました",
  readySubtitle: "上のモデル一覧から Anima または IllustriousXL を選び、Ctrl+Enter で生成できます。",
  working: "処理中",
  aiControlling: "AI エージェント制御中",
  copyAiPrompt: "AI プロンプトをコピー",
  showAiPrompt: "AI プロンプトを表示",
  hideAiPrompt: "AI プロンプトを隠す",

  openInNewTab: "新しいタブで開く",
  viewPrompt: "プロンプトを表示",
  openedInNewTab: "新しいタブで開きました",
  applyModelMissing: "元のモデル「{model}」が見つかりません。現在のモデルを使用します",
  showInExplorer: "エクスプローラーで表示",
  enlargeImage: "拡大表示",
  clearPreview: "プレビューを閉じる",
  zoomFit: "画面に合わせる",
  dragToResize: "ドラッグで幅を調整、ダブルクリックでリセット",
  delete: "削除",

  galleryTitle: "ギャラリー",
  galleryStrip: "最近の画像",
  collapseFilmstrip: "サムネイルバーを折りたたむ",
  expandFilmstrip: "サムネイルバーを展開",
  filterGallery: "プロンプトやモデル名で絞り込み...",
  openFolder: "フォルダを開く",
  noMetadata: "メタデータなし",

  loadInpaintTitle: "修正・拡張する画像を読み込み",
  loadInpaintDesc: "ドラッグ＆ドロップ、Ctrl+V 貼付、ファイル選択、またはギャラリーから「部分修正」を選択。",
  paintMask: "マスク描画",
  erase: "消しゴム",
  brush: "ブラシ",
  clearMask: "マスク消去",
  replace: "画像を変更",
  invertMask: "マスク反転",
  invertMaskHint: "塗った領域を残して周囲を再生成します。",
  outpaintExpand: "キャンバス拡張",
  outpaintTitle: "アウトペイント拡張",
  expandTop: "上",
  expandBottom: "下",
  expandLeft: "左",
  expandRight: "右",
  expandAll: "全方向",
  expandWide: "横拡張",
  expandTall: "縦拡張",
  resetExpand: "リセット",
  maskFeather: "ぼかし",
  maskFeatherHint: "マスク境界をぼかして自然になじませます。",
  outpaintAction: "拡張・部分修正を実行",

  seamlessTiling: "シームレステクスチャ",
  seamlessOff: "オフ",
  seamlessBoth: "XY 連続",
  seamlessX: "X 軸のみ",
  seamlessY: "Y 軸のみ",
  seamlessHint: "循環パディング (--circular) を有効化し、継ぎ目のないテクスチャを生成します。",
  vaeTilingLabel: "VAE タイリング (省 VRAM)",
  vaeTilingHint: "高解像度やアウトペイント時の VRAM 不足を防ぎます。",
  vaeTilingSetting: "VAE タイリングを既定で有効 (--vae-tiling)",
  embdDirLabel: "Textual Inversion フォルダ (--embd-dir, SD1.5 / SDXL)",
  clipLSlot: "CLIP-L",
  clipGSlot: "CLIP-G",
  t5xxlSlot: "T5-XXL",

  draftSourceImage: "画像下書き",
  draftSourceSketch: "スケッチ",
  draftSourceOpenPose: "OpenPose 2D",
  viewDraft: "下書き",
  viewSplit: "並べて比較",
  viewResult: "生成結果",
  previewControlMap: "制御マップ",
  controlMapLabel: "前処理済み制御マップ",
  dropDraftTitle: "下書き画像をドロップまたは選択",
  dropDraftDesc: "ドラッグ＆ドロップ、ファイル選択、または Ctrl+V で貼り付けできます。",
  useLatestOutput: "最新の生成画像を使用",
  matchSize: "比率を合わせる",
  bgBlack: "背景：黒",
  bgWhite: "背景：白",
  importUnderlay: "下敷き読込",
  undo: "元に戻す",
  poseStanding: "立ち姿",
  posePortrait: "バストアップ",
  poseWaving: "手を振る",
  poseSitting: "座り姿",
  poseDynamic: "アクション",
  openPoseDragHint: "関節をドラッグ・Shift+ドラッグで全身移動",
  addPerson: "人物追加",
  removePerson: "人物削除",
  resultWillAppearHere: "生成結果がここに表示され、下書きと並べて確認できます。",
  img2imgInitToggle: "下書きを元画像として使用 (Img2Img)",
  img2imgInitHint: "OpenPose 骨格＋Text2Img など ControlNet のみを使う場合はオフにしてください。",
  controlNetTitle: "ControlNet",
  controlNetModel: "ControlNet モデル",
  controlNetType: "制御タイプ (Union / ProMax)",
  controlNetPreprocessor: "前処理",
  controlNetStrength: "制御強度",
  controlNetSourceCanvas: "下書きキャンバスを使用",
  controlNetSourceSeparate: "別の制御画像",
  controlNetUploadGuide: "制御画像をアップロード",
  controlNetSdxlOnly: "ControlNet は現在 SDXL / IllustriousXL モデル専用です。",
  switchToSdxl: "SDXL に切替",
  noControlNetsFound: "controlnet フォルダにモデルが見つかりません。",
  prepNone: "そのまま使用",
  prepCanny: "Canny エッジ抽出",
  prepInvertLineart: "線画反転、白背景スケッチ向け",
  prepScribble: "二値化スクリブル",
  prepDepth: "深度 (ONNX)",
  autoMaskSubject: "被写体を選択",
  autoMaskRunning: "解析中…",
  rmbgModelMissing: "RMBG モデルが未インストールです。設定 → パスから追加してください。",
  depthModelMissing: "Depth モデルが未インストールです。設定 → パスから追加してください。",
  depthProcessing: "深度マップを生成中です。しばらくお待ちください。",
  cannyLow: "下限",
  cannyHigh: "上限",
  refImagesTitle: "参照画像 (Ref Images)",
  addRefImage: "参照追加",
  refImagesHint: "Anima Edit / Qwen Image Edit などの参照画像付きモデル用です。",
  generateFromDraft: "下書きから生成",
  img2imgNeedInput: "下書き画像、スケッチ／ポーズ、ControlNet、または参照画像を用意してください。",

  settingsTitle: "設定",
  settingsPreprocessors: "ONNX 前処理",
  prepRmbg: "自動背景除去",
  prepDepthName: "深度マップ",
  prepInstalled: "インストール済み",
  prepDownload: "ダウンロード",
  prepOpenFolder: "フォルダーを開く",
  settingsDetailerModels: "ディテーラーモデル",
  detailerManualDownload: "手動でダウンロードしてこのフォルダーに置いてください",
  detailerNoModels:
    "モデルが未インストールです。設定 → パスからダウンロードするか、engine/detectors に置いてください。",
  settingsTabGeneral: "一般",
  settingsTabPaths: "パス",
  settingsTabEngine: "エンジン",
  settingsTabMcp: "MCP",
  settingsTabAbout: "情報",
  settingsAppearance: "外観",
  settingsOutput: "出力",
  settingsPerformance: "パフォーマンス",
  settingsAdvancedEngine: "詳細",
  restartPromptTitle: "エンジンを再起動しますか？",
  restartPromptDesc: "パス・ポート・エンジン設定を変更しました。反映するにはエンジンの再起動が必要です。",
  restartLater: "後で再起動",
  restartNow: "今すぐ再起動",
  aboutTagline: "stable-diffusion.cpp ローカル描画スタジオ",
  languageLabel: "表示言語",
  uiScaleLabel: "文字サイズ",
  modelDirsLabel: "モデルフォルダ — ComfyUI 構成を読み取り専用で参照",
  add: "追加",
  upscalerDirLabel: "アップスケーラーフォルダ",
  engineDirLabel: "エンジンフォルダ（sd-server.exe）",
  outputDirLabel: "出力フォルダ",
  filenameTemplateLabel: "保存パス・ファイル名テンプレート",
  filenamePreview: "プレビュー",
  saveIntermediateImages: "中間画像を保存",
  saveIntermediateImagesHint: "顔・手修復の実行前画像も合わせて保存する",
  settingsStartup: "起動",
  restoreSessionOnLaunch: "起動時に前回の作業を復元",
  restoringSession: "前回の作業を復元しています...",
  enginePort: "エンジンポート",
  mcpPort: "MCP ポート",
  enableMcp: "MCP を有効化",
  extraCliFlags: "追加起動オプション",
  memoryAndSpeed: "メモリ・高速化",
  flashAttn: "Flash Attention (--diffusion-fa)",
  offloadCpu: "CPU オフロード (--offload-to-cpu)",
  vaeCpu: "VAE を CPU で実行 (--vae-on-cpu)",
  clipCpu: "テキストエンコーダーを CPU へ (--clip-on-cpu)",
  saveOnly: "保存",
  saveAndRestart: "保存してエンジン再起動",
  restarting: "再起動中...",

  mcpModalTitle: "内蔵ローカル MCP サーバー",
  mcpModalDesc: "Sngtoo アプリ本体に Streamable HTTP MCP サーバーを内蔵しています。アプリ起動中のみ有効で、終了と同時に停止します。",
  listening: "待機中",
  disabled: "無効",
  mcpServer: "MCP サーバー",
  mcpStopped: "停止中",
  mcpToggleHint: "内蔵 MCP サーバーのオン/オフ",
  mcpConfigSnippet: "MCP 設定スニペット",
  copyJson: "JSON をコピー",
  copied: "コピー済",
  exposedTools: "公開ツール",

  logsTitle: "sd-server.exe ログ",
  lines: "行",
  copy: "コピー",
  noLogs: "ログはまだありません。",

  appUpdatesTitle: "アップデート",
  currentVersion: "現在のバージョン",
  checkForUpdates: "更新を確認",
  checkingUpdates: "確認中...",
  upToDate: "最新バージョンです。",
  updateAvailable: "新しいバージョンがあります",
  installAndRestart: "ダウンロードして再起動",
  downloadingUpdate: "アップデートをダウンロード中...",
  installingUpdate: "インストールして再起動中...",
  updateCheckFailed: "更新の確認に失敗しました",
  updateLater: "後で",
  viewReleaseNotes: "リリースノートを見る",
};

const DICTS: Record<LanguageCode, TranslationDict> = {
  en,
  "zh-TW": zhTW,
  ja,
};

export function normalizeLang(code?: string): LanguageCode {
  if (code === "zh-TW" || code === "ja" || code === "en") return code;
  return "en";
}

export function getDict(code?: string): TranslationDict {
  return DICTS[normalizeLang(code)];
}

export function previewFilenameTemplate(tpl: string): string {
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");

  const raw = (tpl || "{date}/{seq:5d}_{seed}").trim();
  const base = raw
    .replaceAll("{date}", `${y}-${m}-${d}`)
    .replaceAll("{time}", `${hh}${mm}${ss}`)
    .replaceAll("{year}", y)
    .replaceAll("{month}", m)
    .replaceAll("{day}", d)
    .replaceAll("{seed}", "17473910")
    .replaceAll("{model}", "novaKemonoAM_v1029B")
    .replaceAll("{suffix}", "face");
  // Mirror the backend: {seq...} tokens are only expanded in the filename
  // segment; directory segments keep them as literal (sanitized) text.
  // Token parsing also matches the backend (any {seq...} up to `}`).
  const seqWidth = (token: string): number => {
    // Backend: strip_prefix("seq:") -> trim trailing 'd's -> parse::<usize>
    // (failure -> 5) -> clamp(1, 10).
    const inner = token.slice(1, -1);
    if (!inner.startsWith("seq:")) return 5;
    const spec = inner.slice(4).replace(/d+$/, "");
    if (!/^\d+$/.test(spec)) return 5;
    const n = BigInt(spec);
    if (n > 18446744073709551615n) return 5;
    return n < 1n ? 1 : n > 10n ? 10 : Number(n);
  };
  const sanitizeSeg = (s: string): string =>
    s.replace(/[<>:\"|?*\0\r\n]/g, "_").trim().replace(/^\.+|\.+$/g, "");
  let segments = base
    .split(/[\\/]/)
    .map(sanitizeSeg)
    .filter((s) => s.length > 0 && s !== "." && s !== "..");
  if (segments.length === 0) {
    // Backend falls back to the default template for empty results.
    segments = [`${y}-${m}-${d}`, "{seq:5d}_17473910"];
  }
  // Backend restores the {seq:Nd} colon on the filename segment only.
  const lastIdx = segments.length - 1;
  segments[lastIdx] = segments[lastIdx].replaceAll("{seq_", "{seq:");
  const rendered = segments.map((seg, i) => {
    const isFile = i === segments.length - 1;
    if (!isFile) return seg;
    return sanitizeSeg(
      seg.replace(/\{seq[^}]*\}/g, (token) =>
        "1".padStart(seqWidth(token), "0"),
      ),
    );
  });
  return `${rendered.join("/")}.png`;
}
