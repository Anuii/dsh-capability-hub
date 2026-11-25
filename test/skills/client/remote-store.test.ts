/**
 * 远程共享 store 的单测（纯数据，不碰 DOM / React）。
 *
 * 检查 / 更新走 createRemoteStore 的 adapter（正式运行是 data.ts 的 HTTP 封装），
 * 所以这里用内存 fake 断言请求参数、错误文案、在途计数与结果合并。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRemoteStore, type UpdateAdapter } from "../../../src/skills/client/remote/store.ts";
import type { SourceEntry, UpdateApplyResult, UpdateCheckResult } from "../../../src/skills/contract/remote.ts";

const one = (skillId: string) => ({ skillId });

function entry(skillId: string): SourceEntry {
  return { skillId, repo: "a/b", ref: "main", skillPath: "x/SKILL.md", store: "hub" };
}

/** 内存 adapter：记下调用；个别方法可以覆盖。 */
function fake(overrides: Partial<UpdateAdapter> = {}): UpdateAdapter & { calls: string[] } {
  const calls: string[] = [];
  const base: UpdateAdapter = {
    check: async (ids) => {
      calls.push("check:" + (ids ?? ["*"]).join(","));
      return {
        results: (ids ?? ["a"]).map((skillId) => ({ skillId, status: "up-to-date" as const })),
        auth: "anonymous",
      };
    },
    apply: async (ids) => {
      calls.push("apply:" + ids.join(","));
      return { results: ids.map((skillId) => ({ skillId, ok: true })) };
    },
  };
  return Object.assign({ ...base, ...overrides }, { calls });
}

test("初始快照：未加载、无来源、无检查结果、没有在途项", () => {
  const store = createRemoteStore(fake());
  const snapshot = store.state.get();
  assert.equal(snapshot.sourcesLoaded, false);
  assert.deepEqual(snapshot.sources, {});
  assert.deepEqual(snapshot.checks, {});
  assert.equal(snapshot.checking, false);
  assert.equal(snapshot.applying, false);
  assert.deepEqual([...snapshot.checkingSkills], []);
  assert.deepEqual([...snapshot.applyingSkills], []);
});

test("setSources 建索引并置已加载；upsert / remove 只动一条", () => {
  const store = createRemoteStore(fake());
  store.setSources([entry("user-agents:a"), entry("user-dsh:b")]);
  let snapshot = store.state.get();
  assert.equal(snapshot.sourcesLoaded, true);
  assert.equal(Object.keys(snapshot.sources).length, 2);
  assert.equal(snapshot.sources["user-dsh:b"]!.repo, "a/b");

  store.upsertSource(entry("user-agents:c"));
  assert.equal(Object.keys(store.state.get().sources).length, 3);

  store.removeSource("user-agents:a");
  snapshot = store.state.get();
  assert.equal(snapshot.sources["user-agents:a"], undefined);
  assert.equal(Object.keys(snapshot.sources).length, 2);
});

test("setChecks 合并结果（只动 checks，不再记凭据与配额）", () => {
  const store = createRemoteStore(fake());
  store.setChecks([{ skillId: "a", status: "up-to-date" }]);
  assert.deepEqual(store.state.get().checks, { a: { skillId: "a", status: "up-to-date" } });
  store.setChecks([{ skillId: "b", status: "update-available" }]);
  const snapshot = store.state.get();
  assert.equal(snapshot.checks["a"]!.status, "up-to-date");
  assert.equal(snapshot.checks["b"]!.status, "update-available");
  // 快照里不再有凭据模式 / 剩余配额（使用者决定去掉「⋯」里的 GitHub 凭据项）
  assert.equal("auth" in snapshot, false);
  assert.equal("rateLimitRemaining" in snapshot, false);
});

test("订阅：变更会通知，取消订阅后不再通知，订阅者抛错不影响别人", () => {
  const store = createRemoteStore(fake());
  let hits = 0;
  const unsubscribe = store.state.subscribe(() => {
    hits += 1;
  });
  const boom = store.state.subscribe(() => {
    throw new Error("订阅者自己的异常");
  });
  store.state.patch({ checking: true });
  assert.equal(hits, 1);
  assert.equal(store.state.get().checking, true);
  unsubscribe();
  boom();
  store.state.patch({ checking: false });
  assert.equal(hits, 1);
});

test("reset 回到初始态", () => {
  const store = createRemoteStore(fake());
  store.setSources([entry("a")]);
  store.setChecks([{ skillId: "a", status: "up-to-date" }]);
  store.reset();
  assert.equal(store.state.get().sourcesLoaded, false);
  assert.deepEqual(store.state.get().checks, {});
});

