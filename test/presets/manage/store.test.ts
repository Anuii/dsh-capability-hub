import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPresetsStore } from "../../../src/presets/manage/store.ts";
import type { StoredPreset } from "../../../src/presets/contract/presets.ts";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

test("预设原子落盘并可在重开后读取，ID 排序去重", async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), "hub-presets-store-"));
  t.after(() => cleanupRoot(root));
  const store = createPresetsStore(root, logger);
  await store.save((draft) => draft.presets.push(preset()));
  const reopened = createPresetsStore(root, logger);
  await reopened.ready();
  assert.deepEqual(reopened.get().presets[0]?.enabled.skills, ["s1", "s2"]);
  const text = await fs.readFile(join(root, "presets", "presets.json"), "utf8");
  assert.equal(JSON.parse(text).version, 2);
});

test("version 1 文件读取后在下一次保存时升级为 version 2", async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), "hub-presets-migrate-"));
  t.after(() => cleanupRoot(root));
  await fs.mkdir(join(root, "presets"), { recursive: true });
  const file = join(root, "presets", "presets.json");
  await fs.writeFile(file, JSON.stringify({ version: 1, presets: [preset()] }), "utf8");
  const store = createPresetsStore(root, logger);
  await store.ready();
  assert.equal(store.get().version, 2);
  await store.save((draft) => {
    draft.presets[0]!.name = "迁移";
  });
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).version, 2);
});

test("损坏文件先备份再按空配置启动", async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), "hub-presets-corrupt-"));
  t.after(() => cleanupRoot(root));
  await fs.mkdir(join(root, "presets"), { recursive: true });
  await fs.writeFile(join(root, "presets", "presets.json"), "not json", "utf8");
  const store = createPresetsStore(root, logger, {
    now: () => new Date("2026-01-01T00:00:00Z"),
    id: () => "abcdefgh-id",
  });
  await store.ready();
  assert.deepEqual(store.get().presets, []);
  assert.equal(store.warnings.length, 1);
  const files = await fs.readdir(join(root, "presets"));
  assert.equal(
    files.some((name) => name.startsWith("presets.json.corrupt-")),
    true,
  );
});

function preset(): StoredPreset {
  return {
    id: "id",
    name: "工作",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    enabled: { prompts: [], skills: ["s2", "s1", "s2"], mcp: [] },
  };
}

async function cleanupRoot(root: string): Promise<void> {
  const resolved = await fs.realpath(root);
  const dir = join(resolved, "presets");
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) throw new Error("测试清理遇到意外目录");
    const target = join(dir, entry.name);
    await fs.lstat(target);
    await fs.unlink(target);
  }
  await fs.rmdir(dir);
  await fs.rmdir(resolved);
}
