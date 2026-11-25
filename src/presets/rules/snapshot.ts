import type {
  PresetCategory,
  PresetEnabled,
  PresetItem,
  PresetItems,
  PresetPrompt,
  PresetView,
  StoredPreset,
} from "../contract/presets.ts";

export const PRESET_CATEGORIES: readonly PresetCategory[] = ["prompts", "skills", "mcp"];

export function normalizeIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

export function captureEnabled(items: PresetItems): PresetEnabled {
  return {
    prompts: enabledIds(items.prompts),
    skills: enabledIds(items.skills),
    mcp: enabledIds(items.mcp),
  };
}

export function presetView(preset: StoredPreset, items: PresetItems, currentPrompt?: PresetPrompt): PresetView {
  const prompt = currentPrompt ?? { enabled: false, content: "" };
  return {
    id: preset.id,
    name: preset.name,
    createdAt: preset.createdAt,
    updatedAt: preset.updatedAt,
    counts: {
      prompts:
        preset.prompt === undefined
          ? categoryCount(preset.enabled.prompts, items.prompts)
          : promptCount(preset.prompt, items.prompts),
      skills: categoryCount(preset.enabled.skills, items.skills),
      mcp: categoryCount(preset.enabled.mcp, items.mcp),
    },
    currentMatch: PRESET_CATEGORIES.every((category) => {
      if (category === "prompts" && preset.prompt !== undefined) {
        return preset.prompt.enabled === prompt.enabled && preset.prompt.content === prompt.content;
      }
      return categoryMatches(preset.enabled[category], items[category]);
    }),
    promptContentDiffers: preset.prompt !== undefined && preset.prompt.content !== prompt.content,
    promptManaged: preset.prompt !== undefined,
  };
}

function enabledIds(items: PresetItem[]): string[] {
  return normalizeIds(items.filter((item) => item.enabled).map((item) => item.id));
}

function categoryCount(recorded: string[], current: PresetItem[]): { enabled: number; total: number; missing: number } {
  const existing = new Set(current.map((item) => item.id));
  const enabled = normalizeIds(recorded);
  return {
    enabled: enabled.length,
    total: current.length,
    missing: enabled.filter((id) => !existing.has(id)).length,
  };
}

function promptCount(
  recorded: PresetPrompt,
  current: PresetItem[],
): { enabled: number; total: number; missing: number } {
  return {
    enabled: recorded.enabled ? 1 : 0,
    total: current.length,
    missing: recorded.enabled && current.length === 0 ? 1 : 0,
  };
}

function categoryMatches(recorded: string[], current: PresetItem[]): boolean {
  const enabled = new Set(recorded);
  return current.every((item) => item.enabled === enabled.has(item.id));
}
