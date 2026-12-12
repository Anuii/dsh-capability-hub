# DEV — dsh-capability-hub 开发指南

面向第一次拿到这份源码的贡献者：怎么搭环境、构建、跑测试、打包，以及怎么在一个隔离的
测试 profile 里把插件装起来看效果。

本文只讲开发循环。整体结构见 [ARCHITECTURE.md](ARCHITECTURE.md)；界面相关的约定见 [CLIENT-GUIDE.md](CLIENT-GUIDE.md) 与
[PRIMITIVES.md](PRIMITIVES.md)；产品决策见 [DECISIONS.md](DECISIONS.md)，架构决策见 [adr/](adr/)。

文中用「」标注代码 / 文件名。**所有路径都是相对路径或 `%VAR%` 占位符**，按自己的环境替换即可。
下列环境变量在本文里使用：

| 占位符 | 含义 |
|---|---|
| `<包根>` | 本文件所在目录（`package.json` 的目录） |
| `<仓库根>` | 本仓库根目录；本地的 `dist\`（安装包）与 `.dev\`（夹具、日志、截图）也放在这里，都被 .gitignore 忽略 |
| `%LOCALAPPDATA%\Programs\DeepSeek Harness` | DSH 安装目录（默认位置） |
| `%USERPROFILE%\.dsh\profiles\<你的测试 profile>` | 测试 profile 的目录 |

---

## 1. 环境要求

| 项 | 要求 |
|---|---|
| 操作系统 | Windows 10/11。宿主半用 Win32 进程树查询与 `taskkill /T /F` 收子进程，目前只有 Windows 实现 |
| DSH | 0.2.x（已安装；YAML 对拍与部分脚本会去安装目录里找 `app.asar`） |
| Node.js | 24（自带 TypeScript 类型擦除，可以直接 `node --test "test/**/*.test.ts"`，不需要 precompile） |
| PowerShell | 7+（`pwsh`），脚本都用 `-NoProfile` 跑 |
| 可选 | Microsoft Edge（截图脚本用无头 Edge + CDP） |

自检：

    node --version      # 期望 v24.x
    pwsh -v
    npm --version

---

## 2. 构建、类型检查、测试

都在包根执行：

    node build.mjs                                     # 产出 lib\index.js 与 lib\client.js
    node build.mjs --watch                             # 监听源码增量重建（--also-out <目录> 同时写进另一个 lib 目录）
    node node_modules/typescript/bin/tsc --noEmit      # 类型检查（等价 npm run typecheck）
    node --test "test/**/*.test.ts"                    # 全部单测（等价 npm run test）
    node --test "test/skills/**/*.test.ts"             # 只跑一个功能
    node --test test/architecture/imports.test.ts      # 只跑 import 规则（ADR-0001）
    npm run format                                     # prettier 排版（npm run format:check 只检查）

`lib\` 与 `node_modules\` 都在 `.gitignore` 里，是构建产物，不进版本库。构建用 esbuild：

- 宿主半入口 `src\platform\host\index.ts` → `lib\index.js`（ESM；DSH 自带的 `@modelcontextprotocol/*`、`yaml`、`@deepseek-ai/*` 外置，运行时从 DSH 加载）；
- 客户端半入口 `src\platform\client\index.tsx` → `lib\client.js`，由 `scripts\client-wrapper.mjs` 套进 DSH 的
  「懒加载 CJS 工厂」（`window.__ModuleLoader__.load({ id, factory })`），React 等宿主种子模块外置。

### 2.1 在线测试（可选）

`test/skills/remote/live.test.ts` 会真的访问 GitHub，默认跳过。要跑：

    $env:RUN_LIVE='1'
    node --test "test/skills/remote/live.test.ts"

没有 `RUN_LIVE=1` 时它整体 skip，不算失败。它只读公开仓库，不需要令牌；
配了 `GITHUB_TOKEN` 会走令牌（仅放在请求头里，不落盘）。

### 2.2 需要真实技能数据的测试（可选）

`test/skills/local/realdata.test.ts` 会拿一份**技能目录快照**做只读核对（技能总数、模型可见数、
CRLF 技能的启停只改一行）。快照不属于本仓库，指向你自己的副本：

    $env:CAPABILITY_HUB_REAL_SKILLS_DIR='<绝对路径>\agents-skills-snapshot'
    node --test "test/skills/local/realdata.test.ts"

- 默认位置是 `<仓库根>\.dev\snapshots\agents-skills-20261004`；
- 目录不存在（例如换一台机器）→ 自动 skip，不做任何写入；
- `CAPABILITY_HUB_TEST_REAL_DATA=0` 可以整体跳过。

测试全程只读源目录：它先复制到 `os.tmpdir()` 下的临时目录，再在副本上操作。

### 2.3 MCP 运行时的真实验证

0.7.0 起 MCP 服务器由 DSH 官方插件 `dsh-mcp-client` 连接（ADR-0010），它只能在 DSH 进程里挂载，
所以自研运行时的 Electron-as-node 集成测试已删除。单测（`test/mcp/runtime/runtime.test.ts`）用假的插件作用域验挂载规则；
真实连接由测试 profile 里的冒烟脚本（第 7 节）与 `scripts/ui-walk-mcp.mjs` 验证：
夹具服务器 `test/mcp/runtime/fixtures/fake-mcp-server.mjs` 被官方插件连上、5 个工具（含参数写法复杂的 pick）全部注册。

前提与覆盖：

| 环境变量 | 用途 | 默认 |
|---|---|---|
| `T3B_NODE` | 被拉起的 MCP 服务器子进程用的 node | 依次试 `DSH_NODE` → 真正的 node → `PATH` 上的 `node`（脚本自己跑在 Electron-as-node 下，不能拿它当子进程的解释器） |
| `T3B_DSH_NODE_MODULES` | `app.asar` 内的 `node_modules` 路径 | 由 `%LOCALAPPDATA%` 推导 |

找不到 DSH 安装目录时脚本打印一行提示并以「跳过」退出（不是失败）。

### 2.4 YAML 对拍

0.4.0 起 frontmatter 用的就是 DSH 自带的 yaml（ADR-0006）。这个脚本守住两件事：开发用的 devDependency `yaml` 与 DSH 安装目录里的版本相同；本插件切出的 frontmatter 区段与取值与 DSH 直接解析的结果逐样本一致：

    node test/skills/local/yaml-parity.mjs

期望「对拍汇总 …… 25/25 一致，无差异」与「结果：全部一致」。

退出码：0 = 全部一致；1 = 有样本不一致；2 = 跳过（找不到官方 Electron 可执行文件）。
可用 `DSH_ELECTRON_EXE` 覆盖可执行文件路径。

### 2.5 离线宿主性能基准

在包根运行 `node scripts/bench-hub.mjs <技能数> <轮数> <应用预设时切换的技能数>`。
第三个参数可省略，默认为技能数减一。每轮先手动停用第一个技能，预设只切换其余技能中的指定数量。

    node scripts/bench-hub.mjs 32 3 1
    node scripts/bench-hub.mjs 32 3 31
    node scripts/bench-hub.mjs 128 3 64
    node scripts/bench-hub.mjs 256 3 1
    node scripts/bench-hub.mjs 256 3 255

每轮新建临时目录并装配宿主模块。计时从并发请求提示词、技能、来源、MCP、预设列表开始，
依次执行查看和保存提示词、切换 MCP 配置、查看和停用技能、刷新列表、刷新仓库发现、
检查更新、应用预设、再次刷新。脚本校验已安装标记、更新结论、预设匹配和最终启停清单。
预置的目录指纹与上游一致，检查更新应只访问一次目录树。GitHub 归档和目录树使用内存夹具。
耗时包含路由处理、响应 JSON 序列化和反序列化、文件读写与刷盘，不含准备夹具、浏览器渲染、
DSH 启动、网络延迟和 MCP 实际连接。

用相同脚本、机器、Node 版本和参数分别运行两个版本。每个场景的加速比取旧版 `total` 中位数除以
新版 `total` 中位数。分段中位数用于定位瓶颈，不能相加替代总耗时。不同规模和切换数量应分别报告。

---

## 3. 打包

    pwsh -NoProfile -File scripts\pack.ps1
    pwsh -NoProfile -File scripts\pack.ps1 -NoBuild          # 跳过构建，只重打包
    pwsh -NoProfile -File scripts\pack.ps1 -DistDir <目录>    # 换输出目录（默认 <仓库根>\dist）

脚本做四件事：校验 `package.json` 的 `files` 白名单 → `build.mjs` → `npm pack` →
列包内文件并断言没有多余的中间产物。产物 `dist\dsh-capability-hub-<版本>.tgz` 里只有
`package.json`、`lib/index.js`、`lib/client.js`、`cordis.patch.yml`，外加 npm 无论如何都会附带的 `README.md` 与 `LICENSE`。

包名只在 `package.json` 里写一次，脚本都从那里读：tgz 文件名按 npm 的规则推出
（`<包名去 @、/ 换成 ->-<版本>.tgz`；作用域包 `@scope/name` 就是 `scope-name-<版本>.tgz`），
并与 `npm pack` 实际产出的名字核对。改包名（含加作用域）不需要动任何脚本。

`node` / `npm` 默认走 `PATH`，也可以用 `-Node` / `-Npm` 显式指定。

---

## 4. 在隔离的测试 profile 里试装（必读）

### 4.1 为什么要隔离

本插件是**真的会动文件**的：它会读写技能目录、写锁文件、改插件自己的配置。拿日常在用的
profile 做试验，出问题就直接落在真实用户目录上。所以开发时永远只用一个**专用测试 profile**，
并且把它的 `homeDir` 指向工作区里的夹具目录。

### 4.2 建一个测试 profile

以 `capability-hub-dev`（端口 19411）为例：

    pwsh -NoProfile -File scripts\dev-profile.ps1 start     # 后台启动，等到端口就绪才返回
    pwsh -NoProfile -File scripts\dev-profile.ps1 status
    pwsh -NoProfile -File scripts\dev-profile.ps1 restart    # 改完宿主代码用这个
    pwsh -NoProfile -File scripts\dev-profile.ps1 stop       # 停掉整棵进程树

日志在 `<仓库根>\.dev\logs\`：`dev-profile.out.log`（启动那一行带鉴权 URL）、
`dev-profile.err.log`、`dev-profile.pid`。启动行长这样：

    dsh web: http://127.0.0.1:19411/?token=<43 字符令牌>

DSH 安装路径由 `DSH_INSTALL_DIR`（安装目录；不要用 `DSH_HOME`，那是 DSH 的数据目录）或 `DSH_CLI`（`app.asar` 内的 cli.js）覆盖，
默认从 `%LOCALAPPDATA%\Programs\DeepSeek Harness` 推导；profile 名与端口分别用
`-ProfileName` / `-Port` 覆盖，默认 `capability-hub-dev` / `19411`。

> 两个实现细节（脚本里已经处理，想改脚本前先读一遍）：
> 1. 启动用 `Win32_Process.Create` 而不是 `Start-Process`——后者起出来的进程仍在调用者的
>    进程树里，会让调用一直挂到子进程退出。代价是环境变量不继承，所以脚本生成一层 wrapper
>    `.cmd`，在里面设 `ELECTRON_RUN_AS_NODE=1` 并重定向日志。
> 2. 判断「在跑」要看**端口监听**，不要只看 pid 文件：wrapper `cmd` 可能在 DSH 起来后自行退出。

### 4.3 装 / 更新插件：两种方式

测试 profile 有两种装法，用 `scripts\dev-link.ps1 status` 看当前是哪一种：

| 方式 | 适用 | profile 里的依赖 | 换代码 |
|---|---|---|---|
| **link 暂存目录**（日常开发，默认） | 边改边看 | `link:<profile>/.dev-link/dsh-capability-hub` | `dev-link.ps1 watch` 自动写入；客户端刷新页面，宿主 `dev-profile.ps1 restart` |
| **tgz**（发版前验收、Desktop） | 验证「打出来的包」本身 | `file:<仓库根>/dist/dsh-capability-hub-<版本>.tgz` | 重新打包 → 先卸载再安装 → 重启 |

> 两种方式里的**包名**都从 `package.json` 读：已安装位置是 `node_modules\<包名>`（作用域包即
> `node_modules\@scope\name`），tgz 名同理。只有暂存目录名 `.dev-link\dsh-capability-hub` 是
> **固定字面量**，不是包名——它只是 profile 里的一个临时目录，改名没有意义。

link 方式：

    pwsh -NoProfile -File scripts\dev-link.ps1 enable          # tgz → link（会停、启 profile）
    pwsh -NoProfile -File scripts\dev-link.ps1 watch           # 前台监听：源码一改，约 1 秒后产物进暂存目录
    pwsh -NoProfile -File scripts\dev-link.ps1 sync [-Restart] # 不想常驻监听时：build 一次并写入暂存目录
    pwsh -NoProfile -File scripts\dev-link.ps1 disable         # link → 重新装 dist 里当前版本的 tgz

客户端改动在 watch / sync 之后**刷新页面**即可（宿主 HMR 按文件元数据轮询，实测改源码到页面拿到新 rev 约 1 秒）；
宿主改动要 `scripts\dev-profile.ps1 restart`（或 `sync -Restart`）。
对测试 profile 做过任何插件操作（装、卸其他插件）后，pnpm 可能重建链接并清空暂存目录，再跑一次 `sync`。

tgz 方式：

    pwsh -NoProfile -File scripts\pack.ps1                    # 1. 重新打包
    # 2. 用 DSH 命令行或界面「添加插件」把这个 tgz 装进测试 profile
    pwsh -NoProfile -File scripts\dev-profile.ps1 restart      # 3. 重启（换了代码必须重启）
    pwsh -NoProfile -File scripts\smoke.ps1 -Path health       # 4. 验证：期望 HTTP 200 + 模块 ok

界面路径与正式使用完全一样：侧栏「插件」→「添加插件」→ 粘贴 tgz 的**绝对路径** → 安装 →
立即启用。

> **重新打包同一个版本号时**：`file:` 依赖说明符没变，pnpm 会直接说 `Already up to date`
> 并跳过解包——即使 tgz 内容已经变了，`node_modules\<包名>\lib\client.js`
> 还是旧的。要让新产物真的进去，先 `remove` 再 `add` 同一个 tgz，然后重启。
> 判断有没有换上的办法是比对 `lib\client.js` 与 tgz 里那一个的 SHA256。

### 4.4 两条硬规则

动手之前先做这两步检查：

1. **包根工作区干净**：`git status --short` 输出为空。改了源码就先提交。
2. **已安装位置只有两种合法形态**：检查
   `%USERPROFILE%\.dsh\profiles\<你的测试 profile>\node_modules\dsh-capability-hub`

       Get-Item "<上面的路径>" -Force | Select-Object Attributes, LinkType, Target

   - `LinkType` 为空（真实目录，tgz 安装）或目录不存在 → 可以继续；
   - `LinkType` 是 Junction 且 `Target` **正好是** `<profile>\.dev-link\dsh-capability-hub` → 可以继续；
   - 链接指向任何别的地方（尤其是源码目录）→ **立刻停手**，不要做任何插件或 pnpm 操作。

`dev-link.ps1` 每个动作都先做第 2 条检查（还会确认暂存目录本身和里面都没有链接、与仓库目录互不包含）；
`dev-sync-client.ps1` 在 tgz 方式下检查真实目录，在 link 方式下改为调用 `dev-link.ps1 sync`。

### 4.5 link 只许指向暂存目录，绝不指向源码目录

**实测**（2026-10-05，pnpm v11.7.0，`nodeLinker: hoisted`）：移除一个 `link:` 依赖时，pnpm 会顺着
`node_modules\dsh-capability-hub` 这个 junction **把目标目录里的文件全部删掉**（目录本身留下）。
当时 link 指向的是源码目录，于是源码目录被整个清空。

所以 link 的目标只能是暂存目录 `<profile>\.dev-link\dsh-capability-hub`（名字固定，与包名无关）：

- 里面只有四个可随时重新生成的文件（`package.json`、`cordis.patch.yml`、`lib\index.js`、`lib\client.js`），
  由 `build.mjs --also-out` 与 `dev-link.ps1` 写入；被 pnpm 清空也只需再 `sync` 一次。
  上面的结论就是用它复现的：`disable` 之后暂存目录被清空，仓库文件数与字节数不变。
- 它放在 profile 目录内，模块解析的祖先链与 tgz 安装完全一致（向上能找到
  `~/.dsh/profiles/node_modules`），宿主外置的 `@deepseek-ai/*`、`@modelcontextprotocol/*` 照常解析；
  link 方式下 `smoke-stage-b.ps1` 同样 11/11。
- 不要手工把 `link:`（或指向目录的 `file:`）写进任何 profile；只用 `dev-link.ps1 enable`。
- `dev-link.ps1` 拒绝 desktop profile：Desktop 一律装 tgz，安装、升级由使用者本人在插件页完成。

### 4.6 装好之后长什么样

- tgz 方式：profile 的 `package.json` 里 `dependencies` 是本插件的 tgz 说明符，
  `node_modules\dsh-capability-hub` 是从 tgz 解出来的真实目录；
- link 方式：依赖是 `link:<profile>/.dev-link/dsh-capability-hub`，`node_modules\dsh-capability-hub`
  是指向它的 junction；
- 只安装不启用：依赖在、目录也在，但 `dsh.profile.bundles` 里没有它 → 插件不加载，
  `GET health` 404。这就是「安装 ≠ 启用」；
- **启用是热生效的**：已打开的页面不用刷新，侧栏当场出现「能力中心」；
- 例外：**替换已加载的包**（升级、改了宿主代码）后必须重启才能加载新代码。浏览器半会热更新、宿主半不会，
  两边版本对不上时页头会出现「重启 DSH 后新功能才能用」的横幅（比对 health 里的 `host.pluginVersion` 与构建时注入的版本号）。

---

## 5. devOverrides（只在测试 profile 里用）

包内 `cordis.patch.yml` **只 insert 条目不写任何 config**，它会装进任何 profile（包括桌面版）。
所以开发期的覆盖一律写在**测试 profile 自己的** `cordis.patch.yml` 里，按 id 覆盖：

    - id: capability-hub
      config:
        devOverrides:
          enabled: true
          homeDir: '<仓库根>/.dev/home'   # 把 homeDir 钉到夹具，别动真实用户目录
          failureDemo: false                # true = 打开两个「故意失败」的演示模块
          failModules: []                   # 例如 ['mcp-config'] = 强制该模块装载失败
          registryFixture: true            # MCP Registry 走固定夹具、完全不联网（走查 / 截图用）

- `homeDir`：把 `~/.agents`、`~/.dsh` 换成一个可随时删掉的夹具目录；
- `registryFixture`：MCP 页「从 Official Registry 搜索」返回两条固定夹具（一条 streamable-http
  远程、一条带必填 env 的 npm 包），**一次网络请求都不发**。registry 的 search 实测 10–60 秒，
  走查与截图不该等它；**只有 `enabled: true` 时才生效**，包内 `cordis.patch.yml` 绝不写它；
- `failureDemo` / `failModules`：验证「永不失败外壳」的降级链——每个功能模块独立 try/catch，
  失败只降级不影响其余模块。改完 `restart`，再用 `scripts\smoke.ps1 -Path health` 看效果。
  期望：目标模块 `degraded` 且带中文原因，**依赖它的下游也 degraded**，其余模块与 DSH 不受影响；
  `tool.description` 退回桩实现并写明原因（`wiring.runtimeSource = "stub"`）。
  验证完把两个开关改回 `false` / `[]` 再 restart。

校验合成结果：`dsh --profile <你的测试 profile> --dump-config`（会打印
「# == dsh-capability-hub, patched by ...cordis.patch.yml」与最终 config）。

---

## 6. 客户端热同步（改 UI 的日常循环）

link 方式（第 4.3 节）下直接用 `dev-link.ps1 watch` 或 `sync`，不需要本节的脚本。tgz 方式下：

    pwsh -NoProfile -File scripts\dev-sync-client.ps1     # build + 只复制 lib\client.js
    # 然后刷新浏览器页面

不需要重启 profile、不需要 pnpm、不需要碰插件页，进程号不变。原理：

1. 客户端产物由 `@deepseek-ai/dsh-client-modules` 以 `/plugins/<id>/client.js?rev=<rev>` 提供，
   `rev = hash(mtimeMs, ctimeMs, size)`，响应头按 rev 永久缓存；
2. 该包的 `rebuilt(id)` 是「构建变化进入依赖图」的**唯一**入口——单纯覆盖文件、没有触发
   `rebuilt`，刷新拿到的还是旧产物；
3. `@deepseek-ai/dsh-client-hmr`（Web 组合默认挂载）每 500ms 对每个 client bundle 做一次 stat
   轮询，元数据一变就调用 `rebuilt(id)`，并通过 `/plugins/events`（SSE）把新 rev 推给浏览器。

所以顺序是：**复制覆盖 → 等 ≤1 个轮询周期（脚本里等 1.2s）→ 页面刷新 → 新产物**。

脚本第 4 步会把目标文件的 mtime 顶到当前时间——这一步不是多余的：`Copy-Item` 会把源的
`LastWriteTime` 一起带过去，而 HMR 按 `(mtimeMs, ctimeMs, size)` 判断变化，元数据没变就不会
`rebuilt()`。脚本同时打印复制前后的 SHA256 与两次的进程号，用来证明「不用重启」。
`-Restart` 会在复制后顺带重启 profile，正常情况下不需要。

改宿主半（`src\platform\host\**` 与各功能的宿主模块）不走这条路：link 方式下 `dev-link.ps1 sync -Restart`；tgz 方式下只 build 不会影响已安装的那一份，必须重新打包 + 覆盖安装 + 重启（见第 4 节）。

---

## 7. 调 API（browser-auth）

DSH 的 `/api` 有一道真实的认证闸：每进程随机 launch token → `GET /?token=...` 换
HttpOnly + SameSite=Strict 的签名 cookie（绑定 Host 头的 authority）。**loopback 也不豁免**，
所以裸 curl 一定 401。

一键冒烟（脚本自己从日志里取令牌）：

    pwsh -NoProfile -File scripts\smoke.ps1                        # GET health
    pwsh -NoProfile -File scripts\smoke.ps1 -Path servers -Method POST -Body '{}'

它做三步：换 cookie（期望 303）→ 带 cookie 调用（期望 200 + 信封）→ 不带 cookie 再调一次
（期望 401）。手工版：

    curl.exe -s -o NUL -c jar.txt "http://127.0.0.1:19411/?token=<令牌>"
    curl.exe -s -b jar.txt "http://127.0.0.1:19411/api/dsh-capability-hub/health"

端到端冒烟（技能 / MCP 配置 / 连接 / health 全链路）：

    pwsh -NoProfile -File scripts\smoke-stage-b.ps1

依次跑 skills/list → skills/view → set-enabled 停用再启用（逐行 diff + SHA256 证明「除那一行外
字节不变」）→ mcp/config → upsert 一个指向 `test\mcp\runtime\fixtures\fake-mcp-server.mjs` 的
stdio 服务器 → 轮询 health 的 mcpServers 到 state = connected 且 toolCount > 0 → 确认 mcp/runtime 与
mcp/runtime/reconnect 已 404（0.9.0 起删除了运行状态接口）→ health → skills/github-auth（**只打印 mode**）→
删掉测试服务器恢复原状。
失败以非零退出码结束，末行是 `SMOKE-STAGE-B-RESULT pass=N fail=0`。

### 路由必须注册到 `ctx.connection.fetch`

**实测结论**：webserver 的匹配是「exact 全表 → 最长 prefix → fallback」，而 DSH 自己的
Host/Origin 信任闸 + browser-auth 是 `dsh-client-connection` 注册的 **prefix `/api`** 处理器里做的。
任何插件再注册一个更长的 prefix（如 `/api/dsh-capability-hub`）都会把 `/api` 整条盖掉，
接口**完全没有鉴权**（实测：带 cookie 200，不带 cookie 也是 200）。

正确做法是 `ctx.connection.fetch.register({ path, methods, requestBody: "buffered", fetch })`
——这些 exact Fetch 路由由 `/api` 处理器在 `admit()` 之后派发，天然继承 403/401 两层门。
另外 `requestBody` 必须写 `"buffered"`，否则 bridge 会给 Request 挂流式 body，GET 直接抛
「Request with GET/HEAD method cannot have body」，表现为 HTTP 400 空响应。

### 接线状态怎么看

`GET health` 里的 `mcpClient`（官方 MCP 插件加载情况）、`mcpServers`（每台服务器的挂载状态与工具数）、
`wiring`（`lockStashBound`、`notes`）。开发开关（devOverrides.enabled）打开时，启动报告
`<hubHome>/boot.json` 的 `skillSources` 记录技能目录是怎么来的：`skillProviders`（逐来源的贡献、
预设表达式的推导过程 `presetResolve`）、`tree`（组合树结构快照）、`bundledEnv`。推导规则见 `src/platform/host/skill-roots.ts`。

页面控制台里可以跑：

    globalThis.__dshCapabilityHubDiagnostics()

返回 `{ steps: [...], errors: [...] }`，列出客户端注册的每一步与缺失的服务。

---

## 8. 启动报告 boot.json

外壳每次启动（以及路由注册、首轮 MCP 挂载结束时）会把一份小 JSON 覆盖写到 `<hubHome>/boot.json`（夹具下即
`.dev\home\.dsh\storages\dsh-capability-hub\boot.json`），只记关键信息：

    plugin / version / profileName / pid / startedAt / writtenAt（最后一次重写的时间）
    routes / registeredPaths / registrationError
    mcpClient / modules / mcpServers（每台服务器的 scope、state、toolCount、error）/ wiring
    开发开关打开时另有：services（逐项探测 connection、webServer、tools ... 是否可见）、skillSources（技能目录来源）

**为什么需要它**：降级状态本来只暴露在 `GET health` 上，但「路由都没注册成功」时 health
根本不可达。`boot.json` 是唯一能自查启动结果的通道，排查插件激活问题先看它。

---

## 9. 截图与 DOM 证据（Edge headless + CDP）

    node scripts\ui-shot.mjs --out <仓库根>\.dev\shots
    node scripts\ui-shot-kit.mjs --out <仓库根>\.dev\shots\ui0
    node scripts\ui-shot-pages.mjs [--suffix v2]               # 真实页面的亮色 / 暗色验收截图（UI-DESIGN 第 5 节）
    node scripts\ui-walk-mcp.mjs                               # MCP 页操作走查：粘贴 JSON 添加、连上、重新连接、启停、JSON 编辑、删除
    node scripts\ui-walk-skills.mjs                            # 技能「来源」走查：手动登记、取消登记（不联网）
    node scripts\ui-walk-presets.mjs                           # 预设页走查：保存、正文独立编辑与覆盖确认、往返应用、新增项关闭、更新、重命名、删除、无 temp
    node scripts\ui-walk-prompts.mjs                           # 提示词页走查：改一行保存、回收站恢复、停用启用（只动「全局」那一行的夹具文件）

脚本自己从启动日志里取令牌，用 Edge headless + CDP 打开页面：关掉「预览版说明」模态框 →
点开侧栏「能力中心」→ 依次切各标签（每步一张 PNG）→ 读取 DOM 事实写成 `facts.json`。
`ui-shot-kit.mjs` 额外拍 kit 预览的亮色 / 暗色 / 悬停 / 抽屉态（kit 预览只在开发构建里有：`node build.mjs --dev`，`dev-link.ps1` 默认就是）。
`ui-shot-pages.mjs` 拍技能页（默认 / 展开 DSH 内置并悬停）、仓库视图（默认 / 展开仓库列表并勾选）、
MCP 页、「添加服务器」（粘贴 JSON）与服务器抽屉、预设页 / 新建对话框 / 当前匹配列表 / 提示词编辑器 / 覆盖确认，
亮色暗色各一张，并在 `pages-facts.json` 里统计每行未悬停时可见的控件数与彩色元素。

`ui-walk-mcp.mjs` / `ui-walk-skills.mjs` / `ui-walk-presets.mjs` / `ui-walk-prompts.mjs` 用真实点击走一遍 MCP 页 / 技能「来源」/ 预设页 / 提示词页
（期望末行 `UI-WALK-…-RESULT pass=N fail=0`），只改夹具数据，结束时撤销自己做的改动。
`ui-walk-prompts.mjs` 只碰「全局」那一行（测试 profile 里是 `devOverrides.homeDir` 指向的 `.dev/home/.dsh/AGENTS.md`），
绝不在「当前工作区」组里编辑 / 新建 / 启停——那一组指向使用者真实项目里的 AGENTS.md；夹具文件不存在时它会先新建并保留。
无头浏览器的启动、登录、点击、给受控输入框写值在 `scripts/lib/hub-browser.mjs`，新的走查脚本复用它。

两个坑：

- 带 token 的那次 GET 会 303 到 `./`，**查询串会被丢掉**（实测 `location: ./`）。
  所以脚本先用 token 换一次 cookie，之后所有导航都用不带 token 的普通 URL + 查询串；
- Edge 首次启动会有「预览版说明」模态框挡住页面，截图前要先点掉。

诊断信息只在「ⓘ」模态框里存在（默认折叠 / 关闭时 DOM 里**没有**
`[data-testid=capability-hub-env]`），读它的脚本必须先点开。两个标签是**同时挂载**的
（切换只改 `hidden`），判断可见性请读 `hidden` 属性。

### 不新建会话

DSH 网页端每次加载都会读 localStorage 的 `dsh.sessions.current`：指向的会话**存在且非空白**
（日志里出现过 `turn/start`）就只打开它；没有记录、会话已不存在、或指向空白会话时，会退回「最近使用的工作区」
复用那里的空白会话，没有可复用的就**新建一个**。会话存储（`<DSH_HOME 或 ~/.dsh>/sessions`）与桌面版共用，
新建的会话会出现在使用者真实的会话列表里（AGENTS.md 硬规则 3）。

所以走查与截图脚本起 Edge 之后、第一次导航之前，先从会话存储里挑一个满足「depth 0 + 有 turn/start + 最后修改早于
30 分钟」的已有会话（`scripts/lib/session-guard.mjs` 的 `pickViewTarget`），用
`Page.addScriptToEvaluateOnNewDocument` 把 `dsh.sessions.current` 指到它上面；挑不到就抛错停下。
结束时比较会话存储，多出会话就打印 `[FAIL] 走查期间出现了 N 个新会话：…` 并把退出码置为 1 ——
这说明确实新建了会话，**需要人工确认后删除**（`redactSession` 只打印 id 前 8 位与工作区目录名的头尾）。
`ui-shot.mjs --new-session` 是明确要求新建会话的开关：传了它就不种初始会话、也不判失败。

---

## 10. 常用排查

| 症状 | 先看什么 |
|---|---|
| 插件没激活 / 接口 404 | `boot.json` 的 `registrationError`；`.dev\logs\dev-profile.err.log` |
| 接口 401 | cookie 没换到：确认令牌来自**当前**进程的 `out.log`（每进程随机） |
| 接口 400 空响应 | Fetch 路由漏了 `requestBody: "buffered"` |
| 接口 403 | Host/Origin 信任闸：Host 不是 loopback，或 Origin 与 Host 不一致 |
| 页面没有「能力中心」 | `globalThis.__DSH_BOOT__` 里有没有 `dsh-capability-hub`；客户端诊断 hook |
| 工具没注册 | `boot.json` 的 `toolError` |
| 改了界面没生效 | `dev-link.ps1 status` 看暂存产物是否「一致」；是否刷新过页面；tgz 方式下再跑一次 `dev-sync-client.ps1` |
| 改了宿主没生效 | link 方式：`dev-link.ps1 sync -Restart`；tgz 方式：重新打包 + 覆盖安装 + 重启（第 4 节） |
| 装卸别的插件后能力中心消失 | pnpm 重建链接时清空了暂存目录：`dev-link.ps1 sync -Restart` |

---

## 11. 目录结构

    <包根>/
      build.mjs              esbuild 构建脚本（种子模块 / 外置清单都在这）
      cordis.patch.yml       插件交给 DSH 的装配声明（只 insert，不写 config）
      package.json           files 白名单 = 打包内容
      src/
        host/                宿主半：平台外壳 + skills-local / skills-remote / mcp-config / mcp-runtime / presets-manage
        client/              客户端半：外壳、技能 / MCP / 提示词 / 预设四个标签页、共用 UI kit
      test/                  node:test 单测 + 夹具
      scripts/               开发脚本：打包、测试 profile、link 暂存、热同步、冒烟、截图
      docs/                  开发文档、客户端指南、宿主 primitives 参考、设计决策
      lib/                   构建产物（不进版本库）

---

## 12. 提交信息

一律使用[约定式提交](https://www.conventionalcommits.org/zh-hans/)：`<类型>(<可选范围>): <描述>`，描述以中文为主，可附英文正文。

| 类型 | 用于 |
|---|---|
| `feat` | 新功能 |
| `fix` | 缺陷修复 |
| `docs` | 只改文档 |
| `refactor` | 不改行为的重构 |
| `test` | 只改测试 |
| `chore` | 构建、脚本、版本号等杂项 |

范围用模块名，例如 `skills-local`、`skills-remote`、`mcp-config`、`mcp-runtime`、`platform`、`ui`、`kit`。示例：`fix(skills-remote): 拒绝 tar 包内的越界路径`。

