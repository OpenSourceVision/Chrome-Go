import yaml from "js-yaml";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GEOIP_CACHE_FILE = path.join(ROOT, ".geoip-cache.json");

// 上游镜像根路径
const MIRROR_GITLAB = "https://gitlab.com/free9999/ipupdate/-/raw/master";
const MIRROR_GITLABIP = "https://www.gitlabip.xyz/Alvin9999/pac2/master";
const MIRROR_GHIP = "https://www.githubip.xyz/Alvin9999/pac2/master";
// 深层目录（Alvin9999/PAC master 分支），包含 137.175.82.x / 38.174.184.x / 2001:bc8:32d7:17b::4,6,7,8 等节点
const DEEP = `${MIRROR_GITLAB}/backup/img/1/2/ipp`;
const DEEP_PAC = "https://www.gitlabip.xyz/Alvin9999/PAC/refs/heads/master/backup/img/1/2/ipp";

/**
 * 上游来源列表（浅层 pac2 + 深层 PAC/ipp 两类目录）。
 * 同类多镜像的重复内容已去重，且源总数控制在 Cloudflare subrequest 配额内
 * （37 个源 + 1 次 GeoIP 批量查询 = 38，低于免费版 50 次上限）。
 * 持续 404 的 fastly.jsdelivr.net 镜像已移除。
 */
export const SOURCES = [
	// ---- 浅层 pac2 ----
	// hysteria
	{ url: `${MIRROR_GITLABIP}/hysteria/1/config.json`, type: "hysteria" },
	{ url: `${MIRROR_GITLAB}/hysteria/config.json`, type: "hysteria" },
	{ url: `${MIRROR_GHIP}/hysteria/config.json`, type: "hysteria" },
	// hysteria2
	{ url: `${MIRROR_GITLABIP}/hysteria2/1/config.json`, type: "hysteria2" },
	{ url: `${MIRROR_GITLAB}/hysteria2/config.json`, type: "hysteria2" },
	{ url: `${MIRROR_GITLAB}/hysteria2/2/config.json`, type: "hysteria2" },
	{ url: `${MIRROR_GHIP}/hysteria2/config.json`, type: "hysteria2" },
	// xray
	{ url: `${MIRROR_GITLABIP}/xray/1/config.json`, type: "xray" },
	{ url: `${MIRROR_GITLAB}/xray/config.json`, type: "xray" },
	{ url: `${MIRROR_GHIP}/xray/config.json`, type: "xray" },
	// singbox
	{ url: `${MIRROR_GITLAB}/singbox/config.json`, type: "singbox" },
	{ url: `${MIRROR_GHIP}/singbox/config.json`, type: "singbox" },
	{ url: `${MIRROR_GITLABIP}/singbox/1/config.json`, type: "singbox" },
	// clash（clash.meta2 + quick）
	{ url: `${MIRROR_GITLAB}/clash.meta2/config.yaml`, type: "clash" },
	{ url: `${MIRROR_GHIP}/clash.meta2/config.yaml`, type: "clash" },
	{ url: `${MIRROR_GITLABIP}/clash.meta2/13/config.yaml`, type: "clash" },
	{ url: `${MIRROR_GITLABIP}/clash.meta2/15/config.yaml`, type: "clash" },
	{ url: `${MIRROR_GHIP}/quick/config.yaml`, type: "clash" },
	{ url: `${MIRROR_GITLABIP}/quick/1/config.yaml`, type: "clash" },

	// ---- 深层 PAC/ipp（补全可用节点）----
	// hysteria 1-4 → 137.175.82.41:45678 / .42:25671 / .43:25672 / .44:25673
	...["1", "2", "3", "4"].map((n) => ({ url: `${DEEP}/hysteria/${n}/config.json`, type: "hysteria" })),
	// hysteria2 1-4 → 2001:bc8:32d7:17b::4/6/7/8:22000
	...["1", "2", "3", "4"].map((n) => ({ url: `${DEEP}/hysteria2/${n}/config.json`, type: "hysteria2" })),
	// singbox 1-2 → 38.174.184.194:20022 / 38.174.184.195
	...["1", "2"].map((n) => ({ url: `${DEEP}/singbox/${n}/config.json`, type: "singbox" })),
	// xray 1-4 → 2001:bc8:32d7:302::14~17:37783 (vless + reality + xhttp)
	...["1", "2", "3", "4"].map((n) => ({ url: `${DEEP}/xray/${n}/config.json`, type: "xray" })),
	// clash.meta2 1-6 → 62.210.70.191:33221 等
	...["1", "2", "3", "4", "5", "6"].map((n) => ({ url: `${DEEP}/clash.meta2/${n}/config.yaml`, type: "clash" })),
	// PAC 备用镜像（137.175.82.41:20022 等端口）
	{ url: `${DEEP_PAC}/hysteria/1/config.json`, type: "hysteria" },
	{ url: `${DEEP_PAC}/hysteria/2/config.json`, type: "hysteria" },
];

