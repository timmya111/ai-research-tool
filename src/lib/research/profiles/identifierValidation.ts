/**
 * Soft identifier validation + bare cross-border remap to source_id.
 * Remap is always on; PROFILES_IDENTIFIER_SOFT_VALIDATE gates warnings only.
 */
import type { IdentifierScheme, ProfileType } from '@/lib/research/profiles/types';

/** Alias source_id prefixes → canonical (dual-read; write promote opt-in). */
export const SCHEME_CANONICAL_MAP: Readonly<Record<string, string>> = {
	'uk-ch': 'uk-companies-house',
	'bg-eik': 'bg-uic',
	'lseg-permid': 'permid',
	bic: 'swift',
	'nys-dos': 'ny-dos',
};

/** Bare scheme tokens that always remap to source_id + canonical prefix. */
const BARE_CROSS_BORDER_TO_PREFIX: Readonly<Record<string, string>> = {
	lei: 'lei',
	duns: 'duns',
	swift: 'swift',
	bic: 'swift',
	giin: 'giin',
	permid: 'permid',
};

export type SoftValidation = {
	/** true ⇒ safe to persist using normalizedValue (and remapped scheme/value if present). */
	ok: boolean;
	normalizedValue: string;
	warnings: string[];
	/** Present when input scheme/value was rewritten to a canonical form. */
	remapped?: { scheme: IdentifierScheme; value: string };
	/** Original scheme token when remapped. */
	remappedFrom?: string;
};

export type SoftValidateOpts = {
	profileType?: ProfileType;
	/** default false — dual-read only; do not rewrite alias prefixes on write */
	promoteAliases?: boolean;
	/** checksum / shape issues become ok:false */
	strict?: boolean;
};

function softWarningsEnabled(): boolean {
	const v = process.env.PROFILES_IDENTIFIER_SOFT_VALIDATE;
	if (v === undefined || v === '') return true;
	return !['0', 'false', 'off', 'no'].includes(String(v).trim().toLowerCase());
}

function pushWarn(warnings: string[], enabled: boolean, msg: string): void {
	if (enabled) warnings.push(msg);
}

export function parseSourceId(value: string): { prefix: string; local: string } | null {
	const raw = String(value || '').trim();
	const idx = raw.indexOf(':');
	if (idx <= 0) return null;
	const prefix = raw.slice(0, idx).trim().toLowerCase();
	const local = raw.slice(idx + 1).trim();
	if (!prefix || !local) return null;
	return { prefix, local };
}

export function encodeSourceId(prefix: string, local: string): string {
	const p = String(prefix || '')
		.trim()
		.toLowerCase()
		.replace(/:_+$/g, '');
	const l = String(local || '').trim();
	return `${p}:${l}`;
}

/** Map alias prefix → canonical; unknown prefixes returned unchanged. */
export function canonicalizeSourceIdPrefix(prefix: string): string {
	const p = String(prefix || '')
		.trim()
		.toLowerCase();
	return SCHEME_CANONICAL_MAP[p] || p;
}

/** True when two source_id values share the same canonical prefix + local (dual-read). */
export function sourceIdsEqualForRead(a: string, b: string): boolean {
	const pa = parseSourceId(a);
	const pb = parseSourceId(b);
	if (!pa || !pb) return false;
	return (
		canonicalizeSourceIdPrefix(pa.prefix) === canonicalizeSourceIdPrefix(pb.prefix) &&
		pa.local.toLowerCase() === pb.local.toLowerCase()
	);
}

/** ISO 17442 / ISO 7064 MOD 97-10 — soft check only. */
export function leiChecksumOk(lei: string): boolean {
	const s = String(lei || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '');
	if (!/^[A-Z0-9]{20}$/.test(s)) return false;
	let expanded = '';
	for (const ch of s) {
		if (ch >= '0' && ch <= '9') expanded += ch;
		else expanded += String(ch.charCodeAt(0) - 55); // A=10 … Z=35
	}
	// mod 97 on big decimal string
	let rest = 0;
	for (const ch of expanded) {
		rest = (rest * 10 + (ch.charCodeAt(0) - 48)) % 97;
	}
	return rest === 1;
}

function normalizeSchemeToken(raw: string): string {
	return String(raw || '')
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '_');
}

function hasCcColonShape(value: string): boolean {
	return /^[a-z]{2}:.+/i.test(value);
}

/** Missing colon but looks like cc + digits, e.g. bg831373560 */
function missingColonCcDigits(value: string): RegExpMatchArray | null {
	return /^([a-z]{2})(\d.+)$/i.exec(value);
}

/** driver_license must be cc|state:value (e.g. us|ok:15192429) */
function hasDriverLicenseShape(value: string): boolean {
	return /^[a-z]{2}\|[a-z0-9]+:.+/i.test(value);
}

