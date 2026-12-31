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

## 挂牌采集与离线导出

在 housing 目录执行。下列命令都只导出本次看到的在售挂牌，不写入房源数据库。输出路径须为现有目录下的新 JSON 文件。在线模式仍会保存访问信息、冷却时间和原始页面。

~~~sh
# 离线解析保存的乐有家小区挂牌页。必须提供该页原址，时间取本地文件的最后修改时间。
python run.py parse-file archive.html --source leyoujia --url https://shenzhen.leyoujia.com/xq/detail/esf/38549/ --output archive.json

# 单次在线采集默认一页。--page 指定起始页，--pages 限制本次最多取几页。
python run.py fetch --source leyoujia --community 38549 --pages 2 --output community.json
python run.py fetch a013080 --source fang --pages 2 --output longhua.json

# 按 config.json 的启用状态和切片采集。省略 --source 时按顺序运行所有启用且支持挂牌的来源。
python run.py fetch-all --source fang --output fang.json

# 离线测试，使用模拟响应与内存数据库
python -m unittest discover -s tests -v
~~~

JSON 顶层为数组，含 source、source_listing_id、详情页 url、列表页 source_page，以及带东八区偏移的 first_seen 和 last_seen。两个时间均指本次观察，不代表挂牌日期或成交时间。离线文件如果经过复制或编辑，先核对文件时间。同一来源同一房源 ID 在一轮中只输出首条，不能将缺失房源推断为已售。去掉 --output 将按原有逻辑写入本地库，新增、调价、无变化分开计数。历史归档建议只导出，避免旧价覆盖当前数据。

### 按来源设置范围

- districts 可放区域代码和表示全城的 null，bizcircles 放商圈代码，communities 放小区。三项都为空时只跑全城。列表依次执行，不组合查询。max_pages 是每个切片的页数上限，允许 1 至 100，未配置时为 1。
- 乐有家区码如 a3，商圈如 a3q14，小区填数字 ID，如 38549。默认仅全城最多两页。房天下区码如 a013080，商圈如 a013080-b0351，小区采用中文关键词，可能匹配同名或相邻小区，需核对实际返回的小区名。默认全城、龙华、南山各最多两页。贝壳沿用拼音区码和单页默认值，不支持小区关键词。
- 仅当本页提供符合当前切片路径的下一页链接才继续。主体房源与既有页重复至少 80%、没有有效挂牌或没有匹配链接时停止该切片。每源保留原有请求间隔和冷却。出现 3xx 跳转、401、403、429、登录或验证页即停止该来源，保留已完成页。不能保证获取后续页或完整成交历史。乐有家小区挂牌第二页曾返回 302，房天下的结构化数据可能重复首页。
- 命令返回 0 表示得到有效记录，1 表示没有可用记录。采集熔断或部分切片失败返回 2，此时如已导出文件，仅包含已完成页。没有有效挂牌时不创建空文件。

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
