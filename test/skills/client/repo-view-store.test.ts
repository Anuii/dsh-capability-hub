/**
 * repo-view-store.ts：仓库视图（「添加技能」抽屉）的状态与流程。用内存 adapter，通过仓库的接口测。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createRepoViewStore,
  filterScope,
  groupLimit,
  type RepoViewAdapter,
} from "../../../src/skills/client/remote/repo-view-store.ts";
import { DISCOVERY_PAGE } from "../../../src/skills/client/remote/discovery-model.ts";
import type { BrowseResult, DiscoveryView, InstallItemResult } from "../../../src/skills/contract/remote.ts";

const view = (cached: boolean, repos: string[] = ["a/one"]): DiscoveryView => ({
  cached,
  repos: repos.map((repo) => ({ repo, preset: false, scannedAt: "2026-10-05T00:00:00Z", skillCount: 1 })),
  skills: [],
});

const BROWSED: BrowseResult = {
  repo: "a/one",
  ref: "main",
  skills: [
    { skillPath: "x/SKILL.md", dirName: "x" },
    { skillPath: "y/SKILL.md", dirName: "y", installedId: "user-agents:y" },
    { skillPath: "z/SKILL.md", dirName: "z" },
  ],
};

/** 内存 adapter：记下调用；个别方法可以覆盖。 */
function fake(overrides: Partial<RepoViewAdapter> = {}): RepoViewAdapter & { calls: string[] } {
  const calls: string[] = [];
  const base: RepoViewAdapter = {
    roots: async () => [],
    discovery: async () => {
      calls.push("discovery");
      return view(true);
    },
    scan: async (_workspace, repos) => {
      calls.push("scan:" + (repos ?? []).join(","));
      return view(true);
    },
    browse: async (repo, ref) => {
      calls.push("browse:" + repo + "@" + (ref ?? ""));
      return BROWSED;
    },
    search: async (query) => {
      calls.push("search:" + query);
      return { results: [{ name: "pdf", repo: "b/two" }] };
    },
    addRepo: async (repo, ref) => {
      calls.push("add:" + repo + "@" + (ref ?? ""));
      return view(true, ["a/one", repo]);
    },
    updateRepo: async (repo, patch) => {
      calls.push("update:" + repo + ":" + patch.ref + ":" + patch.subPath);
      return view(true);
    },
    removeRepo: async (repo) => {
      calls.push("remove:" + repo);
      return view(true, []);
    },
    install: async (input) => {
      calls.push("install:" + input.repo + ":" + input.skillPaths.join("+") + ":" + input.target);
      return input.skillPaths.map((skillPath) => ({ skillPath, ok: true }));
    },
  };
  return Object.assign({ ...base, ...overrides }, { calls });
}

test("打开：读发现缓存；从没扫过就自动扫一次，扫过就不联网；仓库列表默认折叠", async () => {
  const never = fake({ discovery: async () => view(false) });
  const store = createRepoViewStore(never);
  assert.equal(store.state.get().reposOpen, false, "仓库列表默认折叠成一行");
  await store.open(undefined);
  assert.deepEqual(never.calls, ["scan:"]);
  assert.equal(store.state.get().scanning, false);

  const cached = fake();
  const again = createRepoViewStore(cached);
  await again.open("D:\\work");
  assert.deepEqual(cached.calls, ["discovery"]);
});

test("打开：切换工作区后，旧一轮的回应不覆盖新的", async () => {
  let release: (value: DiscoveryView) => void = () => undefined;
  let first = true;
  const adapter = fake({
    discovery: () =>
      first
        ? ((first = false), new Promise<DiscoveryView>((resolve) => (release = resolve)))
        : Promise.resolve(view(true, ["new/repo"])),
  });
  const store = createRepoViewStore(adapter);
  const slow = store.open("old");
  await store.open("new");
  release(view(true, ["old/repo"]));
  await slow;
  assert.deepEqual(
    store.state.get().discovery?.repos.map((record) => record.repo),
    ["new/repo"],
  );
});

