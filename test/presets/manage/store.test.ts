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
  await store.save((draft) => draft.push(preset()));
  const reopened = createPresetsStore(root, logger);
  await reopened.ready();
  assert.deepEqual(reopened.get()[0]?.enabled.skills, ["s1", "s2"]);
  const text = await fs.readFile(join(root, "presets", "presets.v3.json"), "utf8");
  assert.equal(JSON.parse(text).version, 3);
  assert.deepEqual(await fs.readdir(join(root, "presets")), ["presets.v3.json"]);
});

for (const version of [1, 2]) {
  test(`旧版 v${version} 预设忽略 MCP 启停，读取不改文件，保存时只写现有类别`, async (t) => {
    const root = await fs.mkdtemp(join(tmpdir(), "hub-presets-migrate-"));
    t.after(() => cleanupRoot(root));
    await fs.mkdir(join(root, "presets"), { recursive: true });
    const file = join(root, "presets", "presets.json");
    const enabled = { ...preset().enabled, mcp: ["legacy-server"] };
    const prompt = version === 2 ? { enabled: true, content: "旧提示词" } : undefined;
    const text = JSON.stringify({ version, presets: [{ ...preset(), enabled, prompt }] });
    await fs.writeFile(file, text, "utf8");
    const store = createPresetsStore(root, logger);
    await store.ready();
    assert.deepEqual(await fs.readdir(join(root, "presets")), ["presets.json"]);
    assert.deepEqual(store.warnings, []);
    assert.equal(await fs.readFile(file, "utf8"), text);
    assert.deepEqual(store.get()[0]?.enabled, { prompts: [], skills: ["s1", "s2"] });
    await store.save((draft) => {
      draft[0]!.name = "迁移";
    });
    assert.equal(await fs.readFile(file, "utf8"), text);
    const saved = JSON.parse(await fs.readFile(join(root, "presets", "presets.v3.json"), "utf8"));
    assert.equal(saved.version, 3);
    assert.deepEqual(saved.presets[0].enabled, { prompts: [], skills: ["s1", "s2"] });
    assert.deepEqual(saved.presets[0].prompt, prompt);
    const reopened = createPresetsStore(root, logger);
    await reopened.ready();
    assert.equal(reopened.get()[0]?.name, "迁移");
    await reopened.save((presets) => presets.splice(0));
    const empty = createPresetsStore(root, logger);
    await empty.ready();
    assert.deepEqual(empty.get(), []);
    assert.equal(await fs.readFile(file, "utf8"), text);
  });
}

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
  assert.deepEqual(store.get(), []);
  assert.equal(store.warnings.length, 1);
  const files = await fs.readdir(join(root, "presets"));
  assert.equal(
    files.some((name) => name.startsWith("presets.json.corrupt-")),
    true,
  );
});

test("新版预设损坏时保留备份，重启也不重新导入旧数据", async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), "hub-presets-recover-"));
  t.after(() => cleanupRoot(root));
  const dir = join(root, "presets");
  await fs.mkdir(dir);
  const legacy = JSON.stringify({ version: 2, presets: [preset()] });
  await fs.writeFile(join(dir, "presets.json"), legacy);
  await fs.writeFile(join(dir, "presets.v3.json"), "broken");
  const store = createPresetsStore(root, logger);
  await store.ready();
  assert.equal(store.warnings.length, 1);
  const backup = (await fs.readdir(dir)).find((name) => name.startsWith("presets.v3.json.corrupt-"));
  assert.ok(backup);
  assert.equal(await fs.readFile(join(dir, backup), "utf8"), "broken");
  assert.equal(await fs.readFile(join(dir, "presets.json"), "utf8"), legacy);
  const reopened = createPresetsStore(root, logger);
  await reopened.ready();
  assert.deepEqual(reopened.get(), []);
  assert.deepEqual(reopened.warnings, []);
});

function preset(): StoredPreset {
  return {
    id: "id",
    name: "工作",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    enabled: { prompts: [], skills: ["s2", "s1", "s2"] },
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
