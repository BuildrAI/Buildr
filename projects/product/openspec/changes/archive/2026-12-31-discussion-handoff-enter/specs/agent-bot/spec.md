## ADDED Requirements

### Requirement: 讨论交办弹窗交互
「交给助手执行」弹窗 SHALL 在应用窗口水平和垂直居中。输入框普通 Enter 与确认按钮使用相同的提交条件及交办流程。

#### Scenario: 键盘交办
- **WHEN** 要求非空且未在提交，用户在输入框按 Enter
- **THEN** 按确认按钮的流程交办一次

#### Scenario: 编辑与选词
- **WHEN** 用户按 Shift+Enter 或在中文输入法中按回车选词
- **THEN** 分别保留换行或选词行为，不交办

#### Scenario: 尚不可提交
- **WHEN** 内容为空白或正在提交
- **THEN** 回车不能发起交办
