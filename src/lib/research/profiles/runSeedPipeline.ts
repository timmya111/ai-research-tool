import { personSkipsCurrentIdentitySources } from './dateResolver';
/**
 * End-to-end seed stage: dual-mode ≤36 queries → parallel SearX → score gate →
 * top PDF windows → LEAD_ONLY graph edges. No Ollama.
 */
import { searchWeb } from '@/lib/research/webSearch';
import {
	putStagingBlob,
	enqueuePromote,
	startStagingJob,
	finishStagingJob,
} from '@/lib/research/profiles/stagingDb';
import type { ProfileDetail } from '@/lib/research/profiles/types';
import {
	buildBroadNameOnlyQuery,
	buildGenerationalExcludeTerms,
	buildSeedQueries,
	detectEntityMode,
	expandStateCode,
	harvestSeedVarsFromSearchHits,
	mergeHarvestedIntoSeedInput,
	parseRegionPlaceHints,
	seedDecisionVars,
	type SeedInput,
	type SeedEntityMode,
	type SeedDecisionVars,
	type HarvestedSeedVars,
} from '@/lib/research/profiles/seedQueryBuilder';
import {
	scoreAndFilterSeedResults,
	type SeedScoredHit,
} from '@/lib/research/profiles/seedScoreGate';
import {
	extractDeterministicEdges,
	scrapePdfWindows,
	type SeedGraphEdge,
} from '@/lib/research/profiles/seedPdfAndGraphExtractor';

export type SeedPipelineResult = {
	ok: boolean;
	stage: 'seed';
	detectedMode: SeedEntityMode;
	/** Decision vars kept available for search scoring / preferHosts / follow-ups. */
	seedVars: SeedDecisionVars;
	/** Broad quoted-name-only first pass (no IDs) before the rest of the seed flow. */
	broadNameQuery?: string | null;
	harvestedFromBroadSearch?: HarvestedSeedVars | null;
	queriesExecuted: number;
	queries: string[];
	rawHitCount: number;
	bannerTopScored: Array<{
		score: number;
		title: string;
		url: string;
		snippet: string;
		isPdf: boolean;
		matchedSignals: string[];
		engine?: string | null;
	}>;
	extractedGraphEdges: SeedGraphEdge[];
	durationMs: number;
	error?: string;
};