const REQUEST_TIMEOUT_MS = 15000;
const GEOIP_BATCH_URL = "http://ip-api.com/batch?fields=query,countryCode,status";
const GEOIP_BATCH_SIZE = 100;
const GEOIP_CACHE_TTL = 86400; // 24 小时

/** ISO 3166-1 alpha-2 → [国旗, 中文名称]。港澳台按中国地区规范命名。 */
export const COUNTRY_NAMES = {
	US: ["\u{1F1FA}\u{1F1F8}", "美国"],
	CN: ["\u{1F1E8}\u{1F1F3}", "中国"],
	HK: ["\u{1F1ED}\u{1F1F0}", "中国香港"],
	MO: ["\u{1F1F2}\u{1F1F4}", "中国澳门"],
	TW: ["\u{1F1E9}\u{1F1F9}", "中国台湾"],
	JP: ["\u{1F1EF}\u{1F1F5}", "日本"],
	KR: ["\u{1F1F0}\u{1F1F7}", "韩国"],
	SG: ["\u{1F1F8}\u{1F1EC}", "新加坡"],
	GB: ["\u{1F1EC}\u{1F1E7}", "英国"],
	DE: ["\u{1F1E9}\u{1F1EA}", "德国"],
	FR: ["\u{1F1EB}\u{1F1F7}", "法国"],
	CA: ["\u{1F1E8}\u{1F1E6}", "加拿大"],
	AU: ["\u{1F1E6}\u{1F1FA}", "澳大利亚"],
	NZ: ["\u{1F1F3}\u{1F1FF}", "新西兰"],
	NL: ["\u{1F1F3}\u{1F1F1}", "荷兰"],
	BE: ["\u{1F1E7}\u{1F1EA}", "比利时"],
	CH: ["\u{1F1E8}\u{1F1ED}", "瑞士"],
	AT: ["\u{1F1E6}\u{1F1F9}", "奥地利"],
	SE: ["\u{1F1F8}\u{1F1EA}", "瑞典"],
	NO: ["\u{1F1F3}\u{1F1F4}", "挪威"],
	DK: ["\u{1F1E9}\u{1F1F0}", "丹麦"],
	FI: ["\u{1F1EB}\u{1F1EE}", "芬兰"],
	IE: ["\u{1F1EE}\u{1F1EA}", "爱尔兰"],
	ES: ["\u{1F1EA}\u{1F1F8}", "西班牙"],
	PT: ["\u{1F1F5}\u{1F1F9}", "葡萄牙"],
	IT: ["\u{1F1EE}\u{1F1F9}", "意大利"],
	PL: ["\u{1F1F5}\u{1F1F1}", "波兰"],
	CZ: ["\u{1F1E8}\u{1F1FF}", "捷克"],
	SK: ["\u{1F1F8}\u{1F1F0}", "斯洛伐克"],
	HU: ["\u{1F1ED}\u{1F1FA}", "匈牙利"],
	RO: ["\u{1F1F7}\u{1F1F4}", "罗马尼亚"],
	BG: ["\u{1F1E7}\u{1F1EC}", "保加利亚"],
	GR: ["\u{1F1EC}\u{1F1F9}", "希腊"],
	UA: ["\u{1F1FA}\u{1F1E6}", "乌克兰"],
	RU: ["\u{1F1F7}\u{1F1FA}", "俄罗斯"],
	TR: ["\u{1F1F9}\u{1F1F7}", "土耳其"],
	IL: ["\u{1F1EE}\u{1F1F1}", "以色列"],
	AE: ["\u{1F1E6}\u{1F1EA}", "阿联酋"],
	SA: ["\u{1F1F8}\u{1F1E3}", "沙特"],
	IN: ["\u{1F1EE}\u{1F1F3}", "印度"],
	PK: ["\u{1F1F5}\u{1F1F0}", "巴基斯坦"],
	BD: ["\u{1F1E7}\u{1F1E9}", "孟加拉"],
	VN: ["\u{1F1FB}\u{1F1F3}", "越南"],
	TH: ["\u{1F1F9}\u{1F1ED}", "泰国"],
	ID: ["\u{1F1EE}\u{1F1E9}", "印尼"],
	MY: ["\u{1F1F2}\u{1F1FE}", "马来西亚"],
	PH: ["\u{1F1F5}\u{1F1ED}", "菲律宾"],
	BR: ["\u{1F1E7}\u{1F1F7}", "巴西"],
	MX: ["\u{1F1F2}\u{1F1FD}", "墨西哥"],
	AR: ["\u{1F1E6}\u{1F1F7}", "阿根廷"],
	CL: ["\u{1F1E8}\u{1F1F1}", "智利"],
	CO: ["\u{1F1E8}\u{1F1F4}", "哥伦比亚"],
	PE: ["\u{1F1F5}\u{1F1EA}", "秘鲁"],
	ZA: ["\u{1F1FF}\u{1F1E6}", "南非"],
	EG: ["\u{1F1EA}\u{1F1EC}", "埃及"],
	NG: ["\u{1F1F3}\u{1F1EC}", "尼日利亚"],
	IS: ["\u{1F1EE}\u{1F1F8}", "冰岛"],
	LU: ["\u{1F1F1}\u{1F1FA}", "卢森堡"],
};

