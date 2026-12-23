/**
 * Typed firm-name history on profile_aliases (Phase 1: BrokerCheck firm path).
 *
 * Diff-on-ingest: never clobber legal_current; close valid_to and insert legal_former.
 * Quarantine OCR/edit-distance typos; fence predecessor_merged when a peer firm exists.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { levenshtein } from '@/lib/research/profiles/identity';
import { normalizeText } from '@/lib/research/profiles/normalize';
import { ensureProfileAliasTemporalColumns } from '@/lib/research/profiles/schema';
import {
	addAlias,
	updateProfileFields,
	upsertProfileLink,
} from '@/lib/research/profiles/store';
import type { AliasKind, FirmNameKind } from '@/lib/research/profiles/types';

/** Known OCR / fat-finger token replacements (raw → corrected token). */
export const FIRM_NAME_OCR_TOKEN_MAP: Record<string, string> = {
	COPP: 'CORP',
	SECIRITIES: 'SECURITIES',
	SECURITES: 'SECURITIES',
	INCORPORTED: 'INCORPORATED',
	INCORPOATED: 'INCORPORATED',
	LIMTED: 'LIMITED',
};

export type FirmNameHistoryInput = {
	profileId: string;
	legalName: string;
	otherNames?: string[] | null;
	/** Filing / crawl / snapshot date (ISO). Used as valid_from / valid_to bounds. */
	snapshotDate?: string | null;
	sourceCorpus: string;
	/** When true, skip profiles.name rewrite on legal change (default false). */
	skipCanonicalRename?: boolean;
};

export type FirmNameHistoryResult = {
	profileId: string;
	snapshotHash: string;
	skippedUnchanged: boolean;
	legalClosed: number;
	legalOpened: number;
	otherAdded: number;
	quarantined: number;
	predecessorsLinked: number;
	notes: string[];
};

type AliasRow = {
	id: string;
	alias: string;
	normalized_alias: string;
	alias_kind: string | null;
	name_kind: string | null;
	valid_from: string | null;
	valid_to: string | null;
	confidence: number | null;
};

function cleanName(raw: string): string {
	return String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
}

function asIsoDay(raw: string | null | undefined): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
	if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
	if (/^\d{4}$/.test(s)) return `${s}-01-01`;
	return null;
}

