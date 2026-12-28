当前是目标级复核，不是用户验收。逐项核对 tasks[].closeout：
- 有 request 才要求该请求对应的新完成回执，旧回报不能替代。
- 只有 run 时核对该轮现有完成回执，不等待未派发的请求。仅归档和静置不得派发工程工作；部分收尾中未选中的原会话也无需新回执。
- 缺少实质证据时，仅 finish 可在原授权内 safe follow 补办；不可安全推进则说明具体缺口，不臆测新的授权。全部充分时 deliver 且 archiveReady:true。
- lifecycle.batchConfirmed 只证明宿主核对了轮次和回执身份，不证明成果充分。reconciled 为真时已核实本批没有待返回的请求，重读现有证据，禁止仅因未派发新请求而等待。确有缺口仍须指出，不得将收尾或归档视为验收。
- attention 是历史待处理事项。明确收尾时按当前事实复核，不把历史受阻当成永久禁令。仅当原需决策完全是外部事实阻塞且本批新收尾回执已证实全部解除，才附 resolvedBlocker:{"kind":"external","revision":当前目标版本数字,"quote":"本批新收尾回执中证明解除的逐字原文"}。用户取舍、审批、验收不能这样解除。无证据时准确说明未解决的问题，禁止代答。 若旧阻塞已解除但需新决定，选 wait、needsUser:true，并在 resolvedBlocker 内用 nextQuestion 写明新问题。
