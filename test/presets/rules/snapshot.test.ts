import test from "node:test";
import assert from "node:assert/strict";
import { captureEnabled, presetView } from "../../../src/presets/rules/snapshot.ts";
import type { PresetItems, StoredPreset } from "../../../src/presets/contract/presets.ts";

test("快照只记录启用 ID，并排序去重", () => {
  const items: PresetItems = {
    prompts: [{ id: "p", label: "p", enabled: true }],
    skills: [
      { id: "s2", label: "s2", enabled: true },
      { id: "s1", label: "s1", enabled: true },
      { id: "s2", label: "s2", enabled: true },
      { id: "off", label: "off", enabled: false },
    ],
    mcp: [],
  };
  assert.deepEqual(captureEnabled(items), { prompts: ["p"], skills: ["s1", "s2"], mcp: [] });
});

test("内容预设同时比较正文和启用状态", () => {
  const preset: StoredPreset = {
    id: "id",
    name: "工作",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    enabled: { prompts: [], skills: [], mcp: [] },
    prompt: { enabled: true, content: "A" },
  };
  const items: PresetItems = { prompts: [], skills: [], mcp: [] };
  const different = presetView(preset, items, { enabled: true, content: "B" });
  assert.equal(different.currentMatch, false);
  assert.equal(different.promptContentDiffers, true);
  const same = presetView(preset, items, { enabled: true, content: "A" });
  assert.equal(same.currentMatch, true);
  assert.equal(same.promptContentDiffers, false);
});

test("未记录的新项目关闭才算匹配，缺失记录跳过并计数", () => {
  const preset: StoredPreset = {
    id: "id",
    name: "工作",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    enabled: { prompts: ["missing"], skills: ["s1"], mcp: [] },
  };
  const items: PresetItems = {
    prompts: [],
    skills: [
      { id: "s1", label: "s1", enabled: true },
      { id: "new", label: "new", enabled: false },
    ],
    mcp: [],
  };
  const view = presetView(preset, items);
  assert.equal(view.currentMatch, true);
  assert.equal(view.counts.prompts.missing, 1);
  items.skills[1]!.enabled = true;
  assert.equal(presetView(preset, items).currentMatch, false);
});
