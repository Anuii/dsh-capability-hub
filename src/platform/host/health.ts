/**
 * 健康检查 adapter：把运行诊断快照投影成既有 GET health 形状。
 * 界面的降级横幅、版本不一致提示、ⓘ 诊断都读它。
 */

import type { HubModule } from "../contract/host.ts";
import type { ModuleStatus } from "./modules.ts";
import type { RuntimeDiagnostics } from "./diagnostics.ts";
import type { PlatformContext } from "./types.ts";

export interface HealthDeps {
  ctx: PlatformContext;
  diagnostics: RuntimeDiagnostics;
}

function healthModuleStatus(entry: ModuleStatus): Record<string, unknown> {
  return {
    name: entry.name,
    status: entry.status,
    routes: entry.routes,
    ...(entry.message === undefined ? {} : { message: entry.message }),
    ...(entry.loadMs === undefined ? {} : { loadMs: entry.loadMs }),
  };
}

function healthView(deps: HealthDeps): Record<string, unknown> {
  const { ctx } = deps;
  const snapshot = deps.diagnostics.snapshot();
  return {
    ok: true,
    plugin: "dsh-capability-hub",
    profileName: ctx.profileName,
    homeDir: ctx.homeDir,
    dshHome: ctx.dshHome,
    hubHome: ctx.hubHome,
    profileDir: ctx.profileDir,
    packageRoot: ctx.packageRoot,
    customSkillDirs: ctx.customSkillDirs,
    bundledSkillDir: ctx.bundledSkillDir ?? null,
    mcpClient: snapshot.mcpClient,
    yaml: snapshot.yaml,
    modules: snapshot.modules.map(healthModuleStatus),
    mcpServers: snapshot.mcpServers,
    registration: {
      registered: snapshot.registeredPaths,
      ...(snapshot.registrationError === undefined ? {} : { error: snapshot.registrationError }),
    },
    wiring: snapshot.wiring,
    prompts: snapshot.prompts,
    host: snapshot.host,
    serverTime: snapshot.observedAt,
  };
}

export function createHealthModule(deps: HealthDeps): HubModule {
  return { routes: { "GET health": async () => healthView(deps) } };
}
