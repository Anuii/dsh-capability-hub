import test from "node:test";
import assert from "node:assert/strict";
import { createPresetsManageModule } from "../../../src/presets/manage/module.ts";
import type { PresetsStore } from "../../../src/presets/manage/store.ts";
import type {
  PresetAdapters,
  PresetApplyResult,
  PresetCategory,
  PresetItems,
  PresetPrompt,
  PresetPromptContentAdapter,
  PresetPromptContentResult,
  PresetResult,
  PresetsFile,
  PresetsListResult,
} from "../../../src/presets/contract/presets.ts";
import type { HubContext, RouteHandler } from "../../../src/platform/contract/host.ts";

class MemoryStore implements PresetsStore {
  readonly path = "memory";
  readonly warnings: string[] = [];
  private file: PresetsFile = { version: 2, presets: [] };
  async ready(): Promise<void> {}
  get(): PresetsFile {
    return this.file;
  }
  async save(mutator: (draft: PresetsFile) => void): Promise<void> {
    const draft = structuredClone(this.file);
    mutator(draft);
    this.file = draft;
  }
}

test("六条路由可保存并恢复，新增未记录项一律关闭", async () => {
  const items = fixtureItems();
  const harness = makeHarness(items);
  const created = await call<PresetResult>(harness.routes["POST presets/create"]!, { name: "正常工作" });
  assert.deepEqual(harness.store.get().presets[0]?.enabled, { prompts: ["p1"], skills: ["s1"], mcp: ["m1"] });
  setAll(items, false);
  items.skills.push({ id: "s2", label: "s2", enabled: true });
  items.mcp.push({ id: "m2", label: "m2", enabled: true });
  const applied = await call<PresetApplyResult>(harness.routes["POST presets/apply"]!, { id: created.preset.id });
  assert.equal(applied.failures.length, 0);
  assert.equal(applied.preset.currentMatch, true);
  assert.deepEqual(enabled(items), { prompts: ["p1"], skills: ["s1"], mcp: ["m1"] });
});

test("覆盖、重命名、删除和列表都使用同一份持久化记录", async () => {
  const items = fixtureItems();
  const harness = makeHarness(items);
  const created = await call<PresetResult>(harness.routes["POST presets/create"]!, { name: "旧名字" });
  setAll(items, false);
  await call(harness.routes["POST presets/overwrite"]!, { id: created.preset.id });
  await call(harness.routes["POST presets/rename"]!, { id: created.preset.id, name: "新名字" });
  const list = await call<PresetsListResult>(harness.routes["GET presets/list"]!, undefined);
  assert.equal(list.presets[0]?.name, "新名字");
  assert.equal(list.presets[0]?.currentMatch, true);
  await call(harness.routes["POST presets/delete"]!, { id: created.preset.id });
  assert.deepEqual(harness.store.get().presets, []);
});

test("名称空白、超长和大小写重复都会被拒绝", async () => {
  const harness = makeHarness(fixtureItems());
  await assert.rejects(call(harness.routes["POST presets/create"]!, { name: " " }), /不能为空/);
  await assert.rejects(call(harness.routes["POST presets/create"]!, { name: "x".repeat(41) }), /40/);
  await call(harness.routes["POST presets/create"]!, { name: "Work" });
  await assert.rejects(call(harness.routes["POST presets/create"]!, { name: "work" }), /已经存在/);
});

test("单项失败会返回明细，未成功的项目不会显示当前匹配", async () => {
  const items = fixtureItems();
  const harness = makeHarness(items, new Set(["skills:s1"]));
  const created = await call<PresetResult>(harness.routes["POST presets/create"]!, { name: "工作" });
  items.skills[0]!.enabled = false;
  const result = await call<PresetApplyResult>(harness.routes["POST presets/apply"]!, { id: created.preset.id });
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0]?.id, "s1");
  assert.equal(result.preset.currentMatch, false);
});

test("提示词可独立编辑，应用才写回且不创建 temp", async () => {
  const harness = makeHarness(fixtureItems());
  const created = await call<PresetResult>(harness.routes["POST presets/create"]!, { name: "工作" });
  const edited = await call<PresetResult>(harness.routes["POST presets/prompt-content"]!, {
    id: created.preset.id,
    enabled: true,
    content: "scene-b",
  });
  assert.equal(edited.preset.promptContentDiffers, true);
  assert.equal(harness.promptContent.current.content, "initial");
  const read = await call<PresetPromptContentResult>(harness.routes["GET presets/prompt-content"]!, undefined, {
    id: created.preset.id,
  });
  assert.deepEqual(read, { prompt: { enabled: true, content: "scene-b" }, managed: true });
  await call(harness.routes["POST presets/apply"]!, { id: created.preset.id });
  assert.equal(harness.promptContent.current.content, "scene-b");
  assert.equal(
    harness.store.get().presets.some((preset) => preset.name === "temp"),
    false,
  );
});

