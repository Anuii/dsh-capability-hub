/**
 * 粘贴 JSON 的状态仓库（D-C2 的第一种添加方式）：解析预览、勾选、改名、逐行结果与保存流程。
 *
 * 流程照旧：文本框 → POST mcp/parse-json → 预览识别出的服务器（含同名冲突与非法名）→
 * 勾选 / 改名 → 逐个 POST mcp/servers/upsert → 逐条显示结果（部分成功也保留已成功的行）。
 * 识别计划、改名建议、勾选与阻断都在 ./pure.ts，这里只持有状态与顺序。
 * 宿主经 PasteAdapter 访问（正式运行是 data.ts + platform/client/api.ts，单测是 fake）。
 * 本文件不 import React。
 */

import { createStore, type Store } from "../../../kit/store.ts";
import { parseJsonText, upsertServer } from "../data.ts";
import { fieldErrorsOf } from "../../../platform/client/api.ts";
import { defaultSelection, planPasteRows, rawToSubmit, renameRow, toggleSelection, type PasteRow } from "./pure.ts";
import { t } from "../strings.ts";
import { errorText } from "../../../shared/error-text.ts";
import type { FieldError, ParseResult, UpsertResult } from "../../contract/config.ts";

export interface PasteAdapter {
  /** POST mcp/parse-json */
  parse(text: string): Promise<ParseResult>;
  /** POST mcp/servers/upsert（粘贴一律是新建，不带原名） */
  upsert(originalName: string | undefined, values: Record<string, unknown>): Promise<UpsertResult>;
  /** 接口错误的逐字段明细（ApiError.details → FieldError[]） */
  fieldErrors(error: unknown): readonly FieldError[];
}

/** 正式运行的 adapter：HTTP 封装在 data.ts（单测注入 fake）。 */
export const pasteApi: PasteAdapter = {
  parse: (text) => parseJsonText(text),
  upsert: (originalName, values) => upsertServer(originalName, values),
  fieldErrors: (error) => fieldErrorsOf(error),
};

/** 当前配置里的服务器名：每个用户动作开始时现取一次（界面上的 props 可能已经变了）。 */
export type ExistingNamesGetter = () => readonly string[];

/** 保存之后的去向（外壳负责刷新列表与汇总提示）。 */
export interface PasteHandlers {
  onSaved(names: readonly string[]): void;
  notify(text: string): void;
}

export interface RowResult {
  ok: boolean;
  text: string;
}

export interface PasteState {
  text: string;
  /** undefined = 还没解析过（与「解析出 0 条」不同） */
  rows?: PasteRow[];
  warnings: readonly string[];
  parseError?: string;
  selected: readonly number[];
  parsing: boolean;
  saving: boolean;
  /** 行下标 → 这一行的保存结果（逐行出现，不批量覆盖） */
  results: Readonly<Record<number, RowResult>>;
}

export interface PasteStore {
  readonly state: Store<PasteState>;
  edit(text: string): void;
  parse(): Promise<void>;
  clear(): void;
  rename(index: number, name: string): void;
  toggle(index: number): void;
  selectAll(): void;
  clearSelection(): void;
  save(): Promise<void>;
}

function savedText(warnings: readonly string[]): string {
  return t("mcp.paste.resultSaved") + (warnings.length > 0 ? " · " + warnings.join("；") : "");
}

function failedText(error: unknown, details: readonly FieldError[]): string {
  const detailText =
    details.length > 0 ? "（" + details.map((item) => item.path + " " + item.message).join("；") + "）" : "";
  return t("mcp.paste.resultFailed", { message: errorText(error) }) + detailText;
}

