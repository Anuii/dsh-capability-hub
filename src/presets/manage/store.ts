import { promises as fs } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "../../shared/node/fsx.ts";
import type { HubLogger } from "../../platform/contract/host.ts";
import type { PresetCategory, PresetEnabled, PresetPrompt, StoredPreset } from "../contract/presets.ts";
import { normalizeIds } from "../rules/snapshot.ts";

export interface PresetsStore {
  readonly warnings: string[];
  ready(): Promise<void>;
  get(): readonly StoredPreset[];
  save(mutator: (draft: StoredPreset[]) => void): Promise<void>;
}

export interface PresetsStoreOptions {
  now?: () => Date;
  id?: () => string;
}

export function createPresetsStore(hubHome: string, logger: HubLogger, opts: PresetsStoreOptions = {}): PresetsStore {
  const dir = join(hubHome, "presets");
  const filePath = join(dir, "presets.v3.json");
  const legacyPath = join(dir, "presets.json");
  let current: StoredPreset[] = [];
  let warnings: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const warn = (message: string): void => {
    warnings.push(message);
    logger.warn("presets-manage: " + message);
  };
  const readDisk = () => readPresets(filePath, legacyPath, opts, warn);
  const readyPromise = readDisk().then((file) => {
    current = file;
  });

  return {
    get warnings() {
      return [...warnings];
    },
    ready: () => readyPromise,
    get: () => current,
    async save(mutator) {
      const run = async (): Promise<void> => {
        await readyPromise;
        const draft = await readDisk();
        mutator(draft);
        await writePresets(filePath, draft);
        current = draft;
        warnings = [];
      };
      const chained = queue.then(run, run);
      queue = chained.catch(() => undefined);
      await chained;
    },
  };
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readPresets(
  path: string,
  legacyPath: string,
  opts: PresetsStoreOptions,
  warn: (message: string) => void,
): Promise<StoredPreset[]> {
  // 旧版会把缺少第三类开关的文件判为损坏；仅在新版不存在时读取旧文件。
  const current = await readOptional(path);
  const text = current ?? (await readOptional(legacyPath));
  if (text === undefined || text.trim() === "") return [];
  try {
    const value: unknown = JSON.parse(text);
    const versions = current === undefined ? [1, 2] : [3];
    if (
      !isRecord(value) ||
      typeof value.version !== "number" ||
      !versions.includes(value.version) ||
      !Array.isArray(value.presets)
    ) {
      throw new Error(`顶层必须是 { version: ${versions.join(" | ")}, presets: [] }`);
    }
    return value.presets.map(parsePreset);
  } catch (error) {
    const source = current === undefined ? legacyPath : path;
    const suffix = stamp(opts.now?.() ?? new Date()) + "-" + (opts.id?.() ?? crypto.randomUUID()).slice(0, 8);
    const backup = source + ".corrupt-" + suffix;
    await fs.copyFile(source, backup, fs.constants.COPYFILE_EXCL);
    // 恢复时也保留新版文件，避免下一次启动重新导入已删除的旧预设。
    await writePresets(path, []);
    warn("预设文件损坏，已备份为 " + backup + "：" + (error as Error).message);
    return [];
  }
}

function writePresets(path: string, presets: StoredPreset[]): Promise<void> {
  const text = JSON.stringify({ version: 3, presets }, null, 2);
  return atomicWriteFile(path, text + "\n", { mode: 0o600 });
}

function parsePreset(value: unknown, index: number): StoredPreset {
  if (!isRecord(value)) throw new Error("presets[" + index + "] 必须是对象");
  for (const key of ["id", "name", "createdAt", "updatedAt"]) {
    if (typeof value[key] !== "string" || value[key] === "") throw new Error("预设缺少 " + key);
  }
  return {
    id: value.id as string,
    name: value.name as string,
    createdAt: value.createdAt as string,
    updatedAt: value.updatedAt as string,
    enabled: parseEnabled(value.enabled),
    ...(value.prompt === undefined ? {} : { prompt: parsePrompt(value.prompt) }),
  };
}

function parsePrompt(value: unknown): PresetPrompt {
  if (!isRecord(value) || typeof value.enabled !== "boolean" || typeof value.content !== "string") {
    throw new Error("prompt 必须是 { enabled: boolean, content: string }");
  }
  return { enabled: value.enabled, content: value.content };
}

function parseEnabled(value: unknown): PresetEnabled {
  if (!isRecord(value)) throw new Error("预设缺少 enabled");
  return {
    prompts: parseIds(value.prompts, "prompts"),
    skills: parseIds(value.skills, "skills"),
  };
}

function parseIds(value: unknown, category: PresetCategory): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || id === "")) {
    throw new Error("enabled." + category + " 必须是非空字符串数组");
  }
  return normalizeIds(value as string[]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stamp(date: Date): string {
  return date.toISOString().replaceAll(":", "-").replaceAll(".", "-");
}
