# Fathom 二手房成交参考入库审核规则

本文件供 `fathom-house-research` 技能在写入小红书调研样本时对照。完整权威校验以 `E:\Code\fathom\lib\market-review.mjs` 为准。

## 审核入库命令

将逐条核对过的 JSON 数组保存为 `%TEMP%` 下独有的 UTF-8 文件（每批 1 至 50 条）：

```powershell
# 预检（只读，不修改 references.json）
node E:\Code\fathom\tools\market-import.mjs house "$env:TEMP\fathom-batch.json"

# 核对 accepted / skipped / flagged 后正式入库
node E:\Code\fathom\tools\market-import.mjs house "$env:TEMP\fathom-batch.json" --apply
```

## 必填与可选字段

| 字段 | 规则 |
| --- | --- |
| `group` | 固定 `"house"` |
| `kind` | 固定 `"reported-sale"` |
| `name` | 与库中同小区同一期名称一致，保留期数（如 `水榭春天花园（五期）`、`龙华金茂府`） |
| `city` | `"深圳"`，城市不确定留空 |
| `spec` | 户型、楼层、朝向（如 `4室2厅 · 中楼层(共44层) · 南向`） |
| `price` | 数值，成交总价，单位**万元** |
| `area` | 数值，单位**㎡** |
| `dateBasis` | `"exact"`（有明确成交日 YYYY-MM-DD）/ `"period"`（仅年月）/ `"unknown"`（未知） |
| `date` | 仅 `exact` 时填写 `YYYY-MM-DD`；不得用发帖日或采集日代替 |
| `source` | 准确标注来源性质，如 `"小红书 · 帖主汇总"`、`"小红书 · 买家自述"` |
| `url` | `https://www.xiaohongshu.com/explore/<笔记ID>`，去除 `?xsec_token=...` 等查询串 |
| `quote` | 简短原文摘录：必须包含唯一成交总价与单位（如 `成交1450万`）、唯一面积与单位（如 `185平米`），以及 `exact` 时的完整成交日 |
| `note` | 注明原帖标题/图号/行号、未经网签核验；`extraUrls` + `note` + 调研月份总计 ≤300 字 |
| `extraUrls` | 可选，至多 3 个交叉核验的公开链接（如房天下、中原成交页） |
| `verified` | 逐条核对原帖正文/截图与数字单位后才填 `true` |

## 严禁入库的内容

- 明确属于**挂牌价、报价、要价、参考价、估值、首付、定金、单价/均价**的数字
- **法拍、司法拍卖、债权抵债、出租/租金**
- **带约词/范围估算**（约 1500 万、1400 多万、1400–1450 万）
- `quote` 中出现 `单价`、`均价`、`报价`、`挂牌` 等冲突词（审核器会自动拦截并列入 `flagged`）
- 任何联系人、电话、微信号、门牌号、二维码、Cookie 或 URL 签名参数
