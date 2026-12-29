import { after, NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { clearResearchStopLatch } from '@/lib/research/ollamaActivity';
import {
	runAutoProfileResearchPipeline,
	shouldScheduleAutoResearch,
} from '@/lib/research/profiles/autoResearchPipeline';
import { resolveEntityStartEndDates } from '@/lib/research/profiles/dateResolver';
import { resolveFirmIdentityOnCreate } from '@/lib/research/profiles/firmIdentityFilter';
import {
	clampStartDateNotAfterToday,
	looksLikeBareFunctionWordName,
	looksLikeCalendarDateName,
	looksLikeMoneyOrMetricAmountName,
	looksLikePhoneNumberName,
	looksLikePrepositionStateFragmentName,
	looksLikeRegistryIdOnlyName,
	normalizeIsoDate,
} from '@/lib/research/profiles/normalize';
import { getProfilesDbBackend } from '@/lib/research/profiles/pgPool';
import {
	countProfilesPg,
	listProfilesPg,
	searchProfilesFtsPg,
} from '@/lib/research/profiles/profilesSql';
import {
	addAlias,
	addIdentifier,
	addLocation,
	addPersonEmployment,
	findExistingProfileDuplicate,
	getProfileDetail,
	getProfileStats,
	listProfiles,
	recordDuplicateAlignmentCandidates,
	updateProfileFields,
	upsertProfile,
} from '@/lib/research/profiles/store';
import { formatHistoricEventSummaryToTimeline } from '@/lib/research/profiles/historicEventTimeline';
import { fanOutHistoricEventToRelatedProfiles } from '@/lib/research/profiles/appendMatchedMilestones';
import {
	ensureSummaryTimelineNewestFirst,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import {
	PROFILE_TYPES,
	type AliasKind,
	type IdentifierScheme,
	type LocationRole,
	type ProfileStatus,
	type ProfileType,
} from '@/lib/research/profiles/types';
import { scheduleYahooFirmEnrich } from '@/lib/research/profiles/yahooFinance';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const q = url.searchParams.get('q') || undefined;
	const typeRaw = url.searchParams.get('type') || 'all';
	const tagRaw = url.searchParams.get('tag') || undefined;
	const statusRaw = url.searchParams.get('status') || undefined;
	const corpus = url.searchParams.get('corpus') || undefined;
	const geo = url.searchParams.get('geo') || undefined;
	const countryCodeRaw = url.searchParams.get('country') || url.searchParams.get('countryCode') || undefined;
	const countryCode = countryCodeRaw ? String(countryCodeRaw).trim().toLowerCase() : undefined;
	const deedsRaw = (url.searchParams.get('deeds') || url.searchParams.get('hasDeeds') || '').trim().toLowerCase();
	const hasDeeds = deedsRaw === '1' || deedsRaw === 'true' || deedsRaw === 'yes';
	const sortRaw = (url.searchParams.get('sort') || '').trim().toLowerCase();
	const sort: 'default' | 'newest' = sortRaw === 'newest' ? 'newest' : 'default';
	const limit = Number(url.searchParams.get('limit') || 50);
	const offset = Number(url.searchParams.get('offset') || 0);
	const cursor = url.searchParams.get('cursor') || null;
	const includeStats = url.searchParams.get('stats') !== '0';
	const isLegacyStatsPoll =
		url.searchParams.get('stats') === '1' &&
		limit === 1 &&
		offset === 0 &&
		!q &&
		typeRaw === 'all' &&
		!tagRaw &&
		!statusRaw &&
		!corpus &&
		!geo &&
		!countryCode &&
		!hasDeeds;
	const statsOnly =
		url.searchParams.get('statsOnly') === '1' ||
		url.searchParams.get('statsOnly') === 'true' ||
		isLegacyStatsPoll;

	if (statsOnly) {
		try {
			if (getProfilesDbBackend() === 'postgres') {
				const totalProfiles = await countProfilesPg();
				return NextResponse.json(
					{
						ok: true,
						profiles: [],
						total: totalProfiles,
						stats: { totalProfiles, backend: 'postgres' },
					},
					{ headers: { 'Cache-Control': 'no-store' } },
				);
			}
			// Header / tab counts poll this every ~15s — always re-count so backfills show up.
			const stats = getProfileStats({ fresh: true });
			return NextResponse.json(
				{ ok: true, profiles: [], total: stats.totalProfiles, stats },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			return NextResponse.json({ ok: false, error: message }, { status: 500 });
		}
	}

	const profileType =
		typeRaw === 'all' || typeRaw === 'actors' || typeRaw === 'narratives'
			? typeRaw
			: PROFILE_TYPES.includes(typeRaw as ProfileType)
				? (typeRaw as ProfileType)
				: 'all';
	const tag =
		tagRaw && PROFILE_TYPES.includes(tagRaw as ProfileType)
			? (tagRaw as ProfileType)
			: undefined;

	try {
		if (getProfilesDbBackend() === 'postgres') {
			const lim = Math.max(1, Math.min(100, limit || 50));
			const rows = q
				? await searchProfilesFtsPg(q, lim)
				: await listProfilesPg({ limit: lim, offset: Math.max(0, offset || 0) });
			const total = await countProfilesPg();
			const profiles = rows.map((r) => ({
				id: String(r.id),
				slug: String(r.slug),
				profileType: String(r.profile_type),
				name: String(r.name),
				status: String(r.status || 'active'),
				updatedAt: r.updated_at ? String(r.updated_at) : null,
			}));
			return NextResponse.json(
				{ ok: true, profiles, total, nextCursor: null, stats: includeStats ? { totalProfiles: total, backend: 'postgres' } : undefined },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		const { profiles, total, nextCursor } = listProfiles({
			query: q,
			profileType,
			tag,
			status: statusRaw as ProfileStatus | undefined,
			corpus,
			geo,
			countryCode,
			hasDeeds: hasDeeds || undefined,
			sort,
			limit,
			offset,
			cursor,
		});
		const stats = includeStats ? getProfileStats() : undefined;
		return NextResponse.json(
			{ ok: true, profiles, total, nextCursor, stats },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		const body = (await request.json()) as Record<string, unknown>;
		const profileType = String(body.profileType || '').trim() as ProfileType;
		const name = String(body.name || '').trim();
		if (!name) {
			return NextResponse.json({ ok: false, error: 'name is required' }, { status: 400 });
		}
		if (!PROFILE_TYPES.includes(profileType)) {
			return NextResponse.json(
				{ ok: false, error: `profileType must be one of: ${PROFILE_TYPES.join(', ')}` },
				{ status: 400 },
			);
		}
		// Timeline date labels ("Sep 1976", "Jul 2002", "Pre-2016", "Mid-2016") are never profile names.
		if (looksLikeCalendarDateName(name)) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Calendar date / period labels (e.g. Sep 1976, Jul 2002, 1976-09, Pre-2016, Mid-2016) cannot be profile names — use timeline entries instead.',
				},
				{ status: 400 },
			);
		}
		// Truncated deed fragments ("OF, OKLAHOMA INC") are never firm names.
		if (looksLikePrepositionStateFragmentName(name)) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Preposition/state fragments (e.g. OF, OKLAHOMA INC) cannot be profile names — keep the full legal party name.',
				},
				{ status: 400 },
			);
		}
		// Bare function words ("not", "the", "inc") are never profile names — even forceCreate.
		if (looksLikeBareFunctionWordName(name)) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Function words and bare legal suffixes (e.g. not, the, and, Inc, LLC) cannot be profile names — need a validated entity.',
				},
				{ status: 400 },
			);
		}
		// Phone numbers are contact identifiers, never profile names — even forceCreate.
		if (looksLikePhoneNumberName(name)) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Phone numbers (e.g. (817) 460-8175, 817-460-8175) cannot be profile names — keep them as soft phone metadata or source_id phone:+E164 on the owning person/firm.',
				},
				{ status: 400 },
			);
		}
		// Raw NMLS / CRD / EIN / CIK / LEI strings are identifiers, not firms — even forceCreate.
		if (looksLikeRegistryIdOnlyName(name)) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Registry ID strings (e.g. NMLS ID 3274, CRD #7350, EIN, CIK, LEI) cannot be profile names — attach them as identifiers on the operating company.',
				},
				{ status: 400 },
			);
		}
		// Currency / market-cap chips ("$1.4B", "1.4 billion") are valuations, not firms — even forceCreate.
		if (looksLikeMoneyOrMetricAmountName(name)) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Money / valuation amount labels (e.g. $1.4B, 1.4 billion, USD 500M) cannot be profile names — keep them on entity_valuations or summary prose.',
				},
				{ status: 400 },
			);
		}

		// Reject bare single-word names for person / region / historic_event profiles unless forceCreate is set.
		if (body.forceCreate !== true) {
			if (profileType === 'person') {
				const withoutHonorific = name
					.replace(/^(?:mr|mrs|ms|miss|dr|prof|judge|justice|chief\s+justice|associate\s+justice|sen|rep|gov|gen|lt\s*gen|maj\s*gen|brig\s*gen|col|lt\s*col|maj|capt|lt|sgt|rev|hon|sir|lord|lady)\.?\s+/i, '')
					.trim();
				const tokens = withoutHonorific.split(/\s+/).filter((t) => t.replace(/[^a-z]/gi, '').length >= 2);
				if (tokens.length < 2) {
					return NextResponse.json(
						{
							ok: false,
							error: 'Person profiles require a full name (first and last name) — single-name profiles are not allowed.',
						},
						{ status: 400 },
					);
				}
			} else if ((profileType === 'region' || profileType === 'structure' || profileType === 'historic_event') && !/\s/.test(name)) {
				return NextResponse.json(
					{
						ok: false,
						error: `${profileType === 'region' ? 'Region' : profileType === 'structure' ? 'Structure' : 'Historic event'} profiles require a specific multi-word name — single-word profiles are not allowed.`,
					},
					{ status: 400 },
				);
			}
		}

		const metaInput: Record<string, unknown> =
			body.metadata && typeof body.metadata === 'object'
				? { ...(body.metadata as Record<string, unknown>) }
				: {};
		if (Array.isArray(body.categoryTags)) {
			metaInput.categoryTags = body.categoryTags
				.map((t) => String(t) as ProfileType)
				.filter((t) => PROFILE_TYPES.includes(t) && t !== 'person');
		}

		// Public listed firms: correct wrong types (e.g. government:Walmart) and
		// reuse the canonical firm card when ticker already exists. Yahoo enrich
		// runs in the background via FlareSolverr (does not block this request).
		const skipFirmFilter = body.skipFirmIdentityFilter === true;
		const identity = skipFirmFilter
			? null
			: resolveFirmIdentityOnCreate(name, profileType);
		let effectiveType = profileType;
		if (identity?.correctedType) {
			effectiveType = identity.resolvedType;
			metaInput.identityFilter = {
				correctedFrom: identity.requestedType,
				warnings: identity.warnings,
				ticker: identity.known?.ticker || null,
				exchange: identity.known?.exchange || null,
			};
		}
		if (identity?.known) {
			metaInput.ticker = metaInput.ticker || identity.known.ticker;
			metaInput.exchange = metaInput.exchange || identity.known.exchange;
			metaInput.legalName = metaInput.legalName || identity.known.legalName;
		}

		if (identity?.existingFirm && identity.known) {
			const existingId = identity.existingFirm.id;
			addIdentifier({
				profileId: existingId,
				scheme: 'ticker',
				value: identity.known.ticker,
				sourceCorpus: body.sourceCorpus ? String(body.sourceCorpus) : 'manual',
			});
			if (identity.known.legalName) {
				addAlias({
					profileId: existingId,
					alias: identity.known.legalName,
					aliasKind: 'other_name',
					sourceCorpus: body.sourceCorpus ? String(body.sourceCorpus) : 'manual',
				});
			}
			scheduleYahooFirmEnrich(existingId, identity.known.ticker, {
				exchange: identity.known.exchange,
			});
			const detail = getProfileDetail(existingId);
			return NextResponse.json(
				{
					ok: true,
					profile: detail?.profile || identity.existingFirm,
					identityFilter: {
						reusedExistingFirm: true,
						correctedType: identity.correctedType,
						warnings: identity.warnings,
						ticker: identity.known.ticker,
						yahooEnrichScheduled: true,
					},
				},
				{ status: 200, headers: { 'Cache-Control': 'no-store' } },
			);
		}

		const autoFormatDisabled =
			body.autoFormatTimeline === false ||
			body.autoFormatTimeline === 0 ||
			body.autoFormatTimeline === '0' ||
			body.autoFormatTimeline === 'false';
		let initialSummary = body.summary ? String(body.summary) : '';
		let initialStartDate = body.startDate ? String(body.startDate) : null;
		let autoFormattedHistoric = false;
		if (effectiveType === 'historic_event' && initialSummary.trim() && !autoFormatDisabled) {
			const sourceTag =
				typeof metaInput.newsFeedId === 'string' && metaInput.newsFeedId.trim()
					? metaInput.newsFeedId.trim()
					: null;
			const sourceUrl =
				typeof metaInput.sourceUrl === 'string' && metaInput.sourceUrl.trim()
					? metaInput.sourceUrl.trim()
					: null;
			const formatted = formatHistoricEventSummaryToTimeline(initialSummary, {
				title: name,
				startDate: initialStartDate,
				sourceTag,
				sourceUrl,
			});
			if (formatted.changed) {
				initialSummary = formatted.summary;
				autoFormattedHistoric = true;
				if (!initialStartDate && formatted.inferredStartDate) {
					initialStartDate = clampStartDateNotAfterToday(formatted.inferredStartDate);
				}
				metaInput.overviewStyle = metaInput.overviewStyle || 'lead_plus_timeline_rail';
				metaInput.formatMode = metaInput.formatMode || 'dated_expressive';
				metaInput.formattedBy = metaInput.formattedBy || 'auto-historic-timeline';
			}
		}

		// Extra duplicate validation check before creating a new profile.
		// Catches existing profiles matching by identifier, Wikipedia URL, canonical org variants
		// (leading "The", "U.S." <-> "United States", legal suffixes, parens, cross-category), or person name/alias.
		const forceCreate = body.forceCreate === true;
		if (!forceCreate) {
			const inputAliases = Array.isArray(body.aliases)
				? body.aliases
						.map((a) => (typeof a === 'string' ? a : a && typeof a === 'object' ? String((a as Record<string, unknown>).alias || '') : ''))
						.filter(Boolean)
				: [];
			const inputIdents = Array.isArray(body.identifiers)
				? body.identifiers
						.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
						.map((x) => ({ scheme: String(x.scheme || ''), value: String(x.value || '') }))
						.filter((x) => x.scheme && x.value)
				: [];
			const dupHit = findExistingProfileDuplicate({
				name,
				profileType: effectiveType,
				aliases: inputAliases,
				identifiers: inputIdents,
				startDate: body.startDate ? String(body.startDate) : null,
				endDate: body.endDate ? String(body.endDate) : null,
				metadata: metaInput,
			});
			if (dupHit) {
				const ep = dupHit.profile;
				return NextResponse.json(
					{
						ok: false,
						duplicate: true,
						matchReason: dupHit.matchReason,
						error: `A matching profile already exists: "${ep.name}" (${ep.profileType.replace(/_/g, ' ')} — ${dupHit.matchReason}).`,
						existingProfile: {
							id: ep.id,
							slug: ep.slug,
							name: ep.name,
							profileType: ep.profileType,
							primaryLocation: dupHit.primaryLocation,
						},
					},
					{ status: 409, headers: { 'Cache-Control': 'no-store' } },
				);
			}
		}

		let resolvedStartDate = initialStartDate ? normalizeIsoDate(initialStartDate).date || initialStartDate.trim() : null;
		let resolvedEndDate = body.endDate ? normalizeIsoDate(String(body.endDate)).date || String(body.endDate).trim() : null;
		let autoDateMeta: { qid: string | null; wikiUrl: string | null } = { qid: null, wikiUrl: null };
		// Auto-resolve only when start/end missing — never upgrade a user year/month to a guessed day.
		if (!resolvedStartDate || !resolvedEndDate) {
			try {
				const dateHit = await resolveEntityStartEndDates({
					name,
					profileType: effectiveType,
					summary: initialSummary,
					allowWebLookup: effectiveType !== 'region' && effectiveType !== 'structure',
				});
				if (!resolvedStartDate && dateHit.startDate) {
					resolvedStartDate = dateHit.startDate;
				}
				if (!resolvedEndDate && dateHit.endDate) resolvedEndDate = dateHit.endDate;
				autoDateMeta = { qid: dateHit.qid, wikiUrl: dateHit.wikiUrl };
			} catch {
				/* non-fatal — continue with user-provided dates */
			}
		}

		let profile = upsertProfile({
			profileType: effectiveType,
			name,
			slug: body.slug ? String(body.slug) : undefined,
			status: (body.status ? String(body.status) : 'pinned') as ProfileStatus,
			summary: initialSummary,
			startDate: resolvedStartDate,
			endDate: resolvedEndDate,
			metadata: Object.keys(metaInput).length ? metaInput : undefined,
			sourceCorpus: body.sourceCorpus ? String(body.sourceCorpus) : 'manual',
			skipDuplicateCheck: forceCreate,
		});
		if (autoDateMeta.qid) {
			addIdentifier({ profileId: profile.id, scheme: 'wikidata', value: autoDateMeta.qid, sourceCorpus: 'date-resolver' });
		}
		if (autoDateMeta.wikiUrl) {
			addIdentifier({ profileId: profile.id, scheme: 'url', value: autoDateMeta.wikiUrl, sourceCorpus: 'date-resolver' });
		}
		// Immediately surface any potential duplicate candidates in /profiles/alignments.
		recordDuplicateAlignmentCandidates(profile.id);

		let timelineSync: ReturnType<typeof syncSummaryTimelineToEntries> | null = null;
		const syncDisabled =
			body.syncTimelineFromSummary === false ||
			body.syncTimelineFromSummary === 0 ||
			body.syncTimelineFromSummary === '0' ||
			body.syncTimelineFromSummary === 'false';
		if (!syncDisabled && profile.summary.trim()) {
			let summaryForSync = profile.summary;
			const reorder = await ensureSummaryTimelineNewestFirst(summaryForSync, {
				useOllama: false,
				eventDateLabel: profile.startDate,
			});
			if (reorder.changed && reorder.summary !== summaryForSync) {
				const rewritten = updateProfileFields(profile.id, { summary: reorder.summary });
				if (rewritten) {
					profile = rewritten;
					summaryForSync = rewritten.summary || reorder.summary;
				} else {
					summaryForSync = reorder.summary;
				}
			}
			timelineSync = syncSummaryTimelineToEntries(profile.id, {
				summary: summaryForSync,
				mirrorToRelated: body.mirrorTimelineToRelated !== false,
			});
			if (timelineSync.parsed > 0 || autoFormattedHistoric || reorder.changed) {
				const nextMeta = {
					...(profile.metadata || {}),
					overviewStyle: 'lead_plus_timeline_rail',
					formatMode:
						typeof (profile.metadata || {}).formatMode === 'string'
							? (profile.metadata as { formatMode?: string }).formatMode
							: 'dated_expressive',
					timelineSyncedAt: new Date().toISOString(),
					timelineSyncedCount: timelineSync.upsertedOwn,
				};
				profile = updateProfileFields(profile.id, { metadata: nextMeta }) || profile;
			}
		}

		// Milestone peer fan-out only when a new historic_event is created (once).
		if (effectiveType === 'historic_event' && profile?.id) {
			const meta = (profile.metadata || {}) as Record<string, unknown>;
			const alreadyFanned =
				typeof meta.milestoneFanOutAt === 'string' && String(meta.milestoneFanOutAt).trim().length > 0;
			if (!alreadyFanned) {
				try {
					fanOutHistoricEventToRelatedProfiles(profile.id);
				} catch {
					/* best-effort */
				}
				profile =
					updateProfileFields(profile.id, {
						metadata: { milestoneFanOutAt: new Date().toISOString() },
					}) || profile;
			}
		}

		if (identity?.known) {
			addIdentifier({
				profileId: profile.id,
				scheme: 'ticker',
				value: identity.known.ticker,
				sourceCorpus: body.sourceCorpus ? String(body.sourceCorpus) : 'manual',
			});
			if (identity.known.legalName) {
				addAlias({
					profileId: profile.id,
					alias: identity.known.legalName,
					aliasKind: 'other_name',
					sourceCorpus: body.sourceCorpus ? String(body.sourceCorpus) : 'manual',
				});
			}
			if (effectiveType === 'firm') {
				scheduleYahooFirmEnrich(profile.id, identity.known.ticker, {
					exchange: identity.known.exchange,
				});
			}
		}

		if (profileType === 'person' && Array.isArray(body.employmentHistory)) {
			for (const emp of body.employmentHistory as Array<Record<string, unknown>>) {
				if (!emp?.orgName) continue;
				addPersonEmployment({
					personIdOrSlug: profile.id,
					orgName: String(emp.orgName),
					orgCategory: emp.orgCategory ? (String(emp.orgCategory) as ProfileType) : undefined,
					role: emp.role ? String(emp.role) : null,
					startDate: emp.startDate ? String(emp.startDate) : null,
					endDate: emp.endDate ? String(emp.endDate) : null,
					isCurrent: typeof emp.isCurrent === 'boolean' ? emp.isCurrent : undefined,
					location: emp.location ? String(emp.location) : null,
					notes: emp.notes ? String(emp.notes) : null,
					sourceCorpus: 'manual',
				});
			}
		}

		if (Array.isArray(body.aliases)) {
			for (const a of body.aliases) {
				if (typeof a === 'string') {
					addAlias({ profileId: profile.id, alias: a, sourceCorpus: 'manual' });
				} else if (a && typeof a === 'object') {
					const obj = a as Record<string, unknown>;
					addAlias({
						profileId: profile.id,
						alias: String(obj.alias || ''),
						aliasKind: (obj.aliasKind ? String(obj.aliasKind) : 'name') as AliasKind,
						sourceCorpus: 'manual',
					});
				}
			}
		}

		if (Array.isArray(body.identifiers)) {
			for (const idItem of body.identifiers as Array<Record<string, unknown>>) {
				if (!idItem?.scheme || !idItem?.value) continue;
				addIdentifier({
					profileId: profile.id,
					scheme: String(idItem.scheme) as IdentifierScheme,
					value: String(idItem.value),
					sourceCorpus: 'manual',
				});
			}
		}

		if (Array.isArray(body.locations)) {
			for (const loc of body.locations as Array<Record<string, unknown>>) {
				const raw = String(loc?.raw || '').trim();
				if (!raw) continue;
				addLocation({
					profileId: profile.id,
					raw,
					city: loc.city ? String(loc.city) : null,
					county: loc.county ? String(loc.county) : null,
					state: loc.state ? String(loc.state) : null,
					country: loc.country ? String(loc.country) : null,
					role: (loc.role ? String(loc.role) : 'associated') as LocationRole,
					sourceCorpus: 'manual',
				});
			}
		}

		// Opt-in only — do not auto-run research/fill on create (manual, news_rss, or otherwise).
		// Explicit Hydrate / gear fill-all / `autoResearch: true` still starts the pipeline.
		const skipAutoResearch =
			body.skipAutoResearch === true ||
			body.skipAutoResearch === 1 ||
			body.skipAutoResearch === '1' ||
			body.skipAutoResearch === 'true';
		const forceAutoResearch =
			body.autoResearch === true ||
			body.autoResearch === 1 ||
			body.autoResearch === '1' ||
			body.autoResearch === 'true';
		const autoResearchScheduled =
			!skipAutoResearch &&
			forceAutoResearch &&
			shouldScheduleAutoResearch(profile.id, { force: true });
		if (autoResearchScheduled) {
			const pid = profile.id;
			clearResearchStopLatch();
			after(async () => {
				try {
					await runAutoProfileResearchPipeline(pid, {
						trigger: 'create',
						force: forceAutoResearch,
					});
				} catch (err) {
					console.error('[auto-research] create pipeline failed', err);
				}
			});
		}

		return NextResponse.json(
			{
				ok: true,
				profile,
				...(timelineSync ? { timelineSync, autoFormattedHistoric } : {}),
				...(autoResearchScheduled
					? { autoResearch: { scheduled: true, trigger: 'create', profileId: profile.id } }
					: {}),
				...(identity
					? {
							identityFilter: {
								reusedExistingFirm: false,
								correctedType: identity.correctedType,
								warnings: identity.warnings,
								ticker: identity.known?.ticker || null,
								yahooEnrichScheduled: Boolean(identity.known && effectiveType === 'firm'),
							},
						}
					: {}),
			},
			{ status: 201, headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
