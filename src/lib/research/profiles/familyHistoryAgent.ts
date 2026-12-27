/**
 * Multi-step family-history intelligence for CAD co-owner / household profiles.
 *
 * Three phases (do not collapse into one prompt):
 *  1. Seed & Clean — deterministic SQLite + tax-roll split
 *  2. Targeted multi-query search — 5-bucket plan + SearXNG + tool-call loop
 *  3. Structured extraction — strict JSON with fenced LEAD_ONLY kinship
 *
 * Writes evidence + quarantined leads into profiles_staging.sqlite (promote_queue).
 * Never mints SPOUSE / PARENT_OF / SIBLING_OF into the live graph from this path.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
	assistantMessageText,
	DEFAULT_RESEARCH_MODEL,
	normalizeToolCallArguments,
	ollamaChat,
	type OllamaChatMessage,
} from '@/lib/research/ollama';
import {
	finishStagingJob,
	logFetchAttempt,
	putStagingBlob,
	enqueuePromote,
	startStagingJob,
	updateStagingJob,
} from '@/lib/research/profiles/stagingDb';
import { getProfileDetail } from '@/lib/research/profiles/store';
import { getProfilesDir } from '@/lib/research/profiles/paths';
import { runResearchTool } from '@/lib/research/tools';
import { searchWeb, type WebSearchHit } from '@/lib/research/webSearch';

const SNIPPET_CAP = 380;
const MAX_TOOL_ITERATIONS = 4;
/** Denser page text for extract (was 6k; hydrate was starving on thin SearX snippets). */
const PAGE_TEXT_CAP = 12_000;
/** Parallel page scrape even when searxOnly (Blewish-style; skips Ollama tool loop). */
const SEARX_ONLY_PAGE_FETCHES = Math.max(
	0,
	Math.min(8, Number(process.env.FAMILY_HISTORY_PAGE_FETCHES || 5)),
);

export const FAMILY_HISTORY_OUTPUT_SCHEMA = {
	type: 'object',
	properties: {
		subject: {
			type: 'object',
			properties: {
				canonical_name: { type: 'string' },
				middle_name_found: { type: ['string', 'null'] },
				emails: { type: 'array', items: { type: 'string' } },
				phones: { type: 'array', items: { type: 'string' } },
				firms_and_roles: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							firm: { type: 'string' },
							role: { type: 'string' },
							address: { type: 'string' },
							source_url: { type: 'string' },
						},
						required: ['firm', 'role', 'source_url'],
					},
				},
			},
			required: ['canonical_name', 'emails', 'phones', 'firms_and_roles'],
		},
		verified_edges: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					from: { type: 'string' },
					to: { type: 'string' },
					edge_type: {
						type: 'string',
						enum: ['CO_OWNER_WITH', 'OWNER_OPERATOR', 'MENTIONED_IN'],
					},
					confidence: { type: 'string', enum: ['CONFIRMED', 'OBSERVED'] },
					evidence_snippet: { type: 'string' },
					source_url: { type: 'string' },
				},
				required: ['from', 'to', 'edge_type', 'confidence', 'evidence_snippet', 'source_url'],
			},
		},
		quarantined_family_leads: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					name: { type: 'string' },
					possible_role: {
						type: 'string',
						enum: ['elder_relative', 'sibling', 'associate', 'unknown'],
					},
					city_state: { type: ['string', 'null'] },
					status: { type: 'string', enum: ['LEAD_ONLY'] },
					requires_verification: {
						type: 'string',
						enum: ['obituary', 'probate', 'deed', 'marriage_record'],
					},
					source_url: { type: 'string' },
					evidence_snippet: { type: 'string' },
				},
				required: ['name', 'possible_role', 'status', 'requires_verification', 'source_url'],
			},
		},
	},
	required: ['subject', 'verified_edges', 'quarantined_family_leads'],
} as const;

const RESEARCH_TOOLS = [
	{
		type: 'function' as const,
		function: {
			name: 'searxng_search',
			description: 'Search public web records via local SearXNG.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Exact targeted query' },
					category: { type: 'string', enum: ['general', 'news'] },
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'fetch_page_text',
			description:
				'Fetch and strip HTML to plain text for a promising URL (obituary, SEC filing, bar profile). Cap ~6k chars; nav/footer stripped.',
			parameters: {
				type: 'object',
				properties: { url: { type: 'string' } },
				required: ['url'],
			},
		},
	},
];

