/**
 * 模块注册表：永不失败外壳（F5 §3.3「永不失败的 shell 模块」模式）。
 *
 * 模式要点（照抄 @linxin666/dsh-web-all 的 shell）：
 *   1. 每个功能模块独立加载、独立 try/catch；同步失败与异步失败都要记降级。
 *   2. 「加载失败」只记账，绝不 rethrow —— 否则会变成 loader 的 error 日志甚至
 *      启动诊断（本插件条目 id 不在 required 名单里，最坏也只是 warning，
 *      但我们的目标是连 warning 都不产生非预期条目）。
 *   3. 降级状态要能被 GET health 读到，用户必须看得见。
 *
 * 外壳自己的模块：健康检查（health.ts）与「故意失败」演示（failure-demo.ts，devOverrides.failureDemo 打开）。
 * 阶段 B：4 个真实模块（skills-local / skills-remote / mcp-config / mcp-runtime）
 *         由本文件的 createFeatureModuleEntries() 按依赖顺序接入（见该函数顶部说明）。
 * 0.8.0：第五个模块 prompts-files（提示词），不依赖任何其他功能模块。
 * 0.9.0：第六个模块 mcp-registry（Official MCP Registry），只读现有服务器名去重，排在 prompts-files 之后。
 * 预设为第七个模块 presets-manage，通过三类适配器读写其他功能（ADR-0011）。
 */
import type { HubContext } from "../contract/host.ts";
import type { HubModule, RouteTable } from "../contract/host.ts";
import type { McpClientLoadState } from "./mcp-client-loader.ts";
import type { PluginScope, RegisteredTool } from "../../mcp/contract/runtime.ts";
import type { YamlLoadState } from "./yaml-loader.ts";
import { createMcpConfigModule } from "../../mcp/config/module.ts";
import { createSkillsLocalModule } from "../../skills/local/module.ts";
import { createSkillsRemoteModule } from "../../skills/remote/module.ts";
import { createMcpRuntimeModule } from "../../mcp/runtime/module.ts";
import { createPromptsFilesModule } from "../../prompts/files/module.ts";
import { createMcpRegistryModule } from "../../mcp/registry/module.ts";
import { createPresetsManageModule } from "../../presets/manage/module.ts";
import {
  createMcpPresetAdapter,
  createPromptContentAdapter,
  createPromptPresetAdapter,
  createSkillPresetAdapter,
} from "./preset-adapters.ts";
import { readPromptSettings } from "./prompt-settings.ts";
import { errorText } from "../../shared/error-text.ts";

/** 一个模块条目的定义。 */
export interface ModuleEntry {
  /** 模块名（只用于诊断与 health）。 */
  name: string;
  /** 加载函数：返回 HubModule（routes + 可选 dispose）。允许同步抛或返回 rejected Promise。 */
  load(ctx: HubContext): HubModule | Promise<HubModule>;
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
  readonly #order: string[] = [];

  constructor(ctx: HubContext, routeTable: RouteTable) {
    this.#ctx = ctx;
    this.#routeTable = routeTable;
  }

  /** 已注册的模块状态（按加载顺序）。 */
  statuses(): ModuleStatus[] {
    return this.#order.map((name) => this.#statuses.get(name) ?? { name, status: "disposed", routes: [] });
  }

  /** 是否有任何模块降级。 */
  degraded(): ModuleStatus[] {
    return this.statuses().filter((entry) => entry.status === "degraded");
  }

  /** 汇总路由表（外壳把路由交给路由器时用）。 */
  routes(): RouteTable {
    return this.#routeTable;
  }

  /** 取某个模块实例（阶段 B 的子模块接线用）。 */
  get<T = HubModule>(name: string): T | undefined {
    return this.#live.get(name) as T | undefined;
  }

  /** 加载全部模块（永不 reject）。 */
  async loadAll(entries: ModuleEntry[]): Promise<void> {
    for (const entry of entries) {
      this.#order.push(entry.name);
      await this.loadOne(entry);
    }
  }

