import type { HubModule, RouteRequest } from "../../platform/contract/host.ts";
import { badRequest, rateLimited, upstream } from "../../shared/errors.ts";
import { registryPage } from "../rules/catalog.ts";

const MAX_BYTES = 2 * 1024 * 1024;

async function readPage(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty");
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return registryPage(JSON.parse(text + decoder.decode()));
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("oversize");
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function search(req: RouteRequest, request: typeof fetch) {
  const q = req.query.q?.trim() ?? "";
  const cursor = req.query.cursor ?? "";
  if (q.length > 200 || cursor.length > 2048) throw badRequest("搜索内容或分页参数过长。");
  const url = new URL("https://registry.modelcontextprotocol.io/v0.1/servers");
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", "20");
  if (q) url.searchParams.set("search", q);
  if (cursor) url.searchParams.set("cursor", cursor);
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(45_000)]);
  const response = await request(url, { signal, redirect: "error" }).catch(() => undefined);
  if (!response)
    throw upstream(signal.aborted ? "目录查询已取消或超时，请重试。" : "无法连接 Official MCP Registry，请检查网络。");
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) throw rateLimited("目录请求过于频繁，请稍后重试。");
    throw upstream(`目录查询失败（HTTP ${response.status}）。`);
  }
  try {
    return await readPage(response);
  } catch {
    throw upstream("目录响应不完整或格式异常，请重试。");
  }
}

/** 只读代理。安装走浏览器的官方连接器，不经此路由传送任何表单或凭据。 */
export function createRegistryModule(request: typeof fetch = fetch): HubModule {
  return { routes: { "GET mcp-registry/search": (req) => search(req, request) } };
}
