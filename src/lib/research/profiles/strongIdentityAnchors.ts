/**
 * Strong identity anchors for disambiguation and deepen-search.
 *
 * Once a profile has CRD / CIK / ticker / EIN / FDIC / RSSD / LEI / full street
 * address (etc.), later web searches should key on name+ID combinations and
 * drop name-only hits.
 */

import { extractRegulatoryIdsFromText } from '@/lib/research/profiles/extractRegulatoryIds';
import type { ProfileDetail } from '@/lib/research/profiles/types';

export type StrongAnchorKind =
	| 'finra_crd'
	| 'sec_cik'
	| 'irs_ein'
	| 'ticker'
	| 'cusip'
	| 'isin'
	| 'bd_sec_file'
	| 'ia_sec_file'
	| 'street_address'
	| 'firm_crd'
	| 'fdic_cert'
	| 'us_rssd'
	| 'lei'
	| 'occ_charter'
	| 'fdic_uninum'
	| 'wikidata'
	| 'nrhp'
	| 'nps_unit';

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

	const pushFdic = (raw: string | null | undefined) => {
		const d = digitsOnly(String(raw || ''));
		if (d.length < 1 || d.length > 6) return;
		anchors.push({
			kind: 'fdic_cert',
			value: d,
			matchTokens: [d, `FDIC ${d}`, `CERT ${d}`, `Cert #${d}`, `fdic_cert:${d}`],
			label: `FDIC Cert #${d}`,
			priority: 98,
		});
	};
	const pushRssd = (raw: string | null | undefined) => {
		const d = digitsOnly(String(raw || ''));
		if (d.length < 3 || d.length > 10) return;
		anchors.push({
			kind: 'us_rssd',
			value: d,
			matchTokens: [d, `RSSD ${d}`, `RSSD #${d}`, `FED_RSSD ${d}`, `us-rssd:${d}`],
			label: `RSSD ${d}`,
			priority: 96,
		});
	};
	const pushLei = (raw: string | null | undefined) => {
		const lei = String(raw || '')
			.trim()
			.toUpperCase();
		if (!/^[A-Z0-9]{20}$/.test(lei)) return;
		anchors.push({
			kind: 'lei',
			value: lei,
			matchTokens: [lei, `LEI ${lei}`, `lei:${lei}`],
			label: `LEI ${lei}`,
			priority: 97,
		});
	};
	const pushOcc = (raw: string | null | undefined) => {
		const d = digitsOnly(String(raw || ''));
		if (d.length < 1 || d.length > 7) return;
		anchors.push({
			kind: 'occ_charter',
			value: d,
			matchTokens: [d, `OCC ${d}`, `Charter ${d}`, `occ_charter:${d}`],
			label: `OCC Charter #${d}`,
			priority: 92,
		});
	};
	const pushUninum = (raw: string | null | undefined) => {
		const d = digitsOnly(String(raw || ''));
		if (d.length < 1 || d.length > 8) return;
		anchors.push({
			kind: 'fdic_uninum',
			value: d,
			matchTokens: [d, `UNINUM ${d}`, `fdic_uninum:${d}`],
			label: `FDIC UNINUM ${d}`,
			priority: 91,
		});
	};
	const pushNrhp = (raw: string | null | undefined) => {
		const d = digitsOnly(String(raw || ''));
		if (d.length < 7 || d.length > 10) return;
		anchors.push({
			kind: 'nrhp',
			value: d,
			matchTokens: [d, `NRHP ${d}`, `NRHP #${d}`, `nrhp:${d}`, `National Register ${d}`],
			label: `NRHP ${d}`,
			priority: 94,
		});
	};
	const pushNpsUnit = (raw: string | null | undefined) => {
		const code = String(raw || '')
			.trim()
			.toUpperCase();
		if (!/^[A-Z]{4,6}$/.test(code)) return;
		anchors.push({
			kind: 'nps_unit',
			value: code,
			matchTokens: [code, `NPS ${code}`, `nps-unit:${code}`, `nps.gov/${code.toLowerCase()}`],
			label: `NPS unit ${code}`,
			priority: 94,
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
			// Accept bare IT or qualified US:NYSE:IT / NYSE:IT — use listing symbol only.
			const parts = value
				.toUpperCase()
				.split(':')
				.map((p) => p.trim())
				.filter(Boolean);
			const t = (parts.length >= 2 ? parts[parts.length - 1]! : value.toUpperCase()).replace(
				/[^A-Z0-9.\-]/g,
				'',
			);
			if (t.length >= 1 && t.length <= 6) {
				anchors.push({
					kind: 'ticker',
					value: t,
					matchTokens: [t, `NYSE:${t}`, `NASDAQ:${t}`, `$${t}`, value.toUpperCase()],
					label: `Ticker ${t}`,
					priority: 88,
				});
			}
		} else if (scheme === 'cusip') {
			const c = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
			if (c.length >= 8 && c.length <= 9) {
				anchors.push({
					kind: 'cusip',
					value: c,
					matchTokens: [c, `CUSIP ${c}`],
					label: `CUSIP ${c}`,
					priority: 86,
				});
			}
		} else if (scheme === 'source_id') {
			const m = value.match(
				/^(fdic_cert|fdic_uninum|us-rssd|lei|occ_charter|aba_routing|nrhp|nps-unit|nps_unit|isin|sec-file|sic):(.+)$/i,
			);
			if (m) {
				const kind = m[1]!.toLowerCase();
				const num = m[2]!.trim();
				if (kind === 'fdic_cert') pushFdic(num);
				else if (kind === 'us-rssd') pushRssd(num);
				else if (kind === 'lei') pushLei(num);
				else if (kind === 'occ_charter') pushOcc(num);
				else if (kind === 'fdic_uninum') pushUninum(num);
				else if (kind === 'nrhp') pushNrhp(num);
				else if (kind === 'nps-unit' || kind === 'nps_unit') pushNpsUnit(num);
				else if (kind === 'isin') {
					const isin = num.toUpperCase().replace(/[^A-Z0-9]/g, '');
					if (isin.length === 12) {
						anchors.push({
							kind: 'isin',
							value: isin,
							matchTokens: [isin, `ISIN ${isin}`],
							label: `ISIN ${isin}`,
							priority: 85,
						});
					}
				} else if (kind === 'sec-file') {
					const file = num.trim();
					anchors.push({
						kind: 'bd_sec_file',
						value: file,
						matchTokens: [file, `File ${file}`, `SEC File ${file}`, `1-${file.replace(/^0*1-?/, '')}`],
						label: `SEC File ${file}`,
						priority: 84,
					});
				}
			}
		} else if (scheme === 'wikidata') {
			const q = value.toUpperCase().match(/\b(Q\d{1,12})\b/)?.[1];
			if (q) {
				anchors.push({
					kind: 'wikidata',
					value: q,
					matchTokens: [q, `Wikidata ${q}`, `wikidata.org/wiki/${q}`],
					label: `Wikidata ${q}`,
					priority: 93,
				});
			}
		} else if (scheme === 'fdic_cert') pushFdic(value);
		else if (scheme === 'us_rssd' || scheme === 'us-rssd') pushRssd(value);
		else if (scheme === 'lei') pushLei(value);
	}

	if (meta.finraCrd != null) pushCrd(String(meta.finraCrd), 'finra_crd', `FINRA CRD #${digitsOnly(String(meta.finraCrd))}`, 100);
	if (meta.fdicCert != null) pushFdic(String(meta.fdicCert));
	if (meta.usRssd != null || meta.rssd != null) pushRssd(String(meta.usRssd ?? meta.rssd));
	if (meta.lei != null) pushLei(String(meta.lei));
	if (meta.occCharter != null) pushOcc(String(meta.occCharter));
	if (meta.fdicUninum != null) pushUninum(String(meta.fdicUninum));
	if (meta.npsUnitCode != null) pushNpsUnit(String(meta.npsUnitCode));
	if (Array.isArray(meta.nrhpRefs)) {
		for (const ref of meta.nrhpRefs) pushNrhp(String(ref));
	} else if (meta.nrhpRef != null) {
		pushNrhp(String(meta.nrhpRef));
	}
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
		// Summary may also name a HoldCo RSSD / parent CERT — only fill kinds not
		// already established on identifiers/metadata so OpCo IDs stay primary.
		const fromSum = extractRegulatoryIdsFromText(sum);
		const haveKind = (kind: StrongAnchorKind) => anchors.some((a) => a.kind === kind);
		if (!haveKind('fdic_cert')) for (const c of fromSum.fdicCerts.slice(0, 1)) pushFdic(c);
		if (!haveKind('us_rssd')) for (const r of fromSum.usRssds.slice(0, 1)) pushRssd(r);
		if (!haveKind('lei')) for (const l of fromSum.leis.slice(0, 1)) pushLei(l);
		if (!haveKind('occ_charter')) for (const o of fromSum.occCharters.slice(0, 1)) pushOcc(o);
		if (!haveKind('fdic_uninum')) for (const u of fromSum.fdicUninums.slice(0, 1)) pushUninum(u);
		if (!haveKind('nrhp')) for (const n of fromSum.nrhpRefs.slice(0, 2)) pushNrhp(n);
		if (!haveKind('nps_unit')) for (const u of fromSum.npsUnitCodes.slice(0, 1)) pushNpsUnit(u);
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

/** Anchor kinds that are hard registry IDs — prepend deepen + local-first dedupe. */
export const STRICT_ID_ANCHOR_KINDS: readonly StrongAnchorKind[] = [
	'finra_crd',
	'sec_cik',
	'irs_ein',
	'ticker',
	'cusip',
	'isin',
	'bd_sec_file',
	'ia_sec_file',
	'fdic_cert',
	'us_rssd',
	'lei',
	'occ_charter',
	'fdic_uninum',
	'wikidata',
	'nrhp',
	'nps_unit',
] as const;

/** Map strong-anchor kind → profile_identifiers scheme for local lookup. */
export function strictAnchorScheme(kind: StrongAnchorKind): string | null {
	switch (kind) {
		case 'finra_crd':
			return 'finra_crd';
		case 'sec_cik':
			return 'sec_cik';
		case 'irs_ein':
			return 'irs_ein';
		case 'wikidata':
			return 'wikidata';
		case 'ticker':
			return 'ticker';
		case 'bd_sec_file':
		case 'ia_sec_file':
		case 'cusip':
		case 'isin':
		case 'lei':
		case 'fdic_cert':
		case 'us_rssd':
		case 'occ_charter':
		case 'fdic_uninum':
		case 'nrhp':
		case 'nps_unit':
			return 'source_id';
		default:
			return null;
	}
}

/** Value form for source_id-backed anchors when looking up locally. */
export function strictAnchorLookupValue(kind: StrongAnchorKind, value: string): string {
	const v = String(value || '').trim();
	switch (kind) {
		case 'bd_sec_file':
			return v.toLowerCase().startsWith('sec-bd:') || v.toLowerCase().startsWith('sec-file:')
				? v
				: `sec-bd:${v}`;
		case 'ia_sec_file':
			return v.toLowerCase().startsWith('sec-ia:') || v.toLowerCase().startsWith('sec:')
				? v
				: `sec-ia:${v}`;
		case 'cusip':
			return v.toLowerCase().startsWith('cusip:') ? v : `cusip:${v}`;
		case 'isin':
			return v.toLowerCase().startsWith('isin:') ? v : `isin:${v}`;
		case 'lei':
			return v.toLowerCase().startsWith('lei:') ? v : `lei:${v}`;
		case 'fdic_cert':
			return v.toLowerCase().startsWith('fdic:') ? v : `fdic:${v}`;
		case 'us_rssd':
			return v.toLowerCase().startsWith('rssd:') ? v : `rssd:${v}`;
		case 'occ_charter':
			return v.toLowerCase().startsWith('occ:') ? v : `occ:${v}`;
		case 'fdic_uninum':
			return v.toLowerCase().startsWith('uninum:') ? v : `uninum:${v}`;
		case 'nrhp':
			return v.toLowerCase().startsWith('nrhp:') ? v : `nrhp:${v}`;
		case 'nps_unit':
			return v.toLowerCase().startsWith('nps-unit:') ? v : `nps-unit:${v}`;
		default:
			return v;
	}
}

/**
 * Build deepen-search queries keyed on strong IDs (CIK, ticker, full address, …).
 * Prefer calling these *before* generic name/history queries so crawl evidence stays
 * locked to the same entity (strict-ID priority).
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
			out.push({
				q: `site:brokercheck.finra.org ${a.value} OR "CRD ${a.value}"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `site:adviserinfo.sec.gov ${a.value} OR "CRD# ${a.value}"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `${quoted} CRD ${a.value} ("Form U4" OR "Form U5" OR disclosure OR "Customer Dispute" OR "Series 7" OR "Series 66" OR "registered representative")`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"CRD ${a.value}" OR "CRD#${a.value}" filetype:pdf BrokerCheck OR FINRA OR "Form BD"`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'pdf',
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
			// Single-ID existence / charter hunt (operating founding vs Delaware incorporation).
			out.push({
				q: `CIK ${a.value} (founded OR founding OR incorporated OR "date of incorporation" OR "certificate of incorporation" OR "restated certificate" OR "state of incorporation" OR Exhibit 3.1)`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `site:sec.gov CIK=${a.value} ("incorporated" OR "founded" OR "Certificate of Incorporation")`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `site:sec.gov/cgi-bin/browse-edgar CIK=${a.value} OR "CIK ${a.value}"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'data_layer',
				anchorKind: a.kind,
			});
			out.push({
				q: `"Central Index Key" ${a.value} OR "CIK ${a.value}" ${quoted} (subsidiary OR "wholly owned" OR Exhibit 21)`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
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
			out.push({
				q: `${quoted} ${a.value} (founded OR founding OR incorporated OR "about us" OR "company history")`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'cusip') {
			out.push({
				q: `CUSIP ${a.value} ${quoted} (SEC OR EDGAR OR "Form 10-K" OR founded OR incorporated)`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'isin') {
			out.push({
				q: `ISIN ${a.value} ${quoted} (founded OR incorporated OR "Form 20-F" OR "Form 10-K")`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'irs_ein') {
			out.push({
				q: `"EIN ${a.value}" OR "${a.value}" ${quoted} nonprofit OR Form 990 OR ProPublica`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"EIN ${a.value}" OR EIN ${a.value} (founded OR incorporated OR "formed in" OR "established") ${quoted}`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'wikidata') {
			out.push({
				q: `${a.value} OR site:wikidata.org/wiki/${a.value} ${quoted}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"${a.value}" ${quoted} Wikipedia OR Wikidata OR museum OR furniture OR company`.replace(/\s+/g, ' ').trim(),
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
			out.push({
				q: `site:sec.gov "${a.value}" OR site:brokercheck.finra.org "${a.value}" ${quoted}`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"${a.value}" ("Form BD" OR "Form ADV" OR BrokerCheck OR AdviserInfo) filetype:pdf`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'pdf',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'fdic_cert') {
			out.push({
				q: `${quoted} "FDIC" (Cert OR Certificate OR CERT) ${a.value}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"FDIC" ${a.value} ${quoted} BankFind OR institution OR "deposit insurance"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `site:banks.data.fdic.gov ${a.value} OR "details/${a.value}"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'data_layer',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'us_rssd') {
			out.push({
				q: `${quoted} (RSSD OR "Fed RSSD" OR "Federal Reserve") ${a.value}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"RSSD" ${a.value} ${quoted} bank OR holding OR NIC`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'lei') {
			out.push({
				q: `${quoted} LEI ${a.value}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"${a.value}" GLEIF OR LEI ${quoted}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'occ_charter') {
			out.push({
				q: `${quoted} (OCC OR "national charter" OR "Charter #") ${a.value}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'fdic_uninum') {
			out.push({
				q: `${quoted} UNINUM ${a.value} FDIC`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'nrhp') {
			out.push({
				q: `${quoted} (NRHP OR "National Register") ${a.value}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `"${a.value}" "National Register" OR NRHP ${quoted}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
		} else if (a.kind === 'nps_unit') {
			out.push({
				q: `${quoted} (NPS OR "National Park") ${a.value} OR site:nps.gov/${a.value.toLowerCase()}`.replace(
					/\s+/g,
					' ',
				).trim(),
				preferKind: 'website',
				anchorKind: a.kind,
			});
			out.push({
				q: `site:nps.gov/${a.value.toLowerCase()} ${quoted}`.replace(/\s+/g, ' ').trim(),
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
	for (const m of src.matchAll(/\b(?:Wikidata|WikiData)\s*(?:QID|ID)?\s*[:|#]?\s*`?(Q\d{1,12})`?\b|\bwikidata\.org\/wiki\/(Q\d{1,12})\b/gi)) {
		const q = String(m[1] || m[2] || '')
			.trim()
			.toUpperCase();
		if (!/^Q\d{1,12}$/.test(q)) continue;
		anchors.push({
			kind: 'wikidata',
			value: q,
			matchTokens: [q, `Wikidata ${q}`, `wikidata.org/wiki/${q}`],
			label: `Wikidata ${q}`,
			priority: 93,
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

	const reg = extractRegulatoryIdsFromText(src);
	for (const n of reg.nrhpRefs) {
		anchors.push({
			kind: 'nrhp',
			value: n,
			matchTokens: [n, `NRHP ${n}`, `nrhp:${n}`, `National Register ${n}`],
			label: `NRHP ${n}`,
			priority: 94,
		});
	}
	for (const u of reg.npsUnitCodes) {
		anchors.push({
			kind: 'nps_unit',
			value: u,
			matchTokens: [u, `NPS ${u}`, `nps-unit:${u}`, `nps.gov/${u.toLowerCase()}`],
			label: `NPS unit ${u}`,
			priority: 94,
		});
	}
	for (const c of reg.fdicCerts) {
		anchors.push({
			kind: 'fdic_cert',
			value: c,
			matchTokens: [c, `FDIC ${c}`, `CERT ${c}`],
			label: `FDIC Cert #${c}`,
			priority: 98,
		});
	}
	for (const r of reg.usRssds) {
		anchors.push({
			kind: 'us_rssd',
			value: r,
			matchTokens: [r, `RSSD ${r}`],
			label: `RSSD ${r}`,
			priority: 96,
		});
	}
	for (const l of reg.leis) {
		anchors.push({
			kind: 'lei',
			value: l,
			matchTokens: [l, `LEI ${l}`],
			label: `LEI ${l}`,
			priority: 97,
		});
	}
	for (const o of reg.occCharters) {
		anchors.push({
			kind: 'occ_charter',
			value: o,
			matchTokens: [o, `OCC ${o}`, `Charter ${o}`],
			label: `OCC Charter #${o}`,
			priority: 92,
		});
	}
	for (const u of reg.fdicUninums) {
		anchors.push({
			kind: 'fdic_uninum',
			value: u,
			matchTokens: [u, `UNINUM ${u}`],
			label: `FDIC UNINUM ${u}`,
			priority: 91,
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
		// Do not adopt a second conflicting primary ID blindly — only add kinds we don't have yet,
		// or street/ticker/EIN which often appear as corroboration.
		if (
			(a.kind === 'finra_crd' ||
				a.kind === 'sec_cik' ||
				a.kind === 'fdic_cert' ||
				a.kind === 'us_rssd' ||
				a.kind === 'lei') &&
			existing.some((e) => e.kind === a.kind)
		) {
			continue;
		}
		have.add(key);
		added.push(a);
	}
	return added;
}
