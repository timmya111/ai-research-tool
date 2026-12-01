#!/usr/bin/env node
/**
 * 100% Free, Zero-Dependency Local MCP (Model Context Protocol) Stdio Server
 *
 * Bridges local ai-research-tool research tools (profiles, timelines, county deeds,
 * knowledge RAG store, FINRA sidecar, offline Wikipedia, etc.) to any local MCP client
 * such as `ollama launch claude`, Antigravity, OpenCode, Cline, Goose, or VS Code.
 *
 * Efficiency controls (env):
 *   RESEARCH_APP_URL     Base URL of local Next.js app (default: http://127.0.0.1:3333)
 *   MCP_TOOL_PROFILE     "core" (13 high-signal tools, ~60% fewer schema tokens) or "all" (default: "all")
 *   MCP_ALLOW_TOOLS      Optional comma-separated allowlist of tool names (overrides profile)
 *   MCP_DENY_TOOLS       Optional comma-separated denylist of tool names
 *   MCP_TOOLS_CACHE_MS   Cache TTL for tools/list (default: 60000 ms)
 *   MCP_TOOL_TIMEOUT_MS  Per-tool HTTP timeout (default: 120000 ms)
 *   MCP_MAX_RESULT_CHARS Max text chars returned per tool call (default: 32000)
 *
 * Usage:
 *   pnpm mcp:research
 */

import readline from 'node:readline';

const APP_URL = String(process.env.RESEARCH_APP_URL || 'http://127.0.0.1:3333').replace(/\/$/, '');
const TOOL_PROFILE = String(process.env.MCP_TOOL_PROFILE || 'all').trim().toLowerCase();
const TOOLS_CACHE_MS = Math.max(0, Number(process.env.MCP_TOOLS_CACHE_MS ?? 60_000) || 0);
const TOOL_TIMEOUT_MS = Math.max(5_000, Number(process.env.MCP_TOOL_TIMEOUT_MS ?? 120_000) || 120_000);
const MAX_RESULT_CHARS = Math.max(2_000, Number(process.env.MCP_MAX_RESULT_CHARS ?? 32_000) || 32_000);

const CORE_TOOLS = new Set([
	'search_profiles',
	'get_profile_timeline',
	'find_profile_alignments',
	'triage_profile_alignment',
	'apply_gemini_alignment_triage',
	'verify_person_identity',
	'enrich_profile',
	'upsert_profile',
	'search_knowledge',
	'lookup_brokercheck',
	'lookup_firm_connections',
	'search_wikipedia',
	'web_search',
	'fetch_url',
	'current_time',
]);

const ALLOW_SET = new Set(
	String(process.env.MCP_ALLOW_TOOLS || '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean),
);
const DENY_SET = new Set(
	String(process.env.MCP_DENY_TOOLS || '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean),
);

const SERVER_INFO = {
	name: 'ai-research-tool-local',
	version: '1.1.0',
};
const SUPPORTED_PROTOCOL_VERSION = '2024-11-05';

let cachedTools = null;
let cachedToolsAt = 0;

function writeMessage(payload) {
	process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sendResult(id, result) {
	writeMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
	writeMessage({
		jsonrpc: '2.0',
		id,
		error: { code, message, ...(data !== undefined ? { data } : {}) },
	});
}

function filterTools(tools) {
	return tools.filter((t) => {
		const name = String(t?.name || '');
		if (!name) return false;
		if (DENY_SET.has(name)) return false;
		if (ALLOW_SET.size > 0) return ALLOW_SET.has(name);
		if (TOOL_PROFILE === 'core') return CORE_TOOLS.has(name);
		return true;
	});
}

async function fetchLocalTools() {
	const now = Date.now();
	if (cachedTools && TOOLS_CACHE_MS > 0 && now - cachedToolsAt < TOOLS_CACHE_MS) {
		return cachedTools;
	}
	const res = await fetch(`${APP_URL}/api/tools`, {
		method: 'GET',
		headers: { Accept: 'application/json' },
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) {
		throw new Error(`Local app /api/tools returned HTTP ${res.status} (is Next.js running on ${APP_URL}?)`);
	}
	const data = await res.json();
	const raw = Array.isArray(data?.tools) ? data.tools : [];
	cachedTools = filterTools(raw);
	cachedToolsAt = now;
	return cachedTools;
}

async function callLocalTool(name, args) {
	const res = await fetch(`${APP_URL}/api/tools`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ name, arguments: args || {} }),
		signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
	});
	const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
	return { httpOk: res.ok, data };
}

function formatToolText(payload) {
	const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
	if (raw.length <= MAX_RESULT_CHARS) return raw;
	return `${raw.slice(0, MAX_RESULT_CHARS - 80)}\n...[truncated ${raw.length - MAX_RESULT_CHARS + 80} chars; narrow query or raise MCP_MAX_RESULT_CHARS]`;
}

async function handleRequest(msg) {
	const { id, method, params } = msg || {};

	// Notifications have no id and expect no response.
	if (id === undefined || id === null) {
		return;
	}

	if (method === 'initialize') {
		const requestedVersion =
			typeof params?.protocolVersion === 'string' ? params.protocolVersion : SUPPORTED_PROTOCOL_VERSION;
		sendResult(id, {
			protocolVersion: requestedVersion,
			capabilities: {
				tools: { listChanged: false },
			},
			serverInfo: SERVER_INFO,
		});
		return;
	}

	if (method === 'ping') {
		sendResult(id, {});
		return;
	}

	if (method === 'resources/list') {
		sendResult(id, { resources: [] });
		return;
	}

	if (method === 'prompts/list') {
		sendResult(id, { prompts: [] });
		return;
	}

	if (method === 'tools/list') {
		try {
			const tools = await fetchLocalTools();
			sendResult(id, { tools });
		} catch (err) {
			sendError(id, -32603, err instanceof Error ? err.message : String(err));
		}
		return;
	}

	if (method === 'tools/call') {
		const toolName = String(params?.name || '').trim();
		const toolArgs =
			params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
				? params.arguments
				: {};
		if (!toolName) {
			sendError(id, -32602, 'tools/call requires params.name');
			return;
		}
		if (DENY_SET.has(toolName)) {
			sendResult(id, {
				content: [{ type: 'text', text: `Tool "${toolName}" is disabled by MCP_DENY_TOOLS.` }],
				isError: true,
			});
			return;
		}
		try {
			const { httpOk, data } = await callLocalTool(toolName, toolArgs);
			const payload = data?.result !== undefined ? data.result : data;
			const text = formatToolText(payload);
			sendResult(id, {
				content: [{ type: 'text', text }],
				isError: !httpOk || data?.ok === false,
			});
		} catch (err) {
			sendResult(id, {
				content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
				isError: true,
			});
		}
		return;
	}

	sendError(id, -32601, `Method not found: ${String(method || '')}`);
}

const rl = readline.createInterface({
	input: process.stdin,
	crlfDelay: Infinity,
});

rl.on('line', (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let msg;
	try {
		msg = JSON.parse(trimmed);
	} catch {
		writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
		return;
	}
	handleRequest(msg).catch((err) => {
		if (msg?.id !== undefined && msg?.id !== null) {
			sendError(msg.id, -32603, err instanceof Error ? err.message : String(err));
		}
	});
});

for (const sig of ['SIGINT', 'SIGTERM']) {
	process.on(sig, () => {
		rl.close();
		process.exit(0);
	});
}
