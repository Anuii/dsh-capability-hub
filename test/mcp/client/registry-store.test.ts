/**
 * registry-store.ts：Registry 搜索、详情预览、环境变量与保存（无 React、无网络）。
 *
 * 覆盖：搜索失败与追加失败、详情失败、必填环境变量拦住保存、宿主 409 同名冲突、成功回调，
 * 以及「保存成功后改名字就解锁」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRegistryStore, type RegistryAdapter } from "../../../src/mcp/client/registry/registry-store.ts";
import type { RegistryDetail, RegistryItem, RegistrySearchResult } from "../../../src/mcp/contract/registry.ts";
import type { UpsertResult } from "../../../src/mcp/contract/config.ts";
import { makeServerView } from "./fixtures.ts";

function makeItem(overrides: Partial<RegistryItem> = {}): RegistryItem {
  return {
    name: "io.github.demo/tool",
    title: "Demo",
    version: "1.0.0",
    kinds: ["npm"],
    requiresEnv: [],
    ...overrides,
  };
}

function makeDetail(overrides: Partial<RegistryDetail> = {}): RegistryDetail {
  return {
    item: makeItem(),
    raw: { serverName: "demo-tool", command: "npx", args: ["-y", "demo"] },
    notes: [],
    ...overrides,
  };
}

function setup(
  options: {
    search?: RegistrySearchResult;
    searchFail?: unknown;
    moreFail?: unknown;
    detail?: RegistryDetail;
    detailFail?: unknown;
    conflict?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const saved: string[][] = [];
  const notices: string[] = [];
  const adapter: RegistryAdapter = {
    async search(query, cursor) {
      calls.push("search " + query + " " + (cursor ?? "-"));
      if (cursor === undefined && options.searchFail !== undefined) throw options.searchFail;
      if (cursor !== undefined && options.moreFail !== undefined) throw options.moreFail;
      return options.search ?? { items: [makeItem()] };
    },
    async detail(name) {
      calls.push("detail " + name);
      if (options.detailFail !== undefined) throw options.detailFail;
      return options.detail ?? makeDetail();
    },
    async upsert(_originalName, values): Promise<UpsertResult> {
      calls.push("upsert " + String(values.serverName));
      if (options.conflict === true) throw Object.assign(new Error("同名"), { code: "CONFLICT" });
      return { server: makeServerView({ serverName: String(values.serverName) }), warnings: [] };
    },
    errorCode: (error) => (error as { code?: string }).code,
    fieldErrors: () => [],
  };
  // 界面上的 props 会变：这里用可变变量模拟「后续 render 里服务器名单变了」。
  const props = { existingNames: ["taken"] as readonly string[] };
  const store = createRegistryStore(
    adapter,
    { onSaved: (names) => saved.push([...names]), notify: (text) => notices.push(text) },
    () => props.existingNames,
  );
  return { store, calls, saved, notices, props };
}

test("搜索成功：命中列表、下一页游标与来源标注都进状态", async () => {
  const provenance = { route: "cache" as const, at: "2026-01-02T03:04:00.000Z" };
  const { store } = setup({ search: { items: [makeItem()], nextCursor: "c1", provenance } });
  store.editQuery("demo");
  await store.search(store.state.get().query);
  const state = store.state.get();
  assert.deepEqual(
    state.items?.map((item) => item.name),
    ["io.github.demo/tool"],
  );
  assert.equal(state.nextCursor, "c1");
  assert.deepEqual(state.provenance, provenance);
  assert.equal(state.searching, false);
  assert.equal(state.lastQuery, "demo");
});

test("关键词为空：只提示，不发请求", async () => {
  const { store, calls, notices } = setup();
  await store.search("   ");
  assert.equal(calls.length, 0);
  assert.match(notices[0] ?? "", /请先输入搜索关键词/);
});

test("搜索失败：给宿主的中文原因，已有结果不动", async () => {
  const { store } = setup({ searchFail: new Error("请求超时（45 秒）") });
  await store.search("demo");
  const state = store.state.get();
  assert.match(state.searchError ?? "", /请求超时/);
  assert.equal(state.searching, false);
  assert.equal(state.items, undefined, "第一次就失败，列表还是「没搜过」");
  assert.equal(state.retryCursor, undefined);
});

test("加载更多：追加到已有结果；追加失败时只挂错误并记住那次游标", async () => {
  const { store } = setup({ search: { items: [makeItem()], nextCursor: "c1" } });
  await store.search("demo");
  await store.search("demo", "c1");
  assert.deepEqual(
    store.state.get().items?.map((item) => item.name),
    ["io.github.demo/tool", "io.github.demo/tool"],
  );

  const failing = setup({ search: { items: [makeItem()], nextCursor: "c1" }, moreFail: new Error("镜像挂了") });
  await failing.store.search("demo");
  await failing.store.search("demo", "c1");
  const state = failing.store.state.get();
  assert.match(state.searchError ?? "", /镜像挂了/);
  assert.equal(state.retryCursor, "c1", "重试要重发同一个游标");
  assert.equal(state.items?.length, 1, "追加失败不动已有结果");
  assert.equal(state.moreLoading, false);
});

test("详情失败：给原因，名字与变量表单不动", async () => {
  const { store } = setup({ detailFail: new Error("registry 详情 500") });
  await store.openPreview(makeItem());
  const state = store.state.get();
  assert.match(state.detailError ?? "", /registry 详情 500/);
  assert.equal(state.detailLoading, false);
  assert.equal(state.detail, undefined);
  assert.equal(state.nameDraft, "");
});

test("详情成功：建议名进输入框、环境变量初值来自宿主生成的配置", async () => {
  const detail = makeDetail({
    item: makeItem({ requiresEnv: ["TOKEN"] }),
    raw: { serverName: "demo-tool", command: "npx", env: { TOKEN: "", PROXY: "http://localhost:7890" } },
  });
  const { store } = setup({ detail });
  await store.openPreview(detail.item);
  const state = store.state.get();
  assert.equal(state.nameDraft, "demo-tool");
  assert.deepEqual(state.envValues, { TOKEN: "", PROXY: "http://localhost:7890" });
});

test("必填环境变量空着：拦住保存，不发请求", async () => {
  const detail = makeDetail({
    item: makeItem({ requiresEnv: ["TOKEN"] }),
    raw: { serverName: "demo-tool", env: { TOKEN: "" } },
  });
  const { store, calls } = setup({ detail });
  await store.openPreview(detail.item);
  await store.save();
  assert.equal(calls.filter((call) => call.startsWith("upsert")).length, 0);
  assert.equal(store.state.get().saving, false);
  store.editEnv("TOKEN", "   ");
  await store.save();
  assert.equal(calls.filter((call) => call.startsWith("upsert")).length, 0, "空白值不算填了");
});

test("宿主返回 409 同名冲突：说清是名字的问题，不调 onSaved", async () => {
  const detail = makeDetail();
  const { store, saved } = setup({ detail, conflict: true });
  await store.openPreview(detail.item);
  await store.save();
  const state = store.state.get();
  assert.equal(state.saveResult?.ok, false);
  assert.match(state.saveResult?.text ?? "", /已经存在/);
  assert.deepEqual(saved, []);
  assert.equal(state.savedName, undefined);
});

test("保存成功：回调拿到名字、按钮锁住；改了名字就解锁", async () => {
  const detail = makeDetail();
  const { store, calls, saved } = setup({ detail });
  await store.openPreview(detail.item);
  await store.save();
  const state = store.state.get();
  assert.deepEqual(saved, [["demo-tool"]]);
  assert.equal(state.savedName, "demo-tool");
  assert.equal(state.saveResult?.ok, true);
  assert.match(state.saveResult?.text ?? "", /已保存「demo-tool」/);
  assert.ok(calls.includes("upsert demo-tool"), "服务器名用界面上的值");
  store.editName("demo-tool-2");
  assert.equal(store.state.get().savedName, undefined);
  assert.equal(store.state.get().saveResult, undefined);
});

test("不能一键生成（unsupported）：保存不发请求", async () => {
  const detail = makeDetail({ raw: undefined, unsupported: "只提供 SSE 远程" });
  const { store, calls } = setup({ detail });
  await store.openPreview(detail.item);
  await store.save();
  assert.equal(calls.filter((call) => call.startsWith("upsert")).length, 0);
  assert.equal(store.state.get().saveResult, undefined);
});

test("返回搜索结果：预览与详情一起清掉", async () => {
  const detail = makeDetail();
  const { store } = setup({ detail });
  await store.openPreview(detail.item);
  store.backToResults();
  const state = store.state.get();
  assert.equal(state.preview, undefined);
  assert.equal(state.detail, undefined);
  assert.equal(state.nameDraft, "");
});
test("生命周期：后续名单变化会用于 saveGate（保存那一刻的名单）", async () => {
  const detail = makeDetail();
  const { store, calls, props } = setup({ detail });
  await store.openPreview(detail.item);
  // 默认建议名 demo-tool 这时被别人占了
  props.existingNames = ["demo-tool"];
  await store.save();
  assert.equal(calls.filter((call) => call.startsWith("upsert")).length, 0, "最新的重名名单要拦住保存");
  assert.equal(store.state.get().saving, false);
  props.existingNames = [];
  await store.save();
  assert.ok(calls.includes("upsert demo-tool"), "名单放开后可以保存");
});
