#!/usr/bin/env node
/**
 * 100% Free, Zero-Dependency Local MCP (Model Context Protocol) Stdio Server
 *
 * Bridges all local ai-research-tool research tools (profiles, timelines, county deeds,
 * knowledge RAG store, FINRA sidecar, offline Wikipedia, etc.) to any local MCP client
 * such as `ollama launch claude`, OpenCode, Cline, Goose, or VS Code — no cloud or API key needed.
 *
 * Usage:
 *   npm run mcp:research
 *   # or point your MCP client config to:
 *   #   command: "node"
 *   #   args: ["/home/lenny/Dev/webDev/ai-research-tool/scripts/mcp-research-server.mjs"]
 *   #   env: { "RESEARCH_APP_URL": "http://127.0.0.1:3333" }
 */

import readline from 'node:readline';

const APP_URL = String(process.env.RESEARCH_APP_URL || 'http://127.0.0.1:3333').replace(/\/$/, '');
const SERVER_INFO = {
	name: 'ai-research-tool-local',
	version: '1.0.0',
};
const SUPPORTED_PROTOCOL_VERSION = '2024-11-05';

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

async function fetchLocalTools() {
	const res = await fetch(`${APP_URL}/api/tools`, {
		method: 'GET',
		headers: { Accept: 'application/json' },
	});
	if (!res.ok) {
		throw new Error(`Local app /api/tools returned HTTP ${res.status} (is Next.js running on ${APP_URL}?)`);
	}
	const data = await res.json();
	return Array.isArray(data?.tools) ? data.tools : [];
}

async function callLocalTool(name, args) {
	const res = await fetch(`${APP_URL}/api/tools`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ name, arguments: args || {} }),
	});
	const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
	return { httpOk: res.ok, data };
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
		try {
			const { httpOk, data } = await callLocalTool(toolName, toolArgs);
			const payload = data?.result !== undefined ? data.result : data;
			const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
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
