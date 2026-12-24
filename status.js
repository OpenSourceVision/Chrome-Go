/**
 * 维护 README.md 顶部的状态块：最近更新时间与可用节点数。
 * 仅替换 <!-- status:start --> ... <!-- status:end --> 之间的内容，其余文档不动。
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const README = path.join(ROOT, "README.md");
const STATUS_RE = /(<!-- status:start -->)[\s\S]*?(<!-- status:end -->)/;

/** 生成北京时间（UTC+8）时间戳 YYYY-MM-DD HH:mm。 */
export function beijingTimestamp(date = new Date()) {
	const d = new Date(date.getTime() + 8 * 3600 * 1000);
	const p = (n) => String(n).padStart(2, "0");
	return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** 生成状态行文本。 */
export function formatStatusLine(count, date = new Date()) {
	return `最近更新：${beijingTimestamp(date)} (UTC+8) · 可用节点：${count} 个`;
}

/** 更新 README 状态块；文件不存在时静默跳过。 */
export async function updateReadmeStatus(count, readmePath = README) {
	let text;
	try {
		text = await readFile(readmePath, "utf8");
	} catch {
		return false;
	}
	const block = `<!-- status:start -->\n${formatStatusLine(count)}\n<!-- status:end -->`;
	const next = STATUS_RE.test(text) ? text.replace(STATUS_RE, block) : `${block}\n\n${text}`;
	await writeFile(readmePath, next, "utf8");
	return true;
}
