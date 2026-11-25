/**
 * 「远程部分」的共享状态：来源表 + 检查更新结果 + 在途标志，以及检查 / 更新这两个动作。
 *
 * 为什么需要它：安装子视图、每一行的来源/更新展示位、工具栏的批量动作是**同一棵树里
 * 三个互不相邻的组件**，但共享同一份数据（批量的「全部检查」要立刻反映到每一行）。
 * 用 kit 的 store（kit/store.ts）+ 订阅替代把状态层层往下传。
 *
 * 单项与批量的检查 / 更新都走这里的动作：请求、错误文案、在途计数、结果合并与更新后的
 * 状态转换只有一份，组件只管把结果说给用户（Toast / 红字）以及刷新列表。在途状态按 scope
 * 分开记（批量一份、每个技能各一份），所以批量动作不会让每一行都变成「检查中」。
 *
 * 本文件不 import React、不碰 DOM：可被 node:test 直接测（见 test/skills/client/remote-store.test.ts）。
 */

import { createStore, type Store } from "../../../kit/store.ts";
import { errorText } from "../../../shared/error-text.ts";
import { applyUpdates, checkUpdates } from "./data.ts";
import type {
  SourceEntry,
  UpdateApplyItem,
  UpdateApplyResult,
  UpdateCheckItem,
  UpdateCheckResult,
} from "../../contract/remote.ts";

export interface RemoteSnapshot {
  /** 来源表是否已经成功加载过一次 */
  sourcesLoaded: boolean;
  sourcesLoading: boolean;
  sourcesError: string | undefined;
  /** skillId → 来源条目 */
  sources: Readonly<Record<string, SourceEntry>>;
  /** skillId → 最近一次检查更新的结果 */
  checks: Readonly<Record<string, UpdateCheckItem>>;
  /** 批量检查 / 更新是否在途（工具栏的「⋯」菜单读它） */
  checking: boolean;
  applying: boolean;
  /** 正在检查 / 更新的技能（单项按钮只读自己那一项） */
  checkingSkills: ReadonlySet<string>;
  applyingSkills: ReadonlySet<string>;
}

/** 检查 / 更新的宿主接口：正式运行是 data.ts 的 HTTP 封装，单测是内存 fake。 */
export interface UpdateAdapter {
  check(ids: readonly string[] | undefined, workspace: string | undefined): Promise<UpdateCheckResult>;
  apply(ids: readonly string[], workspace: string | undefined): Promise<UpdateApplyResult>;
}

/** 一次检查 / 更新的结果：失败不抛错，带一句中文原因，由调用方决定怎么显示。 */
export type RemoteOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * 动作的在途作用域：批量动作只点亮批量的 checking / applying，
 * 单项动作只点亮这个技能自己的那一份，两边互不影响。
 */
export type UpdateScope = "batch" | { readonly skillId: string };

export interface RemoteStore {
  /** 快照（组件用 kit 的 useStoreState 订阅；浅合并用 state.patch） */
  readonly state: Store<RemoteSnapshot>;
  setSources(entries: readonly SourceEntry[]): void;
  upsertSource(entry: SourceEntry): void;
  removeSource(skillId: string): void;
  setChecks(items: readonly UpdateCheckItem[]): void;
  setCheck(item: UpdateCheckItem): void;
  /** 检查更新（不给 ids = 全部），结果并进 checks */
  check(
    ids: readonly string[] | undefined,
    workspace: string | undefined,
    scope: UpdateScope,
  ): Promise<RemoteOutcome<readonly UpdateCheckItem[]>>;
  /** 更新；结果里每一条都会改写成「最新」或「出错」 */
  apply(
    ids: readonly string[],
    workspace: string | undefined,
    scope: UpdateScope,
  ): Promise<RemoteOutcome<readonly UpdateApplyItem[]>>;
  reset(): void;
}

function emptySnapshot(): RemoteSnapshot {
  return {
    sourcesLoaded: false,
    sourcesLoading: false,
    sourcesError: undefined,
    sources: {},
    checks: {},
    checking: false,
    applying: false,
    checkingSkills: new Set<string>(),
    applyingSkills: new Set<string>(),
  };
}

/** 更新后的检查结果：成功即最新，失败带上宿主给的中文原因。 */
function appliedCheck(item: UpdateApplyItem): UpdateCheckItem {
  if (item.ok) return { skillId: item.skillId, status: "up-to-date" };
  const message = item.message;
  return { skillId: item.skillId, status: "error", ...(message === undefined ? {} : { message }) };
}

/** checks 的写入口：动作与 setChecks / setCheck 共用一份实现。 */
interface CheckWrites {
  mergeChecks(items: readonly UpdateCheckItem[]): void;
  putCheck(item: UpdateCheckItem): void;
}

function createCheckWrites(state: Store<RemoteSnapshot>): CheckWrites {
  return {
    mergeChecks(items) {
      const checks: Record<string, UpdateCheckItem> = { ...state.get().checks };
      for (const item of items) checks[item.skillId] = item;
      state.patch({ checks });
    },
    putCheck(item) {
      state.patch({ checks: { ...state.get().checks, [item.skillId]: item } });
    },
  };
}

type BusyField = "checking" | "applying";

