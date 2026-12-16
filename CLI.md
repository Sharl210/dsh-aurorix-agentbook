# abook 命令参考

aurorix_abook 是只读查询入口，不是通用命令执行器。argv 是字符串数组，每个命令、选项和值各占一项。库根由插件固定。只使用当前工具允许的查询；二进制支持某条命令，不代表模型可以执行。禁止通过文件、shell 或其他命令绕过限制。

## 查用法

- {"argv":["capability"],"group":"附件"}：按用途取一组，省略 group 看全图。
- {"argv":["commands"]}：当前二进制的顶层命令名，不是模型可调用清单。
- {"argv":["describe","memory"]}：单条后端契约，核对用法、参数、分页和 JSON 支持。
- {"argv":["drift"]}：核对能力地图与当前二进制的顶层命令差异，不验证子命令或授权。capability 和 drift 是插件提供的查询。

## 查普通记忆

- 按话题找 ID：aurorix_recall，例如 {"query":"项目命名","limit":4}。
- 按 ID 取详情：aurorix_abook {"argv":["memory","read","--id","ID","--json"]}。全字段另加 "view":"raw"；长正文分段用 content_offset、content_limit（按码点，见 integrity）。这些是工具参数，不是 argv 选项。
- 状态与列表：aurorix_abook {"argv":["state"]} 或 {"argv":["memory","list","--plane","rules","--limit","8","--offset","0","--json"]}。按 next_offset 续页。
- 批读：aurorix_batch {"action":"read","plane":"rules","projection":"summary","limit":8,"offset":0}。

## 凭据专项查询

凭据独立于普通平面。确有需要时先告知用户正在查什么，随后用 aurorix_abook 专项查询，不等回复。搜索用 {"argv":["vault","search","--stdin","--json"],"stdin":"查询词"}，已知标识用 {"argv":["vault","get","标识","--json"]}。两者可能返回凭据正文，不能写入普通记忆、附件或报告。

## 后端变更术语（仅供辨认，不透传）

memory write 是新增；模型仅在当前真人用户明确要求「记住」「记下来」等时用 aurorix_remember 保存指定内容一次，不扩写。用户手动面板与 /remember 独立可用。

memory update、move-plane 分别对应编辑和移动。插件不调用旧后端的软删除或恢复接口。aurorix_batch 的 delete 永久删除记忆及其库内附件，不能恢复，不生成备份。删除前建议预演，但传目标和 apply:true 可直接执行。不保证整批原子性。

memory merge 的 --id 是保留条（--expect-revision），--into 是被并入的条（--expect-into-revision）。模型工具不透传 merge，也不能改用其他命令模拟。

## 整库 ZIP（仅命令行）

这两条命令**不进模型工具**：`aurorix_abook` 的只读白名单里没有 `export --zip` 和 `import`，传进去只会回「仅支持只读查询」。面板也没有对应按钮。要用就在终端里直接敲，或者由用户在自己机器的命令行上执行。

```sh
abook export --zip FILE [--root ROOT] [--json]
abook import --zip FILE --mode merge|replace [--root ROOT] [--json]
```

- `export --zip`：导出整库。没给 `--zip` 时 `export` 仍是原来那个按记录导出，两件事不要混。ZIP 路径必须在库根之外，已存在就报错不覆盖（退码 5）；库根是符号链接、不是目录、或是文件系统根目录时同样拒绝。
- `import --zip FILE --mode ...`：先校验再写入。`--mode` 必填，`merge` 与 `replace` 之外（含省略）按用法错误处理（退码 2）。
- `--root ROOT` 指目标库；不给就按后端自己的解析顺序走。`--json` 输出回执：`format`、`action`、`root`、`zip`、`files`、`bytes`、`checksum`（固定 `sha256`）；导入另有 `mode`、`verified`、`changed`、`added_records`、`deduplicated_records`、`backup`（没有备份时为 `null`）。
- 退出码沿用后端约定：`0` 成功，`2` 用法错，`3` 找不到（ZIP 不存在），`5` 完整性/校验失败（含清单对不上、库结构非法、merge 冲突），`6` IO。

### 包里到底有什么

六个普通平面、软删记录（墓碑）、附件、保险箱、库内迁移资料，以及一份内部 SHA-256 清单。不含本机二进制（`abook`/`abook.exe`）、`.git`、`.abook-manifest.json`、可重建的 `.index`，也不含进行中的事务。导出前后源库逐字节不变。

### 清单校验不等于来源可信

清单能抓出四类问题：文件被改过、清单里有而包里缺、包里多出清单没有的条目、同一路径出现两次。路径穿越（`../`）和符号链接在写入前就被拒。但这些只说明**这份 ZIP 与它自己的清单自洽**，不说明它是谁生成、有没有被人重新打包过。ZIP 不加密，只导入自己信的来源。

### 保险箱按原样存

