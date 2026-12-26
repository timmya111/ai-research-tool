/**
 * Two-speed entity profiling (Crawl4AI / ScrapeGraph-style, local stack):
 *
 * Stage 1 — Fast discovery (seconds): parallel SearXNG + deterministic score.
 *            No Ollama. Seeds land in profiles_staging.sqlite as JSON.
 * Stage 2 — Deep crawl & merge (minutes): parallel page fetch + Ollama
 *            format=json extract at temperature 0 (Pydantic-equivalent schema).
 *
 * Prefer this over forcing ornith to read every raw page during hydrate.
 * Maps to: SearXNG≈SpiderFoot discovery, staging≈JSONL queue, id-first+fetch≈Crawl4AI.
 */
import {
	runIdFirstHydrate,
	type IdFirstHydrateOptions,
	type IdFirstHydrateReport,
} from '@/lib/research/profiles/idFirstHydrate';

export type TwoSpeedStage = 'seed' | 'deep' | 'both';

export type TwoSpeedEntityProfileOptions = {
	/** seed = Stage 1 only; deep = Stage 2 only (re-runs search+score+fetch+Ollama); both = seed then deep. */
	stage?: TwoSpeedStage;
	model?: string;
	dryRun?: boolean;
	commitConfirmed?: boolean;
	minScore?: number;
	deepFetchLimit?: number;
	onlyBuckets?: IdFirstHydrateOptions['onlyBuckets'];
	skipBuckets?: IdFirstHydrateOptions['skipBuckets'];
};

export type TwoSpeedEntityProfileResult = {
	ok: boolean;
	slug: string;
	profileId: string;
	stage: TwoSpeedStage;
	seed: IdFirstHydrateReport | null;
	deep: IdFirstHydrateReport | null;
	durationMs: number;
	error?: string;
};

function envTwoSpeedOnHydrate(): boolean {
	const v = process.env.AUTO_RESEARCH_TWO_SPEED;
	if (v != null && /^(0|false|off|no)$/i.test(String(v).trim())) return false;
	if (v != null && /^(1|true|on|yes)$/i.test(String(v).trim())) return true;
	// Default ON — hydrate was coupling SearX + Ollama too tightly.
	return true;
}

export { envTwoSpeedOnHydrate };

/**
 * Run Stage 1 and/or Stage 2 for one profile.
 * Hardware tip (techno 5060 Ti 16GB): keep ornith / qwen≤14B for extract; temp 0.
 */
export async function runTwoSpeedEntityProfile(
	profileIdOrSlug: string,
	options: TwoSpeedEntityProfileOptions = {},
): Promise<TwoSpeedEntityProfileResult> {
	const t0 = Date.now();
	const stage: TwoSpeedStage = options.stage || 'both';
	const dryRun = options.dryRun !== false;
	const base: IdFirstHydrateOptions = {
		dryRun,
		commitConfirmed: options.commitConfirmed === true && !dryRun,
		model: options.model,
		minScore: options.minScore,
		onlyBuckets: options.onlyBuckets,
		skipBuckets: options.skipBuckets,
	};

	let seed: IdFirstHydrateReport | null = null;
	let deep: IdFirstHydrateReport | null = null;

	try {
		if (stage === 'seed' || stage === 'both') {
			seed = await runIdFirstHydrate(profileIdOrSlug, {
				...base,
				seedOnly: true,
				deepFetchPages: false,
			});
			if (!seed.ok) {
				return {
					ok: false,
					slug: seed.slug,
					profileId: seed.profileId,
					stage,
					seed,
					deep: null,
					durationMs: Date.now() - t0,
					error: seed.error || 'seed stage failed',
				};
			}
		}

		if (stage === 'deep' || stage === 'both') {
			deep = await runIdFirstHydrate(profileIdOrSlug, {
				...base,
				seedOnly: false,
				deepFetchPages: true,
				deepFetchLimit: options.deepFetchLimit ?? 6,
			});
			if (!deep.ok) {
				return {
					ok: false,
					slug: deep.slug,
					profileId: deep.profileId,
					stage,
					seed,
					deep,
					durationMs: Date.now() - t0,
					error: deep.error || 'deep stage failed',
				};
			}
		}

		const report = deep || seed;
		return {
			ok: true,
			slug: report?.slug || String(profileIdOrSlug),
			profileId: report?.profileId || '',
			stage,
			seed,
			deep,
			durationMs: Date.now() - t0,
		};
	} catch (e: unknown) {
		return {
			ok: false,
			slug: String(profileIdOrSlug),
			profileId: '',
			stage,
			seed,
			deep,
			durationMs: Date.now() - t0,
			error: e instanceof Error ? e.message : String(e),
		};
	}
}
