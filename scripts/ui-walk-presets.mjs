/**
 * 预设页真实走查：保存两个用户预设、往返应用、新增项关闭、覆盖、重命名、删除。
 * 只动 .dev/home 夹具与临时 MCP 服务器；结束时恢复开关、删除临时数据，不新建会话。
 */
import { launchHubBrowser, sleep } from "./lib/hub-browser.mjs";
import { redactSession } from "./lib/session-guard.mjs";

const suffix = String(Date.now());
const NORMAL = "走查-正常-" + suffix;
const CLEAN = "走查-全关-" + suffix;
const RENAMED = "走查-重命名-" + suffix;
const EXTRA_SERVER = "walk-preset-" + suffix;
const CLEAN_CONTENT = "走查提示词 B-" + suffix;
const EDITED_CONTENT = "走查提示词 C-" + suffix;
let pass = 0;
let fail = 0;
const check = (ok, label) => {
  if (ok) pass += 1;
  else fail += 1;
  console.log((ok ? "  [PASS] " : "  [FAIL] ") + label);
};
const sel = (id) => "document.querySelector('[data-testid=" + JSON.stringify(id) + "]')";
const hub = await launchHubBrowser({ name: "walk-presets" });
let original;
let created = [];
let opened = false;
let extraCreated = false;

const apiGet = (path) =>
  hub.evaluate("fetch('api/dsh-capability-hub/" + path + "').then((r) => r.json()).then((b) => b.data)");
const apiPost = (path, body) =>
  hub.evaluate(
    "fetch('api/dsh-capability-hub/" +
      path +
      "', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(" +
      JSON.stringify(body) +
      ") }).then((r) => r.json()).then((b) => { if (!b.ok) throw new Error(b.error?.message || 'request failed'); return b.data; })",
  );

async function readStates() {
  const [prompts, skills, mcp] = await Promise.all([
    apiGet("prompts/list"),
    apiGet("skills/list"),
    apiGet("mcp/config"),
  ]);
  const prompt = prompts?.layers?.find((layer) => layer.scope === "global")?.files?.[0];
  const promptState = prompt === undefined ? undefined : await readPromptState(prompt);
  return {
    prompt: promptState,
    skills: (skills?.skills ?? [])
      .filter(
        (skill) => ["user-agents", "user-dsh"].includes(skill.rootId) && skill.writable && skill.format?.safeToToggle,
      )
      .map((skill) => ({ id: skill.id, disabled: skill.modelInvocationDisabled === true })),
    mcp: (mcp?.servers ?? []).map((server) => ({ id: server.serverName, disabled: server.disabled === true })),
  };
}

async function readPromptState(file) {
  const view = await apiGet("prompts/view?id=" + encodeURIComponent(file.id));
  return { id: file.id, disabled: file.disabled === true, content: view?.content ?? "" };
}

async function applyStates(states) {
  if (states.prompt !== undefined) {
    const current = await apiGet("prompts/view?id=" + encodeURIComponent(states.prompt.id));
    if (current?.content !== states.prompt.content) {
      await apiPost("prompts/save", {
        id: states.prompt.id,
        content: states.prompt.content,
        baseVersion: current?.file?.version ?? "",
      });
    }
    await apiPost("prompts/set-enabled", { id: states.prompt.id, enabled: !states.prompt.disabled });
  }
  for (const skill of states.skills) await apiPost("skills/set-enabled", { id: skill.id, enabled: !skill.disabled });
  for (const server of states.mcp) await apiPost("mcp/servers/toggle", { name: server.id, disabled: server.disabled });
}

async function setAllDisabled(disabled) {
  const states = await readStates();
  if (states.prompt !== undefined) states.prompt.disabled = disabled;
  for (const skill of states.skills) skill.disabled = disabled;
  for (const server of states.mcp) server.disabled = disabled;
  await applyStates(states);
}

async function setPromptContent(content) {
  const states = await readStates();
  if (states.prompt === undefined) throw new Error("缺少全局提示词夹具");
  const current = await apiGet("prompts/view?id=" + encodeURIComponent(states.prompt.id));
  await apiPost("prompts/save", { id: states.prompt.id, content, baseVersion: current?.file?.version ?? "" });
}

async function presetView(name) {
  const list = await apiGet("presets/list");
  return list?.presets?.find((preset) => preset.name === name);
}

async function waitPreset(name, present = true) {
  for (let index = 0; index < 30; index += 1) {
    const preset = await presetView(name);
    if ((preset !== undefined) === present) return preset;
    await sleep(300);
  }
  return undefined;
}

async function createPreset(name) {
  await hub.clickTestId("presets-create");
  await hub.setInput("preset-name-input", name);
  await hub.clickTestId("preset-name-confirm");
  check((await waitPreset(name)) !== undefined, "保存预设：" + name);
}

async function applyPreset(name, options = {}) {
  const preset = await presetView(name);
  check(preset !== undefined, "找到待应用预设：" + name);
  if (preset === undefined) return;
  let beforeContent;
  if (options.editContent) {
    const before = signature(await readStates());
    beforeContent = (await readStates()).prompt?.content;
    await hub.clickTestId("preset-row-" + preset.id);
    check(await hub.waitFor(sel("preset-prompt-editor"), 8000), "点击预设行打开提示词编辑器");
    check(JSON.stringify(signature(await readStates())) === JSON.stringify(before), "点击预设行不会切换配置");
    await hub.setInput("preset-prompt-editor", EDITED_CONTENT);
    await hub.clickTestId("preset-prompt-save");
    await sleep(600);
    check((await readStates()).prompt?.content === beforeContent, "编辑预设副本不修改当前提示词");
    await hub.clickTestId("preset-prompt-close");
  }
  await hub.clickTestId("preset-apply-" + preset.id);
  if (options.confirm) {
    check(await hub.waitFor(sel("preset-apply-dialog"), 8000), "正文变化时出现覆盖确认");
    if (beforeContent !== undefined) check((await readStates()).prompt?.content === beforeContent, "确认前正文未改变");
    await hub.clickTestId("preset-apply-confirm");
  }
  for (let index = 0; index < 30; index += 1) {
    if ((await presetView(name))?.currentMatch === true) {
      check(true, "应用预设并达到当前匹配：" + name);
      return;
    }
    await sleep(300);
  }
  check(false, "应用预设并达到当前匹配：" + name);
}

