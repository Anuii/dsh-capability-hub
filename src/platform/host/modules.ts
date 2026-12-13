import type { HubContext, HubLogger, HubModule, RouteTable } from "../contract/host.ts";
import { createRegistryModule } from "../../mcp-registry/remote/module.ts";
import type { YamlLoadState } from "./yaml-loader.ts";
import { createSkillsLocalModule, type SkillsLocalModule } from "../../skills/local/module.ts";
import { createSkillsRemoteModule, type SkillsRemoteModule } from "../../skills/remote/module.ts";
import { createPromptsFilesModule, type PromptsFilesModule } from "../../prompts/files/module.ts";
import { createPresetsManageModule } from "../../presets/manage/module.ts";
import { createPromptContentAdapter, createPromptPresetAdapter, createSkillPresetAdapter } from "./preset-adapters.ts";
import { readPromptSettings } from "./prompt-settings.ts";
import { errorText } from "../../shared/error-text.ts";

interface Providers {
  "skills-local": SkillsLocalModule;
  "skills-remote": SkillsRemoteModule;
  "prompts-files": PromptsFilesModule;
}

export interface ModuleEntry {
  name: string;
  load(ctx: HubContext, loaded: Pick<ModuleRegistry, "get">): HubModule | Promise<HubModule>;
}

/** 单个模块的即时状态。 */
export interface ModuleStatus {
  name: string;
  /** ok = 已挂载；degraded = 加载失败被降级；disposed = 已卸载 */
  status: "ok" | "degraded" | "disposed";
  /** 已注册的路由键。 */
  routes: string[];
  /** 降级原因（中文）。 */
  message?: string;
  /** 降级发生的时刻。 */
  at?: string;
  /** 加载耗时（毫秒）。 */
  loadMs?: number;
}

/** 模块注册表。 */
export class ModuleRegistry {
  readonly #ctx: HubContext;
  readonly #statuses = new Map<string, ModuleStatus>();
  readonly #live = new Map<string, HubModule>();
  readonly #routeTable: RouteTable;

  constructor(ctx: HubContext, routeTable: RouteTable) {
    this.#ctx = ctx;
    this.#routeTable = routeTable;
  }

  /** 已注册的模块状态（按加载顺序）。 */
  statuses(): ModuleStatus[] {
    return [...this.#statuses.values()];
  }

  /** 是否有任何模块降级。 */
  degraded(): ModuleStatus[] {
    return this.statuses().filter((entry) => entry.status === "degraded");
  }

  /** 汇总路由表（外壳把路由交给路由器时用）。 */
  routes(): RouteTable {
    return this.#routeTable;
  }

  /** 只暴露已成功注册全部路由的依赖，失败回滚的模块不能继续提供能力。 */
  get<K extends keyof Providers>(name: K): Providers[K] | undefined {
    return this.#live.get(name) as Providers[K] | undefined;
  }

  /** 加载全部模块（永不 reject）。 */
  async loadAll(entries: ModuleEntry[]): Promise<void> {
    for (const entry of entries) {
      await this.loadOne(entry);
    }
  }

  /** 加载单个模块，失败只记账。 */
  private async loadOne(entry: ModuleEntry): Promise<void> {
    const started = Date.now();
    let module: HubModule;
    try {
      module = await entry.load(this.#ctx, this);
    } catch (error) {
      this.recordDegraded(entry.name, error, Date.now() - started);
      return;
    }
    const routes: string[] = [];
    try {
      for (const [key, handler] of Object.entries(module.routes ?? {})) {
        if (this.#routeTable[key] !== undefined) {
          throw new Error(`路由 ${key} 已被其他模块占用`);
        }
        this.#routeTable[key] = handler;
        routes.push(key);
      }
    } catch (error) {
      // 注册中途失败：回滚本模块已注册的路由（该模块零路由）。
      for (const key of routes) delete this.#routeTable[key];
      try {
        await module.dispose?.();
      } catch {
        /* 回滚时的 dispose 失败忽略 */
      }
      this.recordDegraded(entry.name, error, Date.now() - started);
      return;
    }
    this.#live.set(entry.name, module);
    this.#statuses.set(entry.name, {
      name: entry.name,
      status: "ok",
      routes,
      loadMs: Date.now() - started,
    });
  }