  /** 加载单个模块，失败只记账。 */
  async loadOne(entry: ModuleEntry): Promise<void> {
    const started = Date.now();
    let module: HubModule;
    try {
      module = await entry.load(this.#ctx);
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
  recordDegraded(name: string, error: unknown, loadMs?: number): ModuleStatus {
    const status: ModuleStatus = {
      name,
      status: "degraded",
      routes: [],
      message: errorText(error),
      at: new Date().toISOString(),
      ...(loadMs === undefined ? {} : { loadMs }),
    };
    this.#statuses.set(name, status);
    this.#ctx.logger.warn(`模块 ${name} 加载失败，已降级（不影响 DSH）：${status.message}`);
    return status;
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
// =====================================================================================
// 阶段 B：4 个真实模块的接线表
// =====================================================================================

/** 已挂载的模块句柄（load 阶段填入，供下游模块与外壳取用）。 */
export interface FeatureState {
  mcpConfig?: ReturnType<typeof createMcpConfigModule>;
  skillsLocal?: ReturnType<typeof createSkillsLocalModule>;
  skillsRemote?: ReturnType<typeof createSkillsRemoteModule>;
  mcpRuntime?: ReturnType<typeof createMcpRuntimeModule>;
  promptsFiles?: ReturnType<typeof createPromptsFilesModule>;
  presetsManage?: ReturnType<typeof createPresetsManageModule>;
  mcpRegistry?: ReturnType<typeof createMcpRegistryModule>;
  /** skills-local ← skills-remote.lockStash 是否绑定成功。 */
  lockStashBound: boolean;
  /** 接线过程中的中文说明（health 里可见）。 */
  notes: string[];
}

export function makeFeatureState(): FeatureState {
  return { lockStashBound: false, notes: [] };
}

/**
 * 真实模块的加载表（依赖顺序）：**mcp-config → skills-local → skills-remote
 * → lockStash 绑定 → mcp-runtime → prompts-files → mcp-registry**
 *（运行时的 start() 由外壳在路由注册后调用；mcp-registry 只依赖 mcp-config 的现有服务器名）。
 *
 * 降级语义（D-F1「永不失败外壳」）：
 *   - 每个模块的 load 由 ModuleRegistry 独立 try/catch（同步抛与 rejected Promise 都算）；
 *   - 上游缺失时下游**主动抛错**，因此下游在 health 里显示 degraded 并带中文原因，
 *     而不是静默地半残废（例如 mcp-config 挂了，mcp-runtime 必然不可用）；
 *   - LockStash 绑定失败同样只记原因：skills-local 的删除路径会退化成「lock 条目留在
 *     原处」，其余功能不受影响。
 */
export function createFeatureModuleEntries(options: {
  ctx: HubContext;
  /** DSH 官方 MCP 插件（ADR-0010） */
  mcpClient: McpClientLoadState;
  /** 插件根作用域：全局一份的 MCP 服务器挂在这里 */
  root: PluginScope;
  /** 读插件根作用域里已注册的工具 */
  listTools(): RegisteredTool[];
  /** DSH 自带的 yaml 库：技能模块解析 frontmatter 用（ADR-0006）。 */
  yaml: YamlLoadState;
  state: FeatureState;
  /** 调试开关：强制这些模块装载失败（降级验证用，见 devOverrides.failModules）。 */
  failModules?: string[];
  /** DSH 根 ctx：prompts-files 的设置每次请求现读（组合配置可能在运行期变化）。 */
  hostCtx?: unknown;
  /**
   * 调试开关：mcp-registry 走固定夹具、完全不联网（见 devOverrides.registryFixture）。
   * 外壳只在 devOverrides.enabled === true 时才可能传 true；默认 false 走真实网络。
   */
  registryFixture?: boolean;
}): ModuleEntry[] {
  const { ctx, mcpClient, yaml, state } = options;
  const log = ctx.logger;
  const forced = new Set(options.failModules ?? []);

  return [
    {
      name: "mcp-config",
      load: (moduleCtx) => {
        if (forced.has("mcp-config")) {
          throw new Error("调试开关 devOverrides.failModules 要求 mcp-config 失败（降级验证用）");
        }
        const mod = createMcpConfigModule(moduleCtx);
        state.mcpConfig = mod;
        return mod as unknown as HubModule;
      },
    },
    {
      name: "skills-local",
      load: (moduleCtx) => {
        if (forced.has("skills-local")) {
          throw new Error("调试开关 devOverrides.failModules 要求 skills-local 失败（降级验证用）");
        }
        if (yaml.status !== "loaded") throw new Error(yaml.message);
        const mod = createSkillsLocalModule(moduleCtx, { yaml: yaml.yaml });
        state.skillsLocal = mod;
        return mod as unknown as HubModule;
      },
    },
    {
      name: "skills-remote",
      load: (moduleCtx) => {
        if (forced.has("skills-remote")) {
          throw new Error("调试开关 devOverrides.failModules 要求 skills-remote 失败（降级验证用）");
        }
        const local = state.skillsLocal;
        if (local === undefined) {
          throw new Error("依赖 skills-local 未加载：远程技能与来源记录不可用");
        }
        if (yaml.status !== "loaded") throw new Error(yaml.message);
        const mod = createSkillsRemoteModule(moduleCtx, { skills: local.api, yaml: yaml.yaml });
        // 双向绑定：skills-local 删除 user-agents 技能时，lock 条目要跟着进回收站并在恢复时放回。
        try {
          local.bindLockStash(mod.lockStash);
          state.lockStashBound = true;
        } catch (error) {
          state.lockStashBound = false;
          const message = "LockStash 绑定失败：" + errorText(error);
          state.notes.push(message);
          log.warn(message + "（技能删除时 lock 条目将留在原处，其余功能不受影响）");
        }
        state.skillsRemote = mod;
        return mod as unknown as HubModule;
      },
    },
    {
      name: "mcp-runtime",
      load: (moduleCtx) => {
        if (forced.has("mcp-runtime")) {
          throw new Error("调试开关 devOverrides.failModules 要求 mcp-runtime 失败（降级验证用）");
        }
        const config = state.mcpConfig;
        if (config === undefined) {
          throw new Error("依赖 mcp-config 未加载：缺少配置来源，MCP 服务器不会挂载");
        }
        if (mcpClient.status !== "loaded") throw new Error(mcpClient.message);
        const mod = createMcpRuntimeModule(moduleCtx, {
          config: config.source,
          client: mcpClient.plugin,
          root: options.root,
          listTools: options.listTools,
        });
        state.mcpRuntime = mod;
        return mod as unknown as HubModule;
      },
    },
    {
      // 0.8.0：第五个宿主模块。**不依赖任何其他功能模块**（放最后只是为了让上面的顺序不变）。
      // 设置由外壳读（prompt-settings.ts）后注入：模块不能 import platform/host（ADR-0001 规则 1）。
      name: "prompts-files",
      load: (moduleCtx) => {
        if (forced.has("prompts-files")) {
          throw new Error("调试开关 devOverrides.failModules 要求 prompts-files 失败（降级验证用）");
        }
        const mod = createPromptsFilesModule(moduleCtx, { settings: () => readPromptSettings(options.hostCtx) });
        state.promptsFiles = mod;
        return mod as unknown as HubModule;
      },
    },
    {
      name: "presets-manage",
      load: (moduleCtx) => {
        if (forced.has("presets-manage")) {
          throw new Error("调试开关 devOverrides.failModules 要求 presets-manage 失败（降级验证用）");
        }
        const config = state.mcpConfig;
        const skills = state.skillsLocal;
        const prompts = state.promptsFiles;
        if (config === undefined || skills === undefined || prompts === undefined) {
          throw new Error("依赖 mcp-config、skills-local 或 prompts-files 未加载：预设不可用");
        }
        const mod = createPresetsManageModule(moduleCtx, {
          promptContent: createPromptContentAdapter(prompts.impl),
          adapters: {
            prompts: createPromptPresetAdapter(prompts.impl),
            skills: createSkillPresetAdapter(skills.api),
            mcp: createMcpPresetAdapter(config.store),
          },
        });
        state.presetsManage = mod;
        return mod;
      },
    },
    {
      // 0.9.0：第六个宿主模块（Official MCP Registry：搜索、详情、一键生成配置）。
      // 排在 prompts-files 之后，只为不改上面的顺序；它只依赖 mcp-config 的「现有服务器名」。
      name: "mcp-registry",
      load: (moduleCtx) => {
        if (forced.has("mcp-registry")) {
          throw new Error("调试开关 devOverrides.failModules 要求 mcp-registry 失败（降级验证用）");
        }
        const config = state.mcpConfig;
        if (config === undefined) {
          throw new Error("依赖 mcp-config 未加载：拿不到现有服务器名，Registry 的建议名无法去重");
        }
        const mod = createMcpRegistryModule(moduleCtx, {
          // 活值：每次生成建议名现读，别用启动那一刻的快照
          existingNames: () => config.source.get().servers.map((server) => server.serverName),
          ...(options.registryFixture === true ? { fixture: true } : {}),
        });
        state.mcpRegistry = mod;
        return mod as unknown as HubModule;
      },
    },
  ];
}
