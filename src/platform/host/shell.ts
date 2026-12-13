/**
 * 永不失败外壳（D-F1）。
 * 所有失败都只记账并暴露在 GET health；apply() 本身永不 throw。
 */
import type { PlatformContext } from "./types.ts";
import type { RouteTable } from "../contract/host.ts";
import { resolveHubContext, type PlatformConfig } from "./hub-context.ts";
import { makeLogger, safeGet } from "./host-ctx.ts";
import { createRuntimeDiagnostics, type RuntimeDiagnostics, type RuntimeDiagnosticsSnapshot } from "./diagnostics.ts";
import { ROUTE_PREFIX, registerRoutes, type ConnectionFace } from "./router.ts";
import { ModuleRegistry, createFeatureModuleEntries, bindSkillLockStash, type ModuleEntry } from "./modules.ts";
import { loadYaml, type YamlLoadState } from "./yaml-loader.ts";
import { createHealthModule } from "./health.ts";
import { createRejectingModule, createThrowingModule } from "./failure-demo.ts";
import { errorText } from "../../shared/error-text.ts";

/** 兼容既有 Shell interface；完整快照由运行诊断 module 提供。 */
export type ShellSnapshot = RuntimeDiagnosticsSnapshot;
export type { WiringSnapshot } from "./modules.ts";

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

function connectRoutes(hostCtx: unknown, routes: RouteTable, logger: PlatformContext["logger"], onChange: () => void) {
  // connection 可能晚于本插件挂载；只向已鉴权的 connection.fetch 注册。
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
  };
  attemptRegister(hostCtx);
  if (registration === undefined) {
    const inject = (hostCtx as { inject?: (names: string[], callback: (scoped: unknown) => void) => unknown }).inject;
    if (typeof inject === "function") {
      try {
        inject.call(hostCtx, ["connection"], (connectionCtx: unknown) => {
          attemptRegister(connectionCtx);
          onChange();
        });
      } catch (error) {
        logger.error(`ctx.inject(["connection"]) 失败：${errorText(error)}`);
      }
    } else {
      logger.error("ctx.inject 不可用，无法等待 connection 服务");
    }
  }
  return {
    registeredPaths: () => registration?.paths ?? [],
    registrationError: () => registrationError,
    dispose: () => registration?.dispose(),
  };
}

function shellEntries(
  ctx: PlatformContext,
  diagnostics: RuntimeDiagnostics,
  features: ModuleEntry[],
  demo: boolean,
): ModuleEntry[] {
  const entries: ModuleEntry[] = [
    { name: "health", load: () => createHealthModule({ ctx, diagnostics }) },
    ...features,
  ];
  if (demo) {
    entries.push({ name: "demo-failing-sync", load: () => createThrowingModule() });
    entries.push({ name: "demo-failing-async", load: () => createRejectingModule() });
  }
  return entries;
}

export async function createShell(hostCtx: unknown, config: PlatformConfig, packageRoot: string): Promise<Shell> {
  const logger = makeLogger(hostCtx);
  const ctx = resolveHubContext(hostCtx, config, packageRoot, logger);
  const routes: RouteTable = {};
  const registry = new ModuleRegistry(ctx, routes);
  logger.info(`启动：profile=${ctx.profileName} homeDir=${ctx.homeDir} hubHome=${ctx.hubHome}`);

  const yamlState: YamlLoadState = await loadYaml();
  if (yamlState.status === "loaded") logger.info(`yaml 库已加载：v${yamlState.version ?? "?"}`);
  else logger.warn(`${yamlState.message}（技能模块将降级）`);
  let connection: ReturnType<typeof connectRoutes> | undefined;
  const diagnostics = createRuntimeDiagnostics({
    ctx,
    hostCtx,
    config,
    yaml: yamlState,
    routes: () => routes,
    modules: () => registry.statuses(),
    registration: () => {
      const error = connection?.registrationError();
      return { paths: connection?.registeredPaths() ?? [], ...(error === undefined ? {} : { error }) };
    },
    wiring: () => ({ ...wiring, notes: [...wiring.notes] }),
  });
  const features = createFeatureModuleEntries({
    yaml: yamlState,
    hostCtx,
    ...(config.devOverrides?.failModules === undefined ? {} : { failModules: config.devOverrides.failModules }),
  });
  await registry.loadAll(shellEntries(ctx, diagnostics, features, config.devOverrides?.failureDemo === true));
  const wiring = bindSkillLockStash(registry, logger);
  connection = connectRoutes(hostCtx, routes, logger, () => void diagnostics.writeBootReport());
  await diagnostics.writeBootReport();

  return {
    ctx,
    routes,
    registry,
    registeredPaths: connection.registeredPaths,
    registrationError: connection.registrationError,
    snapshot: diagnostics.snapshot,
    async dispose(): Promise<void> {
      connection?.dispose();
      await registry.disposeAll();
    },
  };
}

/** 路由常量与注册函数再导出，方便 index.ts 与测试。 */
export { ROUTE_PREFIX, registerRoutes };
