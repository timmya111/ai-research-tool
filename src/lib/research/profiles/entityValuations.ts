/**
 * Entity valuations / AUM / net worth + crown-jewel key assets.
 * Tiered: verified_filing > verified_transaction > estimate_secondary.
 * Never sum market_cap with AUM or personal net_worth on the banner.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import type {
	EntityValuation,
	ProfileDetail,
	ValuationConfidenceTier,
	ValuationKeyAsset,
	ValuationMetricType,
} from '@/lib/research/profiles/types';

const CORPUS = 'entity-valuations';
const SEC_UA =
	process.env.SEC_EDGAR_USER_AGENT || 'AI-Research-Tool/1.0 (local research; SEC EDGAR integration)';

const METRIC_TYPES = new Set<ValuationMetricType>([
	'market_cap',
	'enterprise_value',
	'private_valuation',
	'aum_raum',
	'fund_size',
	'net_worth_est',
]);
const TIERS = new Set<ValuationConfidenceTier>([
	'verified_filing',
	'verified_transaction',
	'estimate_secondary',
	'unknown',
]);

export function ensureEntityValuationsTable(db: DatabaseSync): void {
	db.exec(`
CREATE TABLE IF NOT EXISTS entity_valuations (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  entity_slug TEXT NOT NULL,
  metric_type TEXT NOT NULL,
  amount_usd REAL,
  amount_display TEXT NOT NULL,
  as_of_date TEXT NOT NULL,
  confidence_tier TEXT NOT NULL,
  source_record_id TEXT,
  key_assets_json TEXT NOT NULL DEFAULT '[]',
  source_corpus TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ev_profile_metric
  ON entity_valuations(profile_id, metric_type);
CREATE INDEX IF NOT EXISTS idx_ev_slug_date
  ON entity_valuations(entity_slug, as_of_date DESC);
`);
}

function parseKeyAssets(raw: unknown): ValuationKeyAsset[] {
	if (!raw) return [];
	try {
		const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
		if (!Array.isArray(v)) return [];
		return v
			.map((item) => {
				if (!item || typeof item !== 'object') return null;
				const o = item as Record<string, unknown>;
				const label = String(o.label || '').trim();
				if (!label) return null;
				return {
					label,
					kind: o.kind != null ? String(o.kind) : null,
					note: o.note != null ? String(o.note) : null,
					amountDisplay: o.amountDisplay != null ? String(o.amountDisplay) : null,
				} satisfies ValuationKeyAsset;
			})
			.filter(Boolean) as ValuationKeyAsset[];
	} catch {
		return [];
	}
}

function rowToValuation(r: Record<string, unknown>): EntityValuation {
	const metric = String(r.metric_type || '') as ValuationMetricType;
	const tier = String(r.confidence_tier || '') as ValuationConfidenceTier;
	return {
		id: String(r.id),
		profileId: String(r.profile_id),
		entitySlug: String(r.entity_slug),
		metricType: METRIC_TYPES.has(metric) ? metric : 'market_cap',
		amountUsd: r.amount_usd != null && Number.isFinite(Number(r.amount_usd)) ? Number(r.amount_usd) : null,
		amountDisplay: String(r.amount_display || ''),
		asOfDate: String(r.as_of_date || ''),
		confidenceTier: TIERS.has(tier) ? tier : 'unknown',
		sourceRecordId: r.source_record_id != null ? String(r.source_record_id) : null,
		keyAssets: parseKeyAssets(r.key_assets_json),
		sourceCorpus: r.source_corpus != null ? String(r.source_corpus) : null,
		updatedAt: String(r.updated_at || ''),
	};
}

export function listEntityValuationsForProfile(
	profileId: string,
	dbOverride?: DatabaseSync,
): EntityValuation[] {
	const db = dbOverride ?? getProfilesDb();
	ensureEntityValuationsTable(db);
	const rows = db
		.prepare(
			`SELECT * FROM entity_valuations WHERE profile_id = ?
       ORDER BY
         CASE metric_type
           WHEN 'market_cap' THEN 0
           WHEN 'enterprise_value' THEN 1
           WHEN 'aum_raum' THEN 2
           WHEN 'fund_size' THEN 3
           WHEN 'private_valuation' THEN 4
           WHEN 'net_worth_est' THEN 5
           ELSE 9
         END,
         as_of_date DESC`,
		)
		.all(profileId) as Array<Record<string, unknown>>;
	return rows.map(rowToValuation);
}

export function upsertEntityValuation(
	input: {
		profileId: string;
		entitySlug: string;
		metricType: ValuationMetricType;
		amountUsd?: number | null;
		amountDisplay: string;
		asOfDate: string;
		confidenceTier: ValuationConfidenceTier;
		sourceRecordId?: string | null;
		keyAssets?: ValuationKeyAsset[] | null;
		sourceCorpus?: string | null;
	},
	dbOverride?: DatabaseSync,
): EntityValuation {
	const db = dbOverride ?? getProfilesDb();
	ensureEntityValuationsTable(db);
	const now = new Date().toISOString();
	const existing = db
		.prepare(`SELECT id, created_at FROM entity_valuations WHERE profile_id = ? AND metric_type = ?`)
		.get(input.profileId, input.metricType) as { id?: string; created_at?: string } | undefined;
	const id = existing?.id || crypto.randomUUID();
	const createdAt = existing?.created_at || now;
	const keyAssetsJson = JSON.stringify(input.keyAssets || []);
	if (existing?.id) {
		db.prepare(
			`UPDATE entity_valuations SET
         entity_slug = ?, amount_usd = ?, amount_display = ?, as_of_date = ?,
         confidence_tier = ?, source_record_id = ?, key_assets_json = ?,
         source_corpus = ?, updated_at = ?
       WHERE id = ?`,
		).run(
			input.entitySlug,
			input.amountUsd ?? null,
			input.amountDisplay,
			input.asOfDate,
			input.confidenceTier,
			input.sourceRecordId ?? null,
			keyAssetsJson,
			input.sourceCorpus ?? CORPUS,
			now,
			id,
		);
	} else {
		db.prepare(
			`INSERT INTO entity_valuations(
         id, profile_id, entity_slug, metric_type, amount_usd, amount_display, as_of_date,
         confidence_tier, source_record_id, key_assets_json, source_corpus, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			id,
			input.profileId,
			input.entitySlug,
			input.metricType,
			input.amountUsd ?? null,
			input.amountDisplay,
			input.asOfDate,
			input.confidenceTier,
			input.sourceRecordId ?? null,
			keyAssetsJson,
			input.sourceCorpus ?? CORPUS,
			createdAt,
			now,
		);
	}
	const row = db.prepare(`SELECT * FROM entity_valuations WHERE id = ?`).get(id) as Record<
		string,
		unknown
	>;
	return rowToValuation(row);
}

export function formatUsdCompact(amount: number): string {
	const abs = Math.abs(amount);
	const sign = amount < 0 ? '-' : '';
	if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(abs >= 1e13 ? 1 : 2)}T`;
	if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(abs >= 1e11 ? 0 : 1)}B`;
	if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(abs >= 1e8 ? 0 : 1)}M`;
	if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
	return `${sign}$${abs.toFixed(0)}`;
}

type FetchAttemptMeta = {
	url: string;
	ok: boolean;
	httpStatus: number | null;
	error: string | null;
	durationMs: number;
	rawJson?: string | null;
};

async function fetchYahooRegularMarketPrice(ticker: string): Promise<{
	price: number;
	asOf: string;
	currency: string;
	attempt: FetchAttemptMeta;
} | null> {
	const sym = String(ticker || '')
		.trim()
		.toUpperCase();
	const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=1d`;
	if (!sym) {
		return null;
	}
	const t0 = Date.now();
	try {
		const res = await fetch(url, {
			headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
			signal: AbortSignal.timeout(15_000),
			cache: 'no-store',
		});
		const durationMs = Date.now() - t0;
		if (!res.ok) {
			return {
				price: 0,
				asOf: '',
				currency: 'USD',
				attempt: {
					url,
					ok: false,
					httpStatus: res.status,
					error: `http_${res.status}`,
					durationMs,
				},
			};
		}
		const text = await res.text();
		const json = JSON.parse(text) as {
			chart?: { result?: Array<{ meta?: Record<string, unknown> }> };
		};
		const meta = json.chart?.result?.[0]?.meta;
		if (!meta) {
			return {
				price: 0,
				asOf: '',
				currency: 'USD',
				attempt: {
					url,
					ok: false,
					httpStatus: res.status,
					error: 'empty_chart_meta',
					durationMs,
					rawJson: text.slice(0, 8_000),
				},
			};
		}
		const price = Number(meta.regularMarketPrice);
		if (!Number.isFinite(price) || price <= 0) {
			return {
				price: 0,
				asOf: '',
				currency: 'USD',
				attempt: {
					url,
					ok: false,
					httpStatus: res.status,
					error: 'bad_price',
					durationMs,
					rawJson: text.slice(0, 8_000),
				},
			};
		}
		const t = Number(meta.regularMarketTime);
		const asOf =
			Number.isFinite(t) && t > 0 ?
				new Date(t * 1000).toISOString().slice(0, 10)
			:	new Date().toISOString().slice(0, 10);
		return {
			price,
			asOf,
			currency: String(meta.currency || 'USD'),
			attempt: {
				url,
				ok: true,
				httpStatus: res.status,
				error: null,
				durationMs,
				rawJson: text.slice(0, 8_000),
			},
		};
	} catch (e: unknown) {
		return {
			price: 0,
			asOf: '',
			currency: 'USD',
			attempt: {
				url,
				ok: false,
				httpStatus: null,
				error: e instanceof Error ? e.message : String(e),
				durationMs: Date.now() - t0,
			},
		};
	}
}

async function fetchSecDilutedShares(cik: string): Promise<{
	shares: number;
	asOf: string;
	form: string;
	accn: string | null;
	attempt: FetchAttemptMeta;
} | null> {
	const padded = String(cik || '')
		.replace(/\D/g, '')
		.padStart(10, '0');
	const url = `https://data.sec.gov/api/xbrl/companyfacts/CIK${padded}.json`;
	if (!padded || padded === '0000000000') return null;
	const t0 = Date.now();
	try {
		const res = await fetch(url, {
			headers: { 'User-Agent': SEC_UA, Accept: 'application/json' },
			signal: AbortSignal.timeout(20_000),
			cache: 'no-store',
		});
		const durationMs = Date.now() - t0;
		if (!res.ok) {
			return {
				shares: 0,
				asOf: '',
				form: '',
				accn: null,
				attempt: {
					url,
					ok: false,
					httpStatus: res.status,
					error: `http_${res.status}`,
					durationMs,
				},
			};
		}
		const text = await res.text();
		const json = JSON.parse(text) as {
			facts?: { 'us-gaap'?: Record<string, { units?: Record<string, Array<Record<string, unknown>>> }> };
		};
		const gaap = json.facts?.['us-gaap'] || {};
		const prefer = [
			'WeightedAverageNumberOfDilutedSharesOutstanding',
			'CommonStockSharesOutstanding',
			'WeightedAverageNumberOfSharesOutstandingBasic',
		];
		type Hit = { shares: number; asOf: string; form: string; accn: string | null; end: string };
		const hits: Hit[] = [];
		for (const key of prefer) {
			const units = gaap[key]?.units || {};
			const series = units.shares || [];
			for (const row of series) {
				const val = Number(row.val);
				const end = String(row.end || row.filed || '');
				if (!Number.isFinite(val) || val <= 0 || !end) continue;
				hits.push({
					shares: val,
					asOf: end.slice(0, 10),
					form: String(row.form || 'SEC'),
					accn: row.accn != null ? String(row.accn) : null,
					end,
				});
			}
			if (hits.length) break;
		}
		if (!hits.length) {
			return {
				shares: 0,
				asOf: '',
				form: '',
				accn: null,
				attempt: {
					url,
					ok: false,
					httpStatus: res.status,
					error: 'no_share_facts',
					durationMs,
					rawJson: text.slice(0, 8_000),
				},
			};
		}
		hits.sort((a, b) => b.end.localeCompare(a.end));
		const best = hits[0]!;
		return {
			shares: best.shares,
			asOf: best.asOf,
			form: best.form,
			accn: best.accn,
			attempt: {
				url,
				ok: true,
				httpStatus: res.status,
				error: null,
				durationMs,
				rawJson: text.slice(0, 8_000),
			},
		};
	} catch (e: unknown) {
		return {
			shares: 0,
			asOf: '',
			form: '',
			accn: null,
			attempt: {
				url,
				ok: false,
				httpStatus: null,
				error: e instanceof Error ? e.message : String(e),
				durationMs: Date.now() - t0,
			},
		};
	}
}

function resolveTickerAndCik(detail: ProfileDetail): {
	ticker: string | null;
	cik: string | null;
} {
	let ticker: string | null = null;
	let cik: string | null = null;
	for (const id of detail.identifiers) {
		if (id.scheme === 'ticker' && !ticker) {
			ticker = String(id.value || '')
				.replace(/^.*:/, '')
				.trim()
				.toUpperCase();
		}
		if (id.scheme === 'sec_cik' && !cik) {
			cik = String(id.value || '').replace(/\D/g, '');
		}
	}
	const meta = detail.profile.metadata || {};
	if (!ticker && typeof meta.ticker === 'string') {
		ticker = meta.ticker.replace(/^.*:/, '').trim().toUpperCase();
	}
	if (!cik && typeof meta.secCik === 'string') {
		cik = meta.secCik.replace(/\D/g, '');
	}
	return { ticker: ticker || null, cik: cik || null };
}

function isNonCrownOwnershipNode(name: string, role: string | null | undefined): boolean {
	const blob = `${name} ${role || ''}`.toLowerCase();
	return (
		/governance[_ ]?hub|non-ownership|board of directors|\bchair\b/.test(blob) ||
		/divested|predecessor[_ ]?lineage|former units|historical/.test(blob) ||
		/\bhub\b/.test(name.toLowerCase()) && /divested|predecessor|governance/.test(blob)
	);
}

function keyAssetsFromOwnership(detail: ProfileDetail): ValuationKeyAsset[] {
	const assets: ValuationKeyAsset[] = [];
	const nodes = detail.ownershipGroup?.subsidiaries || [];
	for (const child of nodes) {
		const name = String(child.name || '').trim();
		if (!name) continue;
		if (child.id === detail.profile.id) continue;
		const role = child.role || child.yearLabel || null;
		if (isNonCrownOwnershipNode(name, role)) continue;
		const kind =
			/structure:/i.test(String(child.id || '')) || /\bhub\b/i.test(name) ? 'structure' : 'opco';
		assets.push({
			label: name,
			kind,
			note: role,
		});
		if (assets.length >= 6) break;
	}
	return assets;
}

/** Verizon crown jewels for the banner (always prefer over thin/hub ownership). */
function verizonFallbackAssets(): ValuationKeyAsset[] {
	return [
		{
			label: 'Verizon Wireless (Cellco)',
			kind: 'opco',
			note: '100% owned post-2014 Vodafone JV buyout',
		},
		{
			label: 'C-Band & wireless spectrum',
			kind: 'license',
			note: 'Core balance-sheet intangible',
		},
		{
			label: 'FiOS / fiber footprint',
			kind: 'infrastructure',
			note: 'Consumer wireline franchise',
		},
	];
}

