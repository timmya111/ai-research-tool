/**
 * Local FINRA Redis CRD inventory + gap / high-water scan.
 *
 * Reads `finra|sec:{firm|individual}:{crd}` (+ optional `dashboard:highest-crds:*` zsets)
 * under redis://127.0.0.1:6379. Writes a report/queue under `.data/finra-crd-scan/`.
 *
 * Cron discovers new/higher CRDs and sequential gaps only — it does **not** re-validate
 * known CRDs. Live hits are written to Redis, ingested into profiles, and marked
 * `leftRailUnreadAt` / `leftRailUnreadSource=crd-gap-scan` for purple left-rail pins.
 * Initial profile select stays Redis-cache-only; explicit refresh/validate still hits live.
 *
 * Policy aligned with visualizer
 * `finra-sec-data-visualizer-canvas/.github/instructions/upstash-redis-and-crd-check.instructions.md`:
 * prefer highest CRDs first for discovery; gap walk is backward through unknown IDs.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
	FINRA_SEC_LIVE_VALIDATE_URLS,
	getFinraRedis,
	isFinraRedisEnabled,
	parseDetailPayload,
	upsertLiveHitsShellToRedis,
	type RedisLiveWriteStatus,
} from '@/lib/research/finraRedis';
import {
	ingestFirmDetailsFromVisualizer,
	ingestIndividualFromVisualizer,
} from '@/lib/research/finraVisualizerMirror';
import {
	findSameKindFinraCrdHolder,
	getProfile,
	updateProfileFields,
	upsertProfile,
} from '@/lib/research/profiles/store';

/** Firm CRDs above this are treated as pollution (individual IDs leaked into firm lists). */
export const MAX_VALID_FIRM_CRD = 999_999;

export const FINRA_CRD_SCAN_DIR = path.join(process.cwd(), '.data', 'finra-crd-scan');
const STATE_FILE = path.join(FINRA_CRD_SCAN_DIR, 'state.json');
const LATEST_FILE = path.join(FINRA_CRD_SCAN_DIR, 'latest.json');
const LATEST_MD = path.join(FINRA_CRD_SCAN_DIR, 'latest.md');
const QUEUE_FILE = path.join(FINRA_CRD_SCAN_DIR, 'queue.jsonl');
const HISTORY_DIR = path.join(FINRA_CRD_SCAN_DIR, 'history');

export type CrdKind = 'firm' | 'individual';

export type GapRange = {
	from: number;
	to: number;
	size: number;
};

export type KindInventory = {
	kind: CrdKind;
	knownCount: number;
	minCrd: number | null;
	maxCrd: number | null;
	missingBetweenMinMax: number;
	gapRangeCount: number;
	largestGaps: GapRange[];
	/** Next IDs above high-water to probe (descending preference: start at max+1). */
	discoveryCandidates: number[];
	/** Next unknown IDs walking backward from gap cursor (gaps only). */
	gapCandidates: number[];
	gapNextCursor: number;
};

export type FinraCrdGapScanReport = {
	ok: boolean;
	ranAt: string;
	redisUrl: string;
	durationMs: number;
	probeLive: boolean;
	firm: KindInventory;
	individual: KindInventory;
	liveProbe?: {
		checked: number;
		liveHits: Array<{
			kind: CrdKind;
			crd: number;
			name: string | null;
			source: string;
			profileId?: string | null;
			profileSlug?: string | null;
		}>;
		liveMisses: Array<{ kind: CrdKind; crd: number }>;
		errors: Array<{ kind: CrdKind; crd: number; error: string }>;
		/** Profiles promoted + marked leftRailUnread for purple left-rail pins. */
		promoted?: Array<{
			kind: CrdKind;
			crd: number;
			profileId: string;
			profileSlug: string;
			name: string | null;
		}>;
	};
	paths: {
		latestJson: string;
		latestMd: string;
		queueJsonl: string;
		stateJson: string;
	};
	note: string;
};

export type FinraCrdGapScanState = {
	updatedAt: string;
	firm: { gapNextCursor: number; discoveryNext: number };
	individual: { gapNextCursor: number; discoveryNext: number };
	lastReportAt: string | null;
};

