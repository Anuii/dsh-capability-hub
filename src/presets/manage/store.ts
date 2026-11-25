import { promises as fs } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "../../shared/node/fsx.ts";
import type { HubLogger } from "../../platform/contract/host.ts";
import type { PresetCategory, PresetEnabled, PresetPrompt, PresetsFile, StoredPreset } from "../contract/presets.ts";
import { normalizeIds } from "../rules/snapshot.ts";

export interface PresetsStore {
  readonly path: string;
  readonly warnings: string[];
  ready(): Promise<void>;
  get(): PresetsFile;
  save(mutator: (draft: PresetsFile) => void): Promise<void>;
}

export interface PresetsStoreOptions {
  now?: () => Date;
  id?: () => string;
}

export function createPresetsStore(hubHome: string, logger: HubLogger, opts: PresetsStoreOptions = {}): PresetsStore {
  const filePath = join(hubHome, "presets", "presets.json");
  const now = opts.now ?? (() => new Date());
  const id = opts.id ?? (() => crypto.randomUUID());
  let current = emptyFile();
  let warnings: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const warn = (message: string): void => {
    warnings.push(message);
    logger.warn("presets-manage: " + message);
  };
  const readDisk = (): Promise<PresetsFile> => readPresetFile(filePath, now, id, warn);
  const readyPromise = readDisk().then((file) => {
    current = file;
  });

  return {
    path: filePath,
    get warnings() {
      return [...warnings];
    },
    ready: () => readyPromise,
    get: () => current,
    async save(mutator) {
      const run = async (): Promise<void> => {
        await readyPromise;
        const draft = structuredClone(await readDisk());
        draft.version = 2;
        mutator(draft);
        await atomicWriteFile(filePath, JSON.stringify(draft, null, 2) + "\n", { mode: 0o600 });
        current = draft;
        warnings = [];
      };
      const chained = queue.then(run, run);
      queue = chained.catch(() => undefined);
      await chained;
    },
  };
}

async function readPresetFile(
  filePath: string,
  now: () => Date,
  id: () => string,
  warn: (message: string) => void,
): Promise<PresetsFile> {
  let text: string;
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyFile();
    throw error;
  }
  if (text.trim() === "") return emptyFile();
  try {
    return parseFile(text);
  } catch (error) {
    const backup = filePath + ".corrupt-" + stamp(now()) + "-" + id().slice(0, 8);
    await fs.rename(filePath, backup);
    warn("预设文件损坏，已备份为 " + backup + "：" + (error as Error).message);
    return emptyFile();
  }
}

function emptyFile(): PresetsFile {
  return { version: 2, presets: [] };
}

function parseFile(text: string): PresetsFile {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || (value.version !== 1 && value.version !== 2) || !Array.isArray(value.presets)) {
    throw new Error("顶层必须是 { version: 1 | 2, presets: [] }");
  }
  return { version: 2, presets: value.presets.map(parsePreset) };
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
    mcp: parseIds(value.mcp, "mcp"),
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
