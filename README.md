# 记忆库 · dsh-go 原生插件

一个插件同时做两件事：**让你在界面上看得见、点得到**，**让 AI 在每一轮自己带着记忆**。
后端只有 `abook`，两边的读写落在同一个库，不会出现「界面写进去的记录，提示词快照看不见」。

> 这个插件已经合并了以前的 `@local/aurorix-native`（「Aurorix 原生记忆」）。两者的能力在这里合一，旧插件可以卸载。

## 你能看到、能用到的

| 位置 | 是什么 |
|---|---|
| 输入框上方状态条 | `记忆 560 条 · 7 个平面`，每 60 秒刷新，点开就是面板 |
| 输入框上方胶囊「查记忆」 | 拿输入框里正在打的词去检索，命中结果插回输入框（不会自动发送） |
| 助手消息长按菜单「记进记忆」 | 把这条回复存成 explicit 要点，标题取首行 |
| 面板「记忆库」 | 七个平面的条数、关键词召回、详情页、写入表单、凭据保险箱 |
| 工具 `aurorix_recall` | AI 自己按话题检索记忆 |
| 工具 `aurorix_remember` | AI 自己写入记忆 |
| 命令 `/memory` `/remember` `/recall` | 手动查状态、存一句话、检索 |
| 工具 `aurorix_abook` | 跑 abook 的全部子命令；`["capability"]` 取按用途分组的能力地图 |

## 每轮自动带上的东西

插件会往提示词里注入两段：

1. **协议段落**——告诉模型读用 `aurorix_recall`、写用 `aurorix_remember`，以及什么该写进哪个平面。
2. **分层快照**——把库压成一段能放进上下文的文本：
   - 常驻层（soul / profile / explicit）永久全量；
   - 其余按「平面基准 + 使用加成 − 时间衰减」排序，按名次分成三档：全量正文 / 摘要 / 仅标题；
   - 注入条数固定，所以库再大也不会撑爆上下文。没进快照的原文都还在，用检索取回。

`rules` 有保底档：即使排名靠后也会给摘要，不会只剩标题。

当前库（约 560 条）的快照约 60 KB，默认上限 96 KB，不会被截断。

## 后端二进制

`abook` 随包一起发：`vendor/` 下按平台架构各一份（共 15 个），插件运行时按 `process.platform`/`process.arch` 挑对应那份，复制到 `<DSH_HOME>/cache/dsh-aurorix-agentbook/bin/` 并加执行位。

- **不联网**：取二进制不走任何外部服务，不会因为网络或镜像限流失败。
- **不碰系统**：不装系统目录、不写 PATH 变量、不写 shell 配置、不在系统里留软链。系统 PATH 里本来就没有 `abook`，这是有意的。
- **要在命令行用**：走插件的 shell 工具（`aurorix_sh`），它只对那一条子进程前置 PATH。
- **版本对齐**：插件与二进制同仓库、同版本发布。升级就是升级插件，不存在单独升二进制这条路。

包因此有 17 MB 左右。这是刻意的取舍：一次下载换掉运行时的所有网络失败。

## 怎么工作

- 后端是 `abook` 子进程，不是读文件、不是猜格式。命令走 argv，正文走 stdin，避开引号与换行。
- 界面层和宿主层共用同一个 backend 实例。
- 查库、写库、解密单条凭据都放在延后结果里（最多 20 秒），不占点按的 3 秒窗口。
- 写入后立刻回读条数并清空草稿，避免重复提交同一条。
- 宿主没有 `systemPrompt` / `tools` / `commands` 时，对应那块就不装，界面照常工作。

## 让模型用得出全部能力

`abook` 有 85 个命令，光把名单摆出去，模型看到 `promote`、`txn`、`staging` 并不知道各管什么，
就会去猜名字——`attach sync` 这种写法看着合理，其实子命令只有 `list/add/get/rm/path/check`。

所以插件内置了一张**能力地图**，按「你想干什么」分组，每条一句人话加关键参数位，
注入给模型的协议段落里写清三层现取：

| 入口 | 拿到什么 |
|---|---|
| `aurorix_abook({argv:["capability"]})` | 按用途分组的能力地图；带 `group` 只看一组 |
| `aurorix_abook({argv:["describe",命令]})` | 单条契约：用法、参数面、是否分页、是否支持 JSON |
| `aurorix_abook({argv:["commands"]})` | 当前二进制支持的全部命令名 |
| `aurorix_abook({argv:["drift"]})` | 地图与二进制对账：谁多了、谁少了 |

`drift` 是给升级用的：换后端版本后跑一次，地图里写了但二进制没有的命令、以及二进制新增
却没写进地图的命令，都会列出来。测过与 1.8.243 零漂移。

## 配置

改 `cordis.patch.yml`，重启宿主后生效。常用几项：

| 字段 | 默认 | 作用 |
|---|---|---|
| `abookPath` | `/root/AgentsBook/abook` | 可执行文件；留空自动找 |
| `root` | `/root/AgentsBook` | 库根；留空不传 `--root` |
| `injectSection` | `true` | 是否注入协议段落 |
| `injectSnapshot` | `true` | 是否注入分层快照 |
| `fullCount` / `briefCount` | 6 / 12 | 衰减层里全量与摘要各多少条 |
| `briefChars` | 110 | 摘要每条取多少字（rules 固定 70） |
| `indexCount` | 120 | 每个平面最多列多少条标题 |
| `maxContextBytes` | 96000 | 快照上限；库变大要调大，否则索引尾部被切 |
| `refreshMs` | 15000 | 快照最小刷新间隔 |
| `toolEnabled` / `commandEnabled` | `true` | 是否注册工具 / 命令 |

## 已知行为

- **第一次点胶囊会提示"点按 3 秒后才返回，已忽略"**：App 首次读输入框要问一次授权，等待时间算在 3 秒窗口里。允许之后再点一次就正常。
- **连续操作时偶尔提示"提示太频繁"**：App 对 toast 有每插件 2 秒一条的限制。写入成功的回执已改到面板的状态行里，不占 toast 配额。
- `lib/` 改了要在 App 的「引擎」页重启引擎才生效。

## 安装

从 npm 装：

```sh
dsh plugin --profile web add dsh-aurorix-agentbook
```

开发时想挂本地目录，把 `dsh-aurorix-agentbook` 换成该目录的绝对路径即可。

自查：

```sh
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load
node --test test/*.test.js
```

测试会真的读写记忆库：每条临时记录自己写入、自己删除，跑完不留东西。

## 文件

| 文件 | 管什么 |
|---|---|
| `package.json` | `dshGo` 清单：四个界面插槽与中英文案 |
| `cordis.patch.yml` | 17 项配置与默认值 |
| `lib/index.js` | 界面层：面板、状态条、胶囊、消息菜单 |
| `lib/host.js` | 宿主层：提示词注入、工具、斜杠命令 |
| `lib/snapshot.js` | 分层快照与热度衰减 |
| `lib/abook.js` | 找二进制、跑命令、解析 JSON |
| `lib/view.js` | 面板视图与数据模型 |
| `lib/words.js` | 中英文案与平面名 |
| `test/memory.test.js` | 界面层端到端（20 项） |
| `test/host.test.js` | 宿主层端到端（22 项） |

## 不做什么

- 不自动整理、不自动晋升、不删除已有记录。删除是维护动作，插件不暴露。
- 没有点按时不产生写入。
