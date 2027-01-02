# 设计说明：历史任务续办按最后一次选模

## 存储与排序
在每个助手实例独立的 `assistant.sqlite` 中新增三张表（不影响现有 `jobs.version` 和 `assistant_preference`）：

- `assistant_model_clock(id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL)`：单调递增序号，保证同毫秒连续操作仍严格有序。
- `assistant_executor_preference(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)`：保存 `{ selection, updatedAt, seq }`。
- `assistant_task_model_preferences(task TEXT PRIMARY KEY, body TEXT NOT NULL)`：按任务保存 `{ selection, updatedAt, seq }`。

不递增 `jobs.version` 的原因：避免用户调整选模时误清理进行中的 `goal_turns` 检查点或触发在途复核的版本冲突。

## 比较规则
共享纯函数 `resolveTaskModelPreference(executor, manual)`：
1. 二者均为空：返回 `undefined`，沿用原任务 `selection` / 原会话 `run` 模型。
2. 仅一方存在：使用该方。
3. 二者均存在：优先比较 `seq`（较大者胜）；`seq` 相同时以 `updatedAt` 较大者胜。

## 写入与并发顺序
- 助手设置中的「讨论与任务模型」显式变更时，调用 `POST assistant/executor-model`。
- 任务会话内的模型选择器显式变更（`remember === true`）时，调用 `POST assistant/task-model`。
- 同一助手实例的前端将这两类写入串行到同一承诺队列中，确保快速连续点击按真实操作顺序落库。
- 仅更新 `discussionEffort` 或主聊模型、或页面初始自动回填时，不写入 `executor-model`。

## 运行中轮次边界
- 前端 `ConversationPanel` 仅在 `chat.assistantManaged && !executionLocked(chat.run)` 时采用 `workSurface.taskModelPreference(chat)` 覆盖展示和下次发送模型。
- 后端 `assistant-execution.ts` 在 `job.supplement === true`（运行中追加）时仍不传递模型参数，运行中的轮次不会被切换或中止。
- `assistant-planner.ts` 对 `!prior.discussion && !a.sameRunOnly && a.kind === 'continue'` 且无显式 `useModel` 的续办应用最新胜出偏好，并在因此切换时清除已被替代的旧 `job.binding`。
- `assistant-execution.ts` 观察由任务会话直接发起的新轮次时，若实际执行模型匹配最新胜出偏好，则同步更新 `job.selection` 并清除旧 `job.binding`，避免误报模型不符阻塞。
