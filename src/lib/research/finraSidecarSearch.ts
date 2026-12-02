import { getFinraAppOrigin } from '@/lib/research/finraApp';
import { getMergedFirmFromRedis, getMergedIndividualFromRedis } from '@/lib/research/finraRedis';

export type FinraSidecarRegistry = 'finra' | 'sec' | 'both';
export type FinraSidecarEntity = 'individual' | 'firm' | 'both';

export type FinraSidecarEmployment = {
	firmId?: string;
	firmName?: string;
	begin?: string;
	end?: string;
	iaOnly?: string;
	firmBCScope?: string;
	firmIAScope?: string;
	bdSECNumber?: string;
	iaSECNumber?: string;
	city?: string;
	state?: string;
	branch?: string;
	source: 'current' | 'currentIA' | 'previous' | 'previousIA';
};

export type FinraSidecarHit = {
	registry: 'finra' | 'sec';
	entity: 'individual' | 'firm';
	crd: string;
	name: string;
	otherNames?: string[];
	scope?: string;
	bcScope?: string;
	iaScope?: string;
	disclosureFlag?: string;
	employments?: FinraSidecarEmployment[];
	connectionCount?: number;
	raw?: Record<string, unknown>;
};

function clampLimit(n: unknown, fallback = 8): number {
	const v = Number(n);
	if (!Number.isFinite(v)) return fallback;
	return Math.max(1, Math.min(25, Math.floor(v)));
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function pickString(...vals: unknown[]): string {
	for (const v of vals) {
		const s = String(v ?? '').trim();
		if (s) return s;
	}
	return '';
}

function mapSidecarEmployment(
	row: unknown,
	source: FinraSidecarEmployment['source'],
): FinraSidecarEmployment | null {
	const er = asRecord(row);
	if (!er) return null;
	const firmId = pickString(er.firmId, er.firm_id);
	const firmName = pickString(er.firmName, er.firm_name);
	if (!firmId && !firmName) return null;

	let city = pickString(er.city) || undefined;
	let state = pickString(er.state) || undefined;
	let branch: string | undefined;
	const branches = er.branchOfficeLocations;
	if (Array.isArray(branches) && branches.length) {
		const b0 = asRecord(branches[0]) || {};
		city = city || pickString(b0.city) || undefined;
		state = state || pickString(b0.state) || undefined;
		const parts = [b0.street1, b0.street2, b0.city, b0.state, b0.zipCode]
			.map((x) => String(x ?? '').trim())
			.filter(Boolean);
		if (parts.length) branch = parts.join(', ');
	}

	return {
		firmId: firmId || undefined,
		firmName: firmName || undefined,
		begin: pickString(er.registrationBeginDate, er.beginDate, er.startDate) || undefined,
		end: pickString(er.registrationEndDate, er.endDate) || undefined,
		iaOnly: pickString(er.iaOnly) || undefined,
		firmBCScope: pickString(er.firmBCScope) || undefined,
		firmIAScope: pickString(er.firmIAScope) || undefined,
		bdSECNumber: pickString(er.bdSECNumber) || undefined,
		iaSECNumber: pickString(er.iaSECNumber) || undefined,
		city,
		state,
		branch,
		source,
	};
}

function collectEmployments(...groups: Array<{ rows: unknown; source: FinraSidecarEmployment['source'] }>): FinraSidecarEmployment[] {
	const out: FinraSidecarEmployment[] = [];
	const seen = new Set<string>();
	for (const group of groups) {
		if (!Array.isArray(group.rows)) continue;
		for (const row of group.rows) {
			const mapped = mapSidecarEmployment(row, group.source);
			if (!mapped) continue;
			const key = `${mapped.firmId || ''}|${mapped.firmName || ''}|${mapped.begin || ''}|${mapped.source}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(mapped);
		}
	}
	return out;
}

function compactIndividual(row: Record<string, unknown>, registry: 'finra' | 'sec'): FinraSidecarHit | null {
	const basic = asRecord(row.basicInformation) || row;
	const crd = pickString(
		basic.individualId,
		basic.ind_crd,
		basic.ind_source_id,
		basic.crd,
		row.ind_source_id,
		row.ind_crd,
		row._id,
	);
	if (!crd) return null;
	const first = pickString(basic.ind_firstname, basic.firstName);
	const middle = pickString(basic.ind_middlename, basic.middleName);
	const last = pickString(basic.ind_lastname, basic.lastName);
	const name =
		pickString(basic.ind_name, basic.name) ||
		[first, middle, last].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() ||
		`Individual ${crd}`;
	const other = (basic.ind_other_names || basic.otherNames || row.otherNames) as unknown;
	const otherNames = Array.isArray(other)
		? other.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
		: undefined;

	// Prod search + merged/individual put employments on the hit root (siblings of basicInformation),
	// not as ind_current_employments inside basicInformation.
	const employments = collectEmployments(
		{ rows: row.currentEmployments ?? basic.currentEmployments ?? basic.ind_current_employments, source: 'current' },
		{ rows: row.currentIAEmployments ?? basic.currentIAEmployments ?? basic.ind_ia_current_employments, source: 'currentIA' },
		{ rows: row.previousEmployments ?? basic.previousEmployments, source: 'previous' },
		{ rows: row.previousIAEmployments ?? basic.previousIAEmployments, source: 'previousIA' },
	);

	const connectionCount = Number(
		basic.ind_connection_count ?? row.ind_connection_count ?? row.knownConnectionCount,
	);
	const bcScope = pickString(basic.bcScope, basic.ind_bc_scope) || undefined;
	const iaScope = pickString(basic.iaScope, basic.ind_ia_scope) || undefined;
	return {
		registry,
		entity: 'individual',
		crd,
		name,
		otherNames,
		scope: bcScope || iaScope || pickString(basic.bc_scope) || undefined,
		bcScope,
		iaScope,
		disclosureFlag:
			pickString(row.disclosureFlag, basic.disclosureFlag, row.iaDisclosureFlag, basic.iaDisclosureFlag) ||
			undefined,
		employments: employments.length ? employments : undefined,
		connectionCount: Number.isFinite(connectionCount) ? connectionCount : undefined,
	};
}

function compactFirm(row: Record<string, unknown>, registry: 'finra' | 'sec'): FinraSidecarHit | null {
	const basic = asRecord(row.basicInformation) || row;
	const crd = pickString(
		basic.firm_id,
		basic.firmId,
		basic.firm_source_id,
		row.firm_id,
		row.firmId,
		row.firm_source_id,
		row._id,
	);
	if (!crd) return null;
	const name =
		pickString(basic.firm_name, basic.firmName, basic.iaFirmName, row.firm_name, row.firmName) ||
		`Firm ${crd}`;
	const other = (basic.firm_other_names || basic.otherNames || row.otherNames) as unknown;
	const otherNames = Array.isArray(other)
		? other.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
		: undefined;
	const connectionCount = Number(
		basic.firm_connection_count ?? row.firm_connection_count ?? row.knownConnectionCount,
	);
	const bcScope = pickString(basic.bcScope, basic.firmBCScope, basic.firm_bc_scope, basic.bc_scope) || undefined;
	const iaScope = pickString(basic.iaScope, basic.firmIAScope, basic.firm_ia_scope) || undefined;
	return {
		registry,
		entity: 'firm',
		crd,
		name,
		otherNames,
		scope: bcScope || iaScope || undefined,
		bcScope,
		iaScope,
		disclosureFlag:
			pickString(row.disclosureFlag, basic.disclosureFlag, row.iaDisclosureFlag, basic.iaDisclosureFlag) ||
			undefined,
		connectionCount: Number.isFinite(connectionCount) ? connectionCount : undefined,
	};
}

function normalizeCrdQuery(query: string): string | null {
	const digits = String(query || '')
		.trim()
		.replace(/^CRD[#:\s]*/i, '')
		.replace(/[^\d]/g, '');
	return /^\d{4,10}$/.test(digits) ? digits : null;
}

function formatCrdDisplay(hit: Pick<FinraSidecarHit, 'name' | 'entity' | 'crd'>): string {
	const kind = hit.entity === 'firm' ? 'Firm CRD#' : 'Individual CRD#';
	return `${hit.name} :: ${kind} ${hit.crd}`;
}

/**
 * Full employment detail for a person CRD from local FINRA Redis
 * (`finra:individual` + `sec:individual`). No visualizer HTTP / flat-file fallback.
 */
async function fetchMergedIndividualHit(
	crd: string,
	registry: 'finra' | 'sec' = 'finra',
): Promise<{ ok: boolean; hit: FinraSidecarHit | null; url: string; error?: string }> {
	const fromRedis = await getMergedIndividualFromRedis(crd);
	const url = fromRedis
		? `redis:${fromRedis.redisKeys.finra}+${fromRedis.redisKeys.sec}`
		: `redis:finra:individual:${crd}+sec:individual:${crd}`;
	if (fromRedis?.merged) {
		const hit = compactIndividual(fromRedis.merged, registry);
		return { ok: Boolean(hit), hit, url };
	}
	return { ok: false, hit: null, url, error: 'merged individual not found in local Redis' };
}

/**
 * Firm dossier from local FINRA Redis (`finra:firm` + `sec:firm`).
 * Firm and individual CRD namespaces overlap numerically — never treat a firm
 * hit as a person (or the reverse) without checking this endpoint.
 * No visualizer HTTP / flat-file fallback.
 */
async function fetchMergedFirmHit(
	crd: string,
	registry: 'finra' | 'sec' = 'finra',
): Promise<{ ok: boolean; hit: FinraSidecarHit | null; url: string; error?: string }> {
	const fromRedis = await getMergedFirmFromRedis(crd);
	const url = fromRedis
		? `redis:${fromRedis.redisKeys.finra}+${fromRedis.redisKeys.sec}`
		: `redis:finra:firm:${crd}+sec:firm:${crd}`;
	if (fromRedis?.merged) {
		const hit = compactFirm(fromRedis.merged, registry);
		if (!hit) return { ok: false, hit: null, url, error: 'merged firm compact failed' };
		return { ok: true, hit, url };
	}
	return { ok: false, hit: null, url, error: 'merged firm not found in local Redis' };
}

/**
 * Resolve FINRA/SEC identity from **local Redis only** (`redis://127.0.0.1:6379`).
 * Numeric CRDs → `finra:{firm|individual}:{crd}` + `sec:{…}`.
 * Name search via Vercel gzip flat-file sidecars is disabled — pass a CRD.
 */
export async function searchFinraSidecar(args: {
	query?: string;
	registry?: string;
	entity?: string;
	limit?: number;
}): Promise<{ ok: boolean; result: Record<string, unknown> }> {
	const query = String(args.query || '').trim();
	if (query.length < 2) {
		return {
			ok: false,
			result: {
				ok: false,
				error: 'query must be at least 2 characters (name or CRD)',
			},
		};
	}

	const registryRaw = String(args.registry || 'both').trim().toLowerCase();
	const entityRaw = String(args.entity || 'both').trim().toLowerCase();
	const registry: FinraSidecarRegistry =
		registryRaw === 'finra' || registryRaw === 'sec' ? registryRaw : 'both';
	const entity: FinraSidecarEntity =
		entityRaw === 'individual' || entityRaw === 'firm' || entityRaw === 'person'
			? entityRaw === 'person'
				? 'individual'
				: entityRaw
			: 'both';
	const limit = clampLimit(args.limit, 8);
	const crdQuery = normalizeCrdQuery(query);

	const hits: FinraSidecarHit[] = [];
	const seen = new Set<string>();
	const errors: string[] = [];
	const sources: Array<Record<string, unknown>> = [];

	// Numeric CRD → probe firm and individual merged APIs separately.
	// The same digits can be a Firm CRD (dashboard/firm/{crd}) or an Individual CRD
	// (dashboard/individual/{crd}); never assume one without checking.
	if (crdQuery) {
		const mergedCalls: Array<Promise<{
			kind: 'merged-individual' | 'merged-firm';
			res: { ok: boolean; hit: FinraSidecarHit | null; url: string; error?: string };
		}>> = [];
		if (entity === 'both' || entity === 'individual') {
			mergedCalls.push(
				fetchMergedIndividualHit(crdQuery, 'finra').then((res) => ({
					kind: 'merged-individual' as const,
					res,
				})),
			);
		}
		if (entity === 'both' || entity === 'firm') {
			mergedCalls.push(
				fetchMergedFirmHit(crdQuery, 'finra').then((res) => ({
					kind: 'merged-firm' as const,
					res,
				})),
			);
		}
		const mergedSettled = await Promise.all(mergedCalls);
		for (const part of mergedSettled) {
			sources.push({
				url: part.res.url,
				ok: part.res.ok,
				total: part.res.hit ? 1 : 0,
				error: part.res.error,
				returned: part.res.hit ? 1 : 0,
				kind: part.kind,
				entity: part.kind === 'merged-firm' ? 'firm' : 'individual',
				crd: crdQuery,
			});
			if (part.res.ok && part.res.hit) {
				const key = `${part.res.hit.registry}:${part.res.hit.entity}:${part.res.hit.crd}`;
				if (!seen.has(key)) {
					seen.add(key);
					hits.push(part.res.hit);
				}
			} else if (part.res.error && part.res.error !== 'merged individual not found' && part.res.error !== 'merged firm not found') {
				errors.push(part.res.error);
			}
		}
	}

	// Name search via Vercel gzip flat-file sidecars is disabled — Redis has
	// per-CRD detail keys only (no search index). Require a numeric CRD.
	if (!crdQuery) {
		sources.push({
			kind: 'redis-only',
			ok: false,
			returned: 0,
			error:
				'Name search disabled: local Redis has no name index. Pass a numeric Firm or Individual CRD (or use lookup_firm_connections / Profiles).',
		});
		errors.push(
			'Name search disabled — use a numeric CRD against local Redis (finra:*/sec:* at redis://127.0.0.1:6379).',
		);
	}

	hits.sort((a, b) => {
		if (crdQuery) {
			const aExact = a.crd === crdQuery ? 1 : 0;
			const bExact = b.crd === crdQuery ? 1 : 0;
			if (bExact !== aExact) return bExact - aExact;
		}
		// Prefer labeling firm vs individual clearly when both match the same digits
		if (crdQuery && a.crd === crdQuery && b.crd === crdQuery && a.entity !== b.entity) {
			return a.entity === 'firm' ? -1 : 1;
		}
		const aEmp = a.employments?.length ?? 0;
		const bEmp = b.employments?.length ?? 0;
		if (bEmp !== aEmp) return bEmp - aEmp;
		const ac = a.connectionCount ?? -1;
		const bc = b.connectionCount ?? -1;
		if (bc !== ac) return bc - ac;
		return a.name.localeCompare(b.name);
	});

	const trimmed = hits.slice(0, limit);
	const anyOk = trimmed.length > 0;
	const resolvedKinds = [
		...new Set(trimmed.filter((h) => !crdQuery || h.crd === crdQuery).map((h) => h.entity)),
	];

	return {
		ok: anyOk,
		result: {
			ok: anyOk,
			query,
			registry,
			entity,
			origin: getFinraAppOrigin(),
			source:
				'local FINRA Redis only (finra:{firm|individual}:{crd} + sec:{…} at redis://127.0.0.1:6379 / /home/lenny/Dev/db). Vercel gzip search sidecars and visualizer HTTP fallbacks are disabled.',
			note:
				'Firm CRDs and Individual CRDs are distinct namespaces. Pass a numeric CRD — name search against the flat-file index is off. For firm rosters use lookup_firm_connections. Live BrokerCheck/AdviserInfo remain validation-only.',
			nameSearchDisabled: !crdQuery,
			crdEntityResolved: crdQuery
				? {
						crd: crdQuery,
						firm: resolvedKinds.includes('firm'),
						individual: resolvedKinds.includes('individual'),
					}
				: undefined,
			returned: trimmed.length,
			hits: trimmed.map((h) => ({
				registry: h.registry,
				entity: h.entity,
				crd: h.crd,
				crdKind: h.entity === 'firm' ? 'firm' : 'individual',
				name: h.name,
				display: formatCrdDisplay(h),
				dashboardPath:
					h.entity === 'firm'
						? `/dashboard/firm/${h.crd}`
						: `/dashboard/individual/${h.crd}`,
				otherNames: h.otherNames,
				scope: h.scope,
				bcScope: h.bcScope,
				iaScope: h.iaScope,
				disclosureFlag: h.disclosureFlag,
				employmentCount: h.employments?.length || 0,
				employments: h.employments,
				connectionCount: h.connectionCount,
			})),
			sources,
			errors: errors.length ? errors.slice(0, 4) : undefined,
			hint: anyOk
				? undefined
				: 'Prod search failed. Check FINRA app origin / network, or use inspect_canvas_graph for on-screen nodes only.',
		},
	};
}
