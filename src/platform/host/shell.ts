/**
 * 永不失败外壳（D-F1）。
 *
 * 职责：
 *   1. 解析 HubContext；
 *   2. 加载 DSH 官方 MCP 插件与 yaml（失败只降级）；
 *   3. 按依赖顺序装载各功能模块（7 个真实模块 + health + 可选「故意失败」演示），
 *      每个模块独立 try/catch，失败只记账（见 modules.ts 的 createFeatureModuleEntries）；
 *   4. 接 agent 事件（按会话的 MCP 服务器挂到 agent.ctx 上），再让 MCP 运行时挂载全局服务器（ADR-0010）；
 *   5. 挂 HTTP 路由（前缀 /api/dsh-capability-hub/，继承 DSH browser-auth）；
 *   6. 触发启动报告。
 *
 * 所有失败都只记账并暴露在 GET health；apply() 本身永不 throw。
 */
import type { PlatformContext } from "./types.ts";
import type { RouteTable } from "../contract/host.ts";
import { resolveHubContext, type PlatformConfig } from "./hub-context.ts";
import { makeLogger, safeGet } from "./host-ctx.ts";
import { createRuntimeDiagnostics, type RuntimeDiagnosticsSnapshot } from "./diagnostics.ts";
import { ROUTE_PREFIX, registerRoutes, type ConnectionFace } from "./router.ts";
import {
  ModuleRegistry,
  createFeatureModuleEntries,
  makeFeatureState,
  type FeatureState,
  type ModuleEntry,
} from "./modules.ts";
import { loadMcpClient, type McpClientLoadState } from "./mcp-client-loader.ts";
import { loadYaml, type YamlLoadState } from "./yaml-loader.ts";
import { attachAgentHook } from "./agent-hook.ts";
import { createHealthModule } from "./health.ts";
import { createRejectingModule, createThrowingModule } from "./failure-demo.ts";
import type { PluginScope, RegisteredTool } from "../../mcp/contract/runtime.ts";
import type { McpRuntimeModule } from "../../mcp/runtime/module.ts";
import { errorText } from "../../shared/error-text.ts";

/** 兼容既有 Shell interface；完整快照由运行诊断 module 提供。 */
export type ShellSnapshot = RuntimeDiagnosticsSnapshot;
export type { WiringSnapshot } from "./diagnostics.ts";

/** 外壳句柄（测试用）。 */
export interface Shell {
  ctx: PlatformContext;
  /** 已注册的路由表（路由器用的就是它）。 */
  routes: RouteTable;
  registry: ModuleRegistry;
  snapshot(): ShellSnapshot;
  /** 已注册的已鉴权路由路径。 */
  registeredPaths(): string[];
  /** 路由注册失败原因。 */
  registrationError(): string | undefined;
  dispose(): Promise<void>;
}

/**
 * 取 connection 服务。
 *
 * cordis 的 Context.get 走 isolate 映射（cordis/lib/index.js:763-772），属性访问（ctx.connection）
 * 又要求它已在本 fiber 的可见集合里，所以两条路都要试，且都要能失败。
 */
function readConnection(hostCtx: unknown, logger: PlatformContext["logger"]): ConnectionFace | undefined {
  const viaGet = safeGet(hostCtx, "connection") as ConnectionFace | undefined;
  if (viaGet !== undefined) return viaGet;
  try {
    const viaProp = (hostCtx as { connection?: ConnectionFace }).connection;
    if (viaProp !== undefined) return viaProp;
  } catch (error) {
    logger.debug("ctx.connection 属性访问抛错：" + errorText(error));
  }
  return undefined;
}

/** 读插件根作用域里已注册的工具（DSH 的 ctx.tools.schemas()）；拿不到就是空数组。 */
function toolLister(hostCtx: unknown): () => RegisteredTool[] {
  return () => {
    const service = safeGet(hostCtx, "tools") as { schemas?: () => unknown } | undefined;
    if (service === undefined || typeof service.schemas !== "function") return [];
    const list = service.schemas();
    if (!Array.isArray(list)) return [];
    return list
      .filter((item): item is { name: string; description?: unknown } => typeof item?.name === "string")
      .map((item) =>
        typeof item.description === "string" ? { name: item.name, description: item.description } : { name: item.name },
      );
  };
}

/**
 * 组装外壳（不依赖 DSH 的任何具体服务；由 src/platform/host/index.ts 负责接 ctx）。
 * @param hostCtx DSH 根 ctx
 * @param config 插件配置
 * @param packageRoot 本包宿主半目录
 */