export type FinraCrdGapScanOptions = {
	/** How many CRDs above high-water to queue/probe per kind (default 5). */
	discoveryBatch?: number;
	/** How many unknown gap CRDs to queue/probe per kind (default 10). */
	gapBatch?: number;
	/** How many largest contiguous gap ranges to keep in the report (default 40). */
	largestGapsLimit?: number;
	/** When true, hit live by-id APIs for discovery+gap candidates only. */
	probeLive?: boolean;
	/** Delay between live probes in ms (default 250). */
	probeDelayMs?: number;
	firmGapFloor?: number;
	individualGapFloor?: number;
};

function ensureDirs() {
	fs.mkdirSync(FINRA_CRD_SCAN_DIR, { recursive: true });
	fs.mkdirSync(HISTORY_DIR, { recursive: true });
}

function defaultState(): FinraCrdGapScanState {
	return {
		updatedAt: new Date().toISOString(),
		firm: { gapNextCursor: 0, discoveryNext: 0 },
		individual: { gapNextCursor: 0, discoveryNext: 0 },
		lastReportAt: null,
	};
}

export function loadCrdScanState(): FinraCrdGapScanState {
	try {
		if (!fs.existsSync(STATE_FILE)) return defaultState();
		const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as FinraCrdGapScanState;
		return {
			...defaultState(),
			...raw,
			firm: { ...defaultState().firm, ...(raw.firm || {}) },
			individual: { ...defaultState().individual, ...(raw.individual || {}) },
		};
	} catch {
		return defaultState();
	}
}

function saveCrdScanState(state: FinraCrdGapScanState) {
	ensureDirs();
	fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * Collect numeric CRDs present in local Redis for firm or individual.
 * Prefers detail keys; merges dashboard high-water zset when present.
 */
export async function collectKnownCrdsFromRedis(kind: CrdKind): Promise<number[]> {
	const r = getFinraRedis();
	if (!r || !isFinraRedisEnabled()) return [];
	if (r.status !== 'ready') await r.connect().catch(() => undefined);

	const known = new Set<number>();
	const prefixes = [`finra:${kind}:`, `sec:${kind}:`];
	for (const prefix of prefixes) {
		let cursor = '0';
		do {
			const [next, keys] = await r.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 5000);
			cursor = String(next);
			for (const key of keys) {
				if (!key.startsWith(prefix)) continue;
				const suffix = key.slice(prefix.length);
				if (!/^\d+$/.test(suffix)) continue;
				const id = Number(suffix);
				if (!Number.isFinite(id) || id <= 0) continue;
				if (kind === 'firm' && id > MAX_VALID_FIRM_CRD) continue;
				known.add(id);
			}
		} while (cursor !== '0');
	}

	try {
		const members = await r.zrange(`dashboard:highest-crds:${kind}`, 0, -1);
		for (const m of members) {
			const id = Number(String(m).replace(/\D/g, ''));
			if (!Number.isFinite(id) || id <= 0) continue;
			if (kind === 'firm' && id > MAX_VALID_FIRM_CRD) continue;
			known.add(id);
		}
	} catch {
		/* zset optional */
	}

	return Array.from(known).sort((a, b) => a - b);
}

function buildGapRanges(sortedIds: number[]): GapRange[] {
	const ranges: GapRange[] = [];
	for (let i = 1; i < sortedIds.length; i += 1) {
		const prev = sortedIds[i - 1]!;
		const next = sortedIds[i]!;
		const size = next - prev - 1;
		if (size <= 0) continue;
		ranges.push({ from: prev + 1, to: next - 1, size });
	}
	return ranges;
}

function buildDiscoveryCandidates(startAt: number, batch: number, firmCap: boolean): number[] {
	const out: number[] = [];
	let n = Math.max(1, Math.floor(startAt));
	while (out.length < batch) {
		if (firmCap && n > MAX_VALID_FIRM_CRD) break;
		out.push(n);
		n += 1;
	}
	return out;
}

/**
 * Walk backward from `start` through unknown IDs only (skip known).
 * Returns candidates and the next cursor (last considered − 1).
 */