保险箱条目以库内原存储形式进 ZIP：文件照抄，不解密、不重打包。文件名是 `sha256(标识+salt)` 的前 16 位十六进制，正文与「标识|用途」头都在密文里。

**别把这理解成"保险箱被加密保护了"。** 解密所需的种子就在条目自己的第一行，属于原存储格式的一部分；拿到 ZIP 的人用 abook 就能读出凭据正文。也就是说：ZIP 不泄露明文，但**等于把整把钥匙一起交出去**。加上其余部分（普通记忆、附件、地图、名册）本来就是明文，ZIP 必须按秘密保管，只导入自己信的来源。

### merge 的去重口径

两边的记录内容、语义元数据与附件一致才去重；同名不代表重复。不同 ID 的同标题记录只要正文或附件不同，就分别保留。同一个 ID 对应不同内容是冲突：导入在写入前停下，原库不动。两边独有的记录、附件和保险箱条目保留。导入空目录时写入归档内的记录，`deduplicated_records` 为 0。

两边的 ID 不同时，保留现有记录；源 ID 通过别名查到归并后的记录。

同一个 ZIP 重复导入不会产生第二次改动：第二次 `changed` 为 `false`、`backup` 为 `null`，库逐字节不变。

### replace 与备份

`replace` 用归档整体替换库数据：目标独有的记录、附件、保险箱条目全部不再存在；本机二进制和 `.abook-manifest.json` 这类本地文件会被保留，`.index` 之类可重建目录不会被带进目标。

成功写入已有库时，原库保存在库根旁的 `.abook-import-stage-*/previous-library`，回执的 `backup` 字段会给出完整路径。切换失败会尝试把原库移回；若报错给出了原库位置，先回读库和备份确认状态，不要直接重试。目标原来不存在时没有备份（`backup` 为 `null`）。

这份备份不会自动清理，需要空间时自己删。

### 操作建议

1. 先 `export --zip` 到库外的目录，确认退码 0 和回执里的 `files`、`bytes`。
2. 搬机器就 `import --mode replace` 到新库；合并两台机器的库就 `--mode merge`，冲突停下时先看清是哪条 ID 内容不同。
3. 导入后在目标库上跑一次 `state` 和 `doctor`，再随机读几条原文核对。
4. 确认无误后再删备份目录。

# 记忆整理与维护

## 触发与范围

按当前用户的实际意思选择动作和范围，不按固定话术理解。只要求检查就只读；不要把整理理解成新增或删除，不默认全库。范围清楚时不用再问。

## 读清目标

aurorix_batch 只处理六个普通平面。read 指定完整 ids 或单个 plane，例如 {"action":"read","plane":"long_term","limit":8}。按层默认 active；按 ID 默认不限状态。旧版遗留的软删条目仅可查阅。projection 可选 ids、summary（默认）或 content。每页默认 8 条，最多 20 条；offset 从 0 起。

核对完整 ID、平面、状态、revision 和原文。摘要或 truncated 字段不足以判断时，用 aurorix_abook 的 ["memory","read","--id","ID","--json"] 读详情。检查适用条件、时间、例外、附件和引用；同名不代表相同，分歧无法判定就保留并说明。凭据走独立入口，查询前先告知用户，不把凭据写进普通记忆。

## 单页执行与可选预演

1. 用完整 ids 或单个 plane 选目标。update 用 set 统一改字段，或用 changes 逐条给 id、已读 revision 和 set（不再传 ids）。set 只含要替换的 title、content、read_when；content 是完整新正文。move 要给 to_plane。
2. 删除前建议先预演：同样的动作和目标不传 apply，只查看本页 ID、修订号和拟执行的变更。目标正确就执行，不等用户再确认。预演不是门槛：直接用 {"action":"delete","ids":["ID"],"apply":true} 也能永久删除记录和专属库内附件，无法恢复，不生成备份，附件原文件不动。
3. 如要执行预演时的那一页，只传同一 action、apply:true 和预演返回的 plan；它只引用这页数据，同一会话中 10 分钟内可用一次。同时给了目标就按目标执行，plan 只记进 ignored_fields。直接执行的例子： {"action":"update","apply":true,"changes":[{"id":"ID","revision":3,"set":{"title":"新标题"}}]}。无关参数会忽略，ignored_fields 只列字段名，不需要因此重试。按执行回执的 next_offset 续页，可能仍为 0；null 时停止。

## 验收与部分失败

逐条检查修订号并回读，非原子操作，可能部分成功，不自动回滚。逐项核对 applied、unchanged 和失败原因；遇到冲突、unknown 或 not_attempted，先按 ID 查实际状态，不自动重放整页。回复说明实际范围、各层变化、未处理项及原因，不另写整理记录。

模型工具不透传合并命令，不能用更新加删除冒充合并。仅就后端 memory merge 的参数含义而言，--id 是保留条，--into 是被并入的条。不得改文件、用 shell 或其他命令绕过工具边界。
