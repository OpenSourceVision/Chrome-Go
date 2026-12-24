/**
 * 使用 mihomo 内核对节点测活并获取落地 IP / 国家。
 *
 * 原理：单一 mixed 入站 + 一个 selector 策略组（PROBE）包含全部候选节点，
 * 测活时依次 PUT /proxies/PROBE 切换选中节点，再经入站访问 Cloudflare 的
 * cdn-cgi/trace，由回显的 ip= 与 loc= 同时判定「存活」「落地 IP」「归属国家」。
 * 这样无需为每个节点开独立入站，配置规模与节点数解耦。
 *
 * 若 trace 被个别节点屏蔽，则用 external-controller 的 /proxies/{tag}/delay
 * 兜底验证连通性，并对该节点 server 回退查询 GeoIP。
 */
import { spawn, execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { lookupCountries } from "./common.js";

const TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace";
const DELAY_URL = "http://www.gstatic.com/generate_204";
const CURL_TIMEOUT_S = 10;
const CONTROLLER_TIMEOUT_MS = 15000;

export const PROBE_GROUP = "测活出口";

/** 将统一节点转换为 mihomo proxy 对象（本身就是 Clash 风格字段）。 */
function toMihomoProxy(node, tag) {
	const proxy = { ...node, name: tag };
	delete proxy.proxy; // naive 专有字段，mihomo 不使用
	if (proxy.type === "hysteria") {
		// mihomo 要求 hysteria 具备 up/down 数值字段
		proxy.up = Number(proxy.up) || 100;
		proxy.down = Number(proxy.down) || 100;
	}
	return proxy;
}

/**
 * 构造探测配置：单 mixed 入站 + selector 策略组。
 * 返回 { config, entries, controllerPort, mixedPort }，
 * entries 为 [{ node, tag }]。
 */
export function buildProbeConfig(nodes, { controllerPort = 19090, mixedPort = 21098 } = {}) {
	const usable = nodes.filter((n) => n && n.type && n.type !== "naive");
	const proxies = usable.map((node, i) => toMihomoProxy(node, `p-${i}`));
	const entries = usable.map((node, i) => ({ node, tag: `p-${i}` }));
	const config = {
		"mixed-port": mixedPort,
		"external-controller": `127.0.0.1:${controllerPort}`,
		"external-ui": "",
		mode: "rule",
		"log-level": "error",
		ipv6: true,
		proxies,
		"proxy-groups": [{ name: PROBE_GROUP, type: "select", proxies: proxies.map((p) => p.name) }],
		rules: [`MATCH,${PROBE_GROUP}`],
	};
	return { config: yaml.dump(config, { lineWidth: -1, noRefs: true }), entries, controllerPort, mixedPort };
}

/** 解析 cdn-cgi/trace 文本，返回 { ip, loc }；无效返回 null。 */
export function parseTrace(text) {
	if (!text || typeof text !== "string") return null;
	const map = {};
	for (const line of text.split(/\r?\n/)) {
		const idx = line.indexOf("=");
		if (idx > 0) map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
	}
	if (!map.ip || !/^[A-Za-z0-9.:]+$/.test(map.ip)) return null;
	return { ip: map.ip, loc: map.loc || "" };
}

/** 等待 mihomo external-controller 就绪。 */
async function waitController(port, child) {
	const deadline = Date.now() + CONTROLLER_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) throw new Error(`mihomo 提前退出，code=${child.exitCode}`);
		try {
			const r = await fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(1500) });
			if (r.ok) return;
		} catch {
			// 尚未就绪
		}
		await new Promise((r) => setTimeout(r, 200));
	}
	throw new Error("等待 mihomo 控制接口超时");
}

/** 切换 selector 策略组到指定节点。 */
async function switchGroup(controllerPort, tag) {
	const r = await fetch(`http://127.0.0.1:${controllerPort}/proxies/${encodeURIComponent(PROBE_GROUP)}`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name: tag }),
		signal: AbortSignal.timeout(3000),
	});
	if (!r.ok) throw new Error(`切换出口失败 HTTP ${r.status}`);
}

