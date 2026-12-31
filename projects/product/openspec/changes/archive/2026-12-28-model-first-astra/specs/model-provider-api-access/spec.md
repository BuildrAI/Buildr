## ADDED Requirements
### Requirement: Astra 6.3 视觉能力
ChatGPT API SHALL 识别 GPT-6.3-Astra 的图片输入能力。

#### Scenario: 旧账号加载
- **WHEN** 旧目录将 gpt-6.3-astra 或其日期快照标为未知能力
- **THEN** 恢复图片能力并保留账号身份和用户偏好，不推断其他未知型号