export async function createShell(hostCtx: unknown, config: PlatformConfig, packageRoot: string): Promise<Shell> {
  const logger = makeLogger(hostCtx);
  const ctx = resolveHubContext(hostCtx, config, packageRoot, logger);
  const routes: RouteTable = {};
  const registry = new ModuleRegistry(ctx, routes);
  logger.info(`启动：profile=${ctx.profileName} homeDir=${ctx.homeDir} hubHome=${ctx.hubHome}`);

  // ---- 1. DSH 官方 MCP 插件与 yaml 库（永不抛） ----
  const mcpClientState: McpClientLoadState = await loadMcpClient();
  if (mcpClientState.status === "loaded") logger.info(`DSH 官方 MCP 插件已加载：v${mcpClientState.version ?? "?"}`);
  else logger.warn(`${mcpClientState.message}（MCP 服务器不会挂载）`);
  const yamlState: YamlLoadState = await loadYaml();
  if (yamlState.status === "loaded") logger.info(`yaml 库已加载：v${yamlState.version ?? "?"}`);
  else logger.warn(`${yamlState.message}（技能模块将降级）`);
  // ---- 2. 模块表（6 个真实模块按依赖顺序；health 放最前，失败演示放最后） ----
  const state: FeatureState = makeFeatureState();
  const listTools = toolLister(hostCtx);
  const wiringSnapshot = () => ({ lockStashBound: state.lockStashBound, notes: [...state.notes] });
  const diagnostics = createRuntimeDiagnostics({
    ctx,
    hostCtx,
    config,
    mcpClient: mcpClientState,
    yaml: yamlState,
    routes: () => routes,
    modules: () => registry.statuses(),
    mcpServers: () => state.mcpRuntime?.runtime.status().servers ?? [],
    registration: () => ({
      paths: registration?.paths ?? [],
      ...(registrationError === undefined ? {} : { error: registrationError }),
    }),
    wiring: wiringSnapshot,
  });

  const entries: ModuleEntry[] = [
    {
      name: "health",
      // health 要报 profileDir / packageRoot，用外壳自己的完整上下文。
      load: () => createHealthModule({ ctx, diagnostics }),
    },
    ...createFeatureModuleEntries({
      ctx,
      mcpClient: mcpClientState,
      root: hostCtx as PluginScope,
      listTools,
      yaml: yamlState,
      state,
      hostCtx,
      ...(config.devOverrides?.failModules === undefined ? {} : { failModules: config.devOverrides.failModules }),
      // Registry 夹具：只有开发开关整体打开时才认，默认 false 走真实网络
      ...(config.devOverrides?.enabled === true && config.devOverrides.registryFixture === true
        ? { registryFixture: true }
        : {}),
    }),
  ];
  if (config.devOverrides?.failureDemo === true) {
    entries.push({ name: "demo-failing-sync", load: () => createThrowingModule() });
    entries.push({ name: "demo-failing-async", load: () => createRejectingModule() });
  }
  await registry.loadAll(entries);

  // ---- 3. MCP：先接 agent 事件（按会话的服务器），再挂全局服务器（ADR-0010） ----
  const runtimeModule = registry.get<McpRuntimeModule>("mcp-runtime");
  let detachAgentHook: (() => void) | undefined;
  if (runtimeModule !== undefined) {
    const runtime = runtimeModule.runtime;
    detachAgentHook = attachAgentHook(hostCtx, runtime, logger);
    try {
      runtime.start();
    } catch (error) {
      state.notes.push("MCP 运行时启动失败：" + errorText(error));
      logger.warn("MCP 运行时启动失败（MCP 服务器不会挂载，其余功能不受影响）：" + errorText(error));
    }
    // 首轮挂载结束后重写一次启动报告，记下每台服务器连上没有
    void runtime.settle().then(() => diagnostics.writeBootReport());
  }

  // ---- 5. 路由注册（必须在模块加载之后：路由表是模块填的） ----
  // 注册到 ctx.connection.fetch 的 exact Fetch 路由表，从而继承 DSH 的信任闸与
  // browser-auth（详见 router.ts 顶部）。拿不到 connection 就只降级：宁可接口不可用，
  // 也不能退回「更长 prefix 盖掉 /api 鉴权」的写法。
  //
  // 时序（实测）：connection 服务由 client-connection 插件提供，它在本插件之后挂载，
  // 所以外壳启动那一刻 ctx.get("connection") 是 undefined（启动报告里的 services 探测
  // 记录了这一点）。因此这里先试一次，失败就挂 ctx.inject(["connection"], cb) 等它出现
  // —— 与 DSH 自己在 connection 插件里用 ctx.inject(["webServer"], ...) 的做法一致。
  let registration: { paths: string[]; dispose(): void } | undefined;
  let registrationError: string | undefined;

  const attemptRegister = (source: unknown): void => {
    if (registration !== undefined && registration.paths.length > 0) return;
    const connection = readConnection(source, logger) ?? readConnection(hostCtx, logger);
    try {
      registration = registerRoutes(connection as ConnectionFace, routes, logger);
      registrationError = undefined;
      logger.info(`已注册 ${registration.paths.length} 条已鉴权路由：${registration.paths.join(", ")}`);
    } catch (error) {
      registrationError = errorText(error);
      logger.error(`注册 HTTP 路由失败（已降级，等待 connection 服务）：${registrationError}`);
    }
    void diagnostics.writeBootReport();
  };

  // 先试一次（connection 可能已经就绪），再挂 inject 等它。
  attemptRegister(hostCtx);
  if (registration === undefined) {
    const inject = (hostCtx as { inject?: (names: string[], callback: (scoped: unknown) => void) => unknown }).inject;
    if (typeof inject === "function") {
      try {
        inject.call(hostCtx, ["connection"], (connectionCtx: unknown) => {
          attemptRegister(connectionCtx);
        });
      } catch (error) {
        logger.error(`ctx.inject(["connection"]) 失败：${errorText(error)}`);
      }
    } else {
      logger.error("ctx.inject 不可用，无法等待 connection 服务");
    }
  }
  await diagnostics.writeBootReport();

  return {
    ctx,
    routes,
    registry,
    registeredPaths(): string[] {
      return registration?.paths ?? [];
    },
    registrationError(): string | undefined {
      return registrationError;
    },
    snapshot: diagnostics.snapshot,
    async dispose(): Promise<void> {
      // 顺序与装载相反：先摘路由（不再接受新请求），再摘 agent 事件，
      // 然后按模块装载的逆序 dispose（mcp-runtime 最先 → 卸下全部官方插件实例）。
      registration?.dispose();
      detachAgentHook?.();
      await registry.disposeAll();
    },
  };
}

/** 路由常量与注册函数再导出，方便 index.ts 与测试。 */
export { ROUTE_PREFIX, registerRoutes };
