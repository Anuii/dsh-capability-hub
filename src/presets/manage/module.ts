import type { HubContext, HubModule, RouteHandler } from "../../platform/contract/host.ts";
import { badRequest, validation } from "../../shared/errors.ts";
import { asRecord, requireBoolean, requireInput, requireString } from "../../shared/request.ts";
import type { PresetPrompt, PresetResult } from "../contract/presets.ts";
import { PresetsService } from "./service.ts";
import { createPresetsStore, type PresetsStore, type PresetsStoreOptions } from "./store.ts";
import type { PresetAdapters, PresetPromptContentAdapter } from "../contract/presets.ts";

export interface PresetsManageModule extends HubModule {
  store: PresetsStore;
  ready(): Promise<void>;
}

export interface PresetsManageOptions extends PresetsStoreOptions {
  adapters: PresetAdapters;
  promptContent: PresetPromptContentAdapter;
  store?: PresetsStore;
}

export function createPresetsManageModule(ctx: HubContext, opts: PresetsManageOptions): PresetsManageModule {
  const store = opts.store ?? createPresetsStore(ctx.hubHome, ctx.logger, opts);
  const service = new PresetsService({
    adapters: opts.adapters,
    promptContent: opts.promptContent,
    store,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    ...(opts.id === undefined ? {} : { id: opts.id }),
  });

  function route(handler: RouteHandler): RouteHandler {
    return async (req) => {
      await store.ready();
      return await handler(req);
    };
  }

  return {
    store,
    ready: () => store.ready(),
    routes: {
      "GET presets/list": route(() => service.list()),
      "POST presets/create": route(async (req) => service.create(presetName(req.body))),
      "POST presets/overwrite": route(async (req) => service.overwrite(requestId(req.body))),
      "POST presets/rename": route(async (req) => rename(req, service)),
      "POST presets/delete": route(async (req) => service.remove(requestId(req.body))),
      "POST presets/apply": route(async (req) => service.apply(requestId(req.body))),
      "GET presets/prompt-content": route(async (req) => service.getPromptContent(requireString(req.query.id, "id"))),
      "POST presets/prompt-content": route(async (req) => {
        const id = requestId(req.body);
        return await service.savePromptContent(id, promptInput(req.body));
      }),
    },
  };
}

function requestId(body: unknown): string {
  return requireString(asRecord(body).id, "id");
}

function presetName(body: unknown): string {
  const name = requireInput(asRecord(body), "name", "预设名称");
  if (name.length > 40) throw validation("预设名称不能超过 40 个字符。", [{ path: "name", message: "最多 40 个字符" }]);
  return name;
}

function promptInput(body: unknown): PresetPrompt {
  const record = asRecord(body);
  if (typeof record.content !== "string") throw badRequest("参数 content 必须是字符串。");
  return { enabled: requireBoolean(record.enabled, "enabled"), content: record.content };
}

function rename(req: Parameters<RouteHandler>[0], service: PresetsService): Promise<PresetResult> {
  return service.rename(requestId(req.body), presetName(req.body));
}