/** 由两位国家代码生成国旗 emoji。 */
export function flagEmoji(code) {
	if (!/^[A-Z]{2}$/.test(code || "")) return "🌐";
	return String.fromCodePoint(...[...code].map((c) => 127397 + c.charCodeAt(0)));
}

/** 拼接 host:port，IPv6 自动加方括号。 */
export function hostPort(host, port) {
	const value = String(host ?? "");
	const bracketed = value.includes(":") && !value.startsWith("[") ? `[${value}]` : value;
	return `${bracketed}:${port}`;
}

/** 拆分 host:port，兼容 IPv6 方括号写法；返回不含方括号的纯 host。 */
export function splitHostPort(value) {
	const input = String(value ?? "").trim();
	if (!input) return { host: "", port: "" };
	if (input.startsWith("[")) {
		const end = input.indexOf("]");
		return { host: input.slice(1, end), port: input.slice(end + 2) };
	}
	const idx = input.lastIndexOf(":");
	if (idx <= 0) return { host: input, port: "" };
	return { host: input.slice(0, idx), port: input.slice(idx + 1) };
}

export function toBase64(text) {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function toNumber(value) {
	if (typeof value === "number") return value;
	if (typeof value === "string") {
		const match = value.match(/\d+/);
		return match ? parseInt(match[0], 10) : "";
	}
	return "";
}

/** 统一节点模型排序键，保证跨请求编号稳定。 */
function nodeSortKey(node) {
	return [
		node.type ?? "",
		node.server ?? "",
		String(node.port ?? ""),
		node.uuid ?? "",
		node.password ?? node.auth_str ?? "",
		node.sni ?? node.servername ?? "",
	].join("|");
}

/** 统一处理单个上游配置，隔离异常并应用 15s 超时（含响应体读取）。 */
async function fetchData(site, nodes) {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
		let data;
		try {
			const response = await fetch(site.url, { signal: controller.signal });
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			data = site.type === "clash" ? await response.text() : await response.json();
		} finally {
			clearTimeout(timer);
		}

		switch (site.type) {
			case "hysteria":
				processHysteri(data, nodes);
				break;
			case "hysteria2":
				processHysteria2(data, nodes);
				break;
			case "xray":
				processXray(data, nodes);
				break;
			case "singbox":
				processSingbox(data, nodes);
				break;
			case "clash":
				processClash(data, nodes);
				break;
			case "naive":
				processNaive(data, nodes);
				break;
		}
	} catch (error) {
		console.error(`Error fetching data from ${site.url}: ${error}`);
	}
}

