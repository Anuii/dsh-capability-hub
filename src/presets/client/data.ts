import { api } from "../../platform/client/api.ts";
import type {
  PresetApplyResult,
  PresetPrompt,
  PresetPromptContentResult,
  PresetResult,
  PresetsListResult,
} from "../contract/presets.ts";

export const presetsApi = {
  async list(): Promise<PresetsListResult> {
    const result = await api.get<Partial<PresetsListResult>>("presets/list");
    return {
      presets: Array.isArray(result.presets) ? result.presets : [],
      warnings: Array.isArray(result.warnings) ? result.warnings.filter((item) => typeof item === "string") : [],
    };
  },
  create(name: string): Promise<PresetResult> {
    return api.post<PresetResult>("presets/create", { name });
  },
  overwrite(id: string): Promise<PresetResult> {
    return api.post<PresetResult>("presets/overwrite", { id });
  },
  rename(id: string, name: string): Promise<PresetResult> {
    return api.post<PresetResult>("presets/rename", { id, name });
  },
  remove(id: string): Promise<Record<string, never>> {
    return api.post<Record<string, never>>("presets/delete", { id });
  },
  apply(id: string): Promise<PresetApplyResult> {
    return api.post<PresetApplyResult>("presets/apply", { id });
  },
  promptContent(id: string): Promise<PresetPromptContentResult> {
    return api.get<PresetPromptContentResult>("presets/prompt-content", { id });
  },
  savePromptContent(id: string, prompt: PresetPrompt): Promise<PresetResult> {
    return api.post<PresetResult>("presets/prompt-content", { id, ...prompt });
  },
};
