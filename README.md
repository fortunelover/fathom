# Fathom

Fathom 用来查找二手房挂牌、保存候选、记录个人核验结果并比较报价。Node 主站提供统一入口，`housing/` 负责房源采集与调价记录。

> 二手车（看车）已拆分为独立项目 `E:\Code\fathom-car`（端口 `13024`）。

## 在本机启动独立试版

| 入口 | Windows 启动文件 | 主列表 | 地图找房 | 成交参考 | 跟进 |
| --- | --- | --- | --- | --- | --- |
| 看房 | `启动看房.cmd` | [房源库](http://127.0.0.1:13023/#house) | [地图找房](http://127.0.0.1:13023/#house/map) | [二手房成交参考](http://127.0.0.1:13023/#house/references) | [看房清单](http://127.0.0.1:13023/#house/candidates) |

双击 `启动看房.cmd` 并保留服务窗口。也可以使用 `node tools/preview.js --house --open` 或 `node tools/preview.js --open`。需要 Node.js 20 或更高版本，无需安装 npm 依赖。首次运行可指定房源引擎地址，例如 `node tools/preview.js http://127.0.0.1:8900`。已有配置时请在来源管理中调整。

启动器只监听本机，单独使用 `.review/` 目录，初次配置关闭自动 AI。为保护凭据、截图摘录和个人备注，请保持本机访问范围。手动启动时可以在新 PowerShell 窗口中运行以下命令。

```powershell
$env:FATHOM_UI = 'listings'
$env:FATHOM_HOST = '127.0.0.1'
$env:FATHOM_DATA = Join-Path (Get-Location) '.review'
$env:PORT = '13023'
node server.js
```

旧链接 `#references` 和 `#candidates` 按当前项目打开。更多功能里保留了来源设置和旧内容。退出该终端即可结束这组环境变量的作用。未设置 `FATHOM_UI` 时首页保持原版。同一目录只运行一个写入进程。

### 通过 Agent Skill 调研小红书与指定小区

已将调研流程抽离为独立技能 **`fathom-house-research`**（同时位于 `.agents/skills/fathom-house-research/` 和 `E:\AI\.agents\skills\fathom-house-research/`），不再从网页端弹窗拉起对话。

在 Orca 对话里直接说例如「调研龙华金茂府，拉挂牌并查小红书成交与避雷」，Agent 会按技能流程调用 `scripts/fetch-community.mjs` 拉取房天下公开挂牌/成交/坐标，用 Orca 浏览器核对小红书原帖，并通过 `tools/market-import.mjs` 审核入库。完成后可在「地图找房」定位查看气泡与「成交参考 → 调研记录」筛选查看。没有定时任务。[调研步骤与数据格式](docs/手动调研.md)列出了预检、排重和确认写入的规则。

- 房源页需要能连上房源引擎，默认地址为 `http://127.0.0.1:8900`。可在来源设置中更改。可选的 `house-evidence.json` 仅当挂牌编号和原链接都匹配时补充存档地址。没有存档时保留缺失状态。
- 收藏与对比不依赖 AI。自动化测试使用临时目录或内存，在仓库根目录运行 `node --test`。用 `git diff --check` 检查修改格式。

### 在预览站绑定小红书账号

在 Windows 本机打开 [小红书账号](http://127.0.0.1:13023/#xiaohongshu)。也可从「成交参考」或「更多功能」进入。预览站是个人单机应用，一次绑定一个账号。绑定用于确认账号身份，不作为整个站点的登录门禁。

1. 在[小红书开放平台](https://openaccount.xiaohongshu.com/console/apply)申请「车机 / Web 应用」及用户基本信息权限。申请表要求按营业执照填写主体名称。已有获批应用可以直接使用生产环境凭据。
2. 在运行预览站的 Windows 账号下双击项目中的 `配置小红书授权.cmd`，按提示输入 `app_id` 和 `app_secret`。控制台输入不回显。不要在聊天、源码或网页中粘贴应用密钥。
3. 点击「检查配置」和「获取授权二维码」。打开小红书 App 扫码，确认手机显示的应用名称与验证码符合预期后同意授权。二维码过期时重新获取。
4. 「核验账号」会向小红书请求账号资料，必要时刷新令牌。「解除平台授权」会撤销该用户在本应用所有设备上的授权，需要平台开通主动解绑能力。「仅清除本机绑定」只移除本机账号文件。也可从小红书 App 的「账号与安全 → 已授权的应用」解除授权。

实现采用官方 [Web 设备授权流程](https://openaccount.xiaohongshu.com/docs/device-flow)与[服务端接口](https://openaccount.xiaohongshu.com/docs/api-reference)，仅请求 [basic_info](https://openaccount.xiaohongshu.com/docs/scope)。本地生成二维码，使用平台返回的验证地址。后台不自动获取授权码，关闭授权窗口会停止轮询。已绑定信息显示上次核验时间，不依赖公网回调。

服务只在 `FATHOM_HOST=127.0.0.1` 的本机同源请求中开放绑定。当前 Windows 用户通过 DPAPI 加密保存 `.review/xhs-app.dpapi` 与 `.review/xhs-account.dpapi`，分别用于应用配置和账号绑定。它们不会存入插件配置，也不向其他主机同步。账号授权与旧版笔记网页来源独立，无法凭基本资料权限检索其他用户的笔记。

### 批量补充深圳挂牌和公开成交

本机预览使用 .review 目录。以下命令在项目根目录执行。先启动预览，再采集公开成交并保留候选快照。除非传入 `--apply`，命令只预检，不写参考库。

```sh
node tools/preview.js --house
# 在另一个终端执行
node tools/market-sync.mjs centanet --pages 13 --report sz-sales.json
node tools/market-sync.mjs --input sz-sales.json --apply --report sz-applied.json
node tools/market-sync.mjs fang --community 龙华金茂府 --pages 2 --report fang-sales.json
```

- 中原按行政区和商圈轮流读取，`--pages` 是整次运行的页数上限。房天下按完整小区名称筛选。遇到登录、验证、重定向或限流会停止该来源，已读取的数据仍会核对。报告中 `stopped` 事件表示只读到了部分页面。
- 公开采集报告保留 `rows`。离线复核时也接受原始候选数组，预检和写入都会用当前参考库重新去重。每批最多 50 条，批次中断后可重复提交同一个文件。`flagged` 与 `skipped` 的 `index` 从 0 开始。中原单价低于 1 万或高于 30 万元/㎡ 的记录留待复核。报告文件不会覆盖同名文件。
- 挂牌使用 `housing/run.py fetch` 或 `parse-file` 的 `--output` 输出。用 `node tools/listing-import.mjs listings.json` 预检，追加 `--apply` 保存到本机 `.review/house-listings.json`。刷新后按平台房源 ID 合并，保留采集时间和调价记录。历史挂牌不代表仍在售。
- 登录后仅在手机端可见的乐有家成交，可在「成交参考 → 乐有家成交」导入去除个人信息的截图，或下载模板填写 UTF-8 CSV、TSV。逐条核对披露总价、日期、面积和期数。疑似重复会提示复核，未披露的价格请跳过。
- 地图的近 3、6、12 个月筛选使用明确的成交日期，全部成交可查看未披露日期的参考。有明确行政区但缺少坐标的记录参与区级统计，可从「待补坐标」分页查看。小区月均单价只统计有日期、面积、总价的样本。

### 成交参考与跟进

- 在看房或看车入口的「成交参考」点「导入成交」，粘贴分享文字、表格或截图。类型跟随当前项目。原帖不可用时可直接录入文字。
- Windows 本机预览可调用系统简体中文 OCR。浏览器将截图传给当前服务识别，原图不写入参考库。其他环境可看图录入或贴文字。截图和原文可能含个人信息，保存前可编辑摘录和链接。
- 一行一笔，先确认单位、日期、报价性质。未披露日期可留空，明确的挂牌价、首付或单价不作为成交金额。原文拆行或 OCR 丢小数点时请逐条校对。单批最多 50 笔。
- 手工录入需确认后才写入 `references.json`。保存原文摘录、来源、链接、截图文件名及核对字段。同一来源相同事实会跳过重复。手动启动的 Agent 调研使用独立的审核入口，核对原文、排除重复、标出跨来源疑似重复后，仅收录通过检查的记录。来源披露仅作参考，不代表官方登记或估值。
- 房源详情通过小区名和少量含期数的别名关联，车辆通过车系名关联，城市明确且不一致时跳过。房间数相同、有成交日期、面积相差不超过挂牌面积的 5% 时显示两条记录的总价差。超过 90 天会额外标注时间间隔。楼栋、朝向、装修、税费和车况仍需核实。
- 在候选详情可记录跟进阶段、手填价、备注和核验时间。改总价或面积会重新折算单价。对比按平台原值计算差价，手填资料另列。页面筛选、页码和对比选择在当前标签页内保留。
- 车源封面首次读取遵循原站限速，此后在数据目录下的 `covers/` 缓存至多 192 张，最长 7 天。清空浏览器不会删除服务端的候选和资料。

### 离线补充房源地址

把房源引擎返回的挂牌列表 JSON 数组保存到本地，用 `node tools/house-evidence.js listings.json .review/house-evidence.json` 读取 `housing/data/raw/fang/` 中已有的详情页存档。输出路径应为新文件，第三个参数可指定另一份存档路径。工具跳过无法对应的链接、缺失地址和相互冲突的区域。重启本机服务或重新加载来源后生效。

数据格式与范围见 [立项文档](docs/立项.md#二手车收录范围)。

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
server.js                HTTP 入口、插件装载与限速
lib/                     条目存储、候选操作与封面缓存
web/                     挂牌浏览、筛选、对比及详情
index.html / vendor/     原有内容墙及管理功能
test/                    解析、筛选、缓存和保存回归测试
plugins/                 源插件契约与四源（契约见 base.js 头注=宪法）
housing/                 房源引擎（原 HouseRadar 全量并入）
tools/                   xhs_login_keeper.py 扫码/保活管家
data/                    items.json + media/ + config.json（gitignore，cookie 勿入库）
处理文件/                 工位看板 + 验收截图
```

## 纪律口径

个人自用：同源限速 ≥3s、单源单并发、不外发、4001 网关勿映射公网。
