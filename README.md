# 看的

通用内容采集墙：贴链接 / 搜关键词 → 源插件抓内容与媒体 → AI 加工（摘要/标签/结构化/对比/问答）→ 一面干净的墙上看。

- 首批源：懂车帝（车系/文章/视频）、瓜子（二手车源）、小红书（笔记）
- 架构：**源一律插件形式**（参考 VaultAI/Gleaner 插件正典），加源=往 `plugins/` 丢一个文件
- 详见 [docs/立项.md](docs/立项.md)（定位/契约/API/风险账/路线图）

## 跑起来

```bash
node server.js        # http://127.0.0.1:3010
```

- 零依赖（Node ≥20），无构建、无 CDN，断网可开
- 首次配置：`cp data/config.example.json data/config.json`（AI 默认走本机网关 4001，模型 deepseek-v4.1-flash）
- 小红书：页面右上角「源设置」→ 贴一次浏览器 Cookie（电脑登录小红书 → F12 → 网络 → 任意请求 → 复制整条 cookie）
- 懂车帝/瓜子：开箱即用（懂车帝走 motor API 匿名面；瓜子走城市 SEO 落地样本+详情直出，全量搜索 API 签名挂账二期）

## 目录

```
server.js            服务端（插件装载/输入分类器/限速fetcher/条目库/AI客户端）
index.html           前端（单文件墙式 UI）
plugins/base.js      源插件契约（ABI 头注=宪法）
plugins/*.js         源插件
data/                items.json + media/ + config.json（gitignore，cookie 勿入库）
处理文件/             工位看板
```

## 纪律口径

个人自用：同源限速 ≥3s、单源单并发、不外发、4001 网关勿映射公网。
