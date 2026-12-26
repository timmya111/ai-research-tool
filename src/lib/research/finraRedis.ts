/**
 * Local FINRA/SEC Redis reader (`redis://127.0.0.1:6379`, dump under `/home/lenny/Dev/db/redis`).
 *
 * Preferred identity source for research-tool (same keys as finra-sec-data-visualizer-canvas).
 * Live BrokerCheck / AdviserInfo APIs are for validation only — see
 * `finra-sec-data-visualizer-canvas/.github/instructions/finra-sec-api-patterns.instructions.md`.
 *
 * Keys:
 *   finra:firm:{crd} | sec:firm:{crd}     — firm identity / scopes
 *   finra:individual:{crd} | sec:individual:{crd} — **canonical dated employment** on the person
 *   firm-connections:firm:{crd} — living firm-side person index (updated over time; incomplete OK)
 *   people_static:{crd} | firms_static:{crd} — non-live CRDs scraped from live detail pages
 *     (Form BD NotInScope owners; employment firms with no BrokerCheck/IAPD shell)
 *   people_static:assoc:{crd} | firms_static:assoc:{crd} — association edges
 *   firms_static:connections:{crd} — static owner roster for a (live or static) firm
 *   non-live-crds:{individual|firm}:{crd} — canvas-compatible mirror of static shells
 *
 * Values may be plain JSON or brotli `br:<base64>` (canvas redisCache.compressPayload).
 */
import zlib from 'node:zlib';
import Redis from 'ioredis';

export const DEFAULT_FINRA_REDIS_URL = 'redis://127.0.0.1:6379';

let client: Redis | null = null;
let clientFailed = false;

function redisUrl(): string {
	return (
		String(process.env.FINRA_REDIS_URL || process.env.REDIS_URL || '')
			.trim()
			.replace(/\/$/, '') || DEFAULT_FINRA_REDIS_URL
	);
}

/** Disable Redis reads when FINRA_REDIS=0 / FINRA_REDIS_DISABLED=1. */
export function isFinraRedisEnabled(): boolean {
	const off = String(process.env.FINRA_REDIS || process.env.FINRA_REDIS_ENABLED || '1')
		.trim()
		.toLowerCase();
	if (off === '0' || off === 'false' || off === 'off' || off === 'no') return false;
	if (String(process.env.FINRA_REDIS_DISABLED || '').trim() === '1') return false;
	return !clientFailed;
}

export function getFinraRedis(): Redis | null {
	if (!isFinraRedisEnabled()) return null;
	if (client) return client;
	try {
		client = new Redis(redisUrl(), {
			maxRetriesPerRequest: 1,
			enableReadyCheck: true,
			lazyConnect: true,
			connectTimeout: 2500,
			commandTimeout: 8000,
		});
		client.on('error', () => {
			/* avoid unhandled; next command will surface */
		});
		return client;
	} catch {
		clientFailed = true;
		return null;
	}
}

export function decompressRedisPayload(value: string): string {
	if (typeof value === 'string' && value.startsWith('br:')) {
		return zlib.brotliDecompressSync(Buffer.from(value.slice(3), 'base64')).toString('utf-8');
	}
	return value;
}

/** Canvas-compatible brotli Redis payload (`br:<base64>`). */
export function compressRedisPayload(raw: string): string {
	return 'br:' + zlib.brotliCompressSync(Buffer.from(raw, 'utf8')).toString('base64');
}

async function redisGetRaw(key: string): Promise<string | null> {
	const r = getFinraRedis();
	if (!r) return null;
	try {
		if (r.status !== 'ready') await r.connect().catch(() => undefined);
		const v = await r.get(key);
		return typeof v === 'string' && v.length ? v : null;
	} catch {
		return null;
	}
}