test("输入框：像仓库地址就浏览（带分支、github.com 补协议）；关键词至少 2 个字才搜", async () => {
  const adapter = fake();
  const store = createRepoViewStore(adapter);
  store.setEntry("github.com/a/one");
  store.setRef("dev");
  await store.browseEntry();
  assert.equal(adapter.calls.at(-1), "browse:https://github.com/a/one@dev");
  assert.equal(store.state.get().focusTick, 1, "浏览结果出现时滚到可见");

  store.setEntry("p");
  await store.search();
  assert.equal(store.state.get().searchError, "搜索关键词至少需要 2 个字符。");
  store.setEntry("pdf");
  await store.search();
  assert.equal(store.state.get().searchOpen, true);
  assert.equal(store.state.get().searchError, undefined);
});

test("搜索带上来源（D-B19）：缓存也照常显示结果、不弹错误；直连不标来源", async () => {
  const cached = createRepoViewStore(
    fake({
      search: async () => ({
        results: [{ name: "pdf", repo: "b/two" }],
        provenance: { route: "cache", at: "2026-01-02T03:04:05.000Z" },
      }),
    }),
  );
  cached.setEntry("pdf");
  await cached.search();
  const withCache = cached.state.get();
  assert.equal(withCache.searchError, undefined, "拿到缓存不是错误：不弹错误");
  assert.equal(withCache.searchResults?.length, 1, "结果照常显示");
  assert.equal(withCache.searchProvenance?.route, "cache");

  const direct = createRepoViewStore(
    fake({
      search: async () => ({
        results: [{ name: "pdf", repo: "b/two" }],
        provenance: { route: "direct", at: "2026-01-02T03:04:05.000Z" },
      }),
    }),
  );
  direct.setEntry("pdf");
  await direct.search();
  assert.equal(direct.state.get().searchProvenance?.route, "direct");

  // 重新搜索失败：结果与来源都清掉（错误路径不走缓存逻辑）
  const failing = createRepoViewStore(fake({ search: async () => Promise.reject(new Error("请求超时")) }));
  failing.setEntry("docx");
  await failing.search();
  assert.equal(failing.state.get().searchError, "请求超时");
  assert.equal(failing.state.get().searchProvenance, undefined);
});

test("从搜索结果浏览：预先勾上那个技能，并收起搜索结果；浏览失败给错误", async () => {
  const store = createRepoViewStore(fake());
  store.setEntry("pdf");
  await store.search();
  await store.browse("a/one", undefined, "x/SKILL.md");
  const state = store.state.get();
  assert.equal(state.searchOpen, false);
  assert.deepEqual([...state.selected.values()], [{ repo: "a/one", ref: "main", skillPath: "x/SKILL.md" }]);

  const broken = createRepoViewStore(fake({ browse: async () => Promise.reject(new Error("仓库不存在")) }));
  await broken.browse("no/such");
  assert.equal(broken.state.get().browseError, "仓库不存在");
  assert.equal(broken.state.get().browse, undefined);
});

test("全选：只勾未安装的；返回汇总清掉浏览", async () => {
  const store = createRepoViewStore(fake());
  await store.browse("a/one");
  store.selectAllBrowsed();
  assert.deepEqual(
    [...store.state.get().selected.values()].map((item) => item.skillPath),
    ["x/SKILL.md", "z/SKILL.md"],
  );
  store.back();
  assert.equal(store.state.get().browse, undefined);
});

test("仓库列表：加入后提示新仓库的扫描结果；编辑保存；移除时清掉针对它的筛选", async () => {
  const adapter = fake();
  const store = createRepoViewStore(adapter);
  await store.open(undefined);
  await store.addRepo("b/two");
  assert.match(store.state.get().repoNote ?? "", /^已加入 b\/two/);

  store.startEdit({ repo: "a/one", preset: false, ref: "main" });
  store.editField("subPath", "skills");
  await store.saveEdit();
  assert.equal(adapter.calls.at(-1), "update:a/one:main:skills");
  assert.equal(store.state.get().editing, undefined);

  store.setFilter({ repoFilter: "A/ONE" });
  await store.removeRepo("a/one");
  assert.equal(store.state.get().repoFilter, "", "仓库名不区分大小写");

  await store.addRepo("  ");
  assert.equal(store.state.get().repoError, "请填写仓库。");
});