/** 经 mixed 入站访问 trace，返回 { ip, loc, delayMs } 或 null。 */
function curlTrace(mixedPort) {
	return new Promise((resolve) => {
		const start = Date.now();
		const args = ["-sS", "-m", String(CURL_TIMEOUT_S), "--noproxy", "", "-x", `http://127.0.0.1:${mixedPort}`, TRACE_URL];
		if (process.platform === "win32") args.splice(1, 0, "--ssl-no-revoke"); // Windows Schannel 经代理需跳过吊销检查
		execFile("curl", args, { timeout: (CURL_TIMEOUT_S + 3) * 1000, windowsHide: true }, (error, stdout) => {
			if (error) return resolve(null);
			const trace = parseTrace(stdout);
			if (!trace) return resolve(null);
			resolve({ ...trace, delayMs: Date.now() - start });
		});
	});
}

/** 通过控制接口查询单节点延迟（毫秒），失败返回 null。 */
async function queryDelay(controllerPort, tag) {
	try {
		const url = `http://127.0.0.1:${controllerPort}/proxies/${encodeURIComponent(tag)}/delay?url=${encodeURIComponent(DELAY_URL)}&timeout=5000`;
		const r = await fetch(url, { signal: AbortSignal.timeout(7000) });
		if (!r.ok) return null;
		const data = await r.json();
		return typeof data.delay === "number" ? data.delay : null;
	} catch {
		return null;
	}
}

/**
 * 对全部节点测活，返回存活条目数组：
 * [{ node, countryCode, landingIp, delayMs, via }]
 * 顺序与输入一致（调用方应保证输入已稳定排序）。
 */
export async function probeNodes(nodes, kernelPath) {
	const workDir = await mkdtemp(path.join(tmpdir(), "chromego-probe-"));
	const { config, entries, controllerPort, mixedPort } = buildProbeConfig(nodes);
	if (!entries.length) {
		await rm(workDir, { recursive: true, force: true });
		return [];
	}

	const configPath = path.join(workDir, "config.yaml");
	await writeFile(configPath, config, "utf8");

	const child = spawn(kernelPath, ["-f", configPath, "-d", workDir], {
		windowsHide: true,
		stdio: ["ignore", "ignore", "pipe"],
	});
	let stderr = "";
	child.stderr?.on("data", (chunk) => {
		stderr = (stderr + chunk).slice(-2000);
	});

	try {
		await waitController(controllerPort, child);
		const probed = [];
		for (const entry of entries) {
			let result = null;
			try {
				await switchGroup(controllerPort, entry.tag);
				const trace = await curlTrace(mixedPort);
				if (trace) {
					result = { ...entry, countryCode: trace.loc, landingIp: trace.ip, delayMs: trace.delayMs, via: "trace" };
				}
			} catch {
				// 切换失败则走 delay 兜底
			}
			if (!result) {
				const delay = await queryDelay(controllerPort, entry.tag);
				if (delay !== null) {
					result = { ...entry, countryCode: "", landingIp: "", delayMs: delay, via: "delay" };
				}
			}
			if (result) probed.push(result);
		}

		// trace 成功者已带国家；仅 delay 兜底者按 server 回退 GeoIP
		const fallbackHosts = probed.filter((a) => a.via === "delay").map((a) => a.node.server);
		if (fallbackHosts.length) {
			const geo = await lookupCountries(fallbackHosts);
			for (const a of probed) {
				if (a.via === "delay") a.countryCode = geo.get(a.node.server) || "";
			}
		}
		return probed;
	} finally {
		try {
			child.kill("SIGKILL");
		} catch {
			// 忽略
		}
		await rm(workDir, { recursive: true, force: true }).catch(() => {});
	}
}
