/**
 * bank_lineage lookup for profiles_deeds.sqlite.
 *
 * Resolves f/k/a, s/b/m, and FDIC-as-Receiver deed clauses without extending
 * a defunct predecessor's endDate or minting fake active edges.
 */

import type { DatabaseSync } from 'node:sqlite';

export type BankLineageTransferType =
	| 'fdic_receivership'
	| 'merger'
	| 'rebrand'
	| 'asset_purchase';

export type BankLineageRow = {
	lineageId: string;
	predecessorSlug: string;
	predecessorName: string;
	predecessorFdicCert: string | null;
	successorSlug: string;
	successorName: string;
	successorFdicCert: string | null;
	intermediarySlug: string | null;
	transferType: BankLineageTransferType;
	effectiveDate: string;
	predecessorActive: 0 | 1;
	matchPatterns: string[];
};

/** Seed rows — FDIC receiverships, major non-FDIC mergers, TX/OK regionals. */
export const BANK_LINEAGE_SEED: BankLineageRow[] = [
	// --- 1. FDIC receiverships ---
	{
		lineageId: 'fdic:wamu->jpm:2008-09-25',
		predecessorSlug: 'firm:washington-mutual-bank',
		predecessorName: 'WASHINGTON MUTUAL BANK, F.A.',
		predecessorFdicCert: '3263',
		successorSlug: 'firm:jpmorgan-chase-bank-national-association',
		successorName: 'JPMorgan Chase Bank, National Association',
		successorFdicCert: '628',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2008-09-25',
		predecessorActive: 0,
		matchPatterns: [
			'washington mutual',
			'wamu',
			'f/k/a washington mutual',
			'as receiver for washington mutual',
			'receiver of washington mutual',
		],
	},
	{
		lineageId: 'fdic:indymac->first-citizens:2008-07-11',
		predecessorSlug: 'firm:indymac-bank',
		predecessorName: 'INDYMAC BANK, F.S.B.',
		predecessorFdicCert: '29730',
		successorSlug: 'firm:first-citizens-bank-and-trust-company',
		successorName: 'First-Citizens Bank & Trust Company',
		successorFdicCert: '11063',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2008-07-11',
		predecessorActive: 0,
		matchPatterns: [
			'indymac',
			'indy mac',
			'as receiver for indymac',
			'onewest bank',
			'cit bank',
		],
	},
	{
		lineageId: 'fdic:downey->usbank:2008-11-21',
		predecessorSlug: 'firm:downey-savings-and-loan',
		predecessorName: 'DOWNEY SAVINGS AND LOAN ASSOCIATION, F.A.',
		predecessorFdicCert: '30968',
		successorSlug: 'firm:us-bank-national-association',
		successorName: 'U.S. Bank National Association',
		successorFdicCert: '6548',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2008-11-21',
		predecessorActive: 0,
		matchPatterns: ['downey savings', 'downey s&l', 'as receiver for downey'],
	},
	{
		lineageId: 'fdic:pff->usbank:2008-11-21',
		predecessorSlug: 'firm:pff-bank-and-trust',
		predecessorName: 'PFF BANK & TRUST',
		predecessorFdicCert: '28344',
		successorSlug: 'firm:us-bank-national-association',
		successorName: 'U.S. Bank National Association',
		successorFdicCert: '6548',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2008-11-21',
		predecessorActive: 0,
		matchPatterns: ['pff bank', 'as receiver for pff'],
	},
	{
		lineageId: 'fdic:franklin-tx->prosperity:2008-11-07',
		predecessorSlug: 'firm:franklin-bank-ssb',
		predecessorName: 'FRANKLIN BANK, S.S.B.',
		predecessorFdicCert: '26870',
		successorSlug: 'firm:prosperity-bank',
		successorName: 'Prosperity Bank',
		successorFdicCert: '16835',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2008-11-07',
		predecessorActive: 0,
		matchPatterns: [
			'franklin bank',
			'franklin bank, s.s.b',
			'as receiver for franklin bank',
			'prosperity bank, successor from fdic as receiver for franklin',
		],
	},
	{
		lineageId: 'fdic:guaranty-austin->pnc:2009-08-21',
		predecessorSlug: 'firm:guaranty-bank-austin',
		predecessorName: 'GUARANTY BANK',
		predecessorFdicCert: '32618',
		successorSlug: 'firm:pnc-bank-national-association',
		successorName: 'PNC Bank, N.A.',
		successorFdicCert: '6384',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2009-08-21',
		predecessorActive: 0,
		matchPatterns: [
			'guaranty bank',
			'as receiver for guaranty bank',
			'bbva compass',
			'compass bank',
			'bbva usa',
		],
	},
	{
		lineageId: 'fdic:svb->first-citizens:2023-03-10',
		predecessorSlug: 'firm:silicon-valley-bank',
		predecessorName: 'SILICON VALLEY BANK',
		predecessorFdicCert: '24735',
		successorSlug: 'firm:first-citizens-bank-and-trust-company',
		successorName: 'First-Citizens Bank & Trust Company',
		successorFdicCert: '11063',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2023-03-10',
		predecessorActive: 0,
		matchPatterns: [
			'silicon valley bank',
			'svb',
			'as receiver for silicon valley',
			'cert #24735',
		],
	},
	{
		lineageId: 'fdic:signature->flagstar:2023-03-12',
		predecessorSlug: 'firm:signature-bank',
		predecessorName: 'SIGNATURE BANK',
		predecessorFdicCert: '57053',
		successorSlug: 'firm:flagstar-bank-national-association',
		successorName: 'Flagstar Bank, N.A.',
		successorFdicCert: '32541',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2023-03-12',
		predecessorActive: 0,
		matchPatterns: [
			'signature bank',
			'as receiver for signature bank',
			'cert #57053',
			'flagstar bank',
		],
	},
	{
		lineageId: 'fdic:first-republic->jpm:2023-05-01',
		predecessorSlug: 'firm:first-republic-bank',
		predecessorName: 'FIRST REPUBLIC BANK',
		predecessorFdicCert: '59017',
		successorSlug: 'firm:jpmorgan-chase-bank-national-association',
		successorName: 'JPMorgan Chase Bank, National Association',
		successorFdicCert: '628',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2023-05-01',
		predecessorActive: 0,
		matchPatterns: [
			'first republic bank',
			'as receiver for first republic',
			'cert #59017',
		],
	},
	{
		lineageId: 'fdic:heartland-tri-state->dream-first:2023-07-28',
		predecessorSlug: 'firm:heartland-tri-state-bank',
		predecessorName: 'HEARTLAND TRI-STATE BANK',
		predecessorFdicCert: '25851',
		successorSlug: 'firm:dream-first-bank-national-association',
		successorName: 'Dream First Bank, N.A.',
		successorFdicCert: '26453',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2023-07-28',
		predecessorActive: 0,
		matchPatterns: [
			'heartland tri-state',
			'heartland tri state',
			'as receiver for heartland',
			'cert #25851',
			'dream first bank',
		],
	},
	{
		lineageId: 'fdic:republic-first->fulton:2024-04-26',
		predecessorSlug: 'firm:republic-first-bank',
		predecessorName: 'REPUBLIC FIRST BANK',
		predecessorFdicCert: '27332',
		successorSlug: 'firm:fulton-bank-national-association',
		successorName: 'Fulton Bank, N.A.',
		successorFdicCert: '7551',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2024-04-26',
		predecessorActive: 0,
		matchPatterns: [
			'republic first bank',
			'as receiver for republic first',
			'cert #27332',
			'fulton bank',
		],
	},
	{
		lineageId: 'fdic:fnb-lindsay->first-bank-trust:2024-10-18',
		predecessorSlug: 'firm:first-national-bank-of-lindsay',
		predecessorName: 'THE FIRST NATIONAL BANK OF LINDSAY',
		predecessorFdicCert: '4134',
		successorSlug: 'firm:first-bank-and-trust-co',
		successorName: 'First Bank & Trust Co.',
		successorFdicCert: '4239',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2024-10-18',
		predecessorActive: 0,
		matchPatterns: [
			'first national bank of lindsay',
			'fnb lindsay',
			'as receiver for the first national bank of lindsay',
			'cert #4134',
		],
	},
	{
		lineageId: 'fdic:santa-anna-nb->coleman:2025-06-27',
		predecessorSlug: 'firm:santa-anna-national-bank',
		predecessorName: 'THE SANTA ANNA NATIONAL BANK',
		predecessorFdicCert: '5520',
		successorSlug: 'firm:coleman-county-state-bank',
		successorName: 'Coleman County State Bank',
		successorFdicCert: '11522',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2025-06-27',
		predecessorActive: 0,
		matchPatterns: [
			'santa anna national bank',
			'as receiver for the santa anna',
			'cert #5520',
			'coleman county state bank',
		],
	},
	{
		lineageId: 'fdic:bank-of-union->bank7:2014-01-24',
		predecessorSlug: 'firm:bank-of-union',
		predecessorName: 'THE BANK OF UNION',
		predecessorFdicCert: '17967',
		successorSlug: 'firm:bank7',
		successorName: 'Bank7',
		successorFdicCert: '18771',
		intermediarySlug: 'government:federal-deposit-insurance-corporation-fdic',
		transferType: 'fdic_receivership',
		effectiveDate: '2014-01-24',
		predecessorActive: 0,
		matchPatterns: [
			'bank of union',
			'the bank of union',
			'as receiver for the bank of union',
			'as receiver for bank of union',
			'cert #17967',
		],
	},

	// --- 2. Major non-FDIC mergers / rebrands ---
	{
		lineageId: 'merger:countrywide->bofa:2008-07-01',
		predecessorSlug: 'firm:countrywide-home-loans',
		predecessorName: 'COUNTRYWIDE HOME LOANS, INC.',
		predecessorFdicCert: null,
		successorSlug: 'firm:bank-of-america-national-association',
		successorName: 'Bank of America, N.A.',
		successorFdicCert: '3510',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2008-07-01',
		predecessorActive: 0,
		matchPatterns: [
			'countrywide',
			'bac home loans',
			'countrywide bank',
			'f/k/a countrywide',
			's/b/m bac home loans',
		],
	},
	{
		lineageId: 'merger:wachovia->wells:2008-12-31',
		predecessorSlug: 'firm:wachovia-bank',
		predecessorName: 'WACHOVIA BANK, NATIONAL ASSOCIATION',
		predecessorFdicCert: '33869',
		successorSlug: 'firm:wells-fargo-bank-national-association',
		successorName: 'Wells Fargo Bank, N.A.',
		successorFdicCert: '3511',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2008-12-31',
		predecessorActive: 0,
		matchPatterns: [
			'wachovia',
			'world savings',
			'golden west',
			'f/k/a wachovia',
			's/b/m wachovia',
		],
	},
	{
		lineageId: 'merger:national-city->pnc:2008-10-24',
		predecessorSlug: 'firm:national-city-bank',
		predecessorName: 'NATIONAL CITY BANK',
		predecessorFdicCert: '6557',
		successorSlug: 'firm:pnc-bank-national-association',
		successorName: 'PNC Bank, N.A.',
		successorFdicCert: '6384',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2008-10-24',
		predecessorActive: 0,
		matchPatterns: [
			'national city bank',
			's/b/m national city',
			'f/k/a national city',
		],
	},
	{
		lineageId: 'merger:bbt-suntrust->truist:2019-12-07',
		predecessorSlug: 'firm:branch-banking-and-trust',
		predecessorName: 'BRANCH BANKING AND TRUST COMPANY',
		predecessorFdicCert: '9846',
		successorSlug: 'firm:truist-bank',
		successorName: 'Truist Bank',
		successorFdicCert: '9846',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2019-12-07',
		predecessorActive: 0,
		matchPatterns: [
			'bb&t',
			'branch banking and trust',
			'suntrust',
			'f/k/a branch banking',
			's/b/m suntrust',
			'truist bank, f/k/a',
		],
	},
	{
		lineageId: 'merger:bbva-usa->pnc:2021-10-12',
		predecessorSlug: 'firm:bbva-usa',
		predecessorName: 'BBVA USA',
		predecessorFdicCert: '19048',
		successorSlug: 'firm:pnc-bank-national-association',
		successorName: 'PNC Bank, N.A.',
		successorFdicCert: '6384',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2021-10-12',
		predecessorActive: 0,
		matchPatterns: [
			'bbva usa',
			'bbva compass',
			'compass bank',
			'f/k/a compass bank',
			's/b/m to bbva',
		],
	},
	{
		lineageId: 'merger:iberiabank->first-horizon:2020-07-02',
		predecessorSlug: 'firm:iberiabank',
		predecessorName: 'IBERIABANK',
		predecessorFdicCert: '28178',
		successorSlug: 'firm:first-horizon-bank',
		successorName: 'First Horizon Bank',
		successorFdicCert: '4977',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2020-07-02',
		predecessorActive: 0,
		matchPatterns: [
			'iberiabank',
			'iberia bank',
			's/b/m iberiabank',
			'f/k/a iberiabank',
		],
	},
	{
		lineageId: 'merger:comerica->fifth-third:2026-02-01',
		predecessorSlug: 'firm:comerica-bank',
		predecessorName: 'COMERICA BANK',
		predecessorFdicCert: '983',
		successorSlug: 'firm:fifth-third-bank-national-association',
		successorName: 'Fifth Third Bank, National Association',
		successorFdicCert: '6672',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-02-01',
		predecessorActive: 0,
		matchPatterns: ['comerica', 's/b/m comerica', 'f/k/a comerica'],
	},
	{
		lineageId: 'merger:cadence->huntington:2026-02-01',
		predecessorSlug: 'firm:cadence-bank',
		predecessorName: 'CADENCE BANK',
		predecessorFdicCert: '11813',
		successorSlug: 'firm:huntington-national-bank',
		successorName: 'The Huntington National Bank',
		successorFdicCert: '6560',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-02-01',
		predecessorActive: 0,
		matchPatterns: ['cadence bank', 's/b/m cadence', 'f/k/a cadence'],
	},
	{
		lineageId: 'merger:synovus->pinnacle:2026-01-02',
		predecessorSlug: 'firm:synovus-bank',
		predecessorName: 'SYNOVUS BANK',
		predecessorFdicCert: '873',
		successorSlug: 'firm:pinnacle-bank',
		successorName: 'Pinnacle Bank',
		successorFdicCert: '35583',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-01-02',
		predecessorActive: 0,
		matchPatterns: ['synovus', 's/b/m synovus', 'f/k/a synovus'],
	},
	{
		lineageId: 'merger:webster->santander:2026-08-20',
		predecessorSlug: 'firm:webster-bank',
		predecessorName: 'WEBSTER BANK, NATIONAL ASSOCIATION',
		predecessorFdicCert: '18221',
		successorSlug: 'firm:santander-bank-national-association',
		successorName: 'Santander Bank, N.A.',
		successorFdicCert: '28021',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-08-20',
		predecessorActive: 0,
		matchPatterns: ['webster bank', 's/b/m webster', 'f/k/a webster'],
	},
	{
		lineageId: 'merger:stellar->prosperity:2026-07-01',
		predecessorSlug: 'firm:stellar-bank',
		predecessorName: 'STELLAR BANK',
		predecessorFdicCert: '59036',
		successorSlug: 'firm:prosperity-bank',
		successorName: 'Prosperity Bank',
		successorFdicCert: '16835',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-07-01',
		predecessorActive: 0,
		matchPatterns: ['stellar bank', 's/b/m stellar', 'f/k/a stellar'],
	},
	{
		lineageId: 'merger:american-bank-cc->prosperity:2026-01-01',
		predecessorSlug: 'firm:american-bank-national-association-corpus-christi',
		predecessorName: 'AMERICAN BANK, NATIONAL ASSOCIATION',
		predecessorFdicCert: '17059',
		successorSlug: 'firm:prosperity-bank',
		successorName: 'Prosperity Bank',
		successorFdicCert: '16835',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-01-01',
		predecessorActive: 0,
		matchPatterns: [
			'american bank, n.a.',
			'american bank national association',
			'american bank, corpus',
			's/b/m american bank',
		],
	},
	{
		lineageId: 'merger:vista->nbh:2026-01-07',
		predecessorSlug: 'firm:vista-bank',
		predecessorName: 'VISTA BANK',
		predecessorFdicCert: '16882',
		successorSlug: 'firm:nbh-bank',
		successorName: 'NBH Bank',
		successorFdicCert: '59052',
		intermediarySlug: null,
		transferType: 'merger',
		effectiveDate: '2026-01-07',
		predecessorActive: 0,
		matchPatterns: ['vista bank', 's/b/m vista', 'f/k/a vista bank'],
	},
];

