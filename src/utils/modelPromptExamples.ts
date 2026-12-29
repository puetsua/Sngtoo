import type { ModelFamilyGroup } from "../types";

export interface ModelPromptExample {
  prompt: string;
  negativePrompt: string;
}

export const MODEL_PROMPT_EXAMPLES: Record<ModelFamilyGroup, ModelPromptExample> = {
  anima: {
    prompt: "1girl, solo, silver hair, blue eyes, white sundress, standing in a sunlit flower field, gentle breeze, warm afternoon sunlight, anime illustration, painterly shading, detailed background",
    negativePrompt: "worst quality, low quality, lowres, bad anatomy, bad hands, blurry",
  },
  sdxl: {
    prompt: "masterpiece, best quality, very aesthetic, absurdres, 1girl, solo, long dark hair, academy uniform, sitting by a classroom window, golden afternoon sunlight, depth of field",
    negativePrompt: "lowres, bad anatomy, bad hands, worst quality, low quality, blurry, jpeg artifacts",
  },
  flux: {
    prompt: "A candid 35mm photograph of a cozy Japanese coffee shop on a rainy evening, warm tungsten light glowing through fogged glass windows, wet cobblestones reflecting neon signs, shallow depth of field, natural film grain.",
    negativePrompt: "",
  },
  qwen: {
    prompt: 'A warm editorial illustration of a wooden bakery storefront at sunrise, freshly baked croissants displayed in the window, a hand-painted sign reading "MORNING BREAD" above the door, soft golden morning light.',
    negativePrompt: "",
  },
  chroma: {
    prompt: "A painterly fantasy landscape of a quiet mountain village perched above a misty valley at dusk, glowing lantern-lit cottages along stone paths, layered pine forests, dramatic twilight clouds in soft violet and amber tones.",
    negativePrompt: "low quality, blurry, distorted anatomy, oversaturated, watermark, text",
  },
  zimage: {
    prompt: "A high-detail studio portrait of an artisan ceramicist shaping a clay vase on a spinning wheel, sunlit workshop with shelves of glazed pottery in the background, crisp textures, natural lighting, shot on an 85mm lens.",
    negativePrompt: "",
  },
  sd3: {
    prompt: "A cinematic photograph of a misty pine forest at dawn, shafts of golden sunlight breaking through tall trees onto a moss-covered wooden bridge over a calm stream, rich natural colors.",
    negativePrompt: "blurry, low quality, distorted, watermark, text",
  },
  sd1: {
    prompt: "masterpiece, best quality, 1girl, solo, portrait, soft studio lighting, detailed eyes, shallow depth of field",
    negativePrompt: "lowres, bad anatomy, bad hands, worst quality, low quality, blurry",
  },
  other: {
    prompt: "A detailed illustration of a sunlit coastal town overlooking a calm turquoise bay, terracotta rooftops, warm afternoon light, clear sky.",
    negativePrompt: "",
  },
};

export function getModelPromptExample(family?: ModelFamilyGroup): ModelPromptExample {
  return MODEL_PROMPT_EXAMPLES[family ?? "sdxl"] ?? MODEL_PROMPT_EXAMPLES.other;
}
