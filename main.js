/**
 * 纯 Node 入口：两阶段管线
 *   1) 采集全量节点 → 落盘到 nodes/uri.txt（明文 URI，每行一条，作为后续加工输入）
 *   2) 用 mihomo 内核测活并获取落地国家 → 仅对存活节点一次性命名 → 生成 outputs/ 三格式
 *
 * 支持 MERGE_PREVIOUS=1：把本次测活结果与 .alive-cache.json 中的历史存活按节点身份
 * 取并集（本次优先），用于「直连测活 IPv4 + WARP 测活 IPv6」两次运行合并，避免 WARP
 * 全局接管导致原有 IPv4 节点丢失。缓存仅在同一 workflow 运行内传递，不跨运行持久化。
 *
 * 由 GitHub Actions 每天定时运行，也可本地执行：npm start
 */
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { collectRawNodes, nameAliveNodes, mergeAliveEntries, nodeToUri } from "./common.js";
import { renderUri, renderClash, renderSingbox } from "./render.js";
import { ensureKernel } from "./kernel.js";
import { probeNodes } from "./probe.js";
import { updateReadmeStatus } from "./status.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const NODES_DIR = path.join(ROOT, "nodes");
const OUT = path.join(ROOT, "outputs");
const ALIVE_CACHE = path.join(ROOT, ".alive-cache.json");

async function readAliveCache() {
	try {
		const raw = JSON.parse(await readFile(ALIVE_CACHE, "utf8"));
		return Array.isArray(raw) ? raw : [];
	} catch {
		return [];
	}
}

async function main() {
	const mergePrevious = process.env.MERGE_PREVIOUS === "1";

	// 阶段一：采集全量节点并落盘为单一格式文本
	const raw = await collectRawNodes();
	console.log(`采集到 ${raw.length} 个原始节点`);
	if (!raw.length) {
		throw new Error("未采集到任何节点，终止运行");
	}
	await mkdir(NODES_DIR, { recursive: true });
	const allUri = raw.map((n) => nodeToUri(n)).filter(Boolean).join("\n") + "\n";
	await writeFile(path.join(NODES_DIR, "uri.txt"), allUri, "utf8");
	console.log(`已保存全部节点到 nodes/uri.txt (${raw.length} 条)`);

	// 阶段二：内核测活 + 落地国家
	const kernel = await ensureKernel();
	const alive = await probeNodes(raw, kernel);
	console.log(`本次测活存活 ${alive.length} / ${raw.length} 个节点`);

	let entries = alive.map((a) => ({ node: a.node, countryCode: a.countryCode }));
	if (mergePrevious) {
		const previous = await readAliveCache();
		entries = mergeAliveEntries(previous, entries);
		console.log(`合并历史存活后共 ${entries.length} 个节点（此前 ${previous.length}）`);
	}
	await writeFile(ALIVE_CACHE, JSON.stringify(entries), "utf8");

	if (!entries.length) {
		console.log("存活数为 0，不改动 outputs/");
		return;
	}

	// 仅对存活节点一次性命名（稳定排序后按国家独立编号）
	const named = nameAliveNodes(entries);
	await mkdir(OUT, { recursive: true });
	const files = [
		["uri.txt", renderUri(named)],
		["clash.yaml", renderClash(named)],
		["singbox.json", renderSingbox(named)],
	];
	for (const [name, content] of files) {
		await writeFile(path.join(OUT, name), content, "utf8");
		console.log(`生成 outputs/${name} (${content.length} 字符)`);
	}
	await updateReadmeStatus(named.length);
	console.log(`已更新 README 状态：可用节点 ${named.length} 个`);
}

main().catch((err) => {
	console.error("生成失败:", err);
	process.exit(1);
});
