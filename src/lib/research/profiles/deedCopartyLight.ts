/**
 * Bounded per-profile deed co-party adjustments for Research & Fill:
 * - Parse Grantor/Grantee (etc.) from the firm's land_records + knowledge deed text
 * - Exact-match existing profiles (name / safe aliases)
 * - Create thin firm/person stubs for frequent unmatched parties (priority firms only)
 * - Link business_tie with deed-pair dedupe (same spirit as Frost/Bryan firm_deed work)
 */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { formatPersonNameFirstLast, normalizeText } from '@/lib/research/profiles/normalize';
import { getKnowledgeSqlitePath } from '@/lib/research/profiles/paths';
import {
	getProfile,
	upsertProfileLink,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';

const CORPUS = 'fill-all-deed-coparty';
const PARTY_LINE_RE =
	/^-\s*(Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\s*:\s*(.+)$/gim;
const INSTRUMENT_RE = /\b([A-Z]{1,5}\s+I-\d{4}-\d+|I-\d{4}-\d+)\b/g;

const GENERIC = new Set([
	'public',
	'usa',
	'u s a',
	'united states',
	'united states of america',
	'unknown',
	'none',
	'integrity',
	'state',
	'county',
	'city',
	'trust',
	'bank',
	'grantor',
	'grantee',
	'et al',
	'et ux',
	'et vir',
	'the public',
	'various',
	'self',
	'owner',
	'estate',
	'heirs',
]);

export type DeedCopartyLightReport = {
	deedsScanned: number;
	partiesFound: number;
	matched: number;
	created: number;
	linked: number;
	skipped: number;
};

/**
 * OKCR results-table party fields often end with "32 more…" / "3 more..." when
 * the index truncates the grantor/grantee list. Never treat that as a name.
 */
function stripOkcrMoreTruncation(raw: string): string {
	return String(raw || '')
		.replace(/\b\d+\s*more\s*[.…]*\s*/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function isOkcrMoreTruncationParty(raw: string): boolean {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return true;
	// Whole field is only "32 more…" / "3 more..."
	if (/^\d+\s*more\s*[.…]*$/i.test(s)) return true;
	// After stripping the truncation marker, nothing usable remains
	if (!stripOkcrMoreTruncation(s)) return true;
	// Leading "32 more… JEROME" — truncation ate the real list; leftover fragment is unsafe
	if (/^\d+\s*more\s*[.…]/i.test(s)) return true;
	return false;
}

function isSafeParty(norm: string): boolean {
	if (!norm || norm.length < 3) return false;
	if (GENERIC.has(norm)) return false;
	if (/\b\d+\s*more\b/i.test(norm)) return false;
	if (/^\d+$/.test(norm)) return false;
	// Fragment tokens from bad LAST,FIRST / title splits ("of university", "ozarks the", "systems inc")
	if (/^(of|the|and|for|inc|llc|lp|corp|co|systems|registration|electronic|mortgage)\b/i.test(norm)) {
		if (norm.split(' ').length <= 2) return false;
	}
	const toks = norm.split(' ').filter(Boolean);
	if (toks.length === 1 && toks[0]!.length < 5) return false;
	return true;
}

function isFirmish(name: string): boolean {
	return /\b(llc|l\.l\.c|inc|corp|company|bank|trust|association|partners|lp|ltd|holdings|realty|title|mortgage|credit union|national association)\b/i.test(
		name,
	);
}

/**
 * Known institutional legal names that contain commas — protect before LAST,FIRST splitting.
 * Example: "MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC." must not become
 * "MORTGAGE, ELECTRONIC REGISTRATION" + "SYSTEMS, INC".
 */
const PROTECTED_FIRM_NAMES: Array<{ re: RegExp; canonical: string }> = [
	{
		re: /\bmortgage\s*,?\s*electronic\s+registration(?:\s+systems)?(?:\s*,?\s*inc\.?)?/i,
		canonical: 'MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.',
	},
	{
		re: /\bmers\b/i,
		canonical: 'MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.',
	},
	{
		// Consumer DBA + short index / Manhattan predecessor forms → OCC national bank charter.
		re: /\b(?:(?:jp\s*morgan\s+|jpmorgan\s+)?chase\s+bank|chase\s+manhattan(?:\s+bank)?|chase\s+national(?:\s+bank)?)(?:\s*,?\s*n\.?\s*a\.?|\s*,?\s*national\s+association)?\b/i,
		canonical: 'JPMORGAN CHASE BANK, N.A.',
	},
	{
		re: /\bcapital\s+one(?:\s*,?\s*n\.?\s*a\.?)?\b/i,
		canonical: 'CAPITAL ONE, N.A.',
	},
	{
		re: /\bselene\s+finance(?:\s+lp)?\b/i,
		canonical: 'SELENE FINANCE LP',
	},
	{
		re: /\buniversity\s+of\s+the\s+ozarks\b/i,
		canonical: 'THE UNIVERSITY OF THE OZARKS',
	},
];

/** Pull protected firm names out of a raw party string; return firms + residual text. */
function extractProtectedFirms(raw: string): { firms: string[]; residual: string } {
	let residual = String(raw || '').replace(/\s+/g, ' ').trim();
	const firms: string[] = [];
	for (const { re, canonical } of PROTECTED_FIRM_NAMES) {
		if (re.test(residual)) {
			firms.push(canonical);
			residual = residual.replace(re, ' ').replace(/\s+/g, ' ').trim();
		}
	}
	// Firm + "LAST, FIRST" glued without delimiter: "JPMORGAN CHASE BANK HUGHES, RICHARD RAY"
	const glued = residual.match(
		/^(.+?\b(?:bank|llc|l\.?p\.?|inc\.?|corp\.?|company|finance|mortgage|na|n\.a\.?))\s+([A-Z][A-Za-z'’.-]+,\s*[A-Z].+)$/i,
	);
	if (glued) {
		const firmPart = glued[1]!.replace(/\s+/g, ' ').trim();
		const personPart = glued[2]!.replace(/\s+/g, ' ').trim();
		if (isFirmish(firmPart) && personPart.includes(',')) {
			firms.push(firmPart);
			residual = personPart;
		}
	}
	// Borrower glued through lender: "Larry Dustin Capital One Keeler"
	const midLender = residual.match(
		/^([A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z][A-Za-z'’.-]*){0,2})\s+(Capital\s+One|Chase\s+Bank|JPMorgan(?:\s+Chase)?(?:\s+Bank)?|Bank\s+of\s+America|Wells\s+Fargo|Citibank|MidFirst\s+Bank|Arvest\s+Bank)\s+([A-Za-z][A-Za-z'’.-]+)$/i,
	);
	if (midLender) {
		firms.push(midLender[2]!.replace(/\s+/g, ' ').trim());
		residual = `${midLender[1]} ${midLender[3]}`.replace(/\s+/g, ' ').trim();
	}
	return { firms, residual: residual.replace(/^[\s,;\/&]+|[\s,;\/&]+$/g, '').trim() };
}

function slugify(prefix: 'firm' | 'person', name: string): string {
	return (
		`${prefix}:` +
		normalizeText(name)
			.replace(/\s+/g, '-')
			.replace(/[^a-z0-9-]+/g, '')
			.slice(0, 80)
	);
}


function isDeedGenerationalToken(tok: string): boolean {
	return /^(?:JR\.?|SR\.?|II|III|IV)$/i.test(String(tok || '').trim());
}

function isDeedMiddleInitial(tok: string): boolean {
	const t = String(tok || '').trim();
	return /^[A-Za-z]\.?$/.test(t) && t.replace(/\./g, '').length === 1;
}

/**
 * Parse space-separated LAST [GEN] GIVEN… tokens into one or more "LAST, GIVEN" people.
 * Tries 2 given names before 1 so "HAROLD DEAN" / "FAITH FANNIN" stay together when the
 * remainder still parses (e.g. COOKSEY III HAROLD DEAN COOKSEY LISA MARIE).
 * A 2-given take is skipped when the second given is a repeated surname token
 * (stops "MASTON MARK CAMPBELL" from eating the next CAMPBELL person).
 */
function parseNoCommaLastFirstTokens(
	toks: string[],
	repeatedSurnames?: Set<string>,
): string[] | null {
	if (!toks.length) return [];
	if (toks.length === 1) return null;
	const repeated =
		repeatedSurnames ||
		(() => {
			const freq = new Map<string, number>();
			for (const t of toks) {
				const k = t.toUpperCase();
				if (k.replace(/\./g, '').length < 3) continue;
				if (isDeedGenerationalToken(t) || isDeedMiddleInitial(t)) continue;
				freq.set(k, (freq.get(k) || 0) + 1);
			}
			return new Set([...freq.entries()].filter(([, n]) => n >= 2).map(([k]) => k));
		})();

	for (const givenCount of [2, 1] as const) {
		let i = 0;
		const last = toks[i++];
		if (!last || last.replace(/\./g, '').length < 2) continue;
		let gen: string | null = null;
		if (i < toks.length && isDeedGenerationalToken(toks[i]!)) {
			gen = toks[i++]!;
		}
		if (i + givenCount > toks.length) continue;
		// Don't let a repeated surname be swallowed as a second given name.
		if (
			givenCount === 2 &&
			repeated.has(String(toks[i + 1] || '').toUpperCase())
		) {
			continue;
		}
		const givens: string[] = [];
		let ok = true;
		for (let g = 0; g < givenCount; g++) {
			const t = toks[i]!;
			if (isDeedGenerationalToken(t) || isDeedMiddleInitial(t) || t.replace(/\./g, '').length < 2) {
				ok = false;
				break;
			}
			givens.push(t);
			i += 1;
		}
		if (!ok) continue;
		while (i < toks.length && isDeedMiddleInitial(toks[i]!)) {
			givens.push(toks[i++]!);
		}
		const rest = parseNoCommaLastFirstTokens(toks.slice(i), repeated);
		if (!rest) continue;
		const lastBit = gen ? `${last} ${gen}` : last;
		return [`${lastBit}, ${givens.join(' ')}`.replace(/\s+/g, ' ').trim(), ...rest];
	}

	// Single person consuming the remainder.
	let i = 0;
	const last = toks[i++];
	if (!last || last.replace(/\./g, '').length < 2) return null;
	let gen: string | null = null;
	if (i < toks.length && isDeedGenerationalToken(toks[i]!)) {
		gen = toks[i++]!;
	}
	if (i >= toks.length) return null;
	const givens = toks.slice(i);
	if (!givens.length || givens.every((t) => isDeedGenerationalToken(t))) return null;
	const lastBit = gen ? `${last} ${gen}` : last;
	return [`${lastBit}, ${givens.join(' ')}`.replace(/\s+/g, ' ').trim()];
}

/**
 * No-comma recorder lists: "CAMPBELL JANIE L MASTON MARK CAMPBELL JESSIE L"
 * or "COOKSEY III HAROLD DEAN COOKSEY LISA MARIE". Emit LAST, FIRST [MIDDLE]
 * units so formatPersonNameFirstLast can title-case them.
 */
function splitNoCommaLastFirstPartyList(raw: string): string[] {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s || s.includes(',')) return s ? [s] : [];
	// Husband/wife glue on deeds.
	const etChunks = s
		.split(/\s+ET\s+(?:UX|VIR|AL)\b\.?\s+/i)
		.map((c) => c.trim())
		.filter(Boolean);
	const out: string[] = [];
	for (const chunk of etChunks) {
		const toks = chunk.split(/\s+/).filter(Boolean);
		const parsed = parseNoCommaLastFirstTokens(toks);
		if (parsed && parsed.length >= 2) {
			const covered = normalizeText(parsed.join(' ')).length;
			const full = normalizeText(chunk).length;
			if (full > 0 && covered / full >= 0.75) {
				out.push(...parsed);
				continue;
			}
		}
		if (parsed && parsed.length === 1 && etChunks.length >= 2) {
			out.push(parsed[0]!);
			continue;
		}
		out.push(chunk);
	}
	return out;
}

/**
 * County deed grantor/grantee lines often concatenate multiple LAST, FIRST people
 * without semicolons: "MARTIN, ASSUNTA MARTIN, AUGUSTINE" or
 * "COOK, ALFRED DALE COOK, APRIL DAWN". Split into LAST, FIRST(+middle) pairs.
 * Also handles no-comma lists: "CAMPBELL JANIE L MASTON MARK CAMPBELL JESSIE L".
 */
function splitLastCommaFirstPartyList(raw: string): string[] {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return [];
	// Also split explicit multi-party separators first.
	const chunks = s
		.split(/\s*(?:;|\/|&+|\band\b)\s+/i)
		.map((c) => c.trim())
		.filter(Boolean);
	const out: string[] = [];
	for (const chunk of chunks) {
		if (!chunk.includes(',')) {
			out.push(...splitNoCommaLastFirstPartyList(chunk));
			continue;
		}
		const pairRe =
			/([A-Za-z][A-Za-z'’.-]*),\s*([A-Za-z][A-Za-z'’.]*?(?:\s+[A-Za-z][A-Za-z'’.]*){0,3}?)(?=\s+[A-Za-z][A-Za-z'’.-]*,|$)/g;
		const pairs: string[] = [];
		let m: RegExpExecArray | null;
		pairRe.lastIndex = 0;
		while ((m = pairRe.exec(chunk))) {
			pairs.push(`${m[1]}, ${m[2]}`.replace(/\s+/g, ' ').trim());
		}
		if (pairs.length >= 2) {
			const covered = normalizeText(pairs.join(' ')).length;
			const full = normalizeText(chunk).length;
			if (full > 0 && covered / full >= 0.75) {
				out.push(...pairs);
				continue;
			}
		}
		out.push(chunk);
	}
	return out;
}

/** Firm entity terminators used to detect glued multi-firm party strings. */
const FIRM_ENTITY_END_RE =
	/\b(?:l\.?l\.?c\.?|inc\.?|corp\.?|corporation|company|co\.|bank(?:\s+n\.?\s*a\.?)?|trust|association|partners|l\.?p\.?|ltd\.?|holdings|realty|title|mortgage|credit\s+union|national\s+association)\b/gi;

/**
 * Deed lines also concatenate firms without separators:
 * "LANDMARK BANK SIMMONS BANK" or
 * "JAN FUGETT WINTERS HOUSING NUMBER 2, LLC JAN FUGETT … NUMBER 3, LLC".
 * Split after each firm-entity terminator when another firm name follows.
 */
function splitConcatenatedFirmNames(raw: string): string[] {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return [];
	FIRM_ENTITY_END_RE.lastIndex = 0;
	const ends = [...s.matchAll(FIRM_ENTITY_END_RE)];
	if (ends.length < 2) return [s];

	const parts: string[] = [];
	let start = 0;
	for (let i = 0; i < ends.length; i++) {
		const end = ends[i]!;
		const endPos = (end.index ?? 0) + end[0].length;
		const rest = s.slice(endPos).replace(/^[\s,;\/&]+/, '').trim();
		const moreFollows = rest.length >= 3 && /^[A-Za-z0-9]/.test(rest);
		if (moreFollows || i < ends.length - 1) {
			const part = s
				.slice(start, endPos)
				.replace(/^[\s,;\/&]+|[\s,;\/&]+$/g, '')
				.trim();
			if (part) parts.push(part);
			start = endPos;
		}
	}
	const last = s
		.slice(start)
		.replace(/^[\s,;\/&]+|[\s,;\/&]+$/g, '')
		.trim();
	if (last) parts.push(last);

	if (parts.length >= 2) {
		const covered = normalizeText(parts.join(' ')).length;
		const full = normalizeText(s).length;
		if (full > 0 && covered / full >= 0.7) return parts;
	}
	return [s];
}

/** Person-list split first, then firm-entity split on each piece. */
function splitPartyNames(raw: string): string[] {
	const stripped = stripOkcrMoreTruncation(raw);
	if (!stripped || isOkcrMoreTruncationParty(raw)) return [];
	const { firms, residual } = extractProtectedFirms(stripped);
	const out: string[] = [...firms];
	if (!residual) return out;
	for (const personOrChunk of splitLastCommaFirstPartyList(residual)) {
		for (const name of splitConcatenatedFirmNames(personOrChunk)) {
			const cleaned = stripOkcrMoreTruncation(name);
			if (cleaned && !isOkcrMoreTruncationParty(cleaned) && isSafeParty(normalizeText(cleaned))) {
				out.push(cleaned);
			} else if (cleaned && isFirmish(cleaned)) {
				out.push(cleaned);
			}
		}
	}
	return out;
}

function parsePartiesFromText(text: string): Array<{ role: string; name: string }> {
	const out: Array<{ role: string; name: string }> = [];
	const seen = new Set<string>();
	PARTY_LINE_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = PARTY_LINE_RE.exec(String(text || '')))) {
		const role = m[1] || 'Party';
		const rawChunks = String(m[2] || '')
			.split(/[;/]/)
			.map((s) => s.trim())
			.filter(Boolean);
		for (const chunk of rawChunks) {
			if (isOkcrMoreTruncationParty(chunk)) continue;
			for (const name of splitPartyNames(chunk)) {
				const cleaned = name.replace(/\s+/g, ' ').trim();
				const display = isFirmish(cleaned) ? cleaned : formatPersonNameFirstLast(cleaned) || cleaned;
				const norm = normalizeText(display);
				if (!isSafeParty(norm)) continue;
				const key = `${role.toLowerCase()}|${norm}`;
				if (seen.has(key)) continue;
				seen.add(key);
				out.push({ role, name: display });
			}
		}
	}
	return out;
}


function extractInstruments(blob: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	INSTRUMENT_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = INSTRUMENT_RE.exec(String(blob || '')))) {
		const id = String(m[1] || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out.slice(0, 8);
}

function findByNormName(db: DatabaseSync, norm: string): { id: string; slug: string; name: string } | null {
	const row = db
		.prepare(
			`SELECT id, slug, name FROM profiles
       WHERE normalized_name = ? AND (status IS NULL OR status != 'archived')
       LIMIT 1`,
		)
		.get(norm) as { id: string; slug: string; name: string } | undefined;
	if (row) return row;
	const alias = db
		.prepare(
			`SELECT p.id, p.slug, p.name
       FROM profile_aliases a
       JOIN profiles p ON p.id = a.profile_id
       WHERE (a.normalized_alias = ? OR lower(a.alias) = ?)
         AND (p.status IS NULL OR p.status != 'archived')
       LIMIT 1`,
		)
		.get(norm, norm) as { id: string; slug: string; name: string } | undefined;
	return alias || null;
}

function ensureStub(
	db: DatabaseSync,
	rawName: string,
): { id: string; slug: string; created: boolean } | null {
	if (isOkcrMoreTruncationParty(rawName)) return null;
	const cleanedRaw = stripOkcrMoreTruncation(rawName);
	if (!cleanedRaw) return null;
	const norm = normalizeText(cleanedRaw);
	if (!isSafeParty(norm)) return null;
	const existing = findByNormName(db, norm);
	if (existing) return { id: existing.id, slug: existing.slug, created: false };

	const firm = isFirmish(cleanedRaw);
	const slug = slugify(firm ? 'firm' : 'person', cleanedRaw);
	const bySlug = db.prepare(`SELECT id, slug FROM profiles WHERE slug = ?`).get(slug) as
		| { id: string; slug: string }
		| undefined;
	if (bySlug) return { id: bySlug.id, slug: bySlug.slug, created: false };

	const id = crypto.randomUUID();
	const displayRaw = cleanedRaw.replace(/\s+/g, ' ').trim();
	const display = firm ? displayRaw : formatPersonNameFirstLast(displayRaw) || displayRaw;
	const summary = firm
		? `**${display}** — land-records counterparty stub (${CORPUS}).`
		: `${display} — named party on county deed filings (${CORPUS}). Thin stub pending identity confirm.`;
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO profiles (id, slug, profile_type, name, normalized_name, summary, metadata_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
	).run(
		id,
		slug,
		firm ? 'firm' : 'person',
		display,
		norm,
		summary,
		JSON.stringify({
			sourceCorpus: CORPUS,
			deedCopartyStub: true,
			createdAt: now,
		}),
		now,
		now,
	);
	return { id, slug, created: true };
}

/**
 * Light deed co-party pass for one profile (banks / oil / RE priority).
 */
export function enrichDeedCopartiesForProfile(
	profileId: string,
	opts: {
		maxDeeds?: number;
		maxParties?: number;
		createStubs?: boolean;
		minCountForStub?: number;
	} = {},
): DeedCopartyLightReport {
	const report: DeedCopartyLightReport = {
		deedsScanned: 0,
		partiesFound: 0,
		matched: 0,
		created: 0,
		linked: 0,
		skipped: 0,
	};
	const db = getProfilesDb();
	const maxDeeds = Math.max(4, Math.min(opts.maxDeeds ?? 24, 80));
	const maxParties = Math.max(4, Math.min(opts.maxParties ?? 20, 40));
	const createStubs = opts.createStubs !== false;
	const minCountForStub = Math.max(1, opts.minCountForStub ?? 2);

	const firm = getProfile(profileId);
	if (!firm) return report;
	const firmNorm = normalizeText(firm.name);

	const deeds = db
		.prepare(
			`SELECT id, event_date, title, summary, geo_label, source_corpus
       FROM timeline_entries
       WHERE profile_id = ? AND angle = 'land_records'
       ORDER BY event_date DESC
       LIMIT ?`,
		)
		.all(profileId, maxDeeds) as Array<{
		id: string;
		event_date: string | null;
		title: string;
		summary: string;
		geo_label: string | null;
		source_corpus: string | null;
	}>;
	report.deedsScanned = deeds.length;
	if (!deeds.length) return report;

	const kPath = getKnowledgeSqlitePath();
	let kdb: DatabaseSync | null = null;
	if (kPath) {
		try {
			kdb = new DatabaseSync(kPath, { readOnly: true });
		} catch {
			kdb = null;
		}
	}

	type PartyAgg = {
		name: string;
		norm: string;
		role: string;
		count: number;
		eventDate: string | null;
		title: string;
		summary: string;
		geoLabel: string | null;
	};
	const agg = new Map<string, PartyAgg>();

	const pushParty = (
		name: string,
		role: string,
		deed: (typeof deeds)[0],
		extraSummary?: string,
	) => {
		const norm = normalizeText(name);
		if (!isSafeParty(norm) || norm === firmNorm) {
			report.skipped += 1;
			return;
		}
		const key = norm;
		const prev = agg.get(key);
		if (prev) {
			prev.count += 1;
			if (deed.event_date && (!prev.eventDate || deed.event_date > prev.eventDate)) {
				prev.eventDate = deed.event_date;
				prev.title = deed.title;
				prev.role = role;
			}
			return;
		}
		agg.set(key, {
			name: name.replace(/\s+/g, ' ').trim(),
			norm,
			role,
			count: 1,
			eventDate: deed.event_date,
			title: deed.title,
			summary: extraSummary || `${role}: ${name}. With ${firm.name}.`.slice(0, 400),
			geoLabel: deed.geo_label,
		});
	};

	for (const deed of deeds) {
		const blob = `${deed.title || ''}\n${deed.summary || ''}`;
		for (const p of parsePartiesFromText(blob)) {
			pushParty(p.name, p.role, deed);
		}
		// Role embedded in title: "… (Grantee)"
		const roleM = String(deed.title || '').match(
			/\((Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\)\s*$/i,
		);
		const partyM = String(deed.summary || '').match(
			/^(?:Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\s*:\s*([^.\n]+)/i,
		);
		if (partyM) {
			pushParty(partyM[1]!.trim(), roleM?.[1] || 'Party', deed);
		}

		if (kdb) {
			for (const instr of extractInstruments(blob)) {
				try {
					const doc = kdb
						.prepare(
							`SELECT title, raw_text, url FROM documents WHERE title LIKE ? ORDER BY length(title) ASC LIMIT 1`,
						)
						.get(`%${instr}%`) as { title: string; raw_text: string; url: string | null } | undefined;
					if (!doc?.raw_text) continue;
					for (const p of parsePartiesFromText(doc.raw_text)) {
						pushParty(
							p.name,
							p.role,
							deed,
							`${p.role}: ${p.name}. With ${firm.name} on ${instr}.`.slice(0, 400),
						);
					}
				} catch {
					/* ignore */
				}
			}
		}
	}

	const parties = [...agg.values()]
		.sort((a, b) => b.count - a.count || a.norm.localeCompare(b.norm))
		.slice(0, maxParties);
	report.partiesFound = parties.length;

	for (const party of parties) {
		let target = findByNormName(db, party.norm);
		let created = false;
		if (!target && createStubs && party.count >= minCountForStub) {
			const stub = ensureStub(db, party.name);
			if (stub) {
				created = stub.created;
				target = { id: stub.id, slug: stub.slug, name: party.name };
				if (created) report.created += 1;
			}
		}
		if (!target) {
			report.skipped += 1;
			continue;
		}
		if (!created) report.matched += 1;

		try {
			upsertTimelineEntry({
				profileId: target.id,
				eventDate: party.eventDate,
				title: String(party.title || `Land deed with ${firm.name}`).slice(0, 240),
				summary: party.summary,
				angle: 'land_records',
				entryKind: 'observation',
				geoLabel: party.geoLabel,
				confidence: 0.8,
				sourceCorpus: CORPUS,
				dedupeHint: `coparty-tl:${firm.id}:${target.id}:${party.norm}:${party.role}`,
				metadata: { counterpartyOf: firm.slug, role: party.role },
			});
		} catch {
			/* ignore */
		}

		try {
			const linkId = upsertProfileLink({
				fromProfileId: firm.id,
				toProfileId: target.id,
				relationType: 'business_tie',
				roleLabel: `Land deed: ${party.role}`.slice(0, 120),
				status: 'verified',
				confidence: 0.82,
				angle: 'land_records',
				sourceCorpus: CORPUS,
				evidenceNote: party.summary.slice(0, 500),
				dedupeHint: `deed-pair:${firm.id}:${target.id}:${party.norm}`,
			});
			if (linkId) report.linked += 1;
		} catch {
			/* ignore */
		}
	}

	try {
		kdb?.close();
	} catch {
		/* ignore */
	}

	return report;
}
