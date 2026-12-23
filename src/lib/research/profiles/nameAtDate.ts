/**
 * Resolve display name at a point in time from temporal profile_aliases.
 * Time series always join on immutable profile_id / slug; tooltips use name_at_date.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { ensureProfileAliasTemporalColumns } from '@/lib/research/profiles/schema';

export type NameKind =
	| 'legal_current'
	| 'legal_former'
	| 'legal_name'
	| 'dba'
	| 'dba_current'
	| 'dba_former'
	| 'predecessor_merged'
	| 'brand'
	| 'brand_umbrella'
	| 'former_name'
	| 'ticker'
	| 'acronym'
	| 'typo_quarantined'
	| string;

/** Name kinds excluded from name-at-date ranking and ER / autocomplete blocking. */
export const NAME_KIND_QUARANTINED = new Set(['typo_quarantined']);

export type NameAtDate = {
	profileId: string;
	slug: string;
	canonicalName: string;
	nameAtDate: string;
	nameKind: NameKind | null;
	aliasId: string | null;
};

function normalizeAsOf(asOf: string | null | undefined): string | null {
	const raw = String(asOf || '').trim();
	if (!raw) return null;
	// Accept YYYY, YYYY-MM, YYYY-MM-DD — pad for lexicographic compare against valid_from/to.
	if (/^\d{4}$/.test(raw)) return `${raw}-12-31`;
	if (/^\d{4}-\d{2}$/.test(raw)) return `${raw}-28`;
	if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
	return raw.slice(0, 10);
}

function boundStart(v: string | null | undefined): string {
	const raw = String(v || '').trim();
	if (!raw) return '0000-01-01';
	if (/^\d{4}$/.test(raw)) return `${raw}-01-01`;
	if (/^\d{4}-\d{2}$/.test(raw)) return `${raw}-01`;
	return raw.slice(0, 10);
}

function boundEnd(v: string | null | undefined): string {
	const raw = String(v || '').trim();
	if (!raw) return '9999-12-31';
	if (/^\d{4}$/.test(raw)) return `${raw}-12-31`;
	if (/^\d{4}-\d{2}$/.test(raw)) return `${raw}-28`;
	return raw.slice(0, 10);
}

export function resolveNameAtDate(
	profileIdOrSlug: string,
	asOfDate: string | null | undefined,
	dbOverride?: DatabaseSync,
): NameAtDate | null {
	const db = dbOverride ?? getProfilesDb();
	try {
		ensureProfileAliasTemporalColumns(db);
	} catch {
		/* columns may already exist */
	}

	const profile = db
		.prepare(
			`SELECT id, slug, name FROM profiles WHERE id = ? OR slug = ? LIMIT 1`,
		)
		.get(profileIdOrSlug, profileIdOrSlug) as
		| { id?: string; slug?: string; name?: string }
		| undefined;
	if (!profile?.id) return null;

	const asOf = normalizeAsOf(asOfDate);
	const canonical = String(profile.name || '').trim() || String(profile.slug || '');

	if (!asOf) {
		return {
			profileId: String(profile.id),
			slug: String(profile.slug || ''),
			canonicalName: canonical,
			nameAtDate: canonical,
			nameKind: null,
			aliasId: null,
		};
	}

	const aliases = db
		.prepare(
			`
    SELECT id, alias, name_kind, valid_from, valid_to, alias_kind, confidence
    FROM profile_aliases
    WHERE profile_id = ?
      AND coalesce(alias_kind, '') NOT IN ('slug', 'crd', 'cik', 'ein', 'domain', 'handle')
      AND lower(coalesce(name_kind, '')) NOT IN ('typo_quarantined')
    ORDER BY confidence DESC, alias ASC
  `,
		)
		.all(String(profile.id)) as Array<{
		id?: string;
		alias?: string;
		name_kind?: string | null;
		valid_from?: string | null;
		valid_to?: string | null;
		alias_kind?: string | null;
		confidence?: number;
	}>;

	const inWindow = aliases.filter((a) => {
		if (NAME_KIND_QUARANTINED.has(String(a.name_kind || '').toLowerCase())) return false;
		const from = boundStart(a.valid_from);
		const to = boundEnd(a.valid_to);
		return asOf >= from && asOf <= to;
	});

	// Prefer explicit name_kind / former_name with temporal bounds over unbounded.
	const ranked = [...inWindow].sort((a, b) => {
		const aBounded = a.valid_from || a.valid_to ? 0 : 1;
		const bBounded = b.valid_from || b.valid_to ? 0 : 1;
		if (aBounded !== bBounded) return aBounded - bBounded;
		const kindScore = (k: string | null | undefined) => {
			const t = String(k || '').toLowerCase();
			if (t === 'legal_current' || t === 'legal_name') return 0;
			if (t === 'legal_former' || t === 'former_name' || t === 'predecessor_merged') return 1;
			if (t === 'dba_current' || t === 'dba' || t === 'dba_former' || t === 'brand' || t === 'brand_umbrella')
				return 2;
			return 3;
		};
		const ks = kindScore(a.name_kind || a.alias_kind) - kindScore(b.name_kind || b.alias_kind);
		if (ks !== 0) return ks;
		return (Number(b.confidence) || 0) - (Number(a.confidence) || 0);
	});

	const best = ranked[0];
	if (best?.alias) {
		return {
			profileId: String(profile.id),
			slug: String(profile.slug || ''),
			canonicalName: canonical,
			nameAtDate: String(best.alias).trim(),
			nameKind: (best.name_kind || best.alias_kind || null) as NameKind | null,
			aliasId: best.id ? String(best.id) : null,
		};
	}

	return {
		profileId: String(profile.id),
		slug: String(profile.slug || ''),
		canonicalName: canonical,
		nameAtDate: canonical,
		nameKind: null,
		aliasId: null,
	};
}

/** Attach name_at_date onto each row using row[dateKey]. */
export function attachNameAtDateToRows<T extends Record<string, unknown>>(
	profileIdOrSlug: string,
	rows: T[],
	dateKey: string,
	dbOverride?: DatabaseSync,
): Array<T & { name_at_date: string; name_kind: string | null }> {
	const db = dbOverride ?? getProfilesDb();
	return rows.map((row) => {
		const resolved = resolveNameAtDate(profileIdOrSlug, String(row[dateKey] ?? ''), db);
		return {
			...row,
			name_at_date: resolved?.nameAtDate || resolved?.canonicalName || '',
			name_kind: resolved?.nameKind ?? null,
		};
	});
}