const UPSERT_SQL = `
INSERT INTO bank_lineage (
  lineage_id, predecessor_slug, predecessor_name, predecessor_fdic_cert,
  successor_slug, successor_name, successor_fdic_cert, intermediary_slug,
  transfer_type, effective_date, predecessor_active, match_patterns_json
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(lineage_id) DO UPDATE SET
  predecessor_slug = excluded.predecessor_slug,
  predecessor_name = excluded.predecessor_name,
  predecessor_fdic_cert = excluded.predecessor_fdic_cert,
  successor_slug = excluded.successor_slug,
  successor_name = excluded.successor_name,
  successor_fdic_cert = excluded.successor_fdic_cert,
  intermediary_slug = excluded.intermediary_slug,
  transfer_type = excluded.transfer_type,
  effective_date = excluded.effective_date,
  predecessor_active = excluded.predecessor_active,
  match_patterns_json = excluded.match_patterns_json
`;

export function seedBankLineage(db: DatabaseSync): number {
	const stmt = db.prepare(UPSERT_SQL);
	let n = 0;
	for (const row of BANK_LINEAGE_SEED) {
		stmt.run(
			row.lineageId,
			row.predecessorSlug,
			row.predecessorName,
			row.predecessorFdicCert,
			row.successorSlug,
			row.successorName,
			row.successorFdicCert,
			row.intermediarySlug,
			row.transferType,
			row.effectiveDate,
			row.predecessorActive,
			JSON.stringify(row.matchPatterns),
		);
		n += 1;
	}
	return n;
}

