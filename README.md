## 简介

纯 Node.js 项目：抓取 chromeGO / edgeGo 等上游配置，提取节点、按落地 IP 所属国家重命名，生成三种订阅/配置文件并提交到本仓库 `outputs/` 目录。由 GitHub Actions 每天定时运行，不依赖 Cloudflare Worker。

## 输出文件

| 文件 | 格式 | 说明 |
| --- | --- | --- |
| `outputs/uri.txt` | `text/plain`（整体 Base64） | 通用订阅，每行一条节点 URI：hysteria / hysteria2 / vless / vmess / tuic / ss / ssr / naive |
| `outputs/clash.yaml` | YAML | Clash/Mihomo 配置，含「节点选择」「自动选择」分组 |
| `outputs/singbox.json` | JSON | sing-box 配置，含 mixed 入站、节点选择/自动选择/DIRECT/BLOCK |

订阅地址：

```
https://raw.githubusercontent.com/OpenSourceVision/Chrome-Go/main/outputs/uri.txt
https://raw.githubusercontent.com/OpenSourceVision/Chrome-Go/main/outputs/clash.yaml
https://raw.githubusercontent.com/OpenSourceVision/Chrome-Go/main/outputs/singbox.json
```

## 节点落地 IP 重命名

节点名统一按落地 IP 所属国家生成，格式为 `国旗 + 中文国家名 + 两位序号`，例如 `🇺🇸 美国 01`、`🇺🇸 美国 02`、`🇯🇵 日本 01`、`🇭🇰 中国香港 01`。

实现位于 `common.js`：

1. **采集落地地址**：从各节点 `server` 字段取得落地 IP 或域名（IPv6 已规范化为不含方括号的纯主机）。
2. **批量 GeoIP 查询**：`lookupCountries()` 将去重后的地址按每批 100 个 POST 到 `ip-api.com/batch`（免费、无需 key），并写入本地 `.geoip-cache.json` 缓存 24 小时。
3. **稳定编号**：先按身份键 `type|server|port|uuid|password|auth_str` 排序去重（冲突保留字段更完整者），按国家代码独立从 `01` 递增，保证每次生成名称一致。
4. **名称映射**：`COUNTRY_NAMES` 表把 ISO 代码映射为国旗与中文名（港澳台按「中国香港 / 中国澳门 / 中国台湾」规范命名）；未收录的合法代码回退「国旗 + 代码」；查询失败回退「🌐 未知 NN」。

修改命名格式只需改 `common.js` 中 `collectNodes()` 的 `node.name` 一行与 `COUNTRY_NAMES` 表。

## 每日自动运行

`.github/workflows/daily.yml` 已配置：

- `schedule` cron `0 4 * * *`（UTC 04:00 = 北京时间 12:00）每天运行；
- `workflow_dispatch` 支持在 GitHub 页面「Run workflow」手动触发；
- 流程：`checkout` → `setup-node 22` → `npm ci` → `npm start` → 若 `outputs/` 有变化则 `git commit & push`。

要改运行时间，修改 `cron` 表达式（注意为 UTC 时间）。

## 本地运行

```bash
npm install
npm run check   # 本地 mock 上游与 GeoIP 验证（不真实联网）
npm start       # 真实抓取并生成 outputs/
```

## 致谢

- [绵阿羊](https://github.com/vveg26/chromego_merge)
- [ttanzj/chromego-py](https://github.com/ttanzj/chromego-py)（深层上游目录线索）
