/**
 * Strong identity anchors for disambiguation and deepen-search.
 *
 * Once a profile has CRD / CIK / ticker / EIN / full street address (etc.),
 * later web searches should key on those IDs and drop name-only hits.
 */

import type { ProfileDetail } from '@/lib/research/profiles/types';

export type StrongAnchorKind =
	| 'finra_crd'
	| 'sec_cik'
	| 'irs_ein'
	| 'ticker'
	| 'bd_sec_file'
	| 'ia_sec_file'
	| 'street_address'
	| 'firm_crd';

export type StrongAnchor = {
	kind: StrongAnchorKind;
	/** Canonical value used in queries (e.g. CIK zero-padded, ticker upper). */
	value: string;
	/** Loose tokens that count as a match in title/URL/snippet/body. */
	matchTokens: string[];
	/** Short label for prompts / logs. */
	label: string;
	/** Higher = stronger for deepen priority. */
	priority: number;
};

const STREET_RE =
	/\b(\d{1,6}\s+(?:(?:FM|RM|CR|SH|RR|US\s+Hwy\.?|State\s+Hwy\.?|Hwy\.?|Highway|Loop|County\s+Rd\.?)\s+\d+[A-Za-z]?|(?:[NSEW]\.?\s+)?[A-Za-z0-9.\s'-]{2,42}?(?:St\.?|Street|Ave\.?|Avenue|Blvd\.?|Boulevard|Dr\.?|Drive|Rd\.?|Road|Ln\.?|Lane|Way|Pkwy\.?|Parkway|Hwy\.?|Highway|Pl\.?|Place|Ct\.?|Court|M-\d+))(?:,?\s+(?:Suite|Ste\.?|Unit|Bldg\.?|Floor|Fl\.?|#)\s*[A-Za-z0-9-]+)?,\s*[A-Za-z.\s'-]{2,40},\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\s+\d{5}(?:-\d{4})?)\b/gi;

function uniqAnchors(anchors: StrongAnchor[]): StrongAnchor[] {
	const seen = new Set<string>();
	const out: StrongAnchor[] = [];
	for (const a of anchors) {
		const key = `${a.kind}:${a.value.toLowerCase()}`;
		if (!a.value || seen.has(key)) continue;
		seen.add(key);
		out.push(a);
	}
	return out.sort((a, b) => b.priority - a.priority);
}

function digitsOnly(v: string): string {
	return String(v || '').replace(/\D/g, '');
}

function normalizeCik(raw: string): string | null {
	const d = digitsOnly(raw);
	if (!d || d.length > 10) return null;
	return d.padStart(10, '0');
}

function isFullStreetAddress(raw: string): boolean {
	const s = String(raw || '').trim();
	if (s.length < 16) return false;
	if (!/^\d{1,6}\s+\S/.test(s)) return false;
	if (!/\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/.test(s)) {
		return false;
	}
	if (!/\b\d{5}(?:-\d{4})?\b/.test(s)) return false;
	return /(?:St\.?|Street|Ave\.?|Avenue|Blvd\.?|Boulevard|Dr\.?|Drive|Rd\.?|Road|Ln\.?|Lane|Way|Pkwy\.?|Parkway|Hwy\.?|Highway|Pl\.?|Place|Ct\.?|Court|M-\d+|FM\s+\d+)/i.test(
		s,
	);
}

function streetMatchTokens(addr: string): string[] {
	const tokens = [addr];
	const m = addr.match(/^(\d{1,6}\s+[^,]+)/);
	if (m?.[1]) tokens.push(m[1].trim());
	const zip = addr.match(/\b(\d{5})(?:-\d{4})?\b/);
	if (zip?.[1]) tokens.push(zip[1]);
	return [...new Set(tokens.filter((t) => t.length >= 5))];
}

/** Collect strong anchors already on the profile (identifiers, metadata, locations, employment). */
export function collectStrongAnchors(detail: ProfileDetail): StrongAnchor[] {
	const anchors: StrongAnchor[] = [];
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;

	const pushCrd = (raw: string | null | undefined, kind: 'finra_crd' | 'firm_crd', label: string, priority: number) => {
		const d = digitsOnly(String(raw || ''));
		if (d.length < 3) return;
		anchors.push({
			kind,
			value: d,
			matchTokens: [d, `CRD ${d}`, `CRD#${d}`, `CRD #${d}`],
			label,
			priority,
		});
	};

	for (const id of detail.identifiers || []) {
		const scheme = String(id.scheme || '');
		const value = String(id.value || '').trim();
		if (!value) continue;
		if (scheme === 'finra_crd') pushCrd(value, 'finra_crd', `FINRA CRD #${digitsOnly(value)}`, 100);
		else if (scheme === 'sec_cik') {
			const cik = normalizeCik(value);
			if (cik) {
				anchors.push({
					kind: 'sec_cik',
					value: cik,
					matchTokens: [cik, cik.replace(/^0+/, ''), `CIK ${cik}`, `CIK${cik}`],
					label: `SEC CIK ${cik}`,
					priority: 95,
				});
			}
		} else if (scheme === 'irs_ein') {
			const ein = value.includes('-') ? value : value.replace(/^(\d{2})(\d{7})$/, '$1-$2');
			const bare = digitsOnly(ein);
			if (bare.length === 9) {
				anchors.push({
					kind: 'irs_ein',
					value: ein,
					matchTokens: [ein, bare, `EIN ${ein}`],
					label: `EIN ${ein}`,
					priority: 90,
				});
			}
		} else if (scheme === 'ticker') {
			const t = value.toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
			if (t.length >= 1 && t.length <= 6) {
				anchors.push({
					kind: 'ticker',
					value: t,
					matchTokens: [t, `NYSE:${t}`, `NASDAQ:${t}`, `$${t}`],
					label: `Ticker ${t}`,
					priority: 88,
				});
			}
		}
	}

	if (meta.finraCrd != null) pushCrd(String(meta.finraCrd), 'finra_crd', `FINRA CRD #${digitsOnly(String(meta.finraCrd))}`, 100);
	const isPersonEarly = detail.profile.profileType === 'person';
	// Firm/org metadata CIK/ticker is fine; on persons only trust explicit identifier rows
	// (summary/metadata often cite the sponsoring firm's CIK/ticker).
	if (!isPersonEarly && (typeof meta.secCik === 'string' || typeof meta.secCik === 'number')) {
		const cik = normalizeCik(String(meta.secCik));
		if (cik) {
			anchors.push({
				kind: 'sec_cik',
				value: cik,
				matchTokens: [cik, cik.replace(/^0+/, ''), `CIK ${cik}`],
				label: `SEC CIK ${cik}`,
				priority: 95,
			});
		}
	}
	if (!isPersonEarly && typeof meta.ticker === 'string' && meta.ticker.trim()) {
		const t = meta.ticker.toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
		if (t) {
			anchors.push({
				kind: 'ticker',
				value: t,
				matchTokens: [t, `$${t}`],
				label: `Ticker ${t}`,
				priority: 88,
			});
		}
	}
	for (const key of ['bdSecNumber', 'secBdNumber', 'secNumber'] as const) {
		const raw = meta[key];
		if (raw == null || raw === '') continue;
		const n = String(raw).replace(/\D/g, '');
		if (n.length >= 4) {
			anchors.push({
				kind: 'bd_sec_file',
				value: `8-${n}`,
				matchTokens: [`8-${n}`, n, `SEC BD #8-${n}`],
				label: `SEC BD 8-${n}`,
				priority: 85,
			});
		}
	}
	for (const key of ['iaSecNumber', 'secIaNumber'] as const) {
		const raw = meta[key];
		if (raw == null || raw === '') continue;
		const s = String(raw).trim();
		const m = s.match(/^(80[12])-?(\d+)$/i) || (digitsOnly(s).length >= 3 ? ['', '801', digitsOnly(s)] : null);
		if (m) {
			const file = `${m[1]}-${m[2]}`;
			anchors.push({
				kind: 'ia_sec_file',
				value: file,
				matchTokens: [file, `SEC IA #${file}`],
				label: `SEC IA ${file}`,
				priority: 85,
			});
		}
	}

	for (const loc of detail.locations || []) {
		const raw = String(loc.raw || '').trim();
		if (!isFullStreetAddress(raw)) continue;
		anchors.push({
			kind: 'street_address',
			value: raw,
			matchTokens: streetMatchTokens(raw),
			label: `Address ${raw}`,
			priority: 80,
		});
	}

	for (const emp of detail.employmentHistory || []) {
		if (emp.firmCrd) pushCrd(String(emp.firmCrd), 'firm_crd', `Firm CRD #${digitsOnly(String(emp.firmCrd))}`, 70);
		const eloc = String(emp.location || '').trim();
		if (isFullStreetAddress(eloc)) {
			anchors.push({
				kind: 'street_address',
				value: eloc,
				matchTokens: streetMatchTokens(eloc),
				label: `Address ${eloc}`,
				priority: 78,
			});
		}
	}

	// Summary prose: street addresses are safe corroborators for everyone.
	// CIK / ticker in a *person* summary often name the sponsoring firm (Captrust, PRU) —
	// do not treat those as the person's own anchors (chris-roberts / li-liu false deepen).
	const sum = String(detail.profile.summary || '');
	const isPerson = detail.profile.profileType === 'person';
	if (!isPerson) {
		for (const m of sum.matchAll(/\b(?:SEC\s+)?CIK\s*[:#|]?\s*`?(?:CIK)?\s*0*(\d{1,10})`?\b/gi)) {
			const cik = normalizeCik(m[1] || '');
			if (cik) {
				anchors.push({
					kind: 'sec_cik',
					value: cik,
					matchTokens: [cik, cik.replace(/^0+/, ''), `CIK ${cik}`],
					label: `SEC CIK ${cik}`,
					priority: 94,
				});
			}
		}
		for (const m of sum.matchAll(/\b(?:NYSE|NASDAQ|AMEX)\s*:\s*([A-Z]{1,5})\b/g)) {
			const t = m[1]!;
			anchors.push({
				kind: 'ticker',
				value: t,
				matchTokens: [t, `$${t}`, `NYSE:${t}`, `NASDAQ:${t}`],
				label: `Ticker ${t}`,
				priority: 87,
			});
		}
	}
	for (const m of sum.matchAll(STREET_RE)) {
		const raw = m[1]!.replace(/\s+/g, ' ').trim();
		if (!isFullStreetAddress(raw)) continue;
		anchors.push({
			kind: 'street_address',
			value: raw,
			matchTokens: streetMatchTokens(raw),
			label: `Address ${raw}`,
			priority: 79,
		});
	}

	let filtered = uniqAnchors(anchors);
	if (isPerson) {
		filtered = filtered.filter((a) => {
			if (a.kind !== 'sec_cik' && a.kind !== 'ticker') return true;
			return (detail.identifiers || []).some((i) => {
				if (a.kind === 'sec_cik' && i.scheme === 'sec_cik') return normalizeCik(String(i.value)) === a.value;
				if (a.kind === 'ticker' && i.scheme === 'ticker') {
					return String(i.value).toUpperCase().replace(/[^A-Z0-9.\-]/g, '') === a.value;
				}
				return false;
			});
		});
	}
	return filtered;
}

/** Primary node anchors (exclude affiliated firm CRDs used only as secondary edges). */
export function primaryStrongAnchors(anchors: StrongAnchor[]): StrongAnchor[] {
	return anchors.filter((a) => a.kind !== 'firm_crd');
}

/** True when text clearly references at least one anchor. */
export function contentMatchesStrongAnchors(
	text: string,
	anchors: StrongAnchor[],
	opts?: { requirePrimary?: boolean; kinds?: StrongAnchorKind[] },
): boolean {
	const list = opts?.kinds ? anchors.filter((a) => opts.kinds!.includes(a.kind)) : opts?.requirePrimary ? primaryStrongAnchors(anchors) : anchors;
	if (!list.length) return false;
	const hay = String(text || '');
	if (!hay) return false;
	const hayLower = hay.toLowerCase();
	for (const a of list) {
		for (const tok of a.matchTokens) {
			if (!tok) continue;
			if (hay.includes(tok) || hayLower.includes(tok.toLowerCase())) return true;
		}
	}
	return false;
}

export type DeepenQuery = {
	q: string;
	preferKind: 'website' | 'pdf' | 'data_layer';
	anchorKind: StrongAnchorKind;
};

/**
 * Build deepen-search queries keyed on strong IDs (CIK, ticker, full address, …).
 * Call after base name/CRD queries so evidence stays locked to the same entity.
 */
export function buildStrongAnchorDeepenQueries(
	name: string,
	anchors: StrongAnchor[],
	opts?: { locHint?: string; limit?: number },
): DeepenQuery[] {
	const quoted = `"${String(name || '').replace(/"/g, '').trim()}"`;
	const loc = String(opts?.locHint || '').trim();
	const limit = Math.max(1, opts?.limit ?? 6);
	const out: DeepenQuery[] = [];
	const primary = primaryStrongAnchors(anchors);

	for (const a of primary) {
		if (out.length >= limit) break;
		if (a.kind === 'finra_crd') {
			out.push({
				q: `${quoted} CRD ${a.value} FINRA OR BrokerCheck`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"CRD ${a.value}" OR "CRD#${a.value}" ${loc}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'sec_cik') {
			out.push({
				q: `CIK ${a.value} ${quoted} SEC OR EDGAR OR 10-K OR 10-Q`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"CIK ${a.value}" OR "CIK${a.value}" filetype:pdf OR "annual report"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'pdf',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'ticker') {
			out.push({
				q: `${a.value} stock OR ticker OR NYSE OR NASDAQ ${quoted}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"${a.value}" CIK OR "Form 10-K" OR "investor relations" filetype:pdf`.replace(/\s+/g, ' ').trim(),
				preferKind: 'pdf',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'irs_ein') {
			out.push({
				q: `"EIN ${a.value}" OR "${a.value}" ${quoted} nonprofit OR Form 990 OR ProPublica`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'street_address') {
			const streetLine = a.matchTokens[1] || a.value.split(',')[0] || a.value;
			out.push({
				q: `"${streetLine.replace(/"/g, '')}" ${quoted}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"${a.value.replace(/"/g, '')}"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'bd_sec_file' || a.kind === 'ia_sec_file') {
			out.push({
				q: `"${a.value}" ${quoted} SEC OR FINRA`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		}
	}

	// Dedupe query strings
	const seen = new Set<string>();
	return out.filter((q) => {
		const key = q.q.toLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	}).slice(0, limit);
}

/** Discover additional strong anchors from free text (crawl body, PDF extract, snippet). */
export function discoverStrongAnchorsFromText(text: string): StrongAnchor[] {
	const anchors: StrongAnchor[] = [];
	const src = String(text || '');
	if (!src.trim()) return anchors;

	for (const m of src.matchAll(/\b(?:SEC\s+)?CIK\s*[:#|]?\s*`?(?:CIK)?\s*0*(\d{1,10})`?\b/gi)) {
		const cik = normalizeCik(m[1] || '');
		if (cik) {
			anchors.push({
				kind: 'sec_cik',
				value: cik,
				matchTokens: [cik, cik.replace(/^0+/, ''), `CIK ${cik}`],
				label: `SEC CIK ${cik}`,
				priority: 95,
			});
		}
	}
	for (const m of src.matchAll(/\b(?:FINRA\s+)?CRD\s*[#:]?\s*(\d{3,8})\b/gi)) {
		const d = m[1]!;
		anchors.push({
			kind: 'finra_crd',
			value: d,
			matchTokens: [d, `CRD ${d}`, `CRD#${d}`],
			label: `FINRA CRD #${d}`,
			priority: 100,
		});
	}
	for (const m of src.matchAll(/\b(?:IRS\s+)?(?:F?EIN)\s*[:#-]?\s*(\d{2}-\d{7})\b/gi)) {
		const ein = m[1]!;
		anchors.push({
			kind: 'irs_ein',
			value: ein,
			matchTokens: [ein, digitsOnly(ein), `EIN ${ein}`],
			label: `EIN ${ein}`,
			priority: 90,
		});
	}
	for (const m of src.matchAll(/\b(?:NYSE|NASDAQ|AMEX)\s*:\s*([A-Z]{1,5})\b/g)) {
		const t = m[1]!;
		anchors.push({
			kind: 'ticker',
			value: t,
			matchTokens: [t, `$${t}`],
			label: `Ticker ${t}`,
			priority: 88,
		});
	}
	for (const m of src.matchAll(STREET_RE)) {
		const raw = m[1]!.replace(/\s+/g, ' ').trim();
		if (!isFullStreetAddress(raw)) continue;
		anchors.push({
			kind: 'street_address',
			value: raw,
			matchTokens: streetMatchTokens(raw),
			label: `Address ${raw}`,
			priority: 80,
		});
	}
	return uniqAnchors(anchors);
}

/** Merge newly discovered anchors that are not already present. */
export function mergeNewAnchors(existing: StrongAnchor[], discovered: StrongAnchor[]): StrongAnchor[] {
	const have = new Set(existing.map((a) => `${a.kind}:${a.value.toLowerCase()}`));
	const added: StrongAnchor[] = [];
	for (const a of discovered) {
		const key = `${a.kind}:${a.value.toLowerCase()}`;
		if (have.has(key)) continue;
		// Do not adopt a second conflicting person CRD / CIK blindly — only add kinds we don't have yet,
		// or street/ticker/EIN which often appear as corroboration.
		if ((a.kind === 'finra_crd' || a.kind === 'sec_cik') && existing.some((e) => e.kind === a.kind)) {
			continue;
		}
		have.add(key);
		added.push(a);
	}
	return added;
}
