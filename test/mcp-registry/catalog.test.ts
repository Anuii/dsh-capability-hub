import test from "node:test";
import assert from "node:assert/strict";
import { createRegistryModule } from "../../src/mcp-registry/remote/module.ts";
import { registryPage } from "../../src/mcp-registry/rules/catalog.ts";
import { prepare, inputs, suggestName } from "../../src/mcp-registry/rules/draft.ts";

const pkg = { registryType: "npm", identifier: "@example/tools", version: "1.4.2", transport: { type: "stdio" } };
const remote = { type: "streamable-http", url: "https://tools.example.org/mcp" };
const server = { name: "io.example/tools", version: "2.0.0", remotes: [remote], packages: [pkg] };
const signal = new AbortController().signal;
const page = (data: object) => registryPage({ servers: [{ server: { ...server, ...data } }] }).items[0];
function query(request: typeof fetch, params: Record<string, string> = {}) {
  return createRegistryModule(request).routes["GET mcp-registry/search"]({ query: params, body: undefined, signal });
}

test("目录通过固定 HTTPS 地址只读查询 latest，中文、特殊字符和游标按参数编码", async () => {
  const q = " 云 &x=abc ";
  const cursor = "io.example/tool:1+5";
  const data = { servers: [{ server }], metadata: { nextCursor: "next" } };
  const got = await query(
    async (target, init) => {
      const url = new URL(String(target));
      assert.equal(url.origin + url.pathname, "https://registry.modelcontextprotocol.io/v0.1/servers");
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        search: q.trim(),
        version: "latest",
        limit: "20",
        cursor,
      });
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      assert.equal(init?.body, undefined);
      return Response.json(data);
    },
    { q, cursor },
  );
  assert.deepEqual(got, registryPage(data));
});

test("目录首屏不发空查询，只展示启用且为最新版的条目", async () => {
  const inactive = (meta: object) => ({ server, _meta: { "io.modelcontextprotocol.registry/official": meta } });
  const data = {
    servers: [
      null,
      {},
      { server },
      inactive({ status: "deleted" }),
      inactive({ status: "deprecated" }),
      inactive({ isLatest: false }),
    ],
  };
  const got = await query(async (url) => {
    assert.equal(new URL(String(url)).searchParams.has("search"), false);
    return Response.json(data);
  });
  assert.deepEqual(got, { items: [page({})], nextCursor: undefined });
});

test("上游限流、网络失败、非 JSON、响应过大和超长输入有明确错误码", async () => {
  await assert.rejects(
    query(async () => new Response(null, { status: 429 })),
    { code: "RATE_LIMITED" },
  );
  for (const response of [
    new Response(null, { status: 500 }),
    new Response("bad"),
    Response.json({}),
    new Response("x".repeat(2 * 1024 * 1024 + 1)),
  ]) {
    await assert.rejects(
      query(async () => response),
      { code: "UPSTREAM" },
    );
  }
  await assert.rejects(
    query(async () => {
      throw new Error("offline");
    }),
    { code: "UPSTREAM" },
  );
  await assert.rejects(
    query(async () => assert.fail(), { q: "q".repeat(201) }),
    { code: "BAD_REQUEST" },
  );
});

test("同一条目可选择 HTTPS 和锁定包版本的本地方式，不能把登记版本当包版本", () => {
  const item = page({
    packages: [
      pkg,
      { ...pkg, registryType: "pypi", identifier: "example-tools" },
      { ...pkg, registryType: "oci", identifier: "ghcr.io/example/tools:1.0" },
    ],
  });
  const plans = item.options.map((o) => prepare(o, "tools", [], []));
  assert.deepEqual(
    plans.map((p) => p.preview),
    [
      remote.url,
      "npx -y @example/tools@1.4.2",
      "uvx example-tools==1.4.2",
      "docker run -i --rm ghcr.io/example/tools:1.0",
    ],
  );
  assert.deepEqual(plans[0].draft.env, []);
  assert.equal(plans[0].draft.transport, "streamable-http");
  assert.equal(plans[1].draft.transport, "stdio");
  assert.equal(plans[1].draft.url, "");
});

test("可填必填位置参数，固定命名参数逐项传递；Docker 不把环境变量值写入命令", () => {
  const option = page({
    remotes: [],
    packages: [
      {
        ...pkg,
        registryType: "oci",
        identifier: "example/tools",
        environmentVariables: [{ name: "USER_TOKEN", isRequired: true }],
        packageArguments: [
          { type: "named", name: "--mode", value: "read" },
          { type: "positional", valueHint: "path", isRequired: true },
        ],
      },
    ],
  }).options[0];
  assert.equal(prepare(option, "tools", [], []).error, "required");
  const p = prepare(option, "tools", ["dummy", "two words"], []);
  assert.equal(p.error, undefined);
  assert.equal(p.preview.includes("dummy"), false);
  assert.deepEqual(p.draft.args, [
    "run",
    "-i",
    "--rm",
    "-e",
    "USER_TOKEN",
    "example/tools:1.4.2",
    "--mode",
    "read",
    "two words",
  ]);
  assert.deepEqual(p.draft.env, [{ key: "USER_TOKEN", value: "dummy", secret: true }]);
});