export function buildGapCandidates(
	start: number,
	known: Set<number>,
	batch: number,
	floor = 1,
): { candidates: number[]; nextCursor: number } {
	const candidates: number[] = [];
	let cursor = Math.floor(start);
	const lo = Math.max(1, Math.floor(floor));
	while (candidates.length < batch && cursor >= lo) {
		if (!known.has(cursor)) candidates.push(cursor);
		cursor -= 1;
	}
	return { candidates, nextCursor: cursor };
}

function personDisplayName(bi: Record<string, unknown> | null | undefined): string | null {
	if (!bi) return null;
	const first = String(bi.firstName || '').trim();
	const middle = String(bi.middleName || '').trim();
	const last = String(bi.lastName || '').trim();
	const parts = [first, middle, last].filter(Boolean);
	return parts.length ? parts.join(' ') : null;
}

function firmDisplayName(bi: Record<string, unknown> | null | undefined): string | null {
	if (!bi) return null;
	const name = String(bi.firmName || bi.iaFirmName || '').trim();
	return name || null;
}

async function probeLiveCrd(
	kind: CrdKind,
	crd: number,
): Promise<{
	hit: boolean;
	name: string | null;
	source: string;
	error?: string;
	redisWrites?: { finra: RedisLiveWriteStatus; sec: RedisLiveWriteStatus };
}> {
	const id = String(crd);
	const headers = {
		Accept: 'application/json',
		'User-Agent': 'ai-research-tool/finra-crd-gap-scan',
	};
	const urls =
		kind === 'firm'
			? [
					{ source: 'finra' as const, host: 'brokercheck', url: FINRA_SEC_LIVE_VALIDATE_URLS.firmFinra(id), contentKey: 'content' as const },
					{ source: 'sec' as const, host: 'adviserinfo', url: FINRA_SEC_LIVE_VALIDATE_URLS.firmSec(id), contentKey: 'iacontent' as const },
				]
			: [
					{
						source: 'finra' as const,
						host: 'brokercheck',
						url: FINRA_SEC_LIVE_VALIDATE_URLS.individualFinra(id),
						contentKey: 'content' as const,
					},
					{
						source: 'sec' as const,
						host: 'adviserinfo',
						url: FINRA_SEC_LIVE_VALIDATE_URLS.individualSec(id),
						contentKey: 'iacontent' as const,
					},
				];

	const settled = await Promise.allSettled(
		urls.map(async (u) => {
			const res = await fetch(u.url, { headers, cache: 'no-store', signal: AbortSignal.timeout(20000) });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const json = await res.json();
			const detail = parseDetailPayload(json, u.contentKey);
			return { ...u, detail, json };
		}),
	);

	const errors: string[] = [];
	let hitName: string | null = null;
	let hitSource = '';
	let finraJson: unknown = null;
	let secJson: unknown = null;

	for (const s of settled) {
		if (s.status === 'rejected') {
			errors.push(String((s.reason as Error)?.message || s.reason || 'fetch failed'));
			continue;
		}
		if (s.value.source === 'finra') finraJson = s.value.json;
		if (s.value.source === 'sec') secJson = s.value.json;
		const bi = (s.value.detail?.basicInformation || null) as Record<string, unknown> | null;
		if (!s.value.detail || !bi) continue;
		const name = kind === 'firm' ? firmDisplayName(bi) : personDisplayName(bi);
		if (name || bi.bcScope || bi.iaScope || bi.firmId || bi.individualId) {
			if (!hitName) {
				hitName = name;
				hitSource = s.value.host;
			}
		}
	}

	const redisWrites = {
		finra: await upsertLiveHitsShellToRedis({ source: 'finra', kind, crd: id, liveJson: finraJson }),
		sec: await upsertLiveHitsShellToRedis({ source: 'sec', kind, crd: id, liveJson: secJson }),
	};

	if (hitName || redisWrites.finra === 'written' || redisWrites.sec === 'written') {
		return { hit: true, name: hitName, source: hitSource || 'redis-write', redisWrites };
	}
	if (errors.length === settled.length) {
		return { hit: false, name: null, source: '', error: errors[0], redisWrites };
	}
	return { hit: false, name: null, source: '', redisWrites };
}

