/**
 * Mainland China Unified Social Credit Code (USCC / USCI / 统一社会信用代码).
 * National standard GB 32100-2015 — 18 characters with mod-31 checksum.
 *
 * Live encode: `source_id` value `cn-uscc:{18}` (see global-identifier-taxonomy).
 * Hong Kong / Macau / Taiwan do not use USCC — use `hk-cr:` / `hk-brn:` instead.
 */

/** Alphabet excluding I, O, S, V, Z (visual confusion with 1, 0, 5, U/2, 2). */
export const USCC_CHARS = '0123456789ABCDEFGHJKLMNPQRTUWXY';

const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28] as const;

const USCC_BODY_RE = /^[0-9A-HJ-NPQRTUWXY]{18}$/;

/** Strip optional `cn-uscc:` / `uscc:` prefix and whitespace. */
export function stripUsccPrefix(raw: string): string {
	return String(raw || '')
		.trim()
		.replace(/^(?:cn[-_]?uscc|uscc|usci)\s*[:=]?\s*/i, '')
		.replace(/\s+/g, '')
		.toUpperCase();
}

/**
 * Mod-31 checksum validation for an 18-character USCC.
 * Returns false for wrong length, illegal characters, or bad check digit.
 */
export function isValidChineseUSCC(raw: string): boolean {
	const code = stripUsccPrefix(raw);
	if (!USCC_BODY_RE.test(code)) return false;
	let sum = 0;
	for (let i = 0; i < 17; i++) {
		const val = USCC_CHARS.indexOf(code[i]!);
		if (val < 0) return false;
		sum += val * USCC_WEIGHTS[i]!;
	}
	const checkIndex = (31 - (sum % 31)) % 31;
	return code[17] === USCC_CHARS[checkIndex];
}

/** Registry class from positions 1–2 (e.g. `91` = SAMR enterprise). */
export function usccRegistryClass(raw: string): string | null {
	const code = stripUsccPrefix(raw);
	if (!isValidChineseUSCC(code)) return null;
	return code.slice(0, 2);
}

/** GB/T 2260 admin division from positions 3–8 (e.g. `440300` = Shenzhen). */
export function usccAdminDivision(raw: string): string | null {
	const code = stripUsccPrefix(raw);
	if (!isValidChineseUSCC(code)) return null;
	return code.slice(2, 8);
}

/**
 * Canonical `source_id` encode for a validated USCC.
 * Returns null when the checksum fails.
 */
export function encodeChineseUsccSourceId(raw: string): string | null {
	const code = stripUsccPrefix(raw);
	if (!isValidChineseUSCC(code)) return null;
	return `cn-uscc:${code}`;
}

/** True when a `source_id` value explicitly claims a Mainland USCC prefix. */
export function isCnUsccSourceId(value: string): boolean {
	return /^(?:cn-uscc|uscc|usci)\s*:/i.test(String(value || '').trim());
}