test("凭据留空、选填空项省略；服务器命名和凭据引用都不能冲突", () => {
  const option = page({
    remotes: [
      { ...remote, headers: [{ name: "Authorization", value: "Bearer {key}", isSecret: true }, { name: "X-Local" }] },
    ],
  }).options[0];
  assert.equal(inputs(option)[0].initial, "");
  assert.equal(inputs(option)[0].bearer, true);
  assert.equal(JSON.stringify(option).includes("{key}"), false);
  assert.equal(prepare(option, "tools", ["demo"], []).error, "bearer");
  const saved = prepare(option, "tools", ["Bearer demo"], []);
  assert.deepEqual(saved.draft.headers, [{ key: "Authorization", value: "Bearer demo", secret: true }]);
  assert.equal(saved.preview, remote.url);
  assert.equal(suggestName("io.example/tools-mcp", ["TOOLS_MCP"]), "tools-mcp-2");
  assert.equal(suggestName("io.example/" + "a".repeat(60), ["a".repeat(32)]).length, 32);
  assert.equal(prepare(option, "bad/name", [], []).error, "name");
  assert.equal(prepare(option, "tools-mcp", [], ["Tools_Mcp"]).error, "duplicate");
  assert.equal(prepare(option, "tools", ["${credential:DEMO}"], []).error, "invalid");
  assert.equal(prepare(option, "tools", ["one\r\ntwo"], []).error, "invalid");
});

test("不支持的协议、动态启动方式、非公开地址及异常包不能变成可确认草稿", () => {
  const entry = page({
    remotes: [
      { ...remote, type: "sse" },
      ...[
        "http://example.org",
        "https://localhost/mcp",
        "https://127.0.0.1/mcp",
        "https://{region}.example.org/",
        "https://user@example.org/",
        "https://example.org/${credential:DEMO}",
      ].map((url) => ({ ...remote, url })),
      { ...remote, headers: [{ name: "__jsExpr" }] },
      { ...remote, headers: [{ name: "X-a" }, { name: "X_A" }] },
    ],
    packages: [
      { ...pkg, registryType: "mcpb" },
      { ...pkg, version: "" },
      { ...pkg, identifier: "-other" },
      { ...pkg, registryBaseUrl: "https://elsewhere.example.org" },
      { ...pkg, runtimeHint: "custom" },
      { ...pkg, runtimeArguments: [{}] },
      { ...pkg, runtimeHint: "npx", runtimeArguments: [{ type: "positional", value: "--other" }] },
      { ...pkg, environmentVariables: [{ name: "Path", value: "x" }] },
      { ...pkg, environmentVariables: [{ name: "NODE_OPTIONS" }] },
      { ...pkg, packageArguments: [{ type: "positional", isSecret: true }] },
    ],
  });
  assert.equal(entry.options.length, 0);
  assert.ok(entry.unavailable.includes("sse"));
  assert.ok(entry.unavailable.includes("mcpb"));
});

test("标准 npx 提示不会重复添加 -y，布尔参数只按选择传开关", () => {
  const option = page({
    remotes: [],
    packages: [
      {
        ...pkg,
        runtimeHint: "npx",
        runtimeArguments: [{ type: "positional", value: "-y" }],
        packageArguments: [
          { type: "named", name: "--read-only", format: "boolean" },
          { type: "positional", valueHint: "path" },
        ],
      },
    ],
  }).options[0];
  const data = inputs(option).map((f) => f.initial);
  assert.equal(prepare(option, "tools", data, []).preview, "npx -y @example/tools@1.4.2");
  assert.deepEqual(prepare(option, "tools", ["true", "my docs"], []).draft.args, [
    "-y",
    "@example/tools@1.4.2",
    "--read-only",
    "my docs",
  ]);
});

test("模板内的凭据标记同样生效，不向前端透传其默认内容", () => {
  const item = page({
    remotes: [{ ...remote, headers: [{ name: "X-Tools", value: "demo {id}", variables: { id: { isSecret: true } } }] }],
  });
  const [field] = inputs(item.options[0]);
  assert.equal(field.secret, true);
  assert.equal(field.required, true);
  assert.equal(JSON.stringify(item).includes("demo"), false);
});
