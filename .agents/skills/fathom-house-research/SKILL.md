---
name: fathom-house-research
description: >-
  Researches Shenzhen second-hand housing communities and imports verified
  transaction references into the local Fathom app (http://127.0.0.1:13023).
  Use when the user asks to look up or compare Shenzhen communities (e.g.
  龙华金茂府, 水榭春天, 侨香村), pull listings or public deals, check
  Xiaohongshu owner/buyer reviews and actual transaction prices, or add deal
  references into Fathom.
---

# Fathom 深圳房产小区调研

将自然语言看房调研与本机 Fathom（房源库 / 地图找房 / 成交参考）打通的标准四步流程。仅在本机 `127.0.0.1:13023` 操作，不创建定时任务，不修改代码。

## 流程

### 1. 拉取公开基础盘（挂牌 / 成交 / 坐标）

先运行脚本，自动确保本机 Fathom 服务在线，并定向拉取房天下深圳站该小区的公开挂牌、公开成交记录与 BD09 坐标：

```powershell
node E:\Code\fathom\.agents\skills\fathom-house-research\scripts\fetch-community.mjs "<小区名>"
```

- 仅做连通性检查可加 `--check`；不自动拉起服务可加 `--no-start`。
- 脚本会输出 JSON 摘要（在售挂牌数、挂牌均价、总价区间、主力户型、新增/跳过成交数、已有参考总数与 Fathom 查看链接）。
- 如果用户要求对比多个周边小区，逐个运行（脚本通过 Fathom 服务端限速，同源 ≥3s）。

### 2. 小红书深度调研（成交价与业主/买家口碑）

当用户需要「小红书成交价」「真实成交反馈」「优缺点/避雷」时：

1. 先按 Orca 的 `agent-browser` 技能新开标签访问小红书官网，仅操作本次新开的标签。
2. 分别搜索 `<小区名> 成交`、`<小区名> 避雷` 或 `<小区名> 测评`，优先看近半年带户型/面积/楼层/日期的真实帖子与评论区共识。
3. 遇到登录失效、扫码提示或验证码时，**立即停止该站点操作**并告知用户需要在浏览器中完成的步骤；严禁读取/保存凭据，严禁发帖、点赞、关注或私信。
4. 记录可核验的成交样本（原帖 URL 去除查询参数、准确成交总价、面积、户型/楼层、成交日期或年月、简短原文摘录），以及业主与看房客反复提到的优点和硬伤（噪音、物业、学校、车位、得房率、电梯等）。

### 3. 审核并入库小红书成交参考

需要写入参考库时，先阅读 [review-rules.md](./references/review-rules.md) 确认字段规则与非成交排除项，然后将整理好的数组写成 `%TEMP%` 下的独立 UTF-8 JSON 文件：

```powershell
# 先预检（只读）
node E:\Code\fathom\tools\market-import.mjs house "$env:TEMP\fathom-batch.json"
# 核对 accepted / skipped / flagged 无误后再落库
node E:\Code\fathom\tools\market-import.mjs house "$env:TEMP\fathom-batch.json" --apply
```

- 严禁绕过审核工具直接改 `.review/references.json`。
- 估算价、挂牌价、法拍、首付/税费混合价、疑似重复成交一律留在对话摘要里，不强行入库。没有明确符合条件的记录时允许零条。

### 4. 回传决策简报

直接用中文给出精炼结论：

- **挂牌 vs 成交**：在售套数、挂牌均价/总价区间、公开成交参考均价与近期样本、价差区间（区分「市场信息」与小红书帖子，均注明未经网签核验）。
- **口碑与风险**：按「核心优势 / 常见槽点与避雷 / 待核实事项」分点列出，附关键原帖链接。
- **Fathom 查看入口**：`http://127.0.0.1:13023/#house`（列表与小区概览）、`http://127.0.0.1:13023/#house/map`（地图气泡定位）、`http://127.0.0.1:13023/#house/references`（成交参考）。
