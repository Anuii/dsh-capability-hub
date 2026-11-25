/**
 * 运行诊断：同一份实测快照供 GET health 与启动报告（boot.json）分别投影。
 *
 * 只读、永不抛错。诊断拿不到时按既有规则降级；boot 写失败只告警，不能拖垮外壳。
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HUB_VERSION } from "../../version.ts";
import type { RuntimeServerView } from "../../mcp/contract/runtime.ts";
import { errorText } from "../../shared/error-text.ts";
import type { RouteTable } from "../contract/host.ts";
import { compositionTree, type EntryTreeNode } from "./composition.ts";
import { safeGet } from "./host-ctx.ts";
import type { PlatformConfig } from "./hub-context.ts";
import type { McpClientLoadState } from "./mcp-client-loader.ts";
import type { ModuleStatus } from "./modules.ts";
import { readPromptSettings } from "./prompt-settings.ts";
import { scanSkillRoots, type SkillProviderScan } from "./skill-roots.ts";
import type { PlatformContext } from "./types.ts";
import type { YamlLoadState } from "./yaml-loader.ts";

export interface SkillSourceDiagnostics {
  /** 逐来源的贡献、去重后的目录、预设表达式的推导过程 */
  skillProviders: SkillProviderScan;
  /** 组合树的结构快照（3 层，每层最多 40 个） */
  tree: EntryTreeNode | undefined;
  /** 环境变量 DSH_BUNDLED_SKILL_DIR（null = 未设置） */
  bundledEnv: string | null;
}

/** 技能目录拿不到时保留「为什么」：来源停用、表达式未解析，或 DSH 组合树形状变化。 */
export function skillSourceDiagnostics(
  ctx: unknown,
  scan: SkillProviderScan,
  env: Record<string, string | undefined> = process.env,
): SkillSourceDiagnostics {
  let tree: EntryTreeNode | undefined;
  try {
    tree = compositionTree(ctx);
  } catch {
    tree = undefined;
  }
  const bundled = env.DSH_BUNDLED_SKILL_DIR;
  return { skillProviders: scan, tree, bundledEnv: typeof bundled === "string" && bundled !== "" ? bundled : null };
}

export interface WiringSnapshot {
  /** skills-local ← skills-remote.lockStash 是否绑定成功。 */
  lockStashBound: boolean;
  /** 接线过程中的中文说明。 */
  notes: string[];
}

export interface McpServerHealth {
  name: string;
  scope: string;
  state: string;
  toolCount: number;
  sessions: number;
  error?: string;
}

export type McpClientView = McpClientLoadState extends infer S
  ? S extends { plugin: unknown }
    ? Omit<S, "plugin">
    : S
  : never;

export type YamlView = YamlLoadState extends infer S ? (S extends { yaml: unknown } ? Omit<S, "yaml"> : S) : never;

export interface HostDiagnostics {
  dshVersion?: string;
  pluginVersion: string;
  pid: number;
  nodeVersion: string;
  startedAt: string;
}

export interface RuntimeDiagnosticsSnapshot {
  observedAt: string;
  routes: string[];
  mcpClient: McpClientView;
  yaml: YamlView;
  modules: ModuleStatus[];
  mcpServers: McpServerHealth[];
  registeredPaths: string[];
  registrationError?: string;
  wiring: WiringSnapshot;
  prompts: ReturnType<typeof readPromptSettings>;
  host: HostDiagnostics;
}

/** 实时数据源只在 snapshot() 时读取，允许 registration 等状态晚于 module 初始化。 */
export interface RuntimeDiagnosticsDeps {
  ctx: PlatformContext;
  hostCtx: unknown;
  config: PlatformConfig;
  mcpClient: McpClientLoadState;
  yaml: YamlLoadState;
  routes(): RouteTable;
  modules(): ModuleStatus[];
  mcpServers(): RuntimeServerView[];
  registration(): { paths: string[]; error?: string };
  wiring(): WiringSnapshot;
}

export interface RuntimeDiagnosticsAdapter {
  now(): Date;
  write(path: string, content: string): Promise<void>;
}

/** 小 interface：共享同一快照，boot 写入排队隐藏在 implementation 内。 */
export interface RuntimeDiagnostics {
  snapshot(): RuntimeDiagnosticsSnapshot;
  writeBootReport(): Promise<void>;
}

const nodeAdapter: RuntimeDiagnosticsAdapter = {
  now: () => new Date(),
  async write(path, content) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  },
};

const SERVICE_PROBE = [
  "connection",
  "webServer",
  "tools",
  "loader",
  "profileContext",
  "credentials",
  "sessions",
  "attachments",
  "commands",
  "skills",
];