test("分批渲染：每组先 200 行，「再显示」加一批；换一种筛选重来", () => {
  const store = createRepoViewStore(fake());
  assert.equal(groupLimit(store.state.get(), "a/one"), DISCOVERY_PAGE);
  store.showMore("a/one");
  assert.equal(groupLimit(store.state.get(), "A/One"), DISCOVERY_PAGE * 2);
  store.setFilter({ query: "pdf" });
  assert.notEqual(filterScope(store.state.get()), "");
  assert.equal(groupLimit(store.state.get(), "a/one"), DISCOVERY_PAGE, "新的筛选从第一批开始");
});

test("安装：跨仓库按仓库分组依次装；失败的仓库记原因；清空勾选；有成功时重读发现并刷新正在浏览的仓库", async () => {
  const adapter = fake({
    install: async (input) => {
      adapter.calls.push("install:" + input.repo + ":" + input.skillPaths.join("+") + ":" + input.target);
      if (input.repo === "c/bad") throw new Error("下载失败");
      return input.skillPaths.map((skillPath) => ({ skillPath, ok: true }));
    },
  });
  const installedWorkspaces: Array<string | undefined> = [];
  const store = createRepoViewStore(adapter, {
    onInstalled(workspace) {
      installedWorkspaces.push(workspace);
    },
  });
  await store.open("D:\\work");
  await store.browse("a/one");
  store.toggle({ repo: "a/one", ref: "main", skillPath: "x/SKILL.md" }, true);
  store.toggle({ repo: "a/one", ref: "main", skillPath: "z/SKILL.md" }, true);
  store.toggle({ repo: "c/bad", skillPath: "q/SKILL.md" }, true);
  store.setTarget("user-dsh");
  const ok = await store.install();
  assert.equal(ok, 2);
  assert.deepEqual(installedWorkspaces, ["D:\\work"], "一次安装动作只回调一次，并用发起时工作区");
  const state = store.state.get();
  assert.equal(state.selected.size, 0);
  assert.equal(state.installError, "c/bad：下载失败");
  assert.deepEqual(
    state.results?.map((item) => item.repo + ":" + item.skillPath),
    ["a/one:x/SKILL.md", "a/one:z/SKILL.md"],
  );
  assert.ok(adapter.calls.includes("install:a/one:x/SKILL.md+z/SKILL.md:user-dsh"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(adapter.calls.includes("discovery"), "「已安装」是现算的：重读缓存");
  assert.equal(adapter.calls.filter((call) => call.startsWith("browse:a/one")).length, 2, "刷新正在浏览的仓库");
  assert.notEqual(store.state.get().results, undefined, "刷新浏览时不清掉逐个结果");
  assert.equal(await store.install(), 0, "没有勾选时什么也不做");
  assert.equal(installedWorkspaces.length, 1, "零成功不再回调");
});

test("统一派生视图：目标、筛选、分组、折叠与分页都由 store 组合", async () => {
  const populated: DiscoveryView = {
    cached: true,
    lastScannedAt: "2026-01-02T03:00:00.000Z",
    repos: [
      {
        repo: "a/one",
        preset: false,
        ref: "main",
        resolvedRef: "main",
        scannedAt: "2026-01-02T03:00:00.000Z",
        skillCount: 2,
      },
    ],
    skills: [
      { repo: "a/one", skillPath: "x/SKILL.md", dirName: "x", name: "X" },
      { repo: "a/one", skillPath: "y/SKILL.md", dirName: "y", installedId: "user-agents:y" },
    ],
  };
  const store = createRepoViewStore(fake({ discovery: async () => populated }));
  await store.open("D:\\work");
  store.setEntry("a/one");
  const page = store.view(Date.parse("2026-01-02T03:04:05.000Z"));
  assert.equal(page.targetOptions.length, 4);
  assert.equal(page.intent, "repo");
  assert.equal(page.listedRepos.has("a/one"), true);
  assert.deepEqual(page.counts, { all: 2, not: 1, yes: 1 });
  assert.match(page.repoRows[0]?.subtitle ?? "", /main/);
  assert.match(page.lastScan, /分钟/);
  assert.equal(page.groups[0]?.foldKey, "a/one");
  assert.equal(page.groups[0]?.defaultExpanded, true);
  assert.equal(page.groups[0]?.ref, "main");
  assert.equal(page.groups[0]?.visible.length, 2);
  store.setFilter({ installed: "not" });
  const filtered = store.view();
  assert.deepEqual(
    filtered.filtered.map((skill) => skill.dirName),
    ["x"],
  );
  assert.deepEqual(
    filtered.groups[0]?.visible.map((skill) => skill.dirName),
    ["x"],
  );
  assert.deepEqual(filtered.counts, { all: 2, not: 1, yes: 1 });
});

test("会话保护：旧浏览回应被丢弃，新 open 复位在途标记", async () => {
  let release: (value: BrowseResult) => void = () => undefined;
  const adapter = fake({
    discovery: async (workspace) => view(true, [workspace + "/repo"]),
    browse: () => new Promise<BrowseResult>((resolve) => (release = resolve)),
  });
  const store = createRepoViewStore(adapter);
  await store.open("old");
  const pending = store.browse("old/repo");
  assert.equal(store.state.get().browsing, true);
  await store.open("new");
  assert.equal(store.state.get().browsing, false);
  release(BROWSED);
  await pending;
  assert.equal(store.state.get().browse, undefined);
  assert.deepEqual(
    store.state.get().discovery?.repos.map((record) => record.repo),
    ["new/repo"],
  );
});

test("会话保护：旧仓库编辑回应被丢弃", async () => {
  let release: (value: DiscoveryView) => void = () => undefined;
  const adapter = fake({
    discovery: async (workspace) => view(true, [workspace + "/repo"]),
    updateRepo: () => new Promise<DiscoveryView>((resolve) => (release = resolve)),
  });
  const store = createRepoViewStore(adapter);
  await store.open("old");
  store.startEdit({ repo: "old/repo", preset: false });
  const pending = store.saveEdit();
  await store.open("new");
  release(view(true, ["old/repo"]));
  await pending;
  assert.equal(store.state.get().repoBusy, false);
  assert.deepEqual(
    store.state.get().discovery?.repos.map((record) => record.repo),
    ["new/repo"],
  );
});

test("会话保护：旧安装仍回调原 workspace，但不覆盖新会话状态", async () => {
  let release: (value: InstallItemResult[]) => void = () => undefined;
  const effects: string[] = [];
  const adapter = fake({
    discovery: async (workspace) => view(true, [workspace + "/repo"]),
    install: () => new Promise<InstallItemResult[]>((resolve) => (release = resolve)),
  });
  const store = createRepoViewStore(adapter, { onInstalled: (workspace) => effects.push(workspace ?? "<none>") });
  await store.open("old");
  store.toggle({ repo: "old/repo", skillPath: "x/SKILL.md" }, true);
  const pending = store.install();
  await store.open("new");
  release([{ skillPath: "x/SKILL.md", ok: true }]);
  assert.equal(await pending, 1);
  assert.deepEqual(effects, ["old"]);
  assert.equal(store.state.get().installing, false);
  assert.equal(store.state.get().results, undefined);
  assert.equal(store.state.get().installSummary, undefined);
  assert.deepEqual(
    store.state.get().discovery?.repos.map((record) => record.repo),
    ["new/repo"],
  );
});

test("安装零成功：保留逐项结果但不调用 effects", async () => {
  let calls = 0;
  const store = createRepoViewStore(
    fake({ install: async (input) => input.skillPaths.map((skillPath) => ({ skillPath, ok: false })) }),
    { onInstalled: () => (calls += 1) },
  );
  store.toggle({ repo: "a/one", skillPath: "x/SKILL.md" }, true);
  assert.equal(await store.install(), 0);
  assert.equal(calls, 0);
  assert.equal(store.state.get().results?.length, 1);
});
