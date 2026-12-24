/**
 * 3-tier foreign / subsidiary firm ID fallback.
 *
 * Tier 1 — GLEIF LEI (api.gleif.org) when the firm has no lei: source_id
 * Tier 2 — parent_sec_cik from owned_by parent (or Exhibit-21 metadata) when no own sec_cik
 * Tier 3 — jurisdiction-gated state SOS (TX/OK/…) only when locations/jurisdiction match
 *
 * US-only subsidiaries that already have CIK/CRD/SOS skip these tiers.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { addIdentifier, getProfileDetail, updateProfileFields } from '@/lib/research/profiles/store';
import type { ProfileDetail } from '@/lib/research/profiles/types';

const GLEIF_CORPUS = 'gleif-api';
const PARENT_CIK_CORPUS = 'sec-exhibit-21-rollup';
const GLEIF_TIMEOUT_MS = 12_000;

export type GleifLeiHit = {
	lei: string;
	legalName: string | null;
	jurisdiction: string | null;
	status: string | null;
	registeredAs: string | null;
};

export type ForeignSubIdResolveResult = {
	lei: string | null;
	parentSecCik: string | null;
	skippedTxSos: boolean;
	skippedOkSos: boolean;
	reasons: string[];
	gleifQueried: boolean;
};

function hasScheme(detail: ProfileDetail, scheme: string): boolean {
	const s = scheme.toLowerCase();
	return detail.identifiers.some((i) => String(i.scheme || '').toLowerCase() === s);
}

function hasSourceIdPrefix(detail: ProfileDetail, prefix: string): boolean {
	const p = `${prefix}:`.toLowerCase();
	return detail.identifiers.some(
		(i) =>
			String(i.scheme || '').toLowerCase() === 'source_id' &&
			String(i.value || '').trim().toLowerCase().startsWith(p),
	);
}

function collectJurisdictionHints(detail: ProfileDetail): string {
	const parts: string[] = [];
	parts.push(String(detail.profile.summary || ''));
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	for (const k of ['jurisdiction', 'registryNote', 'registryContext', 'incorporationJurisdiction', 'country']) {
		if (meta[k]) parts.push(String(meta[k]));
	}
	for (const loc of detail.locations || []) {
		parts.push([loc.raw, loc.city, loc.state, loc.country, loc.role].filter(Boolean).join(' '));
	}
	return parts.join('\n').toLowerCase();
}

/** True when evidence suggests Texas formation / qualification / HQ. */
export function firmSuggestsTexasJurisdiction(detail: ProfileDetail): boolean {
	if (hasScheme(detail, 'tx_sos_file') || hasScheme(detail, 'tx_taxpayer')) return true;
	const blob = collectJurisdictionHints(detail);
	if (/\b(?:bahamas|cayman|bvi|british virgin|bermuda|jersey|guernsey|luxembourg|ireland|netherlands|singapore|hong kong|russia|sakhalin)\b/i.test(blob)) {
		// Offshore / foreign primary — only TX if explicitly also TX-qualified
		return /\b(?:texas|tx sos|tx taxpayer|austin,? tx|houston,? tx|dallas,? tx|irving,? tx|spring,? tx)\b/i.test(blob);
	}
	if (/\b(?:texas|\btx\b|austin|houston|dallas|fort worth|irving|spring,? tx)\b/i.test(blob)) return true;
	for (const loc of detail.locations || []) {
		const st = String(loc.state || '').trim().toUpperCase();
		if (st === 'TX' || st === 'TEXAS') return true;
		const c = String(loc.country || '').trim().toUpperCase();
		if ((c === 'US' || c === 'USA' || c === 'UNITED STATES') && /\btx\b|texas/i.test(String(loc.raw || ''))) {
			return true;
		}
	}
	return false;
}

/** True when evidence suggests Oklahoma formation / qualification. */
export function firmSuggestsOklahomaJurisdiction(detail: ProfileDetail): boolean {
	if (hasScheme(detail, 'ok_sos_file')) return true;
	const blob = collectJurisdictionHints(detail);
	if (/\b(?:bahamas|cayman|bvi|bermuda|russia|sakhalin)\b/i.test(blob) && !/\boklahoma|\bok\b/i.test(blob)) {
		return false;
	}
	if (/\boklahoma|\bok sos\b|oklahoma city|tulsa,? ok\b/i.test(blob)) return true;
	for (const loc of detail.locations || []) {
		const st = String(loc.state || '').trim().toUpperCase();
		if (st === 'OK' || st === 'OKLAHOMA') return true;
	}
	return false;
}

