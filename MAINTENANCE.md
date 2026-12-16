# 维护文档

## 1.19.0 当前契约

1.19.0 随包提供 abook 1.10.0 的整库 ZIP 导出、融合和替换。命令属于 abook CLI；插件的模型工具白名单和两端界面不开放这两项整库操作。

### 整库 ZIP 是 CLI 专用，模型侧一律拒绝

`abook export --zip FILE [--root ROOT] [--json]` 与 `abook import --zip FILE --mode merge|replace [--root ROOT] [--json]` 只在命令行可用。守住三条，改代码时不要破：

1. **`aurorix_abook` 的只读白名单不许放行这两条。** `lib/query.js` 的 `single` 集合没有 `export`/`import`，`memory` 子命令集合也没有 `export`，`zip`、`mode` 也不在 `flags`/`options` 里。任意一条被加进去，模型就能把整库导出成文件或覆盖用户库——这是本插件唯一能绕过「库根固定、只读查询」的口子。
2. **不加面板按钮。** DSH Go 的面板与 Harness Web 页面都没有对应入口，`package.json` 的 `contributes` 不动。理由同上：一次误点就是整库替换。
3. **不在插件进程里跑这两条。** `backend.raw()` 是通用直传通道，维护动作走它；但 ZIP 命令不进任何工具或面板动作，只由用户在终端执行。测试也不许对着真实库跑，要验先建临时库。

### 更换随包后端时的验收

1. 从 abook 的正式发行获取全部 15 个目标文件，与该版本下载清单逐一核对名称、大小和 SHA-256。更新 `vendor/SHA256SUMS` 后复核 npm 打包内容。
2. 在独立的临时库中运行新二进制，以其自报版本和实际 ZIP 往返为准；缓存的 `VERSION` 记录的是插件版本，不能代替后端自报版本。
3. 对照 `abook commands` 检查能力地图。`lib/capability.js` 记录 `export` 和 `import`，`lib/query.js` 不因此放宽模型工具的白名单。

### 1.18.0 及更早的契约

普通删除统一走 backend.deleteMemory。沿用 abook v1.9.7 的库锁，按唯一 ID 和修订核实记录与库内附件归属，移除后只认 memory read 的 NOT_FOUND。不调用旧软删除，不写回收站或备份，不提供恢复入口。旧版本遗留记录保持原样，不执行迁移删除。

下面的章节记录历史版本。当前安装和使用以 README、CLI 与实际测试为准。插件内置 abook v1.10.0 的 15 个平台文件，不再联网安装。`vendor/SHA256SUMS` 记的是与上游 v1.10.0 发行资产一致的摘要，**核对是人工一次性比对，仓库里没有代码在运行时校验它**（`sha256sum -c` 只能手动跑）；`ensureBackend()` 只比对缓存目录里的 `VERSION` 文本，而那文本就是包版本。保留独立的宿主与原生桥测试，运行前指定 DSH_GO_PLUGIN_KIT；用专属临时 HOME、DSH_HOME 和 ABOOK_ROOT，不接入个人库。

模型按对话决定是否调用工具，运行时不检查授权话术、相邻消息或是否预演。批量调用传目标与 apply:true 即执行；省略 apply 是可选预演。旧主动写入、通用 shell、默认全标题和旧的 Web 定位方式均已停用。个人系统提示词、私人数据库、测试回执与发布凭据一律不入包。

工具的参数 schema 只用网关认识的关键字（白名单锁在宿主测试里）。1.16.0 曾在 `aurorix_batch` 的数组参数上写 `uniqueItems`，自定义网关回 `INVALID_REQUEST ... Unimplemented keys: ["uniqueItems"]`，整轮请求被拒、自动重试三次全部失败，用户只看到「请求失败，正在重试」。1.16.1 删掉该键与同处的 `minProperties`，「不许重复」「set 不能为空」交给运行时校验（本来就有）。

