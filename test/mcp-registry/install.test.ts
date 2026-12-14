import test from "node:test";
import assert from "node:assert/strict";
import { connect, createConnectorRemoteSource, type Target } from "../../src/mcp-registry/client/connectors.ts";
import { RegistryStore } from "../../src/mcp-registry/client/store.ts";
import type { RegistryItem, RegistryPage, ConnectorDraft } from "../../src/mcp-registry/contract/registry.ts";

const item: RegistryItem = {
  name: "io.example/example",
  title: "Tools",
  version: "1.2.3",
  description: "",
  unavailable: [],
  options: [
    { kind: "HTTPS", url: "https://example.org/mcp", fields: [] },
    {
      kind: "npm",
      target: "example@1.2.3",
      args: [],
      fields: [{ name: "EXAMPLE_KEY", required: true, secret: true, description: "", initial: "" }],
    },
  ],
};
const search = async () => ({ items: [item] });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { resolve, promise };
}

function fixture(answer: unknown = { ok: true }) {
  const calls: unknown[][] = [];
  let disposed = 0;
  const remote = {
    connectors: {
      async *watchServers(signal: AbortSignal) {
        assert.ok(!signal.aborted);
        yield { available: true, revision: "r12", servers: [{ name: "Example", raw: { other: true } }] };
      },
      async saveServer(...args: unknown[]) {
        calls.push(args);
        // 官方 Remote 的可选 id 仍占第三实参位置；undefined 不写入请求 payload。
        assert.equal(args.length, 3, "saveServer 必须显式接收 draft、revision、id 三个实参");
        return await answer;
      },
    },
    $stream({ open }: { open: (signal: AbortSignal) => AsyncIterable<unknown> }) {
      return {
        async *[Symbol.asyncIterator]() {
          for await (const value of open(new AbortController().signal)) yield { value };
        },
        async dispose() {
          disposed++;
        },
      };
    },
  };
  const store = new RegistryStore({ search, target: (s) => connect(() => remote, s) });
  return { store, calls, remote, disposed: () => disposed };
}