/** 节点身份键：同一落地节点即使来自不同源、字段完备度不同，也应视为同一节点。 */
export function nodeIdentity(node) {
	return [
		node.type ?? "",
		node.server ?? "",
		String(node.port ?? ""),
		node.uuid ?? "",
		node.password ?? node.auth_str ?? "",
	].join("|");
}

/** 按身份键合并存活条目，后者（current，本次测活）优先。用于直连 + WARP 两次测活取并集。 */
export function mergeAliveEntries(previous, current) {
	const map = new Map();
	for (const entry of [...previous, ...current]) {
		if (entry?.node) map.set(nodeIdentity(entry.node), entry);
	}
	return [...map.values()];
}

/** 按身份键去重；冲突时保留字段更完整的版本。 */
function addNode(nodes, node) {
	if (!node || !node.type || !node.server || !node.port) return;
	const key = nodeIdentity(node);
	const existing = nodes.get(key);
	if (!existing || Object.keys(node).length > Object.keys(existing).length) {
		nodes.set(key, node);
	}
}

function processHysteri(data, nodes) {
	const { host: server, port } = splitHostPort(data?.server);
	if (!server || !port) return;
	addNode(nodes, {
		type: "hysteria",
		server,
		port: Number(port),
		auth_str: data.auth_str,
		up: data.up_mbps,
		down: data.down_mbps,
		"fast-open": true,
		protocol: data.protocol ?? "udp",
		sni: data.server_name,
		"skip-cert-verify": data.insecure ?? true,
		alpn: [data.alpn ?? "h3"],
	});
}

function processHysteria2(data, nodes) {
	const { host: server, port } = splitHostPort(data?.server);
	if (!server || !port) return;
	addNode(nodes, {
		type: "hysteria2",
		server,
		port: Number(port),
		password: data.auth ?? "",
		"fast-open": true,
		sni: data.tls?.sni ?? "",
		"skip-cert-verify": data.tls?.insecure ?? true,
	});
}

function processXray(data, nodes) {
	const outbound = data?.outbounds?.[0];
	if (!outbound) return;
	const vnext = outbound.settings?.vnext?.[0];
	const user = vnext?.users?.[0];
	if (!vnext || !user) return;

	const protocol = outbound.protocol;
	const stream = outbound.streamSettings ?? {};
	const security = stream.security ?? "none";
	const reality = stream.realitySettings ?? {};
	const sni = stream.tlsSettings?.serverName ?? reality.serverName ?? "";
	const fp = stream.tlsSettings?.fingerprint ?? reality.fingerprint ?? (security === "tls" ? "chrome" : "");

	const node = {
		type: protocol,
		server: vnext.address,
		port: vnext.port,
		uuid: user.id,
		network: stream.network ?? "tcp",
		tls: security === "tls" || security === "reality",
		udp: true,
	};

	if (protocol === "vless") {
		node.flow = user.flow ?? "";
		if (fp) node["client-fingerprint"] = fp;
		if (user.encryption && user.encryption !== "none") node.encryption = user.encryption; // Xray 后量子 / ML-KEM 加密
	}
	if (security === "reality") {
		node["reality-opts"] = {
			"public-key": reality.publicKey ?? "",
			"short-id": reality.shortId ?? "",
		};
	}
	if (sni && (node.tls || security === "reality")) {
		node.servername = sni;
	}
	if (stream.network === "grpc") {
		node["grpc-opts"] = { "grpc-service-name": stream.grpcSettings?.serviceName ?? "" };
	} else if (stream.network === "ws") {
		node["ws-opts"] = {
			path: stream.wsSettings?.path ?? "",
			headers: { host: stream.wsSettings?.headers?.Host ?? stream.wsSettings?.headers?.host ?? "" },
		};
	} else if (stream.network === "xhttp") {
		const x = stream.xhttpSettings ?? {};
		node["xhttp-opts"] = {
			path: x.path ?? "/",
			mode: x.mode ?? "auto",
		};
		if (x.host) node["xhttp-opts"].host = x.host;
	} else if (stream.network && stream.network !== "tcp") {
		return; // 未支持的传输方式
	}

	if (protocol === "vmess") {
		node.alterId = 0;
		node.cipher = "auto";
	}
	if (node.tls) {
		node["skip-cert-verify"] = true;
	}
	addNode(nodes, node);
}