async function refreshPresets() {
  await hub.clickTestId("presets-toolbar-more-button");
  await hub.clickTestId("presets-refresh");
  await sleep(500);
}

async function overwritePreset(name) {
  const preset = await presetView(name);
  if (preset === undefined) return check(false, "覆盖前找到预设");
  await hub.clickTestId("preset-overwrite-" + preset.id);
  await sleep(800);
  check((await presetView(name))?.currentMatch === true, "用当前状态更新");
}

async function renamePreset(name, next) {
  const preset = await presetView(name);
  if (preset === undefined) return check(false, "重命名前找到预设");
  await hub.clickTestId("preset-rename-" + preset.id);
  await hub.setInput("preset-name-input", next);
  await hub.clickTestId("preset-name-confirm");
  check((await waitPreset(next)) !== undefined, "重命名预设");
}

async function deletePreset(name) {
  const preset = await presetView(name);
  if (preset === undefined) return check(false, "删除前找到预设");
  await hub.clickTestId("preset-delete-" + preset.id);
  await hub.clickTestId("preset-delete-confirm");
  check((await waitPreset(name, false)) === undefined, "删除预设：" + name);
}

function signature(states) {
  const rows = [
    ...(states.prompt === undefined ? [] : [{ id: states.prompt.id, disabled: states.prompt.disabled }]),
    ...states.skills,
    ...states.mcp,
  ];
  return rows.map((row) => ({ id: row.id, disabled: row.disabled })).sort((a, b) => a.id.localeCompare(b.id));
}

try {
  await hub.open("");
  check(await hub.openHub(), "打开能力中心");
  opened = true;
  original = await readStates();
  if (original.prompt === undefined) throw new Error("走查需要已存在的全局提示词夹具");
  await hub.clickTestId("capability-hub-tab-presets");
  check(await hub.waitFor(sel("presets-toolbar"), 15000), "预设标签出现");
  await createPreset(NORMAL);
  await apiPost("mcp/servers/upsert", {
    server: { serverName: EXTRA_SERVER, transport: "stdio", command: "node", args: [] },
  });
  extraCreated = true;
  await setAllDisabled(true);
  await setPromptContent(CLEAN_CONTENT);
  await refreshPresets();
  await createPreset(CLEAN);

  await applyPreset(NORMAL, { editContent: true, confirm: true });
  const restored = await readStates();
  const restoredWithoutExtra = { ...restored, mcp: restored.mcp.filter((server) => server.id !== EXTRA_SERVER) };
  check(
    JSON.stringify(signature(restoredWithoutExtra)) === JSON.stringify(signature(original)),
    "正常预设恢复原有启停",
  );
  check(restored.mcp.find((server) => server.id === EXTRA_SERVER)?.disabled === true, "快照后新增 MCP 被关闭");
  check(restored.prompt?.content === EDITED_CONTENT, "应用后写入独立编辑的提示词正文");

  await applyPreset(CLEAN, { confirm: true });
  const clean = await readStates();
  check(
    signature(clean).every((item) => item.disabled),
    "全关预设关闭全部受管项",
  );
  check(clean.prompt?.content === CLEAN_CONTENT && clean.prompt?.disabled === true, "应用另一份提示词正文并停用");
  await hub.clickTestId("capability-hub-tab-mcp");
  await sleep(800);
  const switchesOff = await hub.evaluate(
    "[...document.querySelectorAll('[data-testid=capability-hub-panel-mcp] [role=switch]')].every((n) => n.getAttribute('aria-checked') !== 'true')",
  );
  check(switchesOff, "返回 MCP 标签后开关已刷新");

  await hub.clickTestId("capability-hub-tab-presets");
  await applyPreset(NORMAL, { confirm: true });
  await apiPost("mcp/servers/toggle", { name: EXTRA_SERVER, disabled: false });
  await refreshPresets();
  await overwritePreset(NORMAL);
  await renamePreset(NORMAL, RENAMED);
  const beforeDelete = await apiGet("presets/list");
  check(!beforeDelete?.presets?.some((preset) => preset.name === "temp"), "没有创建 temp 预设");
  await deletePreset(CLEAN);
  await deletePreset(RENAMED);
} catch (error) {
  check(false, "走查中途出错：" + (error instanceof Error ? error.message : String(error)));
} finally {
  try {
    if (opened && extraCreated) await apiPost("mcp/servers/delete", { name: EXTRA_SERVER });
    if (opened && original !== undefined) await applyStates(original);
    const list = opened ? await apiGet("presets/list") : { presets: [] };
    for (const preset of list?.presets ?? []) {
      if (preset.name.endsWith("-" + suffix)) await apiPost("presets/delete", { id: preset.id });
    }
  } catch (error) {
    check(false, "恢复夹具失败：" + (error instanceof Error ? error.message : String(error)));
  }
  created = hub.close();
}
check(created.length === 0, "走查没有新建会话");
if (created.length > 0) console.log(created.map(redactSession).join("、"));
console.log("UI-WALK-PRESETS-RESULT pass=" + pass + " fail=" + fail);
process.exit(fail === 0 ? 0 : 1);
