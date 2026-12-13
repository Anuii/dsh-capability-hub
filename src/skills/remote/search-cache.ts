import { join } from "node:path";
import type { HubContext } from "../../platform/contract/host.ts";
import { errorText } from "../../shared/error-text.ts";
import { atomicWriteFile, readTextFile } from "../../shared/node/fsx.ts";
import { recordOrEmpty } from "../../shared/request.ts";
import type { SearchResponse, SearchResultItem } from "../contract/remote.ts";

const MAX_ENTRIES = 20;

interface CachedSearch {
  source: "skills.sh";
  query: string;
  at: string;
  route: "direct";
  payload: { results: SearchResultItem[] };
}

// 保留旧缓存的来源前缀，防止同名的其他来源结果混入技能搜索。
function cacheKey(query: string): string {
  return "skills.sh\u0000" + query.trim().toLowerCase();
}

function parseEntry(key: string, raw: unknown): CachedSearch | undefined {
  const { source, query, at, route, payload } = recordOrEmpty(raw);
  if (source !== "skills.sh" || typeof query !== "string" || cacheKey(query) !== key) return undefined;
  if (typeof at !== "string" || !at || route !== "direct") return undefined;
  const { results } = recordOrEmpty(payload);
  if (!Array.isArray(results) || !results.every(isSearchResult)) return undefined;
  return { source, query, at, route, payload: { results } };
}

function isSearchResult(value: unknown): value is SearchResultItem {
  const { name, repo } = recordOrEmpty(value);
  return typeof name === "string" && typeof repo === "string";
}

async function readCache(file: string): Promise<Map<string, CachedSearch>> {
  const cache = new Map<string, CachedSearch>();
  const text = await readTextFile(file);
  if (!text) return cache;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return cache;
  }
  const { version, order, entries } = recordOrEmpty(raw);
  if (version !== 1 || !Array.isArray(order)) return cache;
  const records = recordOrEmpty(entries);
  // 旧文件可能重复登记或漏登关键词，保留首次出现的顺序，缺漏的排在末尾。
  for (const key of new Set([...order, ...Object.keys(records)])) {
    if (typeof key !== "string") continue;
    const entry = parseEntry(key, records[key]);
    if (entry) cache.set(key, entry);
  }
  return cache;
}

async function remember(file: string, entry: CachedSearch): Promise<void> {
  const cache = await readCache(file);
  const key = cacheKey(entry.query);
  cache.delete(key);
  cache.set(key, entry);
  const recent = [...cache].slice(-MAX_ENTRIES);
  const data = { version: 1, order: recent.map(([key]) => key), entries: Object.fromEntries(recent) };
  await atomicWriteFile(file, JSON.stringify(data, null, 2) + "\n");
}

export async function searchWithCache(options: {
  ctx: Pick<HubContext, "hubHome" | "logger">;
  query: string;
  load(): Promise<SearchResultItem[]>;
  now?: () => Date;
}): Promise<SearchResponse> {
  const { ctx, query, load, now } = options;
  const file = join(ctx.hubHome, "search-cache.json");
  let results: SearchResultItem[];
  try {
    results = await load();
  } catch (error) {
    const { code } = recordOrEmpty(error);
    if (code !== "UPSTREAM" && code !== "RATE_LIMITED") throw error;
    const cached = (await readCache(file)).get(cacheKey(query));
    if (!cached) throw error;
    const { at, payload } = cached;
    ctx.logger.warn(
      `skills-remote: 搜索「${query}」失败，改用 ${at} 的缓存结果（${payload.results.length} 条）：${errorText(error)}`,
    );
    return { results: payload.results, provenance: { route: "cache", at } };
  }
  const at = (now?.() ?? new Date()).toISOString();
  try {
    await remember(file, { source: "skills.sh", query, at, route: "direct", payload: { results } });
    ctx.logger.debug(`skills-remote: 搜索「${query}」的结果已写入搜索缓存`);
  } catch (error) {
    ctx.logger.warn("skills-remote: 写搜索缓存失败（本次搜索结果照常返回）：" + errorText(error));
  }
  return { results, provenance: { route: "direct", at } };
}