type DbLineageRow = {
	lineage_id: string;
	predecessor_slug: string;
	predecessor_name: string;
	predecessor_fdic_cert: string | null;
	successor_slug: string;
	successor_name: string;
	successor_fdic_cert: string | null;
	intermediary_slug: string | null;
	transfer_type: string;
	effective_date: string;
	predecessor_active: number;
	match_patterns_json: string;
};

function rowFromDb(r: DbLineageRow): BankLineageRow {
	let patterns: string[] = [];
	try {
		const parsed = JSON.parse(r.match_patterns_json || '[]');
		if (Array.isArray(parsed)) patterns = parsed.map((p) => String(p));
	} catch {
		patterns = [];
	}
	return {
		lineageId: r.lineage_id,
		predecessorSlug: r.predecessor_slug,
		predecessorName: r.predecessor_name,
		predecessorFdicCert: r.predecessor_fdic_cert,
		successorSlug: r.successor_slug,
		successorName: r.successor_name,
		successorFdicCert: r.successor_fdic_cert,
		intermediarySlug: r.intermediary_slug,
		transferType: r.transfer_type as BankLineageTransferType,
		effectiveDate: r.effective_date,
		predecessorActive: r.predecessor_active ? 1 : 0,
		matchPatterns: patterns,
	};
}

