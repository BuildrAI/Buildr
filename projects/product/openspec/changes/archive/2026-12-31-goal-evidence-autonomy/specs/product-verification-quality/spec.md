## ADDED Requirements
### Requirement: 普通验证临时输出回收
普通验证 CLI MUST 在消费成功结论后回收本轮自有临时证据，不回收显式输出或失败诊断。
#### Scenario: 成功消费
- **WHEN** 默认普通验证成功并完成输出
- **THEN** 校验本轮目录并回收，回收失败单独提示，不改写验证结论
