import test from "node:test";
import assert from "node:assert/strict";
import { PromptEditorStore, type PromptEditorAdapter } from "../../../src/presets/client/prompt-editor-store.ts";
import type { PresetPrompt, PresetView } from "../../../src/presets/contract/presets.ts";

test("独立编辑和保存只更新预设副本并通知列表刷新", async () => {
  let stored: PresetPrompt = { enabled: true, content: "A" };
  let refresh = 0;
  const adapter = fakeAdapter(stored, (next) => {
    stored = next;
  });
  const store = new PromptEditorStore(adapter, async () => {
    refresh += 1;
  });
  await store.open(view());
  store.setContent("B");
  store.setEnabled(false);
  assert.equal(store.state.get().dirty, true);
  assert.equal(stored.content, "A");
  const result = await store.save();
  assert.equal(result.ok, true);
  assert.equal(stored.content, "B");
  assert.equal(refresh, 1);
  assert.equal(store.state.get().dirty, false);
  assert.equal(store.state.get().managed, true);
});

test("还原会放弃未保存的预设副本修改", async () => {
  const store = new PromptEditorStore(fakeAdapter({ enabled: true, content: "A" }), async () => {});
  await store.open(view());
  store.setContent("changed");
  store.revert();
  assert.deepEqual(store.state.get().draft, { enabled: true, content: "A" });
  assert.equal(store.state.get().dirty, false);
});

test("旧预设首次打开使用当前内容但标记为未管理", async () => {
  const store = new PromptEditorStore(
    fakeAdapter({ enabled: false, content: "current" }, undefined, false),
    async () => {},
  );
  await store.open(view());
  assert.equal(store.state.get().managed, false);
  assert.deepEqual(store.state.get().draft, { enabled: false, content: "current" });
});

function fakeAdapter(
  initial: PresetPrompt,
  onSave: (next: PresetPrompt) => void = () => {},
  managed = true,
): PromptEditorAdapter {
  return {
    promptContent: async () => ({ prompt: { ...initial }, managed }),
    savePromptContent: async (_id, prompt) => {
      onSave({ ...prompt });
      return {};
    },
  };
}

function view(): PresetView {
  const counts = () => ({ enabled: 0, total: 0, missing: 0 });
  return {
    id: "id",
    name: "工作",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    counts: { prompts: counts(), skills: counts(), mcp: counts() },
    currentMatch: false,
    promptContentDiffers: true,
    promptManaged: true,
  };
}
