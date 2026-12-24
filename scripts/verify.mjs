// 本地验证：用 mock 上游与 mock GeoIP 校验纯 Node 版的采集、命名与三种输出。
// 运行：npm run check

import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import yaml from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (file) => import(pathToFileURL(path.join(ROOT, file)).href);
process.env.NO_GEOIP_CACHE = "1"; // 避免 mock 结果污染真实缓存

// ---------- mock 上游数据 ----------
const FIXTURES = {
	hysteria: {
		server: "1.2.3.4:48089",
		up_mbps: 50,
		down_mbps: 80,
		auth_str: "auth123",
		server_name: "example.com",
		alpn: "h3",
		protocol: "udp",
	},
	hysteria2: {
		server: "5.6.7.8:443",
		auth: "pass word",
		tls: { sni: "hy2.example.com", insecure: true },
	},
	xray: {
		outbounds: [
			{
				protocol: "vless",
				settings: { vnext: [{ address: "9.9.9.9", port: 443, users: [{ id: "uuid-1", encryption: "none" }] }] },
				streamSettings: {
					network: "ws",
					security: "tls",
					tlsSettings: { serverName: "ws.example.com", fingerprint: "chrome" },
					wsSettings: { path: "/ws", headers: { Host: "ws.example.com" } },
				},
			},
		],
	},
	singbox: {
		outbounds: [
			{
				type: "hysteria",
				server: "10.10.10.10",
				server_port: 8443,
				up_mbps: 30,
				down_mbps: 60,
				auth_str: "sb",
				tls: { server_name: "sb.example.com", alpn: ["h3"], insecure: true },
			},
		],
	},
	clash: [
		"proxies:",
		"  - name: c1",
		"    type: hysteria2",
		"    server: 11.11.11.11",
		"    port: 443",
		"    password: p1",
		"    sni: c1.example.com",
		"  - name: c2",
		"    type: vless",
		"    server: 9.9.9.9",
		"    port: 443",
		"    uuid: uuid-1",
		"    network: ws",
		"    tls: true",
		"    servername: ws.example.com",
		"    ws-opts:",
		"      path: /ws",
		"      headers:",
		"        host: ws.example.com",
		"  - name: c3",
		"    type: ss",
		"    server: 13.13.13.13",
		"    port: 8388",
		"    cipher: aes-256-gcm",
		"    password: sp1",
		"  - name: c4",
		"    type: vmess",
		"    server: 14.14.14.14",
		"    port: 443",
		"    uuid: u4",
		"    alterId: 0",
		"    network: ws",
		"    tls: true",
		"    servername: v4.example.com",
		"    ws-opts:",
		"      path: /v",
		"      headers:",
		"        host: v4.example.com",
		"  - name: c5",
		"    type: tuic",
		"    server: 2001:db8::1",
		"    port: 443",
		"    uuid: u5",
		"    password: p5",
		"    sni: t5.example.com",
		"    alpn: [h3]",
		"",
	].join("\n"),
	naive: { proxy: "https://user:pass@naive.example.com" },
};

const GEOIP = {
	"1.2.3.4": "US",
	"11.11.11.11": "US",
	"5.6.7.8": "JP",
	"9.9.9.9": "US",
	"10.10.10.10": "HK",
	"13.13.13.13": "SG",
	"14.14.14.14": "DE",
	"2001:db8::1": "US",
	"naive.example.com": "JP",
};

globalThis.fetch = async (url, options = {}) => {
	const u = String(url);
	if (u.includes("ip-api.com/batch")) {
		const hosts = JSON.parse(options.body || "[]");
		return Response.json(
			hosts.map((query) => ({
				query,
				status: GEOIP[query] ? "success" : "fail",
				countryCode: GEOIP[query] || "",
			}))
		);
	}
	if (u.includes("clash.meta2") || u.includes("/quick/")) return new Response(FIXTURES.clash, { status: 200 });
	if (u.includes("hysteria2")) return Response.json(FIXTURES.hysteria2);
	if (u.includes("hysteria")) return Response.json(FIXTURES.hysteria);
	if (u.includes("xray")) return Response.json(FIXTURES.xray);
	if (u.includes("singbox")) return Response.json(FIXTURES.singbox);
	if (u.includes("naiveproxy")) return Response.json(FIXTURES.naive);
	return new Response("not found", { status: 404 });
};