export type HydrateValuationsResult = {
	profileId: string;
	slug: string;
	updated: EntityValuation[];
	skippedReason?: string | null;
	stagingJobId?: string | null;
};

/**
 * Hydrate public-firm market cap from Yahoo price × SEC diluted shares (verified_filing).
 * Attaches ownership crown-jewel assets. Does not invent AUM or personal net worth.
 * Fetch attempts + raw snippets go to profiles_staging.sqlite (Phase 1 write lane).
 */
export async function hydrateEntityValuationsForProfile(
	profileIdOrSlug: string,
): Promise<HydrateValuationsResult | null> {
	const { getProfile, getProfileDetail } = await import('@/lib/research/profiles/store');
	const {
		startStagingJob,
		finishStagingJob,
		logFetchAttempt,
		putStagingBlob,
		enqueuePromote,
		markPromote,
	} = await import('@/lib/research/profiles/stagingDb');

	const profile = getProfile(profileIdOrSlug);
	if (!profile) return null;
	const detail = getProfileDetail(profile.id);
	if (!detail) return null;
	const updated: EntityValuation[] = [];

	const jobId = startStagingJob({
		kind: 'hydrate_valuations',
		profileId: profile.id,
		entitySlug: profile.slug,
		step: 'start',
	});

	const finish = (skippedReason: string | null, status: 'completed' | 'failed' | 'skipped' = 'completed') => {
		finishStagingJob(jobId, {
			status,
			step: skippedReason || (updated.length ? 'promoted' : 'done'),
			error: status === 'failed' ? skippedReason : null,
			metrics: { updated: updated.length, skippedReason, metrics: updated.map((u) => u.metricType) },
		});
		return {
			profileId: profile.id,
			slug: profile.slug,
			updated,
			skippedReason,
			stagingJobId: jobId,
		};
	};

	try {
		if (detail.profile.profileType === 'firm') {
			const { ticker, cik } = resolveTickerAndCik(detail);
			if (!ticker || !cik) {
				return finish(!ticker ? 'no_ticker' : 'no_sec_cik', 'skipped');
			}

			const [px, shares] = await Promise.all([
				fetchYahooRegularMarketPrice(ticker),
				fetchSecDilutedShares(cik),
			]);

			if (px?.attempt) {
				logFetchAttempt({
					jobId,
					profileId: profile.id,
					provider: 'yahoo',
					url: px.attempt.url,
					ok: px.attempt.ok,
					httpStatus: px.attempt.httpStatus,
					error: px.attempt.error,
					durationMs: px.attempt.durationMs,
				});
				if (px.attempt.rawJson) {
					putStagingBlob({
						jobId,
						profileId: profile.id,
						kind: 'yahoo_chart',
						contentType: 'application/json',
						body: px.attempt.rawJson,
						meta: { ticker, ok: px.attempt.ok },
					});
				}
			}
			if (shares?.attempt) {
				logFetchAttempt({
					jobId,
					profileId: profile.id,
					provider: 'sec',
					url: shares.attempt.url,
					ok: shares.attempt.ok,
					httpStatus: shares.attempt.httpStatus,
					error: shares.attempt.error,
					durationMs: shares.attempt.durationMs,
				});
				if (shares.attempt.rawJson) {
					putStagingBlob({
						jobId,
						profileId: profile.id,
						kind: 'sec_companyfacts',
						contentType: 'application/json',
						body: shares.attempt.rawJson,
						meta: { cik, ok: shares.attempt.ok },
					});
				}
			}

			const pxOk = px && px.attempt.ok && px.price > 0;
			const sharesOk = shares && shares.attempt.ok && shares.shares > 0;
			if (!pxOk || !sharesOk) {
				return finish(!pxOk ? 'yahoo_price_unavailable' : 'sec_shares_unavailable', 'failed');
			}

			const marketCap = px!.price * shares!.shares;
			const asOf = px!.asOf;
			let keyAssets = keyAssetsFromOwnership(detail);
			if (/verizon/i.test(profile.slug) || /verizon/i.test(profile.name)) {
				const crowns = verizonFallbackAssets();
				const crownLabels = new Set(crowns.map((a) => a.label.toLowerCase()));
				const extras = keyAssets.filter((a) => !crownLabels.has(a.label.toLowerCase()));
				keyAssets = [...crowns, ...extras].slice(0, 6);
			}

			const promoteId = enqueuePromote({
				jobId,
				profileId: profile.id,
				entitySlug: profile.slug,
				payloadKind: 'valuation',
				payload: {
					metricType: 'market_cap',
					amountUsd: marketCap,
					asOfDate: asOf,
					confidenceTier: 'verified_filing',
					ticker,
					cik,
				},
			});

			const row = upsertEntityValuation({
				profileId: profile.id,
				entitySlug: profile.slug,
				metricType: 'market_cap',
				amountUsd: marketCap,
				amountDisplay: `${formatUsdCompact(marketCap)} Market Cap`,
				asOfDate: asOf,
				confidenceTier: 'verified_filing',
				sourceRecordId: `yahoo:chart:${ticker}+sec:xbrl:${shares!.form}:${shares!.asOf}`,
				keyAssets,
				sourceCorpus: CORPUS,
			});
			updated.push(row);
			if (promoteId) markPromote(promoteId, 'promoted');
		}

		if (detail.profile.profileType === 'person') {
			const meta = detail.profile.metadata || {};
			const nw = meta.netWorth != null ? String(meta.netWorth).trim() : '';
			if (nw) {
				const row = upsertEntityValuation({
					profileId: profile.id,
					entitySlug: profile.slug,
					metricType: 'net_worth_est',
					amountUsd: null,
					amountDisplay: nw.startsWith('~') || /est/i.test(nw) ? nw : `~${nw} est.`,
					asOfDate: new Date().toISOString().slice(0, 10),
					confidenceTier: 'estimate_secondary',
					sourceRecordId: 'metadata:netWorth',
					keyAssets: [],
					sourceCorpus: CORPUS,
				});
				updated.push(row);
			} else {
				return finish('no_net_worth_metadata', 'skipped');
			}
		}

		if (!updated.length && detail.profile.profileType === 'firm') {
			return finish('nothing_updated', 'skipped');
		}
		return finish(null, 'completed');
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		finishStagingJob(jobId, { status: 'failed', error: msg, step: 'error' });
		throw e;
	}
}
