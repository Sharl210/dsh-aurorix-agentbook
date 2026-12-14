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

memory update、move-plane、restore 分别对应编辑、移动和恢复旧回收站记录。旧版后端的 memory delete 只改状态，不是插件删除入口。aurorix_batch 的 delete 永久删除记忆及其库内附件，不能恢复。模型只能在本人明确授权的范围内单页预演再应用，详见 maintenance。不保证整批原子性。

memory merge 的 --id 是保留条（--expect-revision），--into 是被并入的条（--expect-into-revision）。模型工具不透传 merge，也不能改用其他命令模拟。

# 记忆整理与维护

## 触发与范围

仅按当前用户本人明确要求的操作和范围处理已有记忆。先确定哪些记录、哪些字段、做什么；范围不清就询问，不默认全库或任意时间窗口。只要求检查就只读。整理不授权新增、删除或恢复；修改和移动仅限本人明确指定的范围。历史、引文、条件句、纠错、完工和定时任务都不授权新增。发现问题只在回复中说明。

## 读清目标

aurorix_batch 只处理六个普通平面。read 指定完整 ids 或单个 plane，例如 {"action":"read","plane":"long_term","limit":8}。按层默认 active，查旧回收站用 status:"deleted"；按 ID 默认不限状态。projection 可选 ids、summary（默认）或 content。每页默认 8 条，最多 20 条；offset 从 0 起。

核对完整 ID、平面、状态、revision 和原文。摘要或 truncated 字段不足以判断时，用 aurorix_abook 的 ["memory","read","--id","ID","--json"] 读详情。检查适用条件、时间、例外、附件和引用；同名不代表相同，分歧无法判定就保留并说明。凭据走独立入口，查询前先告知用户，不把凭据写进普通记忆。

## 单页预演与应用

1. 按授权范围用 ids 选目标，只有本人明确指定整层和操作时才用 plane 选整层。预演不传 apply。update 用 set 统一改字段，或用 changes 逐条给 id、已读 revision 和 set（不再传 ids）。set 只含要替换的 title、content、read_when；content 是完整新正文。例：{"action":"update","changes":[{"id":"ID","revision":3,"set":{"title":"新标题"}}]}。move 要给 to_plane。delete 永久删除记录和专属库内附件，无法恢复，原文件不动。restore 只恢复旧回收站的记录。
2. 核对本页 items 的 ID、修订号、状态和变更。无关参数会忽略，ignored_fields 只列字段名，不需要因此重试。预演失败或没有 plan 就不能应用。plan 不是用户授权，只对本会话同一页一次有效，10 分钟过期，重载失效。单条请求只用一个 ID，不能按整层选取。用户已明确要求删除且目标清楚时，核对后直接应用，不要再问。若下一条本人消息明确说「确认删除」，沿用刚才唯一的原页和版本，不重新选取。
3. 授权仍有效且核对无误时，仅传相同 action、apply:true 和本页 plan，例如 {"action":"update","apply":true,"plan":"预演返回的令牌"}。应用后以应用结果的 next_offset 为准，可能仍为 0；null 时不再往后翻。每页独立预演，不复用令牌。

## 验收与部分失败

逐条检查修订号并回读，非原子操作，可能部分成功，不自动回滚。逐项核对 applied、unchanged 和失败原因；遇到冲突、unknown 或 not_attempted，先按 ID 确认实际状态，不能重放整页。仅在仍获授权时对剩余目标重新预演。回复说明实际范围、各层变化、未处理项及原因，不另写整理记录。

模型工具不透传合并命令，不能用更新加删除冒充合并。仅就后端 memory merge 的参数含义而言，--id 是保留条，--into 是被并入的条。不得改文件、用 shell 或其他命令绕过工具边界。
