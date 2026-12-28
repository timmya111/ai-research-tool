import { after, NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	ingestLegalDocsForProfile,
	syncOcrNameMatchesToProfileLinks,
} from '@/lib/research/legalDocsPipeline';
import {
	runAutoProfileResearchPipeline,
	type AutoResearchStatus,
} from '@/lib/research/profiles/autoResearchPipeline';
import {
	fanOutMentionResearchFill,
	resolveMentionsFromContent,
} from '@/lib/research/profiles/applyMentionResearchFill';
import { resolveEntityStartEndDates } from '@/lib/research/profiles/dateResolver';
import { enrichProfile } from '@/lib/research/profiles/enrich';
import {
	runSeedPipeline,
	seedInputFromProfileDetail,
} from '@/lib/research/profiles/runSeedPipeline';
import {
	addIdentifier,
	getProfileDetail,
	touchProfilesForUserAction,
	updateProfileFields,
} from '@/lib/research/profiles/store';
import type { EnrichProcessStep, EnrichSourceOutcome } from '@/lib/research/profiles/types';
import {
	clearResearchStopLatch,
	finishOllamaActivity,
	isResearchStopLatched,
	startOllamaActivity,
	updateOllamaActivity,
} from '@/lib/research/ollamaActivity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

function emptyOutcomeCounts(): EnrichSourceOutcome['countsAdded'] {
	return {
		aliases: 0,
		identifiers: 0,
		locations: 0,
		employments: 0,
		links: 0,
		timelineEntries: 0,
		notes: 0,
	};
}


const ENRICH_STEP_LABELS: Record<string, string> = {
	wikipedia_local: 'Local Wikipedia (ZIM)',
	brokercheck: 'FINRA BrokerCheck',
	knowledge_sqlite: 'Local knowledge SQLite',
	free_org_enrich: 'Free org address/date',
	holdco_activity_rollup: 'HoldCo activity rollup',
	date_resolver: 'Start/end date resolver',
	legal_docs_ocr: 'Court / CFPB / OSCN OCR',
	internet_crawl: 'Internet crawl / auto-research',
	entity_discovery: 'Entity discovery',
	bryan_ucc: 'Bryan UCC',
	web_search: 'Web search (SearX seed)',
};

function outcomeToStepStatus(status: EnrichSourceOutcome['status']): EnrichProcessStep['status'] {
	if (status === 'merged') return 'ok';
	if (status === 'name_only_note') return 'held';
	if (status === 'skipped') return 'skip';
	if (status === 'error') return 'error';
	// not_found — treat scheduled-background notes as queued when note says so
	return 'miss';
}

function buildEnrichProcessSteps(outcomes: EnrichSourceOutcome[]): EnrichProcessStep[] {
	return outcomes.map((o, idx) => {
		const note = String(o.note || '');
		const queued =
			o.status === 'not_found' &&
			/scheduled|queued|background/i.test(note);
		const detailParts = [o.candidateTitle, o.note].filter(Boolean).map(String);
		return {
			step: idx + 1,
			source: o.source,
			label: ENRICH_STEP_LABELS[o.source] || o.source.replace(/_/g, ' '),
			status: queued ? 'queued' : outcomeToStepStatus(o.status),
			detail: detailParts.length ? detailParts.join(' — ') : undefined,
		};
	});
}


