/**
 * Parse explicit regulatory IDs from profile summary / overview prose.
 * Used on PATCH Apply so typed labels (EIN, CIK, CRD, SEC File) land in
 * identifiers / metadata without a separate manual add step.
 */

export type ExtractedRegulatoryIds = {
	eins: string[];
	ciks: string[];
	crds: string[];
	/** Broker-dealer SEC file numbers, normalized as "8-#####". */
	bdSecFiles: string[];
	/** Investment-adviser SEC file numbers, e.g. "801-#####" / "802-#####". */
	iaSecFiles: string[];
	/** FDIC certificate numbers (digits). */
	fdicCerts: string[];
	/** Federal Reserve RSSD IDs (digits). */
	usRssds: string[];
	/** GLEIF LEI (20 alphanumeric). */
	leis: string[];
	/** OCC national charter numbers (digits). */
	occCharters: string[];
	/** FDIC UNINUM (digits). */
	fdicUninums: string[];
	/** National Register of Historic Places reference numbers (typically 8 digits). */
	nrhpRefs: string[];
	/** NPS unit / park codes (e.g. EDIS). */
	npsUnitCodes: string[];
	/** Exchange Act / other SEC reporting file numbers (e.g. 000-21881), not BD 8- / IA 801-. */
	secReportingFiles: string[];
};

/** Firm/person scope chips parsed from dossier lead prose when visualizer sync is empty. */
export type ExtractedFinraScopeFacts = {
	/** BrokerCheck / FINRA BD scope: ACTIVE | INACTIVE | TERMINATED | … */
	bcScope: string | null;
	/** SEC IA scope when stated. */
	iaScope: string | null;
	/** Specific firm status token when more precise than bcScope (e.g. Terminated). */
	firmStatus: string | null;
	firmType: string | null;
	formedState: string | null;
};

function uniq(values: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const v of values) {
		const key = v.toLowerCase();
		if (!v || seen.has(key)) continue;
		seen.add(key);
		out.push(v);
	}
	return out;
}

/** Pad numeric CIK to 10 digits (EDGAR style). */
export function normalizeSecCik(raw: string): string | null {
	const digits = String(raw || '').replace(/\D/g, '');
	if (!digits || digits.length > 10) return null;
	return digits.padStart(10, '0');
}

/** Normalize BD SEC file to "8-#####" (accepts "8-70818" or bare "70818"). */
export function normalizeBdSecFile(raw: string): string | null {
	const t = String(raw || '').trim();
	const withPrefix = t.match(/^8-(\d{4,8})$/i);
	if (withPrefix) return `8-${withPrefix[1]}`;
	const bare = t.match(/^(\d{4,8})$/);
	if (bare) return `8-${bare[1]}`;
	return null;
}

/** Normalize IA SEC file (801-/802-). */
export function normalizeIaSecFile(raw: string): string | null {
	const t = String(raw || '').trim();
	const m = t.match(/^(80[12])-(\d{3,8})$/i);
	if (!m) return null;
	return `${m[1]}-${m[2]}`;
}

/** Digits-only value for metadata.bdSecNumber (matches FINRA visualizer mirror). */
export function bdSecNumberForMetadata(secFile: string): string {
	const n = normalizeBdSecFile(secFile);
	return n ? n.replace(/^8-/i, '') : String(secFile || '').replace(/\D/g, '');
}

/**
 * Extract labeled EIN / CIK / CRD / SEC File values from free text.
 * Only matches when a label is present so bare numbers in addresses are ignored.
 */
