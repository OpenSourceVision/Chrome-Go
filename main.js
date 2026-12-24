/**
 * 纯 Node 入口：采集上游节点，生成三种订阅/配置文件到 outputs/。
 * 由 GitHub Actions 每天定时运行，也可本地执行：npm start
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { collectNodes } from "./common.js";
import { renderUri, renderClash, renderSingbox } from "./render.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, "outputs");

async function main() {
	const nodes = await collectNodes();
	console.log(`采集到 ${nodes.length} 个节点`);
	if (!nodes.length) {
		throw new Error("未采集到任何节点，终止写入以避免清空订阅文件");
	}

	await mkdir(OUT, { recursive: true });
	const files = [
		["uri.txt", renderUri(nodes)],
		["clash.yaml", renderClash(nodes)],
		["singbox.json", renderSingbox(nodes)],
	];
	for (const [name, content] of files) {
		await writeFile(path.join(OUT, name), content, "utf8");
		console.log(`生成 outputs/${name} (${content.length} 字符)`);
	}
}

main().catch((err) => {
	console.error("生成失败:", err);
	process.exit(1);
});