/** 批量的在途标志。 */
function patchBatchBusy(state: Store<RemoteSnapshot>, field: BusyField, busy: boolean): void {
  state.patch(field === "checking" ? { checking: busy } : { applying: busy });
}

/** 该字段正在途的技能集合（每次换一个新 Set，订阅者才会被通知）。 */
function patchSkillBusy(state: Store<RemoteSnapshot>, field: BusyField, counts: ReadonlyMap<string, number>): void {
  const ids: ReadonlySet<string> = new Set(counts.keys());
  state.patch(field === "checking" ? { checkingSkills: ids } : { applyingSkills: ids });
}

/** 在途计数：批量与每个技能各记各的，同一个的最后一次结束才复位。 */
interface BusyCounter {
  enter(field: BusyField, scope: UpdateScope): void;
  leave(field: BusyField, scope: UpdateScope): void;
}

function createBusyCounter(state: Store<RemoteSnapshot>): BusyCounter {
  const batch: Record<BusyField, number> = { checking: 0, applying: 0 };
  const skills: Record<BusyField, Map<string, number>> = { checking: new Map(), applying: new Map() };
  return {
    enter(field, scope) {
      if (scope === "batch") {
        batch[field] += 1;
        patchBatchBusy(state, field, true);
        return;
      }
      skills[field].set(scope.skillId, (skills[field].get(scope.skillId) ?? 0) + 1);
      patchSkillBusy(state, field, skills[field]);
    },
    leave(field, scope) {
      if (scope === "batch") {
        batch[field] -= 1;
        if (batch[field] === 0) patchBatchBusy(state, field, false);
        return;
      }
      const left = (skills[field].get(scope.skillId) ?? 1) - 1;
      if (left > 0) skills[field].set(scope.skillId, left);
      else skills[field].delete(scope.skillId);
      patchSkillBusy(state, field, skills[field]);
    },
  };
}

interface BusyTracker {
  checking<T>(scope: UpdateScope, work: () => Promise<T>): Promise<RemoteOutcome<T>>;
  applying<T>(scope: UpdateScope, work: () => Promise<T>): Promise<RemoteOutcome<T>>;
}

function createBusyTracker(state: Store<RemoteSnapshot>): BusyTracker {
  const counter = createBusyCounter(state);
  const run = async <T>(field: BusyField, scope: UpdateScope, work: () => Promise<T>): Promise<RemoteOutcome<T>> => {
    counter.enter(field, scope);
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    } finally {
      counter.leave(field, scope);
    }
  };
  return {
    checking: (scope, work) => run("checking", scope, work),
    applying: (scope, work) => run("applying", scope, work),
  };
}

/** 检查 / 更新的动作实现。 */
interface UpdateFlow extends CheckWrites {
  check(
    ids: readonly string[] | undefined,
    workspace: string | undefined,
    scope: UpdateScope,
  ): Promise<RemoteOutcome<readonly UpdateCheckItem[]>>;
  apply(
    ids: readonly string[],
    workspace: string | undefined,
    scope: UpdateScope,
  ): Promise<RemoteOutcome<readonly UpdateApplyItem[]>>;
}

/** 请求与结果写回在同一个在途区间里：busy 一定在结果合并之后才复位。 */
function createUpdateFlow(adapter: UpdateAdapter, state: Store<RemoteSnapshot>): UpdateFlow {
  const writes = createCheckWrites(state);
  const busy = createBusyTracker(state);
  return {
    mergeChecks: writes.mergeChecks,
    putCheck: writes.putCheck,
    check(ids, workspace, scope) {
      return busy.checking(scope, async () => {
        const items = (await adapter.check(ids, workspace)).results;
        writes.mergeChecks(items);
        return items;
      });
    },
    apply(ids, workspace, scope) {
      return busy.applying(scope, async () => {
        const items = (await adapter.apply(ids, workspace)).results;
        for (const item of items) writes.putCheck(appliedCheck(item));
        return items;
      });
    },
  };
}

export function createRemoteStore(adapter: UpdateAdapter): RemoteStore {
  const state = createStore<RemoteSnapshot>(emptySnapshot());
  const get = (): RemoteSnapshot => state.get();
  const flow = createUpdateFlow(adapter, state);
  return {
    state,
    setSources(entries) {
      const sources: Record<string, SourceEntry> = {};
      for (const entry of entries) sources[entry.skillId] = entry;
      state.patch({ sources, sourcesLoaded: true, sourcesLoading: false, sourcesError: undefined });
    },
    upsertSource(entry) {
      state.patch({ sources: { ...get().sources, [entry.skillId]: entry } });
    },
    removeSource(skillId) {
      const sources: Record<string, SourceEntry> = { ...get().sources };
      delete sources[skillId];
      state.patch({ sources });
    },
    setChecks: flow.mergeChecks,
    setCheck: flow.putCheck,
    check: flow.check,
    apply: flow.apply,
    reset() {
      state.set(emptySnapshot());
    },
  };
}

/** 正式运行的宿主接口（data.ts 的 HTTP 封装）。 */
const updateApi: UpdateAdapter = { check: checkUpdates, apply: applyUpdates };

/** 标签页共用的那一个实例。 */
export const remoteStore = createRemoteStore(updateApi);
