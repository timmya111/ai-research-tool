/**
 * Light post-CAD person context: merge-first peer scan, then bounded id-first hydrate
 * (gov_registry / deeds_and_public / court_and_news). Keeps CAD summaryLocked.
 */
import type { DatabaseSync } from 'node:sqlite';
import { runIdFirstHydrate } from '@/lib/research/profiles/idFirstHydrate';
import { ensureOverviewTimelineCompose } from '@/lib/research/profiles/overviewTimelineCompose';
import { normalizeText, sha256Key } from '@/lib/research/profiles/normalize';
import {
	addIdentifier,
	getProfile,
	getProfileDetail,
	mergeProfiles,
	updateProfileFields,
	upsertAlignmentCandidate,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';
import { cadOwnerIsOrg } from '@/lib/research/profiles/cadOwnerClassify';
import { getProfilesDb } from '@/lib/research/profiles/db';
import type { Profile } from '@/lib/research/profiles/types';

export const CAD_LIGHT_CONTEXT_CORPUS = 'cad-light-context-2026-12-21';
export const CAD_LIGHT_BUCKETS = ['gov_registry', 'deeds_and_public', 'court_and_news'] as const;

export type CadLightPeerStrength = 'strong' | 'weak';

export type CadLightPeer = {
	id: string;
	slug: string;
	name: string;
	strength: CadLightPeerStrength;
	reason: string;
	entityKind?: string;
	summaryLen: number;
	linkCount: number;
};

export type CadLightContextResult = {
	ok: boolean;
	profileId: string;
	slug: string;
	result: 'merged' | 'proposed' | 'hydrated' | 'empty' | 'skipped' | 'error';
	mergedInto?: string;
	proposed?: Array<{ id: string; slug: string; kind: string }>;
	driveDriveFixed?: number;
	hydrate?: {
		committed: number;
		quarantined: number;
		rawHits: number;
		passedToOllama: number;
		durationMs: number;
		error?: string;
	};
	timelineComposed?: boolean;
	error?: string;
};

function parseMeta(p: Profile | null | undefined): Record<string, unknown> {
	return (p?.metadata || {}) as Record<string, unknown>;
}

/** Collapse repeated street suffixes and duplicated surname tokens on ingest/keys. */
export function collapseCadIngestTypos(text: string): string {
	return String(text || '')
		.replace(/\bDrive\s+Drive\b/gi, 'Drive')
		.replace(/\bDr\s+Dr\b/gi, 'Dr')
		.replace(/\bLane\s+Lane\b/gi, 'Lane')
		.replace(/\bLn\s+Ln\b/gi, 'Ln')
		.replace(/\bRoad\s+Road\b/gi, 'Road')
		.replace(/\bRd\s+Rd\b/gi, 'Rd')
		.replace(/\bStreet\s+Street\b/gi, 'Street')
		.replace(/\bCourt\s+Court\b/gi, 'Court')
		.replace(/\bCircle\s+Circle\b/gi, 'Circle')
		// "Kathy Weed Weed" / "Kelly & Kathy Weed Weed"
		.replace(/\b([A-Za-z][A-Za-z'-]+)\s+\1\b/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();
}

function streetStemFromRaw(raw: string): { house: string; stem: string } | null {
	const s = collapseCadIngestTypos(raw);
	const m = s.match(/^(\d+)\s+(.+?)(?:,|$)/);
	if (!m) return null;
	const house = m[1];
	const street = m[2]
		.replace(/\b(Apt|Unit|Suite|Ste|#).*$/i, '')
		.replace(/\b(Drive|Dr|Lane|Ln|Road|Rd|Street|St|Court|Ct|Circle|Cir|Way|Boulevard|Blvd|Place|Pl|Trail|Trl|Parkway|Pkwy)\b\.?/gi, '')
		.trim();
	const stem = normalizeText(street).replace(/\s+/g, ' ');
	if (!house || !stem) return null;
	return { house, stem };
}

function cityZipFromRaw(raw: string): { city: string; zip: string; state: string } {
	const s = collapseCadIngestTypos(raw);
	const zipM = s.match(/\b(\d{5})(?:-\d{4})?\b/);
	const zip = zipM ? zipM[1] : '';
	const stateM = s.match(/,\s*([A-Z]{2})\s+\d{5}/i) || s.match(/\b([A-Z]{2})\s+\d{5}/i);
	const state = stateM ? stateM[1].toUpperCase() : '';
	const cityM = s.match(/,\s*([^,]+?),\s*[A-Z]{2}\s+\d{5}/i);
	const city = cityM ? normalizeText(cityM[1]) : '';
	return { city, zip, state };
}

/** Parse trailing-& CAD owner strings into given-name tokens + surname. */
export function parseCadOwnerPair(ownerRaw: string): {
	surname: string;
	givens: string[];
	pairKey: string;
} | null {
	const raw = collapseCadIngestTypos(String(ownerRaw || ''))
		.replace(/\(\s*&\s*\)/g, ' & ')
		.replace(/\s*&\s*$/g, '')
		.trim();
	if (!raw || !/&/.test(raw) || cadOwnerIsOrg(raw)) return null;
	// Preserve & through normalizeText (which strips non-alnum) via sentinel.
	const marked = raw.replace(/\s*&\s*/g, ' __AND__ ');
	const norm = normalizeText(marked).replace(/\s+/g, ' ').trim();
	const parts = norm
		.split(/\s+/)
		.filter(Boolean)
		.map((t) => (t === 'and' || t === '__and__' ? '&' : t));
	// normalizeText lowercases __AND__ → may become empty tokens; recover from marked split
	const parts2 = marked
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[''`]/g, '')
		.replace(/[^a-z0-9_]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.map((t) => (t === '__and__' ? '&' : t));
	const use = parts2.includes('&') ? parts2 : parts;
	if (use.length < 3) return null;
	const ampIdx = use.indexOf('&');
	if (ampIdx <= 0) return null;
	let surname = '';
	const givens: string[] = [];
	if (ampIdx === 2 && use.length >= 4) {
		// SURNAME GIVEN1 & GIVEN2 [SURNAME?]  e.g. WEED KATHY & KELLY
		surname = use[0];
		givens.push(use[1]);
		for (let i = 3; i < use.length; i++) {
			if (use[i] === '&' || use[i] === surname) continue;
			givens.push(use[i]);
		}
	} else if (ampIdx === 1 && use.length >= 3) {
		// GIVEN1 & GIVEN2 SURNAME  e.g. KATHY & KELLY WEED
		surname = use[use.length - 1];
		for (let i = 0; i < use.length - 1; i++) {
			if (use[i] === '&' || use[i] === surname) continue;
			givens.push(use[i]);
		}
	} else {
		return null;
	}
	const uniq = [...new Set(givens.filter((g) => g && g !== surname))];
	if (!surname || uniq.length < 2) return null;
	const pairKey = `${surname}|${[...uniq].sort().join('+')}`;
	return { surname, givens: uniq, pairKey };
}

function middleTokens(name: string): string[] {
	const n = normalizeText(collapseCadIngestTypos(name))
		.replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	const t = n.split(' ').filter(Boolean);
	if (t.length < 3) return [];
	return t.slice(1, -1);
}

/** True when both sides carry middle tokens that conflict (Christina vs M vs L). */
export function middleInitialsConflict(a: string, b: string): boolean {
	const ma = middleTokens(a);
	const mb = middleTokens(b);
	if (!ma.length || !mb.length) return false;
	const head = (toks: string[]) => {
		const t = toks[0];
		return t.length === 1 ? t : t[0];
	};
	// Full middle names that disagree, or initial vs name with different first letter
	if (ma.join(' ') === mb.join(' ')) return false;
	if (ma.length === 1 && mb.length === 1) {
		const a0 = ma[0];
		const b0 = mb[0];
		if (a0.length === 1 && b0.length === 1) return a0 !== b0;
		if (a0.length === 1) return a0 !== b0[0];
		if (b0.length === 1) return b0 !== a0[0];
		return a0 !== b0;
	}
	return head(ma) !== head(mb) || ma.join(' ') !== mb.join(' ');
}

function collectCoOwnerSurnames(profileId: string, db: DatabaseSync, ownerRaw?: string): Set<string> {
	const out = new Set<string>();
	const pair = parseCadOwnerPair(ownerRaw || '');
	if (pair) {
		// Pair givens share surname — not a conflict signal by itself
	}
	const links = db
		.prepare(
			`SELECT role_label, CASE WHEN from_profile_id = ? THEN to_profile_id ELSE from_profile_id END AS oid
       FROM profile_links
       WHERE (from_profile_id = ? OR to_profile_id = ?)
         AND relation_type = 'affiliated_with'
         AND role_label LIKE 'CO_OWNER%'`,
		)
		.all(profileId, profileId, profileId) as Array<{ role_label?: string; oid?: string }>;
	for (const link of links) {
		const other = getProfile(String(link.oid || ''), db);
		if (!other) continue;
		const toks = normalizeText(other.name || '')
			.replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
			.split(/\s+/)
			.filter(Boolean);
		if (toks.length) out.add(toks[toks.length - 1]);
	}
	// Also scrape co-owner names embedded in role labels / ownerRaw after &
	const raw = String(ownerRaw || '');
	const afterAmp = raw.split('&').slice(1).join('&');
	if (afterAmp) {
		const toks = normalizeText(afterAmp)
			.replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
			.split(/\s+/)
			.filter((t) => t && t !== 'and');
		if (toks.length >= 2) out.add(toks[toks.length - 1]);
	}
	return out;
}

export function coOwnerSurnamesConflict(
	leftId: string,
	rightId: string,
	leftOwnerRaw: string,
	rightOwnerRaw: string,
	db: DatabaseSync,
): boolean {
	const a = collectCoOwnerSurnames(leftId, db, leftOwnerRaw);
	const b = collectCoOwnerSurnames(rightId, db, rightOwnerRaw);
	if (!a.size || !b.size) return false;
	for (const s of a) if (b.has(s)) return false;
	return true;
}

function hasFinraCrd(profileId: string, db: DatabaseSync): boolean {
	const row = db
		.prepare(
			`SELECT 1 AS ok FROM profile_identifiers
       WHERE profile_id = ? AND lower(scheme) = 'finra_crd' LIMIT 1`,
		)
		.get(profileId) as { ok?: number } | undefined;
	return Boolean(row?.ok);
}

function hasDcadAcct(profileId: string, db: DatabaseSync): boolean {
	return collectDcadAccts(profileId, db).size > 0;
}

function densityScore(p: Profile, db: DatabaseSync): number {
	const meta = parseMeta(p);
	const isCad =
		meta.entityKind === 'cad_owner_person' ||
		meta.entityKind === 'cad_co_owner_soft' ||
		meta.thinStub === true ||
		meta.stagingStub === true;
	const summaryLen = String(p.summary || '').length;
	const linkCount = Number(
		(db.prepare('SELECT COUNT(*) AS c FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ?').get(p.id, p.id) as
			| { c?: number }
			| undefined)?.c || 0,
	);
	const idCount = Number(
		(db.prepare('SELECT COUNT(*) AS c FROM profile_identifiers WHERE profile_id = ?').get(p.id) as
			| { c?: number }
			| undefined)?.c || 0,
	);
	let score = summaryLen + linkCount * 40 + idCount * 80;
	if (isCad) score -= 500;
	if (meta.cadLightContextAt) score += 20;
	return score;
}

function namesNearEqual(a: string, b: string): boolean {
	const na = normalizeText(collapseCadIngestTypos(a))
		.replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	const nb = normalizeText(collapseCadIngestTypos(b))
		.replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!na || !nb) return false;
	if (na === nb) return true;
	// Conflicting middle initials / middle names → never near-equal
	if (middleInitialsConflict(a, b)) return false;
	// Allow missing-middle variance: "ernest r goode" vs "ernest goode"
	// — not "ana christina" vs "ana m" (caught above)
	const ta = na.split(' ').filter(Boolean);
	const tb = nb.split(' ').filter(Boolean);
	if (ta.length < 2 || tb.length < 2) return false;
	if (ta[0] !== tb[0] || ta[ta.length - 1] !== tb[tb.length - 1]) return false;
	const midA = ta.slice(1, -1);
	const midB = tb.slice(1, -1);
	if (!midA.length || !midB.length) return true;
	if (midA.join(' ') === midB.join(' ')) return true;
	if (midA.length === 1 && midB.length === 1) {
		const a0 = midA[0];
		const b0 = midB[0];
		if (a0.length === 1 && b0.length > 1) return a0 === b0[0];
		if (b0.length === 1 && a0.length > 1) return b0 === a0[0];
	}
	return false;
}

function collectSitus(profileId: string, db: DatabaseSync): Array<{ house: string; stem: string; raw: string; zip: string }> {
	const rows = db
		.prepare(
			`SELECT raw FROM profile_locations
       WHERE profile_id = ? AND raw IS NOT NULL AND trim(raw) != ''`,
		)
		.all(profileId) as Array<{ raw?: string }>;
	const out: Array<{ house: string; stem: string; raw: string; zip: string }> = [];
	for (const r of rows) {
		const raw = String(r.raw || '');
		const parsed = streetStemFromRaw(raw);
		if (!parsed) continue;
		const zipM = raw.match(/\b(\d{5})(?:-\d{4})?\b/);
		out.push({ ...parsed, raw, zip: zipM ? zipM[1] : '' });
	}
	return out;
}

function collectDcadAccts(profileId: string, db: DatabaseSync): Set<string> {
	const set = new Set<string>();
	const ids = db
		.prepare(
			`SELECT value, normalized_value FROM profile_identifiers
       WHERE profile_id = ? AND (scheme = 'source_id' OR scheme = 'url')`,
		)
		.all(profileId) as Array<{ value?: string; normalized_value?: string }>;
	for (const row of ids) {
		for (const v of [row.value, row.normalized_value]) {
			const s = String(v || '');
			const m = s.match(/(?:dcad-acct:|ID=)(\d{10,17})/i);
			if (m) set.add(m[1]);
		}
	}
	const meta = parseMeta(getProfile(profileId, db));
	for (const key of ['cadAccountId', 'cadAccount', 'dcadAcct']) {
		const v = String(meta[key] || '').replace(/\D/g, '');
		if (v.length >= 10) set.add(v);
	}
	return set;
}

/** Soft CAD metadata → identifiers + land_records timeline (no web required). */
export function seedCadMetadataArtifacts(
	profileId: string,
	dbOverride?: DatabaseSync,
): { identifiers: number; timeline: number } {
	const db = dbOverride ?? getProfilesDb();
	const p = getProfile(profileId, db);
	if (!p) return { identifiers: 0, timeline: 0 };
	const meta = parseMeta(p);
	let identifiers = 0;
	let timeline = 0;

	const acct = String(meta.cadAccountId || meta.cadAccount || '').replace(/\D/g, '');
	if (acct.length >= 10) {
		try {
			const ok = addIdentifier(
				{
					profileId,
					scheme: 'source_id',
					value: `dcad-acct:${acct}`,
					sourceCorpus: CAD_LIGHT_CONTEXT_CORPUS,
				},
				db,
			);
			if (ok?.ok) identifiers += 1;
		} catch {
			/* ignore */
		}
		try {
			const okUrl = addIdentifier(
				{
					profileId,
					scheme: 'url',
					value: `https://esearch.dallascad.org/AcctDetailRes.aspx?ID=${acct}`,
					sourceCorpus: CAD_LIGHT_CONTEXT_CORPUS,
				},
				db,
			);
			if (okUrl?.ok) identifiers += 1;
		} catch {
			/* ignore */
		}
	}

	const vesting = meta.deedVestingSoft as
		| { instrument?: string; deedTransferDateSoft?: string }
		| undefined;
	const instrument = String(vesting?.instrument || meta.cadInstrument || '').trim();
	const deedDateRaw = String(vesting?.deedTransferDateSoft || meta.cadDeedTransferDate || '').trim();
	if (instrument || deedDateRaw) {
		let eventDate: string | null = null;
		const mdy = deedDateRaw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
		if (mdy) {
			eventDate = `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
		} else if (/^\d{4}-\d{2}-\d{2}/.test(deedDateRaw)) {
			eventDate = deedDateRaw.slice(0, 10);
		}
		try {
			upsertTimelineEntry(
				{
					profileId,
					eventDate,
					datePrecision: eventDate ? 'day' : 'unknown',
					title: instrument
						? `Dallas CAD deed / instrument ${instrument}`
						: 'Dallas CAD deed transfer (soft)',
					summary: `Soft CAD legal-desc vesting${deedDateRaw ? ` dated ${deedDateRaw}` : ''}${
						instrument ? ` (${instrument})` : ''
					}. Not clerk-PDF verified.`,
					angle: 'land_records',
					entryKind: 'filing',
					sourceCorpus: CAD_LIGHT_CONTEXT_CORPUS,
					dedupeHint: sha256Key(['cad-light-deed', profileId, instrument, eventDate || deedDateRaw]),
					confidence: 0.7,
				},
				db,
			);
			timeline += 1;
		} catch {
			/* ignore */
		}
	}
	return { identifiers, timeline };
}

/** Fix duplicated street suffixes on location rows + repeated surname display names. */
export function fixDriveDrive(profileId: string, dbOverride?: DatabaseSync): number {
	const db = dbOverride ?? getProfilesDb();
	const rows = db
		.prepare(`SELECT id, raw FROM profile_locations WHERE profile_id = ?`)
		.all(profileId) as Array<{ id: string; raw?: string }>;
	let n = 0;
	for (const row of rows) {
		const raw = String(row.raw || '');
		const cleaned = collapseCadIngestTypos(raw);
		if (cleaned !== raw) {
			db.prepare(`UPDATE profile_locations SET raw = ? WHERE id = ?`).run(cleaned, row.id);
			n += 1;
		}
	}
	const p = getProfile(profileId, db);
	if (p?.name) {
		const cleanedName = collapseCadIngestTypos(p.name);
		if (cleanedName && cleanedName !== p.name) {
			try {
				updateProfileFields(
					profileId,
					{ name: cleanedName },
					db,
					{ sourceCorpus: CAD_LIGHT_CONTEXT_CORPUS },
				);
				n += 1;
			} catch {
				/* ignore */
			}
		}
	}
	return n;
}

export function findMergePeers(
	profileIdOrSlug: string,
	dbOverride?: DatabaseSync,
): { profile: Profile; peers: CadLightPeer[] } | null {
	const db = dbOverride ?? getProfilesDb();
	const seed = getProfile(profileIdOrSlug, db);
	if (!seed || seed.profileType !== 'person') return null;
	const seedCadRaw = seed.metadata?.cadOwnerRaw;
	if (typeof seedCadRaw === 'string' && cadOwnerIsOrg(seedCadRaw)) return null;

	const seedNorm = normalizeText(seed.name || seed.normalizedName || '');
	const tokens = seedNorm.split(/\s+/).filter((t) => t.length > 1 && !/^(jr|sr|ii|iii|iv)$/.test(t));
	const last = tokens[tokens.length - 1] || '';
	const first = tokens[0] || '';
	if (!last || !first) return { profile: seed, peers: [] };

	const situs = collectSitus(seed.id, db);
	const accts = collectDcadAccts(seed.id, db);

	const candidates = db
		.prepare(
			`SELECT id, slug, name, normalized_name, summary, metadata_json
       FROM profiles
       WHERE profile_type = 'person'
         AND id != ?
         AND (
           normalized_name LIKE ?
           OR normalized_name LIKE ?
           OR name LIKE ?
         )
       LIMIT 80`,
		)
		.all(
			seed.id,
			`%${first}%${last}%`,
			`%${last}%${first}%`,
			`%${seed.name.split(/\s+/).slice(0, 2).join('%')}%`,
		) as Array<{
		id: string;
		slug: string;
		name: string;
		normalized_name?: string;
		summary?: string;
		metadata_json?: string;
	}>;

	const seedMeta = parseMeta(seed);
	const seedOwnerRaw = String(seedMeta.ownerRaw || seedMeta.cadOwnerRaw || '');
	const seedPair = parseCadOwnerPair(seedOwnerRaw);
	const seedCities = new Set(
		situs
			.map((s) => cityZipFromRaw(s.raw))
			.flatMap((c) => [c.city, c.zip].filter(Boolean)),
	);
	const seedHasFinra = hasFinraCrd(seed.id, db);
	const seedHasDcad = accts.size > 0 || Boolean(seedMeta.cadAccountId || seedMeta.entityKind);

	const peers: CadLightPeer[] = [];
	for (const row of candidates) {
		if (!namesNearEqual(seed.name, row.name)) continue;
		let meta: Record<string, unknown> = {};
		try {
			meta = JSON.parse(row.metadata_json || '{}');
		} catch {
			meta = {};
		}
		if (meta.entityKind === 'cad_joint_owner_stub') continue;

		const peerOwnerRaw = String(meta.ownerRaw || meta.cadOwnerRaw || '');
		// Middle-initial conflict veto (Christina vs M vs L)
		if (middleInitialsConflict(seed.name, row.name)) continue;
		// Co-owner surname conflict veto (Chamu vs Cardenas vs Martinez)
		if (coOwnerSurnamesConflict(seed.id, row.id, seedOwnerRaw, peerOwnerRaw, db)) continue;
		const peerIsCad = Boolean(
			meta.entityKind === 'cad_owner_person' ||
				meta.entityKind === 'cad_co_owner_soft' ||
				meta.entityKind === 'cad_owner' ||
				String(meta.entityKind || '').startsWith('cad_'),
		);
		const seedIsCad = Boolean(
			seedMeta.entityKind === 'cad_owner_person' ||
				seedMeta.entityKind === 'cad_co_owner_soft' ||
				seedMeta.entityKind === 'cad_owner' ||
				String(seedMeta.entityKind || '').startsWith('cad_'),
		);
		// CAD↔CAD: substantial middle on one side + bare given/surname on the other → skip
		// (Ana Christina ↔ Ana Gutierrez) unless shared acct/situs/portfolio pair later.
		const midSeed = middleTokens(seed.name).filter((t) => t.length > 1);
		const midPeer = middleTokens(row.name).filter((t) => t.length > 1);
		const cadMidAsym =
			seedIsCad &&
			peerIsCad &&
			((midSeed.length > 0 && midPeer.length === 0) || (midPeer.length > 0 && midSeed.length === 0));

		const peerSitus = collectSitus(row.id, db);
		const peerAccts = collectDcadAccts(row.id, db);
		const peerCities = new Set(
			peerSitus
				.map((s) => cityZipFromRaw(s.raw))
				.flatMap((c) => [c.city, c.zip].filter(Boolean)),
		);
		const peerHasFinra = hasFinraCrd(row.id, db);
		const peerHasDcad =
			peerAccts.size > 0 ||
			Boolean(meta.cadAccountId || String(meta.entityKind || '').startsWith('cad_'));

		// CAD residential ↔ FINRA registrant fence unless city/ZIP or middle name also matches
		const cadFinraCross =
			(seedHasDcad && peerHasFinra && !seedHasFinra) ||
			(peerHasDcad && seedHasFinra && !peerHasFinra);
		if (cadFinraCross) {
			let cityOverlap = false;
			for (const c of seedCities) if (peerCities.has(c)) cityOverlap = true;
			const midOk =
				middleTokens(seed.name).length > 0 &&
				middleTokens(row.name).length > 0 &&
				!middleInitialsConflict(seed.name, row.name) &&
				middleTokens(seed.name).join(' ') === middleTokens(row.name).join(' ');
			if (!cityOverlap && !midOk) continue;
		}

		let sharedAcct = false;
		for (const a of accts) if (peerAccts.has(a)) sharedAcct = true;

		let sharedSitus = false;
		for (const s of situs) {
			for (const p of peerSitus) {
				if (s.house === p.house && s.stem === p.stem) sharedSitus = true;
			}
		}

		// PERSON_PAIR_MATCH → PORTFOLIO_OWNER_CANDIDATE when both names share a
		// trailing-& owner pair inside the same city (Kathy + Kelly Weed / Mesquite)
		const peerPair = parseCadOwnerPair(peerOwnerRaw);
		let portfolioPair = false;
		if (seedPair && peerPair && seedPair.pairKey === peerPair.pairKey) {
			let cityOverlap = false;
			for (const c of seedCities) if (peerCities.has(c)) cityOverlap = true;
			// Also treat same metro ZIP family (75150/75182 Mesquite) via city token
			if (!cityOverlap) {
				const seedCityToks = [...seedCities].filter((c) => /[a-z]/.test(c));
				const peerCityToks = [...peerCities].filter((c) => /[a-z]/.test(c));
				cityOverlap = seedCityToks.some((c) => peerCityToks.includes(c));
			}
			if (cityOverlap) portfolioPair = true;
		}

		const linkCount = Number(
			(db.prepare('SELECT COUNT(*) AS c FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ?').get(row.id, row.id) as
				| { c?: number }
				| undefined)?.c || 0,
		);
		const summaryLen = String(row.summary || '').length;

		if (sharedAcct || sharedSitus) {
			peers.push({
				id: row.id,
				slug: row.slug,
				name: row.name,
				strength: 'strong',
				reason: sharedAcct ? 'shared_dcad_acct' : 'shared_situs',
				entityKind: String(meta.entityKind || ''),
				summaryLen,
				linkCount,
			});
		} else if (portfolioPair) {
			peers.push({
				id: row.id,
				slug: row.slug,
				name: row.name,
				strength: 'strong',
				reason: 'PORTFOLIO_OWNER_CANDIDATE',
				entityKind: String(meta.entityKind || ''),
				summaryLen,
				linkCount,
			});
		} else if (cadMidAsym) {
			// Asymmetric middle name on CAD↔CAD without shared parcel → reject
			continue;
		} else {
			peers.push({
				id: row.id,
				slug: row.slug,
				name: row.name,
				strength: 'weak',
				reason: 'name_near_equal',
				entityKind: String(meta.entityKind || ''),
				summaryLen,
				linkCount,
			});
		}
	}

	peers.sort((a, b) => {
		if (a.strength !== b.strength) return a.strength === 'strong' ? -1 : 1;
		return b.summaryLen + b.linkCount * 40 - (a.summaryLen + a.linkCount * 40);
	});
	return { profile: seed, peers };
}

export function maybeAutoMerge(
	seed: Profile,
	strongPeer: CadLightPeer,
	dbOverride?: DatabaseSync,
): { kept: Profile; mergedId: string; mergedName: string } | null {
	const db = dbOverride ?? getProfilesDb();
	const peer = getProfile(strongPeer.id, db);
	if (!peer) return null;
	const seedScore = densityScore(seed, db);
	const peerScore = densityScore(peer, db);
	// Prefer denser / non-CAD as survivor
	const keepId = peerScore >= seedScore ? peer.id : seed.id;
	const mergeId = keepId === peer.id ? seed.id : peer.id;
	return mergeProfiles(keepId, mergeId, db, { preferKeep: true });
}

export function proposePeers(
	seed: Profile,
	weakPeers: CadLightPeer[],
	dbOverride?: DatabaseSync,
): Array<{ id: string; slug: string; kind: string }> {
	const db = dbOverride ?? getProfilesDb();
	const out: Array<{ id: string; slug: string; kind: string }> = [];
	for (const peer of weakPeers.slice(0, 12)) {
		const exact = namesNearEqual(seed.name, peer.name) && normalizeText(seed.name) === normalizeText(peer.name);
		const kind = exact ? 'same_entity_alias' : 'possible_match_name_only';
		const score = exact ? 0.72 : 0.45;
		const id = upsertAlignmentCandidate(
			{
				dedupeKey: sha256Key(['cad-light-context', kind, seed.id, peer.id]),
				alignmentKind: kind,
				leftProfileId: seed.id,
				rightProfileId: peer.id,
				score,
				cautionTier: exact ? 'closer_look' : 'observation',
				rationale: `CAD light context: ${peer.reason} (${seed.slug} ↔ ${peer.slug})`,
				evidence: [
					{
						corpus: CAD_LIGHT_CONTEXT_CORPUS,
						label: `${seed.name} ≈ ${peer.name}`,
						snippet: peer.reason,
					},
				],
				status: 'proposed',
			},
			db,
		);
		if (id) out.push({ id, slug: peer.slug, kind });
	}
	return out;
}

export async function runLightHydrate(
	profileIdOrSlug: string,
	opts?: { dryRun?: boolean },
): Promise<{
	committed: number;
	quarantined: number;
	rawHits: number;
	passedToOllama: number;
	durationMs: number;
	error?: string;
	profileId: string;
	slug: string;
}> {
	const dryRun = opts?.dryRun === true;
	const report = await runIdFirstHydrate(profileIdOrSlug, {
		dryRun,
		commitConfirmed: !dryRun,
		stageProbable: true,
		onlyBuckets: [...CAD_LIGHT_BUCKETS],
		minScore: 25,
		maxHitsPerBucket: 6,
		searxLimit: 6,
	});
	return {
		committed: report.committed?.length || 0,
		quarantined: report.quarantined?.length || 0,
		rawHits: report.rawHitCount || 0,
		passedToOllama: report.passedToOllama || 0,
		durationMs: report.durationMs || 0,
		error: report.error,
		profileId: report.profileId || '',
		slug: report.slug || String(profileIdOrSlug),
	};
}

function stampResult(
	profileId: string,
	payload: Record<string, unknown>,
	db: DatabaseSync,
): void {
	const p = getProfile(profileId, db);
	if (!p) return;
	const meta = { ...(p.metadata || {}) };
	meta.cadLightContextAt = new Date().toISOString();
	meta.cadLightContextResult = payload.result;
	meta.cadLightContext = payload;
	updateProfileFields(profileId, { metadata: meta }, db, {
		sourceCorpus: CAD_LIGHT_CONTEXT_CORPUS,
	});
}

/**
 * Full light-context pass for one CAD person (or any person slug).
 */
export async function processCadLightContext(
	profileIdOrSlug: string,
	opts?: { dryRun?: boolean; skipHydrate?: boolean },
): Promise<CadLightContextResult> {
	const db = getProfilesDb();
	db.exec('PRAGMA busy_timeout=180000');
	const dryRun = opts?.dryRun === true;

	const seed0 = getProfile(profileIdOrSlug, db);
	if (!seed0) {
		return {
			ok: false,
			profileId: '',
			slug: String(profileIdOrSlug),
			result: 'error',
			error: 'profile not found',
		};
	}

	const meta0 = parseMeta(seed0);
	if (meta0.entityKind === 'cad_joint_owner_stub') {
		return {
			ok: true,
			profileId: seed0.id,
			slug: seed0.slug,
			result: 'skipped',
			error: 'cad_joint_owner_stub',
		};
	}
	if (meta0.cadLightContextAt && !dryRun) {
		return {
			ok: true,
			profileId: seed0.id,
			slug: seed0.slug,
			result: 'skipped',
			error: 'already_stamped',
		};
	}

	let workingId = seed0.id;
	let workingSlug = seed0.slug;
	let resultKind: CadLightContextResult['result'] = 'empty';
	let mergedInto: string | undefined;
	let proposed: Array<{ id: string; slug: string; kind: string }> = [];
	let driveDriveFixed = 0;
	let cadArtifacts = { identifiers: 0, timeline: 0 };

	try {
		if (!dryRun) {
			driveDriveFixed = fixDriveDrive(workingId, db);
			cadArtifacts = seedCadMetadataArtifacts(workingId, db);
			if (cadArtifacts.timeline > 0 && resultKind === 'empty') resultKind = 'hydrated';
		}

		const peerScan = findMergePeers(workingId, db);
		const strong = (peerScan?.peers || []).filter((p) => p.strength === 'strong');
		const weak = (peerScan?.peers || []).filter((p) => p.strength === 'weak');

		if (strong.length && !dryRun) {
			const merged = maybeAutoMerge(seed0, strong[0], db);
			if (merged?.kept) {
				workingId = merged.kept.id;
				workingSlug = merged.kept.slug;
				mergedInto = merged.kept.slug;
				resultKind = 'merged';
				// Absorb remaining strong peers into survivor when possible
				for (const extra of strong.slice(1, 4)) {
					if (extra.id === workingId) continue;
					const still = getProfile(extra.id, db);
					if (!still) continue;
					mergeProfiles(workingId, extra.id, db, { preferKeep: true });
				}
			}
		}

		const seedAfter = getProfile(workingId, db) || seed0;
		if (weak.length) {
			if (!dryRun) {
				proposed = proposePeers(seedAfter, weak, db);
				if (proposed.length && resultKind === 'empty') resultKind = 'proposed';
			} else {
				proposed = weak.slice(0, 12).map((p) => ({
					id: 'dry',
					slug: p.slug,
					kind: 'possible_match_name_only',
				}));
				if (resultKind === 'empty') resultKind = 'proposed';
			}
		}

		let hydrate:
			| CadLightContextResult['hydrate']
			| undefined;
		if (!opts?.skipHydrate) {
			const h = await runLightHydrate(workingId, { dryRun });
			hydrate = {
				committed: h.committed,
				quarantined: h.quarantined,
				rawHits: h.rawHits,
				passedToOllama: h.passedToOllama,
				durationMs: h.durationMs,
				error: h.error,
			};
			if (h.committed > 0 && resultKind !== 'merged') resultKind = 'hydrated';
			else if (h.committed > 0) resultKind = 'merged';
		}

		let timelineComposed = false;
		if (!dryRun && !opts?.skipHydrate) {
			const composed = ensureOverviewTimelineCompose(workingId, { force: true });
			timelineComposed = Boolean(composed.upgraded);
		}

		if (!dryRun) {
			stampResult(
				workingId,
				{
					result: resultKind,
					mergedInto: mergedInto || null,
					proposedCount: proposed.length,
					driveDriveFixed,
					cadArtifacts,
					hydrate: hydrate || null,
					timelineComposed,
					at: new Date().toISOString(),
				},
				db,
			);
		}

		return {
			ok: true,
			profileId: workingId,
			slug: workingSlug,
			result: resultKind,
			mergedInto,
			proposed,
			driveDriveFixed,
			hydrate,
			timelineComposed,
		};
	} catch (e) {
		const msg = String((e as Error)?.message || e);
		if (!dryRun) {
			try {
				stampResult(
					workingId,
					{ result: 'error', error: msg.slice(0, 500), at: new Date().toISOString() },
					db,
				);
			} catch {
				/* ignore stamp failure */
			}
		}
		return {
			ok: false,
			profileId: workingId,
			slug: workingSlug,
			result: 'error',
			error: msg,
			driveDriveFixed,
			proposed,
		};
	}
}

/** Convenience: load detail after pass (for smoke logs). */
export function peekProfileBrief(idOrSlug: string): {
	slug: string;
	name: string;
	locs: string[];
	timelineCount: number;
	meta: Record<string, unknown>;
} | null {
	const detail = getProfileDetail(idOrSlug);
	if (!detail?.profile) return null;
	const p = detail.profile;
	return {
		slug: p.slug,
		name: p.name,
		locs: (detail.locations || []).map((l) => String(l.raw || '')),
		timelineCount: (detail.recentTimeline || []).length,
		meta: (p.metadata || {}) as Record<string, unknown>,
	};
}
