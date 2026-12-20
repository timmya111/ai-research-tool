/**
 * Entity valuations / AUM / net worth + crown-jewel key assets.
 * Tiered: verified_filing > verified_transaction > estimate_secondary.
 * Never sum market_cap with AUM or personal net_worth on the banner.
 *
 * Public equities: Yahoo chart × SEC EDGAR diluted shares (verified_filing),
 * with optional FMP / Finnhub quote fallbacks when Yahoo throttles.
 * Acquired / historical / private firms: verified_transaction deal anchors
 * (never invent a live market_cap). Royalty / family / trust / CAFR / 990-PF
 * map to estimate_secondary or verified_filing with explicit amount_display.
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

/** Higher = stronger; never overwrite a stronger tier with a weaker one. */
const TIER_RANK: Record<ValuationConfidenceTier, number> = {
	verified_filing: 40,
	verified_transaction: 30,
	estimate_secondary: 20,
	unknown: 10,
};

/**
 * Entity-type → preferred public sources (documentation for hydrate routing).
 * Free keys: FMP_API_KEY, FINNHUB_API_KEY, ALPHA_VANTAGE_API_KEY (optional).
 */
export const VALUATION_SOURCE_MAP = {
	public_equity:
		'SEC EDGAR companyfacts (shares) + Yahoo chart price; fallback FMP /profile or Finnhub /quote',
	acquired_or_private:
		'verified_transaction deal anchors from metadata / 8-K / press (no live market_cap)',
	person_uhnw: 'Forbes / Bloomberg estimate_secondary; never invent filing-grade net worth',
	family_dynasty: 'Bloomberg Richest Families / Forbes — estimate_secondary; label family vs individual',
	royalty_sovereign:
		'Sovereign Grant / Crown Estate / civil list — verified_filing for audited state accounts; private estates estimate_secondary',
	government_municipality: 'CAFR/ACFR net position — verified_filing when audited PDF/XBRL ingested',
	sovereign_wealth: 'Form 13F + annual reports — aum_raum verified_filing or estimate_secondary',
	us_foundation_trust: 'IRS 990-PF via ProPublica Nonprofit Explorer — verified_filing fair-market assets',
} as const;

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
           WHEN 'private_valuation' THEN 1
           WHEN 'enterprise_value' THEN 2
           WHEN 'aum_raum' THEN 3
           WHEN 'fund_size' THEN 4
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
		/** When true, allow writing a weaker tier over a stronger one (rare admin cures). */
		forceTier?: boolean;
	},
	dbOverride?: DatabaseSync,
): EntityValuation {
	const db = dbOverride ?? getProfilesDb();
	ensureEntityValuationsTable(db);
	const now = new Date().toISOString();
	const existing = db
		.prepare(
			`SELECT id, created_at, confidence_tier, amount_display, as_of_date, amount_usd, source_record_id, key_assets_json, source_corpus, entity_slug
       FROM entity_valuations WHERE profile_id = ? AND metric_type = ?`,
		)
		.get(input.profileId, input.metricType) as
		| {
				id?: string;
				created_at?: string;
				confidence_tier?: string;
				amount_display?: string;
				as_of_date?: string;
				amount_usd?: number | null;
				source_record_id?: string | null;
				key_assets_json?: string;
				source_corpus?: string | null;
				entity_slug?: string;
		  }
		| undefined;

	if (existing?.id && !input.forceTier) {
		const prevTier = String(existing.confidence_tier || 'unknown') as ValuationConfidenceTier;
		const prevRank = TIER_RANK[TIERS.has(prevTier) ? prevTier : 'unknown'] ?? 0;
		const nextRank = TIER_RANK[input.confidenceTier] ?? 0;
		if (nextRank < prevRank) {
			const kept = db.prepare(`SELECT * FROM entity_valuations WHERE id = ?`).get(String(existing.id)) as Record<
				string,
				unknown
			>;
			return rowToValuation(kept);
		}
	}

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

/** True when the firm should not get a live market_cap pull. */
export function isHistoricalOrAcquiredFirm(detail: ProfileDetail): boolean {
	const meta = detail.profile.metadata || {};
	if (meta.historicalOnly === true) return true;
	if (meta.skipLiveMarketCap === true) return true;
	if (meta.acquisitionPriceUsdApprox != null || meta.acquiredByVerizon != null) return true;
	if (typeof meta.acquiredBy === 'string' && meta.acquiredBy.trim()) return true;
	if (typeof meta.acquisitionPriceUsd === 'number' && meta.acquisitionPriceUsd > 0) return true;
	const { ticker } = resolveTickerAndCik(detail);
	if (!ticker && /aol|america online|oath|verizon media/i.test(`${detail.profile.slug} ${detail.profile.name}`)) {
		return true;
	}
	return false;
}

function parseUsdAmount(raw: unknown): number | null {
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
	if (typeof raw === 'string') {
		const n = Number(String(raw).replace(/[$,\s]/g, ''));
		if (Number.isFinite(n) && n > 0) return n;
	}
	return null;
}

function normalizeAsOfMonth(raw: unknown, fallback: string): string {
	const s = String(raw || '').trim();
	if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
	if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
	if (/^\d{4}$/.test(s)) return `${s}-01-01`;
	return fallback;
}

/**
 * Deal / acquisition anchors for private or acquired firms (verified_transaction).
 * AOL: Verizon ~$4.4B (2015). Apollo ~$5B (2021) was AOL+Yahoo combined — noted, not sole AOL mcap.
 */
export function buildTransactionValuationFromMetadata(
	detail: ProfileDetail,
): {
	amountUsd: number;
	amountDisplay: string;
	asOfDate: string;
	sourceRecordId: string;
	keyAssets: ValuationKeyAsset[];
} | null {
	const meta = detail.profile.metadata || {};
	const slug = detail.profile.slug;
	const name = detail.profile.name;

	const aolLike = /america-online|\baol\b/i.test(`${slug} ${name}`);
	if (aolLike) {
		const amount =
			parseUsdAmount(meta.acquisitionPriceUsdApprox) ||
			parseUsdAmount(meta.acquisitionPriceUsd) ||
			4_400_000_000;
		const asOf = normalizeAsOfMonth(meta.acquiredByVerizon || meta.acquisitionClosedAt, '2015-06-01');
		return {
			amountUsd: amount,
			amountDisplay: `${formatUsdCompact(amount)} Acquisition by Verizon (Jun 2015)`,
			asOfDate: asOf,
			sourceRecordId: 'deal:verizon-aol-2015-06',
			keyAssets: [
				{
					label: 'Acquired by Verizon Communications',
					kind: 'transaction',
					note: 'Closed ~Jun 2015; later bundled into Oath / Verizon Media',
					amountDisplay: formatUsdCompact(amount),
				},
				{
					label: 'Apollo media sale (AOL + Yahoo unit)',
					kind: 'context',
					note: '~$5B combined unit ~2021 — not a standalone AOL equity valuation',
					amountDisplay: '~$5B combined',
				},
				{
					label: 'Bending Spoons S.p.A.',
					kind: 'owner',
					note: 'Wholly owned portfolio company from Jan 2026',
				},
			],
		};
	}

	const amount =
		parseUsdAmount(meta.acquisitionPriceUsdApprox) ||
		parseUsdAmount(meta.acquisitionPriceUsd) ||
		parseUsdAmount(meta.transactionValueUsd);
	if (!amount) return null;
	const buyer =
		(typeof meta.acquiredBy === 'string' && meta.acquiredBy.trim()) ||
		(typeof meta.acquirerName === 'string' && meta.acquirerName.trim()) ||
		'acquirer';
	const asOf = normalizeAsOfMonth(
		meta.acquisitionClosedAt || meta.acquiredAt || meta.dealClosedAt,
		new Date().toISOString().slice(0, 10),
	);
	return {
		amountUsd: amount,
		amountDisplay: `${formatUsdCompact(amount)} Acquisition by ${buyer}`,
		asOfDate: asOf,
		sourceRecordId: `deal:meta:${slug}:${asOf}`,
		keyAssets: keyAssetsFromOwnership(detail).slice(0, 4),
	};
}

async function fetchFmpMarketCap(ticker: string): Promise<{
	marketCap: number;
	asOf: string;
	attempt: FetchAttemptMeta;
} | null> {
	const key = String(process.env.FMP_API_KEY || '').trim();
	if (!key) return null;
	const sym = String(ticker || '').trim().toUpperCase();
	const url = `https://financialmodelingprep.com/stable/profile?symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(key)}`;
	const t0 = Date.now();
	try {
		const res = await fetch(url, {
			headers: { Accept: 'application/json' },
			signal: AbortSignal.timeout(15_000),
			cache: 'no-store',
		});
		const durationMs = Date.now() - t0;
		const text = await res.text();
		if (!res.ok) {
			return {
				marketCap: 0,
				asOf: '',
				attempt: { url: url.replace(key, '***'), ok: false, httpStatus: res.status, error: `http_${res.status}`, durationMs },
			};
		}
		const json = JSON.parse(text) as Array<Record<string, unknown>> | Record<string, unknown>;
		const row = Array.isArray(json) ? json[0] : json;
		const marketCap = Number(row?.mktCap ?? row?.marketCap);
		if (!Number.isFinite(marketCap) || marketCap <= 0) {
			return {
				marketCap: 0,
				asOf: '',
				attempt: {
					url: url.replace(key, '***'),
					ok: false,
					httpStatus: res.status,
					error: 'no_mkt_cap',
					durationMs,
					rawJson: text.slice(0, 4_000),
				},
			};
		}
		return {
			marketCap,
			asOf: new Date().toISOString().slice(0, 10),
			attempt: {
				url: url.replace(key, '***'),
				ok: true,
				httpStatus: res.status,
				error: null,
				durationMs,
				rawJson: text.slice(0, 4_000),
			},
		};
	} catch (e: unknown) {
		return {
			marketCap: 0,
			asOf: '',
			attempt: {
				url: url.replace(key, '***'),
				ok: false,
				httpStatus: null,
				error: e instanceof Error ? e.message : String(e),
				durationMs: Date.now() - t0,
			},
		};
	}
}

async function fetchFinnhubQuote(ticker: string): Promise<{
	price: number;
	asOf: string;
	attempt: FetchAttemptMeta;
} | null> {
	const key = String(process.env.FINNHUB_API_KEY || '').trim();
	if (!key) return null;
	const sym = String(ticker || '').trim().toUpperCase();
	const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}&token=${encodeURIComponent(key)}`;
	const t0 = Date.now();
	try {
		const res = await fetch(url, {
			headers: { Accept: 'application/json' },
			signal: AbortSignal.timeout(15_000),
			cache: 'no-store',
		});
		const durationMs = Date.now() - t0;
		const text = await res.text();
		if (!res.ok) {
			return {
				price: 0,
				asOf: '',
				attempt: { url: url.replace(key, '***'), ok: false, httpStatus: res.status, error: `http_${res.status}`, durationMs },
			};
		}
		const json = JSON.parse(text) as { c?: number; t?: number };
		const price = Number(json.c);
		if (!Number.isFinite(price) || price <= 0) {
			return {
				price: 0,
				asOf: '',
				attempt: {
					url: url.replace(key, '***'),
					ok: false,
					httpStatus: res.status,
					error: 'bad_price',
					durationMs,
					rawJson: text.slice(0, 2_000),
				},
			};
		}
		const t = Number(json.t);
		const asOf =
			Number.isFinite(t) && t > 0 ?
				new Date(t * 1000).toISOString().slice(0, 10)
			:	new Date().toISOString().slice(0, 10);
		return {
			price,
			asOf,
			attempt: {
				url: url.replace(key, '***'),
				ok: true,
				httpStatus: res.status,
				error: null,
				durationMs,
				rawJson: text.slice(0, 2_000),
			},
		};
	} catch (e: unknown) {
		return {
			price: 0,
			asOf: '',
			attempt: {
				url: url.replace(key, '***'),
				ok: false,
				httpStatus: null,
				error: e instanceof Error ? e.message : String(e),
				durationMs: Date.now() - t0,
			},
		};
	}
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
 * Hydrate valuations:
 * - Public firms: Yahoo × SEC diluted shares (verified_filing); FMP/Finnhub fallbacks when keyed.
 * - Acquired / historical / private: verified_transaction deal anchors (no live market_cap).
 * - Persons: metadata.netWorth → estimate_secondary only.
 * Fetch attempts + raw snippets go to profiles_staging.sqlite (Phase 1 write lane).
 */
export async function hydrateEntityValuationsForProfile(
	profileIdOrSlug: string,
	opts: {
		/** Bypass coalesce windows and always mint a fresh hydrate run. */
		force?: boolean;
		/** Completed-job coalesce window (default 10m / HYDRATE_COALESCE_MS). */
		coalesceWindowMs?: number;
		/** No-op / skipped coalesce window (default 30m / HYDRATE_COALESCE_NOOP_MS). */
		coalesceNoopWindowMs?: number;
	} = {},
): Promise<HydrateValuationsResult | null> {
	const { getProfile, getProfileDetail } = await import('@/lib/research/profiles/store');
	const {
		startStagingJob,
		finishStagingJob,
		updateStagingJob,
		logFetchAttempt,
		putStagingBlob,
		enqueuePromote,
		markPromote,
	} = await import('@/lib/research/profiles/stagingDb');
	const { PipelineRunTrace, findCoalesceHydrateJob } = await import(
		'@/lib/research/profiles/pipelineSpans'
	);

	const profile = getProfile(profileIdOrSlug);
	if (!profile) return null;
	const detail = getProfileDetail(profile.id);
	if (!detail) return null;
	const updated: EntityValuation[] = [];

	// Coalesce duplicate hydrate tabs: attach to in-flight / recent (or recent no-op) job.
	if (!opts.force) {
		const coalesce = findCoalesceHydrateJob(profile.slug, {
			windowMs: opts.coalesceWindowMs,
			noopWindowMs: opts.coalesceNoopWindowMs,
		});
		if (coalesce) {
			try {
				updateStagingJob(coalesce.jobId, {
					metrics: {
						lastCoalesceAt: new Date().toISOString(),
						lastCoalesceReason: coalesce.reason,
					},
					mergeMetrics: true,
				});
			} catch {
				/* best-effort touch so the profile tab stays warm */
			}
			return {
				profileId: profile.id,
				slug: profile.slug,
				updated: [],
				skippedReason: `coalesced_${coalesce.reason}:${coalesce.jobId}`,
				stagingJobId: coalesce.jobId,
			};
		}
	}

	const jobId = startStagingJob({
		kind: 'hydrate_valuations',
		profileId: profile.id,
		entitySlug: profile.slug,
		step: 'start',
		metrics: opts.force ? { force: true } : null,
	});

	let pipelineTrace: InstanceType<typeof PipelineRunTrace> | null = null;
	try {
		const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
		pipelineTrace = new PipelineRunTrace({
			runId: jobId,
			slug: profile.slug,
			profileType: profile.profileType,
			schemaVersion: '9',
			anchors: {
				sec_cik:
					typeof meta.secCik === 'string' || typeof meta.secCik === 'number'
						? String(meta.secCik)
						: typeof meta.cik === 'string' || typeof meta.cik === 'number'
							? String(meta.cik)
							: null,
				ticker: typeof meta.ticker === 'string' ? String(meta.ticker) : null,
			},
			summary: `Valuation hydrate · ${profile.name}`,
		});
		pipelineTrace.orchestrate({
			kind: 'route',
			summary: 'hydrate-valuations lane (no live mcap for acquired/private)',
		});
		pipelineTrace.enterStage('valuation', {
			summary: '8/8 valuations (verified_filing > verified_transaction > estimate_secondary)',
			lane: 'spine',
			roleChip: 'spine',
		});
	} catch {
		pipelineTrace = null;
	}

	const finish = (skippedReason: string | null, status: 'completed' | 'failed' | 'skipped' = 'completed') => {
		if (pipelineTrace) {
			try {
				pipelineTrace.complete({
					status: status === 'failed' ? 'error' : 'ok',
					summary:
						status === 'skipped'
							? `Skipped: ${skippedReason || 'n/a'}`
							: status === 'failed'
								? `Failed: ${skippedReason || 'error'}`
								: `Valuations updated: ${updated.length}`,
					promoteSummary:
						updated.length > 0
							? `+${updated.length} valuations · ${updated.map((u) => u.metricType).join(', ')}`
							: skippedReason || 'No valuation rows written',
					diff: {
						valuations: { before: 0, after: updated.length },
					},
				});
			} catch {
				/* ignore */
			}
		}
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
			// Acquired / historical / private — deal anchor, never Yahoo market_cap.
			if (isHistoricalOrAcquiredFirm(detail)) {
				const deal = buildTransactionValuationFromMetadata(detail);
				if (!deal) {
					if (pipelineTrace) {
						pipelineTrace.fanOut({
							summary: 'No deal anchor in metadata',
							provider: 'deal_meta',
							status: 'blocked',
							roleChip: 'gate',
						});
					}
					return finish('historical_no_deal_anchor', 'skipped');
				}
				if (pipelineTrace) {
					const ioId = pipelineTrace.fanOut({
						summary: `Deal anchor ${deal.amountDisplay}`,
						provider: 'deal_meta',
						toolCalls: [
							{
								tool: 'buildTransactionValuationFromMetadata',
								provider: 'metadata',
								ok: true,
								cache: 'hit',
								rows: 1,
							},
						],
					});
					const { endPipelineSpan, patchPipelineSpan } = await import(
						'@/lib/research/profiles/pipelineSpans'
					);
					endPipelineSpan(ioId, {
						status: 'ok',
						gateVerdict: 'verified_transaction',
						summary: `Deal anchor ${deal.amountDisplay}`,
						toolCalls: [
							{
								tool: 'buildTransactionValuationFromMetadata',
								provider: 'metadata',
								ok: true,
								cache: 'hit',
								rows: 1,
							},
						],
					});
					patchPipelineSpan(pipelineTrace.currentSpineId, {
						gateVerdict: 'verified_transaction > live market_cap skipped',
					});
				}
				const promoteId = enqueuePromote({
					jobId,
					profileId: profile.id,
					entitySlug: profile.slug,
					payloadKind: 'valuation',
					payload: {
						metricType: 'private_valuation',
						amountUsd: deal.amountUsd,
						asOfDate: deal.asOfDate,
						confidenceTier: 'verified_transaction',
						sourceRecordId: deal.sourceRecordId,
					},
				});
				const row = upsertEntityValuation({
					profileId: profile.id,
					entitySlug: profile.slug,
					metricType: 'private_valuation',
					amountUsd: deal.amountUsd,
					amountDisplay: deal.amountDisplay,
					asOfDate: deal.asOfDate,
					confidenceTier: 'verified_transaction',
					sourceRecordId: deal.sourceRecordId,
					keyAssets: deal.keyAssets,
					sourceCorpus: CORPUS,
				});
				updated.push(row);
				if (promoteId) markPromote(promoteId, 'promoted');
				return finish(null, 'completed');
			}

			const { ticker, cik } = resolveTickerAndCik(detail);
			if (!ticker || !cik) {
				const deal = buildTransactionValuationFromMetadata(detail);
				if (deal) {
					const row = upsertEntityValuation({
						profileId: profile.id,
						entitySlug: profile.slug,
						metricType: 'private_valuation',
						amountUsd: deal.amountUsd,
						amountDisplay: deal.amountDisplay,
						asOfDate: deal.asOfDate,
						confidenceTier: 'verified_transaction',
						sourceRecordId: deal.sourceRecordId,
						keyAssets: deal.keyAssets,
						sourceCorpus: CORPUS,
					});
					updated.push(row);
					return finish(null, 'completed');
				}
				return finish(!ticker ? 'no_ticker' : 'no_sec_cik', 'skipped');
			}

			const yahooSpanId = pipelineTrace
				? pipelineTrace.fanOut({
						summary: `Yahoo chart ${ticker}`,
						provider: 'yahoo',
						roleChip: 'yahoo',
					})
				: null;
			const secSpanId = pipelineTrace
				? pipelineTrace.fanOut({
						summary: `SEC XBRL diluted shares CIK ${cik}`,
						provider: 'sec_edgar',
						roleChip: 'sec',
					})
				: null;

			const [px, shares] = await Promise.all([
				fetchYahooRegularMarketPrice(ticker),
				fetchSecDilutedShares(cik),
			]);

			if (pipelineTrace) {
				const { endPipelineSpan } = await import('@/lib/research/profiles/pipelineSpans');
				if (yahooSpanId) {
					endPipelineSpan(yahooSpanId, {
						status: px?.price != null ? 'ok' : 'error',
						ioWaitMs: px?.attempt?.durationMs ?? null,
						toolCalls: [
							{
								tool: 'yahoo_chart',
								provider: 'yahoo',
								url: px?.attempt?.url,
								ok: Boolean(px?.attempt?.ok),
								httpStatus: px?.attempt?.httpStatus ?? null,
								cache: 'miss',
								durationMs: px?.attempt?.durationMs ?? null,
								error: px?.attempt?.error ?? null,
							},
						],
					});
				}
				if (secSpanId) {
					endPipelineSpan(secSpanId, {
						status: shares?.shares != null ? 'ok' : 'error',
						ioWaitMs: shares?.attempt?.durationMs ?? null,
						toolCalls: [
							{
								tool: 'sec_companyfacts',
								provider: 'sec_edgar',
								url: shares?.attempt?.url,
								ok: Boolean(shares?.attempt?.ok),
								httpStatus: shares?.attempt?.httpStatus ?? null,
								cache: 'miss',
								rows: shares?.shares != null ? 1 : 0,
								durationMs: shares?.attempt?.durationMs ?? null,
								error: shares?.attempt?.error ?? null,
							},
						],
					});
				}
			}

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

			let marketCap = 0;
			let asOf = '';
			let sourceRecordId = '';
			let confidenceTier: ValuationConfidenceTier = 'verified_filing';

			const pxOk = px && px.attempt.ok && px.price > 0;
			const sharesOk = shares && shares.attempt.ok && shares.shares > 0;
			if (pxOk && sharesOk) {
				marketCap = px!.price * shares!.shares;
				asOf = px!.asOf;
				sourceRecordId = `yahoo:chart:${ticker}+sec:xbrl:${shares!.form}:${shares!.asOf}`;
				confidenceTier = 'verified_filing';
			} else {
				// Optional keyed fallbacks when Yahoo throttles (still prefer SEC shares when present).
				const fmp = await fetchFmpMarketCap(ticker);
				if (fmp?.attempt) {
					logFetchAttempt({
						jobId,
						profileId: profile.id,
						provider: 'fmp',
						url: fmp.attempt.url,
						ok: fmp.attempt.ok,
						httpStatus: fmp.attempt.httpStatus,
						error: fmp.attempt.error,
						durationMs: fmp.attempt.durationMs,
					});
				}
				if (fmp && fmp.attempt.ok && fmp.marketCap > 0) {
					marketCap = fmp.marketCap;
					asOf = fmp.asOf;
					sourceRecordId = `fmp:profile:${ticker}`;
					confidenceTier = 'verified_filing';
				} else if (sharesOk) {
					const fh = await fetchFinnhubQuote(ticker);
					if (fh?.attempt) {
						logFetchAttempt({
							jobId,
							profileId: profile.id,
							provider: 'finnhub',
							url: fh.attempt.url,
							ok: fh.attempt.ok,
							httpStatus: fh.attempt.httpStatus,
							error: fh.attempt.error,
							durationMs: fh.attempt.durationMs,
						});
					}
					if (fh && fh.attempt.ok && fh.price > 0) {
						marketCap = fh.price * shares!.shares;
						asOf = fh.asOf;
						sourceRecordId = `finnhub:quote:${ticker}+sec:xbrl:${shares!.form}:${shares!.asOf}`;
						confidenceTier = 'verified_filing';
					}
				}
			}

			if (!(marketCap > 0)) {
				return finish(!pxOk ? 'yahoo_price_unavailable' : 'sec_shares_unavailable', 'failed');
			}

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
					confidenceTier,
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
				confidenceTier,
				sourceRecordId,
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
