import type { McpStore } from "../../mcp/config/store.ts";
import type { PromptsFilesImpl } from "../../prompts/files/api.ts";
import type { SkillsLocalApi } from "../../skills/contract/local.ts";
import { errorText } from "../../shared/error-text.ts";
import type {
  PresetCategoryAdapter,
  PresetItem,
  PresetItemFailure,
  PresetPrompt,
  PresetPromptContentAdapter,
} from "../../presets/contract/presets.ts";

export function createPromptPresetAdapter(prompts: PromptsFilesImpl): PresetCategoryAdapter {
  const list = async (): Promise<PresetItem[]> => {
    const result = await prompts.list();
    return result.layers
      .filter((layer) => layer.scope === "global")
      .flatMap((layer) => layer.files)
      .map((file) => ({ id: file.id, label: file.displayPath, enabled: !file.disabled }));
  };
  return {
    list,
    apply: (enabledIds) => applyItems(list(), enabledIds, (id, enabled) => prompts.setEnabled(id, enabled)),
  };
}

export function createPromptContentAdapter(prompts: PromptsFilesImpl): PresetPromptContentAdapter {
  return {
    capture: () => capturePrompt(prompts),
    apply: (prompt) => applyPrompt(prompts, prompt),
  };
}

export function createSkillPresetAdapter(skills: SkillsLocalApi): PresetCategoryAdapter {
  const list = async (): Promise<PresetItem[]> => {
    const result = await skills.list({});
    return result.skills
      .filter((skill) => isManagedSkill(skill.rootId, skill.writable, skill.format.safeToToggle))
      .map((skill) => ({
        id: skill.id,
        label: skill.name ?? skill.dirName,
        enabled: !skill.modelInvocationDisabled,
      }));
  };
  return {
    list,
    async apply(enabledIds) {
      const enabled = new Set(enabledIds);
      const items = (await list()).filter((item) => item.enabled !== enabled.has(item.id));
      if (items.length === 0) return [];
      const changes = items.map(({ id }) => ({ id, enabled: enabled.has(id) }));
      const failures = await skills.setEnabledBatch(changes);
      const labels = new Map(items.map((item) => [item.id, item.label]));
      return failures.map(({ id, message }) => ({ id, label: labels.get(id) ?? id, message }));
    },
  };
}

export function createMcpPresetAdapter(store: McpStore): PresetCategoryAdapter {
  return {
    async list() {
      await store.ready();
      return store.get().servers.map((server) => ({
        id: server.serverName,
        label: server.serverName,
        enabled: !server.disabled,
      }));
    },
    async apply(enabledIds) {
      const enabled = new Set(enabledIds);
      await store.save((draft) => {
        for (const server of draft.servers) {
          if (typeof server.serverName !== "string") continue;
          if (enabled.has(server.serverName)) delete server.disabled;
          else server.disabled = true;
        }
      });
      return [];
    },
  };
}

async function capturePrompt(prompts: PromptsFilesImpl): Promise<PresetPrompt> {
  const result = await prompts.list();
  const file = result.layers.find((layer) => layer.scope === "global")?.files[0];
  if (file === undefined) return { enabled: false, content: "" };
  const view = await prompts.view(file.id);
  return { enabled: !file.disabled, content: view.content };
}

async function applyPrompt(prompts: PromptsFilesImpl, prompt: PresetPrompt): Promise<PresetItemFailure[]> {
  const result = await prompts.list();
  const current = result.layers.find((layer) => layer.scope === "global")?.files[0];
  if (current === undefined) {
    if (prompt.content === "" && !prompt.enabled) return [];
    const created = await prompts.create("global");
    if (prompt.content !== "") {
      await prompts.save({ id: created.file.id, content: prompt.content, baseVersion: created.file.version });
    }
    await prompts.setEnabled(created.file.id, prompt.enabled);
    return [];
  }
  const view = await prompts.view(current.id);
  if (view.content !== prompt.content) {
    await prompts.save({ id: current.id, content: prompt.content, baseVersion: view.file.version });
  }
  if (current.disabled === prompt.enabled) await prompts.setEnabled(current.id, prompt.enabled);
  return [];
}

function isManagedSkill(rootId: string, writable: boolean, safeToToggle: boolean): boolean {
  return (rootId === "user-agents" || rootId === "user-dsh") && writable && safeToToggle;
}

async function applyItems(
  itemsPromise: Promise<PresetItem[]>,
  enabledIds: readonly string[],
  setEnabled: (id: string, enabled: boolean) => Promise<unknown>,
): Promise<PresetItemFailure[]> {
  const items = await itemsPromise;
  const enabled = new Set(enabledIds);
  const failures: PresetItemFailure[] = [];
  for (const item of items) {
    const next = enabled.has(item.id);
    if (item.enabled === next) continue;
    try {
      await setEnabled(item.id, next);
    } catch (error) {
      failures.push({ id: item.id, label: item.label, message: errorText(error) });
    }
  }
  return failures;
}