function processSingbox(data, nodes) {
	const outbound = data?.outbounds?.[0];
	if (!outbound) return;
	const type = outbound.type ?? "hysteria";
	const server = outbound.server;
	const port = outbound.server_port;
	if (!server || !port) return;

	const tls = outbound.tls ?? {};
	if (type === "hysteria2") {
		addNode(nodes, {
			type: "hysteria2",
			server,
			port,
			password: outbound.password ?? outbound.auth_str ?? "",
			"fast-open": true,
			sni: tls.server_name ?? "",
			"skip-cert-verify": tls.insecure ?? true,
		});
		return;
	}
	if (type !== "hysteria") return;

	addNode(nodes, {
		type: "hysteria",
		server,
		port,
		auth_str: outbound.auth_str,
		up: outbound.up_mbps,
		down: outbound.down_mbps,
		"fast-open": true,
		protocol: "udp",
		sni: tls.server_name,
		"skip-cert-verify": tls.insecure ?? true,
		alpn: [tls.alpn?.[0] ?? "h3"],
	});
}

function processClash(data, ctx) {
	let content;
	try {
		content = yaml.load(data);
	} catch (error) {
		console.error(`Error parsing clash yaml: ${error}`);
		return;
	}
	const proxies = Array.isArray(content?.proxies) ? content.proxies : [];
	for (const proxy of proxies) {
		if (!proxy || typeof proxy !== "object") continue;
		if (!proxy.server || !proxy.port || !proxy.type) continue;
		const node = { ...proxy };
		delete node.name; // 名称由 GeoIP 统一生成
		addNode(ctx, node);
	}
}

function processNaive(data, nodes) {
	const proxy = data?.proxy;
	if (!proxy) return;
	try {
		const u = new URL(proxy);
		addNode(nodes, {
			type: "naive",
			server: u.hostname,
			port: Number(u.port || (u.protocol === "https:" ? 443 : 80)),
			proxy,
		});
	} catch {
		// 无法解析的 naive 地址直接跳过
	}
}

/** 读取本地 GeoIP 缓存（24h 有效），返回 Map<host, countryCode>。 */
async function readGeoCache() {
	if (process.env.NO_GEOIP_CACHE) return new Map();
	try {
		const raw = JSON.parse(await readFile(GEOIP_CACHE_FILE, "utf8"));
		if (Date.now() - (raw.ts || 0) > GEOIP_CACHE_TTL * 1000) return new Map();
		return new Map(Object.entries(raw.data || {}));
	} catch {
		return new Map();
	}
}

/** 写回本地 GeoIP 缓存，失败不影响主流程。 */
async function writeGeoCache(cache) {
	if (process.env.NO_GEOIP_CACHE) return;
	try {
		await writeFile(
			GEOIP_CACHE_FILE,
			JSON.stringify({ ts: Date.now(), data: Object.fromEntries(cache) }),
			"utf8"
		);
	} catch (error) {
		console.error(`写入 GeoIP 缓存失败: ${error}`);
	}
}

/**
 * 批量查询落地 IP/域名所属国家代码。
 * 命中本地文件缓存优先；未命中的按每批 100 个调用 ip-api.com 批量接口，并写回缓存。
 * 返回 Map<host, countryCode>，查询失败的 host 不写入（后续按「未知」命名）。
 */