分段参数不再让无关命令失败（1.16.2）。`content_offset`、`content_limit` 只对 `memory read` 的单条精简视图有意义；此前 `query()` 把"带了这两个参数"直接当成错误拒绝，而模型会照 schema 描述里的「默认 8192」把它们一并带上，于是 `describe`、`capability`、`state`、`commands` 一律回「正文分段仅适用于精简模式的 memory read」，模型换个写法重试，陷入失败循环。现在非分段命令一律忽略这两个参数（含越界值），只有 `memory read` 上数值真非法才报错，且报错直接写明取值范围与省略后的默认值。偏移越过正文末尾改为返回空段与 `content_total`，不再抛参数错误——调用方据此能判断已经读完。schema 描述也改成「可选，仅 memory read 长正文分段」，不再诱导模型主动填写。

教训：工具 schema 不是内部结构，是逐字发给模型的 strict schema；换网关等于换编译器，多一个它没实现的键，代价不是这条工具不可用，而是整轮对话不可用。新增关键字前先确认目标网关的实现清单。同理，参数校验的失败面要按"模型会怎么填"设计，不能按"人会不会填错"设计：凡是描述里给了默认值，模型一定会带上，校验就必须容忍它。


这个仓库同时维护两样东西：**dsh-go 插件**（本项目）和它依赖的**记忆库后端 abook**（[Sharl210/abook](https://github.com/Sharl210/abook)）。
两者是前后端关系：插件负责界面、提示词、工具；abook 负责真正读写记忆库。任何一个要改，另一边跟着看。

每次发版、每次重大决策都记在下面。写清楚「为什么」比写「改了什么」重要——半年后回来看，改了什么 git log 有，为什么没有。

---

## 一、两个东西的边界

| | 插件（本仓库） | abook（[上游](https://github.com/Sharl210/abook)） |
|---|---|---|
| 是什么 | dsh-go 的原生插件 + 宿主侧工具 | 单文件静态二进制，记忆库的全部实现 |
| 在哪 | npm `dsh-aurorix-agentbook` | GitHub Releases |
| 管什么 | 界面、提示词注入、快照、工具、命令 | 记录读写、七个平面、附件、凭据保险箱、规范库 |
| 谁维护 | 本仓库 | 本仓库关联维护（见下） |

**abook 的改动会直接影响插件**：命令面变了、输出格式变了、`describe` 契约变了，插件就得跟。所以改 abook 时要在下面的决策记录里写一行，注明插件是否需要同步。

---

## 二、安装时怎么选二进制

这是最容易出错的一步：选错架构，用户拿到的是"装上了但跑不起来"。

### 判定顺序

写死在 `lib/backend.js` 的 `assetName()`，输入是三样：`process.platform`、`process.arch`、是不是 Android。

```
platform  arch      Android?   → release 资产
─────────────────────────────────────────────────────────────
linux     arm64     yes        abook-aarch64-linux-android
linux     arm64     no         abook-aarch64-unknown-linux-musl
linux     x64       yes        abook-x86_64-linux-android
linux     x64       no         abook-x86_64-unknown-linux-musl
linux     arm(v7)   yes        abook-armv7-linux-androideabi
linux     arm(v7)   no         abook-armv7-unknown-linux-musleabihf
linux     ia32      yes        abook-i686-linux-android
linux     ia32      no         abook-i686-unknown-linux-musl
linux     riscv64   —          abook-riscv64gc-unknown-linux-gnu
linux     loong64   —          abook-loongarch64-unknown-linux-gnu
darwin    arm64     —          abook-aarch64-apple-darwin
darwin    x64       —          abook-x86_64-apple-darwin
win32     x64       —          abook-x86_64-pc-windows-gnullvm.exe
win32     arm64     —          abook-aarch64-pc-windows-gnullvm.exe
win32     ia32      —          abook-i686-pc-windows-gnullvm.exe
其他组合                       没有构建 → 报 unsupported-platform，不猜
```

### 怎么判断「是不是 Android」

Node 在 proot / Termux 里 `process.platform` 仍然是 `linux`，光看它分不出 Android 和普通 Linux。判据按顺序：

1. `process.env.ANDROID_ROOT` 或 `process.env.ANDROID_DATA` 存在 → Android
2. `/system/build.prop` 存在 → Android
3. 否则按普通 Linux

两个都判不出来时才走 musl 构建（静态链接，glibc 和 musl 系统都能跑）。

### 三条约束

- **不改 PATH**：不写 shell 配置、不加 PATH 项、不装 `/usr/local/bin`。
- **不装系统目录**：二进制只放 `<DSH_HOME>/cache/dsh-aurorix-agentbook/bin/`，删掉插件就干净。
- **程序与数据分离**：二进制在 cache，记忆库本体仍在 `~/AgentsBook`。换插件版本不动用户数据。

### 什么时候装

两条路径，一条快一条稳：

1. **install 期**（`scripts/postinstall.js`）：装完立刻按判定下载。失败**不阻塞安装**，只打警告。
2. **首次使用期**（`lib/backend.js` 的 `ensureBackend()`）：真正要调 abook 时再检查一次，缺了就补。

为什么两条都要：postinstall 在某些包管理器下会被跳过（pnpm 默认不跑 build script），只靠它会出现"装好了但没后端"；只靠运行时又会让第一次操作等下载。两条都留，谁成谁算。

**实测（2026-12-01）**：`pnpm add dsh-aurorix-agentbook@1.1.0` 明确报 `ERR_PNPM_IGNORED_BUILDS: Ignored build scripts`，postinstall 没有执行。这次是惰性安装兜住的——cache 里已有后端所以没暴露问题，但换成全新机器就是「装完没后端」的现场。结论不变：惰性安装是主路径，postinstall 只是加速。

要让 postinstall 生效，得 `pnpm approve-builds`，或在 profile 的 `pnpm-workspace.yaml` 里把包名加进 `onlyBuiltDependencies`。这属于用户选择，插件不该强制。

### 装错了怎么看出来

`/memory backend` 直接打印后端路径与 `abook version` 的原始输出。`abook version` 会自报 `(android/aarch64)` 这类平台标记，对不对一眼就能看见。

### 失败分类

| `err.code` | 含义 | 怎么办 |
|---|---|---|
| `configured-missing` | 配置里的 `abookPath` 不存在 | 改配置或清空它 |
| `unsupported-platform` | 该平台没有构建 | 装 Go 自编，或换机器 |
| `catalog-failed` | 查最新版本失败 | 网络/限流，重试 |
| `network` / `download-failed` | 下载失败 | 检查网络，必要时手动放二进制 |
| `bad-download` | 下载到的不是可执行文件 | 多半是代理返回 HTML，换网络重试 |

---

## 三、版本与发布

发版 = 三件事一起做，漏一件就会出现"npm 上是新的、GitHub 上是旧的"。

```sh
# 1. 改版本号（不建议手改 package.json，用 npm 的）
npm version patch|minor|major --no-git-tag-version

# 2. 测试 + 检查器
npm test
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load

# 3. 发 npm
npm publish --registry=https://registry.npmjs.org/

# 4. 推 GitHub
git add -A && git commit -m "vX.Y.Z: <一句话>"
git push
```

**发完必须核一遍**，npm 的第一次"成功提示"不可信：

```sh
npm view dsh-aurorix-agentbook version   # 应该是刚发的版本
```

踩过的坑：首次发布时 npm 建了个 `0.0.0-stage` 占位版本，`latest` 标签还指着它，终端却显示 `+ pkg@1.0.0`。修法 `npm dist-tag add <pkg>@<ver> latest`。同一个版本号不能重发，会 409。

---

## 四、变更日志

### 1.19.0（2026-12-16）

**换掉随包后端，并给 CLI 专用的整库 ZIP 补文档。** `vendor/` 的 15 个文件与 `SHA256SUMS` 整体换成已核对的 abook 1.10.0（`abook version` 自报 1.10.0，`sha256sum -c` 15/15 OK），能力地图补上 `export --zip` 与 `import` 两行以消除 drift。命令本身仍只属于后端 CLI：`export --zip` / `import --mode merge|replace` 的用法、包里有什么、清单校验与来源可信的区别、保险箱按原存储形式进包、merge 按内容与附件去重而不看标题、replace 整体替换且原库留在同级备份目录。

明确三条边界并写进 README、CLI.md 与本文：不进 `aurorix_abook` 白名单、不加面板按钮、不在插件进程里跑。`query.js` 的只读集合与 `package.json` 的 `contributes` 一个字没改。

**核对时发现的两件事，如实记在这里：**

- 随包后端升级到 abook 1.10.0，能力地图补齐整库 ZIP 两条命令，但不增加模型工具权限或面板入口。
- 仍然没有代码在运行时挡版本错配：仓库里没有校验 `vendor/SHA256SUMS` 的逻辑，`ensureBackend()` 也不读二进制自报的版本，`readInstalled()` 比对的是缓存里的 `VERSION` 文件，而那文件内容是包版本。所以「包版本升了、vendor 没换」这类错配不会报异常，只会按旧本事运行。要挡住它得加一条真检查（跑 `abook version` 比对期望值），本次没有做。

### 1.5.2（2026-12-01）

- **修 `T.total is not a function`**：文案对象里有 `total:(n)=>...` 这种函数，塞进 `JSON.stringify` 后函数整个消失。改成把格式化函数定义在页面脚本里，传给模板的只有纯字符串。
- **页面补齐到与原生面板同构**：插件内容（560 大数字 + 7 平面 + 写入平面明细表）→ 召回（关键词 + 0/120 计数 + 全宽按钮）→ 存进记忆（折叠）→ 保险箱（副标题 + 筛选 + 共 N 条显示 M 条 + 带图标/字节/箭头的列表）→ 存进保险箱（折叠）。
- 字段名、区块标题、条目行结构全部照原生面板抄，容器换成网页的 `<section>` / `<details>`。

**教训**：把函数塞进 `JSON.stringify` 不会报错，它会静静地把这个键删掉，然后在浏览器里报「不是函数」。要传给前端脚本的配置只能是纯数据。

### 1.5.1（2026-12-01）

- **修 Web 路由 404**：`webServer.register` 的 prefix 不能带尾斜杠。匹配条件是 `pathname.startsWith(prefix + '/')`，写成 `/aurorix/` 就变成 `startsWith('/aurorix//')`——于是页面本身能开（`===` 命中），所有 `/aurorix/api/*` 全部落空。改成 `/aurorix` 后四条路径全中。
- **侧边栏入口改克隆宿主导航项**：原来自己造了个裸 `<a>`，没有宿主 class，视觉上和「插件」「自动化任务」完全割裂。现在找到真实导航项 → 克隆 → 换图标（书本 SVG）→ 改写文本节点 → 插在样板后面，class、层级、hover 全部继承。
- **页面重写为与原生面板同构**：分层计数 → 召回 → 保险箱（筛选+列表）→ 写一条（平面/标题/正文/读时机）→ 详情（可编辑）。配色换成青绿主色 + 细边框卡片 + 跟随系统深浅色，但交互与信息架构和 dsh-go 原生面板一致。
- 新增 `vault-list`、`write` 两个 API 分支。

**教训**：prefix 路由的尾斜杠不是风格问题。`startsWith(prefix + '/')` 这种拼法下，`/x/` 会让 `/x/a` 变成 `/x//a`。

### 1.5.0（2026-12-01）

- **详情页可编辑**。记忆改标题/正文/读时机，保险箱改用途/明文。保存走 `memory update --expect-revision`，别人抢先改了不会被静默覆盖；退出去只读态。
- **Web 面板**（`lib/web.js`，8.5KB 页面）。走 dsh 自己的扩展点：
  - `webServer.register({ kind:'prefix', path:'/aurorix/', handler })` 提供页面与 API
  - `ctx.on('webserver/index-inject', ...)` 注入一段脚本，等 SPA 导航渲染后插「记忆库」链接
  - 手机上 `ctx.inject(['webServer'])` 拿不到服务，静默跳过
- **详情缓存**：30 秒 TTL、40 条 LRU。实测 `backend.read` 190~230ms 全在 abook 子进程启动，重复进同一条现在 0ms；写操作后整份清。

**延迟数据（先量再改）**：

```
backend.read(一条)   190~230ms
memoryData           0.05ms
memoryView           0.00ms
```

视图构建根本不慢，慢的只有子进程。返回按钮路径零库调用——`loadedAt` 只在首次设置。

**测试写错了两处，白折腾好几轮**：`memory.test.js` 的 `host()` 返回 `h` 本身，我照着 `host.test.js` 的 `{th, ...h}` 结构写了 `h.th.dispose()`，于是两个用例在收尾时抛 `Cannot read properties of undefined`。表现是「只有这两个红、单跑也红、错误不是断言失败」，我几次 grep `AssertionError` 都没抓到，误判成并发污染。

**教训**：测试红了先看**错误类型**，不要只 grep 断言失败。`TypeError` 和 `AssertionError` 是两回事。

### 1.4.2（2026-12-01）

- **去掉 npm 的 `postinstall`**。它是 1.1.0 加的，本意是装完就把后端拉下来；实际后果是 pnpm 默认忽略 build script，于是 `dsh plugin add` 抛 `ERR_PNPM_IGNORED_BUILDS` 并以退出码 1 结束——**包其实装好了**（`+ dsh-aurorix-agentbook@1.4.1` 已经打出来，bundles 也注册了），但 dsh 判定失败，用户看到的是"装不上"。
- 后端只走运行时惰性安装。空环境实测 2 秒完成下载 + 建库，比让人去 `pnpm approve-builds` 好。
- `scripts/postinstall.js` 留着但不再注册，仍可手动 `node scripts/postinstall.js` 预拉。

**教训**：在 pnpm 生态里，注册 build script 的门槛比它的收益高。能用运行时兜底的，别放进 install 钩子。

### 1.4.1（2026-12-01）

- **`aurorix_sh` 跨平台**：原来写死 `spawn('bash', ['-c', ...])`，Windows 上根本没 bash，工具会直接挂。现在探测：
  - 非 Windows → `bash -c`
  - Windows 且 `PSModulePath` 有值 → `powershell -NoProfile -NonInteractive -Command`
  - Windows 其余 → `%ComSpec% /d /s /c`
- **语法差异写进工具描述**：PowerShell 管道传对象不传文本、没有 grep；cmd 更弱。描述里按当前平台动态写一句，模型才不会照搬 bash 语法。
- **`abook` 在任何 shell 里都能直接打**：把插件二进制所在目录**前置进子进程的 PATH**（只影响这一个子进程，不动系统环境变量）。这同时补上了 Windows 上 `linkCli` 不做软链的缺口。
- 新增断言：描述里必须有「当前 shell」字样；shell 里 `command -v abook` 必须指向插件自带那个。

**边界（如实记）**：Windows 的两个分支只做了逻辑判断，没在真 Windows 上跑过。POSIX 分支有实测。第一次有人在 Windows 上用时，先跑 `aurorix_sh` 里 `echo %OS%`（cmd）或 `$PSVersionTable`（PowerShell）确认落在哪个分支。

### 1.4.0（2026-12-01）

- **`aurorix_sh`**：一条能跑完整 shell 的命令（`bash -c`），支持管道、重定向、grep、sed、jq、python 脚本。整理记忆时搜关键字、批量替换、统计都靠它，单命令的执行器不够用。`abook` 已在 PATH 里，直接打就行。输出超 200KB 整份拒收；超时上限 5 分钟。
- **测试彻底隔离**：以前测试会写进用户真实的 `~/AgentsBook`（跑一次多几条「测试写入…」）。现在每个测试文件用 `mkdtempSync` 建自己的临时库，并在文件头加 `AGB_TEST_GUARD` 断言——一旦 root 传丢，测试直接炸而不是悄悄污染。
- 依赖数据的用例改成自己 seed（长期记录、规则、保险箱条目都自己造），不再指望真实库里恰好有什么。

**sh 工具的唯一纪律**：abook 的输出不要接 `head`/`tail`/`cut -c`/`sed -n 范围`——它检测到截断会整份丢弃。要控篇幅用 `--limit`/`--page`/`--json`；要加工就先重定向到文件再用别的命令读。

**测试里发现的一个真实行为**：规则条数少时（比如只有 3 条），它们会整批进「全量正文」档，不会另起「rules 硬约束」摘要段。真实库 88 条规则才会出现那个段。断言要按「内容出现了」写，不能按段标题写。

### 1.3.0（2026-12-01）

- **开箱即用**：全新机器装完插件就能用，不需要 agent 补任何环境。空白 HOME 实测 2 秒走完「下载后端 → 建库 → 可读写」。
- **自动建库**：`ensureLibrary()` 在第一次调用时检查 `~/AgentsBook`。没有库就建六平面最小骨架（marker + `planes/*/records` + `vault/`）。已有库不动；发现老式两层结构（`canonical/` 或 `Global.md`）也不动，留给显式迁移。
- **库根不再写死**：配置里的 `root` 默认空 → 代码取 `~/AgentsBook`。之前写死 `/root/AgentsBook`，换个用户名就错。

**关键坑：不要用 `abook init` 建六平面库**

`init` 建的是老的两层结构（`canonical/`、`candidate/`、`Global.md`）。先 `init` 再放 marker 会直接报错：

```
INTEGRITY: 六平面布局混入旧模型标记: <root>/canonical
```

六平面库只认最小骨架：`abook.memory.layout.v1` + `planes/{六个平面}/records` + `planes/tombstones` + `vault/`。`init` 在这些目录都不存在的空目录上也帮不上忙，它的产出和六平面互斥。

### 1.2.0（2026-12-01）

- **附件（文件域）**：新增 `aurorix_attach` 工具，`list/add/get/rm/path/sync/refs` 七个动作。之前只有 guide 里的命令说明，模型得自己拼 argv；现在有参数面。默认复制、`move` 才搬、50MB 要 `force`，三条不变量写进工具描述。
- **CLI 执行器**：`abook` 现在终端里能直接敲，不用带路径。做法是往 PATH 里**已有的**目录放一个软链（本机落在 `/usr/local/sbin/abook`），**不改 PATH 变量、不写 shell 配置**。`ensureBackend()` 每次解析完顺手补一次，软链丢了会自己回来。
- **CLI 全量手册**：`CLI.md` + `aurorix_guide(topic="cli")`，16 KB，含用法说明、三条纪律（禁截断、先看契约、退码含义）和 `abook help` 的原样输出（全部命令）。
- guide 从 6 章变 7 章。

**为什么软链不算「污染环境变量」**：改的是文件系统，不是环境。PATH 定义一个字没动，删掉软链就干净。之前定的约束是「不写 shell 配置、不加 PATH 项」，软链不违反。选目录时优先 `.local/bin`，其次 PATH 里第一个可写目录；都找不到就静默跳过，调用方继续用绝对路径。

### 1.1.0（2026-12-01）

- **后端自动安装**：插件装好后端由自己带，用户不用单独装 abook。按 platform/arch/Android 三要素判定资产，15 种组合全覆盖；install 期与运行时双路径兜底；校验文件头，防止把 HTML 错误页当二进制；程序放 `<DSH_HOME>/cache/dsh-aurorix-agentbook/bin/`，不改 PATH。
- **程序与数据分离**：二进制不再固定 `~/AgentsBook/abook`，记忆库本体路径不变。
- **`/memory backend`**：显示当前后端路径与 `abook version` 原始输出，用来核架构判定。
- 后端不可用时不再让插件崩，调用返回可读原因。

### 1.0.0（2026-12-01）

首个公开发布版。界面（状态条/胶囊/菜单/面板/保险箱）+ 宿主层（提示词注入、分层快照、四个工具、三个斜杠命令）合一。

---

**2026-12-03 · 主题簇的分组交给 abook，插件不再自己猜**

以前插件用 n-gram + 检索召回率猜锚点词：一个词能召回同一批记录就当成一簇。这套做法有两个说不清的坑——锚点能召回不等于成员同主题（`android` 召回的是几十条不相关记录），而且每折叠一次要跑几十次检索，构建一次要几秒。

现在分组来自 `abook memory themes --algorithm aplusplus --input title`：TF-IDF、SVD、互相近邻全在二进制里算，插件只负责渲染和「谁被折进去了」这本账。为了不把分组重新做一遍，插件不再持有任何相似度逻辑。

三条必须守住的边界：

1. **不丢标题**。折叠掉的 + 逐条列出的 = 平面总数，一条都不少。这条有测试盯着，因为「模型以为库里没有这条」是最贵的错。
2. **不给错归属**。主题统一显示在长期事实与事件的共用句云区，展开会返回每条记录原本的平面；有重叠的簇只选择完整的一组，其余记录按标题保留。
3. **不静默降级**。二进制没有主题命令（1.8.243 及更早都没有）时，快照里写一行「主题簇不可用：原因」，标题全部逐条列出，而不是悄悄变成「这一层没有主题」。

探测结论按二进制身份（`--version` 原文）缓存到 `theme-probe.json`：旧二进制只在第一次探一次，不会每轮都去撞同一堵墙。升级二进制后身份变，缓存自动作废。

**2026-12-03 · 已知缺陷：主题短语会出现字符碎片**

实测输出里有 `客户端·事件·代理`、`移远学·学分`、`全链路·两个致命` 这类标签：`移远学` 是 `移远学院` 被从中间切断，`两个致命` 是修饰语而不是术语。

已核对来源——这些字符串与二进制 `memory themes` 返回的 `phrase` 字段逐字节一致，不是插件渲染截断造成的。修它要在 `src/theme.rs` 的 `phrase_for` 里做（中文短语的词界判定），属于后端改动，本轮不动。插件侧只保证「标签无论长什么样，展开都能回到正确成员」。

## 五、决策记录

**2026-12-01 · 为什么插件要自带后端**

用户只有一个诉求：装上插件就能用。让人先装 Go 二进制、再配路径、再确认版本，这三步每一步都能劝退。所以后端由插件管，用户看到的是"装了个插件"。

代价是我们得维护平台判定矩阵，且每次 abook 发新版要考虑是否同步资产名。这个代价我们自己承担，不转给用户。

**2026-12-01 · 为什么用惰性安装 + postinstall 双路径**

pnpm 默认不执行依赖的 build script，只靠 postinstall 会出现"装完没后端"；只靠运行时又让首次操作等下载。两条都留，哪条生效都行，且失败不阻塞。

**2026-12-01 · 为什么二进制不放 `~/AgentsBook`**

那个目录是用户数据，会被备份、会跟着用户迁移。程序放进去会让"备份记忆库"变成"备份一个 2 MB 的二进制"，也容易在换平台时留下错架构的旧文件。cache 目录天然可丢。

**2026-12-01 · 为什么记忆库仍固定在 `~/AgentsBook`**

程序可以随便放，数据不能。用户迁移设备、备份、用别的工具读，都依赖这个路径稳定。插件显式传 `--root`，不依赖 abook 从程序位置推导——程序现在在 cache 里，推导必然错。