/** Map a live profile card → SeedInput (wires wall ID + expanded address/state + context). */
export function seedInputFromProfileDetail(
	detail: ProfileDetail,
	opts?: { secondaryTarget?: string },
): SeedInput {
	const p = detail.profile;
	const meta = (p.metadata || {}) as Record<string, unknown>;
	const locs = detail.locations || [];
	const loc =
		locs.find((l) => l.role === 'residence') ||
		locs.find((l) => l.role === 'associated') ||
		locs.find((l) => l.role === 'birthplace') ||
		locs[0];

	let entityType: SeedInput['entityType'] = 'auto';
	let placeKind: SeedInput['placeKind'] | undefined;
	if (p.profileType === 'person') entityType = 'person';
	else if (p.profileType === 'region') {
		entityType = 'corporate';
		placeKind = 'unknown';
	} else if (
		p.profileType === 'firm' ||
		p.profileType === 'nonprofit' ||
		p.profileType === 'government' ||
		p.profileType === 'education' ||
		p.profileType === 'medical_hospital'
	) {
		entityType = 'corporate';
	}

	const ids = detail.identifiers || [];
	const STRICT_SCHEMES = new Set([
		'finra_crd',
		'sec_cik',
		'cik',
		'lei',
		'irs_ein',
		'ein',
		'nmls',
		'sec_bd',
		'sec_ia',
		'source_id',
		'fdic_cert',
		'rssd',
	]);
	const pickId = (): string | undefined => {
		// Prefer non-CRD strict IDs for seed web search. CRD freshness is select-time
		// finra-validate / finra-sync against local Redis + live APIs, not SearX.
		const prefer = [
			ids.find((i) => /^gdi-metis-wall:/i.test(String(i.value || ''))),
			ids.find((i) => i.scheme === 'sec_cik' || i.scheme === 'cik'),
			ids.find((i) => i.scheme === 'lei'),
			ids.find((i) => i.scheme === 'irs_ein' || i.scheme === 'ein'),
			ids.find((i) => i.scheme === 'source_id'),
		].filter(Boolean)[0];
		return prefer ? String(prefer.value).trim() : undefined;
	};

	const sourceId = pickId();
	const strictIds = (() => {
		const out: Array<{ scheme: string; value: string }> = [];
		const seen = new Set<string>();
		for (const i of ids) {
			const scheme = String(i.scheme || '').trim();
			const value = String(i.value || '').trim();
			if (!value || seen.has(value.toLowerCase())) continue;
			if (scheme === 'finra_crd') continue; // local regulatory — not a SearX seed key
			if (!STRICT_SCHEMES.has(scheme) && !/^gdi-metis-wall:/i.test(value)) continue;
			seen.add(value.toLowerCase());
			out.push({ scheme: scheme || 'source_id', value });
		}
		return out.slice(0, 10);
	})();
	const fullStreetAddress = (() => {
		for (const l of locs) {
			const raw = String(l.raw || '').trim();
			if (raw.length >= 12 && /^\d/.test(raw)) return raw;
		}
		return undefined;
	})();
	const isGdiWall =
		Boolean(meta.metisFamilyHistoryCandidate === true || meta.gdiMetisVeteran) ||
		/^gdi-metis-wall:/i.test(String(sourceId || ''));

	const addressHint = loc?.raw ? String(loc.raw).trim() : undefined;

	// Parse "Zurich, Switzerland" style raw lines when city/state/country columns are empty.
	let parsedCity = loc?.city ? String(loc.city).trim() : '';
	let parsedState = loc?.state ? String(loc.state).trim() : '';
	let parsedCountry = loc?.country ? String(loc.country).trim() : '';
	if (addressHint && (!parsedCity || !parsedCountry)) {
		const parts = addressHint.split(',').map((s) => s.trim()).filter(Boolean);
		if (parts.length >= 2) {
			if (!parsedCity) parsedCity = parts[0];
			const tail = parts[parts.length - 1];
			if (!parsedCountry && /^(switzerland|canada|germany|france|mexico|japan|china|australia|united kingdom|england|scotland|ireland|united states|usa|us)$/i.test(tail)) {
				parsedCountry = /^(usa|us|united states)$/i.test(tail) ? 'United States' : tail;
			} else if (!parsedState && parts.length === 2) {
				parsedState = tail;
			} else if (!parsedState && parts.length >= 3) {
				parsedState = parts[parts.length - 2];
				if (!parsedCountry) parsedCountry = tail;
			}
		}
	}

	const addressState =
		expandStateCode(parsedState) ||
		(isGdiWall ? 'Saskatchewan' : undefined) ||
		(/switzerland/i.test(parsedCountry || addressHint || '') ? 'Switzerland' : undefined) ||
		undefined;

	const geoBits: string[] = [];
	if (parsedCity) geoBits.push(parsedCity);
	const parsedCounty = loc?.county ? String(loc.county).trim() : '';
	if (parsedCounty) geoBits.push(parsedCounty);
	const metaDeedPlace =
		meta.deedPlace && typeof meta.deedPlace === 'object'
			? (meta.deedPlace as Record<string, unknown>)
			: null;
	if (!parsedCounty && metaDeedPlace?.county) geoBits.push(String(metaDeedPlace.county).trim());
	if (addressState) geoBits.push(addressState);
	else if (parsedState) geoBits.push(expandStateCode(parsedState) || parsedState);
	if (parsedCountry && !/^\s*us\s*$/i.test(parsedCountry)) {
		const c = parsedCountry;
		if (/^ca$/i.test(c)) geoBits.push('Canada');
		else geoBits.push(expandStateCode(c) || c);
	}
	if (isGdiWall) {
		if (!geoBits.some((g) => /saskatchewan/i.test(g))) geoBits.push('Saskatchewan');
		if (!geoBits.some((g) => /^canada$/i.test(g))) geoBits.push('Canada');
	}
	const geo = [...new Set(geoBits.map((g) => g.trim()).filter(Boolean))].join(' ') || undefined;

	const contextHints: string[] = [];
	if (addressHint) contextHints.push(addressHint);
	if (parsedCity) contextHints.push(parsedCity);
	if (parsedCountry) contextHints.push(parsedCountry);
	if (isGdiWall || /m[eé]tis veterans|gabriel dumont|gdins/i.test(addressHint || '')) {
		contextHints.push(
			'Métis Veterans Memorial Wall',
			'Gabriel Dumont Institute',
			'Saskatchewan',
			'Canada',
		);
	}

	// Career / notability anchors from metadata + summary (famous executives, etc.)
	const wikiTitle = typeof meta.wikipediaTitle === 'string' ? meta.wikipediaTitle.trim() : '';
	if (wikiTitle) contextHints.push(wikiTitle.replace(/\s*\([^)]*\)\s*$/, '').trim());
	const occupation = typeof meta.occupation === 'string' ? meta.occupation.trim() : '';
	if (occupation) contextHints.push(occupation.slice(0, 80));
	const summary = String(p.summary || '');
	const firmHits = summary.match(
		/\b(?:General Motors|Chrysler|Ford Motor|Ford|BMW|Exxon|IBM|Microsoft|Google|Apple|Boeing|Amazon|Tesla|Stellantis|Fiat|Toyota|Honda|Nissan|Volkswagen|Porsche|Mercedes|Siemens|Nestlé|UBS|Credit Suisse)\b/g,
	);
	if (firmHits) {
		for (const f of [...new Set(firmHits)].slice(0, 4)) contextHints.push(f);
	}

	// Prefer explicit secondaryTarget; else first employed_by peer firm / top firm mention
	let secondary = opts?.secondaryTarget?.trim() || undefined;
	if (!secondary) {
		const links = detail.links || [];
		const emp = links.find(
			(l) =>
				l.relationType === 'employed_by' &&
				((l.fromProfileId === p.id && l.toType && l.toType !== 'person') ||
					(l.toProfileId === p.id && l.fromType && l.fromType !== 'person')),
		);
		if (emp) {
			const peerName =
				emp.fromProfileId === p.id ? emp.toName : emp.fromName;
			if (peerName && String(peerName).trim() && String(peerName).trim() !== p.name) {
				secondary = String(peerName).trim();
			}
		}
	}
	if (!secondary && firmHits?.length) secondary = firmHits[0];
	if (!secondary && /general motors|\bGM\b/i.test(summary)) secondary = 'General Motors';

	// Related names for Jr/Sr minus decisions (aliases + family / same-surname peers).
	const relatedNames: string[] = [];
	for (const a of detail.aliases || []) {
		const al = String(a.alias || '').trim();
		if (al && al.toLowerCase() !== String(p.name || '').toLowerCase()) relatedNames.push(al);
	}
	for (const l of detail.links || []) {
		const peerIsPerson =
			(l.fromProfileId === p.id && l.toType === 'person') ||
			(l.toProfileId === p.id && l.fromType === 'person');
		if (!peerIsPerson) continue;
		const rel = String(l.relationType || '');
		const role = String(l.roleLabel || '');
		const familyish =
			rel === 'family_or_associate' ||
			/father|mother|son|daughter|parent|child|sibling|brother|sister|spouse|jr|sr|senior|junior/i.test(
				`${rel} ${role}`,
			);
		if (!familyish) continue;
		const peerName = l.fromProfileId === p.id ? l.toName : l.fromName;
		if (peerName && String(peerName).trim()) relatedNames.push(String(peerName).trim());
	}
	const excludeTerms = buildGenerationalExcludeTerms(p.name, relatedNames);

	// Region city/county/state: derive geo from name/slug when locations are thin.
	let geoOut = geo;
	let addressStateOut = addressState;
	let contextHintsOut = contextHints;
	let placeKindOut = placeKind;
	if (p.profileType === 'region') {
		const metaR = meta as Record<string, unknown>;
		const hints = parseRegionPlaceHints({
			name: p.name,
			slug: p.slug,
			city: parsedCity || (typeof metaR.city === 'string' ? metaR.city : undefined),
			county: loc?.county || (typeof metaR.county === 'string' ? metaR.county : undefined),
			state:
				parsedState ||
				(typeof metaR.state === 'string'
					? metaR.state
					: typeof metaR.stateAbbrev === 'string'
						? metaR.stateAbbrev
						: undefined),
			country: parsedCountry || (typeof metaR.country === 'string' ? metaR.country : undefined),
		});
		placeKindOut = hints.kind;
		if (hints.stateFull) addressStateOut = hints.stateFull;
		else if (hints.stateAbbrev) addressStateOut = expandStateCode(hints.stateAbbrev) || hints.stateAbbrev;
		const bits = [hints.city, hints.county, hints.stateFull || hints.stateAbbrev, hints.country].filter(
			Boolean,
		) as string[];
		if (bits.length) geoOut = [...new Set(bits)].join(' ');
		if (hints.placeCore) contextHintsOut = [...contextHintsOut, hints.placeCore];
		if (hints.displayPlace) contextHintsOut = [...contextHintsOut, hints.displayPlace];
		if (hints.stateFull) contextHintsOut = [...contextHintsOut, hints.stateFull];
		if (hints.county) contextHintsOut = [...contextHintsOut, hints.county];
	}

	const requireGeoSearch =
		meta.requireGeoSearch === true ||
		meta.createContext === 'deed' ||
		String(meta.createContext || '') === 'deed';

	return {
		name: p.name,
		entityType,
		sourceId,
		strictIds: strictIds.length ? strictIds : undefined,
		fullStreetAddress,
		geo: geoOut,
		addressState: addressStateOut,
		addressHint,
		contextHints: [...new Set(contextHintsOut.map((h) => h.trim()).filter(Boolean))],
		secondaryTarget: secondary,
		excludeTerms: excludeTerms.length ? excludeTerms : undefined,
		placeKind: placeKindOut,
		requireGeoSearch: requireGeoSearch || undefined,
		skipCurrentIdentitySources:
			p.profileType === 'person'
				? personSkipsCurrentIdentitySources({
						startDate: p.startDate,
						endDate: p.endDate,
						metadata: meta,
				  }).skip
				: false,
	};
}

