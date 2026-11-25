import { fieldErrorsOf } from "../../platform/client/api.ts";
import { errorText } from "../../shared/error-text.ts";
import { createStore, type Store } from "../../kit/store.ts";
import type { PresetPrompt, PresetPromptContentResult, PresetView } from "../contract/presets.ts";
import type { PresetActionResult } from "./presets-store.ts";

export interface PromptEditorAdapter {
  promptContent(id: string): Promise<PresetPromptContentResult>;
  savePromptContent(id: string, prompt: PresetPrompt): Promise<unknown>;
}

export interface PromptEditorState {
  open: boolean;
  presetId?: string;
  presetName?: string;
  managed: boolean;
  original?: PresetPrompt;
  draft?: PresetPrompt;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error?: string;
}

export class PromptEditorStore {
  readonly state: Store<PromptEditorState>;
  private readonly adapter: PromptEditorAdapter;
  private readonly onSaved: () => Promise<void>;
  private seq = 0;

  constructor(adapter: PromptEditorAdapter, onSaved: () => Promise<void>) {
    this.adapter = adapter;
    this.onSaved = onSaved;
    this.state = createStore<PromptEditorState>({
      open: false,
      managed: false,
      loading: false,
      saving: false,
      dirty: false,
    });
  }

  async open(preset: PresetView): Promise<void> {
    const seq = ++this.seq;
    this.state.set({
      open: true,
      presetId: preset.id,
      presetName: preset.name,
      managed: false,
      loading: true,
      saving: false,
      dirty: false,
    });
    try {
      const result = await this.adapter.promptContent(preset.id);
      if (seq !== this.seq) return;
      this.state.patch({
        original: result.prompt,
        draft: { ...result.prompt },
        managed: result.managed,
        loading: false,
      });
    } catch (error) {
      if (seq === this.seq) this.state.patch({ loading: false, error: errorText(error) });
    }
  }

  close(): void {
    this.seq += 1;
    this.state.patch({ open: false });
  }

  setContent(content: string): void {
    this.patchDraft({ content });
  }

  setEnabled(enabled: boolean): void {
    this.patchDraft({ enabled });
  }

  revert(): void {
    const original = this.state.get().original;
    if (original !== undefined) this.state.patch({ draft: { ...original }, dirty: false, error: undefined });
  }

  async save(): Promise<PresetActionResult> {
    const { presetId, draft } = this.state.get();
    if (presetId === undefined || draft === undefined)
      return { ok: false, message: "没有可保存的提示词。", fieldErrors: [] };
    this.state.patch({ saving: true, error: undefined });
    try {
      await this.adapter.savePromptContent(presetId, draft);
      this.state.patch({ original: { ...draft }, managed: true, saving: false, dirty: false });
      await this.onSaved();
      return { ok: true, message: "已保存", fieldErrors: [] };
    } catch (error) {
      const message = errorText(error);
      this.state.patch({ saving: false, error: message });
      return { ok: false, message, fieldErrors: fieldErrorsOf(error) };
    }
  }

  private patchDraft(patch: Partial<PresetPrompt>): void {
    const { draft, original } = this.state.get();
    if (draft === undefined) return;
    const next = { ...draft, ...patch };
    const dirty = original === undefined || next.enabled !== original.enabled || next.content !== original.content;
    this.state.patch({ draft: next, dirty });
  }
}
