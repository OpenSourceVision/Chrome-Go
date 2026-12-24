# chromeGo 项目记忆

## 项目定位（2026-12-24 改版）
纯 Node.js 独立项目，不依赖 Cloudflare Worker：抓取 chromeGO/edgeGo 各镜像配置，提取节点、按落地 IP 国家重命名，每日由 GitHub Actions 生成订阅/配置文件并提交到 `outputs/`。

## 项目目录
- 当前主目录：`H:\Chrome Go`（原 `H:\chromeGo` 为旧 CF Worker 版本，已弃用）。
- 已 `git init`，分支 main，首次提交 `b70517d`。

## 文件结构（命名中性化，不含敏感词）
- `common.js`：`SOURCES`（37 源，浅层 pac2 + 深层 `backup/img/1/2/ipp`）、`fetchData`、统一节点模型、`collectNodes()`、`lookupCountries()`、`nodeToUri()`、`COUNTRY_NAMES`。GeoIP 缓存改为本地文件 `.geoip-cache.json`（24h），支持 `NO_GEOIP_CACHE=1` 禁用。
- `render.js`：`renderUri()` / `renderYaml()` / `renderJson()` 三个纯函数。
- `main.js`：入口，调用 collectNodes + 三个 render，写 `outputs/uri.txt`、`config.yaml`、`config.json`；节点为 0 时抛错避免清空订阅。
- `scripts/verify.mjs`：mock 上游 + mock GeoIP 验证，30 项断言。
- `.github/workflows/daily.yml`：cron `0 4 * * *`（UTC，=北京 12:00）+ workflow_dispatch，npm ci → npm start → 有变化则 commit & push outputs。
- `package.json`：type module，scripts `start` / `check`，仅依赖 js-yaml。

## 关键约定
- 命名中性化：对外名称均不含客户端品牌词；仅功能数据（上游 URL、类型标识 `type:"clash"`、面板域名规则）保留原名。
- 节点按身份键 `type|server|port|uuid|password|auth_str` 去重，冲突保留字段更完整者；按落地国家生成 `🇺🇸 美国 01` 格式并稳定编号。
- hysteria/hysteria2 URI 用现代参数 `security=tls&allowInsecure=true&sni=&alpn=h3&upmbps=100&downmbps=100`（不用 peer/insecure=1）。
- 深层目录来源：`gitlab.com/free9999/ipupdate/-/raw/master/backup/img/1/2/ipp/`（hysteria/1-4、hysteria2/1-4、singbox/1-2、clash.meta2/1-6），线索来自 `ttanzj/chromego-py`。

## 使用方式
- 本地：`npm install` → `npm run check` → `npm start`。
- 推送到 GitHub 后，Actions 每日自动更新；订阅地址为 `https://raw.githubusercontent.com/<用户>/<仓库>/main/outputs/uri.txt` 等。
