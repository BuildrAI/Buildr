---
name: buildr-release
description: 准备、检查、发布或恢复 Buildr。默认同时制包并预发布 macOS 双架构和 Windows x64 桌面应用到 GitHub Releases；仅明确指定时发布 npm CLI、Harness、DSH 插件或联合包。
---

# Buildr 发布

本技能只用于 Buildr 自举工作空间，不随 npm 包分发。先读唯一发布流程正文 `projects/product/knowledge/docs/flows/open-source-release.md`。人决定发布目标、验证范围及公开授权；智能体按现场事实推进。

## 默认：桌面应用

“发布 Buildr”、候选版、RC 默认只走桌面三包联合预发布。从开发集成分支 dev 冻结同一干净提交运行 `npm run package:desktop`，按发布流程签名，使用仓库源脚本 `skills/buildr-release/scripts/desktop-release.ts --arch=all` 检查、获准后发布并回读。验包通过后按正文签署 attest，走固定提交的发布 PR 纳入 main，复核源码一致后才能用已合入的 PR 编号发布。main 对应最近公开版本，标签锁定原制包提交；不得跟随移动的 dev 或覆盖独立准入记录。一次创建一条 GitHub Pre-release，包含 Apple 芯片与 Intel 的 DMG 和 Windows x64 Setup 及各自的更新文件。准备不公开，公开需明确授权三份原包。

不要省略 --arch=all；旧模式仅用于明确选择对应 macOS 范围或历史回读。任一原包缺失、签名无效或来源冲突停止整组，不降级为单版、npm 或插件。结果未知先查标签、草稿和资产，不重发。桌面三端完整回读并校验 11 个资产后，脚本保留原始凭据并写入本仓通用交付记录，供工作助手核查待交付目标。历史版本仅按授权用 readback 补证，不手写记录。再按授权验收本机正式版应用内升级，保留备份，最后清理。

## 仅明确要求 npm 时使用以下流程

- **检查**：只读核对具体版本、来源、原包和运行，不写入。
- **准备、验包、不公开**：验收并保全候选，不采用主线、不公开；明确只到验包时用 `prepare --stop-after candidate`。
- **发布 RC 或新候选版**：默认目标是公开发布 RC，不把内部候选准备报成完成。新的公开写入必须有准确目标、版本、内容及授权，并满足平台审批与原包分发证据。
- **恢复**：核对现存选择与已发生效果，沿用范围未变的授权，只补缺失阶段。上传结果未知只回读，不重发、不重制包。

显式 CLI 目标是 **Buildr Development**（`@buildr-ai/buildr`，目标 `buildr`），主包包含所需 Harness，不等于独立发布 Harness。仅在明确指定时处理 DSH 插件或联合发布；独立 Harness 与其 DSH 插件必须显式选择专属目标，不沿用旧插件选择。分发许可和支持平台以准确原包证据为准，不以替身、源码声明或另一平台结果代替。

## 独立 Harness 与 DSH 插件首发及更新

独立目标为 `harness`（`@buildr-ai/buildr-harness`）、`dsh-buildr-harness`（`@buildr-ai/dsh-buildr-harness`）和 `dsh-buildr`（`@buildr-ai/dsh-buildr`）。从规范检出的仓库根以项目 Node 运行 `node skills/buildr-release/scripts/harness-release.ts --help` 或统一编排入口 `node skills/buildr-release/scripts/harness-release-runner.ts --help`（支持 `preflight|prepare|handoff|admit|preserve|publish|readback|cleanup`），按[独立目标流程](../../projects/product/knowledge/docs/flows/open-source-release.md#独立-harness-与-dsh-插件)准备/读取原包、验包、交接和受保护公开。Harness 与 `dsh-buildr-harness` 联合桌面验收使用 `projects/product/services/buildr-harness-dsh-plugin/tools/verify-desktop-pair.ts`。未提交实现的本机 `--rehearsal` 永不进入公开。各个独立目标分别验收和记录，不要求 Development 跟发。`publish-harness.yml` 已拆开受保护上传（`publish`，`npm-production`）与无审批回读收口（`finalize`）；`readback` 不发起 npm 上传且不需要二次 `npm-production` 审批。

## npm 执行顺序

1. **只读发布前预检与固定候选**：创建工作树前可运行 `node skills/buildr-release/scripts/release-preflight.ts --targets ...` 只读核对版本、变更日志、平台支持与第三方许可闭环。再以冻结检出为准，核对包、版本、分支、提交、比较基线和准确对端；不跟随移动中的 `dev`，也不消费外部活跃检出的验证规则。冻结后源码变化须重新核对身份和证明，不能覆盖原证据。
2. **本机检查、制包、验包**：新主包用 `buildr.local-package/v1`。采用同轮仍适用的源码证明，独立失败收齐后再修复；补失败、未执行或实际失效项。不在验证中改源码。只制一份原包，做通用及本机系统验收；本机验包用实际 Node `24.15.0`。插件或联合候选由插件入口在本机准备准确 SDK 并验收。缓存不能代替检查。
3. **保全而不重建**：新主包由 GitHub 校验保全同一原包和证明，不在远端重建或补跑重型验包。另一系统为可选独立冒烟，未执行如实记 `not-verified`。正式消费预演或保全失败只修对应环节；保留原包和已有效证据。
4. **获准公开后核对收尾**：公开同一已验原包，回读官方包、对应 GitHub 发布和逐包结果。检查失败只补检查，汇总失败只补汇总，登记或清理失败不撤销已确认公开事实。保留过程报告，不为补齐报告重跑；本机开发应用激活是另一项工作。

## 入口与按需参考

从已核对的产品检出 `projects/product/services/buildr/` 执行：

```sh
tools/development/run-development-node ../../../../skills/buildr-release/scripts/release-orchestration-runner.ts --help
```

按目标选 `prepare`、`inspect`、`publish --authorized` 或 `resume`；正常准备/接续使用 `--wait` 观察同一运行，不手写轮询，不从投射副本执行发布脚本。取消本机等待不等于取消远端运行；结果未知先回读。

- [既有候选接续与故障恢复](references/candidate-recovery.md)：排队、未知上传、联合发布接续，及只适用于旧远端制包模型的下载补验。新候选不走旧路径。
- [发布专项操作与证据](references/release-operations.md)：原包分发证据、消费预演、撤回、可选对端冒烟、环境审批、报告和验包收尾。