let failures = 0;
function check(name, condition, detail = "") {
	if (condition) console.log(`  PASS  ${name}`);
	else {
		failures += 1;
		console.error(`  FAIL  ${name} ${detail}`);
	}
}
const b64decode = (s) => Buffer.from(s, "base64").toString("utf8");

const common = await load("common.js");
const render = await load("render.js");

// 测试辅助：采集全部节点并按 server 的 GeoIP 结果命名（生产管线使用 collectRawNodes + 测活 + nameAliveNodes）。
async function collectNodes() {
	const raw = await common.collectRawNodes();
	const countries = await common.lookupCountries(raw.map((n) => n.server));
	return common.nameAliveNodes(raw.map((node) => ({ node, countryCode: countries.get(node.server) || "" })));
}

console.log("\n== 源与命名 ==");
check("包含深层 PAC/ipp 目录源", common.SOURCES.some((s) => s.url.includes("backup/img/1/2/ipp/hysteria/")));
check("包含深层 xray 1-4 源", ["1", "2", "3", "4"].every((n) => common.SOURCES.some((s) => s.url.includes(`backup/img/1/2/ipp/xray/${n}/config.json`))));
check("源总数合理", common.SOURCES.length <= 50, `sources=${common.SOURCES.length}`);

const nodes = await collectNodes();
check("节点非空", nodes.length > 0, `len=${nodes.length}`);
check("命名格式符合 国旗+国家+两位序号", nodes.every((n) => /\S \S+ \d{2}$/.test(n.name)), nodes.map((n) => n.name).join("; "));
check("美国节点按 01/02 递增", (() => {
	const us = nodes.filter((n) => n.name.startsWith("\u{1F1FA}\u{1F1F8} 美国"));
	return us.length >= 2 && us[0].name.endsWith(" 01") && us[1].name.endsWith(" 02");
})());
check("香港节点命名含中国香港", nodes.some((n) => n.name.includes("中国香港")));
check("去重生效", new Set(nodes.map((n) => JSON.stringify([n.type, n.server, n.port, n.uuid]))).size === nodes.length);
check("节点名全局唯一", new Set(nodes.map((n) => n.name)).size === nodes.length);

console.log("\n== renderUri (uri.txt) ==");
const uriText = render.renderUri(nodes);
const lines = b64decode(uriText).split("\n").filter(Boolean);
check("输出为有效 Base64", /^[A-Za-z0-9+/=]+$/.test(uriText));
check("每条都是 URI scheme 或 Base64 串", lines.every((l) => /^([a-z0-9+.-]+:\/\/|[A-Za-z0-9+/=]+$)/i.test(l)));
check("hysteria 用现代参数", lines.some((l) =>
	l.startsWith("hysteria://1.2.3.4:48089?") && l.includes("security=tls") &&
	l.includes("allowInsecure=true") && l.includes("sni=example.com") && !l.includes("peer=")
));
check("hysteria2 含 security=tls & alpn=h3", lines.some((l) =>
	l.startsWith("hysteria2://") && l.includes("@5.6.7.8:443?") &&
	l.includes("security=tls") && l.includes("allowInsecure=true") && l.includes("alpn=h3")
));
check("tuic IPv6 主机带方括号", lines.some((l) => l.startsWith("tuic://") && l.includes("@[2001:db8::1]:443?")));
check("无 undefined 泄漏", !b64decode(uriText).includes("undefined"));