export function softValidateIdentifier(
	scheme: IdentifierScheme | string,
	value: string,
	opts?: SoftValidateOpts,
): SoftValidation {
	const warnOn = softWarningsEnabled();
	const promoteAliases = Boolean(opts?.promoteAliases);
	const strict = Boolean(opts?.strict);
	const warnings: string[] = [];

	const rawScheme = String(scheme || '').trim();
	const schemeTok = normalizeSchemeToken(rawScheme);
	let clean = String(value || '').trim();

	if (!clean) {
		return { ok: false, normalizedValue: '', warnings: ['Identifier value is empty'] };
	}

	// --- Always: bare cross-border → source_id + canonical prefix ---
	const barePrefix = BARE_CROSS_BORDER_TO_PREFIX[schemeTok];
	if (barePrefix) {
		// If value already looks like prefix:local, keep local part only once
		const parsed = parseSourceId(clean);
		const local =
			parsed && canonicalizeSourceIdPrefix(parsed.prefix) === barePrefix
				? parsed.local
				: clean.replace(/\s+/g, '');
		const localNorm = barePrefix === 'lei' ? local.toUpperCase() : local;
		const encoded = encodeSourceId(barePrefix, localNorm);
		if (barePrefix === 'lei' && !leiChecksumOk(localNorm)) {
			pushWarn(warnings, warnOn, `LEI checksum failed for "${localNorm}"`);
			if (strict) {
				return {
					ok: false,
					normalizedValue: encoded,
					warnings,
					remapped: { scheme: 'source_id', value: encoded },
					remappedFrom: schemeTok,
				};
			}
		}
		pushWarn(warnings, warnOn, `Remapped bare scheme "${schemeTok}" → source_id ${encoded}`);
		return {
			ok: true,
			normalizedValue: encoded,
			warnings,
			remapped: { scheme: 'source_id', value: encoded },
			remappedFrom: schemeTok,
		};
	}

	// --- source_id path ---
	if (schemeTok === 'source_id') {
		const parsed = parseSourceId(clean);
		if (!parsed) {
			pushWarn(warnings, warnOn, `source_id value missing prefix: "${clean}"`);
			if (strict) return { ok: false, normalizedValue: clean.toLowerCase(), warnings };
			return { ok: true, normalizedValue: clean.toLowerCase().replace(/\s+/g, ''), warnings };
		}

		const canonical = canonicalizeSourceIdPrefix(parsed.prefix);
		let local = parsed.local;
		if (canonical === 'lei') {
			local = local.toUpperCase().replace(/\s+/g, '');
			if (!leiChecksumOk(local)) {
				pushWarn(warnings, warnOn, `LEI checksum failed for "${local}"`);
				if (strict) {
					return {
						ok: false,
						normalizedValue: encodeSourceId(canonical, local),
						warnings,
					};
				}
			}
		}

		if (promoteAliases && canonical !== parsed.prefix) {
			const encoded = encodeSourceId(canonical, local);
			pushWarn(
				warnings,
				warnOn,
				`Promoted alias prefix "${parsed.prefix}:" → "${canonical}:"`,
			);
			return {
				ok: true,
				normalizedValue: encoded,
				warnings,
				remapped: { scheme: 'source_id', value: encoded },
				remappedFrom: `source_id:${parsed.prefix}`,
			};
		}

		// Unknown / infra prefixes: warn only (nbi:, nid:, … stay valid)
		if (!(parsed.prefix in SCHEME_CANONICAL_MAP) && canonical === parsed.prefix) {
			// no registry yet in PR1 — unknown is fine; light warn for empty-ish locals only
		}

		const encoded = encodeSourceId(parsed.prefix, local);
		return { ok: true, normalizedValue: encoded, warnings };
	}

	// --- national_tin / national_id ---
	if (schemeTok === 'national_tin' || schemeTok === 'national_id') {
		const lowered = clean.toLowerCase().replace(/\s+/g, '');
		if (hasCcColonShape(lowered)) {
			return { ok: true, normalizedValue: lowered, warnings };
		}
		const m = missingColonCcDigits(lowered);
		if (m) {
			const normalized = `${m[1].toLowerCase()}:${m[2]}`;
			pushWarn(
				warnings,
				warnOn,
				`${schemeTok} missing ":" separator; normalized "${lowered}" → "${normalized}"`,
			);
			return { ok: true, normalizedValue: normalized, warnings };
		}
		pushWarn(
			warnings,
			warnOn,
			`${schemeTok} should use cc:value (ISO alpha-2); got "${clean}"`,
		);
		if (strict) return { ok: false, normalizedValue: lowered, warnings };
		return { ok: true, normalizedValue: lowered, warnings };
	}

	// --- driver_license: require cc|state:value ---
	if (schemeTok === 'driver_license') {
		const lowered = clean.toLowerCase().replace(/\s+/g, '');
		if (!hasDriverLicenseShape(lowered)) {
			warnings.push(
				'driver_license requires cc|state:value (e.g. us|ok:15192429); bare numbers are rejected',
			);
			return { ok: false, normalizedValue: lowered, warnings };
		}
		return { ok: true, normalizedValue: lowered, warnings };
	}

	// Default: pass through with light normalize
	return {
		ok: true,
		normalizedValue: clean,
		warnings,
	};
}
