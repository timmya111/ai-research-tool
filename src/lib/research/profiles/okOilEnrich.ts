/**
 * Live Oklahoma OCC RBDMS wells + CLO mineral-lease enrich for a single profile.
 * Free ArcGIS REST — no API key. Also promotes qualifying geometrics / WMM when
 * coordinates are available (OCC well coords or existing metadata.geometrics sites).
 *
 * Gate: probe OCC operator + CLO OwnerName first. Well-name / lease-name hits alone
 * (e.g. CHASE ##1 under Foundation Energy) are NOT include evidence — they are
 * lease surnames. Feed the probe into Ollama so synthesis does not invent oil/geo.
 */
import {
	anchorQualifiesForGeometrics,
	formatGeometricsMarkdownTable,
	type GeometricsPayload,
	type GeometricsSite,
} from '@/lib/research/profiles/geometrics';
import {
	getProfileDetail,
	updateProfileFields,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';

const OCC_WELLS =
	'https://gis.occ.ok.gov/server/rest/services/Hosted/RBDMS_WELLS/FeatureServer/2/query';
const CLO_MINERAL =
	'https://gis.clo.ok.gov/server/rest/services/Public/OKLeaseData_External/FeatureServer/1/query';
const NOAA_WMM =
	'https://www.ngdc.noaa.gov/geomag-web/calculators/calculateIgrfwmm';

const CORPUS = 'ok-oil-live-enrich';
const MAX_WELLS = 12;
const MAX_LEASES = 10;

export type OkOilEnrichReport = {
	ok: boolean;
	skipped?: string;
	wells: number;
	leases: number;
	timelineWrites: number;
	geometricsUpdated: boolean;
	wmmFetched: boolean;
	/** API probe decision: include oil/geo from OCC/CLO evidence. */
	include?: boolean;
	probe?: OkOilApiProbe;
};

export type OkOilApiHit = {
	kind: 'occ_operator' | 'clo_owner' | 'occ_well_name';
	label: string;
	operatorOrOwner: string;
	county?: string;
	apiOrLease?: string;
};

export type OkOilApiProbe = {
	profileName: string;
	oilish: boolean;
	bankish: boolean;
	opTokens: string[];
	wellTokens: string[];
	operatorHits: OkOilApiHit[];
	cloOwnerHits: OkOilApiHit[];
	/** Weak signal only — lease/well surnames under other operators. */
	wellNameOnlyHits: OkOilApiHit[];
	/** True when OCC operator and/or CLO OwnerName evidence ties this firm to OK oil/minerals. */
	include: boolean;
	reason: string;
	probedAt: string;
};

function escapeSqlLiteral(s: string): string {
	return String(s || '').replace(/'/g, "''");
}

function escapeRegex(s: string): string {
	return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word token match so ARVEST does not hit HARVEST OIL & GAS. */
function tokenAsWholeWord(haystack: string, token: string): boolean {
	const t = String(token || '').trim().toUpperCase();
	if (t.length < 3) return false;
	const hay = String(haystack || '').toUpperCase();
	const re = new RegExp(`(?:^|[^A-Z0-9])${escapeRegex(t)}(?:[^A-Z0-9]|$)`);
	return re.test(hay);
}

function operatorTokens(name: string): string[] {
	const raw = String(name || '')
		.toUpperCase()
		.replace(/[^\w\s&]/g, ' ')
		.replace(/\b(INC|LLC|LP|LTD|CORP|CO|COMPANY|THE|OF|AND|&)\b/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const parts = raw.split(' ').filter((t) => t.length >= 3);
	const out: string[] = [];
	if (parts.length >= 2) out.push(parts.slice(0, 2).join(' '));
	if (parts.length >= 1) out.push(parts[0]!);
	if (parts.length >= 3) out.push(parts.slice(0, 3).join(' '));
	return [...new Set(out)].slice(0, 4);
}

function wellNameTokens(name: string): string[] {
	const parts = String(name || '')
		.toUpperCase()
		.replace(/[^\w\s]/g, ' ')
		.replace(/\b(INC|LLC|LP|LTD|CORP|CO|COMPANY|BANK|TRUST|THE|OF|AND)\b/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.split(' ')
		.filter((t) => t.length >= 4);
	return [...new Set(parts)].slice(0, 3);
}

/**
 * Strong operator/OwnerName match for include decisions.
 * Non-oil firms need a multi-token phrase (or 2+ distinct tokens) so
 * "CHASE" alone does not claim CHASE EXPLORATION for Chase Bank.
 */
function strongFieldMatch(
	field: string,
	opTokens: string[],
	opts: { oilish: boolean },
): boolean {
	const f = String(field || '').trim();
	if (!f || !opTokens.length) return false;
	const phrase = opTokens.find((t) => t.includes(' '));
	if (phrase && tokenAsWholeWord(f, phrase.split(' ')[0]!) && tokenAsWholeWord(f, phrase.split(' ')[1]!)) {
		// Prefer contiguous phrase when both words present
		if (f.toUpperCase().includes(phrase.toUpperCase())) return true;
		if (opts.oilish) return true;
	}
	if (phrase && f.toUpperCase().includes(phrase.toUpperCase())) return true;

	const singles = opTokens.filter((t) => !t.includes(' ') && t.length >= 4);
	const hitSingles = singles.filter((t) => tokenAsWholeWord(f, t));
	if (opts.oilish) {
		// Oil firms: one solid whole-word operator token is enough (e.g. XTO, FINLEY).
		return hitSingles.length >= 1 || (phrase ? f.toUpperCase().includes(phrase.toUpperCase()) : false);
	}
	// Non-oil / banks: require two whole-word tokens, or a multi-word phrase hit.
	if (hitSingles.length >= 2) return true;
	return false;
}

async function arcgisQuery(
	url: string,
	params: Record<string, string | number | boolean>,
	timeoutMs = 25_000,
): Promise<Record<string, unknown>> {
	const u = new URL(url);
	for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		const res = await fetch(u, {
			headers: { Accept: 'application/json' },
			signal: ctrl.signal,
		});
		if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
		const json = (await res.json()) as Record<string, unknown>;
		if (json.error) throw new Error(JSON.stringify(json.error));
		return json;
	} finally {
		clearTimeout(timer);
	}
}

function featureAttrs(json: Record<string, unknown>): Array<Record<string, unknown>> {
	const features = Array.isArray(json.features) ? json.features : [];
	return features.map((f) => {
		const row = f as Record<string, unknown>;
		return (row.attributes || row.properties || row) as Record<string, unknown>;
	});
}

function looksOklahoma(detail: NonNullable<ReturnType<typeof getProfileDetail>>): boolean {
	const p = detail.profile;
	const blob = [
		p.name,
		p.summary,
		p.slug,
		...(detail.locations || []).map(
			(l) => `${l.raw || ''} ${l.city || ''} ${l.county || ''} ${l.state || ''} ${l.country || ''}`,
		),
	]
		.join(' ')
		.toLowerCase();
	if (/\boklahoma\b|\bok\b|, ok\b| ok |\/ok\b|\bstate['']?s?\s*=?\s*ok\b/.test(blob)) return true;
	if ((detail.locations || []).some((l) => String(l.state || '').toUpperCase() === 'OK')) return true;
	if (/\bbryan county\b|\bdurant\b|\btulsa\b|\bokc\b|\boklahoma city\b|\bnorman\b/.test(blob)) {
		return true;
	}
	return false;
}

function isOilEnergyish(name: string, summary: string, slug: string): boolean {
	const blob = `${name} ${summary} ${slug}`.toLowerCase();
	return /\b(oil|gas|petroleum|energy|drilling|exploration|midstream|pipeline|mineral|lease|well|xto|exxon|chevron|conocophillips|devon|continental resources|oneok|williams|enbridge|halliburton|schlumberger|baker hughes|citation oil|finley resources|noble energy)\b/.test(
		blob,
	);
}

/**
 * Banks / consumer brands must not match OCC well *lease names* (e.g. "CHASE ##1"
 * in Beaver/Carter counties is a lease surname, not Chase Bank).
 */
function isBankOrFinancialFirm(name: string, slug: string, profileType: string): boolean {
	if (String(profileType || '').toLowerCase() !== 'firm') return false;
	const blob = `${name} ${slug}`.toLowerCase();
	return /\b(bank|bancorp|banco|credit union|savings association|federal savings|national association|\bn\.?\s*a\.?\b|jpmorgan|chase bank|wells fargo|citibank|citi bank|capital one|bank of america|us bank|u\.s\. bank|morgan stanley|goldman sachs|broker(?:age)?|securities|mortgage|fintech|payment(?:s)?|visa|mastercard)\b/.test(
		blob,
	);
}

async function fetchWmm(lat: number, lon: number): Promise<{
	F_nT: number | null;
	I_deg: number | null;
	D_deg: number | null;
} | null> {
	try {
		const u = new URL(NOAA_WMM);
		u.searchParams.set('lat1', String(lat));
		u.searchParams.set('lon1', String(lon));
		u.searchParams.set('model', 'WMM');
		u.searchParams.set('startYear', String(new Date().getUTCFullYear()));
		u.searchParams.set('endYear', String(new Date().getUTCFullYear()));
		u.searchParams.set('resultFormat', 'json');
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 12_000);
		try {
			const res = await fetch(u, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
			if (!res.ok) return null;
			const json = (await res.json()) as {
				result?: Array<{ totalintensity?: number; inclination?: number; declination?: number }>;
			};
			const row = json.result?.[0];
			if (!row) return null;
			return {
				F_nT: typeof row.totalintensity === 'number' ? row.totalintensity : null,
				I_deg: typeof row.inclination === 'number' ? row.inclination : null,
				D_deg: typeof row.declination === 'number' ? row.declination : null,
			};
		} finally {
			clearTimeout(timer);
		}
	} catch {
		return null;
	}
}

/**
 * Probe OCC RBDMS + CLO mineral leases for this profile name.
 * Use before Ollama / enrich decides whether to include oil/geo content.
 */
export async function probeOkOilAndMineralsApi(
	profileName: string,
	opts: {
		oilish?: boolean;
		bankish?: boolean;
		summary?: string;
		slug?: string;
		profileType?: string;
		maxWells?: number;
		maxLeases?: number;
	} = {},
): Promise<OkOilApiProbe> {
	const name = String(profileName || '').trim();
	const slug = opts.slug || '';
	const summary = opts.summary || '';
	const oilish = opts.oilish ?? isOilEnergyish(name, summary, slug);
	const bankish =
		opts.bankish ?? isBankOrFinancialFirm(name, slug, opts.profileType || 'firm');
	const opTokens = operatorTokens(name);
	const wellTokens = oilish && !bankish ? wellNameTokens(name) : [];
	const maxWells = Math.max(1, Math.min(opts.maxWells ?? MAX_WELLS, 40));
	const maxLeases = Math.max(1, Math.min(opts.maxLeases ?? MAX_LEASES, 40));
	const probedAt = new Date().toISOString();

	const empty = (reason: string, include: boolean): OkOilApiProbe => ({
		profileName: name,
		oilish,
		bankish,
		opTokens,
		wellTokens,
		operatorHits: [],
		cloOwnerHits: [],
		wellNameOnlyHits: [],
		include,
		reason,
		probedAt,
	});

	if (!opTokens.length && !wellTokens.length && !(bankish && !oilish)) {
		return empty('no-tokens', false);
	}

	// Banks: never include, but still sample well_name collisions so Ollama sees why not.
	if (bankish && !oilish) {
		const collisionTokens = wellNameTokens(name);
		let wellNameOnlyHits: OkOilApiHit[] = [];
		if (collisionTokens.length) {
			try {
				const nameClauses = collisionTokens.map(
					(t) => `UPPER(well_name) LIKE '%${escapeSqlLiteral(t)}%'`,
				);
				const json = await arcgisQuery(OCC_WELLS, {
					where: nameClauses.join(' OR '),
					outFields: 'well_name,well_num,operator,api,county',
					returnGeometry: false,
					resultRecordCount: 8,
					f: 'json',
				});
				wellNameOnlyHits = featureAttrs(json)
					.filter((w) => {
						const wn = String(w.well_name || '');
						return collisionTokens.some((t) => tokenAsWholeWord(wn, t));
					})
					.slice(0, 6)
					.map((w) => ({
						kind: 'occ_well_name' as const,
						label: `${w.well_name || ''}${w.well_num ? ` ${w.well_num}` : ''}`.trim(),
						operatorOrOwner: String(w.operator || ''),
						county: String(w.county || '') || undefined,
						apiOrLease: w.api != null ? String(w.api) : undefined,
					}));
			} catch {
				/* non-fatal */
			}
		}
		return {
			profileName: name,
			oilish,
			bankish,
			opTokens,
			wellTokens: collisionTokens,
			operatorHits: [],
			cloOwnerHits: [],
			wellNameOnlyHits,
			include: false,
			reason: wellNameOnlyHits.length
				? `bank-not-energy: ${wellNameOnlyHits.length} well_name lease-surname collision(s) — exclude`
				: 'bank-not-energy: skip OCC/CLO include',
			probedAt,
		};
	}

	let rawWells: Array<Record<string, unknown>> = [];
	let rawLeases: Array<Record<string, unknown>> = [];

	try {
		const opClauses = opTokens.map((t) => `UPPER(operator) LIKE '%${escapeSqlLiteral(t)}%'`);
		if (opClauses.length) {
			const json = await arcgisQuery(OCC_WELLS, {
				where: opClauses.join(' OR '),
				outFields:
					'well_name,well_num,operator,api,county,wellstatus,welltype,section,township,range,sh_lat,sh_lon',
				returnGeometry: false,
				resultRecordCount: Math.max(maxWells, 20),
				f: 'json',
			});
			rawWells = featureAttrs(json);
		}
	} catch {
		/* non-fatal */
	}

	try {
		const ownerClauses = opTokens.map((t) => `UPPER(OwnerName) LIKE '%${escapeSqlLiteral(t)}%'`);
		if (ownerClauses.length) {
			const json = await arcgisQuery(CLO_MINERAL, {
				where: ownerClauses.join(' OR '),
				outFields:
					'OwnerName,LeaseNumber,CountyName,LegalDescription,STRM,TrustName,BeginDate,EndDate,GrossAcres,NetAcres',
				returnGeometry: false,
				resultRecordCount: Math.max(maxLeases, 20),
				f: 'json',
			});
			rawLeases = featureAttrs(json);
		}
	} catch {
		/* non-fatal */
	}

	let wellNameOnlyHits: OkOilApiHit[] = [];
	if (wellTokens.length) {
		try {
			const nameClauses = wellTokens.map((t) => `UPPER(well_name) LIKE '%${escapeSqlLiteral(t)}%'`);
			const json = await arcgisQuery(OCC_WELLS, {
				where: nameClauses.join(' OR '),
				outFields: 'well_name,well_num,operator,api,county',
				returnGeometry: false,
				resultRecordCount: 12,
				f: 'json',
			});
			wellNameOnlyHits = featureAttrs(json)
				.filter((w) => {
					const wn = String(w.well_name || '');
					return wellTokens.some((t) => tokenAsWholeWord(wn, t));
				})
				.slice(0, 8)
				.map((w) => ({
					kind: 'occ_well_name' as const,
					label: `${w.well_name || ''}${w.well_num ? ` ${w.well_num}` : ''}`.trim(),
					operatorOrOwner: String(w.operator || ''),
					county: String(w.county || '') || undefined,
					apiOrLease: w.api != null ? String(w.api) : undefined,
				}));
		} catch {
			/* non-fatal */
		}
	}

	const matchOpts = { oilish };
	const operatorHits: OkOilApiHit[] = rawWells
		.filter((w) => strongFieldMatch(String(w.operator || ''), opTokens, matchOpts))
		.slice(0, maxWells)
		.map((w) => ({
			kind: 'occ_operator' as const,
			label: `${w.well_name || ''}${w.well_num ? ` ${w.well_num}` : ''}`.trim(),
			operatorOrOwner: String(w.operator || ''),
			county: String(w.county || '') || undefined,
			apiOrLease: w.api != null ? String(w.api) : undefined,
		}));

	const cloOwnerHits: OkOilApiHit[] = rawLeases
		.filter((l) => strongFieldMatch(String(l.OwnerName || ''), opTokens, matchOpts))
		.slice(0, maxLeases)
		.map((l) => ({
			kind: 'clo_owner' as const,
			label: String(l.LeaseNumber || l.OwnerName || ''),
			operatorOrOwner: String(l.OwnerName || ''),
			county: String(l.CountyName || '') || undefined,
			apiOrLease: l.LeaseNumber != null ? String(l.LeaseNumber) : undefined,
		}));

	// Drop well-name hits that already appear as operator hits (same API).
	const opApis = new Set(operatorHits.map((h) => h.apiOrLease).filter(Boolean));
	wellNameOnlyHits = wellNameOnlyHits.filter((h) => !h.apiOrLease || !opApis.has(h.apiOrLease));

	let include = operatorHits.length > 0 || cloOwnerHits.length > 0;
	let reason: string;
	if (include) {
		reason = `api-evidence: OCC operator=${operatorHits.length}, CLO OwnerName=${cloOwnerHits.length}`;
	} else if (wellNameOnlyHits.length) {
		reason = `well-name-only (${wellNameOnlyHits.length}): lease/well surnames under other operators — not include evidence`;
	} else {
		reason = 'no OCC operator or CLO OwnerName hits';
	}

	// Oilish firms may still attach well-name matches as secondary (handled in enrich).
	if (!include && oilish && wellNameOnlyHits.length && !bankish) {
		include = true;
		reason = `oilish-well-name: ${wellNameOnlyHits.length} well_name hits for energy firm`;
	}

	return {
		profileName: name,
		oilish,
		bankish,
		opTokens,
		wellTokens,
		operatorHits,
		cloOwnerHits,
		wellNameOnlyHits,
		include,
		reason,
		probedAt,
	};
}

/** Compact evidence block for Ollama synthesis prompts. */
export function formatOkOilProbeForOllama(probe: OkOilApiProbe): string {
	const lines: string[] = [
		'Oklahoma OCC / CLO oil & minerals API probe (authoritative for include/exclude):',
		`- Profile: ${probe.profileName}`,
		`- oilish=${probe.oilish} bankish=${probe.bankish}`,
		`- Tokens: operator=[${probe.opTokens.join(', ')}] wellName=[${probe.wellTokens.join(', ') || '(none)'}]`,
		`- OCC operator hits: ${probe.operatorHits.length}`,
		...probe.operatorHits.slice(0, 5).map(
			(h) =>
				`  · ${h.label} — operator=${h.operatorOrOwner}${h.county ? ` (${h.county})` : ''}${h.apiOrLease ? ` API ${h.apiOrLease}` : ''}`,
		),
		`- CLO OwnerName (mineral lessee) hits: ${probe.cloOwnerHits.length}`,
		...probe.cloOwnerHits.slice(0, 5).map(
			(h) =>
				`  · lease ${h.label} — OwnerName=${h.operatorOrOwner}${h.county ? ` (${h.county})` : ''}`,
		),
		`- OCC well_name-only hits (WEAK — lease surnames, not this firm as operator): ${probe.wellNameOnlyHits.length}`,
		...probe.wellNameOnlyHits.slice(0, 4).map(
			(h) =>
				`  · ${h.label} — actual operator=${h.operatorOrOwner || '?'}${h.county ? ` (${h.county})` : ''}`,
		),
		`- includeOilGeo: ${probe.include}`,
		`- reason: ${probe.reason}`,
	];
	if (!probe.include) {
		lines.push(
			'GUIDANCE: Do NOT invent OCC wells, CLO mineral leases, Geophysical & Hydrogeological sections, or geomagnetic WMM blocks from name resemblance to lease/well names. County land deeds are unrelated to being an oil/gas operator.',
		);
	} else {
		lines.push(
			'GUIDANCE: You MAY reference the verified OCC operator / CLO OwnerName hits above. Prefer those API rows over web guesses. Do not treat well_name-only surname collisions as this firm\'s wells unless oilish and listed under operator hits.',
		);
	}
	return lines.join('\n');
}

/**
 * Attach live OCC wells + CLO mineral leases (+ optional WMM) for Oklahoma-linked
 * firms/people. Safe to call on non-OK profiles — returns skipped.
 * Probes APIs first; skips timeline/geophysics writes when include=false.
 */
export async function enrichOkOilAndMinerals(
	profileKey: string,
	opts: { force?: boolean; maxWells?: number; maxLeases?: number } = {},
): Promise<OkOilEnrichReport> {
	const detail = getProfileDetail(profileKey);
	if (!detail) {
		return {
			ok: false,
			skipped: 'not-found',
			wells: 0,
			leases: 0,
			timelineWrites: 0,
			geometricsUpdated: false,
			wmmFetched: false,
		};
	}

	const profile = detail.profile;
	const meta = (profile.metadata || {}) as Record<string, unknown>;
	const lastAt = meta.okOilLiveEnrichAt ? Date.parse(String(meta.okOilLiveEnrichAt)) : NaN;
	if (!opts.force && Number.isFinite(lastAt) && Date.now() - lastAt < 7 * 24 * 3600 * 1000) {
		return {
			ok: true,
			skipped: 'recent',
			wells: 0,
			leases: 0,
			timelineWrites: 0,
			geometricsUpdated: false,
			wmmFetched: false,
		};
	}

	const oilish = isOilEnergyish(profile.name, profile.summary || '', profile.slug);
	const bankish = isBankOrFinancialFirm(profile.name, profile.slug, profile.profileType);
	if (bankish && !oilish && !opts.force) {
		const probe = await probeOkOilAndMineralsApi(profile.name, {
			oilish,
			bankish,
			summary: profile.summary || '',
			slug: profile.slug,
			profileType: profile.profileType,
		});
		try {
			updateProfileFields(
				profile.id,
				{
					metadata: {
						...meta,
						okOilLiveEnrichAt: new Date().toISOString(),
						okOilApiProbe: {
							include: false,
							reason: probe.reason,
							operatorHits: 0,
							cloOwnerHits: 0,
							wellNameOnlyHits: probe.wellNameOnlyHits.length,
							probedAt: probe.probedAt,
						},
					},
				},
				undefined,
				{ sourceCorpus: CORPUS, skipAutoResearch: true },
			);
		} catch {
			/* ignore */
		}
		return {
			ok: true,
			skipped: 'bank-not-energy',
			wells: 0,
			leases: 0,
			timelineWrites: 0,
			geometricsUpdated: false,
			wmmFetched: false,
			include: false,
			probe,
		};
	}

	const okish = looksOklahoma(detail) || oilish;
	if (!okish && !opts.force) {
		return {
			ok: true,
			skipped: 'not-ok-or-energy',
			wells: 0,
			leases: 0,
			timelineWrites: 0,
			geometricsUpdated: false,
			wmmFetched: false,
		};
	}

	const maxWells = Math.max(1, Math.min(opts.maxWells ?? MAX_WELLS, 40));
	const maxLeases = Math.max(1, Math.min(opts.maxLeases ?? MAX_LEASES, 40));
	const probe = await probeOkOilAndMineralsApi(profile.name, {
		oilish,
		bankish,
		summary: profile.summary || '',
		slug: profile.slug,
		profileType: profile.profileType,
		maxWells,
		maxLeases,
	});

	const stampProbeMeta = (extra: Record<string, unknown> = {}) => {
		try {
			updateProfileFields(
				profile.id,
				{
					metadata: {
						...meta,
						...extra,
						okOilLiveEnrichAt: new Date().toISOString(),
						okOilLiveWells: probe.operatorHits.length,
						okOilLiveLeases: probe.cloOwnerHits.length,
						okOilApiProbe: {
							include: probe.include,
							reason: probe.reason,
							operatorHits: probe.operatorHits.length,
							cloOwnerHits: probe.cloOwnerHits.length,
							wellNameOnlyHits: probe.wellNameOnlyHits.length,
							probedAt: probe.probedAt,
							samples: {
								operators: probe.operatorHits.slice(0, 3).map((h) => h.operatorOrOwner),
								clo: probe.cloOwnerHits.slice(0, 3).map((h) => h.operatorOrOwner),
								wellNames: probe.wellNameOnlyHits.slice(0, 3).map((h) => h.label),
							},
						},
					},
				},
				undefined,
				{ sourceCorpus: CORPUS, skipAutoResearch: true },
			);
		} catch {
			/* ignore */
		}
	};

	if (!probe.include && !opts.force) {
		stampProbeMeta();
		return {
			ok: true,
			skipped: 'api-no-include',
			wells: 0,
			leases: 0,
			timelineWrites: 0,
			geometricsUpdated: false,
			wmmFetched: false,
			include: false,
			probe,
		};
	}

	// Re-fetch full attrs for wells/leases we will write (probe samples may be truncated).
	const opTokens = probe.opTokens;
	const wellTokens = probe.include && oilish && !bankish ? probe.wellTokens : [];
	let wells: Array<Record<string, unknown>> = [];
	let leases: Array<Record<string, unknown>> = [];

	try {
		const opClauses = opTokens.map((t) => `UPPER(operator) LIKE '%${escapeSqlLiteral(t)}%'`);
		const nameClauses = wellTokens.map((t) => `UPPER(well_name) LIKE '%${escapeSqlLiteral(t)}%'`);
		const whereParts = [...opClauses, ...nameClauses];
		if (whereParts.length) {
			const json = await arcgisQuery(OCC_WELLS, {
				where: whereParts.join(' OR '),
				outFields:
					'well_name,well_num,operator,api,county,wellstatus,welltype,section,township,range,sh_lat,sh_lon',
				returnGeometry: false,
				resultRecordCount: maxWells * 2,
				f: 'json',
			});
			const matchOpts = { oilish };
			wells = featureAttrs(json)
				.filter((w) => {
					const op = String(w.operator || '');
					const wn = String(w.well_name || '');
					if (strongFieldMatch(op, opTokens, matchOpts)) return true;
					if (oilish && !bankish && wellTokens.some((t) => tokenAsWholeWord(wn, t))) return true;
					return false;
				})
				.slice(0, maxWells);
		}
	} catch {
		/* non-fatal */
	}

	try {
		const ownerClauses = opTokens.map((t) => `UPPER(OwnerName) LIKE '%${escapeSqlLiteral(t)}%'`);
		if (ownerClauses.length) {
			const json = await arcgisQuery(CLO_MINERAL, {
				where: ownerClauses.join(' OR '),
				outFields:
					'OwnerName,LeaseNumber,CountyName,LegalDescription,STRM,TrustName,BeginDate,EndDate,GrossAcres,NetAcres',
				returnGeometry: false,
				resultRecordCount: maxLeases * 2,
				f: 'json',
			});
			leases = featureAttrs(json)
				.filter((l) => strongFieldMatch(String(l.OwnerName || ''), opTokens, { oilish }))
				.slice(0, maxLeases);
		}
	} catch {
		/* non-fatal */
	}

	if (!wells.length && !leases.length) {
		stampProbeMeta();
		return {
			ok: true,
			skipped: 'api-filtered-empty',
			wells: 0,
			leases: 0,
			timelineWrites: 0,
			geometricsUpdated: false,
			wmmFetched: false,
			include: probe.include,
			probe,
		};
	}

	let timelineWrites = 0;
	const asOf = new Date().toISOString().slice(0, 10);
	const geoSites: GeometricsSite[] = [];

	for (const w of wells) {
		const wellName = String(w.well_name || '').trim();
		const wellNum = String(w.well_num || '').trim();
		const api = String(w.api || '').trim();
		const county = String(w.county || '').trim();
		const operator = String(w.operator || '').trim();
		const status = String(w.wellstatus || '').trim();
		const lat = typeof w.sh_lat === 'number' ? w.sh_lat : Number(w.sh_lat);
		const lon = typeof w.sh_lon === 'number' ? w.sh_lon : Number(w.sh_lon);
		const title = `OCC well ${wellName}${wellNum ? ` #${wellNum}` : ''}${county ? ` (${county} County, OK)` : ''}`.slice(
			0,
			240,
		);
		const summary = [
			`Live OCC RBDMS (${asOf}): operator=${operator || '?'}; status=${status || '?'}; API=${api || '?'}.`,
			w.section != null
				? `Location: Sec ${w.section} T${w.township} R${w.range}; coords ≈ ${lat}, ${lon}.`
				: lat && lon
					? `Coords ≈ ${lat}, ${lon}.`
					: '',
		]
			.filter(Boolean)
			.join(' ')
			.slice(0, 1800);
		try {
			upsertTimelineEntry({
				profileId: profile.id,
				eventDate: asOf,
				title,
				summary,
				angle: 'land_records',
				entryKind: 'observation',
				geoLabel: county ? `${county} County, OK` : 'Oklahoma',
				confidence: 0.85,
				sourceCorpus: CORPUS,
				sourceRecordId: api ? `occ-api:${api}` : null,
				dedupeHint: `occ-well:${api || `${wellName}:${wellNum}`}`,
				metadata: { occLive: w, kind: 'occ_rbdms_well' },
			});
			timelineWrites += 1;
		} catch {
			/* ignore */
		}
		if (Number.isFinite(lat) && Number.isFinite(lon)) {
			geoSites.push({
				anchor: {
					id: `occ-${api || `${wellName}-${wellNum}`.toLowerCase().replace(/\W+/g, '-')}`,
					label: `${wellName}${wellNum ? ` #${wellNum}` : ''}`.trim(),
					lat,
					lon,
					precision: 'coordinates',
					role: 'associated',
				},
				metrics: {
					notes: `OCC ${status || 'well'}; operator ${operator || '?'}`,
				},
				sources: [OCC_WELLS],
			});
		}
	}

	for (const lease of leases) {
		const owner = String(lease.OwnerName || '').trim();
		const leaseNo = String(lease.LeaseNumber || '').trim();
		const county = String(lease.CountyName || '').trim();
		const legal = String(lease.LegalDescription || lease.STRM || '').trim();
		const begin = String(lease.BeginDate || '').slice(0, 10) || null;
		const title = `OK CLO mineral lease ${leaseNo || owner}${county ? ` (${county})` : ''}`.slice(0, 240);
		const summary = [
			`Live OK CLO (${asOf}): lessee/owner=${owner || '?'}.`,
			legal ? `Legal: ${legal}.` : '',
			lease.GrossAcres != null ? `Gross acres=${lease.GrossAcres}.` : '',
			lease.NetAcres != null ? `Net acres=${lease.NetAcres}.` : '',
		]
			.filter(Boolean)
			.join(' ')
			.slice(0, 1800);
		try {
			upsertTimelineEntry({
				profileId: profile.id,
				eventDate: begin || asOf,
				title,
				summary,
				angle: 'land_records',
				entryKind: 'observation',
				geoLabel: county ? `${county} County, OK` : 'Oklahoma',
				confidence: 0.85,
				sourceCorpus: CORPUS,
				sourceRecordId: leaseNo ? `clo-lease:${leaseNo}` : null,
				dedupeHint: `clo-lease:${leaseNo || owner}:${county}`,
				metadata: { cloLive: lease, kind: 'ok_clo_mineral_lease' },
			});
			timelineWrites += 1;
		} catch {
			/* ignore */
		}
	}

	let geometricsUpdated = false;
	let wmmFetched = false;
	const existingGeo = meta.geometrics as GeometricsPayload | undefined;
	const qualifyingExisting = (existingGeo?.sites || []).filter((s) =>
		anchorQualifiesForGeometrics(s.anchor),
	);

	const sitesForWmm = [...geoSites, ...qualifyingExisting].filter((s) => {
		const lat = s.anchor.lat;
		const lon = s.anchor.lon;
		return typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon);
	});

	if (sitesForWmm.length) {
		const primary = sitesForWmm[0]!;
		const wmm = await fetchWmm(Number(primary.anchor.lat), Number(primary.anchor.lon));
		if (wmm) {
			wmmFetched = true;
			primary.metrics = {
				...primary.metrics,
				F_nT: wmm.F_nT,
				I_deg: wmm.I_deg,
				D_deg: wmm.D_deg,
			};
			try {
				upsertTimelineEntry({
					profileId: profile.id,
					eventDate: asOf,
					title: `Geomagnetic (WMM) @ ${primary.anchor.label}`,
					summary: `F=${wmm.F_nT ?? '?'} nT; I=${wmm.I_deg ?? '?'}°; D=${wmm.D_deg ?? '?'}° (NOAA WMM; coords ${primary.anchor.lat}, ${primary.anchor.lon}).`,
					angle: 'geophysical',
					entryKind: 'observation',
					geoLabel: primary.anchor.label,
					confidence: 0.8,
					sourceCorpus: CORPUS,
					dedupeHint: `wmm:${primary.anchor.id}`,
					metadata: { wmm, kind: 'geomagnetic_wmm' },
				});
				timelineWrites += 1;
			} catch {
				/* ignore */
			}
		}

		const mergedSites = [
			...geoSites,
			...qualifyingExisting.filter((s) => !geoSites.some((g) => g.anchor.id === s.anchor.id)),
		].slice(0, 8);
		if (wmm && mergedSites[0]) {
			mergedSites[0] = {
				...mergedSites[0],
				metrics: { ...mergedSites[0].metrics, ...wmm },
			};
		}
		const payload: GeometricsPayload = {
			schemaVersion: 'geometrics.v1',
			sites: mergedSites,
			updatedAt: new Date().toISOString(),
		};
		const tableMd = mergedSites.map((s) => formatGeometricsMarkdownTable(s)).join('\n\n');
		try {
			updateProfileFields(
				profile.id,
				{
					metadata: {
						...meta,
						geometrics: payload,
						okOilLiveEnrichAt: new Date().toISOString(),
						okOilLiveWells: wells.length,
						okOilLiveLeases: leases.length,
						okOilApiProbe: {
							include: true,
							reason: probe.reason,
							operatorHits: probe.operatorHits.length,
							cloOwnerHits: probe.cloOwnerHits.length,
							wellNameOnlyHits: probe.wellNameOnlyHits.length,
							probedAt: probe.probedAt,
						},
					},
				},
				undefined,
				{ sourceCorpus: CORPUS, skipAutoResearch: true },
			);
			geometricsUpdated = true;
			const summary = String(profile.summary || '');
			if (tableMd && !/geophysical|hydrogeological/i.test(summary) && (wells.length || wmmFetched)) {
				const block = `\n\n## Geophysical & Hydrogeological\n\n${tableMd}\n`;
				updateProfileFields(
					profile.id,
					{ summary: `${summary.trim()}${block}`.slice(0, 120_000) },
					undefined,
					{ sourceCorpus: CORPUS, skipAutoResearch: true },
				);
			}
		} catch {
			/* ignore */
		}
	} else {
		stampProbeMeta({ okOilLiveWells: wells.length, okOilLiveLeases: leases.length });
	}

	return {
		ok: true,
		wells: wells.length,
		leases: leases.length,
		timelineWrites,
		geometricsUpdated,
		wmmFetched,
		include: true,
		probe,
	};
}