console.log("\n== renderClash (clash.yaml) ==");
const yamlText = render.renderClash(nodes);
let ycfg;
try {
	ycfg = yaml.load(yamlText);
} catch (error) {
	failures += 1;
	console.error(`  FAIL  YAML 解析失败: ${error.message}`);
}
if (ycfg) {
	check("仅含 proxies 键", Object.keys(ycfg).length === 1 && Array.isArray(ycfg.proxies));
	check("proxies 为非空数组", Array.isArray(ycfg.proxies) && ycfg.proxies.length > 0);
	check("节点字段完整", ycfg.proxies.every((p) => p.name && p.type && p.server && p.port));
	check("节点名符合重命名格式", ycfg.proxies.every((p) => /\S \S+ \d{2}$/.test(p.name)));
	check("hysteria 带宽为数值", ycfg.proxies.filter((p) => p.type === "hysteria").every((p) => typeof p.up === "number" && typeof p.down === "number"));
}
const clashNoBw = yaml.load(render.renderClash([{ type: "hysteria", server: "1.2.3.4", port: 443, auth_str: "a", name: "测试" }]));
check("hysteria 缺省带宽回退数值", clashNoBw.proxies[0].up === 100 && clashNoBw.proxies[0].down === 100);

console.log("\n== renderSingbox (singbox.json) ==");
let jcfg;
try {
	jcfg = JSON.parse(render.renderSingbox(nodes));
} catch (error) {
	failures += 1;
	console.error(`  FAIL  JSON 解析失败: ${error.message}`);
}
if (jcfg) {
	check("仅含 outbounds 键", Object.keys(jcfg).length === 1 && Array.isArray(jcfg.outbounds));
	check("outbounds 为节点数组", jcfg.outbounds.length > 0 && jcfg.outbounds.every((o) => o.type && o.tag && o.server));
	check("hysteria 带宽已提取为数字", jcfg.outbounds.some((o) => o.type === "hysteria" && o.server === "1.2.3.4" && o.up_mbps === 50));
	check("ss 已转为 shadowsocks", jcfg.outbounds.some((o) => o.type === "shadowsocks" && o.method === "aes-256-gcm"));
	check("无 DIRECT / BLOCK / 策略组", !jcfg.outbounds.some((o) => ["direct", "block", "selector", "urltest"].includes(o.type)));
	check("hysteria 带宽为数值", jcfg.outbounds.filter((o) => o.type === "hysteria").every((o) => typeof o.up_mbps === "number" && typeof o.down_mbps === "number"));
	check("reality 位于 tls.reality 而非出站顶层", (() => {
		const vless = jcfg.outbounds.find((o) => o.type === "vless");
		return vless && !vless.reality && (!vless.tls || !vless.tls.reality || vless.tls.reality.public_key);
	})());
}

console.log("\n== sing-box 严格格式专项 ==");
const sbStrict = JSON.parse(render.renderSingbox([
	{
		type: "vless", server: "1.1.1.1", port: 443, uuid: "u1", name: "测试",
		tls: true, servername: "real.example.com", "client-fingerprint": "chrome",
		"reality-opts": { "public-key": "pk123", "short-id": "abcd" },
		network: "grpc", "grpc-opts": { "grpc-service-name": "TunService" },
	},
	{ type: "hysteria", server: "2.2.2.2", port: 443, auth_str: "a", name: "无带宽" },
]));
const vlessOut = sbStrict.outbounds[0];
check("vless 出站无顶层 reality", !("reality" in vlessOut));
check("vless reality 位于 tls.reality", vlessOut.tls?.reality?.public_key === "pk123" && vlessOut.tls.reality.short_id === "abcd");
check("vless tls.enabled 为 true", vlessOut.tls?.enabled === true);
check("vless grpc service_name 正确读取", vlessOut.transport?.type === "grpc" && vlessOut.transport.service_name === "TunService");
check("hysteria 缺省带宽回退数值", typeof sbStrict.outbounds[1].up_mbps === "number" && typeof sbStrict.outbounds[1].down_mbps === "number");

const xhttpNode = {
	type: "vless", server: "2001:db8::14", port: 37783, uuid: "u-xhttp", name: "xhttp节点",
	tls: true, servername: "www.yahoo.com", "client-fingerprint": "chrome",
	"reality-opts": { "public-key": "pk", "short-id": "abcd" },
	encryption: "mlkem768x25519plus.native.0rtt.abc",
	network: "xhttp", "xhttp-opts": { path: "/OCrp5Ajs", mode: "auto" },
};
const xhttpUri = common.nodeToUri(xhttpNode);
check("xhttp URI 含 type=xhttp/path/mode/encryption", xhttpUri.includes("type=xhttp") && xhttpUri.includes("path=%2FOCrp5Ajs") && xhttpUri.includes("mode=auto") && xhttpUri.includes("encryption="));
const xhttpClash = yaml.load(render.renderClash([xhttpNode]));
check("xhttp Clash 含 xhttp-opts 与 encryption", xhttpClash.proxies[0].network === "xhttp" && xhttpClash.proxies[0]["xhttp-opts"].path === "/OCrp5Ajs" && !!xhttpClash.proxies[0].encryption);
const xhttpSb = JSON.parse(render.renderSingbox([xhttpNode]));
check("sing-box 跳过 xhttp/encryption 节点", xhttpSb.outbounds.length === 0);

