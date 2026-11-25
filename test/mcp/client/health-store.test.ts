/**
 * health-store.ts：GET health 的自动补读与手动重读。网络与定时器都是 fake，不做真实等待。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createHealthStore,
  HEALTH_POLL_INTERVAL_MS,
  HEALTH_POLL_LIMIT,
  type TimerAdapter,
} from "../../../src/mcp/client/health-store.ts";
import type { HealthPayload } from "../../../src/platform/client/api.ts";

interface Deferred {
  resolve(payload: HealthPayload): void;
  reject(error: Error): void;
}

/** 排队中的定时器（fake）。 */
function fakeTimer() {
  let seq = 0;
  const queued = new Map<number, { callback: () => void; ms: number }>();
  const timer: TimerAdapter = {
    setTimeout(callback, ms) {
      seq += 1;
      queued.set(seq, { callback, ms });
      return seq;
    },
    clearTimeout(handle) {
      if (typeof handle === "number") queued.delete(handle);
    },
  };
  /** 跑掉到期的补读（默认只跑最近排队的那一个）。 */
  const flush = (): void => {
    const entry = [...queued.entries()].pop();
    if (entry === undefined) return;
    queued.delete(entry[0]);
    entry[1].callback();
  };
  return { timer, queued, flush };
}

/** 每次调用都挂起，由测试决定何时成功 / 失败 / 晚到。 */
function fakeRead() {
  const pending: Deferred[] = [];
  const read = (): Promise<HealthPayload> =>
    new Promise<HealthPayload>((resolve, reject) => pending.push({ resolve, reject }));
  const settle = async (index: number, payload: HealthPayload): Promise<void> => {
    pending[index]?.resolve(payload);
    await Promise.resolve();
  };
  return { read, pending, settle };
}

function healthWith(...states: string[]): HealthPayload {
  return {
    mcpServers: states.map((state) => ({ name: "s-" + state, scope: "global", state, toolCount: 0, sessions: 0 })),
  } as unknown as HealthPayload;
}

const CONNECTING = healthWith("connecting");
const CONNECTED = healthWith("connected");

function setup() {
  const clock = fakeTimer();
  const source = fakeRead();
  const store = createHealthStore({ read: source.read, timer: clock.timer });
  return { store, clock, source };
}

test("自动开始立即读一次；快照只暴露 health", async () => {
  const { store, source, clock } = setup();
  assert.equal(source.pending.length, 0, "创建时不读");
  store.start();
  assert.equal(source.pending.length, 1, "自动开始立即读一次");
  assert.deepEqual(store.state.get(), {}, "还没读到就没有 health");
  await source.settle(0, CONNECTED);
  assert.equal(store.state.get().health, CONNECTED);
  assert.deepEqual(Object.keys(store.state.get()), ["health"], "快照只有 health");
  assert.equal(clock.queued.size, 0, "终态不续排");
});

test("connecting 每 1000ms 补读，读到终态就停", async () => {
  const { store, source, clock } = setup();
  store.start();
  await source.settle(0, CONNECTING);
  assert.equal(clock.queued.size, 1, "connecting 排下一次补读");
  assert.equal([...clock.queued.values()][0]?.ms, HEALTH_POLL_INTERVAL_MS);
  clock.flush();
  assert.equal(source.pending.length, 2, "到期后补读");
  await source.settle(1, CONNECTED);
  assert.equal(store.state.get().health, CONNECTED);
  assert.equal(clock.queued.size, 0, "终态不续排");
});

test("attempt 到 10 停止：共 11 次读取，之后不再续排", async () => {
  const { store, source, clock } = setup();
  assert.equal(HEALTH_POLL_LIMIT, 10, "补读上限是 10");
  store.start();
  for (let attempt = 0; attempt <= HEALTH_POLL_LIMIT; attempt += 1) {
    assert.equal(source.pending.length, attempt + 1, "第 " + attempt + " 次读取已发出");
    await source.settle(attempt, CONNECTING);
    if (attempt < HEALTH_POLL_LIMIT) {
      assert.equal(clock.queued.size, 1, "第 " + attempt + " 次之后还要补读");
      clock.flush();
    }
  }
  assert.equal(source.pending.length, 11);
  assert.equal(clock.queued.size, 0, "到 10 就停");
});

test("读取失败保持旧快照，也不续排", async () => {
  const { store, source, clock } = setup();
  store.start();
  await source.settle(0, CONNECTED);
  store.start();
  source.pending[1]?.reject(new Error("接口 500"));
  await Promise.resolve();
  assert.equal(store.state.get().health, CONNECTED, "读不到就保持现状");
  assert.equal(clock.queued.size, 0);
});

test("stop 之后旧 timer 与晚到响应都失效", async () => {
  const { store, source, clock } = setup();
  store.start();
  await source.settle(0, CONNECTING);
  assert.equal(clock.queued.size, 1, "补读已经排上");
  store.stop();
  assert.equal(clock.queued.size, 0, "停止清掉旧 timer");
  clock.flush();
  assert.equal(source.pending.length, 1, "停止后不再补读");

  const { store: late, source: lateSource, clock: lateClock } = setup();
  late.start();
  late.stop();
  await lateSource.settle(0, CONNECTED);
  assert.equal(late.state.get().health, undefined, "停止后晚到的响应不再写入");
  assert.equal(lateClock.queued.size, 0);
});

test("配置变化重启：旧 timer 与在途响应作废，新的一次从零开始", async () => {
  const { store, source, clock } = setup();
  store.start();
  await source.settle(0, CONNECTING);
  assert.equal(clock.queued.size, 1);
  store.start();
  assert.equal(clock.queued.size, 0, "旧 timer 作废");
  assert.equal(source.pending.length, 2, "重启立即再读一次");
  await source.settle(1, CONNECTED);
  assert.equal(store.state.get().health, CONNECTED);
});

test("手动重读复用同一条读取路径，且不续排", async () => {
  const { store, source, clock } = setup();
  store.start();
  await source.settle(0, CONNECTED);
  store.recheck();
  assert.equal(source.pending.length, 2);
  await source.settle(1, CONNECTING);
  assert.equal(store.state.get().health, CONNECTING);
  assert.equal(clock.queued.size, 0, "手动重读不补读");
});