test("version 1 旧预设只恢复启停，不写提示词正文", async () => {
  const harness = makeHarness(fixtureItems());
  harness.store.get().presets.push({
    id: "legacy",
    name: "旧预设",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    enabled: { prompts: ["p1"], skills: ["s1"], mcp: ["m1"] },
  });
  const read = await call<PresetPromptContentResult>(harness.routes["GET presets/prompt-content"]!, undefined, {
    id: "legacy",
  });
  assert.equal(read.managed, false);
  await call(harness.routes["POST presets/apply"]!, { id: "legacy" });
  assert.equal(harness.promptContent.applications, 0);
  assert.equal(harness.promptContent.current.content, "initial");
});

test("并发应用被串行化", async () => {
  const items = fixtureItems();
  let active = 0;
  let maximum = 0;
  const harness = makeHarness(items, new Set(), async (category) => {
    if (category !== "skills") return;
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
  });
  const created = await call<PresetResult>(harness.routes["POST presets/create"]!, { name: "工作" });
  await Promise.all([
    call(harness.routes["POST presets/apply"]!, { id: created.preset.id }),
    call(harness.routes["POST presets/apply"]!, { id: created.preset.id }),
  ]);
  assert.equal(maximum, 1);
});

function makeHarness(
  items: PresetItems,
  failures = new Set<string>(),
  beforeApply?: (category: PresetCategory) => Promise<void>,
) {
  const store = new MemoryStore();
  const adapters = makeAdapters(items, failures, beforeApply);
  const promptContent = fakePromptContent(items);
  const ctx = { hubHome: "unused", logger: { debug() {}, info() {}, warn() {}, error() {} } } as HubContext;
  const module = createPresetsManageModule(ctx, {
    adapters,
    promptContent,
    store,
    now: () => new Date("2026-01-01"),
    id: () => "preset-id",
  });
  return { routes: module.routes, store, promptContent };
}

interface FakePromptContent extends PresetPromptContentAdapter {
  current: PresetPrompt;
  applications: number;
}

function fakePromptContent(items: PresetItems): FakePromptContent {
  const adapter: FakePromptContent = {
    current: { enabled: true, content: "initial" },
    applications: 0,
    async capture() {
      return adapter.current;
    },
    async apply(prompt) {
      adapter.applications += 1;
      adapter.current = { ...prompt };
      for (const item of items.prompts) item.enabled = prompt.enabled;
      return [];
    },
  };
  return adapter;
}

function makeAdapters(
  items: PresetItems,
  failures: Set<string>,
  beforeApply?: (category: PresetCategory) => Promise<void>,
): PresetAdapters {
  const adapter = (category: PresetCategory) => ({
    list: async () => items[category],
    apply: async (enabledIds: readonly string[]) => {
      await beforeApply?.(category);
      const enabled = new Set(enabledIds);
      const failed = [];
      for (const item of items[category]) {
        if (failures.has(category + ":" + item.id)) {
          failed.push({ id: item.id, label: item.label, message: "模拟失败" });
        } else item.enabled = enabled.has(item.id);
      }
      return failed;
    },
  });
  return { prompts: adapter("prompts"), skills: adapter("skills"), mcp: adapter("mcp") };
}

function fixtureItems(): PresetItems {
  return {
    prompts: [{ id: "p1", label: "p1", enabled: true }],
    skills: [{ id: "s1", label: "s1", enabled: true }],
    mcp: [{ id: "m1", label: "m1", enabled: true }],
  };
}

function setAll(items: PresetItems, enabled: boolean): void {
  for (const list of Object.values(items)) for (const item of list) item.enabled = enabled;
}

function enabled(items: PresetItems): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(items).map(([key, list]) => [key, list.filter((item) => item.enabled).map((item) => item.id)]),
  );
}

async function call<T>(handler: RouteHandler, body: unknown, query: Record<string, string> = {}): Promise<T> {
  return (await handler({ query, body, signal: new AbortController().signal })) as T;
}
