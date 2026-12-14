// aurorix_curate 与手册 maintenance 章共用；取回规范本身不授权修改。
export const CURATION_MANUAL = `# 记忆整理与维护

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

模型工具不透传合并命令，不能用更新加删除冒充合并。仅就后端 memory merge 的参数含义而言，--id 是保留条，--into 是被并入的条。不得改文件、用 shell 或其他命令绕过工具边界。`
