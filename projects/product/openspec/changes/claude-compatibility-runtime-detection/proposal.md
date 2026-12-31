## Why

Claude Code 可以通过规则桥读取工作空间规则，并通过兼容链接使用标准技能。自举把这种配置识别成第二套受管投射，导致 Doctor 尝试检查 Claude Code 原生技能目录并报错。

## What Changes

- 当受管标准技能与 Claude Code 的同工作空间兼容链接共存时，规则桥单独不触发 Claude Code 投射检查。
- Claude Code 原生受管技能、投射回执、显式适配器选择和独立规则桥保留原有行为。

## Impact

- `workspace-first-runtime-projection` 的适配器自动识别。
