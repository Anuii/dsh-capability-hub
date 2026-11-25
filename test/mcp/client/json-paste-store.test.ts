/**
 * json-paste-store.ts：粘贴 JSON 的解析预览、勾选、改名与顺序保存（无 React、无网络）。
 *
 * 覆盖：解析成功/失败、改名后状态重算、部分失败仍保留已成功的行、成功名单回调、
 * 一个都没保存时只出提示，以及勾选集合的增删。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createPasteStore, type PasteAdapter } from "../../../src/mcp/client/intake/json-paste-store.ts";
import type { FieldError, ParsedServer, UpsertResult } from "../../../src/mcp/contract/config.ts";
import { makeServerView } from "./fixtures.ts";

function setup(
  options: { servers?: ParsedServer[]; warnings?: string[]; parseFail?: unknown; failNames?: string[] } = {},
) {
  const parsedCalls: string[] = [];
  const upserted: string[] = [];
  const saved: string[][] = [];
  const notices: string[] = [];
  const adapter: PasteAdapter = {
    async parse(text) {
      parsedCalls.push(text);
      if (options.parseFail !== undefined) throw options.parseFail;
      return { servers: options.servers ?? [], warnings: options.warnings ?? [] };
    },
    async upsert(_originalName, values): Promise<UpsertResult> {
      const name = String(values.serverName);
      upserted.push(name);
      if ((options.failNames ?? []).includes(name)) {
        const details: FieldError[] = [{ path: "server.command", message: "启动命令不存在。" }];
        throw Object.assign(new Error("宿主拒绝了「" + name + "」"), { details });
      }
      return { server: makeServerView({ serverName: name }), warnings: [] };
    },
    fieldErrors: (error) => (error as { details?: FieldError[] }).details ?? [],
  };
  // 界面上的 props 会变：这里用可变变量模拟「后续 render 里服务器名单变了」。
  const props = { existingNames: ["taken"] as readonly string[] };
  const store = createPasteStore(
    adapter,
    { onSaved: (names) => saved.push([...names]), notify: (text) => notices.push(text) },
    () => props.existingNames,
  );
  return { store, parsedCalls, upserted, saved, notices, props };
}

const twoServers: ParsedServer[] = [
  { serverName: "a", command: "node" },
  { serverName: "taken", command: "node" },
];

test("解析成功：按顺序出预览行、默认只勾没有问题的行、同名与非法名各有状态", async () => {
  const { store } = setup({
    servers: [...twoServers, { serverName: "坏 名字", command: "node" }],
    warnings: ["顶层有未识别的键"],
  });
  store.edit("{ ... }");
  await store.parse();
  const state = store.state.get();
  assert.deepEqual(
    state.rows?.map((row) => row.status),
    ["new", "conflict", "invalid"],
  );
  assert.deepEqual(state.selected, [0], "默认只勾可保存的行");
  assert.deepEqual(state.warnings, ["顶层有未识别的键"]);
  assert.equal(state.parsing, false);
  assert.equal(state.parseError, undefined);
});

test("解析失败：给宿主原文错误，行回到「还没解析」", async () => {
  const { store } = setup({ parseFail: new Error("JSON 语法错误：第 2 行") });
  store.edit("{ 坏了");
  await store.parse();
  assert.equal(store.state.get().rows, undefined);
  assert.match(store.state.get().parseError ?? "", /JSON 语法错误/);
  assert.equal(store.state.get().parsing, false);
});

test("文本为空：只提示，不发请求", async () => {
  const { store, parsedCalls, notices } = setup();
  await store.parse();
  assert.equal(parsedCalls.length, 0);
  assert.match(notices[0] ?? "", /请先粘贴/);
});

test("改名：重算全部行的状态，改名后可勾选保存", async () => {
  const { store } = setup({ servers: twoServers });
  store.edit("已粘贴的 JSON");
  await store.parse();
  store.rename(1, "taken-2");
  const rows = store.state.get().rows ?? [];
  assert.equal(rows[1]?.name, "taken-2");
  assert.equal(rows[1]?.status, "new");
  store.toggle(1);
  assert.deepEqual(store.state.get().selected, [0, 1]);
  store.toggle(0);
  assert.deepEqual(store.state.get().selected, [1]);
  store.selectAll();
  assert.deepEqual(store.state.get().selected, [0, 1]);
  store.clearSelection();
  assert.deepEqual(store.state.get().selected, []);
});

test("部分失败：逐行结果、成功的进回调、失败的行留在勾选里", async () => {
  const { store, upserted, saved } = setup({ servers: twoServers, failNames: ["taken-2"] });
  store.edit("已粘贴的 JSON");
  await store.parse();
  store.rename(1, "taken-2");
  store.selectAll();
  await store.save();
  const state = store.state.get();
  assert.deepEqual(upserted, ["a", "taken-2"], "按预览顺序逐个保存");
  assert.equal(state.results[0]?.ok, true);
  assert.equal(state.results[1]?.ok, false);
  assert.match(state.results[1]?.text ?? "", /启动命令不存在/, "宿主的字段错误也带出来");
  assert.deepEqual(saved, [["a"]], "只有成功的名字进回调");
  assert.deepEqual(state.selected, [], "有结果的行（成功或失败）都退出勾选");
  assert.equal(state.saving, false);
});

test("全部成功：回调拿到成功名单，勾选清空", async () => {
  const { store, saved } = setup({ servers: twoServers });
  store.edit("已粘贴的 JSON");
  await store.parse();
  store.rename(1, "taken-2");
  store.selectAll();
  await store.save();
  assert.deepEqual(saved, [["a", "taken-2"]]);
  assert.deepEqual(store.state.get().selected, []);
  assert.equal(store.state.get().results[1]?.ok, true);
});

test("一个都没保存成功：只出提示，不调 onSaved", async () => {
  const { store, saved, notices } = setup({ servers: twoServers, failNames: ["a"] });
  store.edit("已粘贴的 JSON");
  await store.parse();
  await store.save();
  assert.deepEqual(saved, []);
  assert.match(notices[0] ?? "", /没有任何服务器被保存/);
  assert.deepEqual(store.state.get().selected, [], "有结果的行都退出勾选");
});

test("清空：文本、行、勾选与结果一起回到初始状态", async () => {
  const { store } = setup({ servers: twoServers });
  store.edit("x");
  await store.parse();
  store.clear();
  const state = store.state.get();
  assert.equal(state.text, "");
  assert.equal(state.rows, undefined);
  assert.deepEqual(state.selected, []);
  assert.deepEqual(state.results, {});
  assert.equal(state.parseError, undefined);
});
test("生命周期：后续名单变化会用于解析（解析那一刻的名单）", async () => {
  const { store, props } = setup({ servers: [{ serverName: "fresh", command: "node" }] });
  props.existingNames = ["fresh"];
  store.edit("已粘贴的 JSON");
  await store.parse();
  assert.equal(store.state.get().rows?.[0]?.status, "conflict", "用最新的名单判定同名");
});

test("生命周期：后续名单变化会用于改名判定", async () => {
  const { store, props } = setup({ servers: twoServers });
  store.edit("已粘贴的 JSON");
  await store.parse();
  props.existingNames = ["taken", "b"];
  store.rename(1, "b");
  assert.equal(store.state.get().rows?.[1]?.status, "conflict", "改名时现取名单");
});

test("生命周期：保存途中清空，结束后不会把旧选择复活", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = createPasteStore(
    {
      parse: async () => ({ servers: twoServers, warnings: [] }),
      async upsert() {
        await gate;
        return { server: makeServerView({ serverName: "a" }), warnings: [] };
      },
      fieldErrors: () => [],
    },
    { onSaved: () => undefined, notify: () => undefined },
    () => [],
  );
  store.edit("已粘贴的 JSON");
  await store.parse();
  const saving = store.save();
  store.clear();
  release();
  await saving;
  assert.deepEqual(store.state.get().selected, [], "清空之后的勾选不能被保存结果复活");
});