/**
 * Query GLEIF for an exact-ish legal name match. Returns null on miss / error.
 * Tries full legal name first, then a stripped form without trailing Limited/Ltd.
 */
export async function lookupGleifLeiByLegalName(
	legalName: string,
	opts: { signal?: AbortSignal } = {},
): Promise<GleifLeiHit | null> {
	const name = String(legalName || '').trim();
	if (name.length < 3) return null;

	const variants = Array.from(
		new Set([
			name,
			name.replace(/\s+/g, ' ').trim(),
			name.replace(/\b(?:limited|ltd\.?|llc|inc\.?|corp\.?|corporation)\s*$/i, '').trim(),
		].filter((v) => v.length >= 3)),
	);

	for (const variant of variants) {
		const url = new URL('https://api.gleif.org/api/v1/lei-records');
		url.searchParams.set('filter[entity.legalName]', variant);
		url.searchParams.set('page[size]', '5');
		try {
			const ctrl = new AbortController();
			const timer = setTimeout(() => ctrl.abort(), GLEIF_TIMEOUT_MS);
			if (opts.signal) {
				if (opts.signal.aborted) ctrl.abort();
				else opts.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
			}
			const res = await fetch(url.toString(), {
				headers: { Accept: 'application/vnd.api+json' },
				signal: ctrl.signal,
			});
			clearTimeout(timer);
			if (!res.ok) continue;
			const body = (await res.json()) as {
				data?: Array<{
					id?: string;
					attributes?: {
						entity?: {
							legalName?: { name?: string } | string;
							jurisdiction?: string;
							status?: string;
							registeredAs?: string;
						};
					};
				}>;
			};
			const rows = body.data || [];
			if (!rows.length) continue;
			const needle = variant.toLowerCase().replace(/[^a-z0-9]+/g, '');
			const best =
				rows.find((r) => {
					const ent = r.attributes?.entity;
					const ln =
						typeof ent?.legalName === 'string'
							? ent.legalName
							: String((ent?.legalName as { name?: string } | undefined)?.name || '');
					const norm = ln.toLowerCase().replace(/[^a-z0-9]+/g, '');
					return norm === needle || norm.includes(needle) || needle.includes(norm);
				}) || rows[0];
			const lei = String(best.id || '').trim().toUpperCase();
			if (!/^[A-Z0-9]{20}$/.test(lei)) continue;
			const ent = best.attributes?.entity;
			const legal =
				typeof ent?.legalName === 'string'
					? ent.legalName
					: String((ent?.legalName as { name?: string } | undefined)?.name || '') || null;
			return {
				lei,
				legalName: legal,
				jurisdiction: ent?.jurisdiction || null,
				status: ent?.status || null,
				registeredAs: ent?.registeredAs || null,
			};
		} catch {
			continue;
		}
	}
	return null;
}

/**
 * Resolve parent SEC CIK from:
 * 1) existing parent_sec_cik identifier
 * 2) metadata.parentSecCik / parentCik / parent_sec_cik
 * 3) owned_by → parent firm that holds sec_cik
 */
export function resolveParentSecCikFromGraph(
	detail: ProfileDetail,
	dbOverride?: DatabaseSync,
): string | null {
	const existing = detail.identifiers.find((i) => String(i.scheme).toLowerCase() === 'parent_sec_cik');
	if (existing?.value) {
		const digits = String(existing.value).replace(/\D/g, '');
		if (digits.length >= 1 && digits.length <= 10) return digits.padStart(10, '0');
	}
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	for (const k of ['parentSecCik', 'parentCik', 'parent_sec_cik', 'parent_cik']) {
		const raw = meta[k];
		if (raw == null) continue;
		const digits = String(raw).replace(/\D/g, '');
		if (digits.length >= 1 && digits.length <= 10) return digits.padStart(10, '0');
	}

	const db = dbOverride ?? getProfilesDb();
	const pid = detail.profile.id;
	const row = db
		.prepare(
			`SELECT pi.value AS parent_cik
       FROM profile_links l
       JOIN profile_identifiers pi ON pi.profile_id = l.to_profile_id
       WHERE l.from_profile_id = ?
         AND lower(l.relation_type) = 'owned_by'
         AND coalesce(l.status, '') NOT IN ('archived', 'rejected')
         AND lower(pi.scheme) = 'sec_cik'
       ORDER BY CASE WHEN l.end_date IS NULL OR trim(l.end_date) = '' THEN 0 ELSE 1 END,
                l.end_date DESC
       LIMIT 1`,
		)
		.get(pid) as { parent_cik?: string } | undefined;
	if (!row?.parent_cik) return null;
	const digits = String(row.parent_cik).replace(/\D/g, '');
	if (digits.length < 1 || digits.length > 10) return null;
	return digits.padStart(10, '0');
}

