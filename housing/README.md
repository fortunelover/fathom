# HouseRadar 看房雷达

> 立项 2026-11-07 · 自用看房决策中台 · 多源聚合 + AI 找房

## 定位

不重造爬虫轮子，重心在**聚合层价值**与 **AI 层体验**：把分散在贝壳/乐有家/安居客的房源
归一成一套库，把小红书的口碑变成小区摘要，让「找房—比价—踩盘—决策」一条线。

**红线**：仅自用 · 低频礼貌抓取 · 数据不外发不转售 · 不上代理池轰炸。

## AI 功能（一等公民，全走本机 router:4001 / Anthropic 协议）

| 功能 | 说明 | 状态 |
|---|---|---|
| 自然语言找房 | 「龙岗 300万内 两房 电梯房」→ 结构化筛选 → 秒出清单 | ✅ M1 `run.py nl` |
| 房源对比解读 | 选 2~3 套 → AI 对比表（价格/户型/通勤/硬伤） | M2 |
| 小红书口碑摘要 | 按小区聚合看房笔记 → 优缺点/避雷卡 | M3 |
| 每日 AI 简报 | 新上/降价/疑似成交 + AI 点评，推送门户 | M3 |
| 看房笔记 AI 录入 | 看完房口述 → 结构化评分卡（复用 AI日历录入管线经验） | M3 |

模型分工：`fast_model=glm-5.3-flash`（解析类）/ `main_model=glm-5.3`（摘要类）。

## 四源实测矩阵（2026-11-07 首探取证）

| 源 | 实测结果 | 墙 | 策略 | 状态 |
|---|---|---|---|---|
| 贝壳 sz.ke.com | 200 直出服务端 HTML，30条/页，`resblock_id` 硬锚点，在售 79,412 套 | 突发频控：连发≥3~4 发 → `hip.ke.com/captcha`，旗存续 | 40~90s 随机间隔 + 熔断冷却 3h + 小区页切片 | ✅ M1 在线 |
| 乐有家 shenzhen.leyoujia.com | **全套浏览器头（Sec-Fetch 系）即放行**；列表富字段：近期降价提示/地铁距离/满五唯一/小区 id | 裸 curl 403（头校验，非指纹） | 浏览器头已在 session 通用层 | ✅ M1 在线（11-08 通） |
| 房天下 sz.esf.fang.com | **JSON-LD 结构化白给**（seo-itemlist-schema），在售 166,209 套，零 HTML 解析 | 无明显墙 | JSON-LD 直读；无区字段，待小区实体归一补 | ✅ M1 在线（11-08 通） |
| Q房 shenzhen.qfang.com | 首页 200，但列表 JS 渲染（Vue），侧栏小区链接可当小区目录 | JS 渲染 | 待 Playwright | 排队 |
| 中原 sz.centanet.com | 203（4095B WAF 页） | WAF | M3 可选 | 排队 |
| 安居客 shenzhen.anjuke.com | 302 → 726B verify 页 | JS challenge | 可选源（与贝壳数据高度重叠，砍掉不减价值） | M3 |
| 小红书 | 未登录 301 跳转 | 登录态 + 请求签名 | 手动 cookie + **按小区低量**搜笔记（只做口碑） | M3 |

## 聚合层四件套（产品核心价值，爬虫只是燃料）

1. **跨源归一**：小区实体（贝壳 `resblock_id` 锚 + 名称别名表）
2. **调价流**：每日重访，`price_log` 记录每一次变价
3. **挂牌时长**：页面「X个月以前发布」+ 自身 `first_seen` 双信号
4. **下架=疑似成交**：`active=0` + 消失日期，反推市场流速

## 架构（插件形态，2026-11-08 爹拍板，参考 VaultAI 正典）

```
core/                  宿主核心——零源知识，不 import 任何具体插件
  registry.py          插件发现 + 能力声明核验（声明∩有处理器=可见）+ 功能面分发
  db.py                SQLite（listing / price_log / raw_html）
  session.py           PoliteSession（频控/熔断/cookie/原始页留档——插件自取用）
plugins/               源插件目录——域知识全在这侧，新源进场=新增一个文件，宿主零改动
  beike.py             ✅ list（sell 渠道）
ai.py                  router:4001 客户端 + nl2filter
run.py                 CLI：sources / parse-file / fetch / nl / export / status
data/house.db          库
data/raw/{source}/{date}/  原始 HTML 全留档（改版可对历史页回归重解析）
```

插件协议（`PluginBase`）：
- `CAPABILITIES`：**能力声明=通行证**，且**声明≠计划**——只声明已实现处理器的能力，
  注册表加载时核验「声明∩有处理器」，虚报自动降级不可见（`run.py sources` 可查）
- `CHANNELS`：sell / rent（贝壳 /zufang/ 租赁频道实测后再声明）
- `NEEDS`：http / playwright / cookie——乐有家 M2 进场声明 playwright；
  小红书 M3 进场**只声明 notes（口碑面）**，绝不出现在房源采集面

部署：先本机跑顺 → NAS Docker（绿联 DX4600，端口拟 8900，部署时核对占用）→ 每日定时采集走 NAS 计划任务。

## 数据模型（M1）

- `listing`：source + source_listing_id 唯一；户型/面积/朝向/装修/楼层/年代/总价/单价/关注数/发布时长文案
- `price_log`：listing_id + ts + 价格快照（变价才记）
- `raw_html`：原始页索引（M2 补，文件先落盘）

## 里程碑

- **M1 ✅（立项当日）**：贝壳采集器（离线解析缓存页已验证）+ SQLite + CSV 导出 + NL 找房
- **M2**：慢速实抓常态化（每日 watchlist 小区页轮询）+ 乐有家 Playwright + 看板页（**UI 走样稿闸，先看样后落码**）+ 调价流可视化
- **M3**：小红书口碑 + 每日 AI 简报 + 看房笔记录入 +（可选）安居客

## 风险与对策

- 贝壳验证码 → 熔断冷却 + 慢速；量不够时升级 Playwright 真浏览器指纹
- 家宽单 IP → 永远低频，宁可慢不可封（断的是全家网络）
- 站点改版 → 原始页全留档，解析器随时对历史页回归
