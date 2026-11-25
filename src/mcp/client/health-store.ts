/**
 * MCP 页的连接失败提示：GET health 的读取与补读（ADR-0005）。
 *
 * 规则都在这里（组件只订阅快照、渲染横幅）：
 *   - 自动开始立即读一次；读到 connecting 就每 1 秒补读，attempt 到 10 停（官方插件连不上很快变 failed，
 *     不能常驻轮询）；
 *   - 终态不续排；读失败保持旧快照（提示只是锦上添花，绝不因此报错）；
 *   - 重启（配置变化）与停止都让旧 timer 与在途响应作废；
 *   - 手动重读走同一条读取路径，只是不补读。
 *
 * 网络与定时器都经参数注入（正式运行是 fetchHealth 与 setTimeout，单测是 fake）；不 import React，
 * 也不建全局单例：每个页面自己 createHealthStore() 一份。
 */

import { createStore, type Store } from "../../kit/store.ts";
import type { HealthPayload } from "../../platform/client/api.ts";

/** 定时器 adapter（单测换 fake，不做真实等待）。 */
export interface TimerAdapter {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** 补读上限：attempt 从 0 数，到 10 就不再续排（与 0.9.0 的 tick 一致，共 11 次读取）。 */
export const HEALTH_POLL_LIMIT = 10;

/** 补读间隔（毫秒）。 */
export const HEALTH_POLL_INTERVAL_MS = 1000;

export interface HealthStoreState {
  /** 最近一次读到的 health；读失败时保持上一次的值。 */
  health?: HealthPayload;
}

export interface HealthStoreDeps {
  read(): Promise<HealthPayload>;
  timer: TimerAdapter;
}

export interface HealthStore {
  readonly state: Store<HealthStoreState>;
  /** 立即读一次并开始补读；再次调用（配置变化）先作废旧 timer 与在途响应。 */
  start(): void;
  /** 手动重读一次：同一条读取路径，不补读。 */
  recheck(): void;
  /** 停止补读：旧 timer 与在途响应一并作废，快照保持不动。 */
  stop(): void;
}

/** 一次读取会话的全部可变状态（工厂里只建一次）。 */
interface Session {
  readonly read: () => Promise<HealthPayload>;
  readonly timer: TimerAdapter;
  readonly state: Store<HealthStoreState>;
  /** 每次重启 / 停止都递增：代次对不上的响应（晚到的）直接丢掉。 */
  generation: number;
  /** 排队中的补读句柄。 */
  pending: unknown;
}

/** health 里还有服务器在 connecting：只有这种瞬态才值得补读。 */
function hasConnecting(health: HealthPayload): boolean {
  const rows = Array.isArray(health.mcpServers) ? health.mcpServers : [];
  return rows.some((row) => row?.state === "connecting");
}

/** 作废在途响应与排队的补读（重启 / 停止时调用）。 */
function invalidate(session: Session): void {
  session.generation += 1;
  if (session.pending === undefined) return;
  session.timer.clearTimeout(session.pending);
  session.pending = undefined;
}

/**
 * 读一次 health。pollsLeft 是还能补读的次数：undefined 表示手动重读（不补读）。
 * 读失败就当没读（保持旧快照）；代次对不上的晚到结果一律丢掉。
 */
function readHealth(session: Session, pollsLeft: number | undefined): void {
  const mine = session.generation;
  void session.read().then(
    (payload) => {
      if (mine !== session.generation) return;
      session.state.patch({ health: payload });
      if (pollsLeft === undefined || pollsLeft <= 0 || !hasConnecting(payload)) return;
      session.pending = session.timer.setTimeout(() => {
        session.pending = undefined;
        readHealth(session, pollsLeft - 1);
      }, HEALTH_POLL_INTERVAL_MS);
    },
    () => {
      /* 读不到就保持现状 */
    },
  );
}

export function createHealthStore(deps: HealthStoreDeps): HealthStore {
  const session: Session = {
    read: () => deps.read(),
    timer: deps.timer,
    state: createStore<HealthStoreState>({}),
    generation: 0,
    pending: undefined,
  };
  return {
    state: session.state,
    start() {
      invalidate(session);
      readHealth(session, HEALTH_POLL_LIMIT);
    },
    recheck() {
      readHealth(session, undefined);
    },
    stop() {
      invalidate(session);
    },
  };
}
