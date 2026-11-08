# Fathom

**房 · 车 · 内容观测墙**：贴链接 / 搜关键词（含自然语言找房）→ 源插件抓内容与媒体 → AI 加工（摘要/标签/结构化/对比/问答）→ 一面干净的墙上看。

- 爹定名 2026-11-08（原「看的」；fathom = 探水深 → 探行情底）——看房看车的共同本质是**大额慢决策的鉴别**，Fathom 替爹把行情、口碑、调价流的底探明白
- 完全融合：**HouseRadar 已并入为 `housing/` 房源引擎子系统**（采集/调价流/小区归一，Python :8900），墙（Node :3010）做唯一入口——一个产品、一个名字、门户一张卡
- 源插件：懂车帝 / 瓜子 / 小红书 / 房源（housing 引擎）——加源=往 `plugins/` 丢一个文件
- 详见 [docs/立项.md](docs/立项.md)

## 跑起来（墙）

```bash
node server.js        # http://127.0.0.1:3010
```

- 零依赖（Node ≥20），无构建、无 CDN，断网可开
- 首次配置：`cp data/config.example.json data/config.json`（AI 默认走本机网关 4001，模型 deepseek-v4.1-flash）
- 小红书：页面右上「源设置」→ 贴一次浏览器 Cookie（或跑 `python tools/xhs_login_keeper.py login` 扫码，之后每日自动保活）

## 跑起来（房源引擎 housing/）

```bash
cd housing && python run.py serve --port 8900    # 真身 python: AppData\Local\Programs\Python\Python311
```

- 每日 23:17 定时采集（贝壳/乐有家/房天下，40-90s 礼貌间隔+熔断），NAS 版已内置
- 墙侧 `plugins/house.js` 薄代理其 `/api/nl`（自然语言找房，如「南山 500万内」）

## 目录

```
server.js / index.html   墙（Node + 单文件前端）
plugins/                 源插件契约与四源（契约见 base.js 头注=宪法）
housing/                 房源引擎（原 HouseRadar 全量并入）
tools/                   xhs_login_keeper.py 扫码/保活管家
data/                    items.json + media/ + config.json（gitignore，cookie 勿入库）
处理文件/                 工位看板 + 验收截图
```

## 纪律口径

个人自用：同源限速 ≥3s、单源单并发、不外发、4001 网关勿映射公网。
