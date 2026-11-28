import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { ensureDefaultProject } from '@/lib/research/knowledge/projects';
import { RESEARCH_TOOL_DEFINITIONS, runResearchTool } from '@/lib/research/tools';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * Local-only bridge exposing the 29 research tools to free local MCP clients
 * (e.g. `scripts/mcp-research-server.mjs` for `ollama launch claude`, `opencode`, `cline`, VS Code).
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	const tools = RESEARCH_TOOL_DEFINITIONS.map((t) => ({
		name: t.function.name,
		description: t.function.description,
		inputSchema: t.function.parameters,
	}));

	return NextResponse.json(
		{ ok: true, count: tools.length, tools },
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	let body: Record<string, unknown> | null = null;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 });
	}

	const name = String(body?.name || body?.tool || '').trim();
	if (!name) {
		return NextResponse.json({ ok: false, error: 'tool name required' }, { status: 400 });
	}

	const args =
		body?.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
			? (body.arguments as Record<string, unknown>)
			: body?.args && typeof body.args === 'object' && !Array.isArray(body.args)
				? (body.args as Record<string, unknown>)
				: {};

	let projectId = body?.projectId != null ? String(body.projectId).trim() : '';
	if (!projectId) {
		try {
			projectId = ensureDefaultProject().id;
		} catch {
			projectId = '';
		}
	}

	try {
		const ran = await runResearchTool(name, args, {
			projectId: projectId || null,
		});
		return NextResponse.json(
			{ ok: Boolean(ran.ok), tool: name, result: ran.result },
			{ status: ran.ok ? 200 : 400, headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json(
			{ ok: false, tool: name, error: message },
			{ status: 500, headers: { 'Cache-Control': 'no-store' } },
		);
	}
}
