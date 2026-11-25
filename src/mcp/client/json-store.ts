/**
 * 单服务器 JSON 编辑的状态仓库（D-C3）：文本、解析错误、字段错误、在途与保存流程。
 *
 * 规则照旧：保存前先用与宿主同一份规则校验（ADR-0008，不发请求）；宿主再把关一次
 * （例如名字刚被别人占用），VALIDATION 的逐条错误同样列出来。
 * 宿主经 JsonEditorAdapter 访问（正式运行是 data.ts + platform/client/api.ts，单测是 fake）。
 * 本文件不 import React。
 */

import { createStore, type Store } from "../../kit/store.ts";
import { upsertServer } from "./data.ts";
import { fieldErrorsOf } from "../../platform/client/api.ts";
import { parseJsonServer } from "./json-model.ts";
import { parseServerInput } from "../rules/server.ts";
import { t } from "./strings.ts";
import { errorText } from "../../shared/error-text.ts";
import type { FieldError, ServerView, UpsertResult } from "../contract/config.ts";

export interface JsonEditorAdapter {
  /** POST mcp/servers/upsert */
  upsert(originalName: string | undefined, values: Record<string, unknown>): Promise<UpsertResult>;
  /** 接口错误的逐字段明细（ApiError.details → FieldError[]） */
  fieldErrors(error: unknown): readonly FieldError[];
}

/** 正式运行的 adapter：HTTP 封装在 data.ts（单测注入 fake）。 */
export const jsonEditorApi: JsonEditorAdapter = {
  upsert: (originalName, values) => upsertServer(originalName, values),
  fieldErrors: (error) => fieldErrorsOf(error),
};

/** 保存成功后的去向（外壳负责刷新列表）。 */
export interface JsonEditorHandlers {
  onSaved(server: ServerView, warnings: readonly string[]): void;
}

export interface JsonEditorState {
  text: string;
  parseError?: string;
  errors: readonly FieldError[];
  formError?: string;
  busy: boolean;
}

export interface JsonEditorStore {
  readonly state: Store<JsonEditorState>;
  edit(text: string): void;
  /** 格式化：能解析就按两格缩进重排，否则只报错 */
  format(): void;
  /** 校验并保存；失败只落到 state，不抛 */
  save(): Promise<void>;
}

/** 被编辑服务器的原名：每次保存时现取（界面上的 props 可能已经变了）。 */
export type OriginalNameGetter = () => string | undefined;

/** 本地校验不通过时的逐字段错误（与宿主同一份规则）。 */
function localErrors(values: Record<string, unknown>, originalName: string | undefined): FieldError[] {
  return parseServerInput(values, {
    ...(originalName === undefined ? {} : { originalName }),
  }).errors;
}

function failedText(error: unknown): string {
  return t("mcp.json.saveFailed", { message: errorText(error) });
}

export function createJsonEditorStore(
  adapter: JsonEditorAdapter,
  handlers: JsonEditorHandlers,
  initialText: string,
  originalName: OriginalNameGetter,
): JsonEditorStore {
  const state = createStore<JsonEditorState>({ text: initialText, errors: [], busy: false });

  const attemptSave = async (name: string | undefined, values: Record<string, unknown>): Promise<void> => {
    try {
      const saved = await adapter.upsert(name, values);
      handlers.onSaved(saved.server, saved.warnings);
    } catch (error) {
      const details = adapter.fieldErrors(error);
      state.patch({ formError: failedText(error), ...(details.length === 0 ? {} : { errors: details }) });
    } finally {
      state.patch({ busy: false });
    }
  };

  const save = async (): Promise<void> => {
    if (state.get().busy) return;
    const name = originalName();
    state.patch({ formError: undefined });
    const result = parseJsonServer(state.get().text);
    if (result.values === undefined) {
      state.patch({ parseError: result.error ?? t("mcp.json.parseError", { message: "" }), errors: [] });
      return;
    }
    const errors = localErrors(result.values, name);
    if (errors.length > 0) {
      state.patch({ parseError: undefined, errors });
      return;
    }
    state.patch({ parseError: undefined, errors: [], busy: true });
    await attemptSave(name, result.values);
  };

  const format = (): void => {
    const result = parseJsonServer(state.get().text);
    if (result.values === undefined) {
      state.patch({ parseError: result.error ?? "" });
      return;
    }
    state.patch({ parseError: undefined, text: JSON.stringify(result.values, null, 2) });
  };

  return { state, edit: (text) => state.patch({ text }), format, save };
}
