import test from "node:test";
import assert from "node:assert/strict";
import {
  createMcpPresetAdapter,
  createPromptContentAdapter,
  createPromptPresetAdapter,
  createSkillPresetAdapter,
} from "../../../src/platform/host/preset-adapters.ts";
import type { PromptsFilesImpl } from "../../../src/prompts/files/api.ts";
import type { SkillsLocalApi } from "../../../src/skills/contract/local.ts";
import type { McpStore } from "../../../src/mcp/config/store.ts";
import { toEffectiveConfig } from "../../../src/mcp/config/schema.ts";
import type { RawMcpConfigFile } from "../../../src/mcp/contract/config.ts";

test("提示词适配器只读写全局层，项目层完全不动", async () => {
  const global = { id: "global", displayPath: "global", disabled: false };
  const project = { id: "project", displayPath: "project", disabled: false };
  const changed: string[] = [];
  const prompts = {
    list: async () => ({
      layers: [
        { scope: "global", files: [global] },
        { scope: "project", files: [project] },
      ],
    }),
    setEnabled: async (id: string, enabled: boolean) => {
      changed.push(id + ":" + String(enabled));
      global.disabled = !enabled;
      return { file: global };
    },
  } as unknown as PromptsFilesImpl;
  const adapter = createPromptPresetAdapter(prompts);
  assert.deepEqual(
    (await adapter.list()).map((item) => item.id),
    ["global"],
  );
  await adapter.apply([]);
  assert.deepEqual(changed, ["global:false"]);
});

test("技能适配器只管理可安全改写的用户根，排除内置、项目和只读项", async () => {
  const skills = [
    skill("user-agents:a", "user-agents", true, true),
    skill("user-dsh:b", "user-dsh", true, true),
    skill("user-dsh:unsafe", "user-dsh", true, false),
    skill("user-agents:readonly", "user-agents", false, true),
    skill("project-agents:p", "project-agents", true, true),
    skill("bundled:builtin", "bundled", false, true),
  ];
  const changed: string[] = [];
  const api = {
    list: async () => ({ skills, roots: [], warnings: [] }),
    setEnabledBatch: async (changes: { id: string; enabled: boolean }[]) => {
      for (const { id, enabled } of changes) changed.push(id + ":" + String(enabled));
      return [];
    },
  } as unknown as SkillsLocalApi;
  const adapter = createSkillPresetAdapter(api);
  assert.deepEqual(
    (await adapter.list()).map((item) => item.id),
    ["user-agents:a", "user-dsh:b"],
  );
  await adapter.apply(["user-agents:a"]);
  assert.deepEqual(changed, ["user-dsh:b:false"]);
});

test("预设只提交变化的技能，保留失败项原始名称和明细", async () => {
  const skills = ["a", "b", "c"].map((key) => ({
    ...skill("user-agents:" + key, "user-agents", true, true),
    name: key,
  }));
  const adapter = createSkillPresetAdapter({
    list: async () => ({ skills, roots: [], warnings: [] }),
    setEnabledBatch: async (changes: { id: string; enabled: boolean }[]) => {
      assert.deepEqual(changes, [
        { id: "user-agents:a", enabled: false },
        { id: "user-agents:c", enabled: false },
      ]);
      return [{ id: "user-agents:c", message: "已移走" }];
    },
  } as unknown as SkillsLocalApi);
  assert.deepEqual(await adapter.apply(["user-agents:b"]), [{ id: "user-agents:c", label: "c", message: "已移走" }]);
});

test("MCP 适配器一次保存全部启停，保留秘密字段和其他配置", async () => {
  const raw: RawMcpConfigFile = {
    version: 1,
    servers: [
      { serverName: "a", transport: "stdio", command: "node", env: { TOKEN: "a-secret" } },
      {
        serverName: "b",
        transport: "streamable-http",
        url: "https://example.invalid",
        headers: { Authorization: "b-secret" },
      },
    ],
  };
  let saves = 0;
  const store = {
    ready: async () => {},
    get: () => toEffectiveConfig(raw),
    save: async (mutator: (draft: RawMcpConfigFile) => void) => {
      saves += 1;
      mutator(raw);
    },
  } as unknown as McpStore;
  const adapter = createMcpPresetAdapter(store);
  await adapter.apply(["a"]);
  assert.equal(saves, 1);
  assert.equal(raw.servers[0]?.disabled, undefined);
  assert.equal(raw.servers[1]?.disabled, true);
  assert.equal(raw.servers[0]?.env?.TOKEN, "a-secret");
  assert.equal(raw.servers[1]?.headers?.Authorization, "b-secret");
});

test("提示词内容适配器应用时才写正文，并沿用当前版本和启停", async () => {
  const file = { id: "global", disabled: false, version: "v1" };
  let content = "old";
  const saved: Array<{ baseVersion: string; content: string }> = [];
  const prompts = promptContentFixture(
    file,
    () => content,
    (next) => {
      content = next;
    },
    saved,
  );
  const adapter = createPromptContentAdapter(prompts);
  assert.deepEqual(await adapter.capture(), { enabled: true, content: "old" });
  await adapter.apply({ enabled: false, content: "new" });
  assert.deepEqual(saved, [{ baseVersion: "v1", content: "new" }]);
  assert.equal(content, "new");
  assert.equal(file.disabled, true);
});

test("缺失文件时按需创建，空正文且停用则不创建", async () => {
  const file = { id: "global", disabled: false, version: "v1" };
  let exists = false;
  let content = "";
  let creates = 0;
  const prompts = promptContentFixture(
    file,
    () => content,
    (next) => {
      content = next;
    },
    [],
    () => {
      exists = true;
      creates += 1;
    },
    () => exists,
  );
  const adapter = createPromptContentAdapter(prompts);
  await adapter.apply({ enabled: false, content: "" });
  assert.equal(creates, 0);
  await adapter.apply({ enabled: false, content: "created" });
  assert.equal(creates, 1);
  assert.equal(content, "created");
  assert.equal(file.disabled, true);
});

function promptContentFixture(
  file: { id: string; disabled: boolean; version: string },
  readContent: () => string,
  writeContent: (content: string) => void,
  saved: Array<{ baseVersion: string; content: string }>,
  onCreate?: () => void,
  exists: () => boolean = () => true,
): PromptsFilesImpl {
  return {
    list: async () => ({ layers: [{ scope: "global", files: exists() ? [file] : [] }] }),
    view: async () => ({ file, content: readContent() }),
    create: async () => {
      onCreate?.();
      return { file };
    },
    save: async (input: { content: string; baseVersion: string }) => {
      saved.push({ content: input.content, baseVersion: input.baseVersion });
      writeContent(input.content);
      return { file };
    },
    setEnabled: async (_id: string, enabled: boolean) => {
      file.disabled = !enabled;
      return { file };
    },
  } as unknown as PromptsFilesImpl;
}

function skill(id: string, rootId: string, writable: boolean, safeToToggle: boolean) {
  return {
    id,
    rootId,
    dirName: id,
    path: id,
    writable,
    modelInvocationDisabled: false,
    userInvocable: null,
    loadable: true,
    modelVisible: true,
    diagnostics: [],
    format: { eol: "lf", bom: false, safeToToggle },
    extraKeys: [],
    mtimeMs: 0,
  };
}
