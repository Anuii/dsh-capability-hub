import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  createRuntimeDiagnostics,
  skillSourceDiagnostics,
  type RuntimeDiagnostics,
  type RuntimeDiagnosticsAdapter,
  type RuntimeDiagnosticsDeps,
} from "../../../src/platform/host/diagnostics.ts";
import { createHealthModule } from "../../../src/platform/host/health.ts";
import type { PlatformContext } from "../../../src/platform/host/types.ts";
import type { HubLogger } from "../../../src/platform/contract/host.ts";
import type { SkillProviderScan } from "../../../src/platform/host/skill-roots.ts";

const NOW = "2026-01-02T03:04:05.000Z";
const HEALTH_KEYS = [
  "bundledSkillDir",
  "customSkillDirs",
  "dshHome",
  "homeDir",
  "host",
  "hubHome",
  "mcpClient",
  "mcpServers",
  "modules",
  "ok",
  "packageRoot",
  "plugin",
  "profileDir",
  "profileName",
  "prompts",
  "registration",
  "serverTime",
  "wiring",
  "yaml",
];
const silentLogger: HubLogger = { debug() {}, info() {}, warn() {}, error() {} };

interface RecordingAdapter extends RuntimeDiagnosticsAdapter {
  writes: Array<{ path: string; content: string }>;
}

function recordingAdapter(): RecordingAdapter {
  const writes: RecordingAdapter["writes"] = [];
  return {
    writes,
    now: () => new Date(NOW),
    async write(path, content) {
      writes.push({ path, content });
    },
  };
}

function makeContext(logger: HubLogger = silentLogger): PlatformContext {
  return {
    homeDir: "/fixture/home",
    dshHome: "/fixture/dsh",
    hubHome: "/fixture/hub",
    profileName: "test-profile",
    profileDir: "/fixture/profile",
    packageRoot: "/fixture/package",
    customSkillDirs: ["/fixture/custom-skills"],
    bundledSkillDir: "/fixture/bundled-skills",
    logger,
  };
}

function makeDeps(overrides: Partial<RuntimeDiagnosticsDeps> = {}): RuntimeDiagnosticsDeps {
  const route = async () => ({});
  return {
    ctx: makeContext(),
    hostCtx: {},
    config: {},
    mcpClient: { status: "failed", message: "MCP 客户端不可用" },
    yaml: { status: "failed", message: "yaml 不可用" },
    routes: () => ({ "POST z/last": route, "GET health": route }),
    modules: () => [{ name: "mcp-runtime", status: "degraded", routes: [], message: "缺少依赖", at: NOW }],
    mcpServers: () => [
      { name: "docs", scope: "global", state: "failed", tools: [{ name: "search" }], sessions: 0, error: "连接失败" },
    ],
    registration: () => ({ paths: ["/api/dsh-capability-hub/health"], error: "connection 未就绪" }),
    wiring: () => ({ lockStashBound: false, notes: ["LockStash 未绑定"] }),
    ...overrides,
  };
}

async function healthOf(
  deps: RuntimeDiagnosticsDeps,
  diagnostics: RuntimeDiagnostics,
): Promise<Record<string, unknown>> {
  const handler = createHealthModule({ ctx: deps.ctx, diagnostics }).routes["GET health"];
  assert.ok(handler !== undefined);
  return (await handler({} as never)) as Record<string, unknown>;
}

test("创建时不读取晚初始化的 registration，首次快照才现取", () => {
  let reads = 0;
  const diagnostics = createRuntimeDiagnostics(
    makeDeps({
      registration: () => {
        reads += 1;
        return { paths: [] };
      },
    }),
    recordingAdapter(),
  );
  assert.equal(reads, 0);
  diagnostics.snapshot();
  assert.equal(reads, 1);
});

