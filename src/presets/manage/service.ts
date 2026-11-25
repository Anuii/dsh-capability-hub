import { conflict, notFound } from "../../shared/errors.ts";
import { errorText } from "../../shared/error-text.ts";
import type {
  PresetAdapters,
  PresetApplyResult,
  PresetCategory,
  PresetFailure,
  PresetItemFailure,
  PresetItems,
  PresetPrompt,
  PresetPromptContentAdapter,
  PresetPromptContentResult,
  PresetResult,
  PresetsListResult,
  StoredPreset,
} from "../contract/presets.ts";
import { captureEnabled, PRESET_CATEGORIES, presetView } from "../rules/snapshot.ts";
import type { PresetsStore } from "./store.ts";

export interface PresetsServiceOptions {
  adapters: PresetAdapters;
  promptContent: PresetPromptContentAdapter;
  store: PresetsStore;
  now?: () => Date;
  id?: () => string;
}

export class PresetsService {
  readonly store: PresetsStore;
  private readonly adapters: PresetAdapters;
  private readonly promptAdapter: PresetPromptContentAdapter;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: PresetsServiceOptions) {
    this.store = opts.store;
    this.adapters = opts.adapters;
    this.promptAdapter = opts.promptContent;
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.id ?? (() => crypto.randomUUID());
  }

  async list(): Promise<PresetsListResult> {
    const { items, prompt } = await this.capture();
    return {
      presets: this.store.get().presets.map((preset) => presetView(preset, items, prompt)),
      warnings: this.store.warnings,
    };
  }

  create(name: string): Promise<PresetResult> {
    return this.exclusive(async () => {
      const { items, prompt } = await this.capture();
      const timestamp = this.now().toISOString();
      const preset: StoredPreset = {
        id: this.newId(),
        name,
        createdAt: timestamp,
        updatedAt: timestamp,
        enabled: captureEnabled(items),
        prompt,
      };
      await this.store.save((draft) => {
        assertUnique(draft.presets, name);
        draft.presets.push(preset);
      });
      return { preset: presetView(preset, items, prompt) };
    });
  }

  overwrite(id: string): Promise<PresetResult> {
    return this.exclusive(async () => {
      const { items, prompt } = await this.capture();
      const enabled = captureEnabled(items);
      await this.store.save((draft) => {
        const preset = requiredPreset(draft.presets, id);
        preset.enabled = enabled;
        preset.prompt = prompt;
        preset.updatedAt = this.now().toISOString();
      });
      return this.one(id);
    });
  }

  rename(id: string, name: string): Promise<PresetResult> {
    return this.exclusive(async () => {
      await this.store.save((draft) => {
        assertUnique(draft.presets, name, id);
        const preset = requiredPreset(draft.presets, id);
        preset.name = name;
        preset.updatedAt = this.now().toISOString();
      });
      return this.one(id);
    });
  }

  remove(id: string): Promise<Record<string, never>> {
    return this.exclusive(async () => {
      await this.store.save((draft) => {
        const index = draft.presets.findIndex((item) => item.id === id);
        if (index < 0) throw notFound("找不到这个预设。");
        draft.presets.splice(index, 1);
      });
      return {};
    });
  }

  async getPromptContent(id: string): Promise<PresetPromptContentResult> {
    const preset = requiredPreset(this.store.get().presets, id);
    if (preset.prompt !== undefined) return { prompt: preset.prompt, managed: true };
    return { prompt: await this.promptAdapter.capture(), managed: false };
  }

  savePromptContent(id: string, prompt: PresetPrompt): Promise<PresetResult> {
    return this.exclusive(async () => {
      await this.store.save((draft) => {
        const preset = requiredPreset(draft.presets, id);
        preset.prompt = prompt;
        preset.updatedAt = this.now().toISOString();
      });
      return this.one(id);
    });
  }

  apply(id: string): Promise<PresetApplyResult> {
    return this.exclusive(async () => {
      const preset = requiredPreset(this.store.get().presets, id);
      const categories = PRESET_CATEGORIES.filter((category) => category !== "prompts" || preset.prompt === undefined);
      const jobs = categories.map((category) => this.applyCategory(category, preset));
      if (preset.prompt !== undefined) jobs.push(this.applyPrompt(preset.prompt));
      const results = await Promise.all(jobs);
      return { ...(await this.one(id)), failures: results.flat() };
    });
  }

  private async capture(): Promise<{ items: PresetItems; prompt: PresetPrompt }> {
    const [items, prompt] = await Promise.all([this.currentItems(), this.promptAdapter.capture()]);
    return { items, prompt };
  }

  private async currentItems(): Promise<PresetItems> {
    const [prompts, skills, mcp] = await Promise.all([
      this.adapters.prompts.list(),
      this.adapters.skills.list(),
      this.adapters.mcp.list(),
    ]);
    return { prompts, skills, mcp };
  }

  private async one(id: string): Promise<PresetResult> {
    const preset = requiredPreset(this.store.get().presets, id);
    const { items, prompt } = await this.capture();
    return { preset: presetView(preset, items, prompt) };
  }

  private async applyCategory(category: PresetCategory, preset: StoredPreset): Promise<PresetFailure[]> {
    try {
      const failures: PresetItemFailure[] = await this.adapters[category].apply(preset.enabled[category]);
      return failures.map((failure) => ({ category, ...failure }));
    } catch (error) {
      return [{ category, id: "", label: categoryLabel(category), message: errorText(error) }];
    }
  }

  private async applyPrompt(prompt: PresetPrompt): Promise<PresetFailure[]> {
    try {
      const failures = await this.promptAdapter.apply(prompt);
      return failures.map((failure) => ({ category: "prompts", ...failure }));
    } catch (error) {
      return [{ category: "prompts", id: "", label: "全局提示词", message: errorText(error) }];
    }
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

export function assertUnique(presets: StoredPreset[], name: string, exceptId?: string): void {
  const folded = name.toLocaleLowerCase();
  if (presets.some((preset) => preset.id !== exceptId && preset.name.toLocaleLowerCase() === folded)) {
    throw conflict("预设名称「" + name + "」已经存在。");
  }
}

function requiredPreset(presets: StoredPreset[], id: string): StoredPreset {
  const preset = presets.find((item) => item.id === id);
  if (preset === undefined) throw notFound("找不到这个预设。");
  return preset;
}

function categoryLabel(category: PresetCategory): string {
  return category === "prompts" ? "全局提示词" : category === "skills" ? "用户级技能" : "MCP";
}
