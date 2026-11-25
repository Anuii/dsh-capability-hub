import test from "node:test";
import assert from "node:assert/strict";
import { PresetsClientStore, type PresetsAdapter } from "../../../src/presets/client/presets-store.ts";
import { presetSubtitle } from "../../../src/presets/client/view-model.ts";
import type { PresetView } from "../../../src/presets/contract/presets.ts";

test("客户端创建后刷新列表并发出提示", async () => {
  const stored: PresetView[] = [];
  let loads = 0;
  const adapter = fakeAdapter(stored, () => {
    loads += 1;
  });
  const store = new PresetsClientStore(adapter);
  const result = await store.create("工作");
  assert.equal(result.ok, true);
  assert.equal(stored.length, 1);
  assert.equal(loads, 1);
  assert.match(store.state.get().notice?.text ?? "", /工作/);
});

test("应用部分失败会保留失败明细供页面显示", async () => {
  const stored = [view("id", "工作")];
  const adapter = fakeAdapter(stored);
  adapter.apply = async () => ({
    preset: stored[0]!,
    failures: [{ category: "skills", id: "s1", label: "技能一", message: "失败" }],
  });
  const store = new PresetsClientStore(adapter);
  const result = await store.apply("id", "工作");
  assert.equal(result.ok, true);
  assert.equal(store.state.get().failures.length, 1);
  assert.equal(store.state.get().notice, undefined);
});

test("整次应用请求失败会写入页面错误横幅状态", async () => {
  const adapter = fakeAdapter([view("id", "工作")]);
  adapter.apply = async () => {
    throw new Error("模拟请求失败");
  };
  const store = new PresetsClientStore(adapter);
  const result = await store.apply("id", "工作");
  assert.equal(result.ok, false);
  assert.match(store.state.get().error ?? "", /模拟请求失败/);
});

test("行摘要显示三类开启数和缺失记录", () => {
  const preset = view("id", "工作");
  preset.counts.prompts.enabled = 1;
  preset.counts.skills.enabled = 2;
  preset.counts.mcp.enabled = 3;
  preset.counts.mcp.missing = 1;
  assert.match(presetSubtitle(preset), /提示词开启 1/);
  assert.match(presetSubtitle(preset), /1 条记录已不存在/);
});

function fakeAdapter(stored: PresetView[], onLoad?: () => void): PresetsAdapter {
  return {
    list: async () => {
      onLoad?.();
      return { presets: [...stored], warnings: [] };
    },
    create: async (name) => {
      const preset = view("id", name);
      stored.push(preset);
      return { preset };
    },
    overwrite: async (id) => ({ preset: stored.find((item) => item.id === id)! }),
    rename: async (id, name) => {
      const preset = stored.find((item) => item.id === id)!;
      preset.name = name;
      return { preset };
    },
    remove: async (id) => {
      const index = stored.findIndex((item) => item.id === id);
      if (index >= 0) stored.splice(index, 1);
      return {};
    },
    apply: async (id) => ({ preset: stored.find((item) => item.id === id)!, failures: [] }),
  };
}

function view(id: string, name: string): PresetView {
  const counts = () => ({ enabled: 0, total: 0, missing: 0 });
  return {
    id,
    name,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    counts: { prompts: counts(), skills: counts(), mcp: counts() },
    currentMatch: true,
    promptContentDiffers: false,
    promptManaged: false,
  };
}
