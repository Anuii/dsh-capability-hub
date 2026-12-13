# 架构（一页）

能力中心是一个 DSH 插件，分两半发布在同一个包里：**宿主半**（`lib/index.js`，跑在 DSH 进程里，提供 HTTP 路由）与**客户端半**（`lib/client.js`，跑在 DSH 的网页界面里）。源码按**功能**切片，每个功能下再分宿主、客户端与两者共用的契约（ADR-0001）。

```
src/
  platform/   外壳
    host/       组装五个宿主模块、接 DSH（路由、读组合配置、加载 DSH 自带的 yaml）
                diagnostics.ts 统一运行诊断快照与 boot 串行写入；health.ts 把快照投影成 GET health
    client/     页头、标签、HTTP 客户端 api.ts、标签契约 tab-props.ts
    contract/   外壳 ↔ 宿主模块：HubContext、HubModule、RouteTable、HubError、FieldError
  skills/     技能
    local/      宿主·本地技能：扫描技能目录、frontmatter 判断与「只改一行」启停（frontmatter/）、回收站
    remote/     宿主·远程技能：来源记录（lock）、仓库列表与发现（repo-catalog.ts）、浏览、安装、检查更新（按目录指纹，见 fingerprints.ts / skilltree.ts）
    client/     技能页（列表、详情、回收站）与「添加技能」仓库视图（remote/）
    contract/   local.ts、remote.ts（HTTP 形状与进程内接口）、network.ts（技能网络类型）、yaml.ts（注入的 yaml 库）
  prompts/    提示词（DSH 会加载的 AGENTS.md / CLAUDE.md）
    rules/      宿主与界面共用的纯规则：候选文件名与项目根标记、同层重复判定、预算估算（ADR-0008）
    files/      宿主·提示词：发现（全局层 + 项目根到工作区各层）、查看、保存（版本冲突检测）、
                新建、停用启用、回收站；「读 DSH 的组合配置」由外壳 prompt-settings.ts 注入
    client/     提示词页
    contract/   prompts.ts（HTTP 形状）
  mcp-registry/ MCP 发现
    remote/     宿主·只读查询 Official MCP Registry
    rules/      解析目录、转换安装选项、校验与生成预览
    contract/   目录、安装选项与连接器草稿类型
    client/     发现页、详情抽屉与 DSH 连接器适配
  presets/    预设
    manage/     宿主·预设存储与旧格式读取、提示词副本、快照、应用编排与路由
    rules/      启用 ID、当前匹配与缺失记录的纯规则
    client/     预设页（保存、覆盖、重命名、删除、应用）
    contract/   presets.ts（HTTP 形状与类别适配器类型）
  kit/        界面组件、样式写法（css.ts）、折叠（fold.ts）、状态仓库（store.ts）
  shared/     宿主与客户端共用的叶子工具：错误码、错误文字、请求参数；node/ 是只给宿主用的文件读写（原子写只有这一份）
test/         与 src/ 同构；test/architecture/ 守 import 规则
```

## 谁能引用谁

由 `test/architecture/imports.test.ts` 强制，违反即单测失败：

1. 五个宿主模块（skills/local、skills/remote、mcp-registry/remote、prompts/files、presets/manage）互不 import，只通过外壳注入的接口协作。外壳把本地技能的 `SkillsLocalApi` 交给远程技能，把提示词和技能的启停适配器、提示词内容适配器交给 presets/manage；
2. 宿主外壳不引用客户端；客户端（功能、外壳、kit）不引用宿主代码；
3. 客户端功能之间互不 import，只用客户端外壳公开的 `api.ts` 与 `tab-props.ts`；kit 只引用 kit；
4. 契约只放类型，只引用契约，别人只能 `import type` 它（构建时擦除，浏览器产物里没有宿主代码，ADR-0002）；
5. 规则（`<功能>/rules/`）是纯函数，只给本功能的宿主与界面用；它只引用本功能的规则、契约与 `shared/`，不 import 任何包（ADR-0008）；
6. `shared/` 与 `version.ts` 谁都能用；`shared/node/` 只给宿主用（界面、kit、规则、契约都不能引用）。

## 宿主半

`platform/host/index.ts` 是入口：`shell.ts` 解析上下文、加载 DSH 自带的 yaml（ADR-0006），再按依赖顺序装载 **skills-local → skills-remote → mcp-registry → prompts-files → presets-manage**。只有路由全部注册成功的模块才能作为依赖。提示词独立加载；预设只依赖本地技能和提示词。加载结束后，外壳在本地与远程技能都可用时绑定 `LockStash`。每个模块独立 try/catch，失败时在 health 里报告原因，不阻断 DSH 启动。

