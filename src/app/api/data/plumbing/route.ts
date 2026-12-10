import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	API_ROUTE_DOCS,
	SEARCH_INDEXING_DOCS,
	buildFirstRunChecklist,
	ensureNewsFeedCatalogs,
	getWikipediaStatus,
	listNewsFeedCatalogs,
	readPlumbingConfig,
	setNewsFeedEnabled,
	writePlumbingConfig,
	type WikipediaVariant,
} from '@/lib/research/dataPlumbing';
import {
	applyKnobOverridesToProcessEnv,
	readKnobOverrides,
	writeKnobOverrides,
	isEditableKnobEnv,
} from '@/lib/research/dashboardKnobOverrides';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ORIGIN_ENVS = [
	'OLLAMA_BASE_URL',
	'KIWIX_SERVE_ORIGIN',
	'SEARXNG_ORIGIN',
	'FINRA_REDIS_URL',
	'RESEARCH_EMBED_MODEL',
	'RESEARCH_RAG_AUTO',
	'RESEARCH_RAG_TOP_K',
] as const;

export async function GET(req: Request) {
	const blocked = rejectUnlessLocalResearch(req);
	if (blocked) return blocked;

	ensureNewsFeedCatalogs();
	applyKnobOverridesToProcessEnv();
	const config = readPlumbingConfig();
	const [checklist, wikipedia] = await Promise.all([
		buildFirstRunChecklist(),
		getWikipediaStatus(),
	]);
	const knobs = readKnobOverrides();
	const origins: Record<string, { env: string; effective: string; override: string | null }> = {};
	for (const env of ORIGIN_ENVS) {
		origins[env] = {
			env,
			effective: String(process.env[env] || ''),
			override: knobs.overrides[env] ?? null,
		};
	}

	return NextResponse.json({
		ok: true,
		config,
		checklist,
		wikipedia,
		apiRoutes: API_ROUTE_DOCS,
		searchIndexing: SEARCH_INDEXING_DOCS,
		newsFeeds: listNewsFeedCatalogs(),
		origins,
		editableOriginEnvs: ORIGIN_ENVS.filter((e) => isEditableKnobEnv(e)),
	});
}

export async function PATCH(req: Request) {
	const blocked = rejectUnlessLocalResearch(req);
	if (blocked) return blocked;

	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return NextResponse.json({ ok: false, error: 'Object body required' }, { status: 400 });
	}
	const b = body as {
		wikipediaPreferredVariant?: WikipediaVariant;
		wikipediaPromptDismissed?: boolean;
		rssFeed?: { catalogId: string; feedId: string; enabled: boolean };
		origins?: Record<string, string | null>;
	};

	try {
		if (b.rssFeed?.catalogId && b.rssFeed?.feedId) {
			setNewsFeedEnabled(b.rssFeed.catalogId, b.rssFeed.feedId, Boolean(b.rssFeed.enabled));
		}
		const patch: Parameters<typeof writePlumbingConfig>[0] = {};
		if (
			b.wikipediaPreferredVariant === 'mini' ||
			b.wikipediaPreferredVariant === 'nopic' ||
			b.wikipediaPreferredVariant === 'maxi'
		) {
			patch.wikipediaPreferredVariant = b.wikipediaPreferredVariant;
		}
		if (typeof b.wikipediaPromptDismissed === 'boolean') {
			patch.wikipediaPromptDismissed = b.wikipediaPromptDismissed;
		}
		if (Object.keys(patch).length) writePlumbingConfig(patch);

		if (b.origins && typeof b.origins === 'object') {
			const knobPatch: Record<string, string | null> = {};
			for (const [k, v] of Object.entries(b.origins)) {
				if (!isEditableKnobEnv(k)) continue;
				knobPatch[k] = v;
			}
			if (Object.keys(knobPatch).length) writeKnobOverrides(knobPatch);
		}

		ensureNewsFeedCatalogs();
		applyKnobOverridesToProcessEnv();
		const [checklist, wikipedia] = await Promise.all([
			buildFirstRunChecklist(),
			getWikipediaStatus(),
		]);
		return NextResponse.json({
			ok: true,
			config: readPlumbingConfig(),
			checklist,
			wikipedia,
			newsFeeds: listNewsFeedCatalogs(),
			origins: Object.fromEntries(
				ORIGIN_ENVS.map((env) => [
					env,
					{
						env,
						effective: String(process.env[env] || ''),
						override: readKnobOverrides().overrides[env] ?? null,
					},
				]),
			),
		});
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 400 },
		);
	}
}
