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

/** Clash 配置（YAML）：仅输出节点列表（proxies），不含其他配置内容。 */
export function renderClash(nodes) {
	const proxies = nodes
		.filter((n) => n.type !== "naive")
		.map((n) => {
			// mihomo 要求 hysteria 具备 up/down 数值字段，缺省时回退默认值
			if (n.type === "hysteria") {
				return {
					...n,
					up: toNumber(n.up) || 100,
					down: toNumber(n.down) || 100,
				};
			}
			return n;
		});
	return yaml.dump({ proxies }, {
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
			up_mbps: toNumber(node.up) || 100,
			down_mbps: toNumber(node.down) || 100,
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
		// sing-box 的 V2Ray Transport 不含 xhttp，vless 也无 encryption 字段；
		// 这类节点在 sing-box 中无法表达，跳过以免产出内核拒绝的配置。
		if (node.network === "xhttp" || (node.encryption && node.encryption !== "none")) return null;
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
			// sing-box 规定 reality 属于 tls.reality，而非出站顶层字段
			outbound.tls = {
				...(outbound.tls || {}),
				enabled: true,
				reality: {
					enabled: true,
					public_key: reality["public-key"],
					short_id: reality["short-id"] ?? "",
				},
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
				service_name: node["grpc-opts"]?.["grpc-service-name"] ?? node["grpc-opts"]?.["rpc-service-name"] ?? "",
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

/** sing-box 配置（JSON）：仅输出节点列表（outbounds），不含其他配置内容。 */
export function renderSingbox(nodes) {
	const outbounds = nodes.map(toOutbound).filter(Boolean);
	return JSON.stringify({ outbounds }, null, 2);
}
