# Fathom 二手车试版

2026-12-12 的 [NAS 试版](http://192.168.5.7:13022/#car) 在独立容器 `fathom-usedcar-review` 运行。数据和图片目录独立。保留了正式站的三条旧资料来验证分区隔离。另有四辆从瓜子详情页实际采集的二手车，属于试版验收数据。没有向正式库导入，也没有启用外部 AI 服务。

## 代码位置

- 仓库的 `plugins/guazi.js` 解析单车，`server.js` 按分区路由并在保存前核对详情。关键词仅匹配瓜子城市首页。手工填写其他平台时需自行核验原链接。
- 本机和 NAS 的主站页面有不同版本。这里的 `mobile-ui.patch` 基于 [房源手机试版](http://192.168.5.7:13021/) 的前端，包含二手车卡片、详情和对比字段的变化。请在该版的独立副本中使用，避免覆盖仓库的导航改动。
- 在副本根目录运行 `git -c core.autocrlf=false apply --check <补丁路径>` 校验。去掉 `--check` 后可以重现试版的 `index.html`、`vendor/mobile-ui.js` 和 `vendor/candidates.js`。后端使用仓库的 `server.js`、`plugins/base.js` 和 `plugins/guazi.js`。

## 验证

仓库根目录运行 `node --test test/guazi.test.js`。测试涵盖混入推荐车、缺价、报价冲突、城市冲突、下架、新车、非挂牌链接和原站错误。发布前应再检查原站样本。列表价、详情页挂牌价和车辆所在地均可能随时间或页面展示城市变化。
