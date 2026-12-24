import yaml from "js-yaml";
import { nodeToUri, toNumber } from "./common.js";

/** 通用订阅：Base64 编码的 URI 列表（每行一条）。 */
export function renderUri(nodes) {
	const lines = nodes.map(nodeToUri).filter(Boolean);
	const bytes = new TextEncoder().encode(lines.join("\n"));
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/** Clash 配置（YAML）：节点按落地国家命名，含节点选择与自动选择分组。 */
export function renderClash(nodes) {
	const proxies = nodes.filter((n) => n.type !== "naive");
	const names = proxies.map((p) => p.name);

	const config = {
		port: 7890,
		"allow-lan": true,
		mode: "rule",
		"log-level": "info",
		"unified-delay": true,
		"global-client-fingerprint": "chrome",
		dns: {
			enable: true,
			listen: ":53",
			ipv6: true,
			"enhanced-mode": "fake-ip",
			"fake-ip-range": "198.18.0.1/16",
			"default-nameserver": ["223.5.5.5", "8.8.8.8"],
			nameserver: ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"],
			fallback: ["https://1.0.0.1/dns-query", "tls://dns.google"],
			"fallback-filter": {
				geoip: true,
				"geoip-code": "CN",
				ipcidr: ["240.0.0.0/4"],
			},
		},
		proxies,
		"proxy-groups": [
			{
				name: "节点选择",
				type: "select",
				proxies: ["自动选择", "DIRECT", ...names],
			},
			{
				name: "自动选择",
				type: "url-test",
				url: "http://www.gstatic.com/generate_204",
				interval: 300,
				tolerance: 50,
				proxies: names,
			},
		],
		rules: [
			"DOMAIN,clash.razord.top,DIRECT",
			"DOMAIN,yacd.haishan.me,DIRECT",
			"GEOIP,LAN,DIRECT",
			"GEOIP,CN,DIRECT",
			"MATCH,节点选择",
		],
	};

	return yaml.dump(config, {
		lineWidth: -1,
		noRefs: true,
		quotingType: '"',
		forceQuotes: false,
	});
}

/** 把统一节点转换为 JSON 配置的 outbound 对象；不支持的类型返回 null。 */
function toOutbound(node) {
	const { type, server, port, name } = node;
	const base = { type, tag: name, server, server_port: Number(port) };

	if (type === "hysteria") {
		return {
			...base,
			up_mbps: toNumber(node.up),
			down_mbps: toNumber(node.down),
			auth_str: node.auth_str ?? "",
			obfs: node.obfs ?? "",
			network: "udp",
			tls: {
				enabled: true,
				server_name: node.sni ?? "",
				alpn: node.alpn?.length ? node.alpn : ["h3"],
				insecure: node["skip-cert-verify"] ?? true,
			},
		};
	}

	if (type === "hysteria2") {
		const tls = {
			enabled: true,
			server_name: node.sni ?? "",
			insecure: node["skip-cert-verify"] ?? true,
		};
		const outbound = { ...base, password: node.password ?? "", tls };
		if (node.obfs) outbound.obfs = { type: node.obfs, password: node["obfs-password"] ?? "" };
		return outbound;
	}

	if (type === "vless" || type === "vmess") {
		const outbound = { ...base, uuid: node.uuid ?? "" };
		if (type === "vless" && node.flow) outbound.flow = node.flow;
		if (type === "vmess") {
			outbound.security = node.cipher ?? "auto";
			outbound.alter_id = node.alterId ?? 0;
		}
		if (node.tls) {
			const tls = {
				enabled: true,
				server_name: node.servername ?? "",
				insecure: node["skip-cert-verify"] ?? true,
			};
			if (node["client-fingerprint"]) {
				tls.utls = { enabled: true, fingerprint: node["client-fingerprint"] };
			}
			outbound.tls = tls;
		}
		const reality = node["reality-opts"];
		if (reality?.["public-key"]) {
			outbound.tls = { ...(outbound.tls || { enabled: true }), enabled: true };
			outbound.reality = {
				enabled: true,
				public_key: reality["public-key"],
				short_id: reality["short-id"] ?? "",
			};
		}
		const network = node.network ?? "tcp";
		if (network === "ws") {
			const ws = node["ws-opts"] ?? {};
			const transport = { type: "ws" };
			if (ws.path) transport.path = ws.path;
			const host = ws.headers?.host ?? ws.headers?.Host;
			if (host) transport.headers = { Host: host };
			outbound.transport = transport;
		} else if (network === "grpc") {
			outbound.transport = {
				type: "grpc",
				service_name: node["grpc-opts"]?.["rpc-service-name"] ?? "",
			};
		}
		return outbound;
	}

	if (type === "tuic") {
		return {
			...base,
			uuid: node.uuid ?? "",
			password: node.password ?? "",
			congestion_control: node["congestion-controller"] ?? "bbr",
			udp_relay_mode: node["udp-relay-mode"] ?? "native",
			tls: {
				enabled: true,
				server_name: node.sni ?? "",
				alpn: node.alpn?.length ? node.alpn : ["h3"],
				insecure: node["skip-cert-verify"] ?? true,
			},
		};
	}

	if (type === "ss") {
		return { ...base, type: "shadowsocks", method: node.cipher ?? "", password: node.password ?? "" };
	}

	return null;
}

/** sing-box 配置（JSON）：含 mixed 入站、节点选择/自动选择/DIRECT/BLOCK。 */
export function renderSingbox(nodes) {
	const outbounds = nodes.map(toOutbound).filter(Boolean);
	const tags = outbounds.map((o) => o.tag);

	const config = {
		log: { level: "info", timestamp: true },
		dns: {
			servers: [
				{ tag: "remote", address: "https://1.1.1.1/dns-query", detour: "节点选择" },
				{ tag: "local", address: "https://doh.pub/dns-query", detour: "DIRECT" },
			],
			final: "remote",
		},
		inbounds: [
			{ type: "mixed", tag: "mixed-in", listen: "0.0.0.0", listen_port: 2080 },
		],
		outbounds: [
			...outbounds,
			{
				type: "selector",
				tag: "节点选择",
				outbounds: ["自动选择", "DIRECT", ...tags],
				default: "自动选择",
			},
			{
				type: "urltest",
				tag: "自动选择",
				outbounds: tags,
				url: "http://www.gstatic.com/generate_204",
				interval: "5m",
				tolerance: "50ms",
			},
			{ type: "direct", tag: "DIRECT" },
			{ type: "block", tag: "BLOCK" },
		],
		route: {
			rules: [
				{ ip_is_private: true, outbound: "DIRECT" },
				{ domain_suffix: ["clash.razord.top", "yacd.haishan.me"], outbound: "DIRECT" },
			],
			final: "节点选择",
			auto_detect_interface: true,
		},
	};

	return JSON.stringify(config, null, 2);
}
