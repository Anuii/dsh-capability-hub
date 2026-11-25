/**
 * 从 Official Registry 搜索并一键添加服务器的状态仓库（0.9.0 的第二种添加方式）。
 *
 * 三个状态面都在这一个仓库里：
 *   1. 搜索：输入词、在途（registry 的 search 实测 10–60 秒）、失败原因与重试游标、下一页游标与来源标注；
 *   2. 结果：命中列表（逐页追加）；
 *   3. 预览：详情、可编辑的服务器名、环境变量表单、保存结果与「已保存」锁。
 *
 * 规则都在 ./pure.ts（行视图、名字校验、env 初值、saveGate、提交体、provenance 文案），这里只持有状态。
 * 宿主经 RegistryAdapter 访问（正式运行是 data.ts + platform/client/api.ts，单测是 fake）。
 * 本文件不 import React。
 */

import { createStore, type Store } from "../../../kit/store.ts";
import { errorCodeOf, fieldErrorsOf } from "../../../platform/client/api.ts";
import { fetchRegistryDetail, searchRegistry, upsertServer } from "../data.ts";
import { buildSubmitConfig, initialEnvValues, saveGate } from "./pure.ts";
import { t } from "../strings.ts";
import { errorText } from "../../../shared/error-text.ts";
import type { RegistryDetail, RegistryItem, RegistrySearchResult } from "../../contract/registry.ts";
import type { DataProvenance } from "../../../shared/network.ts";
import type { FieldError, UpsertResult } from "../../contract/config.ts";

export interface RegistryAdapter {
  /** GET mcp/registry/search */
  search(query: string, cursor?: string): Promise<RegistrySearchResult>;
  /** GET mcp/registry/detail */
  detail(name: string): Promise<RegistryDetail>;
  /** POST mcp/servers/upsert（一键添加一律是新建，不带原名） */
  upsert(originalName: string | undefined, values: Record<string, unknown>): Promise<UpsertResult>;
  /** 接口错误的错误码（ApiError.code，例如 CONFLICT） */
  errorCode(error: unknown): string | undefined;
  /** 接口错误的逐字段明细（ApiError.details → FieldError[]） */
  fieldErrors(error: unknown): readonly FieldError[];
}

/** 正式运行的 adapter：HTTP 封装在 data.ts（单测注入 fake）。 */
export const registryApi: RegistryAdapter = {
  search: (query, cursor) => searchRegistry(query, cursor),
  detail: (name) => fetchRegistryDetail(name),
  upsert: (originalName, values) => upsertServer(originalName, values),
  errorCode: (error) => errorCodeOf(error),
  fieldErrors: (error) => fieldErrorsOf(error),
};

/** 当前配置里的服务器名：每次保存判定前现取一次（界面上的 props 可能已经变了）。 */
export type ExistingNamesGetter = () => readonly string[];

/** 保存成功后的去向（外壳负责刷新列表与汇总提示）。 */
export interface RegistryHandlers {
  onSaved(names: readonly string[]): void;
  notify(text: string): void;
}

export interface RegistrySaveResult {
  ok: boolean;
  text: string;
}

export interface RegistryState {
  query: string;
  searching: boolean;
  searchError?: string;
  /** undefined = 还没搜过（与「搜过但 0 条」不同） */
  items?: RegistryItem[];
  nextCursor?: string;
  provenance?: DataProvenance;
  moreLoading: boolean;
  /** 上一次真正发出去的搜索词（重试 / 加载更多用它，而不是输入框里后来改过的内容） */
  lastQuery?: string;
  /** 失败的那次请求用的游标：有游标就在已有结果后面重试，没有就重开一次搜索 */
  retryCursor?: string;
  preview?: RegistryItem;
  detail?: RegistryDetail;
  detailLoading: boolean;
  detailError?: string;
  nameDraft: string;
  envValues: Record<string, string>;
  saving: boolean;
  saveResult?: RegistrySaveResult;
  /** 已经保存成功的名字：保存成功后按钮锁住，直到用户又改了名字或变量 */
  savedName?: string;
}

export interface RegistryStore {
  readonly state: Store<RegistryState>;
  editQuery(text: string): void;
  /** 搜索；带 cursor 时在已有结果后面追加 */
  search(text: string, cursor?: string): Promise<void>;
  openPreview(item: RegistryItem): Promise<void>;
  backToResults(): void;
  editName(value: string): void;
  editEnv(key: string, value: string): void;
  save(): Promise<void>;
}

/** 预览里那条 server 是不是能一键生成（有 raw 且没有 unsupported）。 */
export function generatable(detail: RegistryDetail | undefined): boolean {
  return detail !== undefined && detail.raw !== undefined && detail.unsupported === undefined;
}

/** 离开预览 / 重新搜索时清掉的预览状态：免得旧详情、旧名字挂在新结果上。 */
function clearedPreview(): Partial<RegistryState> {
  return {
    preview: undefined,
    detail: undefined,
    detailError: undefined,
    saveResult: undefined,
    savedName: undefined,
    nameDraft: "",
    envValues: {},
  };
}