test("check 单个 id：只查它，结果并进 checks，busy 复位", async () => {
  const adapter = fake();
  const store = createRemoteStore(adapter);
  const outcome = await store.check(["user-agents:a"], "C:/ws", "batch");
  assert.equal(outcome.ok, true);
  assert.deepEqual(adapter.calls, ["check:user-agents:a"]);
  assert.deepEqual(store.state.get().checks["user-agents:a"], { skillId: "user-agents:a", status: "up-to-date" });
  assert.equal(store.state.get().checking, false);
});

test("check 多个 id 与「全部检查」都交给 adapter，合并保留别的行", async () => {
  const adapter = fake();
  const store = createRemoteStore(adapter);
  store.setCheck({ skillId: "keep", status: "no-source" });
  const many = await store.check(["a", "b"], undefined, "batch");
  assert.equal(many.ok, true);
  assert.deepEqual(adapter.calls, ["check:a,b"]);
  assert.equal(store.state.get().checks["keep"]!.status, "no-source");
  assert.equal(store.state.get().checks["a"]!.status, "up-to-date");
  assert.equal(store.state.get().checks["b"]!.status, "up-to-date");

  await store.check(undefined, undefined, "batch");
  assert.deepEqual(adapter.calls, ["check:a,b", "check:*"]);
  assert.equal(store.state.get().checking, false);
});

test("check 宿主抛错：返回中文原因，checks 不变，busy 复位", async () => {
  const store = createRemoteStore(
    fake({
      check: async () => {
        throw new Error("GitHub 接口被限流，请稍后再试");
      },
    }),
  );
  store.setCheck({ skillId: "a", status: "update-available" });
  const outcome = await store.check(["a"], undefined, "batch");
  assert.deepEqual(outcome, { ok: false, error: "GitHub 接口被限流，请稍后再试" });
  assert.deepEqual(store.state.get().checks, { a: { skillId: "a", status: "update-available" } });
  assert.equal(store.state.get().checking, false);
});

test("apply 成功：每条都写成「最新」", async () => {
  const adapter = fake();
  const store = createRemoteStore(adapter);
  store.setCheck({ skillId: "a", status: "update-available" });
  const outcome = await store.apply(["a", "b"], "C:/ws", "batch");
  assert.equal(outcome.ok, true);
  assert.deepEqual(adapter.calls, ["apply:a,b"]);
  assert.deepEqual(store.state.get().checks["a"], { skillId: "a", status: "up-to-date" });
  assert.deepEqual(store.state.get().checks["b"], { skillId: "b", status: "up-to-date" });
  assert.equal(store.state.get().applying, false);
});

test("apply 部分失败：失败的那条写成 error 并带上宿主的中文原因", async () => {
  const results: UpdateApplyResult = {
    results: [
      { skillId: "a", ok: true },
      { skillId: "b", ok: false, message: "磁盘写入失败" },
      { skillId: "c", ok: false },
    ],
  };
  const store = createRemoteStore(fake({ apply: async () => results }));
  const outcome = await store.apply(["a", "b", "c"], undefined, "batch");
  assert.deepEqual(outcome, { ok: true, value: results.results });
  const checks = store.state.get().checks;
  assert.deepEqual(checks["a"], { skillId: "a", status: "up-to-date" });
  assert.deepEqual(checks["b"], { skillId: "b", status: "error", message: "磁盘写入失败" });
  assert.deepEqual(checks["c"], { skillId: "c", status: "error" });
  assert.equal(store.state.get().applying, false);
});

test("apply 宿主抛错：返回中文原因，checks 不变，busy 复位", async () => {
  const store = createRemoteStore(
    fake({
      apply: async () => {
        throw new Error("工作区已失效");
      },
    }),
  );
  store.setCheck({ skillId: "a", status: "update-available" });
  const outcome = await store.apply(["a"], undefined, "batch");
  assert.deepEqual(outcome, { ok: false, error: "工作区已失效" });
  assert.deepEqual(store.state.get().checks, { a: { skillId: "a", status: "update-available" } });
  assert.equal(store.state.get().applying, false);
});