export async function redisGetJson(key: string): Promise<unknown | null> {
	const raw = await redisGetRaw(key);
	if (!raw) return null;
	try {
		return JSON.parse(decompressRedisPayload(raw));
	} catch {
		return null;
	}
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/**
 * Unwrap canvas/BrokerCheck/AdviserInfo Redis detail shells into the inner detail object.
 * FINRA embeds JSON in `_source.content`; SEC in `_source.iacontent` (object or string).
 */
export function parseDetailPayload(data: unknown, contentKey: 'content' | 'iacontent' = 'content'): Record<string, unknown> | null {
	if (!data) return null;
	const root = asRecord(data);
	if (!root) return null;

	// Already a flat detail object
	if (root.basicInformation || root.currentEmployments || root.previousEmployments) {
		return root;
	}

	const hits = asRecord(root.hits);
	const hitList = hits && Array.isArray(hits.hits) ? hits.hits : null;
	const first = hitList && hitList[0] ? asRecord(hitList[0]) : null;
	const source = first ? asRecord(first._source) : asRecord(root._source);
	if (!source) return null;

	const raw = source[contentKey] ?? (contentKey === 'content' ? source.iacontent : source.content);
	if (raw == null) return null;
	if (typeof raw === 'string') {
		try {
			const parsed = JSON.parse(raw);
			return asRecord(parsed);
		} catch {
			return null;
		}
	}
	return asRecord(raw);
}

function mergeBasicInformation(
	primary: Record<string, unknown> | null,
	secondary: Record<string, unknown> | null,
): Record<string, unknown> {
	const a = asRecord(primary?.basicInformation) || {};
	const b = asRecord(secondary?.basicInformation) || {};
	const out: Record<string, unknown> = { ...b, ...a };
	for (const key of [
		'firmStatus',
		'firmStatusDate',
		'firmType',
		'firmSize',
		'regulator',
		'formedState',
		'formedDate',
		'districtName',
		'isLegacy',
		'iaSECNumber',
		'iaSecNumber',
		'bdSECNumber',
		'bdSecNumber',
		'bcScope',
		'iaScope',
		'fiscalMonthEndCode',
		'firmName',
		'iaFirmName',
		'firmId',
	]) {
		if ((out[key] == null || out[key] === '') && b[key] != null && b[key] !== '') out[key] = b[key];
	}
	const aNames = Array.isArray(a.otherNames) ? a.otherNames : [];
	const bNames = Array.isArray(b.otherNames) ? b.otherNames : [];
	if (!aNames.length && bNames.length) out.otherNames = bNames;
	else if (aNames.length) out.otherNames = aNames;
	return out;
}

function mergeFirmDetails(
	finraDetail: Record<string, unknown> | null,
	secDetail: Record<string, unknown> | null,
): Record<string, unknown> | null {
	if (!finraDetail && !secDetail) return null;
	const detail: Record<string, unknown> = { ...(finraDetail || secDetail || {}) };
	if (secDetail) {
		detail.basicInformation = mergeBasicInformation(finraDetail, secDetail);
		for (const key of [
			'firmAddressDetails',
			'iaFirmAddressDetails',
			'registrations',
			'registrationStatus',
			'noticeFilings',
			'brochures',
			'orgScopeStatusFlags',
			'exemptReportingAdvisers',
			'accountantSurpriseExams',
			'compilationData',
		] as const) {
			if (!detail[key] && secDetail[key]) detail[key] = secDetail[key];
		}
		for (const key of ['directOwners', 'indirectOwners', 'disclosures'] as const) {
			const a = Array.isArray(detail[key]) ? (detail[key] as unknown[]) : [];
			const b = Array.isArray(secDetail[key]) ? (secDetail[key] as unknown[]) : [];
			if (!a.length && b.length) detail[key] = b;
		}
	} else if (finraDetail) {
		detail.basicInformation = asRecord(finraDetail.basicInformation) || {};
	}
	const bi = asRecord(detail.basicInformation) || {};
	const hasFinra = Boolean(
		finraDetail &&
			(bi.bcScope ||
				bi.firmStatus ||
				bi.bdSECNumber ||
				bi.bdSecNumber ||
				(Array.isArray(finraDetail.registrations) && (finraDetail.registrations as unknown[]).length)),
	);
	const hasSec = Boolean(
		secDetail ||
			bi.iaScope ||
			bi.iaSECNumber ||
			bi.iaSecNumber ||
			bi.isIAFirm === 'Y' ||
			detail.brochures ||
			detail.noticeFilings,
	);
	detail.hasFinraData = hasFinra;
	detail.hasSecData = hasSec;
	return detail;
}

function mergeIndividualDetails(
	finraDetail: Record<string, unknown> | null,
	secDetail: Record<string, unknown> | null,
): Record<string, unknown> | null {
	if (!finraDetail && !secDetail) return null;
	const detail: Record<string, unknown> = { ...(finraDetail || secDetail || {}) };
	detail.basicInformation = mergeBasicInformation(finraDetail, secDetail);
	for (const key of [
		'currentEmployments',
		'previousEmployments',
		'currentIAEmployments',
		'previousIAEmployments',
		'registeredStates',
		'registeredWithStates',
		'exams',
		'stateExamCategory',
		'principalExamCategory',
		'productExamCategory',
		'disclosures',
		'iaDisclosures',
	] as const) {
		const a = Array.isArray(detail[key]) ? (detail[key] as unknown[]) : [];
		const b = secDetail && Array.isArray(secDetail[key]) ? (secDetail[key] as unknown[]) : [];
		if (!a.length && b.length) detail[key] = b;
	}
	// Prefer richer examsCount / registrationCount from either side.
	for (const key of ['examsCount', 'registrationCount'] as const) {
		const a = asRecord(detail[key]);
		const b = secDetail ? asRecord(secDetail[key]) : null;
		if ((!a || !Object.keys(a).length) && b) detail[key] = b;
		else if (a && b) detail[key] = { ...b, ...a };
	}
	const bi = asRecord(detail.basicInformation) || {};
	detail.hasFinraData = Boolean(finraDetail && (bi.bcScope || detail.currentEmployments || detail.previousEmployments));
	detail.hasSecData = Boolean(secDetail || bi.iaScope || detail.currentIAEmployments || detail.previousIAEmployments);
	return detail;
}


function isNotInScopeValue(value: unknown): boolean {
	return (
		String(value || '')
			.trim()
			.toLowerCase()
			.replace(/\s+/g, '') === 'notinscope'
	);
}

function isInScopeValue(value: unknown): boolean {
	const n = String(value || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '');
	return Boolean(n) && n !== 'notinscope';
}

/** Canvas sourceTruth.hasFirmSourceCoverage (detail object). */
export function hasFirmSourceCoverage(detail: Record<string, unknown> | null, source: 'finra' | 'sec'): boolean {
	if (!detail) return false;
	const basic = asRecord(detail.basicInformation) || {};
	const scope = source === 'finra' ? (detail.bcScope ?? basic.bcScope) : (detail.iaScope ?? basic.iaScope);
	if (isNotInScopeValue(scope)) return false;
	if (isInScopeValue(scope)) return true;
	if (source === 'finra') {
		if (String(detail.isLegacy || basic.isLegacy || '').trim().toUpperCase() === 'Y') return true;
		if (Array.isArray(detail.selfRegulatoryOrgs) && detail.selfRegulatoryOrgs.length > 0) return true;
		if (String(detail.districtName || basic.districtName || '').trim()) return true;
		if (String(detail.bdSECNumber || detail.bdSecNumber || basic.bdSECNumber || basic.bdSecNumber || '').trim())
			return true;
		return false;
	}
	const orgFlags = asRecord(detail.orgScopeStatusFlags) || asRecord(basic.orgScopeStatusFlags) || {};
	const secReg = String(orgFlags.isSECRegistered ?? orgFlags.isSecRegistered ?? '')
		.trim()
		.toLowerCase();
	if (['n', 'no', 'false', '0'].includes(secReg)) return false;
	if (String(detail.iaSECNumber || detail.iaSecNumber || basic.iaSECNumber || basic.iaSecNumber || '').trim())
		return true;
	if (String(detail.secNumber || detail.sec_number || basic.secNumber || basic.sec_number || '').trim()) return true;
	if (Array.isArray(detail.noticeFilings) && detail.noticeFilings.length > 0) return true;
	if (Array.isArray(basic.noticeFilings) && basic.noticeFilings.length > 0) return true;
	if (Array.isArray(detail.brochures) && detail.brochures.length > 0) return true;
	if (Array.isArray(basic.brochures) && basic.brochures.length > 0) return true;
	if (asRecord(detail.crs) || asRecord(basic.crs)) return true;
	return false;
}

/** Canvas sourceTruth.hasIndividualSourceCoverage. */
export function hasIndividualSourceCoverage(
	detail: Record<string, unknown> | null,
	source: 'finra' | 'sec',
): boolean {
	if (!detail) return false;
	const basic = asRecord(detail.basicInformation) || {};
	const scope = source === 'finra' ? (detail.bcScope ?? basic.bcScope) : (detail.iaScope ?? basic.iaScope);
	const registrationCount = asRecord(detail.registrationCount) || {};
	if (source === 'finra') {
		if (isNotInScopeValue(scope)) return false;
		if (isInScopeValue(scope)) return true;
		if (Number(registrationCount.approvedFinraRegistrationCount || 0) > 0) return true;
		if (Number(registrationCount.approvedSRORegistrationCount || 0) > 0) return true;
		if (Array.isArray(detail.currentEmployments) && detail.currentEmployments.length > 0) return true;
		if (Array.isArray(detail.previousEmployments) && detail.previousEmployments.length > 0) return true;
		if (
			Array.isArray(detail.registeredStates) &&
			(detail.registeredStates as Array<Record<string, unknown>>).some((s) => s?.regScope === 'BC')
		)
			return true;
		if (Array.isArray(detail.stateExamCategory) && detail.stateExamCategory.length > 0) return true;
		if (Array.isArray(detail.productExamCategory) && detail.productExamCategory.length > 0) return true;
		if (Array.isArray(detail.principalExamCategory) && detail.principalExamCategory.length > 0) return true;
		return false;
	}
	if (isInScopeValue(scope)) return true;
	if (Number(registrationCount.approvedIAStateRegistrationCount || 0) > 0) return true;
	if (Array.isArray(detail.currentIAEmployments) && detail.currentIAEmployments.length > 0) return true;
	if (Array.isArray(detail.previousIAEmployments) && detail.previousIAEmployments.length > 0) return true;
	if (Array.isArray(detail.iaDisclosures) && detail.iaDisclosures.length > 0) return true;
	if (
		Array.isArray(detail.registeredStates) &&
		(detail.registeredStates as Array<Record<string, unknown>>).some((s) => s?.regScope === 'IA')
	)
		return true;
	if (isNotInScopeValue(scope)) return false;
	return false;
}

export type RedisLiveWriteStatus =
	| 'written'
	| 'skipped:out-of-scope'
	| 'skipped:empty'
	| 'skipped:disabled'
	| 'error';

/**
 * Write a live BrokerCheck/AdviserInfo by-id hits shell into Redis with source-coverage gate.
 * Deletes the key when the live payload is empty or out-of-scope for that host.
 */
export async function upsertLiveHitsShellToRedis(opts: {
	source: 'finra' | 'sec';
	kind: 'firm' | 'individual';
	crd: string;
	liveJson: unknown;
}): Promise<RedisLiveWriteStatus> {
	const { source, kind, crd, liveJson } = opts;
	const id = String(crd || '').replace(/\D/g, '');
	if (!id) return 'skipped:empty';
	if (kind === 'firm' && Number(id) > 999_999) return 'skipped:empty';
	if (!isFinraRedisEnabled()) return 'skipped:disabled';

	const contentKey = source === 'finra' ? 'content' : 'iacontent';
	const detail = parseDetailPayload(liveJson, contentKey);
	const key = `${source}:${kind}:${id}`;
	const covered =
		kind === 'firm' ? hasFirmSourceCoverage(detail, source) : hasIndividualSourceCoverage(detail, source);

	const r = getFinraRedis();
	if (!r) return 'error';
	try {
		if (r.status !== 'ready') await r.connect().catch(() => undefined);
		if (!detail || !covered) {
			await r.del(key);
			return detail ? 'skipped:out-of-scope' : 'skipped:empty';
		}
		const raw = typeof liveJson === 'string' ? liveJson : JSON.stringify(liveJson);
		await r.set(key, compressRedisPayload(raw));
		return 'written';
	} catch {
		return 'error';
	}
}


export type FinraRedisFirmResult = {
	found: boolean;
	firmId: string;
	source: 'redis';
	redisKeys: { finra: string; sec: string };
	hasFinraData: boolean;
	hasSecData: boolean;
	sources: { finra: { found: boolean }; sec: { found: boolean } };
	merged: Record<string, unknown> | null;
	finraNode: Record<string, unknown> | null;
};

export type FinraRedisIndividualResult = {
	found: boolean;
	crd: string;
	source: 'redis';
	redisKeys: { finra: string; sec: string };
	hasFinraData: boolean;
	hasSecData: boolean;
	sources: { finra: { found: boolean }; sec: { found: boolean } };
	merged: Record<string, unknown> | null;
};

export async function getMergedFirmFromRedis(firmCrd: string): Promise<FinraRedisFirmResult | null> {
	const id = String(firmCrd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	if (!isFinraRedisEnabled()) return null;

	const finraKey = `finra:firm:${id}`;
	const secKey = `sec:firm:${id}`;
	const [finraRaw, secRaw] = await Promise.all([redisGetJson(finraKey), redisGetJson(secKey)]);
	if (!finraRaw && !secRaw) {
		const staticDetail = await getFirmsStaticFromRedis(id);
		if (!staticDetail) return null;
		return {
			found: true,
			firmId: id,
			source: 'redis',
			redisKeys: { finra: `firms_static:${id}`, sec: `firms_static:${id}` },
			hasFinraData: false,
			hasSecData: false,
			sources: { finra: { found: false }, sec: { found: false } },
			merged: staticDetail,
			finraNode: staticDetail,
		};
	}

	const finraDetail = parseDetailPayload(finraRaw, 'content');
	const secDetail = parseDetailPayload(secRaw, 'iacontent');
	const merged = mergeFirmDetails(finraDetail, secDetail);
	if (!merged) return null;

	return {
		found: true,
		firmId: id,
		source: 'redis',
		redisKeys: { finra: finraKey, sec: secKey },
		hasFinraData: Boolean(merged.hasFinraData),
		hasSecData: Boolean(merged.hasSecData),
		sources: { finra: { found: Boolean(finraDetail) }, sec: { found: Boolean(secDetail) } },
		merged,
		finraNode: merged,
	};
}

export type FinraLiveFirmDetailResult = {
	found: boolean;
	firmId: string;
	source: 'live';
	hasFinraData: boolean;
	hasSecData: boolean;
	merged: Record<string, unknown> | null;
	sourceUrl: string;
};

/**
 * Live BrokerCheck + AdviserInfo by-id firm detail when Redis misses.
 * Used so CRD firm headers can show ACTIVE / INACTIVE / TERMINATED / BARRED.
 * Does **not** call the finra-sec-data-visualizer-canvas Vercel API.
 */
export async function fetchLiveMergedFirmDetail(firmCrd: string): Promise<FinraLiveFirmDetailResult | null> {
	const id = String(firmCrd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	const headers = {
		Accept: 'application/json',
		'User-Agent': 'ai-research-tool/finra-live-firm-detail',
	};
	const [finraRes, secRes] = await Promise.allSettled([
		fetch(FINRA_SEC_LIVE_VALIDATE_URLS.firmFinra(id), {
			headers,
			cache: 'no-store',
			signal: AbortSignal.timeout(15000),
		}).then((r) => (r.ok ? r.json() : null)),
		fetch(FINRA_SEC_LIVE_VALIDATE_URLS.firmSec(id), {
			headers,
			cache: 'no-store',
			signal: AbortSignal.timeout(15000),
		}).then((r) => (r.ok ? r.json() : null)),
	]);
	const finraDetail = finraRes.status === 'fulfilled' ? parseDetailPayload(finraRes.value, 'content') : null;
	const secDetail = secRes.status === 'fulfilled' ? parseDetailPayload(secRes.value, 'iacontent') : null;
	const merged = mergeFirmDetails(finraDetail, secDetail);
	if (!merged?.basicInformation) {
		return {
			found: false,
			firmId: id,
			source: 'live',
			hasFinraData: false,
			hasSecData: false,
			merged: null,
			sourceUrl: FINRA_SEC_LIVE_VALIDATE_URLS.firmFinra(id),
		};
	}
	return {
		found: true,
		firmId: id,
		source: 'live',
		hasFinraData: Boolean(merged.hasFinraData),
		hasSecData: Boolean(merged.hasSecData),
		merged,
		sourceUrl: `live:${FINRA_SEC_LIVE_VALIDATE_URLS.firmFinra(id)}+${FINRA_SEC_LIVE_VALIDATE_URLS.firmSec(id)}`,
	};
}

export type FinraLiveIndividualDetailResult = {
	found: boolean;
	crd: string;
	source: 'live';
	hasFinraData: boolean;
	hasSecData: boolean;
	merged: Record<string, unknown> | null;
	sourceUrl: string;
};

/**
 * Live BrokerCheck + AdviserInfo by-id individual detail when Redis misses.
 * Primary HTTP data path for person CRD hydration — replaces the Vercel
 * finra-sec-data-visualizer-canvas `/api/finra/merged/individual/{crd}` fallback.
 */
export async function fetchLiveMergedIndividualDetail(
	crd: string,
): Promise<FinraLiveIndividualDetailResult | null> {
	const id = String(crd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	const headers = {
		Accept: 'application/json',
		'User-Agent': 'ai-research-tool/finra-live-individual-detail',
	};
	const [finraRes, secRes] = await Promise.allSettled([
		fetch(FINRA_SEC_LIVE_VALIDATE_URLS.individualFinra(id), {
			headers,
			cache: 'no-store',
			signal: AbortSignal.timeout(20000),
		}).then((r) => (r.ok ? r.json() : null)),
		fetch(FINRA_SEC_LIVE_VALIDATE_URLS.individualSec(id), {
			headers,
			cache: 'no-store',
			signal: AbortSignal.timeout(20000),
		}).then((r) => (r.ok ? r.json() : null)),
	]);
	const finraDetail = finraRes.status === 'fulfilled' ? parseDetailPayload(finraRes.value, 'content') : null;
	const secDetail = secRes.status === 'fulfilled' ? parseDetailPayload(secRes.value, 'iacontent') : null;
	const merged = mergeIndividualDetails(finraDetail, secDetail);
	const bi = asRecord(merged?.basicInformation) || {};
	const found = Boolean(bi && (bi.firstName || bi.lastName || bi.bcScope || bi.iaScope));
	if (!found || !merged) {
		return {
			found: false,
			crd: id,
			source: 'live',
			hasFinraData: false,
			hasSecData: false,
			merged: null,
			sourceUrl: FINRA_SEC_LIVE_VALIDATE_URLS.individualFinra(id),
		};
	}
	return {
		found: true,
		crd: id,
		source: 'live',
		hasFinraData: Boolean(merged.hasFinraData),
		hasSecData: Boolean(merged.hasSecData),
		merged,
		sourceUrl: `live:${FINRA_SEC_LIVE_VALIDATE_URLS.individualFinra(id)}+${FINRA_SEC_LIVE_VALIDATE_URLS.individualSec(id)}`,
	};
}

export async function getMergedIndividualFromRedis(crd: string): Promise<FinraRedisIndividualResult | null> {
	const id = String(crd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	if (!isFinraRedisEnabled()) return null;

	const finraKey = `finra:individual:${id}`;
	const secKey = `sec:individual:${id}`;
	const [finraRaw, secRaw] = await Promise.all([redisGetJson(finraKey), redisGetJson(secKey)]);
	if (!finraRaw && !secRaw) {
		const staticDetail = await getPeopleStaticFromRedis(id);
		if (!staticDetail) return null;
		return {
			found: true,
			crd: id,
			source: 'redis',
			redisKeys: { finra: `people_static:${id}`, sec: `people_static:${id}` },
			hasFinraData: false,
			hasSecData: false,
			sources: { finra: { found: false }, sec: { found: false } },
			merged: staticDetail,
		};
	}

	const finraDetail = parseDetailPayload(finraRaw, 'content');
	const secDetail = parseDetailPayload(secRaw, 'iacontent');
	const merged = mergeIndividualDetails(finraDetail, secDetail);
	if (!merged) return null;

	return {
		found: true,
		crd: id,
		source: 'redis',
		redisKeys: { finra: finraKey, sec: secKey },
		hasFinraData: Boolean(merged.hasFinraData),
		hasSecData: Boolean(merged.hasSecData),
		sources: { finra: { found: Boolean(finraDetail) }, sec: { found: Boolean(secDetail) } },
		merged,
	};
}

/** Non-live person CRD shell (`people_static:{crd}` / `non-live-crds:individual:{crd}`). */
export async function getPeopleStaticFromRedis(crd: string): Promise<Record<string, unknown> | null> {
	const id = String(crd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	const raw =
		(await redisGetJson(`people_static:${id}`)) ||
		(await redisGetJson(`non-live-crds:individual:${id}`));
	const rec = asRecord(raw);
	if (!rec) return null;
	if (rec.basicInformation) return rec;
	const orphan = asRecord(rec.orphan);
	if (orphan) return rec;
	return rec;
}

/** Non-live firm CRD shell (`firms_static:{crd}` / `non-live-crds:firm:{crd}`). */
export async function getFirmsStaticFromRedis(crd: string): Promise<Record<string, unknown> | null> {
	const id = String(crd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	const raw =
		(await redisGetJson(`firms_static:${id}`)) || (await redisGetJson(`non-live-crds:firm:${id}`));
	return asRecord(raw);
}

export type FinraRedisConnectionsResult = {
	found: boolean;
	firmId: string;
	source: 'redis';
	redisKey: string;
	currentConnections: unknown[];
	previousConnections: unknown[];
	fetchedAt?: string | null;
	rosterSource?: string | null;
};

export async function getFirmConnectionsFromRedis(firmCrd: string): Promise<FinraRedisConnectionsResult | null> {
	const id = String(firmCrd || '').replace(/\D/g, '');
	if (!/^\d{4,10}$/.test(id)) return null;
	if (!isFinraRedisEnabled()) return null;

	const key = `firm-connections:firm:${id}`;
	const raw = await redisGetJson(key);
	const rec = asRecord(raw);
	if (!rec) return null;

	const current = Array.isArray(rec.currentConnections) ? rec.currentConnections : [];
	const previous = Array.isArray(rec.previousConnections) ? rec.previousConnections : [];
	if (!current.length && !previous.length) {
		// Empty roster still counts as a Redis hit (IA-only firms often have 0)
		return {
			found: true,
			firmId: id,
			source: 'redis',
			redisKey: key,
			currentConnections: current,
			previousConnections: previous,
			fetchedAt: typeof rec.fetchedAt === 'string' ? rec.fetchedAt : null,
			rosterSource: typeof rec.source === 'string' ? rec.source : null,
		};
	}

	return {
		found: true,
		firmId: id,
		source: 'redis',
		redisKey: key,
		currentConnections: current,
		previousConnections: previous,
		fetchedAt: typeof rec.fetchedAt === 'string' ? rec.fetchedAt : null,
		rosterSource: typeof rec.source === 'string' ? rec.source : null,
	};
}

/** Live by-id detail URLs for validating Redis content (do not use as primary read path). */
export const FINRA_SEC_LIVE_VALIDATE_URLS = {
	firmFinra: (crd: string) => `https://api.brokercheck.finra.org/search/firm/${encodeURIComponent(crd)}?hl=true&wt=json`,
	firmSec: (crd: string) => `https://api.adviserinfo.sec.gov/search/firm/${encodeURIComponent(crd)}?hl=true&wt=json`,
	individualFinra: (crd: string) =>
		`https://api.brokercheck.finra.org/search/individual/${encodeURIComponent(crd)}?hl=true&includePrevious=true&wt=json`,
	individualSec: (crd: string) =>
		`https://api.adviserinfo.sec.gov/search/individual/${encodeURIComponent(crd)}?hl=true&includePrevious=true&wt=json`,
} as const;

export type FinraLiveValidationResult = {
	ok: boolean;
	crdKind: 'firm' | 'individual';
	crd: string;
	redisFound: boolean;
	redisName: string | null;
	redisBcScope: unknown;
	redisIaScope: unknown;
	liveFound: boolean;
	liveName: string | null;
	liveBcScope: unknown;
	liveIaScope: unknown;
	nameMatch: boolean | null;
	scopeMatch: boolean | null;
	status: 'match' | 'mismatch' | 'redis_only' | 'live_only' | 'missing' | 'error';
	checkedAt: string;
	docs: string;
	/** Per-host Redis write outcomes from this live check (updated content path). */
	redisWrites?: { finra: RedisLiveWriteStatus; sec: RedisLiveWriteStatus };
	error?: string;
};

function personLiveName(bi: Record<string, unknown>): string | null {
	const first = String(bi.firstName || '').trim();
	const middle = String(bi.middleName || '').trim();
	const last = String(bi.lastName || '').trim();
	const parts = [first, middle, last].filter(Boolean);
	return parts.length ? parts.join(' ') : null;
}

function normalizeNameForMatch(value: unknown): string {
	return String(value || '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function normalizeScope(value: unknown): string {
	return String(value || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z]/g, '');
}

function deriveValidationStatus(input: {
	redisFound: boolean;
	liveFound: boolean;
	nameMatch: boolean | null;
	scopeMatch: boolean | null;
}): FinraLiveValidationResult['status'] {
	if (!input.redisFound && !input.liveFound) return 'missing';
	if (input.redisFound && !input.liveFound) return 'redis_only';
	if (!input.redisFound && input.liveFound) return 'live_only';
	if (input.nameMatch === false || input.scopeMatch === false) return 'mismatch';
	if (input.nameMatch === true || input.scopeMatch === true) return 'match';
	return 'match';
}

/**
 * Redis ↔ live API name/scope check for a firm CRD (BrokerCheck + AdviserInfo by-id).
 * Used on profile click; cron gap-scan does not re-validate known CRDs.
 */
export async function validateFirmRedisAgainstLiveApis(firmCrd: string): Promise<FinraLiveValidationResult> {
	const id = String(firmCrd || '').replace(/\D/g, '');
	const checkedAt = new Date().toISOString();
	const docs =
		'finra-sec-data-visualizer-canvas/.github/instructions/finra-sec-api-patterns.instructions.md';
	try {
		const headers = {
			Accept: 'application/json',
			'User-Agent': 'ai-research-tool/finra-redis-validate',
		};
		const [finraRes, secRes] = await Promise.allSettled([
			fetch(FINRA_SEC_LIVE_VALIDATE_URLS.firmFinra(id), {
				headers,
				cache: 'no-store',
				signal: AbortSignal.timeout(20000),
			}).then((r) => (r.ok ? r.json() : null)),
			fetch(FINRA_SEC_LIVE_VALIDATE_URLS.firmSec(id), {
				headers,
				cache: 'no-store',
				signal: AbortSignal.timeout(20000),
			}).then((r) => (r.ok ? r.json() : null)),
		]);
		const liveFinraJson = finraRes.status === 'fulfilled' ? finraRes.value : null;
		const liveSecJson = secRes.status === 'fulfilled' ? secRes.value : null;
		const liveFinra = liveFinraJson ? parseDetailPayload(liveFinraJson, 'content') : null;
		const liveSec = liveSecJson ? parseDetailPayload(liveSecJson, 'iacontent') : null;
		const redisWrites = {
			finra: await upsertLiveHitsShellToRedis({
				source: 'finra',
				kind: 'firm',
				crd: id,
				liveJson: liveFinraJson,
			}),
			sec: await upsertLiveHitsShellToRedis({
				source: 'sec',
				kind: 'firm',
				crd: id,
				liveJson: liveSecJson,
			}),
		};
		const redis = await getMergedFirmFromRedis(id);
		const redisBi = asRecord(redis?.merged?.basicInformation) || {};
		const liveBi = mergeBasicInformation(liveFinra, liveSec);
		const redisName = (redisBi.firmName || redisBi.iaFirmName || null) as string | null;
		const liveName = (liveBi.firmName || liveBi.iaFirmName || null) as string | null;
		const liveFound = Boolean(liveFinra || liveSec);
		const nameMatch =
			redisName && liveName ? normalizeNameForMatch(redisName) === normalizeNameForMatch(liveName) : null;
		const redisBc = normalizeScope(redisBi.bcScope);
		const liveBc = normalizeScope(liveBi.bcScope);
		const redisIa = normalizeScope(redisBi.iaScope);
		const liveIa = normalizeScope(liveBi.iaScope);
		const scopeMatch =
			(redisBc || liveBc || redisIa || liveIa) &&
			(!redisBc || !liveBc || redisBc === liveBc) &&
			(!redisIa || !liveIa || redisIa === liveIa)
				? Boolean(redisBc || redisIa) && Boolean(liveBc || liveIa)
					? (!redisBc || !liveBc || redisBc === liveBc) && (!redisIa || !liveIa || redisIa === liveIa)
					: null
				: null;
		const redisFound = Boolean(redis?.found);
		const status = deriveValidationStatus({ redisFound, liveFound, nameMatch, scopeMatch });
		return {
			ok: true,
			crdKind: 'firm',
			crd: id,
			redisFound,
			redisName,
			redisBcScope: redisBi.bcScope || null,
			redisIaScope: redisBi.iaScope || null,
			liveFound,
			liveName,
			liveBcScope: liveBi.bcScope || null,
			liveIaScope: liveBi.iaScope || null,
			nameMatch,
			scopeMatch,
			status,
			checkedAt,
			docs,
			redisWrites,
		};
	} catch (e: unknown) {
		return {
			ok: false,
			crdKind: 'firm',
			crd: id,
			redisFound: false,
			redisName: null,
			redisBcScope: null,
			redisIaScope: null,
			liveFound: false,
			liveName: null,
			liveBcScope: null,
			liveIaScope: null,
			nameMatch: null,
			scopeMatch: null,
			status: 'error',
			checkedAt,
			docs,
			error: e instanceof Error ? e.message : String(e),
		};
	}
}

/**
 * Redis ↔ live API name/scope check for an individual CRD (BrokerCheck + AdviserInfo by-id).
 * Used on person profile click; true dated employment still comes from the person Redis/BrokerCheck record.
 */
export async function validateIndividualRedisAgainstLiveApis(
	individualCrd: string,
): Promise<FinraLiveValidationResult> {
	const id = String(individualCrd || '').replace(/\D/g, '');
	const checkedAt = new Date().toISOString();
	const docs =
		'finra-sec-data-visualizer-canvas/.github/instructions/finra-sec-api-patterns.instructions.md';
	try {
		const headers = {
			Accept: 'application/json',
			'User-Agent': 'ai-research-tool/finra-redis-validate',
		};
		const [finraRes, secRes] = await Promise.allSettled([
			fetch(FINRA_SEC_LIVE_VALIDATE_URLS.individualFinra(id), {
				headers,
				cache: 'no-store',
				signal: AbortSignal.timeout(20000),
			}).then((r) => (r.ok ? r.json() : null)),
			fetch(FINRA_SEC_LIVE_VALIDATE_URLS.individualSec(id), {
				headers,
				cache: 'no-store',
				signal: AbortSignal.timeout(20000),
			}).then((r) => (r.ok ? r.json() : null)),
		]);
		const liveFinraJson = finraRes.status === 'fulfilled' ? finraRes.value : null;
		const liveSecJson = secRes.status === 'fulfilled' ? secRes.value : null;
		const liveFinra = liveFinraJson ? parseDetailPayload(liveFinraJson, 'content') : null;
		const liveSec = liveSecJson ? parseDetailPayload(liveSecJson, 'iacontent') : null;
		const redisWrites = {
			finra: await upsertLiveHitsShellToRedis({
				source: 'finra',
				kind: 'individual',
				crd: id,
				liveJson: liveFinraJson,
			}),
			sec: await upsertLiveHitsShellToRedis({
				source: 'sec',
				kind: 'individual',
				crd: id,
				liveJson: liveSecJson,
			}),
		};
		const redis = await getMergedIndividualFromRedis(id);
		const redisBi = asRecord(redis?.merged?.basicInformation) || {};
		const liveBi = mergeBasicInformation(liveFinra, liveSec);
		const redisName = personLiveName(redisBi);
		const liveName = personLiveName(liveBi);
		const liveFound = Boolean(liveFinra || liveSec);
		const nameMatch =
			redisName && liveName ? normalizeNameForMatch(redisName) === normalizeNameForMatch(liveName) : null;
		const redisBc = normalizeScope(redisBi.bcScope);
		const liveBc = normalizeScope(liveBi.bcScope);
		const redisIa = normalizeScope(redisBi.iaScope);
		const liveIa = normalizeScope(liveBi.iaScope);
		const scopeMatch =
			redisBc || liveBc || redisIa || liveIa
				? (!redisBc || !liveBc || redisBc === liveBc) && (!redisIa || !liveIa || redisIa === liveIa)
				: null;
		const redisFound = Boolean(redis?.found);
		const status = deriveValidationStatus({ redisFound, liveFound, nameMatch, scopeMatch });
		return {
			ok: true,
			crdKind: 'individual',
			crd: id,
			redisFound,
			redisName,
			redisBcScope: redisBi.bcScope || null,
			redisIaScope: redisBi.iaScope || null,
			liveFound,
			liveName,
			liveBcScope: liveBi.bcScope || null,
			liveIaScope: liveBi.iaScope || null,
			nameMatch,
			scopeMatch,
			status,
			checkedAt,
			docs,
			redisWrites,
		};
	} catch (e: unknown) {
		return {
			ok: false,
			crdKind: 'individual',
			crd: id,
			redisFound: false,
			redisName: null,
			redisBcScope: null,
			redisIaScope: null,
			liveFound: false,
			liveName: null,
			liveBcScope: null,
			liveIaScope: null,
			nameMatch: null,
			scopeMatch: null,
			status: 'error',
			checkedAt,
			docs,
			error: e instanceof Error ? e.message : String(e),
		};
	}
}