test("从官方订阅只取名字和版本，明确确认后仅新增一次；不会发送行 id 或覆盖已有配置", async () => {
  const { store, calls, disposed } = fixture();
  await store.open(item);
  const form = store.state.get().form!;
  assert.equal(form.name, "example-2");
  assert.deepEqual(form.target?.names, ["Example"]);
  assert.equal(disposed(), 1);
  await store.install();
  assert.equal(calls.length, 0);
  store.edit({ confirmed: true });
  store.edit({ choice: 1 });
  assert.equal(store.state.get().form?.confirmed, false);
  store.edit({ confirmed: true });
  await store.install();
  assert.equal(calls.length, 0);
  store.edit({ values: ["sample"] });
  await store.install();
  assert.equal(calls.length, 0);
  store.edit({ confirmed: true });
  await Promise.all([store.install(), store.install()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 3);
  assert.equal(calls[0][1], "r12");
  assert.equal(calls[0][2], undefined);
  const draft = calls[0][0] as ConnectorDraft;
  assert.deepEqual(draft, {
    name: "example-2",
    transport: "stdio",
    command: "npx",
    args: ["-y", "example@1.2.3"],
    env: [{ key: "EXAMPLE_KEY", value: "sample", secret: true }],
    headers: [],
    url: "",
    auth: "none",
    token: "",
    clientId: "",
    scope: "",
    cwd: "",
  });
  assert.equal(store.state.get().form, undefined);
  assert.equal(store.state.get().installed, "example-2");
});

test("可选连接器作用域支持迟到接入、失效清理和重新接入", async () => {
  let injections = 0;
  let scoped: ((remote: unknown) => void) | undefined;
  const disposers: Array<() => void> = [];
  const getRemote = createConnectorRemoteSource({
    inject(
      dependencies: string[],
      callback: (scope: { remote: unknown; effect: (dispose: () => () => void) => void }) => void,
    ) {
      injections++;
      assert.deepEqual(dependencies, ["remote", "remote.connectors"]);
      scoped = (remote) => callback({ remote, effect: (dispose) => disposers.push(dispose()) });
    },
  });
  assert.equal(await connect(getRemote, new AbortController().signal), undefined);
  const { calls, remote } = fixture();
  scoped!(remote);
  const target = await connect(getRemote, new AbortController().signal);
  assert.ok(target);
  assert.equal(await target.add({} as ConnectorDraft), "saved");
  assert.equal(calls.length, 1);
  scoped!(remote);
  disposers[0]();
  assert.equal(getRemote(), remote);
  disposers[1]();
  assert.equal(getRemote(), undefined);
  scoped!(remote);
  assert.equal(getRemote(), remote);
  assert.equal(injections, 1);
});

test("官方服务缺失或不可用仍可浏览；仅支持查看的条目不启动连接器订阅", async () => {
  let checks = 0;
  const store = new RegistryStore({
    search,
    target: async (signal) => {
      checks++;
      return connect(() => ({}), signal);
    },
  });
  await store.search();
  assert.equal(checks, 0);
  await store.open({ ...item, options: [] });
  assert.equal(checks, 0);
  await store.open(item);
  assert.equal(checks, 1);
  assert.equal(store.state.get().form?.target, undefined);
  store.edit({ confirmed: true });
  await store.install();
  assert.equal(store.state.get().installed, undefined);
  const remote = {
    $stream() {
      return {
        async *[Symbol.asyncIterator]() {
          yield { value: { available: false } };
        },
        async dispose() {},
      };
    },
    connectors: {
      watchServers() {},
      saveServer() {
        assert.fail();
      },
    },
  };
  assert.equal(await connect(() => remote, new AbortController().signal), undefined);
});

test("版本冲突及拒绝不显示上游原始错误、不自动重放且清空敏感值", async () => {
  for (const code of ["conflict", "refused", "unknown"]) {
    const { store, calls } = fixture({ ok: false, error: { code: "connectors/" + code, message: "private-msg" } });
    await store.open(item);
    store.edit({ choice: 1 });
    store.edit({ values: ["sample"] });
    store.edit({ confirmed: true });
    await store.install();
    await store.install();
    const form = store.state.get().form!;
    assert.equal(form.error, code);
    assert.equal(form.confirmed, false);
    assert.equal(calls.length, 1);
    assert.equal(JSON.stringify(form).includes("private-msg"), false);
    assert.equal(JSON.stringify(form).includes("sample"), false);
    if (code !== "refused") assert.equal(form.target, undefined);
  }
});

test("保存结果未知时不重试也不显示成功", async () => {
  const { store, calls } = fixture({
    then() {
      throw new Error("offline");
    },
  });
  await store.open(item);
  store.edit({ confirmed: true });
  await store.install();
  assert.equal(store.state.get().form?.error, "unknown");
  assert.equal(store.state.get().form?.target, undefined);
  assert.equal(store.state.get().installed, undefined);
  assert.equal(calls.length, 1);
});

test("旧搜索不会覆盖新结果；翻页沿用已提交词，去重并阻止相同游标循环", async () => {
  const first = deferred<RegistryPage>();
  const calls: [string, string | undefined, AbortSignal][] = [];
  const store = new RegistryStore({
    target: async () => undefined,
    search: async (q, cursor, s) => {
      calls.push([q, cursor, s]);
      if (calls.length === 1) return first.promise;
      const items = cursor ? [item, { ...item, name: "another" }] : [item];
      return { items, nextCursor: "next" };
    },
  });
  assert.equal(calls.length, 0);
  store.activate();
  store.state.patch({ query: "  new  " });
  await store.search();
  assert.ok(calls[0][2].aborted);
  first.resolve({ items: [] });
  await first.promise;
  store.state.patch({ query: "pending" });
  await store.search(true);
  assert.deepEqual(
    calls.map(([q, c]) => [q, c]),
    [
      ["", undefined],
      ["new", undefined],
      ["new", "next"],
    ],
  );
  assert.equal(store.state.get().list?.items.length, 2);
  assert.equal(store.state.get().list?.nextCursor, undefined);
  store.deactivate();
  store.activate();
  assert.equal(calls.length, 3);
});

test("关闭抽屉或切走时取消查询、销毁表单，迟到的快照不重新打开详情", async () => {
  const waiting = deferred<Target | undefined>();
  const signals: AbortSignal[] = [];
  const store = new RegistryStore({
    search,
    target: async (s) => {
      signals.push(s);
      return waiting.promise;
    },
  });
  const a = store.open(item);
  store.close();
  const b = store.open(item);
  store.deactivate();
  assert.ok(signals.every((s) => s.aborted));
  waiting.resolve(undefined);
  await Promise.all([a, b]);
  assert.equal(store.state.get().form, undefined);
});