const SYSTEM_PROMPT = `You are a genealogical and public-records intelligence agent for a local graph DB.
Follow a GATED 5-STAGE pipeline (zero-merge first):

STAGE 1 — IDENTITY LOCK: Lock the subject with ≥2 independent anchors (full legal name parts + birth/death band + street/parcel/county). Quarantine tax-roll truncations (SMITH JOHN &) and SEO fragments into aliases — not primary Names. Geographic fence (county/state) blocks cross-region same-name merges without a migration bridge.

STAGE 2 — DEEDS / TAX / PROBATE (primary proof): Parcel ID → County Clerk grantor/grantee by exact legal name + instrument date. Tenancy phrasing ("husband and wife", tenants by the entirety, JTROS) may support SPOUSE only after primary doc. Affidavit of Heirship / quitclaim / Lady Bird / TOD / Trustee's Deed and probate Petition/Will/Distribution name surviving spouse and heirs. Rural/energy: BLM GLO + OCC/RRC/MineralHolders — do not attach unrelated operator wells from surname tokens.

STAGE 3 — PUBLIC / REGULATORY CROSS-WALK: SOS officers, licensing boards, divorce/maiden names; FINRA/SEC/FAA/USPTO when professional. Aggregator (411/BeenVerified/FastPeopleSearch) → quarantined_family_leads LEAD_ONLY only (maiden, age band, prior city, co-located relatives). RequireBeforeEdge: never promote to SPOUSE/PARENT/SIBLING without deed/obit/probate/vital.

STAGE 4 — ASCENT (only after parents locked): 1950→1850 census walk (county + ages + birthplaces); vital/SSDI/SS-5/marriage/draft; pre-1850 wills/dower/tax/church — never invent household members.

STAGE 5 — DESCEND TO LIVING: Obituary / funeral invitation / funeral program "survived by" / "preceded in death" chains — capture the FULL named family list (spouse, children, siblings, parents, in-laws, grandchildren, kin-labeled pallbearers), not only the seed name. Those co-names are identity clues. Bridge daughters' married surnames then re-query deeds/address under the married name.

Search buckets (run ALL before synthesizing):
1. Household & Co-Residence: "<Person A>" "<Person B>" "<Street Address>" OR "<City>"
2. Professional / Licensing: "<Person>" "<City>" ("Bar" OR "CPA" OR "LLC" OR "Consulting" OR "MD")
3. Corporate / SEC Filings: "<Address>" OR "<Last Name>" ("SEC" OR "10-K" OR "13D" OR "proxy" OR "notice" OR "SOS")
4. Obituaries, funeral invites & Probate: "<Last Name>" "<City>" ("obituary" OR "funeral invitation" OR "funeral program" OR "survived by" OR "preceded in death" OR "probate" OR "heirship")
5. Aggregator Relative Leads: "<First Last>" "<City>" ("relatives" OR "associated with")

STRICT GRAPH HYGIENE RULES:
- Never infer SPOUSE, PARENT_OF, or SIBLING_OF from a CAD tax roll or white pages alone; use CO_OWNER_WITH / CO_LOCATED_SAME_SURNAME.
- Place aggregator-only relative matches into quarantined_family_leads with status "LEAD_ONLY", never verified_family / verified_edges kinship.
- verified_edges may ONLY use edge_type CO_OWNER_WITH | OWNER_OPERATOR | MENTIONED_IN.
- Every extracted claim MUST include the exact source URL and quote snippet.
- Do not invent middle names, emails, phones, or firm roles without a cited snippet.
- When you spot a licensing board, SOS filing, or SEC mention in a snippet, call searxng_search or fetch_page_text to dig deeper before the final synthesis.`;

export type FamilyHistorySeed = {
	subjectSlug: string;
	subjectName: string;
	subjectId: string;
	coOwners: Array<{ slug: string; name: string; id: string }>;
	address: string | null;
	city: string | null;
	state: string | null;
	postalCode: string | null;
	cadAccount: string | null;
	cadOwnerRaw: string | null;
	splitNames: string[];
	dcadUrl: string | null;
};

export type FamilyHistoryBucketHit = {
	bucket: string;
	query: string;
	hits: Array<{ title: string; url: string; snippet: string }>;
};

export type FamilyHistoryResult = {
	ok: boolean;
	error?: string;
	seed: FamilyHistorySeed | null;
	model: string;
	jobId: string | null;
	bucketHits: FamilyHistoryBucketHit[];
	toolTrace: Array<{ tool: string; args: Record<string, unknown>; ok: boolean }>;
	extraction: FamilyHistoryExtraction | null;
	rawExtractionText?: string;
	promoteIds: string[];
	durationMs: number;
};

export type FamilyHistoryExtraction = {
	subject: {
		canonical_name: string;
		middle_name_found: string | null;
		emails: string[];
		phones: string[];
		firms_and_roles: Array<{
			firm: string;
			role: string;
			address?: string;
			source_url: string;
		}>;
	};
	verified_edges: Array<{
		from: string;
		to: string;
		edge_type: 'CO_OWNER_WITH' | 'OWNER_OPERATOR' | 'MENTIONED_IN';
		confidence: 'CONFIRMED' | 'OBSERVED';
		evidence_snippet: string;
		source_url: string;
	}>;
	quarantined_family_leads: Array<{
		name: string;
		possible_role: 'elder_relative' | 'sibling' | 'associate' | 'unknown';
		city_state: string | null;
		status: 'LEAD_ONLY';
		requires_verification: 'obituary' | 'probate' | 'deed' | 'marriage_record';
		source_url: string;
		evidence_snippet?: string;
	}>;
};

