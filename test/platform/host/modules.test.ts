import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as YAML from "yaml";
import {
  createFeatureModuleEntries,
  bindSkillLockStash,
  ModuleRegistry,
  type ModuleEntry,
} from "../../../src/platform/host/modules.ts";
import type { HubContext, HubLogger } from "../../../src/platform/contract/host.ts";

function recordingLogger(): HubLogger & { lines: string[] } {
  const lines: string[] = [];
  const push =
    (level: string) =>
    (...args: unknown[]) => {
      lines.push(level + " " + args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    };
  return { lines, debug: push("debug"), info: push("info"), warn: push("warn"), error: push("error") };
}

/** 只填模块真正会用到的字段，其余按 never 占位（这些分支不碰它们）。 */
function makeCtx(hubHome: string, logger: HubLogger): HubContext {
  return {
    homeDir: hubHome,
    dshHome: hubHome,
    hubHome,
    profileName: "test",
    logger,
    customSkillDirs: [],
  };
}

function entryNamed(entries: ModuleEntry[], name: string): ModuleEntry {
  const entry = entries.find((item) => item.name === name);
  assert.ok(entry !== undefined, "接线表里应该有 " + name);
  return entry;
}

describe("host modules: 依赖缺失时的降级", () => {
  it("prompts-files 不依赖任何其他模块：技能与预设都降级时它照常起来并注册 8 条路由", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "host-modules-test-"));
    const logger = recordingLogger();
    try {
      const entries = createFeatureModuleEntries({
        yaml: { status: "failed", message: "测试里不加载技能模块" },
      });
      const registry = new ModuleRegistry(makeCtx(dir, logger), {});
      await registry.loadAll(entries);
      assert.deepEqual(
        registry.degraded().map(({ name }) => name),
        ["skills-local", "skills-remote", "presets-manage"],
      );
      assert.ok(registry.routes()["GET mcp-registry/search"]);
      const mod = registry.get("prompts-files");
      assert.ok(mod !== undefined);
      assert.deepEqual(Object.keys(mod.routes).sort(), [
        "GET prompts/list",
        "GET prompts/trash",
        "GET prompts/view",
        "POST prompts/create",
        "POST prompts/save",
        "POST prompts/set-enabled",
        "POST prompts/trash/purge",
        "POST prompts/trash/restore",
      ]);
      // 路由真的能跑（拿不到 loader → 默认设置；夹具里没有任何提示词文件）
      const list = (await mod.routes["GET prompts/list"]({
        query: {},
        body: undefined,
        signal: new AbortController().signal,
      })) as { layers: unknown[]; budget: { maxBytes: number; source: string } };
      assert.equal(list.layers.length, 1, "没有 workspace → 只有全局层");
      assert.equal(list.budget.maxBytes, 65536);
      assert.equal(list.budget.source, "default");
      await registry.disposeAll();
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it("prompts-files 可以用 devOverrides.failModules 强制降级，不牵连其他模块", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "host-modules-test-"));
    const logger = recordingLogger();
    try {
      const entries = createFeatureModuleEntries({
        yaml: { status: "failed", message: "测试里不加载技能模块" },
        hostCtx: {},
        failModules: ["prompts-files"],
      });
      const registry = new ModuleRegistry(makeCtx(dir, logger), {});
      await registry.loadAll([entryNamed(entries, "prompts-files")]);
      const degraded = registry.degraded();
      assert.equal(degraded.length, 1);
      assert.equal(degraded[0]?.name, "prompts-files");
      assert.match(degraded[0]?.message ?? "", /failModules/);
      assert.match(logger.lines.join("\n"), /模块 prompts-files 加载失败，已降级/);
      await registry.disposeAll();
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it("本地技能路由冲突时，已回滚的模块不能再供远程技能和预设使用", async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "host-conflict-"));
    t.after(() => fs.rmdir(dir));
    const logger = recordingLogger();
    const duplicate = async () => "existing";
    const registry = new ModuleRegistry(makeCtx(dir, logger), { "GET skills/list": duplicate });
    t.after(() => registry.disposeAll());
    await registry.loadAll(createFeatureModuleEntries({ yaml: { status: "loaded", yaml: YAML, source: "import" } }));
    assert.deepEqual(
      registry.degraded().map((m) => m.name),
      ["skills-local", "skills-remote", "presets-manage"],
    );
    assert.equal(registry.routes()["GET skills/list"], duplicate);
    assert.equal(registry.routes()["GET skills/sources"], undefined);
    assert.ok(registry.get("prompts-files"));
    assert.deepEqual(bindSkillLockStash(registry, logger), { lockStashBound: false, notes: [] });
  });
});