function snapshotHash(legalName: string, otherNames: string[]): string {
	const payload = JSON.stringify({
		legal: cleanName(legalName).toUpperCase(),
		other: [...otherNames].map((n) => cleanName(n).toUpperCase()).sort(),
	});
	return createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

/** Normalize for typo / equality compares (strip punctuation, upper). */
export function normalizeFirmNameKey(name: string): string {
	return String(name || '')
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * True when `raw` looks like an OCR/edit-distance typo of `known` (or of a known OCR map hit).
 * Pure helper — no DB.
 */
export function isFirmNameTypoVariant(raw: string, knownNames: string[]): {
	isTypo: boolean;
	reason: string | null;
	suggested: string | null;
} {
	const rawKey = normalizeFirmNameKey(raw);
	if (rawKey.length < 4) return { isTypo: false, reason: null, suggested: null };

	const rawTokens = rawKey.split(' ').filter(Boolean);
	for (let i = 0; i < rawTokens.length; i++) {
		const tok = rawTokens[i];
		const mapped = FIRM_NAME_OCR_TOKEN_MAP[tok];
		if (mapped && mapped !== tok) {
			const suggestedTokens = [...rawTokens];
			suggestedTokens[i] = mapped;
			return {
				isTypo: true,
				reason: `ocr_token:${tok}->${mapped}`,
				suggested: suggestedTokens.join(' '),
			};
		}
	}

	const knownKeys = knownNames.map(normalizeFirmNameKey).filter((k) => k.length >= 8);
	for (const known of knownKeys) {
		if (rawKey === known) return { isTypo: false, reason: null, suggested: null };
		if (Math.abs(rawKey.length - known.length) > 2) continue;
		const dist = levenshtein(rawKey, known);
		if (dist === 1 && Math.min(rawKey.length, known.length) >= 8) {
			return { isTypo: true, reason: `edit_distance_1_vs:${known}`, suggested: known };
		}
		// Token-level: single token edit-distance 1 against a known long token
		const knownToks = known.split(' ').filter((t) => t.length >= 8);
		for (const rt of rawTokens) {
			if (rt.length < 8) continue;
			for (const kt of knownToks) {
				if (levenshtein(rt, kt) === 1 && rt !== kt) {
					return {
						isTypo: true,
						reason: `token_edit_1:${rt}->${kt}`,
						suggested: known,
					};
				}
			}
		}
	}

	return { isTypo: false, reason: null, suggested: null };
}

/**
 * Classify a BrokerCheck otherName relative to the current legal name.
 * Pure helper — peer firm lookup is separate.
 */
export function classifyOtherFirmName(
	raw: string,
	legalName: string,
	opts?: { isPredecessorPeer?: boolean },
): { aliasKind: AliasKind; nameKind: FirmNameKind; confidence: number } {
	if (opts?.isPredecessorPeer) {
		return { aliasKind: 'former_name', nameKind: 'predecessor_merged', confidence: 0.9 };
	}
	const typo = isFirmNameTypoVariant(raw, [legalName]);
	if (typo.isTypo) {
		return { aliasKind: 'other_name', nameKind: 'typo_quarantined', confidence: 0.35 };
	}
	// Marketing / wealth / private-client style → DBA; otherwise legal_former on same charter.
	const key = normalizeFirmNameKey(raw);
	const marketing =
		/\b(WEALTH|PRIVATE CLIENT|PRIVATE WEALTH|INVESTMENT SERVICES|ADVISOR SERVICES|ADVISORY)\b/.test(
			key,
		) && !/\b(INC|LLC|LLP|CORP|CORPORATION|CO|LTD|LP|PLC|NA|N A)\b/.test(key);
	if (marketing) {
		return { aliasKind: 'dba', nameKind: 'dba_former', confidence: 0.92 };
	}
	return { aliasKind: 'former_name', nameKind: 'legal_former', confidence: 0.95 };
}

function listAliases(profileId: string, db: DatabaseSync): AliasRow[] {
	return db
		.prepare(
			`
    SELECT id, alias, normalized_alias, alias_kind, name_kind, valid_from, valid_to, confidence
    FROM profile_aliases
    WHERE profile_id = ?
  `,
		)
		.all(profileId) as AliasRow[];
}

function findOpenLegalCurrent(rows: AliasRow[], canonicalNorm: string): AliasRow | null {
	const typed = rows.find(
		(r) =>
			String(r.name_kind || '') === 'legal_current' &&
			(r.valid_to == null || String(r.valid_to).trim() === ''),
	);
	if (typed) return typed;
	// Legacy: unbounded alias_kind=name matching canonical
	const legacy = rows.find(
		(r) =>
			String(r.alias_kind || '') === 'name' &&
			(!r.name_kind || r.name_kind === 'legal_name' || r.name_kind === 'legal_current') &&
			(r.valid_to == null || String(r.valid_to).trim() === '') &&
			normalizeText(r.alias) === canonicalNorm,
	);
	return legacy || null;
}

function closeAliasValidTo(aliasId: string, validTo: string, db: DatabaseSync): void {
	db.prepare(`UPDATE profile_aliases SET valid_to = ? WHERE id = ? AND (valid_to IS NULL OR trim(valid_to) = '')`).run(
		validTo,
		aliasId,
	);
}

function setAliasNameKind(
	aliasId: string,
	nameKind: string,
	opts: { validFrom?: string | null; validTo?: string | null; confidence?: number | null },
	db: DatabaseSync,
): void {
	db.prepare(
		`
    UPDATE profile_aliases
    SET name_kind = ?,
        valid_from = COALESCE(?, valid_from),
        valid_to = CASE WHEN ? IS NOT NULL THEN ? ELSE valid_to END,
        confidence = COALESCE(?, confidence)
    WHERE id = ?
  `,
	).run(
		nameKind,
		opts.validFrom ?? null,
		opts.validTo ?? null,
		opts.validTo ?? null,
		opts.confidence ?? null,
		aliasId,
	);
}

function findPeerFirmByExactName(
	name: string,
	excludeProfileId: string,
	db: DatabaseSync,
): { id: string; slug: string; name: string } | null {
	const norm = normalizeText(name);
	if (norm.length < 4) return null;
	const byName = db
		.prepare(
			`
    SELECT id, slug, name FROM profiles
    WHERE profile_type = 'firm' AND id != ? AND normalized_name = ?
    LIMIT 1
  `,
		)
		.get(excludeProfileId, norm) as { id?: string; slug?: string; name?: string } | undefined;
	if (byName?.id) {
		return { id: String(byName.id), slug: String(byName.slug || ''), name: String(byName.name || '') };
	}
	const byAlias = db
		.prepare(
			`
    SELECT p.id, p.slug, p.name
    FROM profile_aliases pa
    JOIN profiles p ON p.id = pa.profile_id
    WHERE p.profile_type = 'firm'
      AND p.id != ?
      AND pa.normalized_alias = ?
      AND lower(coalesce(pa.name_kind, '')) NOT IN ('typo_quarantined')
      AND coalesce(pa.alias_kind, '') NOT IN ('slug', 'crd', 'ticker', 'cik', 'ein')
    LIMIT 1
  `,
		)
		.get(excludeProfileId, norm) as { id?: string; slug?: string; name?: string } | undefined;
	if (byAlias?.id) {
		return { id: String(byAlias.id), slug: String(byAlias.slug || ''), name: String(byAlias.name || '') };
	}
	return null;
}

/**
 * Upsert typed firm-name history from a BrokerCheck (or similar) snapshot.
 */
export function upsertFirmNameHistory(
	input: FirmNameHistoryInput,
	dbOverride?: DatabaseSync,
): FirmNameHistoryResult {
	const db = dbOverride ?? getProfilesDb();
	try {
		ensureProfileAliasTemporalColumns(db);
	} catch {
		/* already migrated */
	}

	const legalName = cleanName(input.legalName);
	const snapshotDate = asIsoDay(input.snapshotDate) || asIsoDay(new Date().toISOString());
	const otherRaw = (input.otherNames || [])
		.map(cleanName)
		.filter((n) => n.length >= 3);
	const otherUnique = [...new Set(otherRaw)];
	const hash = snapshotHash(legalName, otherUnique);
	const notes: string[] = [];
	const result: FirmNameHistoryResult = {
		profileId: input.profileId,
		snapshotHash: hash,
		skippedUnchanged: false,
		legalClosed: 0,
		legalOpened: 0,
		otherAdded: 0,
		quarantined: 0,
		predecessorsLinked: 0,
		notes,
	};

	const profile = db
		.prepare(`SELECT id, name, normalized_name, metadata_json, profile_type FROM profiles WHERE id = ?`)
		.get(input.profileId) as
		| {
				id?: string;
				name?: string;
				normalized_name?: string;
				metadata_json?: string;
				profile_type?: string;
		  }
		| undefined;
	if (!profile?.id || profile.profile_type !== 'firm') {
		notes.push('skip: not a firm profile');
		return result;
	}

	let meta: Record<string, unknown> = {};
	try {
		meta = JSON.parse(profile.metadata_json || '{}') as Record<string, unknown>;
	} catch {
		meta = {};
	}
	if (
		meta.firmNameSnapshotHash === hash &&
		Array.isArray(meta.firmNameHistoryCorpora) &&
		(meta.firmNameHistoryCorpora as string[]).includes(input.sourceCorpus)
	) {
		result.skippedUnchanged = true;
		notes.push('snapshot hash unchanged — idempotent skip');
		return result;
	}

	if (!legalName) {
		notes.push('skip: empty legalName');
		return result;
	}

	const canonicalNorm = normalizeText(String(profile.name || ''));
	const incomingNorm = normalizeText(legalName);
	const rows = listAliases(input.profileId, db);
	const openLegal = findOpenLegalCurrent(rows, canonicalNorm);

	// Diff legal name
	if (incomingNorm && incomingNorm !== canonicalNorm) {
		const closeDate = snapshotDate || new Date().toISOString().slice(0, 10);
		if (openLegal?.id) {
			closeAliasValidTo(openLegal.id, closeDate, db);
			setAliasNameKind(
				openLegal.id,
				'legal_former',
				{ validTo: closeDate, confidence: 0.95 },
				db,
			);
			// Ensure alias_kind is former_name for closed legal
			db.prepare(`UPDATE profile_aliases SET alias_kind = 'former_name' WHERE id = ?`).run(openLegal.id);
			result.legalClosed += 1;
			notes.push(`closed legal_current → legal_former: ${openLegal.alias}`);
		} else if (canonicalNorm) {
			// No open legal_current row — insert former from prior profiles.name
			const addedFormer = addAlias(
				{
					profileId: input.profileId,
					alias: String(profile.name || '').trim(),
					aliasKind: 'former_name',
					nameKind: 'legal_former',
					validTo: closeDate,
					confidence: 0.9,
					sourceCorpus: input.sourceCorpus,
				},
				db,
			);
			if (addedFormer) {
				result.legalClosed += 1;
				notes.push(`inserted legal_former from prior profiles.name: ${profile.name}`);
			}
		}

		if (!input.skipCanonicalRename) {
			updateProfileFields(input.profileId, { name: legalName }, db, {
				sourceCorpus: input.sourceCorpus,
			});
		}

		const addedCurrent = addAlias(
			{
				profileId: input.profileId,
				alias: legalName,
				aliasKind: 'name',
				nameKind: 'legal_current',
				validFrom: snapshotDate,
				confidence: 0.99,
				sourceCorpus: input.sourceCorpus,
			},
			db,
		);
		if (addedCurrent) result.legalOpened += 1;
		else {
			// Row may exist as self-canonical reject — stamp name_kind on matching name row
			const existing = listAliases(input.profileId, db).find(
				(r) => normalizeText(r.alias) === incomingNorm && String(r.alias_kind || '') === 'name',
			);
			if (existing) {
				setAliasNameKind(
					existing.id,
					'legal_current',
					{ validFrom: snapshotDate, validTo: null, confidence: 0.99 },
					db,
				);
				db.prepare(`UPDATE profile_aliases SET valid_to = NULL WHERE id = ?`).run(existing.id);
				result.legalOpened += 1;
			}
		}
		notes.push(`opened legal_current: ${legalName}`);
	} else {
		// Same legal — ensure legal_current typing on open row / create stamp
		if (openLegal?.id) {
			if (String(openLegal.name_kind || '') !== 'legal_current') {
				setAliasNameKind(openLegal.id, 'legal_current', { confidence: 0.99 }, db);
				notes.push(`stamped existing name row as legal_current: ${openLegal.alias}`);
			}
		} else {
			const added = addAlias(
				{
					profileId: input.profileId,
					alias: legalName,
					aliasKind: 'name',
					nameKind: 'legal_current',
					validFrom: snapshotDate,
					confidence: 0.99,
					sourceCorpus: input.sourceCorpus,
				},
				db,
			);
			// addAlias rejects self-canonical — stamp any existing name row
			if (!added) {
				const existing = listAliases(input.profileId, db).find(
					(r) =>
						normalizeText(r.alias) === incomingNorm &&
						['name', 'legal_name'].includes(String(r.alias_kind || 'name')),
				);
				if (existing) {
					setAliasNameKind(existing.id, 'legal_current', { validFrom: snapshotDate, confidence: 0.99 }, db);
				} else {
					// Insert via raw SQL for the legal_current stamp of canonical name
					const id = randomUUID();
					db.prepare(
						`
            INSERT OR IGNORE INTO profile_aliases(
              id, profile_id, alias, normalized_alias, alias_kind, confidence, source_corpus,
              valid_from, valid_to, name_kind
            ) VALUES (?, ?, ?, ?, 'name', 0.99, ?, ?, NULL, 'legal_current')
          `,
					).run(id, input.profileId, legalName, incomingNorm, input.sourceCorpus, snapshotDate);
					result.legalOpened += 1;
					notes.push(`raw-inserted legal_current stamp for canonical name`);
				}
			} else {
				result.legalOpened += 1;
			}
		}
	}

	const effectiveLegal = incomingNorm ? legalName : String(profile.name || '');
	const knownForTypo = [
		effectiveLegal,
		...listAliases(input.profileId, db)
			.filter((r) => String(r.name_kind || '') !== 'typo_quarantined')
			.map((r) => r.alias),
	];

	const existingNorms = new Set(
		listAliases(input.profileId, db).map((r) => normalizeText(r.alias)),
	);
	existingNorms.add(normalizeText(effectiveLegal));

	for (const alt of otherUnique) {
		if (normalizeText(alt) === normalizeText(effectiveLegal)) continue;

		const peer = findPeerFirmByExactName(alt, input.profileId, db);
		const typo = isFirmNameTypoVariant(alt, knownForTypo);
		const classified = classifyOtherFirmName(alt, effectiveLegal, {
			isPredecessorPeer: Boolean(peer) && !typo.isTypo,
		});
		if (typo.isTypo) {
			classified.aliasKind = 'other_name';
			classified.nameKind = 'typo_quarantined';
			classified.confidence = 0.35;
		}

		const altNorm = normalizeText(alt);
		if (existingNorms.has(altNorm)) {
			// Retype existing row if still untyped / wrong class
			const existing = listAliases(input.profileId, db).find((r) => normalizeText(r.alias) === altNorm);
			if (existing && String(existing.name_kind || '') !== classified.nameKind) {
				setAliasNameKind(
					existing.id,
					classified.nameKind,
					{ confidence: classified.confidence },
					db,
				);
				if (classified.aliasKind && String(existing.alias_kind || '') !== classified.aliasKind) {
					db.prepare(`UPDATE profile_aliases SET alias_kind = ? WHERE id = ?`).run(
						classified.aliasKind,
						existing.id,
					);
				}
				if (classified.nameKind === 'typo_quarantined') result.quarantined += 1;
				notes.push(`retyped existing alias → ${classified.nameKind}: ${alt}`);
			}
			if (peer && classified.nameKind === 'predecessor_merged') {
				upsertProfileLink(
					{
						fromProfileId: peer.id,
						toProfileId: input.profileId,
						relationType: 'business_tie',
						roleLabel: 'PREDECESSOR_OF / MERGED_INTO',
						status: 'verified',
						confidence: 0.85,
						angle: 'corporate',
						sourceCorpus: input.sourceCorpus,
						evidenceNote: `BrokerCheck otherName "${alt}" matches peer firm ${peer.slug} — charter boundary preserved`,
						dedupeHint: `firm-name-history:predecessor:${peer.id}->${input.profileId}`,
						tenureStatus: 'historical',
					},
					db,
				);
				result.predecessorsLinked += 1;
				notes.push(`PREDECESSOR_OF edge (retype path): ${peer.slug} → profile`);
			}
			continue;
		}

		const added = addAlias(
			{
				profileId: input.profileId,
				alias: alt,
				aliasKind: classified.aliasKind,
				nameKind: classified.nameKind,
				confidence: classified.confidence,
				sourceCorpus: input.sourceCorpus,
			},
			db,
		);
		if (added) {
			existingNorms.add(altNorm);
			if (classified.nameKind === 'typo_quarantined') result.quarantined += 1;
			else result.otherAdded += 1;
			notes.push(`added ${classified.nameKind}: ${alt}${typo.reason ? ` (${typo.reason})` : ''}`);
		}

		if (peer && classified.nameKind === 'predecessor_merged') {
			upsertProfileLink(
				{
					fromProfileId: peer.id,
					toProfileId: input.profileId,
					relationType: 'business_tie',
					roleLabel: 'PREDECESSOR_OF / MERGED_INTO',
					status: 'verified',
					confidence: 0.85,
					angle: 'corporate',
					sourceCorpus: input.sourceCorpus,
					evidenceNote: `BrokerCheck otherName "${alt}" matches peer firm ${peer.slug} — charter boundary preserved`,
					dedupeHint: `firm-name-history:predecessor:${peer.id}->${input.profileId}`,
					tenureStatus: 'historical',
				},
				db,
			);
			result.predecessorsLinked += 1;
			notes.push(`PREDECESSOR_OF edge: ${peer.slug} → profile`);
		}
	}

	const corpora = Array.isArray(meta.firmNameHistoryCorpora)
		? (meta.firmNameHistoryCorpora as string[])
		: [];
	if (!corpora.includes(input.sourceCorpus)) corpora.push(input.sourceCorpus);
	updateProfileFields(
		input.profileId,
		{
			metadata: {
				firmNameSnapshotAt: snapshotDate || new Date().toISOString().slice(0, 10),
				firmNameSnapshotHash: hash,
				firmNameHistoryCorpora: corpora,
				firmNameHistoryAt: new Date().toISOString(),
			},
		},
		db,
		{ sourceCorpus: input.sourceCorpus },
	);

	return result;
}