let _cache: BankLineageRow[] | null = null;
let _cacheDbPath: string | null = null;

/** Invalidate in-process cache after seed or external CSV import. */
export function clearBankLineageCache(): void {
	_cache = null;
	_cacheDbPath = null;
}

export function listBankLineage(db: DatabaseSync, dbPathHint?: string): BankLineageRow[] {
	const hint = dbPathHint || '';
	if (_cache && _cacheDbPath === hint && hint) return _cache;
	const rows = db
		.prepare(
			`SELECT lineage_id, predecessor_slug, predecessor_name, predecessor_fdic_cert,
              successor_slug, successor_name, successor_fdic_cert, intermediary_slug,
              transfer_type, effective_date, predecessor_active, match_patterns_json
       FROM bank_lineage`,
		)
		.all() as DbLineageRow[];
	const mapped = rows.map(rowFromDb);
	if (hint) {
		_cache = mapped;
		_cacheDbPath = hint;
	}
	return mapped;
}

export function getBankLineageByPredecessorSlug(
	db: DatabaseSync,
	slug: string,
): BankLineageRow | null {
	const row = db
		.prepare(
			`SELECT lineage_id, predecessor_slug, predecessor_name, predecessor_fdic_cert,
              successor_slug, successor_name, successor_fdic_cert, intermediary_slug,
              transfer_type, effective_date, predecessor_active, match_patterns_json
       FROM bank_lineage WHERE predecessor_slug = ? LIMIT 1`,
		)
		.get(slug) as DbLineageRow | undefined;
	return row ? rowFromDb(row) : null;
}