function savedText(name: string, warnings: readonly string[]): string {
  const extra = warnings.length > 0 ? " · " + warnings.join("；") : "";
  return t("mcp.registry.saved", { name }) + extra;
}

/** 搜索：带 cursor 时在已有结果后面追加，失败只挂错误并记住那次游标。 */
function searchAction(adapter: RegistryAdapter, handlers: RegistryHandlers, state: Store<RegistryState>) {
  return async (text: string, cursor?: string): Promise<void> => {
    const keyword = text.trim();
    if (keyword === "") {
      handlers.notify(t("mcp.registry.needQuery"));
      return;
    }
    const append = cursor !== undefined;
    state.patch({
      lastQuery: keyword,
      searchError: undefined,
      ...(append
        ? { moreLoading: true }
        : { searching: true, items: undefined, nextCursor: undefined, provenance: undefined, ...clearedPreview() }),
    });
    try {
      const payload = await adapter.search(keyword, cursor);
      state.patch({
        searching: false,
        moreLoading: false,
        retryCursor: undefined,
        nextCursor: payload.nextCursor,
        provenance: payload.provenance,
        items: append ? [...(state.get().items ?? []), ...payload.items] : payload.items,
      });
    } catch (error) {
      state.patch({ searching: false, moreLoading: false, retryCursor: cursor, searchError: errorText(error) });
    }
  };
}

/** 打开预览：先清空上一次的详情与表单，再去读详情。 */
function previewAction(adapter: RegistryAdapter, state: Store<RegistryState>) {
  return async (item: RegistryItem): Promise<void> => {
    state.patch({
      preview: item,
      detail: undefined,
      detailError: undefined,
      detailLoading: true,
      saveResult: undefined,
      savedName: undefined,
      nameDraft: "",
      envValues: {},
    });
    try {
      const payload = await adapter.detail(item.name);
      state.patch({
        detailLoading: false,
        detail: payload,
        nameDraft: payload.raw?.serverName ?? "",
        envValues: initialEnvValues(payload.item, payload.raw),
      });
    } catch (error) {
      state.patch({ detailLoading: false, detailError: errorText(error) });
    }
  };
}

function saveFailure(adapter: RegistryAdapter, error: unknown, name: string): RegistrySaveResult {
  if (adapter.errorCode(error) === "CONFLICT") {
    return { ok: false, text: t("mcp.registry.saveConflict", { name }) };
  }
  const details = adapter.fieldErrors(error);
  const detailText =
    details.length > 0 ? "（" + details.map((entry) => entry.path + " " + entry.message).join("；") + "）" : "";
  return { ok: false, text: t("mcp.registry.saveFailed", { message: errorText(error) }) + detailText };
}

/** 保存：saveGate 放行才提交，成功回调外壳、失败把原因留在这一条上。 */
function saveAction(
  adapter: RegistryAdapter,
  handlers: RegistryHandlers,
  existingNames: ExistingNamesGetter,
  state: Store<RegistryState>,
) {
  return async (): Promise<void> => {
    const snapshot = state.get();
    const detail = snapshot.detail;
    if (detail === undefined || snapshot.saving) return;
    // 这一次保存从头到尾用同一份名单（判定与提交的是同一个重名视图）
    const names = existingNames();
    if (!saveGate({ detail, name: snapshot.nameDraft, existingNames: names, envValues: snapshot.envValues }).ok) return;
    const body = buildSubmitConfig(detail, snapshot.nameDraft, snapshot.envValues);
    if (body === undefined) return;
    state.patch({ saving: true, saveResult: undefined });
    try {
      const result = await adapter.upsert(undefined, body);
      state.patch({
        saving: false,
        savedName: result.server.serverName,
        saveResult: { ok: true, text: savedText(result.server.serverName, result.warnings) },
      });
      handlers.onSaved([result.server.serverName]);
    } catch (error) {
      state.patch({ saving: false, saveResult: saveFailure(adapter, error, snapshot.nameDraft) });
    }
  };
}

export function createRegistryStore(
  adapter: RegistryAdapter,
  handlers: RegistryHandlers,
  existingNames: ExistingNamesGetter,
): RegistryStore {
  const state = createStore<RegistryState>({
    query: "",
    searching: false,
    moreLoading: false,
    detailLoading: false,
    nameDraft: "",
    envValues: {},
    saving: false,
  });
  /** 用户又改了东西：保存成功那一条提示与「已保存」锁都失效。 */
  const touch = (): void => state.patch({ saveResult: undefined, savedName: undefined });
  return {
    state,
    editQuery: (text) => state.patch({ query: text }),
    search: searchAction(adapter, handlers, state),
    openPreview: previewAction(adapter, state),
    backToResults: () => state.patch(clearedPreview()),
    editName(value) {
      state.patch({ nameDraft: value });
      touch();
    },
    editEnv(key, value) {
      state.patch({ envValues: { ...state.get().envValues, [key]: value } });
      touch();
    },
    save: saveAction(adapter, handlers, existingNames, state),
  };
}
