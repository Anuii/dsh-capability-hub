/**
 * 离线宿主基准。用法：node scripts/bench-hub.mjs [技能数] [轮数] [预设要切换的技能数]
 * 每轮重建临时目录。使用本地 GitHub 响应夹具，计入路由处理、响应 JSON 往返、真实磁盘读写和刷新。
 * 不包括造数据、浏览器、DSH 进程启动和外部服务响应时间。
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createSkillsLocalModule } from "../src/skills/local/module.ts";
import { createSkillsRemoteModule } from "../src/skills/remote/module.ts";
import { lockFilePath } from "../src/skills/remote/lockstore.ts";
import { fingerprintKey, fingerprintsFilePath } from "../src/skills/remote/fingerprints.ts";
import { hashFiles, recordedHash } from "../src/skills/remote/hash.ts";
import { reposFilePath } from "../src/skills/remote/repos.ts";
import { createMcpConfigModule } from "../src/mcp/config/module.ts";
import { createPromptsFilesModule } from "../src/prompts/files/module.ts";
import { createPresetsManageModule } from "../src/presets/manage/module.ts";
import { readPromptSettings } from "../src/platform/host/prompt-settings.ts";
import {
  createMcpPresetAdapter,
  createPromptContentAdapter,
  createPromptPresetAdapter,
  createSkillPresetAdapter,
} from "../src/platform/host/preset-adapters.ts";
import { agentsRoot, LOCAL_DEPS, makeCtx, makeTempArea, skillMd, writeSkill } from "../test/skills/local/fixtures.ts";
import { gzipResponse, makeFakeFetch } from "../test/skills/remote/helpers.ts";
import { lockEntry } from "../test/skills/remote/env.ts";
import { repoArchive } from "../test/skills/remote/tarfixture.ts";
import { buildTreeFixture, treeRoutes } from "../test/skills/remote/treefixture.ts";

const count = Number(process.argv[2] ?? 32);
const rounds = Number(process.argv[3] ?? 3);
const changes = Number(process.argv[4] ?? count - 1);
assert.ok(Number.isSafeInteger(count) && count >= 2 && Number.isSafeInteger(rounds) && rounds >= 1);
assert.ok(Number.isSafeInteger(changes) && changes >= 0 && changes < count);
const repo = "example/catalog";
const names = Array.from({ length: count }, (_, i) => "demo-" + i);
const id = (name) => "user-agents:" + name;
const content = (name, disabled) => skillMd(name, "示例技能 " + name, ["disable-model-invocation: " + disabled]);

async function fixture(area) {
  const ctx = makeCtx(area);
  const files = [];
  const lock = {};
  const fingerprints = {};
  const enabled = [];
  for (const [i, name] of names.entries()) {
    const dir = "skills/" + name;
    const skillPath = dir + "/SKILL.md";
    const initiallyEnabled = i % 2 === 0;
    const data = content(name, !initiallyEnabled);
    await writeSkill(agentsRoot(area), name, data);
    // 流程先手动停用第 0 项，预设再翻转第 1 到 changes 项。
    const targetEnabled = i <= changes ? !initiallyEnabled : initiallyEnabled;
    if (targetEnabled) enabled.push(id(name));
    files.push({ path: skillPath, data });
    const hash = recordedHash(hashFiles([{ rel: "SKILL.md", data: Buffer.from(data) }]));
    lock[name] = lockEntry({ repo, skillPath, hash });
  }
  const tree = buildTreeFixture(files);
  for (const [name, entry] of Object.entries(lock)) {
    fingerprints[fingerprintKey(repo, undefined, entry.skillPath)] = {
      contentHash: entry.skillFolderHash,
      treeSha: tree.dirSha.get("skills/" + name),
      upToDate: true,
    };
  }
  const archive = repoArchive(files);
  const fake = makeFakeFetch([
    ...treeRoutes({ [repo]: tree }),
    { match: (url) => url.includes("/archive/"), response: () => gzipResponse(archive) },
  ]);
  await mkdir(join(ctx.hubHome, "skills"), { recursive: true });
  await writeFile(lockFilePath(ctx), JSON.stringify({ version: 3, skills: lock }));
  await writeFile(fingerprintsFilePath(ctx), JSON.stringify({ version: 1, entries: fingerprints }));
  await writeFile(reposFilePath(ctx), JSON.stringify({ version: 1, repos: [{ repo, ref: "main" }] }));
  await writeFile(join(ctx.dshHome, "AGENTS.md"), "全局提示词");
  const local = createSkillsLocalModule(ctx, LOCAL_DEPS);
  const remote = createSkillsRemoteModule(
    ctx,
    { ...LOCAL_DEPS, skills: local.api },
    {
      fetchImpl: fake.fetch,
      envTokenProvider: () => undefined,
      ghTokenProvider: async () => undefined,
    },
  );
  const prompts = createPromptsFilesModule(ctx, { settings: () => readPromptSettings(undefined) });
  const mcp = createMcpConfigModule(ctx);
  const presets = createPresetsManageModule(ctx, {
    adapters: {
      prompts: createPromptPresetAdapter(prompts.impl),
      skills: createSkillPresetAdapter(local.api),
      mcp: createMcpPresetAdapter(mcp.store),
    },
    promptContent: createPromptContentAdapter(prompts.impl),
  });
  await presets.store.save((draft) => {
    const now = new Date().toISOString();
    draft.presets.push({
      id: "work",
      name: "工作",
      createdAt: now,
      updatedAt: now,
      enabled: { skills: enabled, prompts: [], mcp: ["demo"] },
      prompt: { enabled: true, content: "全局提示词" },
    });
  });
  const routes = { ...local.routes, ...remote.routes, ...prompts.routes, ...mcp.routes, ...presets.routes };
  const call = async (key, params = {}) => {
    const request = key.startsWith("GET ") ? { query: params } : { query: {}, body: params };
    return JSON.parse(JSON.stringify(await routes[key]({ ...request, signal: new AbortController().signal })));
  };
  await call("POST mcp/servers/upsert", {
    server: { serverName: "demo", transport: "streamable-http", url: "https://example.invalid/mcp" },
  });
  return { call, mcp, fake, enabled };
}

async function run() {
  const area = await makeTempArea("bench");
  let env;
  try {
    env = await fixture(area);
    const { call, enabled, fake } = env;
    const elapsed = {};
    const start = performance.now();
    let last = start;
    const mark = (key) => {
      const now = performance.now();
      elapsed[key] = now - last;
      last = now;
    };
    const [prompts, skills, sources, mcp, presets] = await Promise.all([
      call("GET prompts/list"),
      call("GET skills/list"),
      call("GET skills/sources"),
      call("GET mcp/config"),
      call("GET presets/list"),
    ]);
    assert.equal(skills.skills.length, count);
    assert.equal(sources.entries.length, count);
    assert.equal(mcp.servers.length, 1);
    assert.equal(presets.presets.length, 1);
    mark("open");
    const prompt = await call("GET prompts/view", { id: prompts.layers[0].files[0].id });
    await call("POST prompts/save", { id: prompt.file.id, baseVersion: prompt.file.version, content: "临时提示词" });
    await call("POST mcp/servers/toggle", { name: "demo", disabled: true });
    mark("promptsMcp");
    const first = { id: id(names[0]) };
    assert.equal((await call("GET skills/view", first)).content, content(names[0], false));
    await call("POST skills/set-enabled", { ...first, enabled: false });
    await call("GET skills/list");
    mark("viewToggle");
    const discovery = await call("POST skills/discovery/refresh");
    assert.equal(discovery.skills.length, count);
    assert.ok(discovery.skills.every((skill) => skill.installedId === id(skill.name)));
    mark("discover");
    const updates = await call("POST skills/updates/check");
    assert.equal(updates.results.length, count);
    assert.ok(updates.results.every((item) => item.status === "up-to-date"));
    assert.equal(fake.calls.length, 2);
    mark("updates");
    const applied = await call("POST presets/apply", { id: "work" });
    assert.deepEqual(applied.failures, []);
    assert.equal(applied.preset.currentMatch, true);
    mark("apply");
    const final = await call("GET skills/list");
    assert.deepEqual(
      final.skills
        .filter((s) => !s.modelInvocationDisabled)
        .map((s) => s.id)
        .sort(),
      enabled.sort(),
    );
    mark("refresh");
    elapsed.total = last - start;
    return elapsed;
  } finally {
    env?.mcp.dispose();
    await area.cleanup();
  }
}

const times = [];
const show = (row) => Object.fromEntries(Object.entries(row).map(([key, ms]) => [key, Number(ms.toFixed(2))]));
console.log({ node: process.version, count, changes, rounds, unit: "ms" });
for (let i = 0; i < rounds; i++) {
  times.push(await run());
  console.log(JSON.stringify(show(times[i])));
}
function median(key) {
  const sorted = times.map((row) => row[key]).sort((a, b) => a - b);
  return (sorted[Math.floor((rounds - 1) / 2)] + sorted[Math.floor(rounds / 2)]) / 2;
}
console.log("median", JSON.stringify(show(Object.fromEntries(Object.keys(times[0]).map((key) => [key, median(key)])))));