export type BankLineageMatch = {
	row: BankLineageRow;
	matchedPattern: string;
	predecessorHit: boolean;
	successorHit: boolean;
};

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Match deed party text against bank_lineage patterns.
 * Prefers longest pattern hit; FDIC receiverships win ties when FDIC/RCVR present.
 */
export function matchBankLineageInText(
	blob: string,
	rows: BankLineageRow[],
): BankLineageMatch | null {
	const lower = blob.toLowerCase();
	let best: BankLineageMatch | null = null;
	let bestScore = -1;

	const hasFdicSignal =
		/\b(?:federal\s+deposit\s+insurance\s+corporation|f\.?d\.?i\.?c\.?|as\s+receiver|rcvr)\b/i.test(
			blob,
		);

	for (const row of rows) {
		let matchedPattern = '';
		let predecessorHit = false;
		for (const pat of row.matchPatterns) {
			const p = String(pat || '').toLowerCase().trim();
			if (!p) continue;
			if (lower.includes(p)) {
				predecessorHit = true;
				if (p.length > matchedPattern.length) matchedPattern = p;
			}
		}
		// Also match predecessor display name stem
		const predStem = row.predecessorName
			.toLowerCase()
			.replace(/,?\s*(f\.?a\.?|f\.?s\.?b\.?|n\.?a\.?|s\.?s\.?b\.?).*$/i, '')
			.trim();
		if (predStem.length >= 6 && lower.includes(predStem)) {
			predecessorHit = true;
			if (predStem.length > matchedPattern.length) matchedPattern = predStem;
		}

		if (!predecessorHit) continue;

		const succStem = row.successorName
			.toLowerCase()
			.replace(/,?\s*(national\s+association|n\.?a\.?).*$/i, '')
			.trim();
		const successorHit =
			succStem.length >= 4 &&
			(lower.includes(succStem) ||
				new RegExp(`\\b${escapeRe(succStem.split(/\s+/)[0] || '')}\\b`, 'i').test(blob));

		let score = matchedPattern.length;
		if (row.transferType === 'fdic_receivership' && hasFdicSignal) score += 50;
		if (successorHit) score += 20;
		if (row.predecessorActive === 0) score += 5;

		if (score > bestScore) {
			bestScore = score;
			best = { row, matchedPattern, predecessorHit, successorHit };
		}
	}

	return best;
}

/** True when predecessor_active=0 — refuse endDate / status bumps from deeds. */
export function isPredecessorTimelineLocked(
	db: DatabaseSync,
	predecessorSlug: string,
): boolean {
	const row = db
		.prepare(
			`SELECT predecessor_active FROM bank_lineage WHERE predecessor_slug = ? LIMIT 1`,
		)
		.get(predecessorSlug) as { predecessor_active?: number } | undefined;
	if (!row) return false;
	return Number(row.predecessor_active) === 0;
}

/** Locked end year from effective_date (YYYY) for assertPredecessorEndDateNotExtended. */
export function lockedEndDateForPredecessor(
	db: DatabaseSync,
	predecessorSlug: string,
): string | null {
	const row = db
		.prepare(
			`SELECT effective_date, predecessor_active FROM bank_lineage WHERE predecessor_slug = ? LIMIT 1`,
		)
		.get(predecessorSlug) as
		| { effective_date?: string; predecessor_active?: number }
		| undefined;
	if (!row || Number(row.predecessor_active) !== 0) return null;
	const d = String(row.effective_date || '');
	return d.slice(0, 4) || null;
}