export async function lookupCountries(hosts) {
	const unique = [...new Set(hosts.filter(Boolean))];
	const result = await readGeoCache();
	const missing = unique.filter((h) => !result.has(h));

	for (let i = 0; i < missing.length; i += GEOIP_BATCH_SIZE) {
		const batch = missing.slice(i, i + GEOIP_BATCH_SIZE);
		try {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
			let items;
			try {
				const response = await fetch(GEOIP_BATCH_URL, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(batch),
					signal: controller.signal,
				});
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				items = await response.json();
			} finally {
				clearTimeout(timer);
			}
			if (!Array.isArray(items)) continue;
			for (const item of items) {
				const code = item?.status === "success" ? item.countryCode : "";
				if (code) result.set(item.query, code);
			}
		} catch (error) {
			console.error(`Error in GeoIP batch lookup: ${error}`);
		}
	}

	await writeGeoCache(result);
	return result;
}

/**
 * 采集全部上游节点，仅做身份键去重与稳定排序，不命名、不做 GeoIP 查询。
 * 供两阶段管线使用：先落盘全量节点，再测活，最后对存活节点一次性命名。
 */
export async function collectRawNodes() {
	const nodeMap = new Map();
	await Promise.all(SOURCES.map((site) => fetchData(site, nodeMap)));
	return [...nodeMap.values()].sort((a, b) => nodeSortKey(a).localeCompare(nodeSortKey(b)));
}

/**
 * 对已测活的节点按落地国家一次性命名：
 * 🇺🇸 美国 01、🇯🇵 日本 01 ...（每个国家独立从 01 编号）。
 * 入参 entries 为 [{ node, countryCode }]，先按身份键稳定排序再编号，保证名称稳定。
 * 未识别归属的节点命名为 🌐 未知 01。
 */
export function nameAliveNodes(entries) {
	const sorted = [...entries].sort((a, b) => nodeSortKey(a.node).localeCompare(nodeSortKey(b.node)));
	const counters = new Map();
	for (const { node, countryCode } of sorted) {
		const code = countryCode || "";
		const mapped = COUNTRY_NAMES[code];
		let flag, label;
		if (mapped) {
			[flag, label] = mapped;
		} else if (/^[A-Z]{2}$/.test(code)) {
			// 映射表未收录的合法国家代码：至少保留国旗与代码
			flag = flagEmoji(code);
			label = code;
		} else {
			flag = "🌐";
			label = "未知";
		}
		const next = (counters.get(code) || 0) + 1;
		counters.set(code, next);
		node.name = `${flag} ${label} ${String(next).padStart(2, "0")}`;
	}
	return sorted.map((e) => e.node);
}

/** 兼容旧调用：采集 + 基于 server 的 GeoIP 命名（不经测活）。 */
export async function collectNodes() {
	const nodes = await collectRawNodes();
	const countries = await lookupCountries(nodes.map((n) => n.server));
	return nameAliveNodes(nodes.map((node) => ({ node, countryCode: countries.get(node.server) || "" })));
}