/** 挂起的 adapter：每次调用等一次 release，用来观察重叠操作与复位时机。 */
function gated(): { adapter: UpdateAdapter; release: (index: number) => void } {
  const gates: Array<() => void> = [];
  const adapter: UpdateAdapter = {
    check: (ids) =>
      new Promise<UpdateCheckResult>((resolve) => {
        gates.push(() =>
          resolve({
            results: (ids ?? ["a"]).map(one).map((i) => ({ ...i, status: "up-to-date" as const })),
            auth: "anonymous",
          }),
        );
      }),
    apply: (ids) =>
      new Promise<UpdateApplyResult>((resolve) => {
        gates.push(() => resolve({ results: ids.map((skillId) => ({ skillId, ok: true })) }));
      }),
  };
  return { adapter, release: (index) => gates[index]!() };
}

test("重叠检查：先结束的那个不提前复位 checking", async () => {
  const gate = gated();
  const store = createRemoteStore(gate.adapter);
  const first = store.check(["a"], undefined, "batch");
  const second = store.check(["a"], undefined, "batch");
  assert.equal(store.state.get().checking, true);
  gate.release(0);
  await first;
  assert.equal(store.state.get().checking, true, "另一个还在途");
  gate.release(1);
  await second;
  assert.equal(store.state.get().checking, false);
});

test("重叠更新：先结束的那个不提前复位 applying，且与 checking 互不影响", async () => {
  const gate = gated();
  const store = createRemoteStore(gate.adapter);
  const first = store.apply(["a"], undefined, "batch");
  const second = store.apply(["b"], undefined, "batch");
  assert.equal(store.state.get().applying, true);
  assert.equal(store.state.get().checking, false, "更新不该点亮检查");
  gate.release(0);
  await first;
  assert.equal(store.state.get().applying, true);
  gate.release(1);
  await second;
  assert.equal(store.state.get().applying, false);
  assert.equal(store.state.get().checks["a"]!.status, "up-to-date");
  assert.equal(store.state.get().checks["b"]!.status, "up-to-date");
});

test("批量检查不点亮单项 busy，单项检查也不点亮批量 busy", async () => {
  const gate = gated();
  const store = createRemoteStore(gate.adapter);
  const batch = store.check(undefined, undefined, "batch");
  assert.equal(store.state.get().checking, true);
  assert.deepEqual([...store.state.get().checkingSkills], [], "批量不该让每一行都显示检查中");
  gate.release(0);
  await batch;
  assert.equal(store.state.get().checking, false);

  const single = store.check(["a"], undefined, { skillId: "a" });
  assert.equal(store.state.get().checking, false, "单项不该点亮工具栏的检查中");
  assert.deepEqual([...store.state.get().checkingSkills], ["a"]);
  gate.release(1);
  await single;
  assert.deepEqual([...store.state.get().checkingSkills], []);
});

test("不同单项互不影响，同一单项重叠不提前复位", async () => {
  const gate = gated();
  const store = createRemoteStore(gate.adapter);
  const first = store.check(["a"], undefined, { skillId: "a" });
  const other = store.check(["b"], undefined, { skillId: "b" });
  assert.deepEqual([...store.state.get().checkingSkills].sort(), ["a", "b"]);
  gate.release(0);
  await first;
  assert.deepEqual([...store.state.get().checkingSkills], ["b"], "b 还在途，a 已复位");
  gate.release(1);
  await other;
  assert.deepEqual([...store.state.get().checkingSkills], []);

  const one = store.apply(["c"], undefined, { skillId: "c" });
  const two = store.apply(["c"], undefined, { skillId: "c" });
  assert.deepEqual([...store.state.get().applyingSkills], ["c"]);
  gate.release(2);
  await one;
  assert.deepEqual([...store.state.get().applyingSkills], ["c"], "同一技能还在途");
  gate.release(3);
  await two;
  assert.deepEqual([...store.state.get().applyingSkills], []);
  assert.equal(store.state.get().applying, false, "单项更新不该点亮批量 busy");
});

test("结果先合并、busy 后复位：订阅者在复位前就能看到新结果", async () => {
  const gate = gated();
  const store = createRemoteStore(gate.adapter);
  const seen: Array<{ checking: boolean; status: string | undefined }> = [];
  store.state.subscribe(() => {
    const snapshot = store.state.get();
    seen.push({ checking: snapshot.checking, status: snapshot.checks["a"]?.status });
  });
  const pending = store.check(["a"], undefined, "batch");
  gate.release(0);
  await pending;
  const firstWithResult = seen.find((entry) => entry.status === "up-to-date");
  assert.notEqual(firstWithResult, undefined, "结果已经合并进快照");
  assert.equal(firstWithResult!.checking, true, "合并结果时 busy 还没复位");
  assert.equal(seen[seen.length - 1]!.checking, false, "复位是最后一次通知");
  assert.equal(store.state.get().checking, false);
});