export async function POST(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	if (!key) {
		return NextResponse.json({ ok: false, error: 'Profile id or slug is required' }, { status: 400 });
	}

	try {
		const t0 = Date.now();
		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* optional body */
		}

		const scheduleFullFlowEarly = body.includeFullFlow !== false;
		// Stamp the Ollama strip as soon as Hydrate is requested — local enrich
		// can take seconds before `after()` starts the pipeline, which used to leave the
		// bottom bar stuck on Idle/Ready while the dossier chip already showed progress.
		const existingEarly = getProfileDetail(key);
		if (scheduleFullFlowEarly && existingEarly?.profile?.id) {
			clearResearchStopLatch();
			startOllamaActivity({
				id: `auto_research:${existingEarly.profile.id}`,
				kind: 'auto_research',
				title: `Auto-Research: ${existingEarly.profile.name}`,
				step: 'Local validated enrichment',
				stepNumber: 0,
				totalSteps: 8,
				targetSlug: existingEarly.profile.slug || null,
			});
		}

		// Stage 1: Local validated enrichment (BrokerCheck, local Wikipedia ZIM, Free Org APIs, County Deeds/Knowledge) — NO bryan_ucc
		const report = await enrichProfile(key, {
			includeWikipedia: body.includeWikipedia !== false,
			includeBrokercheck: body.includeBrokercheck !== false,
			includeKnowledge: body.includeKnowledge !== false,
			includeBryanUcc: false,
			includeFreeOrgEnrich: body.includeFreeOrgEnrich !== false,
		});
		if (!report) {
			return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
		}

		const profileId = report.profileId;
		const fieldsSet = new Set<string>(report.fieldsUpdated);

		// Stage 2: Start & End Date Resolution (local Kiwix Wikipedia ZIM + Wikidata + prose)
		try {
			const cur = getProfileDetail(profileId);
			if (cur && (!cur.profile.startDate || !cur.profile.endDate)) {
				const dateHit = await resolveEntityStartEndDates({
					name: cur.profile.name,
					profileType: cur.profile.profileType,
					summary: cur.profile.summary,
					existingQid: cur.identifiers.find((i) => i.scheme === 'wikidata')?.value || null,
					existingWikiUrl:
						cur.identifiers.find((i) => i.scheme === 'url' && /wikipedia\.org/i.test(i.value))?.value || null,
					allowWebLookup: cur.profile.profileType !== 'region' && cur.profile.profileType !== 'structure',
				});
				const addStart = !cur.profile.startDate && dateHit.startDate ? dateHit.startDate : null;
				const addEnd = !cur.profile.endDate && dateHit.endDate ? dateHit.endDate : null;
				const dateFields: string[] = [];
				if (addStart || addEnd) {
					updateProfileFields(profileId, {
						...(addStart ? { startDate: addStart } : {}),
						...(addEnd ? { endDate: addEnd } : {}),
					});
					if (addStart) dateFields.push('start_date');
					if (addEnd) dateFields.push('end_date');
					for (const f of dateFields) fieldsSet.add(f);
				}
				if (dateHit.qid) {
					addIdentifier({ profileId, scheme: 'wikidata', value: dateHit.qid, sourceCorpus: 'date-resolver' });
				}
				if (dateHit.wikiUrl) {
					addIdentifier({ profileId, scheme: 'url', value: dateHit.wikiUrl, sourceCorpus: 'date-resolver' });
				}
				report.outcomes.push({
					source: 'date_resolver',
					status: dateFields.length > 0 ? 'merged' : 'not_found',
					candidateTitle: dateHit.wikiTitle || cur.profile.name,
					candidateUrl: dateHit.wikiUrl || null,
					fieldsUpdated: dateFields,
					countsAdded: emptyOutcomeCounts(),
					note:
						dateFields.length > 0
							? `Resolved ${[addStart ? `start=${addStart}` : '', addEnd ? `end=${addEnd}` : ''].filter(Boolean).join(', ')} (${dateHit.source || 'verified'})`
							: 'No additional start/end dates needed or found.',
				});
				if (dateFields.length > 0) report.validatedSources += 1;
			}
		} catch (e: unknown) {
			report.outcomes.push({
				source: 'date_resolver',
				status: 'error',
				fieldsUpdated: [],
				countsAdded: emptyOutcomeCounts(),
				note: e instanceof Error ? e.message : String(e),
			});
		}


		// SearX seed moved into after() with auto-research — keeping it sync made
		// Hydrate POSTs run ~60s+ and browsers report "Failed to fetch" while the
		// server was still healthy. Queue stamp + fast response; seed still feeds densify.
		const includeWebSearch = body.includeWebSearch !== false;
		if (includeWebSearch) {
			report.outcomes.push({
				source: 'web_search',
				status: 'not_found',
				fieldsUpdated: [],
				countsAdded: emptyOutcomeCounts(),
				note: 'SearX seed scheduled in background (with auto-research).',
			});
		}


		// Stage 3–6: Auto-research (Timeline / milestones / entities) + legal docs run in
		// `after()` so navigating away from the dossier cannot cancel the HTTP handler mid-pipeline
		// (that was aborting ## Timeline creation). Local enrich above already returned fields.
		const scheduleFullFlow = body.includeFullFlow !== false;
		const scheduleLegalDocs =
			body.includeLegalDocs !== false &&
			report.profileType !== 'historic_event' &&
			report.profileType !== 'region' &&
			report.profileType !== 'structure';
		const fanOutMentions =
			body.fanOutMentionsFromSummary === true ||
			body.fanOutMentionsFromSummary === 1 ||
			body.fanOutMentionsFromSummary === '1' ||
			body.fanOutMentionsFromSummary === 'true';
		const createMissingMentions =
			body.createMissingMentions !== false &&
			body.createMissingMentions !== 0 &&
			body.createMissingMentions !== '0' &&
			body.createMissingMentions !== 'false';

		let autoResearch: AutoResearchStatus | { scheduled: true; status: 'queued' } | null = null;
		let mentionFanOutPreview: Awaited<ReturnType<typeof resolveMentionsFromContent>> | null = null;
		if (scheduleFullFlow) {
			// Explicit Hydrate — clear Stop latch so this run (and its mention peers) may proceed.
			clearResearchStopLatch();
			const beforeBg = getProfileDetail(profileId);
			startOllamaActivity({
				id: `auto_research:${profileId}`,
				kind: 'auto_research',
				title: beforeBg?.profile?.name
					? `Auto-Research: ${beforeBg.profile.name}`
					: 'Profile Auto-Research',
				step: 'Queued — Hydrate continues in background',
				stepNumber: 0,
				totalSteps: 8,
				targetSlug: beforeBg?.profile?.slug || null,
			});
			const queuedAt = new Date().toISOString();
			const queuedMeta = {
				status: 'queued' as const,
				trigger: 'manual' as const,
				startedAt: queuedAt,
				finishedAt: null,
				model: null,
				currentStep: 'Queued — Hydrate continues in background',
				stepNumber: 0,
				totalSteps: 6,
				stages: {
					localValidation: {
						enrichValidatedSources: report.validatedSources || 0,
						duplicateAlignments: 0,
						rssEventsLinked: 0,
						rssFeedHits: 0,
					},
					apiLookup: { wikipedia: false, wikidataQid: null, propublica: false },
					internetCrawl: {
						queriesRun: 0,
						urlsCrawled: 0,
						pdfsExtracted: 0,
						dataLayersFound: 0,
						milestonesAdded: 0,
						agentFallbackUsed: false,
					},
					entitiesDiscovered: {
						extracted: 0,
						matchedUpdated: 0,
						created: 0,
						skippedAmbiguous: 0,
						slugs: [],
					},
					summaryUpgraded: false,
				},
				error: null,
			};
			try {
				updateProfileFields(
					profileId,
					{
						metadata: {
							...(beforeBg?.profile.metadata || {}),
							autoResearch: queuedMeta,
						},
					},
					undefined,
					{ sourceCorpus: 'enrich-route', skipAutoResearch: true },
				);
			} catch {
				/* best-effort queue stamp */
			}
			autoResearch = { scheduled: true, status: 'queued' };
			if (fanOutMentions) {
				try {
					const detailNow = getProfileDetail(profileId);
					const content = String(detailNow?.profile.summary || '');
					mentionFanOutPreview = await resolveMentionsFromContent(profileId, content, {
						createMissing: createMissingMentions,
						maxMentions: 15,
						linkMentions: true,
					});
					report.outcomes.push({
						source: 'internet_crawl',
						status: 'merged',
						fieldsUpdated: [],
						countsAdded: emptyOutcomeCounts(),
						note: `Mention fan-out: ${mentionFanOutPreview.peerIdsQueued.length} peer(s) queued (${mentionFanOutPreview.resolved.filter((r) => r.action === 'created').length} created, ${mentionFanOutPreview.resolved.filter((r) => r.action === 'matched').length} matched).`,
					});
				} catch (e: unknown) {
					report.outcomes.push({
						source: 'internet_crawl',
						status: 'error',
						fieldsUpdated: [],
						countsAdded: emptyOutcomeCounts(),
						note: `Mention fan-out preview failed: ${e instanceof Error ? e.message : String(e)}`,
					});
				}
			}
			report.outcomes.push({
				source: 'internet_crawl',
				status: 'not_found',
				fieldsUpdated: [],
				countsAdded: emptyOutcomeCounts(),
				note: 'Auto-research + Timeline upgrade scheduled in background (survives navigation).',
			});
			if (scheduleLegalDocs) {
				report.outcomes.push({
					source: 'legal_docs_ocr',
					status: 'not_found',
					fieldsUpdated: [],
					countsAdded: emptyOutcomeCounts(),
					note: 'Court/CFPB/OSCN ingest scheduled after auto-research in background.',
				});
			}
			after(async () => {
				const activityIdMain = `auto_research:${profileId}`;
				const abortIfStopped = (phase: string): boolean => {
					if (!isResearchStopLatched()) return false;
					console.info('[enrich] background aborted — stop latched', profileId, phase);
					try {
						finishOllamaActivity(activityIdMain);
						finishOllamaActivity(`web_search:${profileId}`);
					} catch {
						/* ignore */
					}
					try {
						const cur = getProfileDetail(profileId);
						const prevAr =
							cur?.profile?.metadata &&
							typeof cur.profile.metadata === 'object' &&
							(cur.profile.metadata as { autoResearch?: Record<string, unknown> }).autoResearch
								? {
										...((cur.profile.metadata as { autoResearch?: Record<string, unknown> })
											.autoResearch || {}),
									}
								: {};
						if (prevAr.status === 'queued' || prevAr.status === 'running') {
							updateProfileFields(
								profileId,
								{
									metadata: {
										...(cur?.profile.metadata || {}),
										autoResearch: {
											...prevAr,
											status: 'dismissed',
											error: null,
											dismissedAt: new Date().toISOString(),
											dismissedReason: 'stop-latched-before-background-hydrate',
											currentStep: 'Stopped by user',
										},
									},
								},
								undefined,
								{ sourceCorpus: 'enrich-route-stop', skipAutoResearch: true },
							);
						}
					} catch {
						/* best-effort dismiss */
					}
					return true;
				};
				try {
					if (abortIfStopped('before-searx')) return;
					// SearX seed first so Overview densify in the pipeline can use staging hits.
					if (includeWebSearch) {
						const activityId = `web_search:${profileId}`;
						try {
							const curWs = getProfileDetail(profileId);
							if (curWs?.profile?.id) {
								startOllamaActivity({
									id: activityId,
									kind: 'auto_research',
									title: `Web search: ${curWs.profile.name}`,
									step: 'Hydrate · SearX seed',
									stepNumber: 1,
									totalSteps: 1,
									targetSlug: curWs.profile.slug || null,
								});
								const seedInput = seedInputFromProfileDetail(curWs);
								const seed = await runSeedPipeline(seedInput, {
									profileId,
									slug: curWs.profile.slug,
									persistStaging: true,
									maxPdfScrapes: 3,
									onProgress: (info) => {
										if (isResearchStopLatched()) return;
										const frac =
											info.done != null && info.total ? ` ${info.done}/${info.total}` : '';
										const detail = info.detail ? ` · ${info.detail}` : '';
										updateOllamaActivity(activityId, {
											step: `Hydrate · ${info.phase}${frac}${detail}`,
										});
									},
								});
								if (abortIfStopped('after-searx')) return;
								const scoredN = seed.bannerTopScored?.length || 0;
								const edgesN = Array.isArray(seed.extractedGraphEdges)
									? seed.extractedGraphEdges.length
									: 0;
								updateOllamaActivity(activityId, {
									step: seed.ok
										? `Hydrate · seed done · ${scoredN} scored · ${edgesN} LEAD`
										: seed.error || 'seed failed',
								});
								finishOllamaActivity(activityId);
								console.info(
								'[enrich] background searx seed',
								profileId,
								seed.ok
									? `${seed.detectedMode} scored=${scoredN} edges=${edgesN} ${seed.durationMs}ms`
									: seed.error || 'failed',
								);
							}
						} catch (e: unknown) {
							console.error(
								'[enrich] background searx seed failed',
								profileId,
								e instanceof Error ? e.message : String(e),
							);
							try {
								finishOllamaActivity(activityId);
							} catch {
								/* ignore */
							}
						}
					}
					if (abortIfStopped('before-pipeline')) return;
					const result = await runAutoProfileResearchPipeline(profileId, {
						trigger: 'manual',
						force: true,
						skipLocalEnrich: true,
						freshLlm: body.freshLlm === true || body.freshLlm === 1 || body.freshLlm === '1' || body.freshLlm === 'true',
					});
					console.info(
						'[enrich] background auto-research',
						profileId,
						result ?
							`${result.status} summaryUpgraded=${result.stages.summaryUpgraded} milestones=${result.stages.internetCrawl.milestonesAdded}`
						:	'already-running',
					);
				} catch (e: unknown) {
					console.error(
						'[enrich] background auto-research failed',
						profileId,
						e instanceof Error ? e.message : String(e),
					);
				}
				if (abortIfStopped('before-fanout')) return;
				if (fanOutMentions) {
					try {
						console.info('[enrich] mention fan-out peers', profileId, mentionFanOutPreview?.peerIdsQueued?.length || 0);
						const fan = await fanOutMentionResearchFill(profileId, {
							createMissing: createMissingMentions,
							maxMentions: 15,
							linkMentions: true,
							// Mentions stay linked stubs — do not auto-hydrate peers on open/Apply/R&F.
							runPeerResearch: false,
						});
						console.info(
							'[enrich] mention fan-out done',
							profileId,
							`peers=${fan.peerIdsQueued.length} created=${fan.resolved.filter((r) => r.action === 'created').length}`,
						);
					} catch (e: unknown) {
						console.error(
							'[enrich] mention fan-out failed',
							profileId,
							e instanceof Error ? e.message : String(e),
						);
					}
				}
				if (!scheduleLegalDocs) return;
				if (abortIfStopped('before-legal-docs')) return;
				try {
					const legal = await ingestLegalDocsForProfile(profileId, {
						sources: ['cfpb', 'govinfo', 'oscn'],
						maxDocsPerSource: 4,
						downloadPdfs: true,
						syncToProfile: true,
						touchProfile: true,
					});
					syncOcrNameMatchesToProfileLinks(profileId);
					console.info(
						'[enrich] background legal docs',
						profileId,
						`${legal.documents.length} docs`,
						`${legal.profileSync.linksUpserted} links`,
					);
				} catch (e: unknown) {
					console.error(
						'[enrich] background legal docs failed',
						profileId,
						e instanceof Error ? e.message : String(e),
					);
				}
			});
		} else if (scheduleLegalDocs) {
			report.outcomes.push({
				source: 'legal_docs_ocr',
				status: 'not_found',
				fieldsUpdated: [],
				countsAdded: emptyOutcomeCounts(),
				note: 'Court/CFPB/OSCN ingest scheduled in background after enrich response.',
			});
			after(async () => {
				try {
					const legal = await ingestLegalDocsForProfile(profileId, {
						sources: ['cfpb', 'govinfo', 'oscn'],
						maxDocsPerSource: 4,
						downloadPdfs: true,
						syncToProfile: true,
						touchProfile: true,
					});
					syncOcrNameMatchesToProfileLinks(profileId);
					console.info(
						'[enrich] background legal docs',
						profileId,
						`${legal.documents.length} docs`,
						`${legal.profileSync.linksUpserted} links`,
					);
				} catch (e: unknown) {
					console.error(
						'[enrich] background legal docs failed',
						profileId,
						e instanceof Error ? e.message : String(e),
					);
				}
			});
		}

		report.fieldsUpdated = [...fieldsSet];
		report.durationMs = Date.now() - t0;
		report.steps = buildEnrichProcessSteps(report.outcomes);

		touchProfilesForUserAction([profileId]);
		const detail = getProfileDetail(profileId);
		try {
			const { evaluateNotificationEventSafe } = await import(
				'@/lib/research/notifications/evaluate'
			);
			evaluateNotificationEventSafe({
				type: 'profile_enriched',
				profileId,
				profileSlug: detail?.profile.slug,
				profileName: detail?.profile.name,
				profileType: detail?.profile.profileType,
				text: detail?.profile.summary || undefined,
				tags: ['enrich', 'profile_enriched', report.profileType].filter(Boolean) as string[],
			});
		} catch {
			/* notifications are best-effort */
		}
		return NextResponse.json(
			{ ok: true, report, autoResearch, mentionFanOut: mentionFanOutPreview, detail },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
