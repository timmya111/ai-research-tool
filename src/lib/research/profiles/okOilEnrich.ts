/**
 * Live Oklahoma OCC RBDMS wells + CLO mineral-lease enrich for a single profile.
 * Free ArcGIS REST — no API key. Also promotes qualifying geometrics / WMM when
 * coordinates are available (OCC well coords or existing metadata.geometrics sites).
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
};

function escapeSqlLiteral(s: string): string {
	return String(s || '').replace(/'/g, "''");
}

function operatorTokens(name: string): string[] {
	const raw = String(name || '')
		.toUpperCase()
		.replace(/[^\w\s&]/g, ' ')
		.replace(/\b(INC|LLC|LP|LTD|CORP|CO|COMPANY|THE|OF|AND|&)\b/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const parts = raw.split(' ').filter((t) => t.length >= 3);
	// Prefer multi-token phrases first for operator match.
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
 * Attach live OCC wells + CLO mineral leases (+ optional WMM) for Oklahoma-linked
 * firms/people. Safe to call on non-OK profiles — returns skipped.
 */
export async function enrichOkOilAndMinerals(
	profileKey: string,
	opts: { force?: boolean; maxWells?: number; maxLeases?: number } = {},
): Promise<OkOilEnrichReport> {
	const detail = getProfileDetail(profileKey);
	if (!detail) return { ok: false, skipped: 'not-found', wells: 0, leases: 0, timelineWrites: 0, geometricsUpdated: false, wmmFetched: false };

	const profile = detail.profile;
	const meta = (profile.metadata || {}) as Record<string, unknown>;
	const lastAt = meta.okOilLiveEnrichAt ? Date.parse(String(meta.okOilLiveEnrichAt)) : NaN;
	if (!opts.force && Number.isFinite(lastAt) && Date.now() - lastAt < 7 * 24 * 3600 * 1000) {
		return { ok: true, skipped: 'recent', wells: 0, leases: 0, timelineWrites: 0, geometricsUpdated: false, wmmFetched: false };
	}

	const okish = looksOklahoma(detail) || isOilEnergyish(profile.name, profile.summary || '', profile.slug);
	if (!okish && !opts.force) {
		return { ok: true, skipped: 'not-ok-or-energy', wells: 0, leases: 0, timelineWrites: 0, geometricsUpdated: false, wmmFetched: false };
	}

	const maxWells = Math.max(1, Math.min(opts.maxWells ?? MAX_WELLS, 40));
	const maxLeases = Math.max(1, Math.min(opts.maxLeases ?? MAX_LEASES, 40));
	const opTokens = operatorTokens(profile.name);
	const wellTokens = wellNameTokens(profile.name);
	if (!opTokens.length && !wellTokens.length) {
		return { ok: true, skipped: 'no-tokens', wells: 0, leases: 0, timelineWrites: 0, geometricsUpdated: false, wmmFetched: false };
	}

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
				resultRecordCount: maxWells,
				f: 'json',
			});
			wells = featureAttrs(json).slice(0, maxWells);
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
				resultRecordCount: maxLeases,
				f: 'json',
			});
			leases = featureAttrs(json).slice(0, maxLeases);
		}
	} catch {
		/* non-fatal */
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
					},
				},
				undefined,
				{ sourceCorpus: CORPUS, skipAutoResearch: true },
			);
			geometricsUpdated = true;
			// Soft-append geophysical overview block when missing and we have metrics.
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
		try {
			updateProfileFields(
				profile.id,
				{
					metadata: {
						...meta,
						okOilLiveEnrichAt: new Date().toISOString(),
						okOilLiveWells: wells.length,
						okOilLiveLeases: leases.length,
					},
				},
				undefined,
				{ sourceCorpus: CORPUS, skipAutoResearch: true },
			);
		} catch {
			/* ignore */
		}
	}

	return {
		ok: true,
		wells: wells.length,
		leases: leases.length,
		timelineWrites,
		geometricsUpdated,
		wmmFetched,
	};
}