function probeServices(hostCtx: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const name of SERVICE_PROBE) out[name] = safeGet(hostCtx, name) !== undefined;
  return out;
}

function readDshVersion(): string | undefined {
  try {
    const env = process.env.DSH_DESKTOP_VERSION;
    return typeof env === "string" && env !== "" ? env : undefined;
  } catch {
    return undefined;
  }
}

function mcpClientView(state: McpClientLoadState): McpClientView {
  return state.status === "loaded"
    ? { status: "loaded", ...(state.version === undefined ? {} : { version: state.version }) }
    : state;
}

function yamlView(state: YamlLoadState): YamlView {
  return state.status === "loaded"
    ? {
        status: "loaded",
        source: state.source,
        ...(state.version === undefined ? {} : { version: state.version }),
      }
    : state;
}

function serverHealth(server: RuntimeServerView): McpServerHealth {
  return {
    name: server.name,
    scope: server.scope,
    state: server.state,
    toolCount: server.tools.length,
    sessions: server.sessions,
    ...(server.error === undefined ? {} : { error: server.error }),
  };
}

function hostDiagnostics(startedAt: string): HostDiagnostics {
  const dshVersion = readDshVersion();
  return {
    ...(dshVersion === undefined ? {} : { dshVersion }),
    pluginVersion: HUB_VERSION,
    pid: process.pid,
    nodeVersion: process.version,
    startedAt,
  };
}

function createSnapshotReader(
  deps: RuntimeDiagnosticsDeps,
  adapter: RuntimeDiagnosticsAdapter,
  startedAt: string,
): () => RuntimeDiagnosticsSnapshot {
  return () => {
    const registration = deps.registration();
    return {
      observedAt: adapter.now().toISOString(),
      routes: Object.keys(deps.routes()).sort(),
      mcpClient: mcpClientView(deps.mcpClient),
      yaml: yamlView(deps.yaml),
      modules: deps.modules(),
      mcpServers: deps.mcpServers().map(serverHealth),
      registeredPaths: registration.paths,
      ...(registration.error === undefined ? {} : { registrationError: registration.error }),
      wiring: deps.wiring(),
      prompts: readPromptSettings(deps.hostCtx),
      host: hostDiagnostics(startedAt),
    };
  };
}

function bootDetailOf(deps: RuntimeDiagnosticsDeps): Record<string, unknown> {
  if (deps.config.devOverrides?.enabled !== true) return {};
  return {
    services: probeServices(deps.hostCtx),
    skillSources: skillSourceDiagnostics(deps.hostCtx, scanSkillRoots(deps.hostCtx)),
  };
}

function bootReportOf(
  deps: RuntimeDiagnosticsDeps,
  snapshot: RuntimeDiagnosticsSnapshot,
  detail: Record<string, unknown>,
): Record<string, unknown> {
  return {
    plugin: "dsh-capability-hub",
    version: snapshot.host.pluginVersion,
    profileName: deps.ctx.profileName,
    pid: snapshot.host.pid,
    startedAt: snapshot.host.startedAt,
    writtenAt: snapshot.observedAt,
    routes: snapshot.routes,
    mcpClient: snapshot.mcpClient,
    modules: snapshot.modules,
    mcpServers: snapshot.mcpServers,
    registeredPaths: snapshot.registeredPaths,
    ...(snapshot.registrationError === undefined ? {} : { registrationError: snapshot.registrationError }),
    wiring: snapshot.wiring,
    ...detail,
  };
}

function createBootWriter(
  deps: RuntimeDiagnosticsDeps,
  snapshot: () => RuntimeDiagnosticsSnapshot,
  adapter: RuntimeDiagnosticsAdapter,
): () => Promise<void> {
  let queue: Promise<void> = Promise.resolve();
  const writeNow = async (): Promise<void> => {
    try {
      const report = bootReportOf(deps, snapshot(), bootDetailOf(deps));
      const path = join(deps.ctx.hubHome, "boot.json");
      await adapter.write(path, JSON.stringify(report, null, 2));
      deps.ctx.logger.debug(`启动报告已写入 ${path}`);
    } catch (error) {
      deps.ctx.logger.warn(`启动报告写入失败（不影响运行）：${errorText(error)}`);
    }
  };
  return () => {
    queue = queue.then(writeNow, writeNow);
    return queue;
  };
}

export function createRuntimeDiagnostics(
  deps: RuntimeDiagnosticsDeps,
  adapter: RuntimeDiagnosticsAdapter = nodeAdapter,
): RuntimeDiagnostics {
  const startedAt = adapter.now().toISOString();
  const snapshot = createSnapshotReader(deps, adapter, startedAt);
  return { snapshot, writeBootReport: createBootWriter(deps, snapshot, adapter) };
}
