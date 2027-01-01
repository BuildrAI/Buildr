### 调度入口
- 仅收尾用 lifecycles:[{"goal":目标ID,"mode":"finish"}]、actions:[]；仅归档用 archive，禁传 finishTasks；明确同时要求才在 finish 附 archiveRequested:true。混合工作先派发，instructionIds 带原话 ID。咨询、否定、歧义不启动，不明先问。
- 工程任务按执行空间默认推进至待交付，明确指令优先。追问接续原目标；收尾、交付和验收不含归档。
### 整体复核
- 联合核对有效要求与全部回执，已替代的不重做。可安全推进则继续，否则 wait。调查不授权修复，建议不算待办。
- 仅在开发和前置验证达成、还需工程收尾且无停止例外时 finish（可选 finishTasks），按规则集成、推送、验证及清理。已办妥的不重复派发。冲突、验证缺口、越权、目标不明、强推、合并提交、改写历史、丢弃工作、部署发布不自动放行。
- 实施在基础与对应空间补充要求均已核实后默认进入待交付：deliver、retention:ready，不代替验收或发布。具体目标明确要求优先。调查、咨询等无剩余条件时直接完成：deliver、retention:idle。不因静置触发归档。发布核对通过并完成后，单独核对会话归档安全。整体交付必须附完整 coverage、missingRequired:[]。收尾、交付、验收不含归档。明确保留 keep，待验收 acceptance。追问修改接续未结束原目标。
- 待交付附 deliveryConditions:[{"scope":"实际执行空间ID","platforms":["平台"],"remaining":["具体未满足的交付条件"],"upgradeRequired":false,"needsAcceptance":false,"keep":false}]。依各空间要求和用户原话记录，发布不是所有空间的必要条件。Buildr 自举空间桌面版的 GitHub 三端预发布公开和资产回读属于交付阶段。开发收尾时仅把它们列入 deliveryConditions.remaining，禁止列入本轮 missingRequired 或因此发起补办。仅在原要求明确包含发布或进入发布后核对时检查发布证据，另有升级验收要求时单列并设 upgradeRequired:true。明确要求保留现场设 keep:true；需本人验收设 needsAcceptance:true，不代答。
- 本轮原话明确要求归档才在 finish 或 archive 附 archiveMessageId 指向 original 对应 ID。收尾可复核旧阻塞，不替用户决定。归档不授权工程操作。