/** 将统一节点渲染为通用 URI。naive 节点输出 Base64 代理串。 */
export function nodeToUri(node) {
	const { type, server, port, name } = node;
	const host = hostPort(server, port);
	const fragment = name ? `#${encodeURIComponent(name)}` : "";

	if (type === "naive") return toBase64(node.proxy);

	if (type === "hysteria") {
		// 对齐现代客户端（Mihomo / NekoBox / v2rayN 等）识别的参数格式：
		// security=tls + allowInsecure=true + sni + alpn=h3，不输出 peer/insecure=1/空 obfs 等旧参数。
		const auth = node.auth_str ?? "";
		const sni = node.sni ?? "";
		const alpn = node.alpn?.[0] ?? "h3";
		const params = new URLSearchParams();
		params.set("auth", auth);
		params.set("upmbps", "100");
		params.set("downmbps", "100");
		params.set("security", "tls");
		if (sni) params.set("sni", sni);
		params.set("allowInsecure", "true");
		params.set("alpn", alpn);
		return `hysteria://${host}?${params.toString()}${fragment}`;
	}

	if (type === "hysteria2") {
		const auth = node.password ?? "";
		const alpn = node.alpn?.[0] ?? "h3";
		const params = new URLSearchParams();
		params.set("upmbps", "100");
		params.set("downmbps", "100");
		params.set("security", "tls");
		if (node.sni) params.set("sni", node.sni);
		params.set("allowInsecure", "true");
		params.set("alpn", alpn);
		if (node.obfs) params.set("obfs", node.obfs);
		if (node["obfs-password"]) params.set("obfs-password", node["obfs-password"]);
		return `hysteria2://${encodeURIComponent(auth)}@${host}?${params.toString()}${fragment}`;
	}

	if (type === "vless") {
		const params = new URLSearchParams();
		const reality = node["reality-opts"] ?? {};
		const security = node.tls ? (reality["public-key"] ? "reality" : "tls") : "none";
		params.set("security", security);
		params.set("allowInsecure", node["skip-cert-verify"] ? "1" : "0");
		if (node.flow) params.set("flow", node.flow);
		params.set("type", node.network ?? "tcp");
		if (node["client-fingerprint"]) params.set("fp", node["client-fingerprint"]);
		if (reality["public-key"]) params.set("pbk", reality["public-key"]);
		if (reality["short-id"]) params.set("sid", reality["short-id"]);
		if (node.servername) params.set("sni", node.servername);
		const grpcService = node["grpc-opts"]?.["grpc-service-name"] ?? node["grpc-opts"]?.["rpc-service-name"];
		if (grpcService) params.set("serviceName", grpcService);
		if (node["ws-opts"]?.path) params.set("path", node["ws-opts"].path);
		const wsHost = node["ws-opts"]?.headers?.host ?? node["ws-opts"]?.headers?.Host;
		if (wsHost) params.set("host", wsHost);
		if (node.network === "xhttp") {
			const x = node["xhttp-opts"] ?? {};
			if (x.path) params.set("path", x.path);
			if (x.mode) params.set("mode", x.mode);
			if (x.host) params.set("host", x.host);
		}
		if (node.encryption) params.set("encryption", node.encryption);
		return `vless://${node.uuid}@${host}?${params.toString()}${fragment}`;
	}

	if (type === "vmess") {
		const ws = node["ws-opts"] ?? {};
		const vmess = {
			v: "2",
			ps: name ?? "",
			add: String(server),
			port: String(port),
			id: node.uuid,
			aid: String(node.alterId ?? 0),
			scy: node.cipher ?? "auto",
			net: node.network ?? "tcp",
			type: "none",
			host: ws.headers?.host ?? ws.headers?.Host ?? "",
			path: ws.path ?? "",
			tls: node.tls ? "tls" : "",
			sni: node.servername ?? "",
		};
		return `vmess://${toBase64(JSON.stringify(vmess))}`;
	}

	if (type === "tuic") {
		const params = new URLSearchParams();
		if (node.sni) params.set("sni", node.sni);
		params.set("congestion_control", node["congestion-controller"] ?? "bbr");
		params.set("udp_relay_mode", node["udp-relay-mode"] ?? "native");
		params.set("alpn", node.alpn?.[0] ?? "h3");
		params.set("allow_insecure", node["skip-cert-verify"] ? "1" : "0");
		return `tuic://${encodeURIComponent(node.uuid ?? "")}:${encodeURIComponent(node.password ?? "")}@${host}?${params.toString()}${fragment}`;
	}

	if (type === "ss") {
		const userinfo = toBase64(`${node.cipher ?? ""}:${node.password ?? ""}`);
		return `ss://${userinfo}@${host}${fragment}`;
	}

	if (type === "ssr") {
		const source =
			`${server}:${port}:${node.protocol ?? ""}:${node.cipher ?? ""}:${node.obfs ?? ""}:` +
			`${toBase64(node.password ?? "")}/?obfsparam=${toBase64(node["obfs-param"] ?? "")}` +
			`&protoparam=${toBase64(node["protocol-param"] ?? "")}` +
			`&remarks=${toBase64(name ?? "ssr")}`;
		return `ssr://${toBase64(source)}`;
	}

	return null;
}
