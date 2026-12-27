## 决策
复用助手配置域现有 SQLite 文件，按时间索引事件，写入时淘汰七天前记录，替代依赖宿主进程寿命的累计值。查询不变更现存库；旧库无表即无样本，不回填。单条诊断失败仅告警，不重放模型请求。仅保留角色、时间、数字和枚举原因；不保存提示词、目录和账号。窗口准备和模型成功返回独立计数，窗口收缩不证明信息无损，传输复用字节不等于上游命中。

## 查询与兼容
GET /api/v1/development-workbench/assistant/diagnostics 保留 answer、decision、check。range=1h、today、7d（默认），分别从一小时前、本机当地午夜、168 小时前到查询时刻。calls 只计成功生成，input、output、cached 是已报告的 Token 数，缺失见 inputMissing、outputMissing、cacheMissing；hitRate=cached/reportedInput，分母仅含可核实缓存值的调用，无分母返回 null。费用缺少定价不换算。anchors、deltas、compactions、resets 和 reasons 区分初始、身份变化、回退、预算、回填、增量、停机和传输窗口失效。旧复核响应兼容；新复核明确列出缺口时沿用阻塞流程。
