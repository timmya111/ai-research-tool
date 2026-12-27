/**
 * External web search for one profile (bypasses curated ollamaEnrichSkip).
 *
 * Default stage=seed: dual-mode ≤36-query SearX pipeline (person Métis/VAC/obit vs
 * corporate ownership) + score gate + PDF windows + LEAD_ONLY edges. No Ollama.
 *
 * stage=deep|both: also runs legacy two-speed id-first deep extract (Ollama JSON).
 *
 * POST /api/profiles/:id/web-search
 * body: { stage?: "seed" | "deep" | "both", commit?: boolean, model?: string, secondaryTarget?: string }
 */
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfileDetail } from '@/lib/research/profiles/store';
import { runTwoSpeedEntityProfile } from '@/lib/research/profiles/twoSpeedEntityProfile';
import {
	runSeedPipeline,
	seedInputFromProfileDetail,
} from '@/lib/research/profiles/runSeedPipeline';
import { runAutoProfileResearchPipeline } from '@/lib/research/profiles/autoResearchPipeline';
import {
	finishOllamaActivity,
	startOllamaActivity,
	updateOllamaActivity,
} from '@/lib/research/ollamaActivity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	if (!key) {
		return NextResponse.json({ ok: false, error: 'Profile id or slug is required' }, { status: 400 });
	}

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		/* optional */
	}

	const stageRaw = String(body.stage || 'seed').trim().toLowerCase();
	const stage = stageRaw === 'deep' || stageRaw === 'both' ? stageRaw : 'seed';
	const commit = body.commit === true || body.commit === 1 || body.commit === '1' || body.commit === 'true';
	// Default ON — notable/wiki people get Overview lead + detailed ## Timeline from web evidence.
	const densifyOverview =
		body.densifyOverview === undefined || body.densifyOverview === null
			? true
			: body.densifyOverview === true ||
				body.densifyOverview === 1 ||
				body.densifyOverview === '1' ||
				body.densifyOverview === 'true';
	const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
	const secondaryTarget =
		typeof body.secondaryTarget === 'string' && body.secondaryTarget.trim()
			? body.secondaryTarget.trim()
			: undefined;

	const detail = getProfileDetail(key);
	if (!detail?.profile?.id) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	const profileId = detail.profile.id;
	const slug = detail.profile.slug;
	const activityId = `web_search:${profileId}`;
	const densifySteps = densifyOverview ? 1 : 0;
	const deepSteps = stage === 'deep' || stage === 'both' ? 1 : 0;
	startOllamaActivity({
		id: activityId,
		kind: 'auto_research',
		title: `Web search: ${detail.profile.name}`,
		step: densifyOverview
			? 'Seed SearX then Overview + Timeline densify'
			: stage === 'seed'
				? 'Dual-mode seed SearX (no Ollama)'
				: 'Seed + deep extract',
		stepNumber: 1,
		totalSteps: 1 + deepSteps + densifySteps,
		targetSlug: slug || null,
	});

	try {
		const seedInput = seedInputFromProfileDetail(detail, { secondaryTarget });
		updateOllamaActivity(activityId, {
			step: `Building ${seedInput.entityType || 'auto'} seed queries…`,
			stepNumber: 1,
		});
		const seed = await runSeedPipeline(seedInput, {
			profileId,
			slug,
			persistStaging: true,
			maxPdfScrapes: 3,
			onProgress: (info) => {
				const frac =
					info.done != null && info.total
						? ` ${info.done}/${info.total}`
						: '';
				const detail = info.detail ? ` · ${info.detail}` : '';
				updateOllamaActivity(activityId, {
					step: `${info.phase}${frac}${detail}`,
					stepNumber: 1,
				});
			},
		});

		let deep: Awaited<ReturnType<typeof runTwoSpeedEntityProfile>> | null = null;
		if (stage === 'deep' || stage === 'both') {
			updateOllamaActivity(activityId, { step: 'Deep id-first extract…' });
			deep = await runTwoSpeedEntityProfile(slug || profileId, {
				stage: stage === 'deep' ? 'deep' : 'both',
				model,
				dryRun: !commit,
				commitConfirmed: commit,
			});
		}

		let densify: Awaited<ReturnType<typeof runAutoProfileResearchPipeline>> | null = null;
		let densifyError: string | null = null;
		if (densifyOverview && seed.ok) {
			updateOllamaActivity(activityId, {
				step: 'Densifying Overview lead + ## Timeline from web evidence…',
				stepNumber: 1 + deepSteps,
			});
			try {
				densify = await runAutoProfileResearchPipeline(profileId, {
					trigger: 'manual',
					force: true,
					skipLocalEnrich: true,
					freshLlm: true,
				});
			} catch (e: unknown) {
				densifyError = e instanceof Error ? e.message : String(e);
			}
		}

		const densifyMs =
			densify?.finishedAt && densify?.startedAt
				? Math.max(0, Date.parse(densify.finishedAt) - Date.parse(densify.startedAt))
				: 0;
		const summaryUpgraded = Boolean(densify?.stages?.summaryUpgraded);
		const milestones = densify?.stages?.internetCrawl?.milestonesAdded ?? 0;

		updateOllamaActivity(activityId, {
			step: seed.ok
				? `Done · ${seed.detectedMode} · ${seed.rawHitCount} raw → ${seed.bannerTopScored.length} scored · ${seed.extractedGraphEdges.length} LEAD · overview=${summaryUpgraded ? 'upgraded' : densifyOverview ? 'unchanged' : 'skipped'} · milestones=${milestones}${densifyError ? ` · densifyErr=${densifyError.slice(0, 80)}` : ''}`
				: seed.error || 'failed',
		});
		finishOllamaActivity(activityId);

		return NextResponse.json({
			ok: seed.ok && (deep ? deep.ok : true) && !densifyError,
			profileId,
			slug,
			stage,
			densifyOverview,
			durationMs: seed.durationMs + (deep?.durationMs || 0) + densifyMs,
			error: seed.error || deep?.error || densifyError || null,
			detectedMode: seed.detectedMode,
			seedInput,
			densify: densify
				? {
						status: densify.status,
						summaryUpgraded,
						milestonesAdded: milestones,
						queriesRun: densify.stages?.internetCrawl?.queriesRun ?? 0,
						urlsCrawled: densify.stages?.internetCrawl?.urlsCrawled ?? 0,
						currentStep: densify.currentStep,
					}
				: densifyOverview
					? {
							status: densifyError ? 'error' : 'skipped',
							summaryUpgraded: false,
							milestonesAdded: 0,
							error: densifyError,
						}
					: null,
			seed: {
				rawHitCount: seed.rawHitCount,
				scoredCount: seed.bannerTopScored.length,
				queriesExecuted: seed.queriesExecuted,
				queries: seed.queries.map((q) => ({ q })),
				top: seed.bannerTopScored.map((h) => ({
					score: h.score,
					bucket: h.isPdf ? 'pdf' : 'web',
					title: h.title,
					url: h.url,
					snippet: h.snippet,
					engine: h.engine,
					signals: h.matchedSignals,
					isPdf: h.isPdf,
				})),
				edges: seed.extractedGraphEdges,
			},
			deep: deep
				? {
						passedToOllama: deep.deep?.passedToOllama || 0,
						committed: deep.deep?.committed?.length || 0,
						quarantined: deep.deep?.quarantined?.length || 0,
						dryRun: deep.deep?.dryRun,
					}
				: null,
		});
	} catch (e: unknown) {
		const message = e instanceof Error ? e.message : String(e);
		updateOllamaActivity(activityId, { step: message });
		finishOllamaActivity(activityId);
		return NextResponse.json({ ok: false, error: message, profileId, slug }, { status: 500 });
	}
}
