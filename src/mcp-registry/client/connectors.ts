import type { ConnectorDraft } from "../contract/registry.ts";

type Snapshot = { available: false } | { available: true; revision: string; servers: readonly { name?: string }[] };
type Subscription = AsyncIterable<{ value: Snapshot }> & { dispose(): Promise<void> };
interface Remote {
  connectors: {
    watchServers(signal: AbortSignal): unknown;
    saveServer(
      draft: ConnectorDraft,
      revision: string,
      id: string | undefined,
    ): Promise<{ ok: true } | { ok: false; error: { code: string } }>;
  };
  $stream(options: { name: string; open(signal: AbortSignal): unknown; ended(): Error }): Subscription;
}

export interface Target {
  names: string[];
  add(draft: ConnectorDraft): Promise<"saved" | "conflict" | "refused" | "unknown">;
}

interface RemoteScope {
  remote?: unknown;
  effect?(callback: () => () => void, label?: string): unknown;
}

/** 可选订阅官方连接器；根面板不依赖它，缺席时 MCP 发现仍能只读浏览。 */
export function createConnectorRemoteSource(ctx: unknown): () => unknown {
  const view = ctx as { inject?(dependencies: string[], callback: (scope: RemoteScope) => void): unknown };
  let active: { remote: unknown } | undefined;
  view.inject?.(["remote", "remote.connectors"], (scope) => {
    if (!scope.remote || !scope.effect) return;
    const current = { remote: scope.remote };
    active = current;
    scope.effect(
      () => () => {
        if (active === current) active = undefined;
      },
      "capability-hub: MCP connector scope",
    );
  });
  return () => active?.remote;
}

// 与 DSH 的「添加 MCP 服务器」使用同一个 owner-only Remote。只取一帧，
// 不保留 raw 配置，不传行 id（只新增），也绝不在失败后重放安装。
export async function connect(getRemote: () => unknown, signal: AbortSignal): Promise<Target | undefined> {
  const remote = getRemote() as Remote | undefined;
  const api = remote?.connectors;
  if (!api?.watchServers || !api.saveServer || !remote?.$stream || signal.aborted) return;
  const stream = remote.$stream({
    name: "MCP discovery",
    open: (s) => api.watchServers(s),
    ended: () => new Error("closed"),
  });
  const stop = () => {
    void stream.dispose().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for await (const { value } of stream) {
      if (signal.aborted || !value.available || !value.revision) return;
      const { revision } = value;
      return {
        names: value.servers.flatMap((row) => (row.name ? [row.name] : [])),
        async add(draft) {
          try {
            // Remote 的可选参数仍占实参位置；undefined 表示新增，编码时不会写入 id。
            const answer = await api.saveServer(draft, revision, undefined);
            if (answer.ok) return "saved";
            if (answer.error.code === "connectors/conflict") return "conflict";
            return answer.error.code === "connectors/refused" ? "refused" : "unknown";
          } catch {
            return "unknown";
          }
        },
      };
    }
  } finally {
    signal.removeEventListener("abort", stop);
    if (!signal.aborted) await stream.dispose();
  }
}
