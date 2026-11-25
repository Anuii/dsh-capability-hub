/**
 * json-store.ts：单服务器 JSON 编辑的状态与保存流程（无 React、无网络）。
 *
 * 覆盖：JSON 语法错、本地字段校验（与宿主同一份规则）、保存成功、宿主 VALIDATION 的逐字段错误、
 * 以及失败后 finally 一定清掉 busy。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJsonEditorStore, type JsonEditorAdapter } from "../../../src/mcp/client/json-store.ts";
import type { FieldError, UpsertResult } from "../../../src/mcp/contract/config.ts";
import { makeServerView } from "./fixtures.ts";

interface Call {
  originalName: string | undefined;
  values: Record<string, unknown>;
}

function setup(options: { fail?: unknown; details?: FieldError[]; originalName?: string; text?: string } = {}) {
  const calls: Call[] = [];
  const saved: Array<{ name: string; warnings: readonly string[] }> = [];
  // 界面上的 props 会变：这里用可变变量模拟「后续 render 换了原名 / 换了一份文本」。
  const props = {
    originalName: options.originalName as string | undefined,
    initialText: options.text ?? '{ "serverName": "demo", "transport": "stdio", "command": "node" }',
  };
  const adapter: JsonEditorAdapter = {
    async upsert(originalName, values): Promise<UpsertResult> {
      calls.push({ originalName, values });
      if (options.fail !== undefined) throw options.fail;
      return { server: makeServerView({ serverName: String(values.serverName) }), warnings: ["建议检查启动命令"] };
    },
    fieldErrors: () => options.details ?? [],
  };
  const store = createJsonEditorStore(
    adapter,
    { onSaved: (server, warnings) => saved.push({ name: server.serverName, warnings }) },
    props.initialText,
    () => props.originalName,
  );
  return { store, calls, saved, props };
}

test("JSON 语法错：给解析错误、不发请求、不动字段错误", async () => {
  const { store, calls } = setup({ text: "{ 坏了" });
  await store.save();
  assert.equal(calls.length, 0, "解析失败不请求宿主");
  assert.match(store.state.get().parseError ?? "", /JSON/);
  assert.deepEqual(store.state.get().errors, []);
  assert.equal(store.state.get().busy, false);
});

test("本地校验不过（与宿主同一份规则）：列字段错误、不发请求", async () => {
  const { store, calls } = setup({ text: '{ "serverName": "有空格", "transport": "stdio", "command": "node" }' });
  await store.save();
  assert.equal(calls.length, 0, "本地就拦住了");
  assert.equal(store.state.get().parseError, undefined);
  assert.ok(store.state.get().errors.length > 0);
  assert.equal(store.state.get().errors[0]?.path, "server.serverName");
});

test("保存成功：按原名提交、回调拿到服务器与警告、busy 复位", async () => {
  const { store, calls, saved } = setup({ originalName: "old" });
  await store.save();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.originalName, "old");
  assert.equal(calls[0]?.values.serverName, "demo");
  assert.deepEqual(saved, [{ name: "demo", warnings: ["建议检查启动命令"] }]);
  assert.equal(store.state.get().busy, false);
  assert.equal(store.state.get().formError, undefined);
});

test("宿主字段错误：中文失败原因 + 逐条错误都列出来", async () => {
  const details: FieldError[] = [{ path: "server.serverName", message: "这个名字刚被别人占用。" }];
  const { store } = setup({ fail: new Error("校验没通过"), details });
  await store.save();
  const state = store.state.get();
  assert.match(state.formError ?? "", /保存失败：校验没通过/);
  assert.deepEqual(state.errors, details);
  assert.equal(state.busy, false, "finally 一定清掉在途标记");
});

test("宿主没给字段明细：只留一句失败原因，不覆盖已有错误以外的状态", async () => {
  const { store } = setup({ fail: new Error("磁盘满了") });
  await store.save();
  assert.match(store.state.get().formError ?? "", /磁盘满了/);
  assert.deepEqual(store.state.get().errors, []);
  assert.equal(store.state.get().busy, false);
});

test("编辑与格式化：能解析就按两格缩进重排，不能解析只报错不改文本", () => {
  const { store } = setup({ text: '{"serverName":"demo","transport":"stdio","command":"node"}' });
  store.format();
  assert.match(store.state.get().text, /\n  "serverName": "demo"/);
  assert.equal(store.state.get().parseError, undefined);
  const before = store.state.get().text;
  store.edit("{ 坏了");
  store.format();
  assert.equal(store.state.get().text, "{ 坏了");
  assert.notEqual(store.state.get().parseError, undefined);
  assert.equal(before.includes("\n"), true);
});
test("生命周期：initialText 之后变化不重置正在编辑的文本（仓库只建一次）", () => {
  const { store, props } = setup();
  store.edit("{ 正在改的内容 }");
  props.initialText = '{ "serverName": "另一台", "transport": "stdio" }';
  assert.equal(store.state.get().text, "{ 正在改的内容 }", "后续 props 不能覆盖编辑中的文本");
});

test("生命周期：originalName 之后变化会在下一次保存时生效（本地校验与提交用同一个值）", async () => {
  const { store, calls, props } = setup({ originalName: "old" });
  props.originalName = "new";
  await store.save();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.originalName, "new", "保存时现取原名");
  assert.equal(store.state.get().errors.length, 0);
});

test("生命周期：原名是保存时现取的，不是建仓库时抓下来的快照", async () => {
  const reads: Array<string | undefined> = [];
  let name: string | undefined = "first";
  const store = createJsonEditorStore(
    {
      async upsert() {
        return { server: makeServerView({ serverName: "demo" }), warnings: [] };
      },
      fieldErrors: () => [],
    },
    { onSaved: () => undefined },
    '{ "serverName": "demo", "transport": "stdio" }',
    () => {
      reads.push(name);
      return name;
    },
  );
  await store.save();
  name = "second";
  await store.save();
  assert.deepEqual(reads, ["first", "second"], "每次保存都重新读一次原名");
});