/** 解析结果 → 预览状态：一条都没识别出来时把服务端原文当成解析错误显示。 */
function plannedState(payload: ParseResult, existingNames: readonly string[]): Partial<PasteState> {
  if (payload.servers.length === 0) {
    return {
      rows: [],
      selected: [],
      warnings: payload.warnings,
      parseError: payload.warnings.length > 0 ? payload.warnings.join("\n") : t("mcp.paste.noServers"),
    };
  }
  const rows = planPasteRows(payload.servers, existingNames);
  return { rows, selected: defaultSelection(rows), warnings: payload.warnings, parseError: undefined };
}

/** 解析：一条都没识别出来时把服务端原文当成解析错误显示。 */
function parseAction(
  adapter: PasteAdapter,
  handlers: PasteHandlers,
  existingNames: ExistingNamesGetter,
  state: Store<PasteState>,
) {
  return async (): Promise<void> => {
    const text = state.get().text;
    if (text.trim() === "") {
      handlers.notify(t("mcp.paste.needText"));
      return;
    }
    // 这一次动作从头到尾用同一份名单（与解析前的界面一致）
    const names = existingNames();
    state.patch({ parsing: true, parseError: undefined, warnings: [], results: {} });
    try {
      const payload = await adapter.parse(text);
      state.patch({ parsing: false, ...plannedState(payload, names) });
    } catch (error) {
      state.patch({ parsing: false, rows: undefined, parseError: errorText(error) });
    }
  };
}

async function saveOne(
  adapter: PasteAdapter,
  state: Store<PasteState>,
  row: PasteRow,
  collected: Record<number, RowResult>,
  okNames: string[],
): Promise<void> {
  try {
    const result = await adapter.upsert(undefined, rawToSubmit({ ...row.server, serverName: row.name }));
    collected[row.index] = { ok: true, text: savedText(result.warnings) };
    okNames.push(row.name);
  } catch (error) {
    collected[row.index] = { ok: false, text: failedText(error, adapter.fieldErrors(error)) };
  }
  state.patch({ results: { ...collected } });
}

/** 保存：按预览顺序逐个提交，逐行出结果，最后一次性收拾勾选与回调。 */
function saveAction(adapter: PasteAdapter, handlers: PasteHandlers, state: Store<PasteState>) {
  return async (): Promise<void> => {
    const snapshot = state.get();
    if (snapshot.rows === undefined || snapshot.selected.length === 0 || snapshot.saving) return;
    const targets = snapshot.rows.filter((row) => snapshot.selected.includes(row.index));
    state.patch({ saving: true });
    const collected: Record<number, RowResult> = {};
    const okNames: string[] = [];
    for (const row of targets) await saveOne(adapter, state, row, collected, okNames);
    // 用完成时的勾选（保存途中用户可以点「清空」，不能把旧选择复活）
    state.patch({
      saving: false,
      selected: state.get().selected.filter((index) => collected[index] === undefined),
    });
    if (okNames.length > 0) handlers.onSaved(okNames);
    else handlers.notify(t("mcp.paste.savedNone"));
  };
}

export function createPasteStore(
  adapter: PasteAdapter,
  handlers: PasteHandlers,
  existingNames: ExistingNamesGetter,
): PasteStore {
  const state = createStore<PasteState>({
    text: "",
    warnings: [],
    selected: [],
    parsing: false,
    saving: false,
    results: {},
  });
  return {
    state,
    edit: (text) => state.patch({ text }),
    parse: parseAction(adapter, handlers, existingNames, state),
    clear: () =>
      state.patch({ text: "", rows: undefined, warnings: [], parseError: undefined, selected: [], results: {} }),
    rename(index, name) {
      const rows = state.get().rows;
      if (rows !== undefined) state.patch({ rows: renameRow(rows, index, name, existingNames()) });
    },
    toggle: (index) => state.patch({ selected: toggleSelection(state.get().selected, index) }),
    selectAll() {
      const rows = state.get().rows;
      state.patch({ selected: rows === undefined ? [] : defaultSelection(rows) });
    },
    clearSelection: () => state.patch({ selected: [] }),
    save: saveAction(adapter, handlers, state),
  };
}
