#!/usr/bin/env node
/**
 * GitHub Actions 辅助工具：自动复用本地 git 凭据调用认证 API，
 * 避免匿名请求 60 次/小时限流（认证后为 5000 次/小时）。
 * token 只从 git 凭据管理器读取，不打印、不落盘。
 *
 * 用法：
 *   node scripts/actions.mjs dispatch           手动触发 daily.yml
 *   node scripts/actions.mjs status [n]         查看最近 n 次运行（默认 5）
 *   node scripts/actions.mjs watch <runId>      等待指定运行完成（30s 间隔）
 *   node scripts/actions.mjs latest             等待最近一次运行完成
 */
import { execFileSync } from "node:child_process";

const REPO = "OpenSourceVision/Chrome-Go";
const WORKFLOW = "daily.yml";
const API = "https://api.github.com";

function getToken() {
	const out = execFileSync("git", ["credential", "fill"], {
		input: "protocol=https\nhost=github.com\n\n",
		encoding: "utf8",
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		stdio: ["pipe", "pipe", "ignore"],
	});
	const kv = Object.fromEntries(
		out.split(/\r?\n/).filter((l) => l.includes("=")).map((l) => {
			const i = l.indexOf("=");
			return [l.slice(0, i), l.slice(i + 1)];
		})
	);
	if (!kv.password) {
		throw new Error("未找到 git 凭据，请先配置凭据管理器或使用 gh auth login");
	}
	return kv.password;
}

async function api(endpoint, { method = "GET", body } = {}) {
	const res = await fetch(API + endpoint, {
		method,
		headers: {
			Authorization: `Bearer ${getToken()}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "chromego-actions-helper",
			...(body ? { "Content-Type": "application/json" } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	const remaining = res.headers.get("x-ratelimit-remaining");
	if (res.status === 403 && remaining === "0") {
		const resetMs = Number(res.headers.get("x-ratelimit-reset") || 0) * 1000;
		const waitSec = Math.max(0, Math.ceil((resetMs - Date.now()) / 1000));
		throw new Error(`API 限流已用尽，约 ${waitSec} 秒后重置（${new Date(resetMs).toISOString()}）`);
	}
	if (!res.ok) {
		throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
	}
	return { data: res.status === 204 ? null : await res.json(), remaining };
}

function printRuns(runs, remaining) {
	console.log(`剩余配额 ${remaining}；最近 ${runs.length} 次运行：`);
	for (const r of runs) {
		console.log(`  ${r.id}  ${r.head_sha.slice(0, 7)}  ${r.status}/${r.conclusion ?? "-"}  ${r.created_at}  ${r.display_title}`);
	}
}

async function watch(runId, intervalMs = 30000) {
	for (;;) {
		const { data, remaining } = await api(`/repos/${REPO}/actions/runs/${runId}`);
		console.log(`run ${runId}: ${data.status}/${data.conclusion ?? "-"}（剩余配额 ${remaining}）`);
		if (data.status === "completed") {
			console.log(`结论：${data.conclusion}`);
			return data.conclusion === "success" ? 0 : 1;
		}
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
}

const [cmd, arg] = process.argv.slice(2);
try {
	if (cmd === "dispatch") {
		const { remaining } = await api(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
			method: "POST",
			body: { ref: "main" },
		});
		console.log(`已触发 ${WORKFLOW} (main)，剩余配额 ${remaining}`);
	} else if (cmd === "status") {
		const n = Math.min(30, Math.max(1, Number(arg) || 5));
		const { data, remaining } = await api(`/repos/${REPO}/actions/runs?per_page=${n}`);
		printRuns(data.workflow_runs, remaining);
	} else if (cmd === "watch") {
		if (!arg) throw new Error("用法：node scripts/actions.mjs watch <runId>");
		process.exitCode = await watch(arg);
	} else if (cmd === "latest") {
		const { data } = await api(`/repos/${REPO}/actions/runs?per_page=1`);
		const run = data.workflow_runs[0];
		if (!run) throw new Error("没有运行记录");
		process.exitCode = await watch(run.id);
	} else {
		console.log("用法：node scripts/actions.mjs <dispatch|status [n]|watch <runId>|latest>");
	}
} catch (err) {
	console.error("操作失败:", err.message);
	process.exit(1);
}
