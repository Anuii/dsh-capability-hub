import { fieldErrorsOf } from "../../platform/client/api.ts";
import type { FieldError } from "../../platform/contract/host.ts";
import { errorText } from "../../shared/error-text.ts";
import { createStore, type Store } from "../../kit/store.ts";
import type { PresetApplyResult, PresetFailure, PresetResult, PresetView } from "../contract/presets.ts";
import { t } from "./strings.ts";

export interface PresetsAdapter {
  list(): Promise<{ presets: PresetView[]; warnings: string[] }>;
  create(name: string): Promise<PresetResult>;
  overwrite(id: string): Promise<PresetResult>;
  rename(id: string, name: string): Promise<PresetResult>;
  remove(id: string): Promise<unknown>;
  apply(id: string): Promise<PresetApplyResult>;
}

export interface PresetNotice {
  seq: number;
  text: string;
  tone?: "success";
}

export interface PresetsState {
  presets?: PresetView[];
  warnings: string[];
  loading: boolean;
  error?: string;
  busy: ReadonlySet<string>;
  failures: PresetFailure[];
  notice?: PresetNotice;
}

export interface PresetActionResult {
  ok: boolean;
  message: string;
  fieldErrors: readonly FieldError[];
}

export class PresetsClientStore {
  readonly state: Store<PresetsState>;
  private readonly adapter: PresetsAdapter;
  private loadSeq = 0;
  private noticeSeq = 0;

  constructor(adapter: PresetsAdapter) {
    this.adapter = adapter;
    this.state = createStore<PresetsState>({ warnings: [], loading: false, busy: new Set(), failures: [] });
  }

  async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.state.patch({ loading: true, error: undefined });
    try {
      const result = await this.adapter.list();
      if (seq !== this.loadSeq) return;
      this.state.patch({ presets: result.presets, warnings: result.warnings, loading: false });
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.state.patch({ loading: false, error: errorText(error) });
    }
  }

  create(name: string): Promise<PresetActionResult> {
    return this.execute("create", () => this.adapter.create(name), t("presets.notice.created", { name }));
  }

  overwrite(id: string, name: string): Promise<PresetActionResult> {
    return this.execute(id, () => this.adapter.overwrite(id), t("presets.notice.overwritten", { name }));
  }

  rename(id: string, name: string): Promise<PresetActionResult> {
    return this.execute(id, () => this.adapter.rename(id, name), t("presets.notice.renamed", { name }));
  }

  remove(id: string, name: string): Promise<PresetActionResult> {
    return this.execute(id, () => this.adapter.remove(id), t("presets.notice.deleted", { name }));
  }

  async apply(id: string, name: string): Promise<PresetActionResult> {
    this.setBusy(id, true);
    try {
      const result = await this.adapter.apply(id);
      this.state.patch({ failures: result.failures });
      await this.load();
      const message = t(result.failures.length === 0 ? "presets.notice.applied" : "presets.notice.applyPartial", {
        name,
        count: result.failures.length,
      });
      if (result.failures.length === 0) this.notify(message);
      return { ok: true, message, fieldErrors: [] };
    } catch (error) {
      return this.fail(error);
    } finally {
      this.setBusy(id, false);
    }
  }

  dismiss(seq: number): void {
    if (this.state.get().notice?.seq === seq) this.state.patch({ notice: undefined });
  }

  private async execute(id: string, action: () => Promise<unknown>, success: string): Promise<PresetActionResult> {
    this.setBusy(id, true);
    this.state.patch({ failures: [] });
    try {
      await action();
      await this.load();
      this.notify(success);
      return { ok: true, message: success, fieldErrors: [] };
    } catch (error) {
      return this.fail(error);
    } finally {
      this.setBusy(id, false);
    }
  }

  private fail(error: unknown): PresetActionResult {
    const result = actionError(error);
    this.state.patch({ error: result.message });
    return result;
  }

  private setBusy(id: string, busy: boolean): void {
    const next = new Set(this.state.get().busy);
    if (busy) next.add(id);
    else next.delete(id);
    this.state.patch({ busy: next });
  }

  notify(text: string): void {
    this.noticeSeq += 1;
    this.state.patch({ notice: { seq: this.noticeSeq, text, tone: "success" } });
  }
}

function actionError(error: unknown): PresetActionResult {
  return { ok: false, message: errorText(error), fieldErrors: fieldErrorsOf(error) };
}