console.log("\n== 稳定性 ==");
const nodes2 = await collectNodes();
check("两次采集节点名一致", JSON.stringify(nodes.map((n) => n.name)) === JSON.stringify(nodes2.map((n) => n.name)));

console.log("\n== 两阶段管线 ==");
const raw = await common.collectRawNodes();
check("collectRawNodes 不命名", raw.length > 0 && raw.every((n) => !n.name));
const named = common.nameAliveNodes(raw.slice(0, 2).map((n) => ({ node: n, countryCode: "US" })));
check("nameAliveNodes 按国家编号", named.length === 2 && named[0].name.endsWith(" 01") && named[1].name.endsWith(" 02"));

console.log("\n== 两次测活合并（直连 IPv4 + WARP IPv6） ==");
const ipv4Entry = { node: { type: "hysteria", server: "137.175.82.41", port: 45678, auth_str: "a" }, countryCode: "US" };
const ipv6Entry = { node: { type: "vless", server: "2001:bc8:32d7:302::14", port: 37783, uuid: "u-x" }, countryCode: "FR" };
const merged = common.mergeAliveEntries([ipv4Entry], [ipv6Entry]);
check("合并取并集保留 IPv4 + IPv6", merged.length === 2);
check("同一身份键按本次优先去重", (() => {
	const prev = { node: { ...ipv4Entry.node, servername: "old.example.com" }, countryCode: "US" };
	const cur = { node: { ...ipv4Entry.node, servername: "new.example.com" }, countryCode: "DE" };
	const m = common.mergeAliveEntries([prev], [cur]);
	return m.length === 1 && m[0].node.servername === "new.example.com" && m[0].countryCode === "DE";
})());
check("合并忽略空条目", common.mergeAliveEntries([null, ipv4Entry], [undefined, ipv6Entry]).length === 2);

const kernel = await load("kernel.js");
check("Windows 内核资产匹配正式版", kernel.platformSpec("win32", "x64").assetRe.test("mihomo-windows-amd64-compatible-v1.19.35.zip"));
check("Linux 内核资产匹配正式版", kernel.platformSpec("linux", "x64").assetRe.test("mihomo-linux-amd64-compatible-v1.19.35.gz"));
check("排除 alpha 预发布资产", !kernel.platformSpec("linux", "x64").assetRe.test("mihomo-linux-amd64-alpha-v1.19.35.gz"));

const probe = await load("probe.js");
check("parseTrace 解析 ip 与 loc", (() => {
	const t = probe.parseTrace("fl=123\nip=1.2.3.4\nloc=US\nts=1");
	return t && t.ip === "1.2.3.4" && t.loc === "US";
})());
check("parseTrace 拒绝无效文本", probe.parseTrace("garbage") === null);
const pcfg = probe.buildProbeConfig(raw.slice(0, 3));
check("探测配置含 selector 策略组与全部节点", (() => {
	const c = yaml.load(pcfg.config);
	const g = c["proxy-groups"].find((x) => x.name === probe.PROBE_GROUP);
	return c.proxies.length === 3 && g && g.proxies.length === 3 && c["mixed-port"] > 0;
})());

const status = await load("status.js");
check("状态行含北京时间与节点数", (() => {
	const line = status.formatStatusLine(7, new Date("2026-12-24T12:04:00Z"));
	return line.includes("2026-12-24 20:04") && line.includes("可用节点：7 个");
})());

console.log(failures === 0 ? "\n全部通过" : `\n失败 ${failures} 项`);
process.exit(failures === 0 ? 0 : 1);
