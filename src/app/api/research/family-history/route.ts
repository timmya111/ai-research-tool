import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { applyKnobOverridesToProcessEnv } from '@/lib/research/dashboardKnobOverrides';
import {
	runFamilyHistoryResearch,
	seedFamilyHistoryTarget,
} from '@/lib/research/profiles/familyHistoryAgent';
import { DEFAULT_RESEARCH_MODEL } from '@/lib/research/ollama';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
/** Tool loop + 5 SearXNG buckets + extract can run several minutes on ornith. */
export const maxDuration = 300;

function truthyFlag(value: unknown): boolean {
	if (value === true || value === 1) return true;
	const s = String(value ?? '')
		.trim()
		.toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

/**
 * POST /api/research/family-history
 *
 * Body:
 *   { slug: "person:nancy-l-brickman-baxtershire-7434", model?, maxToolIterations?, searxOnly?, persistStaging?, seedOnly? }
 *
 * 3-phase Ollama + SearXNG family-history agent. Stages LEAD_ONLY rows; never mints kinship into SoR.
 */
export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	applyKnobOverridesToProcessEnv();

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
	}

	const slug = String(body.slug || body.profileSlug || body.id || '').trim();
	if (!slug) {
		return NextResponse.json(
			{ error: 'slug required (e.g. person:nancy-l-brickman-baxtershire-7434)' },
			{ status: 400 },
		);
	}

	if (truthyFlag(body.seedOnly)) {
		const seed = seedFamilyHistoryTarget(slug);
		if (!seed) {
			return NextResponse.json({ ok: false, error: `profile not found: ${slug}` }, { status: 404 });
		}
		return NextResponse.json({ ok: true, phase: 'seed', seed });
	}

	const model = String(body.model || process.env.FAMILY_HISTORY_MODEL || DEFAULT_RESEARCH_MODEL).trim();
	const maxToolIterations =
		body.maxToolIterations != null ? Number(body.maxToolIterations) : undefined;
	const searxOnly = truthyFlag(body.searxOnly);
	const persistStaging = body.persistStaging === undefined ? true : truthyFlag(body.persistStaging);

	try {
		const result = await runFamilyHistoryResearch({
			slug,
			model,
			maxToolIterations: Number.isFinite(maxToolIterations) ? maxToolIterations : undefined,
			searxOnly,
			persistStaging,
		});
		const status = result.ok ? 200 : result.error?.includes('not found') ? 404 : 500;
		return NextResponse.json(result, { status });
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return NextResponse.json({ ok: false, error: msg, slug }, { status: 500 });
	}
}

/** GET — seed preview (no Ollama / SearXNG). */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	const url = new URL(request.url);
	const slug = String(url.searchParams.get('slug') || '').trim();
	if (!slug) {
		return NextResponse.json(
			{
				ok: true,
				usage: {
					GET: '/api/research/family-history?slug=person:…',
					POST: {
						slug: 'person:…',
						model: 'ornith:latest',
						maxToolIterations: 4,
						searxOnly: false,
						persistStaging: true,
						seedOnly: false,
					},
				},
			},
		);
	}
	const seed = seedFamilyHistoryTarget(slug);
	if (!seed) {
		return NextResponse.json({ ok: false, error: `profile not found: ${slug}` }, { status: 404 });
	}
	return NextResponse.json({ ok: true, phase: 'seed', seed });
}
