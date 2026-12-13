/**
 * Civil PII policy for profile identifiers: conflict-only, never positive
 * corroboration; mask-only on all HTTP / markdown / export surfaces.
 */

import type { ProfileDetail } from '@/lib/research/profiles/types';

/** Disjoint real values block merges; matching values never clear a merge threshold alone. */
export const CONFLICT_ONLY_PII_SCHEMES: ReadonlySet<string> = new Set([
	'us_ssn',
	'us_itin',
	'us_passport',
	'driver_license',
	'national_id',
]);

const SENTINEL_DIGIT_SSN = new Set(['000000000', '111111111', '999999999', '123456789']);

const SENTINEL_TEXT = new Set([
	'pending',
	'n/a',
	'na',
	'none',
	'null',
	'unknown',
	'redacted',
	'masked',
	'tbd',
]);

/** Normalize a PII value for equality / conflict comparison. */
export function normalizePiiForCompare(scheme: string, value: string): string {
	const raw = String(value || '').trim();
	if (scheme === 'us_ssn' || scheme === 'us_itin') {
		return raw.replace(/\D/g, '');
	}
	return raw.toLowerCase().replace(/\s+/g, '');
}

/**
 * Placeholder / masked / too-short PII — neither match nor conflict.
 */
export function isSentinelPiiValue(scheme: string, value: string): boolean {
	const raw = String(value || '').trim();
	if (!raw) return true;
	const lower = raw.toLowerCase();
	if (SENTINEL_TEXT.has(lower)) return true;
	if (/^x{2,}/i.test(raw) || /\*{2,}/.test(raw) || /^•{2,}/.test(raw)) return true;
	if (/^\[?(?:redacted|masked|present|pii)\]?$/i.test(raw)) return true;

	const norm = normalizePiiForCompare(scheme, raw);
	if (!norm) return true;

	if (scheme === 'us_ssn' || scheme === 'us_itin') {
		if (norm.length < 9) return true;
		if (SENTINEL_DIGIT_SSN.has(norm)) return true;
		if (/^(\d)\1{8}$/.test(norm)) return true;
		return false;
	}

	if (scheme === 'us_passport' || scheme === 'driver_license' || scheme === 'national_id') {
		const alnum = norm.replace(/[^a-z0-9]/gi, '');
		if (alnum.length < 4) return true;
		if (/^x+$/i.test(alnum) || /^\*+$/.test(alnum)) return true;
		return false;
	}

	return norm.length < 3;
}

/** Real (non-sentinel) normalized values for a scheme. */
export function realPiiValueSet(scheme: string, values: Iterable<string>): Set<string> {
	const out = new Set<string>();
	for (const v of values) {
		if (isSentinelPiiValue(scheme, v)) continue;
		const n = normalizePiiForCompare(scheme, v);
		if (n) out.add(n);
	}
	return out;
}

/**
 * True when both sides have at least one real PII value for `scheme` and none overlap.
 */
export function piiSchemeValuesConflict(
	scheme: string,
	aValues: Iterable<string>,
	bValues: Iterable<string>,
): boolean {
	if (!CONFLICT_ONLY_PII_SCHEMES.has(scheme)) return false;
	const a = realPiiValueSet(scheme, aValues);
	const b = realPiiValueSet(scheme, bValues);
	if (a.size === 0 || b.size === 0) return false;
	for (const v of a) {
		if (b.has(v)) return false;
	}
	return true;
}

/** Mask a civil PII value (last-4 / presence badge). Never returns raw. */
function maskSensitiveId(scheme: string, value: string): string {
	const raw = String(value || '').trim();
	if (!raw) return '[redacted]';
	if (isSentinelPiiValue(scheme, raw)) {
		return raw.length <= 12 ? raw : `${raw.slice(0, 4)}…`;
	}

	if (scheme === 'us_ssn' || scheme === 'us_itin') {
		const digits = raw.replace(/\D/g, '');
		if (digits.length >= 4) {
			return `***-**-${digits.slice(-4)}`;
		}
		return '[redacted]';
	}

	const alnum = raw.replace(/[^a-zA-Z0-9]/g, '');
	if (alnum.length >= 4) {
		return `***${alnum.slice(-4)}`;
	}
	return '[present]';
}

/** Rationale fragment: scheme + masked last-4 only (never raw/normalized full values). */
export function formatPiiConflictRationale(
	scheme: string,
	leftValues: Iterable<string>,
	rightValues: Iterable<string>,
): string {
	const left = [...leftValues]
		.filter((v) => v && !isSentinelPiiValue(scheme, v))
		.map((v) => maskSensitiveId(scheme, v));
	const right = [...rightValues]
		.filter((v) => v && !isSentinelPiiValue(scheme, v))
		.map((v) => maskSensitiveId(scheme, v));
	const leftBit = left.length ? left.join(', ') : '—';
	const rightBit = right.length ? right.join(', ') : '—';
	return `pii_conflict:${scheme} (${leftBit} vs ${rightBit})`;
}

/**
 * Return identifier copies with CONFLICT_ONLY_PII values masked.
 * Never returns raw PII.
 */
export function redactPiiIdentifiers<
	T extends { scheme: string; value: string; normalizedValue?: string },
>(ids: T[]): T[] {
	const out: T[] = [];
	for (const id of ids) {
		const scheme = String(id.scheme || '').toLowerCase();
		if (!CONFLICT_ONLY_PII_SCHEMES.has(scheme)) {
			out.push(id);
			continue;
		}
		const masked = maskSensitiveId(scheme, id.value);
		out.push({
			...id,
			value: masked,
			...(id.normalizedValue != null
				? { normalizedValue: normalizePiiForCompare(scheme, masked) || masked.toLowerCase() }
				: {}),
		});
	}
	return out;
}

/** Shallow-clone a ProfileDetail with civil PII identifiers masked for HTTP/JSON. */
export function toPublicProfileDetail(detail: ProfileDetail): ProfileDetail {
	return {
		...detail,
		identifiers: redactPiiIdentifiers(detail.identifiers || []),
	};
}

export function isConflictOnlyPiiScheme(scheme: string): boolean {
	return CONFLICT_ONLY_PII_SCHEMES.has(String(scheme || '').toLowerCase());
}
