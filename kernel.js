/**
 * mihomo 内核管理：仅使用正式版（/releases/latest，自动排除 prerelease）。
 * 每次项目运行时检查是否有新版本，有则下载对应平台的 compatible 构建覆盖 mihomo/ 目录。
 * 本地已存在且与最新版本一致时直接复用，不做无谓下载。
 */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { createGunzip, inflateRawSync } from "node:zlib";
import { chmod } from "node:fs/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const KERNEL_DIR = path.join(ROOT, "mihomo");
const LATEST_API = "https://api.github.com/repos/MetaCubeX/mihomo/releases/latest";
const REQUEST_TIMEOUT_MS = 30000;
const USER_AGENT = "Chrome-Go/1.0";

/** 根据运行平台返回内核文件名、资产匹配正则与解压方式。 */
export function platformSpec(platform = process.platform, arch = process.arch) {
	if (arch !== "amd64" && arch !== "x64") {
		throw new Error(`暂不支持架构 ${arch}，仅支持 amd64/x64`);
	}
	if (platform === "win32") {
		return {
			binName: "mihomo.exe",
			assetRe: /^mihomo-windows-amd64-compatible-.*\.zip$/,
			format: "zip",
		};
	}
	if (platform === "linux") {
		return { binName: "mihomo", assetRe: /^mihomo-linux-amd64-compatible-.*\.gz$/, format: "gz" };
	}
	if (platform === "darwin") {
		return { binName: "mihomo", assetRe: /^mihomo-darwin-amd64-compatible-.*\.gz$/, format: "gz" };
	}
	throw new Error(`暂不支持平台 ${platform}`);
}

/** 获取本地内核版本字符串（如 v1.19.35），不存在或不可执行时返回空。 */
export function localVersion(binPath) {
	try {
		const r = spawnSync(binPath, ["-v"], { encoding: "utf8", timeout: 10000, windowsHide: true });
		if (r.status !== 0 || !r.stdout) return "";
		const m = r.stdout.match(/v(\d+\.\d+\.\d+)/);
		return m ? `v${m[1]}` : "";
	} catch {
		return "";
	}
}

/** 查询最新正式版信息 { tag, asset }。 */
async function fetchLatest(spec) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(LATEST_API, {
			headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
			signal: controller.signal,
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const info = await response.json();
		const asset = (info.assets || []).find((a) => spec.assetRe.test(a.name) && !a.prerelease);
		if (!asset) throw new Error(`未找到匹配资产 ${spec.assetRe}`);
		return { tag: info.tag_name, name: asset.name, url: asset.browser_download_url };
	} finally {
		clearTimeout(timer);
	}
}

/** 从 zip 缓冲区中提取第一个 .exe 文件（兼容 store 与 deflate）。 */
function extractExeFromZip(buffer) {
	let off = 0;
	while (off + 30 <= buffer.length) {
		if (buffer.readUInt32LE(off) !== 0x04034b50) break;
		const method = buffer.readUInt16LE(off + 8);
		const compSize = buffer.readUInt32LE(off + 18);
		const nameLen = buffer.readUInt16LE(off + 26);
		const extraLen = buffer.readUInt16LE(off + 28);
		const name = buffer.subarray(off + 30, off + 30 + nameLen).toString("utf8");
		const dataStart = off + 30 + nameLen + extraLen;
		if (/\.exe$/i.test(name)) {
			const data = buffer.subarray(dataStart, dataStart + compSize);
			return method === 0 ? data : inflateRawSync(data);
		}
		off = dataStart + compSize;
	}
	throw new Error("zip 中未找到 .exe 文件");
}

/** 下载并解压内核到临时文件，成功后再原子替换目标文件。 */
async function downloadAndInstall(latest, spec, binPath) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 180000);
	let archive;
	try {
		const response = await fetch(latest.url, {
			headers: { "User-Agent": USER_AGENT },
			signal: controller.signal,
		});
		if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`);
		archive = Buffer.from(await response.arrayBuffer());
	} finally {
		clearTimeout(timer);
	}

	let binary;
	if (spec.format === "zip") {
		binary = extractExeFromZip(archive);
	} else {
		const chunks = [];
		for await (const chunk of Readable.from(archive).pipe(createGunzip())) chunks.push(chunk);
		binary = Buffer.concat(chunks);
	}

	await mkdir(KERNEL_DIR, { recursive: true });
	const tmp = `${binPath}.tmp`;
	try {
		await writeFile(tmp, binary);
		if (spec.format === "gz") {
			await chmod(tmp, 0o755);
		}
		await rename(tmp, binPath);
	} catch (error) {
		await unlink(tmp).catch(() => {});
		throw error;
	}
	await writeFile(path.join(KERNEL_DIR, "version.json"), JSON.stringify({ tag: latest.tag, asset: latest.name, ts: Date.now() }, null, 2));
	console.log(`内核已更新到 ${latest.tag} (${spec.binName}, ${binary.length} 字节)`);
}

/**
 * 确保内核存在且为最新正式版，返回可执行文件路径。
 * 网络异常时回退到本地已有内核（若存在），避免阻塞主流程。
 */
export async function ensureKernel({ allowDownload = true } = {}) {
	const spec = platformSpec();
	const binPath = path.join(KERNEL_DIR, spec.binName);
	const current = localVersion(binPath);

	let latest;
	try {
		latest = await fetchLatest(spec);
	} catch (error) {
		console.error(`检查内核新版本失败: ${error}`);
		if (current) {
			console.log(`沿用本地内核 ${current}`);
			return binPath;
		}
		throw error;
	}

	if (current && current === latest.tag) {
		console.log(`内核已是最新正式版 ${current}`);
		return binPath;
	}
	if (!allowDownload) {
		if (current) return binPath;
		throw new Error("本地无内核且已禁用下载");
	}
	console.log(`内核版本 ${current || "无"} → ${latest.tag}，开始下载 ${latest.name}`);
	await downloadAndInstall(latest, spec, binPath);
	return binPath;
}

/** 读取本地 version.json（供诊断 / 测试）。 */
export async function readVersionFile() {
	try {
		return JSON.parse(await readFile(path.join(KERNEL_DIR, "version.json"), "utf8"));
	} catch {
		return null;
	}
}