function compactSnippet(s: string, max = SNIPPET_CAP): string {
	const one = String(s || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (one.length <= max) return one;
	return `${one.slice(0, max - 1)}…`;
}

/** Strip tax-roll noise into person-ish display tokens (deterministic). */
export function splitTaxRollNames(raw: string | null | undefined): string[] {
	let s = String(raw || '')
		.replace(/\bET\s*\.?\s*UX\.?\b/gi, ' ')
		.replace(/\bET\s*\.?\s*VIR\.?\b/gi, ' ')
		.replace(/\bET\s*\.?\s*AL\.?\b/gi, ' ')
		.replace(/\bETAL\b/gi, ' ')
		.replace(/\bJT\b/gi, ' ')
		.replace(/\bTRS?\b/gi, ' ')
		.replace(/\bTRUSTEE\b/gi, ' ')
		.replace(/\(\s*&\s*\)/g, ' ')
		.replace(/\s*&\s*/g, ' & ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return [];
	const parts = s
		.split(/\s*&\s*/)
		.map((p) => p.replace(/[,]+/g, ' ').replace(/\s+/g, ' ').trim())
		.filter(Boolean);
	return [...new Set(parts)];
}

function pickResidence(detail: NonNullable<ReturnType<typeof getProfileDetail>>): {
	address: string | null;
	city: string | null;
	state: string | null;
	postalCode: string | null;
} {
	const locs = detail.locations || [];
	const prefer =
		locs.find((l) => l.role === 'residence') ||
		locs.find((l) => l.role === 'associated') ||
		locs[0] ||
		null;
	const meta = (detail.profile?.metadata || {}) as Record<string, unknown>;
	const raw = prefer?.raw || (typeof meta.cadAddress === 'string' ? meta.cadAddress : null);
	return {
		address: raw ? String(raw).replace(/\bDrive Drive\b/gi, 'Drive').trim() : null,
		city: prefer?.city || null,
		state: prefer?.state || null,
		postalCode:
			(typeof meta.postalCode === 'string' && meta.postalCode) ||
			(typeof meta.ownerMailingZip === 'string' && meta.ownerMailingZip) ||
			null,
	};
}

function pickCadAccount(detail: NonNullable<ReturnType<typeof getProfileDetail>>): {
	cadAccount: string | null;
	cadOwnerRaw: string | null;
	dcadUrl: string | null;
} {
	const meta = (detail.profile?.metadata || {}) as Record<string, unknown>;
	const ids = detail.identifiers || [];
	const acctId = ids.find((i) => String(i.scheme) === 'source_id' && /^dcad-acct:/i.test(String(i.value)));
	const cadAccount =
		(acctId ? String(acctId.value).replace(/^dcad-acct:/i, '') : null) ||
		(typeof meta.cadAccount === 'string' ? meta.cadAccount : null) ||
		(typeof meta.cadAccountId === 'string' ? meta.cadAccountId : null);
	const urlId = ids.find((i) => String(i.scheme) === 'url' && /dallascad\.org/i.test(String(i.value)));
	// Prefer account-level roll (cad_owner_line / raw_roll_string) over panel line-2 fragments
	const cadOwnerRaw =
		(typeof meta.cad_owner_line === 'string' && meta.cad_owner_line) ||
		(typeof meta.raw_roll_string === 'string' && meta.raw_roll_string) ||
		(typeof meta.cadOwnerRaw === 'string' && meta.cadOwnerRaw) ||
		(typeof meta.cadCombinedRaw === 'string' && meta.cadCombinedRaw) ||
		null;
	return {
		cadAccount: cadAccount ? String(cadAccount).trim() : null,
		cadOwnerRaw: cadOwnerRaw ? String(cadOwnerRaw).trim() : null,
		dcadUrl: urlId
			? String(urlId.value)
			: cadAccount
				? `https://esearch.dallascad.org/AcctDetailRes.aspx?ID=${cadAccount}`
				: null,
	};
}

/** Phase 1 — Seed & Clean (no LLM). */
export function seedFamilyHistoryTarget(slugOrId: string): FamilyHistorySeed | null {
	const detail = getProfileDetail(slugOrId);
	if (!detail?.profile?.id) return null;
	const p = detail.profile;
	const loc = pickResidence(detail);
	const cad = pickCadAccount(detail);
	const coOwners: FamilyHistorySeed['coOwners'] = [];
	for (const link of detail.links || []) {
		const role = String(link.roleLabel || '');
		if (!/CO_OWNER/i.test(role)) continue;
		const fromIsSelf =
			link.fromSlug === p.slug || String(link.fromProfileId || '') === String(p.id);
		const otherSlug = fromIsSelf ? link.toSlug : link.fromSlug;
		const otherName = fromIsSelf ? link.toName : link.fromName;
		const otherId = fromIsSelf ? link.toProfileId : link.fromProfileId;
		if (!otherSlug || otherSlug === p.slug) continue;
		if (coOwners.some((c) => c.slug === otherSlug)) continue;
		coOwners.push({
			slug: String(otherSlug),
			name: String(otherName || otherSlug),
			id: String(otherId || ''),
		});
	}
	const splitNames = [
		...new Set(
			[
				p.name,
				...splitTaxRollNames(cad.cadOwnerRaw),
				...coOwners.map((c) => c.name),
			].filter(Boolean) as string[],
		),
	];
	return {
		subjectSlug: p.slug,
		subjectName: p.name,
		subjectId: p.id,
		coOwners,
		address: loc.address,
		city: loc.city,
		state: loc.state,
		postalCode: loc.postalCode,
		cadAccount: cad.cadAccount,
		cadOwnerRaw: cad.cadOwnerRaw,
		splitNames,
		dcadUrl: cad.dcadUrl,
	};
}

function buildBucketQueries(seed: FamilyHistorySeed): Array<{ bucket: string; query: string }> {
	const a = seed.subjectName;
	const b = seed.coOwners[0]?.name || '';
	const street = seed.address || '';
	const city = seed.city || 'Dallas';
	const last =
		a
			.split(/\s+/)
			.filter(Boolean)
			.pop() || a;
	return [
		{
			bucket: 'household_coresidence',
			query: b
				? `"${a}" "${b}" "${street || city}"`
				: `"${a}" "${street || city}"`,
		},
		{
			bucket: 'professional_licensing',
			query: `"${a}" "${city}" (Bar OR CPA OR LLC OR Consulting OR MD OR attorney OR FINOP OR CCO)`,
		},
		{
			bucket: 'corporate_sec',
			query: street
				? `"${street}" OR "${last}" (SEC OR 10-K OR 13D OR proxy OR "Secretary of State" OR SOS OR notice)`
				: `"${last}" "${city}" (SEC OR 10-K OR SOS OR LLC)`,
		},
		{
			bucket: 'obituaries_probate',
			query: `"${last}" "${city}" (obituary OR "funeral invitation" OR "funeral program" OR "survived by" OR "preceded in death" OR probate OR heirship)`,
		},
		{
			bucket: 'funeral_invite_family',
			query: `"${a}" ("funeral invitation" OR "funeral invite" OR "funeral program" OR "order of service" OR "survived by" OR "preceded in death" OR pallbearer)`,
		},
		{
			bucket: 'aggregator_relatives',
			query: `"${a}" "${city}" (relatives OR "associated with" OR "related to")`,
		},
	];
}

async function runSearx(query: string, category?: string): Promise<WebSearchHit[]> {
	const res = await searchWeb({
		query,
		limit: 8,
		categories: category === 'news' ? 'news' : 'general',
		preferHosts: [
			'sec.gov',
			'txcourts.gov',
			'texasbar.com',
			'tsbpa.texas.gov',
			'sos.state.tx.us',
			'dallascad.org',
			'dallas.tx.publicsearch.us',
			'legacy.com',
			'dignitymemorial.com',
		],
	});
	return (res.hits || []).map((h) => ({
		...h,
		snippet: compactSnippet(h.snippet || ''),
	}));
}

async function runFetchPage(url: string): Promise<{ ok: boolean; text?: string; error?: string; url: string }> {
	const ran = await runResearchTool('fetch_url', { url, maxChars: PAGE_TEXT_CAP, maxPdfs: 1 });
	const result = ran.result as Record<string, unknown> | null;
	if (!ran.ok || !result) {
		return { ok: false, error: String((result as { error?: string })?.error || 'fetch failed'), url };
	}
	const text =
		String(result.text || result.excerpt || result.content || '')
			.replace(/\s+/g, ' ')
			.trim() ||
		JSON.stringify(result).slice(0, PAGE_TEXT_CAP);
	return { ok: true, text: compactSnippet(text, PAGE_TEXT_CAP), url: String(result.finalUrl || url) };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
	const raw = String(text || '').trim();
	if (!raw) return null;
	try {
		const v = JSON.parse(raw);
		return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
	} catch {
		const m = raw.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			const v = JSON.parse(m[0]);
			return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
		} catch {
			return null;
		}
	}
}

function fenceExtraction(raw: Record<string, unknown>, seed: FamilyHistorySeed): FamilyHistoryExtraction {
	const subjectIn = (raw.subject && typeof raw.subject === 'object' ? raw.subject : {}) as Record<
		string,
		unknown
	>;
	const allowedEdge = new Set(['CO_OWNER_WITH', 'OWNER_OPERATOR', 'MENTIONED_IN']);
	const bannedKinship = /SPOUSE|PARENT|SIBLING|CHILD|KIN|MARRIED|HUSBAND|WIFE/i;

	const coNames = new Set(seed.coOwners.map((c) => c.name.toLowerCase()));
	const dcad = seed.dcadUrl || 'https://esearch.dallascad.org/';
	const cadSnippet = `Dallas CAD co-owner on account ${seed.cadAccount || 'unknown'} at ${seed.address || 'situs'}; no kinship asserted from tax roll.`;

	const verified_edges = (Array.isArray(raw.verified_edges) ? raw.verified_edges : [])
		.map((e) => e as Record<string, unknown>)
		.filter((e) => allowedEdge.has(String(e.edge_type || '')) && !bannedKinship.test(String(e.edge_type || '')))
		.map((e) => {
			const from = String(e.from || seed.subjectName);
			const to = String(e.to || '');
			const edge_type = String(e.edge_type) as FamilyHistoryExtraction['verified_edges'][0]['edge_type'];
			const isCadPair =
				edge_type === 'CO_OWNER_WITH' &&
				((from === seed.subjectName && coNames.has(to.toLowerCase())) ||
					(to === seed.subjectName && coNames.has(from.toLowerCase())));
			const src = String(e.source_url || '');
			const badCadCite = isCadPair && (!src || /irs\.gov|wikipedia\.org|example\.com/i.test(src));
			return {
				from,
				to,
				edge_type,
				confidence: (isCadPair
					? 'OBSERVED'
					: String(e.confidence || 'OBSERVED') === 'CONFIRMED'
						? 'CONFIRMED'
						: 'OBSERVED') as 'CONFIRMED' | 'OBSERVED',
				evidence_snippet: compactSnippet(
					isCadPair ? cadSnippet : String(e.evidence_snippet || ''),
					500,
				),
				source_url: badCadCite || isCadPair ? dcad : src,
			};
		})
		.filter((e) => e.to && e.source_url);

	// Force CAD co-owner edge if seed has one and model omitted it
	for (const co of seed.coOwners) {
		const exists = verified_edges.some(
			(e) =>
				e.edge_type === 'CO_OWNER_WITH' &&
				((e.from === seed.subjectName && e.to === co.name) ||
					(e.from === co.name && e.to === seed.subjectName)),
		);
		if (!exists) {
			verified_edges.push({
				from: seed.subjectName,
				to: co.name,
				edge_type: 'CO_OWNER_WITH',
				confidence: 'OBSERVED',
				evidence_snippet: cadSnippet,
				source_url: dcad,
			});
		}
	}

	const quarantined_family_leads = (Array.isArray(raw.quarantined_family_leads)
		? raw.quarantined_family_leads
		: []
	)
		.map((l) => l as Record<string, unknown>)
		.map((l) => ({
			name: String(l.name || '').trim(),
			possible_role: (['elder_relative', 'sibling', 'associate', 'unknown'].includes(
				String(l.possible_role),
			)
				? String(l.possible_role)
				: 'unknown') as FamilyHistoryExtraction['quarantined_family_leads'][0]['possible_role'],
			city_state: l.city_state == null ? null : String(l.city_state),
			status: 'LEAD_ONLY' as const,
			requires_verification: (['obituary', 'probate', 'deed', 'marriage_record'].includes(
				String(l.requires_verification),
			)
				? String(l.requires_verification)
				: 'deed') as FamilyHistoryExtraction['quarantined_family_leads'][0]['requires_verification'],
			source_url: String(l.source_url || ''),
			evidence_snippet: compactSnippet(String(l.evidence_snippet || ''), 400),
		}))
		.filter((l) => l.name && l.source_url);

	return {
		subject: {
			canonical_name: String(subjectIn.canonical_name || seed.subjectName),
			middle_name_found:
				subjectIn.middle_name_found == null || subjectIn.middle_name_found === ''
					? null
					: String(subjectIn.middle_name_found),
			emails: Array.isArray(subjectIn.emails)
				? subjectIn.emails.map((x) => String(x)).filter(Boolean)
				: [],
			phones: Array.isArray(subjectIn.phones)
				? subjectIn.phones.map((x) => String(x)).filter(Boolean)
				: [],
			firms_and_roles: (Array.isArray(subjectIn.firms_and_roles) ? subjectIn.firms_and_roles : [])
				.map((f) => f as Record<string, unknown>)
				.map((f) => ({
					firm: String(f.firm || ''),
					role: String(f.role || ''),
					address: f.address != null ? String(f.address) : undefined,
					source_url: String(f.source_url || ''),
				}))
				.filter((f) => f.firm && f.source_url),
		},
		verified_edges,
		quarantined_family_leads,
	};
}

function evidenceDigest(bucketHits: FamilyHistoryBucketHit[], fetched: string[]): string {
	const lines: string[] = [];
	for (const b of bucketHits) {
		lines.push(`## Bucket: ${b.bucket}`);
		lines.push(`Query: ${b.query}`);
		for (const h of b.hits.slice(0, 5)) {
			lines.push(`- ${h.title}\n  URL: ${h.url}\n  Snippet: ${h.snippet}`);
		}
	}
	if (fetched.length) {
		lines.push('## Fetched pages');
		for (const f of fetched) lines.push(f);
	}
	return lines.join('\n').slice(0, 28_000);
}

function persistRunJson(seed: FamilyHistorySeed, payload: unknown): string | null {
	try {
		const dir = path.join(getProfilesDir(), 'family-history-runs');
		fs.mkdirSync(dir, { recursive: true });
		const safe = seed.subjectSlug.replace(/[^a-z0-9:_-]+/gi, '_');
		const file = path.join(dir, `${safe}__${Date.now()}.json`);
		fs.writeFileSync(file, JSON.stringify(payload, null, 2));
		return file;
	} catch {
		return null;
	}
}

export type RunFamilyHistoryOptions = {
	slug: string;
	model?: string;
	maxToolIterations?: number;
	/** Skip Ollama tool loop; only run deterministic seed + 5-bucket SearXNG + extract. */
	searxOnly?: boolean;
	persistStaging?: boolean;
	/** Live Hydrate terminal / Ollama strip — domains & bucket queries. */
	onProgress?: (info: { phase: string; detail: string }) => void;
};

/**
 * Full 3-phase family-history pipeline.
 */
export async function runFamilyHistoryResearch(
	options: RunFamilyHistoryOptions,
): Promise<FamilyHistoryResult> {
	const t0 = Date.now();
	const model = String(options.model || process.env.FAMILY_HISTORY_MODEL || DEFAULT_RESEARCH_MODEL).trim();
	const maxIter = Math.max(
		1,
		Math.min(8, options.maxToolIterations ?? MAX_TOOL_ITERATIONS),
	);
	const persistStaging = options.persistStaging !== false;

	const seed = seedFamilyHistoryTarget(options.slug);
	if (!seed) {
		return {
			ok: false,
			error: `profile not found: ${options.slug}`,
			seed: null,
			model,
			jobId: null,
			bucketHits: [],
			toolTrace: [],
			extraction: null,
			promoteIds: [],
			durationMs: Date.now() - t0,
		};
	}

	let jobId: string | null = null;
	if (persistStaging) {
		jobId = startStagingJob({
			kind: 'family_history',
			profileId: seed.subjectId,
			entitySlug: seed.subjectSlug,
			step: 'seed',
			metrics: { phase: 'seed', model },
		});
	}

	const bucketHits: FamilyHistoryBucketHit[] = [];
	const toolTrace: FamilyHistoryResult['toolTrace'] = [];
	const fetchedPages: string[] = [];

	const report = (phase: string, detail: string) => {
		try {
			options.onProgress?.({ phase, detail });
		} catch {
			/* ignore */
		}
	};
	const hostOf = (url: string) => {
		try {
			return new URL(url).hostname.replace(/^www\./i, '');
		} catch {
			return '';
		}
	};

	try {
		// ── Phase 2a: deterministic 5-bucket SearXNG (parallel) ──────────────
		if (jobId) updateStagingJob(jobId, { step: 'bucket_search', metrics: { phase: 'buckets' } });
		const planned = buildBucketQueries(seed);
		report('buckets', `Family SearX · ${planned.length} buckets`);
		const bucketSettled = await Promise.allSettled(
			planned.map(async (q) => {
				report(
					'bucket',
					`${q.bucket}: ${q.query.length > 60 ? `${q.query.slice(0, 58)}…` : q.query}`,
				);
				const hits = await runSearx(q.query);
				return { q, hits };
			}),
		);
		for (const s of bucketSettled) {
			if (s.status !== 'fulfilled') continue;
			const { q, hits } = s.value;
			bucketHits.push({
				bucket: q.bucket,
				query: q.query,
				hits: hits.slice(0, 6).map((h) => ({
					title: h.title,
					url: h.url,
					snippet: compactSnippet(h.snippet || ''),
				})),
			});
			const hosts = [
				...new Set(hits.slice(0, 6).map((h) => hostOf(h.url)).filter(Boolean)),
			].slice(0, 6);
			report(
				'bucket_hits',
				hosts.length
					? `${q.bucket} · ${hits.length} hits · ${hosts.join(', ')}`
					: `${q.bucket} · ${hits.length} hits`,
			);
			toolTrace.push({ tool: 'searxng_search', args: { query: q.query, bucket: q.bucket }, ok: true });
			if (jobId) {
				logFetchAttempt({
					jobId,
					profileId: seed.subjectId,
					provider: 'searxng',
					url: `searxng:?q=${encodeURIComponent(q.query)}`,
					ok: hits.length > 0,
					httpStatus: 200,
					durationMs: null,
				});
			}
		}

		// ── Phase 2a′: parallel top-URL scrape when searxOnly ────────────────
		// Blewish pattern: denser page text without the slow Ollama tool loop.
		// Skip when full tool loop is on — that path fetches via fetch_page_text.
		if (options.searxOnly !== false && SEARX_ONLY_PAGE_FETCHES > 0) {
			const seenFetch = new Set<string>();
			const topUrls: string[] = [];
			for (const b of bucketHits) {
				for (const h of b.hits) {
					const u = String(h.url || '').trim();
					if (!u || seenFetch.has(u)) continue;
					seenFetch.add(u);
					topUrls.push(u);
					if (topUrls.length >= SEARX_ONLY_PAGE_FETCHES) break;
				}
				if (topUrls.length >= SEARX_ONLY_PAGE_FETCHES) break;
			}
			if (topUrls.length) {
				if (jobId) updateStagingJob(jobId, { step: 'page_fetch', metrics: { phase: 'pages' } });
				{
					const hosts = [...new Set(topUrls.map((u) => hostOf(u)).filter(Boolean))].slice(0, 10);
					report(
						'pages',
						`Family fetch ${topUrls.length} · ${hosts.join(', ') || 'urls'}`,
					);
				}
				const pageSettled = await Promise.allSettled(
					topUrls.map((u) => {
						report('page', `Family page → ${hostOf(u) || u.slice(0, 48)}`);
						return runFetchPage(u);
					}),
				);
				for (let i = 0; i < pageSettled.length; i++) {
					const s = pageSettled[i];
					const url = topUrls[i];
					if (s.status !== 'fulfilled' || !s.value.ok || !s.value.text) {
						toolTrace.push({
							tool: 'fetch_page_text',
							args: { url },
							ok: false,
						});
						continue;
					}
					const text = s.value.text;
					fetchedPages.push(`URL: ${s.value.url || url}\n${text.slice(0, PAGE_TEXT_CAP)}`);
					toolTrace.push({ tool: 'fetch_page_text', args: { url }, ok: true });
					if (jobId) {
						logFetchAttempt({
							jobId,
							profileId: seed.subjectId,
							provider: 'fetch_url',
							url,
							ok: true,
							httpStatus: 200,
							durationMs: null,
						});
					}
				}
			}
		}

		// ── Phase 2b: Ollama tool-calling follow-ups ─────────────────────────
		if (!options.searxOnly) {
			if (jobId) updateStagingJob(jobId, { step: 'tool_loop', metrics: { phase: 'tools' } });
			const seedBlock = [
				`Subject: ${seed.subjectName} (${seed.subjectSlug})`,
				seed.coOwners.length
					? `Co-owners (CAD CO_OWNER_WITH only): ${seed.coOwners.map((c) => `${c.name} [${c.slug}]`).join('; ')}`
					: 'Co-owners: none on graph',
				`Address: ${seed.address || 'unknown'}`,
				`City/State/ZIP: ${[seed.city, seed.state, seed.postalCode].filter(Boolean).join(' ') || 'unknown'}`,
				`CAD account: ${seed.cadAccount || 'unknown'}`,
				`CAD roll: ${seed.cadOwnerRaw || 'unknown'}`,
				`Split tax-roll names: ${seed.splitNames.join(' | ')}`,
				`DCAD: ${seed.dcadUrl || 'n/a'}`,
			].join('\n');

			const messages: OllamaChatMessage[] = [
				{ role: 'system', content: SYSTEM_PROMPT },
				{
					role: 'user',
					content: `${seedBlock}\n\nBucket search results already collected:\n${evidenceDigest(bucketHits, [])}\n\nUse searxng_search and fetch_page_text to dig into the most promising licensing, SOS, SEC, obituary, or aggregator leads. Cover gaps in the 5 buckets. Do not assert kinship.`,
				},
			];

			for (let i = 0; i < maxIter; i++) {
				const { message } = await ollamaChat({
					model,
					messages,
					tools: RESEARCH_TOOLS,
					think: false,
					optionMode: 'tool',
					ollamaOptions: { temperature: 0.1 },
					activityLabel: `family-history tool ${i + 1}/${maxIter}`,
				});
				messages.push(message);
				const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
				if (!calls.length) break;

				for (const call of calls) {
					const toolName = String(call?.function?.name || '').trim();
					const args = normalizeToolCallArguments(call?.function?.arguments);
					let result: unknown = { ok: false, error: `unknown tool ${toolName}` };
					let ok = false;
					if (toolName === 'searxng_search') {
						const query = String(args.query || '').trim();
						const category = String(args.category || 'general');
						const hits = query ? await runSearx(query, category) : [];
						result = {
							ok: true,
							query,
							hits: hits.slice(0, 6).map((h) => ({
								title: h.title,
								url: h.url,
								snippet: compactSnippet(h.snippet || ''),
							})),
						};
						ok = true;
						bucketHits.push({
							bucket: 'tool_followup',
							query,
							hits: (result as { hits: FamilyHistoryBucketHit['hits'] }).hits,
						});
					} else if (toolName === 'fetch_page_text') {
						const url = String(args.url || '').trim();
						const fetched = url
							? await runFetchPage(url)
							: { ok: false, error: 'url required', url: '' };
						result = fetched;
						ok = Boolean(fetched.ok);
						if (fetched.ok && fetched.text) {
							fetchedPages.push(`URL: ${fetched.url}\n${fetched.text.slice(0, 2500)}`);
						}
						if (jobId) {
							logFetchAttempt({
								jobId,
								profileId: seed.subjectId,
								provider: 'fetch_page_text',
								url: url || null,
								ok,
								httpStatus: ok ? 200 : null,
								error: fetched.ok ? null : fetched.error,
								durationMs: null,
							});
						}
					}
					toolTrace.push({ tool: toolName, args, ok });
					messages.push({
						role: 'tool',
						tool_name: toolName,
						content: JSON.stringify(result).slice(0, 8_000),
					});
				}
			}
		}

		// ── Phase 3: strict JSON extraction (no tools) ───────────────────────
		if (jobId) updateStagingJob(jobId, { step: 'extract', metrics: { phase: 'extract' } });
		const digest = evidenceDigest(bucketHits, fetchedPages);
		const extractUser = `Seed:\n${JSON.stringify(
			{
				subject: seed.subjectName,
				coOwners: seed.coOwners.map((c) => c.name),
				address: seed.address,
				cadAccount: seed.cadAccount,
			},
			null,
			2,
		)}\n\nEvidence:\n${digest}\n\nReturn ONLY JSON matching the schema. Put aggregator relatives in quarantined_family_leads with status LEAD_ONLY. verified_edges must not include SPOUSE/PARENT/SIBLING.`;

		const { message: extractMsg } = await ollamaChat({
			model,
			messages: [
				{ role: 'system', content: SYSTEM_PROMPT },
				{ role: 'user', content: extractUser },
			],
			format: FAMILY_HISTORY_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
			think: false,
			optionMode: 'extract',
			ollamaOptions: { temperature: 0.1 },
			activityLabel: 'family-history extract',
		});

		const rawText = assistantMessageText(extractMsg);
		const parsed = parseJsonObject(rawText) || {};
		const extraction = fenceExtraction(parsed, seed);

		const promoteIds: string[] = [];
		if (persistStaging && jobId) {
			putStagingBlob({
				jobId,
				profileId: seed.subjectId,
				kind: 'family_history_extraction',
				contentType: 'application/json',
				body: Buffer.from(JSON.stringify({ seed, bucketHits, toolTrace, extraction }), 'utf8'),
				meta: { model, phase: 'extract' },
			});
			for (const lead of extraction.quarantined_family_leads) {
				const id = enqueuePromote({
					jobId,
					profileId: seed.subjectId,
					entitySlug: seed.subjectSlug,
					payloadKind: 'family_lead_only',
					payload: {
						...lead,
						status: 'LEAD_ONLY',
						subjectSlug: seed.subjectSlug,
						subjectName: seed.subjectName,
						address: seed.address,
						cadAccount: seed.cadAccount,
						hygiene:
							'Do not promote to SPOUSE/PARENT_OF/SIBLING_OF without obituary|probate|deed|marriage_record.',
					},
				});
				if (id) promoteIds.push(id);
			}
			for (const edge of extraction.verified_edges) {
				const id = enqueuePromote({
					jobId,
					profileId: seed.subjectId,
					entitySlug: seed.subjectSlug,
					payloadKind: 'family_history_edge',
					payload: { ...edge, subjectSlug: seed.subjectSlug },
				});
				if (id) promoteIds.push(id);
			}
			finishStagingJob(jobId, {
				status: 'completed',
				step: 'done',
				metrics: {
					buckets: bucketHits.length,
					tools: toolTrace.length,
					leads: extraction.quarantined_family_leads.length,
					edges: extraction.verified_edges.length,
					promotes: promoteIds.length,
				},
			});
		}

		persistRunJson(seed, {
			seed,
			model,
			bucketHits,
			toolTrace,
			extraction,
			promoteIds,
			at: new Date().toISOString(),
		});

		return {
			ok: true,
			seed,
			model,
			jobId,
			bucketHits,
			toolTrace,
			extraction,
			rawExtractionText: rawText.slice(0, 4_000),
			promoteIds,
			durationMs: Date.now() - t0,
		};
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		if (jobId) {
			finishStagingJob(jobId, { status: 'failed', error: msg, step: 'error' });
		}
		return {
			ok: false,
			error: msg,
			seed,
			model,
			jobId,
			bucketHits,
			toolTrace,
			extraction: null,
			promoteIds: [],
			durationMs: Date.now() - t0,
		};
	}
}