export function extractRegulatoryIdsFromText(text: string): ExtractedRegulatoryIds {
	const src = String(text || '');
	if (!src.trim()) {
		return {
			eins: [],
			ciks: [],
			crds: [],
			bdSecFiles: [],
			iaSecFiles: [],
			fdicCerts: [],
			usRssds: [],
			leis: [],
			occCharters: [],
			fdicUninums: [],
			nrhpRefs: [],
			npsUnitCodes: [],
			secReportingFiles: [],
		};
	}

	const eins: string[] = [];
	for (const m of src.matchAll(/\b(?:IRS\s+)?(?:F?EIN)\s*[:#|]?\s*`?(\d{2}-\d{7})`?\b/gi)) {
		if (m[1]) eins.push(m[1]);
	}

	const ciks: string[] = [];
	for (const m of src.matchAll(
		/\b(?:SEC\s+)?CIK\s*[:#|]?\s*`?(?:CIK)?\s*0*(\d{1,10})`?\b/gi,
	)) {
		const norm = normalizeSecCik(m[1] || '');
		if (norm) ciks.push(norm);
	}

	// Require FINRA before CRD so principal lines like "Thatcher (CRD #2564782)" stay off the firm card.
	// Allow 1–10 digits — historic firms use short CRDs (e.g. Reynolds Securities CRD #712).
	const crds: string[] = [];
	for (const m of src.matchAll(
		/\bFINRA\s+(?:Firm\s+|Individual\s+)?`?CRD\s*(?:#|No\.?|Number)?\s*[:|]?\s*`?(\d{1,10})`?\b/gi,
	)) {
		if (m[1]) crds.push(m[1]);
	}

	const bdSecFiles: string[] = [];
	const iaSecFiles: string[] = [];

	// Labeled SEC File / SEC# / BD SEC / IA SEC / SEC Broker-Dealer File No.
	for (const m of src.matchAll(
		/\b(?:SEC\s+(?:Broker[- ]?Dealer\s+)?File(?:\s*(?:No\.?|Number))?|SEC\s*#|BD\s*SEC(?:\s*#|Number)?|IA\s*SEC(?:\s*#|Number)?|SEC\s+BD\s*#?)\s*[:|]?\s*`?((?:8|80[12])-\d{3,8}|\d{4,8})`?\b/gi,
	)) {
		const raw = (m[1] || '').trim();
		const label = (m[0] || '').toUpperCase();
		if (/^80[12]-/i.test(raw) || /\bIA\s*SEC/i.test(label)) {
			const ia = normalizeIaSecFile(raw) || (/^80[12]-/i.test(raw) ? raw : null);
			if (ia) iaSecFiles.push(ia);
			continue;
		}
		const bd = normalizeBdSecFile(raw);
		if (bd) bdSecFiles.push(bd);
	}

	// Shorthand in identifier lines: SEC `8-70818` (backticks or after "SEC" without File)
	for (const m of src.matchAll(/\bSEC\s*`((?:8|80[12])-\d{3,8})`/gi)) {
		const raw = (m[1] || '').trim();
		if (/^80[12]-/i.test(raw)) {
			const ia = normalizeIaSecFile(raw);
			if (ia) iaSecFiles.push(ia);
		} else {
			const bd = normalizeBdSecFile(raw);
			if (bd) bdSecFiles.push(bd);
		}
	}

	const fdicCerts: string[] = [];
	for (const m of src.matchAll(
		/\b(?:FDIC\s*(?:Cert(?:ificate)?(?:\s*(?:No\.?|Number|#))?|CERT)|CERT)\s*[:#|]?\s*`?#?(\d{1,6})`?\b/gi,
	)) {
		if (m[1]) fdicCerts.push(m[1]);
	}
	for (const m of src.matchAll(/\bfdic_cert:(\d{1,6})\b/gi)) {
		if (m[1]) fdicCerts.push(m[1]);
	}

	const usRssds: string[] = [];
	for (const m of src.matchAll(
		/\b(?:Fed(?:eral)?\s+Reserve\s+)?(?:RSSD|FED_RSSD|NIC\s+ID)\s*(?:ID)?\s*[:#|]?\s*`?#?(\d{3,10})`?\b/gi,
	)) {
		if (m[1]) usRssds.push(m[1]);
	}
	for (const m of src.matchAll(/\bus-rssd:(\d{3,10})\b/gi)) {
		if (m[1]) usRssds.push(m[1]);
	}

	const leis: string[] = [];
	for (const m of src.matchAll(/\b(?:LEI|GLEIF)\s*[:#|]?\s*`?([A-Z0-9]{20})`?\b/gi)) {
		if (m[1]) leis.push(m[1].toUpperCase());
	}
	for (const m of src.matchAll(/\blei:([A-Z0-9]{20})\b/gi)) {
		if (m[1]) leis.push(m[1].toUpperCase());
	}

	const occCharters: string[] = [];
	for (const m of src.matchAll(
		/\b(?:OCC\s*(?:Charter|Chtr\.?)(?:\s*(?:No\.?|Number|#))?|National\s+Charter)\s*[:#|]?\s*`?#?(\d{1,7})`?\b/gi,
	)) {
		if (m[1]) occCharters.push(m[1]);
	}
	for (const m of src.matchAll(/\bocc_charter:(\d{1,7})\b/gi)) {
		if (m[1]) occCharters.push(m[1]);
	}

	const fdicUninums: string[] = [];
	for (const m of src.matchAll(/\b(?:FDIC\s+)?UNINUM\s*[:#|]?\s*`?#?(\d{1,8})`?\b/gi)) {
		if (m[1]) fdicUninums.push(m[1]);
	}
	for (const m of src.matchAll(/\bfdic_uninum:(\d{1,8})\b/gi)) {
		if (m[1]) fdicUninums.push(m[1]);
	}

	// NRHP reference numbers (National Register / NRHP / Reference Number)
	const nrhpRefs: string[] = [];
	for (const m of src.matchAll(
		/\b(?:NRHP|National\s+Register(?:\s+of\s+Historic\s+Places)?(?:\s+(?:Ref(?:erence)?(?:\s*(?:No\.?|Number|#))?)?)?|NR\s*(?:Ref(?:erence)?)?(?:\s*(?:No\.?|Number|#))?)\s*[:#|]?\s*`?#?(\d{7,10})`?\b/gi,
	)) {
		if (m[1]) nrhpRefs.push(m[1]);
	}
	for (const m of src.matchAll(/\bnrhp:(\d{7,10})\b/gi)) {
		if (m[1]) nrhpRefs.push(m[1]);
	}

	// NPS unit / park codes (4–6 letters, e.g. EDIS). Skip label words matched under /i.
	const npsUnitStop = new Set([
		'CODE',
		'UNIT',
		'PARK',
		'INDEX',
		'LEARN',
		'ABOUT',
		'VISIT',
		'HISTORY',
		'CULTURE',
		'NATIONAL',
		'SERVICE',
	]);
	const npsUnitCodes: string[] = [];
	const pushNps = (raw: string | undefined) => {
		const code = String(raw || '')
			.trim()
			.toUpperCase();
		if (!/^[A-Z]{4,6}$/.test(code) || npsUnitStop.has(code)) return;
		npsUnitCodes.push(code);
	};
	for (const m of src.matchAll(
		/\b(?:NPS\s+(?:unit|park)(?:\s+code)?|National\s+Park\s+Service\s+unit(?:\s+code)?|park\s+code)\s*[:#|]?\s*`?([A-Za-z]{4,6})`?\b/gi,
	)) {
		pushNps(m[1]);
	}
	for (const m of src.matchAll(/\bnps[_-]?unit:([A-Za-z]{4,6})\b/gi)) {
		pushNps(m[1]);
	}
	for (const m of src.matchAll(/\bnps\.gov\/([a-z]{4,6})(?:\/|$|\?|#)/gi)) {
		pushNps(m[1]);
	}

	// Exchange Act / reporting SEC File Number (000-#####), distinct from BD 8- / IA 801-
	const secReportingFiles: string[] = [];
	for (const m of src.matchAll(
		/\b(?:SEC\s+File(?:\s*(?:No\.?|Number))?|File\s+Number|Commission\s+File(?:\s*(?:No\.?|Number))?)\s*[:#|]?\s*`?(0{0,3}-\d{4,6}|000-\d{4,6})`?\b/gi,
	)) {
		const raw = String(m[1] || '').trim();
		if (!raw || /^8-/i.test(raw) || /^80[12]-/i.test(raw)) continue;
		const norm = raw.match(/^0{0,3}-(\d{4,6})$/) ? `000-${raw.replace(/^0{0,3}-/, '')}` : raw;
		if (/^000-\d{4,6}$/.test(norm)) secReportingFiles.push(norm);
	}
	for (const m of src.matchAll(/\bsec-file:(000-\d{4,6})\b/gi)) {
		if (m[1]) secReportingFiles.push(m[1]);
	}

	return {
		eins: uniq(eins),
		ciks: uniq(ciks),
		crds: uniq(crds),
		bdSecFiles: uniq(bdSecFiles),
		iaSecFiles: uniq(iaSecFiles),
		fdicCerts: uniq(fdicCerts),
		usRssds: uniq(usRssds),
		leis: uniq(leis),
		occCharters: uniq(occCharters),
		fdicUninums: uniq(fdicUninums),
		nrhpRefs: uniq(nrhpRefs),
		npsUnitCodes: uniq(npsUnitCodes),
		secReportingFiles: uniq(secReportingFiles),
	};
}

const SCOPE_TOKEN_RE =
	/\b(ACTIVE|INACTIVE|TERMINATED|REVOKED|SUSPENDED|WITHDRAWN|BARRED|EXPELLED|DENIED|CANCELLED|CANCELED|PREVIOUSLY\s+REGISTERED|NOT\s*IN\s*SCOPE|NOTINSCOPE)\b/i;

/**
 * Parse FINRA/SEC scope + firm formation facts from dossier / overview prose.
 * Used when BrokerCheck visualizer has no live hit (historic CRDs) but the lead
 * already states `FINRA: TERMINATED` / `SEC Broker-Dealer File No. 8-#####`.
 */
export function extractFinraScopeFactsFromText(text: string): ExtractedFinraScopeFacts {
	const src = String(text || '');
	const empty: ExtractedFinraScopeFacts = {
		bcScope: null,
		iaScope: null,
		firmStatus: null,
		firmType: null,
		formedState: null,
	};
	if (!src.trim()) return empty;

	let bcScope: string | null = null;
	let iaScope: string | null = null;
	let firmStatus: string | null = null;

	// `FINRA: TERMINATED` / `FINRA BC scope: Active` / `BrokerCheck: INACTIVE`
	for (const m of src.matchAll(
		/\b(?:FINRA(?:\s+BC)?(?:\s+scope)?|BrokerCheck)\s*[:|]?\s*`?(ACTIVE|INACTIVE|TERMINATED|REVOKED|SUSPENDED|WITHDRAWN|BARRED|EXPELLED|PREVIOUSLY\s+REGISTERED)`?/gi,
	)) {
		const tok = String(m[1] || '')
			.replace(/\s+/g, ' ')
			.trim()
			.toUpperCase();
		if (!tok) continue;
		if (tok === 'PREVIOUSLY REGISTERED' || tok === 'TERMINATED') {
			bcScope = bcScope || 'TERMINATED';
			firmStatus = firmStatus || 'Terminated';
		} else {
			bcScope = bcScope || tok;
		}
	}

	// `SEC: ACTIVE` / `IA: NotInScope` / `FINRA IA scope: Active`
	for (const m of src.matchAll(
		/\b(?:SEC(?:\s+IA)?|IA(?:\s+scope)?|FINRA\s+IA(?:\s+scope)?)\s*[:|]?\s*`?(ACTIVE|INACTIVE|TERMINATED|NOT\s*IN\s*SCOPE|NOTINSCOPE|NOT\s+IN\s+SCOPE)`?/gi,
	)) {
		const raw = String(m[1] || '').trim();
		const compact = raw.replace(/[^a-z0-9]+/gi, '').toLowerCase();
		if (compact === 'notinscope') {
			iaScope = iaScope || 'NOT IN SCOPE';
		} else if (raw) {
			iaScope = iaScope || raw.toUpperCase().replace(/\s+/g, ' ');
		}
	}

	// Fallback: first FINRA-adjacent scope token in the lead sentence.
	if (!bcScope) {
		const lead = src.slice(0, 600);
		if (/\bFINRA\b/i.test(lead)) {
			const m = lead.match(SCOPE_TOKEN_RE);
			if (m?.[1]) {
				const tok = m[1].toUpperCase().replace(/\s+/g, ' ');
				if (/TERMINATED|PREVIOUSLY\s+REGISTERED/i.test(tok)) {
					bcScope = 'TERMINATED';
					firmStatus = 'Terminated';
				} else if (!/NOT\s*IN\s*SCOPE/i.test(tok)) {
					bcScope = tok;
				}
			}
		}
	}

	let firmType: string | null = null;
	const typeM = src.match(
		/\b(?:Entity\s+Type|Firm\s+Type|Organization\s+Type)\s*[:|]?\s*`?(Corporation|LLC|Limited Liability Company|Partnership|LP|LLP|Sole Proprietorship|Bank|Trust)\b/i,
	);
	if (typeM?.[1]) {
		const t = typeM[1].trim();
		firmType = /limited liability company/i.test(t) ? 'LLC' : t;
	} else if (/\bDelaware corporation\b/i.test(src) || /\bcorporation\b[^.|]{0,40}\bDelaware\b/i.test(src)) {
		firmType = 'Corporation';
	} else if (/\bCorporation\s*[—–-]\s*State of\b/i.test(src)) {
		firmType = 'Corporation';
	}

	let formedState: string | null = null;
	const stateM = src.match(
		/\b(?:Formed in|State of|Incorporated in(?:\s+the\s+State of)?)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/,
	);
	if (stateM?.[1] && !/^(?:the|a|an|our|its)$/i.test(stateM[1])) {
		formedState = stateM[1];
	}

	return { bcScope, iaScope, firmStatus, firmType, formedState };
}
