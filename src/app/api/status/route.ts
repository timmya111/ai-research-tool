import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { canExposeKnowledgeStatusDetail } from '@/lib/research/knowledge/guard';
import { DEFAULT_EMBED_MODEL, EXPECTED_EMBED_DIMS } from '@/lib/research/knowledge/types';
import { getKnowledgeDir } from '@/lib/research/knowledge/paths';
import { getProfileStats } from '@/lib/research/profiles/store';
import {
	DEFAULT_RESEARCH_MODEL,
	findInstalledDecisionModel,
	getOllamaBaseUrl,
	ollamaShowCapabilities,
	ollamaTags,
} from '@/lib/research/ollama';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function buildKnowledgeStatus(
	request: Request,
	tags: { ok: boolean; models: string[]; error?: string },
) {
	const embedModel = process.env.RESEARCH_EMBED_MODEL || DEFAULT_EMBED_MODEL;
	const embedModelInstalled = tags.models.some(
		(m) => m === embedModel || m.startsWith(`${embedModel}:`),
	);

	const detailOk = canExposeKnowledgeStatusDetail(request);
	if (!detailOk) {
		return {
			ok: true,
			restricted: true as const,
			embedModel,
			embedModelInstalled,
		};
	}

	try {
		const { knowledgeCounts } = await import('@/lib/research/knowledge/documents');
		const { getKnowledgeDb } = await import('@/lib/research/knowledge/db');
		const { getSchemaMeta, needsReindex } = await import('@/lib/research/knowledge/schema');
		const counts = knowledgeCounts();
		const db = getKnowledgeDb();
		const meta = getSchemaMeta(db);
		return {
			ok: true,
			restricted: false as const,
			path: getKnowledgeDir(),
			documentCount: counts.documentCount,
			chunkCount: counts.chunkCount,
			projectCount: counts.projectCount,
			embedModel,
			embedModelInstalled,
			embedDims: meta.embedDims ?? EXPECTED_EMBED_DIMS,
			needsReindex: needsReindex(db),
			error: null as string | null,
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			restricted: false as const,
			path: getKnowledgeDir(),
			documentCount: 0,
			chunkCount: 0,
			projectCount: 0,
			embedModel,
			embedModelInstalled,
			embedDims: EXPECTED_EMBED_DIMS,
			needsReindex: false,
			error: message,
		};
	}
}

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	const baseUrl = getOllamaBaseUrl();
	const tags = await ollamaTags(baseUrl);
	const [defaultModelCapabilities, decisionModel] = tags.ok
		? await Promise.all([
				ollamaShowCapabilities(DEFAULT_RESEARCH_MODEL, baseUrl),
				findInstalledDecisionModel(tags.models, baseUrl),
			])
		: [null, null];
	const knowledge = await buildKnowledgeStatus(request, tags);
	const detailOk = canExposeKnowledgeStatusDetail(request);
	let profiles: Record<string, unknown> = { ok: true, restricted: true };
	if (detailOk) {
		try {
			const s = getProfileStats();
			profiles = {
				ok: true,
				restricted: false,
				path: s.path,
				totalProfiles: s.totalProfiles,
				byType: s.byType,
				totalTimelineEntries: s.totalTimelineEntries,
				totalLinks: s.totalLinks,
				totalAlignments: s.totalAlignments,
			};
		} catch (error: unknown) {
			profiles = {
				ok: false,
				restricted: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	const comfyOrigin = String(process.env.COMFYUI_ORIGIN || 'http://127.0.0.1:8188').replace(/\/$/, '');
	let comfy: { ok: boolean; origin: string; error?: string } = { ok: false, origin: comfyOrigin };
	try {
		const comfyRes = await fetch(`${comfyOrigin}/`, { signal: AbortSignal.timeout(2_500) });
		comfy = { ok: comfyRes.ok, origin: comfyOrigin };
	} catch (error: unknown) {
		comfy = {
			ok: false,
			origin: comfyOrigin,
			error: error instanceof Error ? error.message : String(error),
		};
	}

	return NextResponse.json(
		{
			ok: tags.ok,
			baseUrl,
			defaultModel: DEFAULT_RESEARCH_MODEL,
			defaultModelCapabilities,
			decisionModel,
			models: tags.models,
			error: tags.error || null,
			localOnly: true,
			knowledge,
			profiles,
			comfy,
			imageGen: {
				tool: 'generate_image',
				engine: 'Z-Image-Turbo via ComfyUI',
				ready: false,
				disabled: true,
				note: 'Picture creation paused for now',
			},
		},
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}
