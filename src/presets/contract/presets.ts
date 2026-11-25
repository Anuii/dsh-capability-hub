export type PresetCategory = "prompts" | "skills" | "mcp";

export type PresetEnabled = Record<PresetCategory, string[]>;

export interface PresetPrompt {
  enabled: boolean;
  content: string;
}

export interface StoredPreset {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  enabled: PresetEnabled;
  /** version 2 起保存全局提示词；旧预设缺省时保持只恢复启停。 */
  prompt?: PresetPrompt;
}

export interface PresetsFile {
  version: 2;
  presets: StoredPreset[];
}

export interface PresetItem {
  id: string;
  label: string;
  enabled: boolean;
}

export type PresetItems = Record<PresetCategory, PresetItem[]>;

export interface PresetCategoryCount {
  enabled: number;
  total: number;
  missing: number;
}

export interface PresetView {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  counts: Record<PresetCategory, PresetCategoryCount>;
  currentMatch: boolean;
  promptContentDiffers: boolean;
  promptManaged: boolean;
}

export interface PresetPromptContentResult {
  prompt: PresetPrompt;
  managed: boolean;
}

export interface PresetsListResult {
  presets: PresetView[];
  warnings: string[];
}

export interface PresetResult {
  preset: PresetView;
}

export interface PresetItemFailure {
  id: string;
  label: string;
  message: string;
}

export interface PresetFailure extends PresetItemFailure {
  category: PresetCategory;
}

export interface PresetApplyResult extends PresetResult {
  failures: PresetFailure[];
}

export interface PresetCategoryAdapter {
  list(): Promise<PresetItem[]>;
  apply(enabledIds: readonly string[]): Promise<PresetItemFailure[]>;
}

export type PresetAdapters = Record<PresetCategory, PresetCategoryAdapter>;

export interface PresetPromptContentAdapter {
  capture(): Promise<PresetPrompt>;
  apply(prompt: PresetPrompt): Promise<PresetItemFailure[]>;
}