export async function runSeedPipeline(
	input: SeedInput,
	opts?: {
		profileId?: string | null;
		slug?: string | null;
		persistStaging?: boolean;
		minScore?: number;
		maxPdfScrapes?: number;
		onProgress?: (info: {
			phase: string;
			detail?: string;
			done?: number;
			total?: number;
		}) => void;
	},
): Promise<SeedPipelineResult> {
	const t0 = Date.now();
	const mode0 = detectEntityMode(input);
	const broadNameQuery = buildBroadNameOnlyQuery(input);
	let workingInput: SeedInput = input;
	let harvestedFromBroadSearch: HarvestedSeedVars | null = null;
	const broadRawHits: Array<{
		url: string;
		title: string;
		content?: string;
		engine?: string;
		engines?: string[];
	}> = [];

	opts?.onProgress?.({
		phase: 'broad_name',
		detail: broadNameQuery
			? `Broad name · ${broadNameQuery}`
			: `${mode0} · no broad name query`,
		total: 1,
	});

	if (broadNameQuery) {
		try {
			const broadRes = await searchWeb({
				query: broadNameQuery,
				limit: 12,
				categories: 'general,news',
			});
			if (broadRes.ok) {
				for (const h of broadRes.hits || []) {
					broadRawHits.push({
						url: h.url,
						title: h.title,
						content: h.snippet,
						engine: h.engine,
						engines: h.engine ? [String(h.engine)] : undefined,
					});
				}
			}
			harvestedFromBroadSearch = harvestSeedVarsFromSearchHits(broadRawHits, {
				subjectName: input.name,
			});
			workingInput = mergeHarvestedIntoSeedInput(input, harvestedFromBroadSearch);
			opts?.onProgress?.({
				phase: 'broad_name',
				detail: `Broad · ${broadRawHits.length} hits · harvested ${harvestedFromBroadSearch.strictIds.length} ids / ${harvestedFromBroadSearch.contextHints.length} hints`,
				done: 1,
				total: 1,
			});
		} catch {
			harvestedFromBroadSearch = null;
		}
	}

	const { mode, queries: builtQueries } = buildSeedQueries(workingInput);
	// Broad already executed — keep it listed first but skip re-search; run the rest.
	const followQueries = builtQueries.filter((q) => q !== broadNameQuery);
	const queries = broadNameQuery ? [broadNameQuery, ...followQueries] : followQueries;
	opts?.onProgress?.({
		phase: 'queries_built',
		detail: `${mode} · broad + ${followQueries.length} follow-up SearX queries`,
		total: queries.length,
	});
	let stagingJobId: string | null = null;

	if (opts?.persistStaging && opts.profileId) {
		try {
			stagingJobId = startStagingJob({
				kind: 'seed_web_search',
				profileId: opts.profileId,
				entitySlug: opts.slug || null,
				step: 'seed_searx',
				metrics: {
					mode,
					queryCount: queries.length,
					broadNameQuery,
					harvestedIds: harvestedFromBroadSearch?.strictIds?.length || 0,
				},
			});
		} catch {
			stagingJobId = null;
		}
	}

	try {
		let searxDone = broadNameQuery ? 1 : 0;
		const settled = await Promise.allSettled(
			followQueries.map(async (q) => {
				const res = await searchWeb({
					query: q,
					limit: 8,
					categories: 'general,news',
					preferHosts:
						mode === 'person'
							? (workingInput.contextHints || []).some((h) =>
									/m[eé]tis|gabriel dumont|gdi/i.test(h),
								) || /gdi-metis-wall/i.test(String(workingInput.sourceId || ''))
								? ['gdins.org', 'veterans.gc.ca', 'bac-lac.gc.ca', 'legacy.com', 'findagrave.com']
								: [
										'wikipedia.org',
										'reuters.com',
										'bloomberg.com',
										'nytimes.com',
										'wsj.com',
										'forbes.com',
										'autoblog.com',
										'gm.com',
									]
							: ['sec.gov', 'opencorporates.com', 'gleif.org', 'courtlistener.com'],
				});
				searxDone += 1;
				opts?.onProgress?.({
					phase: 'searx',
					detail: q.length > 72 ? q.slice(0, 72) + '…' : q,
					done: searxDone,
					total: queries.length,
				});
				if (!res.ok) return [];
				return (res.hits || []).map((h) => ({
					url: h.url,
					title: h.title,
					content: h.snippet,
					engine: h.engine,
					engines: h.engine ? [String(h.engine)] : undefined,
				}));
			}),
		);

		const rawResults = [
			...broadRawHits,
			...settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
		];
		opts?.onProgress?.({ phase: 'score', detail: 'Scoring / filtering hits…' });
		const decisionVars: SeedDecisionVars = {
			...seedDecisionVars(workingInput),
			harvestedFromBroadSearch: harvestedFromBroadSearch || undefined,
		};
		const topScored = scoreAndFilterSeedResults(
			rawResults,
			decisionVars,
			mode,
			opts?.minScore ?? 15,
		);
		const bannerHits = topScored.slice(0, 10);
		{
			const hostOf = (url: string) => {
				try {
					return new URL(url).hostname.replace(/^www\./i, '');
				} catch {
					return '';
				}
			};
			const hosts = [
				...new Set(bannerHits.map((h) => hostOf(h.url)).filter(Boolean)),
			].slice(0, 10);
			opts?.onProgress?.({
				phase: 'score',
				detail: hosts.length
					? `${bannerHits.length} scored · ${hosts.join(', ')}`
					: `${bannerHits.length} scored (no hosts)`,
				done: bannerHits.length,
				total: rawResults.length,
			});
		}

		const textBlocks: { text: string; url: string }[] = bannerHits.map((h) => ({
			text: `${h.title}. ${h.content || ''}`,
			url: h.url,
		}));

		const maxPdf = Math.max(0, Math.min(5, opts?.maxPdfScrapes ?? 3));
		const topPdfs = bannerHits.filter((h) => h.isPdf).slice(0, maxPdf);
		await Promise.all(
			topPdfs.map(async (pdf) => {
				try {
					const host = new URL(pdf.url).hostname.replace(/^www\./i, '');
					opts?.onProgress?.({ phase: 'pdf', detail: `PDF · ${host}` });
				} catch {
					opts?.onProgress?.({ phase: 'pdf', detail: 'PDF scrape…' });
				}
				const { status, windows } = await scrapePdfWindows(pdf.url, input.name, input.sourceId);
				if (status === 'ok') {
					for (const w of windows) textBlocks.push({ text: w, url: pdf.url });
				}
			}),
		);

		const edges = extractDeterministicEdges(input.name, textBlocks, mode);

		if (stagingJobId) {
			putStagingBlob({
				jobId: stagingJobId,
				profileId: opts?.profileId || null,
				kind: 'seed_web_search_result',
				contentType: 'application/json',
				body: JSON.stringify({
					schema: 'seed-web-search-v1',
					mode,
					input: workingInput,
					broadNameQuery,
					harvestedFromBroadSearch,
					queries,
					bannerHits: bannerHits.slice(0, 12),
					edges,
				}),
				meta: { mode, scored: bannerHits.length, edges: edges.length },
			});
			enqueuePromote({
				jobId: stagingJobId,
				profileId: opts?.profileId || null,
				entitySlug: opts?.slug || null,
				payloadKind: 'seed_lead_edges',
				payload: { mode, edges, status: 'LEAD_ONLY' },
			});
			finishStagingJob(stagingJobId, {
				status: 'completed',
				step: 'seed_done',
				metrics: {
					mode,
					queries: queries.length,
					raw: rawResults.length,
					scored: bannerHits.length,
					edges: edges.length,
					durationMs: Date.now() - t0,
				},
			});
		}

		return {
			ok: true,
			stage: 'seed',
			detectedMode: mode,
			seedVars: decisionVars,
			broadNameQuery: broadNameQuery || null,
			harvestedFromBroadSearch,
			queriesExecuted: queries.length,
			queries,
			rawHitCount: rawResults.length,
			bannerTopScored: bannerHits.map((h: SeedScoredHit) => ({
				score: h.score,
				title: h.title,
				url: h.url,
				snippet: String(h.content || '').slice(0, 220),
				isPdf: h.isPdf,
				matchedSignals: h.matchedSignals,
				engine: h.engine || null,
			})),
			extractedGraphEdges: edges,
			durationMs: Date.now() - t0,
		};
	} catch (e: unknown) {
		if (stagingJobId) {
			finishStagingJob(stagingJobId, {
				status: 'failed',
				error: e instanceof Error ? e.message : String(e),
			});
		}
		return {
			ok: false,
			stage: 'seed',
			detectedMode: detectEntityMode(input),
			seedVars: seedDecisionVars(workingInput),
			broadNameQuery: broadNameQuery || null,
			harvestedFromBroadSearch,
			queriesExecuted: queries.length,
			queries,
			rawHitCount: 0,
			bannerTopScored: [],
			extractedGraphEdges: [],
			durationMs: Date.now() - t0,
			error: e instanceof Error ? e.message : String(e),
		};
	}
}