  /** 记录一次降级（同步与异步失败共用）。 */
  private recordDegraded(name: string, error: unknown, loadMs: number): void {
    const status: ModuleStatus = {
      name,
      status: "degraded",
      routes: [],
      message: errorText(error),
      at: new Date().toISOString(),
      loadMs,
    };
    this.#statuses.set(name, status);
    this.#ctx.logger.warn(`模块 ${name} 加载失败，已降级（不影响 DSH）：${status.message}`);
  }

  /** 卸载全部模块。 */
  async disposeAll(): Promise<void> {
    for (const [name, module] of [...this.#live].reverse()) {
      try {
        await module.dispose?.();
      } catch (error) {
        this.#ctx.logger.warn(`模块 ${name} 卸载失败：${errorText(error)}`);
      }
      const previous = this.#statuses.get(name);
      if (previous !== undefined) this.#statuses.set(name, { ...previous, status: "disposed" });
    }
    this.#live.clear();
  }
}

export interface WiringSnapshot {
  /** skills-local ← skills-remote.lockStash 是否绑定成功。 */
  lockStashBound: boolean;
  /** 接线过程中的中文说明。 */
  notes: string[];
}

export function bindSkillLockStash(loaded: Pick<ModuleRegistry, "get">, logger: HubLogger): WiringSnapshot {
  const local = loaded.get("skills-local");
  const remote = loaded.get("skills-remote");
  if (!local || !remote) return { lockStashBound: false, notes: [] };
  try {
    local.bindLockStash(remote.lockStash);
    return { lockStashBound: true, notes: [] };
  } catch (error) {
    const message = "LockStash 绑定失败：" + errorText(error);
    logger.warn(message + "（技能删除时 lock 条目将留在原处，其余功能不受影响）");
    return { lockStashBound: false, notes: [message] };
  }
}

export function createFeatureModuleEntries(options: {
  yaml: YamlLoadState;
  failModules?: string[];
  hostCtx?: unknown;
}): ModuleEntry[] {
  const { yaml, hostCtx, failModules } = options;
  function entry(name: string, load: ModuleEntry["load"]): ModuleEntry {
    if (!failModules?.includes(name)) return { name, load };
    return {
      name,
      load() {
        throw new Error(`调试开关 devOverrides.failModules 要求 ${name} 失败（降级验证用）`);
      },
    };
  }

  return [
    entry("skills-local", (ctx) => {
      if (yaml.status !== "loaded") throw new Error(yaml.message);
      return createSkillsLocalModule(ctx, { yaml: yaml.yaml });
    }),
    entry("skills-remote", (ctx, loaded) => {
      const local = loaded.get("skills-local");
      if (!local) throw new Error("依赖 skills-local 未加载：远程技能与来源记录不可用");
      if (yaml.status !== "loaded") throw new Error(yaml.message);
      return createSkillsRemoteModule(ctx, { skills: local.api, yaml: yaml.yaml });
    }),
    entry("mcp-registry", () => createRegistryModule()),
    entry("prompts-files", (ctx) => createPromptsFilesModule(ctx, { settings: () => readPromptSettings(hostCtx) })),
    entry("presets-manage", (ctx, loaded) => {
      const skills = loaded.get("skills-local");
      const prompts = loaded.get("prompts-files");
      if (!skills || !prompts) throw new Error("依赖 skills-local 或 prompts-files 未加载：预设不可用");
      return createPresetsManageModule(ctx, {
        promptContent: createPromptContentAdapter(prompts.impl),
        adapters: {
          prompts: createPromptPresetAdapter(prompts.impl),
          skills: createSkillPresetAdapter(skills.api),
        },
      });
    }),
  ];
}