/**
 * Apply tiers 1–2 (LEI + parent_sec_cik). Tier 3 is a gate helper for callers
 * that already own the TX/OK SOS lookup functions.
 */
export async function resolveForeignSubsidiaryIds(
	profileId: string,
	opts: {
		db?: DatabaseSync;
		/** Skip network GLEIF call (tests / offline). */
		skipGleif?: boolean;
		/** Prefer this legal name for GLEIF (defaults to profile name). */
		legalName?: string | null;
	} = {},
): Promise<ForeignSubIdResolveResult> {
	const reasons: string[] = [];
	const result: ForeignSubIdResolveResult = {
		lei: null,
		parentSecCik: null,
		skippedTxSos: false,
		skippedOkSos: false,
		reasons,
		gleifQueried: false,
	};

	let detail = getProfileDetail(profileId);
	if (!detail) {
		reasons.push('profile_missing');
		return result;
	}
	if (detail.profile.profileType !== 'firm' && detail.profile.profileType !== 'nonprofit') {
		reasons.push('not_firm_or_nonprofit');
		return result;
	}

	const hasOwnCik = hasScheme(detail, 'sec_cik');
	const hasLei = hasSourceIdPrefix(detail, 'lei');
	const hasParentCik = hasScheme(detail, 'parent_sec_cik');

	// Tier 3 gates (callers honor these before TX/OK SOS)
	result.skippedTxSos = !firmSuggestsTexasJurisdiction(detail);
	result.skippedOkSos = !firmSuggestsOklahomaJurisdiction(detail);
	if (result.skippedTxSos) reasons.push('skip_tx_sos_no_jurisdiction');
	if (result.skippedOkSos) reasons.push('skip_ok_sos_no_jurisdiction');

	// Tier 1 — GLEIF LEI
	if (!hasLei && !opts.skipGleif) {
		result.gleifQueried = true;
		const legal =
			opts.legalName ||
			detail.aliases?.find((a) => /legal/i.test(String((a as { aliasKind?: string }).aliasKind || '')))
				?.alias ||
			detail.profile.name;
		const hit = await lookupGleifLeiByLegalName(String(legal));
		if (hit?.lei) {
			addIdentifier(
				{
					profileId,
					scheme: 'source_id',
					value: `lei:${hit.lei}`,
					sourceCorpus: GLEIF_CORPUS,
				},
				opts.db,
			);
			const metaPatch: Record<string, unknown> = { lei: hit.lei };
			if (hit.jurisdiction) metaPatch.gleifJurisdiction = hit.jurisdiction;
			if (hit.legalName) metaPatch.gleifLegalName = hit.legalName;
			updateProfileFields(profileId, { metadata: metaPatch }, opts.db);
			result.lei = hit.lei;
			reasons.push(`lei:${hit.lei}`);
			detail = getProfileDetail(profileId) || detail;
		} else {
			reasons.push('gleif_miss');
		}
	} else if (hasLei) {
		reasons.push('lei_already_present');
	}

	// Tier 2 — parent_sec_cik rollup when no own CIK
	if (!hasOwnCik && !hasParentCik) {
		const parentCik = resolveParentSecCikFromGraph(detail, opts.db);
		if (parentCik) {
			addIdentifier(
				{
					profileId,
					scheme: 'parent_sec_cik',
					value: parentCik,
					sourceCorpus: PARENT_CIK_CORPUS,
				},
				opts.db,
			);
			updateProfileFields(
				profileId,
				{
					metadata: {
						parentSecCik: parentCik,
						parentSecCikSource: 'owned_by_or_metadata',
					},
				},
				opts.db,
			);
			result.parentSecCik = parentCik;
			reasons.push(`parent_sec_cik:${parentCik}`);
		} else {
			reasons.push('parent_sec_cik_unresolved');
		}
	} else if (hasOwnCik) {
		reasons.push('own_sec_cik_present');
	} else {
		reasons.push('parent_sec_cik_already_present');
	}

	return result;
}
