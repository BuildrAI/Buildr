# Buildr 对外发布材料

本目录维护 Buildr 准备对外发布的文章和其他公开材料。

项目文件是内容源。文章可以发布到墨问、微信公众号、Buildr Web 或其他平台；平台只记录为发布目标，不在平台目录中维护第二份内容。

## 当前材料

| 文档 | 类型 | 墨问 | 微信公众号 | Buildr Web |
|---|---|---|---|---|
| [Buildr：让 Agent 越做越多，越做越好](buildr-agent-more-and-better.md) | 产品文章 | [已发布](https://note.mowen.cn/detail/j6vflXphhowJiL7aTsknP) | 待发布 | 已提供 |
| [Buildr：Agent 的工作基础设施](buildr-agent-work-infrastructure.md) | 产品文章 | [已发布](https://note.mowen.cn/detail/BuWFSl_5H3CqrC4xnXe2f) | 待发布 | 已提供 |
| [我们需要的是一个团队，还是一个助手？](assistant-and-functional-bots.md) | 产品文章 | [已发布](https://note.mowen.cn/detail/ned19nz0j7pzd78lRgdZb) | 待发布 | 待提供 |
| [在 DSH 里打开 Buildr：一个不用学的新入口](buildr-dsh-plugin.md) | 产品文章 | 待发布 | 待发布 | 待提供 |

## 维护约定

- 先在本目录完成写作、审校和版本修改，再发布到外部平台。
- 同一篇文章可以对应多个发布目标，不按平台拆分目录。
- Buildr Web 的文章编辑直接维护本目录内同一份 Markdown 文件。保存和删除使用当前文件版本，遇到外部修改时先对照最新内容。
- 图片和附件放在 `assets/`，正文使用 `![说明](assets/文件名)` 或 `[附件说明](assets/文件名)` 引用。编辑器可查看既有资源、上传并插入引用；上传成功后仍需保存正文。
- 上传使用唯一名称，保留已有同名文件；删除文章不自动删除可能被其他文章共用的资源。
- `status` 表示文章源的状态，`targets` 表示各平台的发布状态。
- 已发布文章保留原始平台链接；后续修改应在项目文件中完成，再决定是否同步更新平台内容。
- 本目录暂不承载产品规范、当前实现事实或内部研发过程文档。