const LEFT_RAIL_UNREAD_SOURCE = 'crd-gap-scan';

/**
 * Ensure a profile exists for a newly discovered CRD and mark it purple in the left rail
 * until the user opens it (`leftRailUnreadAt` + source tag for filtered client poll).
 */
export async function promoteCrdGapHitToLeftRail(input: {
	kind: CrdKind;
	crd: number;
	name: string | null;
	ranAt?: string;
}): Promise<{ profileId: string | null; profileSlug: string | null; name: string | null }> {
	const clean = String(input.crd || '').replace(/\D/g, '');
	if (!clean) return { profileId: null, profileSlug: null, name: input.name };
	const profileType = input.kind === 'firm' ? 'firm' : 'person';
	const unreadAt = input.ranAt || new Date().toISOString();
	let profileId: string | null = null;
	let displayName = input.name;

	try {
		if (input.kind === 'firm') {
			const res = await ingestFirmDetailsFromVisualizer(clean, { cacheOnly: true });
			profileId = res.profileId;
			if (res.firmName) displayName = res.firmName;
		} else {
			const res = await ingestIndividualFromVisualizer(clean, { cacheOnly: true });
			profileId = res.profileId;
			if (res.name) displayName = res.name;
		}
	} catch {
		/* alias / ingest races — fall through to holder lookup / thin stub */
	}

	if (!profileId) {
		const holder = findSameKindFinraCrdHolder(clean, profileType);
		if (holder) profileId = holder.id;
	}

	if (!profileId) {
		const stubName = (displayName || `CRD# ${clean}`).trim();
		try {
			const created = upsertProfile({
				name: stubName,
				profileType,
				status: 'active',
				summary: '',
				metadata: {
					finraCrd: clean,
					leftRailUnreadAt: unreadAt,
					leftRailUnreadSource: LEFT_RAIL_UNREAD_SOURCE,
					discoveredVia: 'finra-crd-gap-scan',
				},
			});
			profileId = created.id;
		} catch {
			const holder = findSameKindFinraCrdHolder(clean, profileType);
			profileId = holder?.id || null;
		}
	}

	if (!profileId) return { profileId: null, profileSlug: null, name: displayName };

	updateProfileFields(
		profileId,
		{
			metadata: {
				finraCrd: clean,
				leftRailUnreadAt: unreadAt,
				leftRailUnreadSource: LEFT_RAIL_UNREAD_SOURCE,
				discoveredVia: 'finra-crd-gap-scan',
			},
		},
		undefined,
		{ sourceCorpus: 'finra-crd-gap-scan', sourceRecordId: `${input.kind}:${clean}` },
	);
	const prof = getProfile(profileId);
	return {
		profileId,
		profileSlug: prof?.slug || null,
		name: prof?.name || displayName,
	};
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function inventoryForKind(
	kind: CrdKind,
	sortedIds: number[],
	opts: {
		discoveryBatch: number;
		gapBatch: number;
		largestGapsLimit: number;
		gapFloor: number;
		stateCursor: number;
		stateDiscoveryNext: number;
	},
): KindInventory {
	const known = new Set(sortedIds);
	const maxCrd = sortedIds.length ? sortedIds[sortedIds.length - 1]! : null;
	const minCrd = sortedIds.length ? sortedIds[0]! : null;
	const gapRanges = buildGapRanges(sortedIds);
	const missingBetweenMinMax = gapRanges.reduce((sum, g) => sum + g.size, 0);
	const largestGaps = [...gapRanges].sort((a, b) => b.size - a.size).slice(0, opts.largestGapsLimit);

	const discoveryStart = Math.max(
		(maxCrd ?? 0) + 1,
		opts.stateDiscoveryNext > 0 ? opts.stateDiscoveryNext : 0,
	);
	const discoveryCandidates = buildDiscoveryCandidates(
		discoveryStart,
		opts.discoveryBatch,
		kind === 'firm',
	);

	const gapStart = Math.min(
		opts.stateCursor > 0 ? opts.stateCursor : maxCrd ?? opts.gapFloor,
		maxCrd ?? opts.gapFloor,
	);
	const { candidates: gapCandidates, nextCursor: gapNextCursor } = buildGapCandidates(
		gapStart,
		known,
		opts.gapBatch,
		opts.gapFloor,
	);

	return {
		kind,
		knownCount: sortedIds.length,
		minCrd,
		maxCrd,
		missingBetweenMinMax,
		gapRangeCount: gapRanges.length,
		largestGaps,
		discoveryCandidates,
		gapCandidates,
		gapNextCursor,
	};
}

function renderMarkdown(report: FinraCrdGapScanReport): string {
	const lines: string[] = [];
	lines.push(`# FINRA CRD gap scan`);
	lines.push('');
	lines.push(`- Ran: ${report.ranAt}`);
	lines.push(`- Duration: ${report.durationMs} ms`);
	lines.push(`- Redis: \`${report.redisUrl}\``);
	lines.push(`- Live probe (new/gap only): ${report.probeLive ? 'yes' : 'no'}`);
	lines.push('');
	for (const inv of [report.firm, report.individual]) {
		lines.push(`## ${inv.kind}`);
		lines.push(`- Known in Redis: **${inv.knownCount.toLocaleString()}**`);
		lines.push(`- Min / max CRD: ${inv.minCrd ?? '—'} / ${inv.maxCrd ?? '—'}`);
		lines.push(
			`- Missing between min–max: ${inv.missingBetweenMinMax.toLocaleString()} across ${inv.gapRangeCount.toLocaleString()} gap ranges`,
		);
		lines.push(
			`- Discovery queue (above high-water): ${inv.discoveryCandidates.join(', ') || '(none)'}`,
		);
		lines.push(`- Gap queue (backward unknown): ${inv.gapCandidates.join(', ') || '(none)'}`);
		lines.push(`- Gap next cursor: ${inv.gapNextCursor}`);
		if (inv.largestGaps.length) {
			lines.push(`- Largest gaps:`);
			for (const g of inv.largestGaps.slice(0, 15)) {
				lines.push(`  - ${g.from}–${g.to} (size ${g.size.toLocaleString()})`);
			}
		}
		lines.push('');
	}
	if (report.liveProbe) {
		lines.push(`## Live probe results`);
		lines.push(`- Checked: ${report.liveProbe.checked}`);
		lines.push(`- Hits: ${report.liveProbe.liveHits.length}`);
		for (const h of report.liveProbe.liveHits) {
			const pin =
				h.profileSlug || h.profileId
					? ` → purple pin ${h.profileSlug || h.profileId}`
					: '';
			lines.push(`  - ${h.kind} ${h.crd} — ${h.name || '(unnamed)'} via ${h.source}${pin}`);
		}
		if (report.liveProbe.promoted?.length) {
			lines.push(`- Promoted to left-rail purple: ${report.liveProbe.promoted.length}`);
		}
		lines.push(`- Misses: ${report.liveProbe.liveMisses.length}`);
		if (report.liveProbe.errors.length) {
			lines.push(`- Errors: ${report.liveProbe.errors.length}`);
			for (const e of report.liveProbe.errors.slice(0, 10)) {
				lines.push(`  - ${e.kind} ${e.crd}: ${e.error}`);
			}
		}
		lines.push('');
	}
	lines.push(report.note);
	lines.push('');
	return lines.join('\n');
}

/**
 * Scan local Redis for firm/individual CRD coverage, queue new/higher + gap IDs,
 * optionally probe those candidates live. Does not refresh known CRDs.
 */
export async function runFinraCrdGapScan(options: FinraCrdGapScanOptions = {}): Promise<FinraCrdGapScanReport> {
	const started = Date.now();
	ensureDirs();

	const discoveryBatch = Math.max(1, Number(options.discoveryBatch ?? process.env.FINRA_CRD_SCAN_DISCOVERY_BATCH ?? 5));
	const gapBatch = Math.max(1, Number(options.gapBatch ?? process.env.FINRA_CRD_SCAN_GAP_BATCH ?? 10));
	const largestGapsLimit = Math.max(5, Number(options.largestGapsLimit ?? 40));
	const probeLive =
		options.probeLive === true ||
		String(process.env.FINRA_CRD_SCAN_PROBE_LIVE || '1').trim() === '1';
	const probeDelayMs = Math.max(0, Number(options.probeDelayMs ?? process.env.FINRA_CRD_SCAN_PROBE_DELAY_MS ?? 250));
	const firmGapFloor = Math.max(1, Number(options.firmGapFloor ?? process.env.FINRA_CRD_SCAN_FIRM_GAP_FLOOR ?? 1));
	const individualGapFloor = Math.max(
		1,
		Number(options.individualGapFloor ?? process.env.FINRA_CRD_SCAN_INDIVIDUAL_GAP_FLOOR ?? 1),
	);

	const redisUrl =
		String(process.env.FINRA_REDIS_URL || process.env.REDIS_URL || '')
			.trim()
			.replace(/\/$/, '') || 'redis://127.0.0.1:6379';

	if (!isFinraRedisEnabled()) {
		const emptyInv = (kind: CrdKind): KindInventory => ({
			kind,
			knownCount: 0,
			minCrd: null,
			maxCrd: null,
			missingBetweenMinMax: 0,
			gapRangeCount: 0,
			largestGaps: [],
			discoveryCandidates: [],
			gapCandidates: [],
			gapNextCursor: 0,
		});
		const report: FinraCrdGapScanReport = {
			ok: false,
			ranAt: new Date().toISOString(),
			redisUrl,
			durationMs: Date.now() - started,
			probeLive: false,
			firm: emptyInv('firm'),
			individual: emptyInv('individual'),
			paths: {
				latestJson: LATEST_FILE,
				latestMd: LATEST_MD,
				queueJsonl: QUEUE_FILE,
				stateJson: STATE_FILE,
			},
			note: 'FINRA Redis disabled (FINRA_REDIS=0) or unavailable.',
		};
		fs.writeFileSync(LATEST_FILE, JSON.stringify(report, null, 2));
		fs.writeFileSync(LATEST_MD, renderMarkdown(report));
		return report;
	}

	const state = loadCrdScanState();
	const [firmIds, individualIds] = await Promise.all([
		collectKnownCrdsFromRedis('firm'),
		collectKnownCrdsFromRedis('individual'),
	]);

	const firm = inventoryForKind('firm', firmIds, {
		discoveryBatch,
		gapBatch,
		largestGapsLimit,
		gapFloor: firmGapFloor,
		stateCursor: state.firm.gapNextCursor,
		stateDiscoveryNext: state.firm.discoveryNext,
	});
	const individual = inventoryForKind('individual', individualIds, {
		discoveryBatch,
		gapBatch,
		largestGapsLimit,
		gapFloor: individualGapFloor,
		stateCursor: state.individual.gapNextCursor,
		stateDiscoveryNext: state.individual.discoveryNext,
	});

	const liveProbe: FinraCrdGapScanReport['liveProbe'] = {
		checked: 0,
		liveHits: [],
		liveMisses: [],
		errors: [],
	};

	if (probeLive) {
		const jobs: Array<{ kind: CrdKind; crd: number }> = [
			...firm.discoveryCandidates.map((crd) => ({ kind: 'firm' as const, crd })),
			...individual.discoveryCandidates.map((crd) => ({ kind: 'individual' as const, crd })),
			...firm.gapCandidates.map((crd) => ({ kind: 'firm' as const, crd })),
			...individual.gapCandidates.map((crd) => ({ kind: 'individual' as const, crd })),
		];
		for (const job of jobs) {
			try {
				const result = await probeLiveCrd(job.kind, job.crd);
				liveProbe.checked += 1;
				if (result.error) {
					liveProbe.errors.push({ kind: job.kind, crd: job.crd, error: result.error });
				} else if (result.hit) {
					liveProbe.liveHits.push({
						kind: job.kind,
						crd: job.crd,
						name: result.name,
						source: result.source,
					});
				} else {
					liveProbe.liveMisses.push({ kind: job.kind, crd: job.crd });
				}
			} catch (e: unknown) {
				liveProbe.checked += 1;
				liveProbe.errors.push({
					kind: job.kind,
					crd: job.crd,
					error: e instanceof Error ? e.message : String(e),
				});
			}
			if (probeDelayMs > 0) await sleep(probeDelayMs);
		}
	}

	const ranAt = new Date().toISOString();

	// Promote live hits → profiles + purple left-rail unread (cache-only ingest from Redis shells).
	if (probeLive && liveProbe.liveHits.length) {
		const promoted: NonNullable<NonNullable<FinraCrdGapScanReport['liveProbe']>['promoted']> = [];
		for (const hit of liveProbe.liveHits) {
			try {
				const promo = await promoteCrdGapHitToLeftRail({
					kind: hit.kind,
					crd: hit.crd,
					name: hit.name,
					ranAt,
				});
				hit.profileId = promo.profileId;
				hit.profileSlug = promo.profileSlug;
				if (promo.name) hit.name = promo.name;
				if (promo.profileId && promo.profileSlug) {
					promoted.push({
						kind: hit.kind,
						crd: hit.crd,
						profileId: promo.profileId,
						profileSlug: promo.profileSlug,
						name: promo.name,
					});
				}
			} catch (e: unknown) {
				liveProbe.errors.push({
					kind: hit.kind,
					crd: hit.crd,
					error: `promote: ${e instanceof Error ? e.message : String(e)}`,
				});
			}
		}
		liveProbe.promoted = promoted;
	}
	const nextState: FinraCrdGapScanState = {
		updatedAt: ranAt,
		lastReportAt: ranAt,
		firm: {
			gapNextCursor: firm.gapNextCursor,
			discoveryNext:
				firm.discoveryCandidates.length > 0
					? firm.discoveryCandidates[firm.discoveryCandidates.length - 1]! + 1
					: Math.max(state.firm.discoveryNext, (firm.maxCrd ?? 0) + 1),
		},
		individual: {
			gapNextCursor: individual.gapNextCursor,
			discoveryNext:
				individual.discoveryCandidates.length > 0
					? individual.discoveryCandidates[individual.discoveryCandidates.length - 1]! + 1
					: Math.max(state.individual.discoveryNext, (individual.maxCrd ?? 0) + 1),
		},
	};
	saveCrdScanState(nextState);

	const report: FinraCrdGapScanReport = {
		ok: true,
		ranAt,
		redisUrl,
		durationMs: Date.now() - started,
		probeLive,
		firm,
		individual,
		liveProbe: probeLive ? liveProbe : undefined,
		paths: {
			latestJson: LATEST_FILE,
			latestMd: LATEST_MD,
			queueJsonl: QUEUE_FILE,
			stateJson: STATE_FILE,
		},
		note:
			'Living Redis inventory scan. Discovery = CRDs above high-water; gaps = unknown numbers walking backward. Known CRDs are not re-validated here — open the firm/person profile to validate against live BrokerCheck/AdviserInfo (which also upserts Redis). New/gap probes write coverage-gated Redis keys. True employment history remains on person profiles.',
	};

	fs.writeFileSync(LATEST_FILE, JSON.stringify(report, null, 2));
	fs.writeFileSync(LATEST_MD, renderMarkdown(report));

	const stamp = ranAt.replace(/[:.]/g, '-');
	fs.writeFileSync(path.join(HISTORY_DIR, `${stamp}.json`), JSON.stringify(report, null, 2));

	const queueLines: string[] = [];
	for (const inv of [firm, individual]) {
		for (const crd of inv.discoveryCandidates) {
			queueLines.push(
				JSON.stringify({
					ts: ranAt,
					kind: inv.kind,
					crd,
					reason: 'discovery_above_high_water',
					liveHit: liveProbe.liveHits.some((h) => h.kind === inv.kind && h.crd === crd) || undefined,
				}),
			);
		}
		for (const crd of inv.gapCandidates) {
			queueLines.push(
				JSON.stringify({
					ts: ranAt,
					kind: inv.kind,
					crd,
					reason: 'sequential_gap',
					liveHit: liveProbe.liveHits.some((h) => h.kind === inv.kind && h.crd === crd) || undefined,
				}),
			);
		}
	}
	if (queueLines.length) {
		fs.appendFileSync(QUEUE_FILE, `${queueLines.join('\n')}\n`);
	}

	return report;
}