路由由各模块的 `routes` 汇总，统一挂在 `/api/dsh-capability-hub/` 下，响应是 `{ ok, data }` / `{ ok: false, error }` 信封；错误码与工厂在 `shared/errors.ts`。磁盘数据都在 `~/.dsh/storages/dsh-capability-hub`，另外读写 `~/.agents/.skill-lock.json`（与 `npx skills` 兼容）。

MCP 发现（D-A9）只增加 `GET mcp-registry/search`，固定查询官方目录，不访问条目中的服务器、仓库或包地址。安装不经过插件宿主：客户端通过 DSH 连接器的 `watchServers` 取得名称与修订号，确认后调用 `saveServer`，不传已有行 id。发生冲突或结果不明时不自动重试。凭据只通过连接器的敏感字段提交，插件不持久化表单。

## 客户端半

`platform/client/index.tsx` 导出 `apply`：注入样式、注册侧栏行与中央面板。面板（`panel.tsx`）同时挂载提示词、技能、MCP 发现与全局预设页，切换只改 `hidden`；发现页首次激活才查询目录，其他页面重新激活时刷新数据。每个页面分三层（ADR-0005）：

- **规则**：视图模型（如 `skills/client/row.ts`「一行技能长什么样」、`presets/client/view-model.ts`）与状态仓库（技能页 `skills-store.ts`、仓库视图 `remote/repo-view-store.ts`、来源 `remote/source-flow.ts`），不碰 React，经数据 adapter 访问宿主，单测用内存 fake；
- **数据**：`data.ts` 调 `api.get / api.post`，补成安全形状，类型来自契约；接口错误的错误码与逐字段错误用 `api.ts` 的 `errorCodeOf` / `fieldErrorsOf` 解析；
- **组件**：JSX（ADR-0003），只订阅仓库、渲染 kit 组件、转发用户操作。

样式写在 TS 里、紧挨组件（ADR-0004）；文案在各页的 `strings.ts`（`t` 由 kit 的 `createTranslator` 生成）。不引入 DOM 测试库：渲染效果靠 `scripts/ui-shot-pages.mjs` 的亮 / 暗截图与审计，操作流程靠 `scripts/ui-walk-*.mjs` 在无头浏览器里真实点击。

## 想改某样东西，先看哪里

| 要改的                                            | 位置                                                                                                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 健康检查与启动报告（运行诊断）                    | `platform/host/diagnostics.ts`；`health.ts` 只负责 GET health 投影                                                                                                           |
| DSH 从哪些目录加载技能（只读技能目录）            | `platform/host/skill-roots.ts`（读组合树在 `composition.ts`，诊断在 `diagnostics.ts`）                                                                                       |
| 技能能不能加载、启停怎么改写 SKILL.md             | `skills/local/frontmatter/`（规则在 rules.ts，改写在 toggle.ts）                                                                                                             |
| 技能列表一行显示什么                              | `skills/client/row.ts`；分组在 `tree.ts`；折叠规则在 `kit/fold.ts`                                                                                                           |
| 仓库列表、发现、补扫规则与仓库视图派生 / 安装收尾 | 宿主 `skills/remote/repo-catalog.ts`；界面流程 `skills/client/remote/repo-view-store.ts`                                                                                     |
| 技能「来源」的手动登记                            | `skills/client/remote/source-flow.ts`                                                                                                                                        |
| 检查更新怎么判断「有没有更新」                    | `skills/remote/updates.ts`（比目录指纹）+ `skills/remote/skilltree.ts`（trees + raw，回退 tar.gz）+ `skills/remote/fingerprints.ts`                                          |
| GitHub 镜像（前缀式）与直连降级                   | `skills/remote/settings.ts`（校验、落盘、能力探测结果）+ `skills/remote/github.ts`（applyMirror / archiveUrl / apiRequest 直连→镜像降级 / probeDirect / probeMirror，D-B19） |
| 搜索缓存（skills.sh 回落）             | `skills/remote/search-cache.ts`（每关键词 1 条、20 条 LRU、原子写）；接入在 `skills/remote/routes.ts`                                              |
| DSH 会加载哪些提示词、提示词怎么编辑/启停         | 宿主 `prompts/files/`（发现在 `discover.ts`，读写在 `api.ts`）；候选名与预算规则在 `prompts/rules/`；读 DSH 组合配置在 `platform/host/prompt-settings.ts`                    |
| 预设快照、当前匹配、应用与失败汇总                | `presets/rules/` 与 `presets/manage/`；文件版本只在 `presets/manage/store.ts` 处理（D-H8）；启停与提示词内容适配器在 `platform/host/preset-adapters.ts`（ADR-0011）                                                               |
| 新接口                                            | 宿主模块的 routes + `contract/` 里的形状 + 客户端 `data.ts`                                                                                                                  |

决策：产品决策在 [DECISIONS.md](DECISIONS.md)，架构决策在 [adr/](adr/)。