test("完整快照与 health 投影保持字段形状，并隐藏官方实现对象", async () => {
  const deps = makeDeps({
    mcpClient: { status: "loaded", version: "4.5.6", plugin: { Config: () => ({}) } },
    yaml: { status: "loaded", source: "import", version: "1.2.3", yaml: {} as never },
  });
  const diagnostics = createRuntimeDiagnostics(deps, recordingAdapter());
  const snapshot = diagnostics.snapshot();
  assert.equal(snapshot.observedAt, NOW);
  assert.deepEqual(snapshot.routes, ["GET health", "POST z/last"]);
  assert.deepEqual(snapshot.mcpClient, { status: "loaded", version: "4.5.6" });
  assert.deepEqual(snapshot.yaml, { status: "loaded", source: "import", version: "1.2.3" });
  assert.deepEqual(snapshot.mcpServers, [
    { name: "docs", scope: "global", state: "failed", toolCount: 1, sessions: 0, error: "连接失败" },
  ]);

  const health = await healthOf(deps, diagnostics);
  assert.deepEqual(Object.keys(health).sort(), HEALTH_KEYS);
  assert.equal(health.serverTime, NOW);
  assert.deepEqual(health.mcpClient, snapshot.mcpClient);
  assert.deepEqual(health.yaml, snapshot.yaml);
  assert.deepEqual(health.registration, {
    registered: ["/api/dsh-capability-hub/health"],
    error: "connection 未就绪",
  });
  assert.equal(health.bundledSkillDir, "/fixture/bundled-skills");
  assert.equal((health.host as { startedAt: string }).startedAt, NOW);
  assert.equal((health.modules as Array<Record<string, unknown>>)[0]?.at, undefined);
  assert.equal(health.routes, undefined);
  assert.equal(health.registeredPaths, undefined);
});

test("boot 只投影原有字段，开发开关关闭时不探测服务", async () => {
  let connectionReads = 0;
  const hostCtx = {
    get(name: string) {
      if (name === "connection") connectionReads += 1;
      return undefined;
    },
  };
  const deps = makeDeps({ hostCtx });
  const adapter = recordingAdapter();
  await createRuntimeDiagnostics(deps, adapter).writeBootReport();
  assert.equal(connectionReads, 0);
  assert.equal(adapter.writes.length, 1);
  assert.equal(adapter.writes[0]?.path, join(deps.ctx.hubHome, "boot.json"));
  const report = JSON.parse(adapter.writes[0]!.content) as Record<string, unknown>;
  assert.deepEqual(Object.keys(report).sort(), [
    "mcpClient",
    "mcpServers",
    "modules",
    "pid",
    "plugin",
    "profileName",
    "registeredPaths",
    "registrationError",
    "routes",
    "startedAt",
    "version",
    "wiring",
    "writtenAt",
  ]);
  assert.equal(report.writtenAt, NOW);
  assert.equal(report.startedAt, NOW);
  assert.equal(report.yaml, undefined);
  assert.equal(report.prompts, undefined);
  assert.equal(report.services, undefined);
  assert.equal(report.skillSources, undefined);
});

test("开发开关打开时，boot 追加服务与技能来源诊断", async () => {
  let connectionReads = 0;
  const hostCtx = {
    get(name: string) {
      if (name === "connection") connectionReads += 1;
      return undefined;
    },
  };
  const deps = makeDeps({ hostCtx, config: { devOverrides: { enabled: true } } });
  const adapter = recordingAdapter();
  await createRuntimeDiagnostics(deps, adapter).writeBootReport();
  const report = JSON.parse(adapter.writes[0]!.content) as {
    services: Record<string, boolean>;
    skillSources: { bundledEnv: string | null };
  };
  assert.ok(connectionReads > 0);
  assert.equal(report.services.connection, false);
  assert.equal(report.skillSources.bundledEnv, null);
});

test("boot 并发写入串行，失败只告警且不阻断后续写入", async () => {
  const warnings: string[] = [];
  const logger: HubLogger = {
    debug() {},
    info() {},
    error() {},
    warn: (...args: unknown[]) => warnings.push(args.join(" ")),
  };
  const deps = makeDeps({ ctx: makeContext(logger) });
  let active = 0;
  let maxActive = 0;
  let attempts = 0;
  const adapter: RuntimeDiagnosticsAdapter = {
    now: () => new Date(NOW),
    async write() {
      attempts += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (attempts === 1) throw new Error("磁盘写入失败");
    },
  };
  const diagnostics = createRuntimeDiagnostics(deps, adapter);
  await Promise.all([diagnostics.writeBootReport(), diagnostics.writeBootReport()]);
  assert.equal(attempts, 2);
  assert.equal(maxActive, 1);
  assert.match(warnings.join("\n"), /启动报告写入失败（不影响运行）：磁盘写入失败/);
});

test("技能来源诊断保留只读降级行为", () => {
  const scan = { rootEntries: 0 } as SkillProviderScan;
  assert.deepEqual(skillSourceDiagnostics({}, scan, {}), {
    skillProviders: scan,
    tree: undefined,
    bundledEnv: null,
  });
  assert.equal(
    skillSourceDiagnostics({}, scan, { DSH_BUNDLED_SKILL_DIR: "/fixture/skills" }).bundledEnv,
    "/fixture/skills",
  );
});
