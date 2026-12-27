/**
 * 5-phase ID-first → loose-sweep → relevance-scored Ollama hydration pipeline.
 *
 * Phase 1: buildAnchorCard from profiles.sqlite (no web)
 * Phase 2: code-generated SearXNG buckets (id / gov / deeds / court+news)
 * Phase 3: deterministic score gate (hard ID +25/+50, conflict −30)
 * Phase 4: Ollama JSON extract with mandatory evidence_quote
 * Phase 5: confirmed → store; probable → alignments; ambiguous → quarantine
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { assistantMessageText, DEFAULT_RESEARCH_MODEL, ollamaChat } from '@/lib/research/ollama';
import { searchWeb } from '@/lib/research/webSearch';
import { runResearchTool } from '@/lib/research/tools';
import {
	finishStagingJob,
	putStagingBlob,
	enqueuePromote,
	startStagingJob,
} from '@/lib/research/profiles/stagingDb';
import {
	addIdentifier,
	addLocation,
	getProfileDetail,
	upsertAlignmentCandidate,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';
import {
	formatCategoryIdHeader,
	resolveProfileCategory,
} from '@/lib/research/profiles/categoryIdHeader';
import { collectStrongAnchors } from '@/lib/research/profiles/strongIdentityAnchors';
import type { ProfileDetail } from '@/lib/research/profiles/types';
import type {
	IdFirstAnchorCard,
	IdFirstAnchorIds,
	IdFirstBucketId,
	IdFirstExtractResult,
	IdFirstFinding,
	IdFirstHydrateOptions,
	IdFirstHydrateReport,
	IdFirstIdentifiersMap,
	IdFirstRawHit,
	IdFirstScoredHit,
	IdFirstSearchQuery,
	IdFirstWriteAction,
} from '@/lib/research/profiles/idFirstHydrateTypes';

export type {
	IdFirstAnchorCard,
	IdFirstFinding,
	IdFirstHydrateOptions,
	IdFirstHydrateReport,
	IdFirstIdentifiersMap,
} from '@/lib/research/profiles/idFirstHydrateTypes';

const CORPUS = 'id-first-hydrate-v1';
const BARE_ACRONYM_RE = /^(BFC|PEAK|ABC|ACE|AMI|APS|ATM|BMC|CFC|DFP|FMR|IBP|LPL|PFS|PKS|RBC|UBS)$/i;
const SELF_ALIAS_CRD_RE = /\(CRD\s*#?\s*\d+\)\s*$/i;
const INVERTED_BANK_RE = /^(1ST|FIRST|NATIONAL|STATE),?\s+BANK$/i;
const TX_OK = new Set(['TX', 'OK', 'TEXAS', 'OKLAHOMA']);

const TRUST_HOST_RE =
	/\.(gov|mil)(\.|$)|sec\.gov|finra\.org|adviserinfo\.sec\.gov|brokercheck\.finra\.org|courtlistener\.com|oscn\.net|justice\.gov|cfpb\.gov|fdic\.gov|federalreserve\.gov|gleif\.org|nmlsconsumeraccess\.org|sos\.[a-z]{2}\.gov|county|recorder|assessor|courts?\./i;

const IDENTIFIERS_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		entity_slug: { type: 'string' },
		us_finra_crd: { type: ['string', 'null'] },
		us_sec_bd: { type: ['string', 'null'] },
		us_sec_ia: { type: ['string', 'null'] },
		us_sec_cik: { type: ['string', 'null'] },
		us_nmls: { type: ['string', 'null'] },
		us_ein: { type: ['string', 'null'] },
		lei: { type: ['string', 'null'] },
		tx_sos: { type: ['string', 'null'] },
		tx_taxpayer: { type: ['string', 'null'] },
		ok_ml: { type: ['string', 'null'] },
		wikidata_qid: { type: ['string', 'null'] },
		us_nrhp: { type: ['string', 'null'] },
		nps_unit_code: { type: ['string', 'null'] },
	},
	required: [
		'entity_slug',
		'us_finra_crd',
		'us_sec_bd',
		'us_sec_ia',
		'us_sec_cik',
		'us_nmls',
		'us_ein',
		'lei',
		'tx_sos',
		'tx_taxpayer',
		'ok_ml',
		'wikidata_qid',
		'us_nrhp',
		'nps_unit_code',
	],
};

const FINDINGS_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		entity_id: { type: 'string' },
		entity_slug: { type: 'string' },
		identifiers: IDENTIFIERS_SCHEMA,
		findings: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					category: {
						type: 'string',
						enum: ['identifier', 'location', 'deed', 'court', 'officer', 'ownership', 'news'],
					},
					match_confidence: {
						type: 'string',
						enum: ['confirmed', 'probable', 'ambiguous'],
					},
					entity_slug: { type: 'string' },
					identifiers: IDENTIFIERS_SCHEMA,
					state_or_jurisdiction: { type: ['string', 'null'] },
					date: { type: ['string', 'null'] },
					title: { type: 'string' },
					summary: { type: 'string' },
					source_url: { type: 'string' },
					source_type: {
						type: 'string',
						enum: ['gov_registry', 'deed', 'court', 'regulatory', 'news', 'other'],
					},
					source_record_id: { type: ['string', 'null'] },
					evidence_quote: { type: 'string' },
					payload: {
						type: 'object',
						properties: {
							scheme: { type: 'string' },
							value: { type: 'string' },
							rawAddress: { type: 'string' },
							roleLabel: { type: 'string' },
							peerName: { type: 'string' },
							peerSlug: { type: 'string' },
						},
					},
				},
				required: [
					'category',
					'match_confidence',
					'entity_slug',
					'identifiers',
					'title',
					'summary',
					'source_url',
					'source_record_id',
					'evidence_quote',
				],
			},
		},
	},
	required: ['entity_id', 'entity_slug', 'identifiers', 'findings'],
};

/** Emit the always-include identifier block from an anchor card (nulls explicit). */
export function buildIdentifiersMap(card: IdFirstAnchorCard): IdFirstIdentifiersMap {
	const ids = card.ids;
	return {
		entity_slug: card.slug,
		us_finra_crd: ids.finraCrd,
		us_sec_bd: ids.secBd,
		us_sec_ia: ids.secIa,
		us_sec_cik: ids.secCik,
		us_nmls: ids.nmls,
		us_ein: ids.ein,
		lei: ids.lei,
		tx_sos: ids.txSos,
		tx_taxpayer: ids.txTaxpayer,
		ok_ml: ids.okMl,
		wikidata_qid: ids.wikidataQid,
		us_nrhp: ids.nrhpRefs.length ? ids.nrhpRefs.join(',') : null,
		nps_unit_code: ids.npsUnitCode,
	};
}

function sha256Key(parts: string[]): string {
	return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

function digitsOnly(v: string): string {
	return String(v || '').replace(/\D/g, '');
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return '';
	}
}

const PROFILE_SLUG_ALIAS_RE =
	/^(firm|person|org|organization|structure|government|nonprofit|university|hospital|event|article):/i;

function isSelfAlias(alias: string, canonicalName: string, slug?: string): boolean {
	const a = String(alias || '').trim();
	const c = String(canonicalName || '').trim();
	if (!a) return true;
	if (PROFILE_SLUG_ALIAS_RE.test(a)) return true;
	if (slug && a.toLowerCase() === String(slug).toLowerCase()) return true;
	if (a.toLowerCase() === c.toLowerCase()) return true;
	if (SELF_ALIAS_CRD_RE.test(a)) {
		const base = a.replace(SELF_ALIAS_CRD_RE, '').trim();
		if (base.toLowerCase() === c.toLowerCase()) return true;
	}
	return false;
}

function nameIsGeneric(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return true;
	if (BARE_ACRONYM_RE.test(n)) return true;
	if (INVERTED_BANK_RE.test(n)) return true;
	const tokens = n.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
	if (tokens.length <= 2 && /^(first|1st|national|state|community|united|american)\b/i.test(n)) {
		return true;
	}
	return tokens.length === 1 && tokens[0].length <= 5;
}

function extractIdsFromDetail(detail: ProfileDetail): IdFirstAnchorIds {
	const ids: IdFirstAnchorIds = {
		finraCrd: null,
		secBd: null,
		secIa: null,
		secCik: null,
		nmls: null,
		ein: null,
		lei: null,
		fdicCert: null,
		rssd: null,
		txSos: null,
		txTaxpayer: null,
		okMl: null,
		wikidataQid: null,
		nrhpRefs: [],
		npsUnitCode: null,
		other: [],
	};
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;

	const takeMeta = (key: string): string | null => {
		const v = meta[key];
		return v != null && String(v).trim() ? String(v).trim() : null;
	};

	if (takeMeta('finraCrd')) ids.finraCrd = digitsOnly(takeMeta('finraCrd')!);
	if (takeMeta('bdSecNumber')) {
		const bd = String(takeMeta('bdSecNumber'));
		ids.secBd = bd.startsWith('8-') ? bd : `8-${digitsOnly(bd)}`;
	}
	if (takeMeta('iaSecNumber')) ids.secIa = String(takeMeta('iaSecNumber'));
	if (takeMeta('secCik') || takeMeta('nmlsId') || takeMeta('irsEin')) {
		if (takeMeta('secCik')) ids.secCik = digitsOnly(takeMeta('secCik')!).padStart(10, '0');
		if (takeMeta('nmlsId')) ids.nmls = digitsOnly(takeMeta('nmlsId')!);
		if (takeMeta('irsEin')) ids.ein = String(takeMeta('irsEin'));
	}
	const qMeta = takeMeta('wikidataQid') || takeMeta('wikidata');
	if (qMeta) {
		const m = String(qMeta).match(/Q\d+/i);
		ids.wikidataQid = m ? m[0].toUpperCase() : null;
	}
	if (takeMeta('npsUnitCode')) {
		const code = String(takeMeta('npsUnitCode')).trim().toUpperCase();
		if (/^[A-Z]{4,6}$/.test(code)) ids.npsUnitCode = code;
	}
	if (Array.isArray(meta.nrhpRefs)) {
		for (const r of meta.nrhpRefs) {
			const d = digitsOnly(String(r));
			if (d.length >= 7 && d.length <= 10 && !ids.nrhpRefs.includes(d)) ids.nrhpRefs.push(d);
		}
	}

	for (const id of detail.identifiers || []) {
		const scheme = String(id.scheme || '');
		const value = String(id.value || '').trim();
		if (!value) continue;
		if (scheme === 'finra_crd') ids.finraCrd = digitsOnly(value);
		else if (scheme === 'sec_cik') ids.secCik = digitsOnly(value).padStart(10, '0');
		else if (scheme === 'irs_ein') ids.ein = value.includes('-') ? value : value.replace(/^(\d{2})(\d{7})$/, '$1-$2');
		else if (scheme === 'tx_sos_file') ids.txSos = value;
		else if (scheme === 'tx_taxpayer') ids.txTaxpayer = value;
		else if (scheme === 'wikidata') {
			const m = value.match(/Q\d+/i);
			if (m) ids.wikidataQid = m[0].toUpperCase();
		} else if (scheme === 'source_id') {
			const low = value.toLowerCase();
			if (low.startsWith('nmls:')) ids.nmls = digitsOnly(value);
			else if (low.startsWith('sec-bd:') || low.startsWith('sec:8-')) {
				const m = value.match(/8-\d+/i);
				if (m) ids.secBd = m[0];
			} else if (low.startsWith('sec:801-') || low.startsWith('sec-ia:')) {
				const m = value.match(/801-\d+/i) || value.match(/802-\d+/i);
				if (m) ids.secIa = m[0];
			} else if (low.startsWith('us-ok-ml:')) ids.okMl = value.split(':')[1] || value;
			else if (low.startsWith('fdic_cert:') || low.startsWith('fdic-cert:')) ids.fdicCert = digitsOnly(value);
			else if (low.startsWith('us-rssd:') || low.startsWith('rssd:')) ids.rssd = digitsOnly(value);
			else if (low.startsWith('lei:')) ids.lei = value.split(':')[1] || value;
			else if (low.startsWith('nrhp:')) {
				const d = digitsOnly(value);
				if (d.length >= 7 && d.length <= 10 && !ids.nrhpRefs.includes(d)) ids.nrhpRefs.push(d);
			} else if (low.startsWith('nps-unit:') || low.startsWith('nps_unit:')) {
				const code = value.split(':')[1]?.trim().toUpperCase() || '';
				if (/^[A-Z]{4,6}$/.test(code)) ids.npsUnitCode = code;
			} else ids.other.push({ scheme, value });
		} else {
			ids.other.push({ scheme, value });
		}
	}

	return ids;
}

/** Phase 1 — hard anchors only; no web. */
export function buildAnchorCard(detail: ProfileDetail): IdFirstAnchorCard {
	const p = detail.profile;
	const aliases = (detail.aliases || [])
		.map((a) => String(a.alias || '').trim())
		.filter((a) => a && !isSelfAlias(a, p.name, p.slug));
	const formerNames = (detail.aliases || [])
		.filter((a) => String(a.aliasKind || '') === 'former_name')
		.map((a) => String(a.alias || '').trim())
		.filter((a) => a && !isSelfAlias(a, p.name, p.slug));

	const locs = detail.locations || [];
	const streetAddresses = locs
		.map((l) => String(l.raw || '').trim())
		.filter((r) => r.length >= 12 && /^\d/.test(r));
	const hq = locs.find((l) => l.role === 'hq') || locs[0];
	const city = hq?.city ? String(hq.city) : null;
	const state = hq?.state ? String(hq.state).toUpperCase() : null;
	// Prefer trailing ZIP (street numbers like 10225 must not win)
	const rawAddr = String(hq?.raw || '');
	const zipMatch =
		rawAddr.match(/\b([A-Z]{2})\s+(\d{5})(?:-\d{4})?\b/i) ||
		rawAddr.match(/,\s*[A-Z]{2}\s+(\d{5})(?:-\d{4})?\b/i) ||
		rawAddr.match(/\b(\d{5})(?:-\d{4})?\s*$/);
	const zip = zipMatch ? String(zipMatch[zipMatch.length - 1] || zipMatch[1]) : null;

	const homeStates = new Set<string>();
	if (state) homeStates.add(state);
	for (const l of locs) {
		if (l.state) homeStates.add(String(l.state).toUpperCase());
	}
	const meta = (p.metadata || {}) as Record<string, unknown>;
	if (meta.formedState) homeStates.add(String(meta.formedState).toUpperCase().slice(0, 2));

	const officerNames: string[] = [];
	const canonLow = String(p.name || '').toLowerCase();
	for (const L of detail.links || []) {
		const rt = String(L.relationType || '');
		if (rt !== 'employed_by' && rt !== 'owned_by') continue;
		const peer = String(L.fromSlug || L.toSlug || '');
		const name = String(L.fromName || L.toName || '').trim();
		if (!name || name.toLowerCase() === canonLow) continue;
		if (peer.startsWith('person:') || L.fromType === 'person' || L.toType === 'person') {
			officerNames.push(name);
		}
	}

	return {
		profileId: p.id,
		slug: p.slug,
		canonicalName: p.name,
		entityType: p.profileType,
		aliases: [...new Set(aliases)].slice(0, 12),
		formerNames: [...new Set(formerNames)].slice(0, 8),
		city,
		state,
		zip,
		streetAddresses: [...new Set(streetAddresses)].slice(0, 6),
		officerNames: [...new Set(officerNames)].slice(0, 8),
		ids: extractIdsFromDetail(detail),
		nameIsGeneric: nameIsGeneric(p.name),
		homeStates: [...homeStates],
	};
}


/** Google AROUND(X) — undocumented; reliability varies. Prefer for noise trim. */
function aroundQuery(a: string, b: string, distance = 4): string {
	const left = String(a || '').replace(/"/g, '').trim();
	const right = String(b || '').replace(/"/g, '').trim();
	if (!left || !right) return [left, right].filter(Boolean).join(' ');
	const x = Math.max(1, Math.min(20, Math.floor(distance)));
	const L = /\s/.test(left) ? `"${left}"` : left;
	const R = /\s/.test(right) ? `"${right}"` : right;
	return `${L} AROUND(${x}) ${R}`;
}

function quoteName(name: string): string {
	return `"${String(name || '').replace(/"/g, '').trim()}"`;
}

function nameVariants(card: IdFirstAnchorCard): string[] {
	const out = [card.canonicalName, ...card.formerNames, ...card.aliases.slice(0, 4)];
	return [...new Set(out.map((n) => String(n || '').trim()).filter((n) => n.length >= 3))].slice(0, 6);
}

function withGeo(card: IdFirstAnchorCard, q: string): string {
	if (!card.nameIsGeneric) return q;
	const bits = [card.city, card.state].filter(Boolean).join(' ');
	return bits ? `${q} ${bits}` : q;
}

/** Phase 2 — query buckets in code (not via LLM). */
export function buildSearchBuckets(card: IdFirstAnchorCard): IdFirstSearchQuery[] {
	const queries: IdFirstSearchQuery[] = [];
	const ids = card.ids;

	const push = (bucket: IdFirstBucketId, q: string, nameVariant = card.canonicalName) => {
		const cleaned = q.replace(/\s+/g, ' ').trim();
		if (!cleaned) return;
		queries.push({ bucket, q: cleaned, nameVariant });
	};

	// Bucket A — exact IDs (keep queries short; heavy OR/parens starve flaky engines)
	if (ids.finraCrd) {
		push('id_exact', `CRD ${ids.finraCrd} BrokerCheck FINRA`);
		push('id_exact', `CRD#${ids.finraCrd} FINRA`);
		push('id_exact', `CRD ${ids.finraCrd} ${quoteName(card.canonicalName)}`);
	}
	if (ids.secBd) push('id_exact', `${ids.secBd} SEC BrokerCheck`);
	if (ids.secIa) push('id_exact', `${ids.secIa} AdviserInfo "Form ADV"`);
	if (ids.secCik) push('id_exact', `CIK ${ids.secCik} EDGAR SEC`);
	if (ids.nmls) push('id_exact', `NMLS ${ids.nmls} "consumer access"`);
	if (ids.ein) push('id_exact', `EIN ${ids.ein} ${quoteName(card.canonicalName)}`);
	if (ids.txSos) push('id_exact', `${ids.txSos} Texas "Secretary of State"`);
	if (ids.txTaxpayer) push('id_exact', `${ids.txTaxpayer} Texas taxpayer Comptroller`);
	if (ids.fdicCert) push('id_exact', `FDIC ${ids.fdicCert} BankFind`);
	if (ids.rssd) push('id_exact', `RSSD ${ids.rssd} Federal Reserve`);
	if (ids.lei) push('id_exact', `${ids.lei} LEI GLEIF`);
	if (ids.okMl) push('id_exact', `${ids.okMl} Oklahoma NMLS`);

	// Buckets B–D — one keyword per query (long forms scored in hit text, not SearX OR trees)
	// Distinctive 3+ word names: bare quoted term only (no keyword couples).
	for (const name of nameVariants(card)) {
		const qn = quoteName(name);
		const nameTokens = name.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
		const bareNameOnly = !card.nameIsGeneric && nameTokens.length >= 3;
		if (!card.nameIsGeneric) {
			push('gov_registry', qn, name);
		}
		if (bareNameOnly) continue;
		for (const kw of ['BrokerCheck', 'ADV', 'SOS', 'NMLS', 'EDGAR'] as const) {
			push('gov_registry', withGeo(card, `${qn} ${kw}`), name);
		}
		for (const kw of ['deed', 'mortgage', 'grantor', 'parcel', 'UCC', 'lien'] as const) {
			push('deeds_and_public', withGeo(card, `${qn} ${kw}`), name);
		}
		for (const kw of ['lawsuit', 'docket', 'arbitration', 'subsidiary', 'acquired', 'merger', 'owner', 'trustee', 'broker', 'agree', '13D', '13G'] as const) {
			const aroundable = new Set(['lawsuit', 'subsidiary', 'acquired', 'merger', 'owner', 'trustee']);
			const q =
				aroundable.has(kw) && !card.nameIsGeneric
					? withGeo(card, aroundQuery(name, kw, kw === 'subsidiary' ? 6 : 5))
					: withGeo(card, `${qn} ${kw}`);
			push('court_and_news', q, name);
		}
	}

	// Cap total queries to keep runs bounded
	return queries.slice(0, 36);
}

function hardRejectHit(hit: IdFirstRawHit): string | null {
	const blob = `${hit.title}\n${hit.url}\n${hit.snippet}`.toLowerCase();
	const host = hostOf(hit.url);
	if (!hit.url || hit.url === '#') return 'empty_url';
	if (/login|signin|sign-in|password|subscribe-wall|captcha/.test(blob) && blob.length < 200) {
		return 'login_wallish';
	}
	if (/cheap.*(seo|backlink)|viagra|casino slots|crypto airdrop/.test(blob)) return 'spam';
	if (INVERTED_BANK_RE.test(hit.title.trim())) return 'inverted_bank_stub';
	if (host.includes('stocktwits') || host.includes('seekingalpha.com/symbol/')) {
		/* allow but scorer may downrank */
	}
	return null;
}

function textHasAny(hay: string, needles: string[]): boolean {
	const h = hay.toLowerCase();
	return needles.some((n) => n && h.includes(n.toLowerCase()));
}

/** Phase 3 — deterministic gate before Ollama. */
export function scoreHit(hit: IdFirstRawHit, card: IdFirstAnchorCard): IdFirstScoredHit {
	const reject = hardRejectHit(hit);
	if (reject) {
		return {
			...hit,
			score: 0,
			reasons: [],
			outOfStateDeedCandidate: false,
			rejected: true,
			rejectReason: reject,
		};
	}

	const blob = `${hit.title}\n${hit.url}\n${hit.snippet}`;
	const host = hostOf(hit.url);
	let score = 0;
	const reasons: string[] = [];
	const ids = card.ids;

	const idTokens: string[] = [];
	if (ids.finraCrd) idTokens.push(ids.finraCrd, `CRD ${ids.finraCrd}`, `CRD#${ids.finraCrd}`);
	if (ids.secBd) idTokens.push(ids.secBd);
	if (ids.secIa) idTokens.push(ids.secIa);
	if (ids.secCik) idTokens.push(ids.secCik, ids.secCik.replace(/^0+/, ''), `CIK ${ids.secCik}`);
	if (ids.nmls) idTokens.push(ids.nmls, `NMLS ${ids.nmls}`);
	if (ids.ein) idTokens.push(ids.ein, digitsOnly(ids.ein));
	if (ids.txSos) idTokens.push(ids.txSos);
	if (ids.txTaxpayer) idTokens.push(ids.txTaxpayer);
	if (ids.fdicCert) idTokens.push(ids.fdicCert, `FDIC ${ids.fdicCert}`);
	if (ids.rssd) idTokens.push(ids.rssd, `RSSD ${ids.rssd}`);
	if (ids.lei) idTokens.push(ids.lei);
	if (ids.okMl) idTokens.push(ids.okMl);

	if (textHasAny(blob, idTokens)) {
		score += 50;
		reasons.push('hard_id_match');
	} else if (hit.bucket === 'id_exact') {
		// SearXNG often omits the matched ID from the short snippet; credit the ID query bucket.
		score += 35;
		reasons.push('id_bucket_hit');
	}

	// Never score bare 2-letter state alone (NY/FL/TX flood news wires).
	const strongGeo = [
		...(card.city && String(card.city).length >= 3 ? [card.city] : []),
		...(card.zip ? [card.zip] : []),
		...card.streetAddresses.flatMap((a) => {
			const line = a.split(',')[0] || a;
			return line.length >= 8 ? [a, line] : [];
		}),
		...card.officerNames.filter((n) => String(n).trim().split(/\s+/).length >= 2),
	].filter(Boolean) as string[];

	if (textHasAny(blob, strongGeo)) {
		score += 25;
		reasons.push('geo_or_officer_match');
	} else if (
		card.state &&
		card.state.length === 2 &&
		new RegExp(`\\b${card.state}\\b`, 'i').test(blob) &&
		textHasAny(blob, [card.canonicalName, ...card.formerNames, ...(card.city ? [card.city] : [])])
	) {
		score += 15;
		reasons.push('state_with_name');
	}

	if (TRUST_HOST_RE.test(host) || TRUST_HOST_RE.test(blob)) {
		score += 15;
		reasons.push('trust_domain');
	}

	// Conflict: foreign state + wrong sector noise (e.g. FL Kovack OCR vs Dallas FO)
	const stateHits = blob.match(
		/\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/g,
	);
	if (stateHits && card.homeStates.length) {
		const foreign = stateHits
			.map((s) => s.toUpperCase())
			.filter((s) => !card.homeStates.includes(s));
		const homeHit = stateHits.some((s) => card.homeStates.includes(s.toUpperCase()));
		if (foreign.length && !homeHit && !reasons.includes('hard_id_match')) {
			score -= 30;
			reasons.push('conflicting_state');
		}
	}

	let outOfStateDeedCandidate = false;
	if (hit.bucket === 'deeds_and_public') {
		const deedish = /deed|mortgage|grantor|grantee|lien|recorder|parcel|ucc/i.test(blob);
		if (deedish) {
			const st = (stateHits || []).map((s) => s.toUpperCase());
			const nonHome = st.filter((s) => !card.homeStates.includes(s) && !TX_OK.has(s));
			// Also flag non-TX/OK explicitly when home is TX/OK-heavy
			const nonTxOk = st.filter((s) => !TX_OK.has(s));
			if (nonHome.length || (card.homeStates.some((s) => TX_OK.has(s)) && nonTxOk.length)) {
				outOfStateDeedCandidate = true;
				reasons.push('out_of_state_deed_candidate');
			}
		}
	}

	// Name presence: title match clears gate with trust domain (15+15=30); snippet-only is weaker
	const nameNeedles = [card.canonicalName, ...card.formerNames].filter(Boolean);
	const titleBlob = `${hit.title}\n${hit.url}`;
	if (textHasAny(titleBlob, nameNeedles)) {
		score += 15;
		reasons.push('name_in_title');
	} else if (textHasAny(blob, nameNeedles)) {
		score += 10;
		reasons.push('name_in_snippet');
	}

	return {
		...hit,
		score: Math.max(0, Math.min(100, score)),
		reasons,
		outOfStateDeedCandidate,
	};
}

export function filterScoredHits(
	hits: IdFirstScoredHit[],
	opts: { minScore: number; maxPerBucket: number },
): IdFirstScoredHit[] {
	const byBucket = new Map<IdFirstBucketId, IdFirstScoredHit[]>();
	for (const h of hits) {
		if (h.rejected || h.score < opts.minScore) continue;
		// Court/news: require name or hard-ID signal so NY/geo-only wire noise never reaches Ollama
		if (h.bucket === 'court_and_news') {
			const hasNameOrId = h.reasons.some((r) =>
				['hard_id_match', 'id_bucket_hit', 'name_in_title', 'name_in_snippet', 'state_with_name'].includes(
					r,
				),
			);
			if (!hasNameOrId) continue;
		}
		const arr = byBucket.get(h.bucket) || [];
		arr.push(h);
		byBucket.set(h.bucket, arr);
	}
	const out: IdFirstScoredHit[] = [];
	for (const [, arr] of byBucket) {
		arr.sort((a, b) => b.score - a.score);
		// Dedupe by URL
		const seen = new Set<string>();
		for (const h of arr) {
			const key = h.url.split('#')[0].toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(h);
			if (seen.size >= opts.maxPerBucket) break;
		}
	}
	return out;
}

function categoriesForBucket(bucket: IdFirstBucketId): string {
	// techno SearXNG often has general engines (DDG/Google CSE) suspended;
	// news engines still return. Always include news as a fallback channel.
	if (bucket === 'court_and_news') return 'news,general';
	if (bucket === 'deeds_and_public') return 'general,news';
	return 'general,news';
}

async function runSearxQueries(
	queries: IdFirstSearchQuery[],
	searxLimit: number,
): Promise<IdFirstRawHit[]> {
	const preferHosts = [
		'sec.gov',
		'finra.org',
		'brokercheck.finra.org',
		'adviserinfo.sec.gov',
		'courtlistener.com',
		'oscn.net',
		'cfpb.gov',
		'fdic.gov',
	];
	/** Parallel bucket queries — Stage-1 fast discovery (was serial). */
	const settled = await Promise.allSettled(
		queries.map(async (q) => {
			const res = await searchWeb({
				query: q.q,
				limit: searxLimit,
				categories: categoriesForBucket(q.bucket),
				preferHosts,
			});
			return { q, res };
		}),
	);
	const hits: IdFirstRawHit[] = [];
	for (const s of settled) {
		if (s.status !== 'fulfilled') continue;
		const { q, res } = s.value;
		if (!res.ok) continue;
		for (const h of res.hits || []) {
			hits.push({
				bucket: q.bucket,
				query: q.q,
				title: h.title || '',
				url: h.url || '',
				snippet: h.snippet || '',
				engine: h.engine,
			});
		}
	}
	return hits;
}

function packSnippetsForOllama(hits: IdFirstScoredHit[], maxChars = 5500): string {
	const lines: string[] = [];
	let used = 0;
	for (const h of hits) {
		const pageBody = String((h as IdFirstScoredHit & { pageText?: string }).pageText || '').trim();
		const evidence = pageBody
			? `page: ${pageBody.slice(0, 2_400)}`
			: `snippet: ${h.snippet.slice(0, 500)}`;
		const block = [
			`[${h.bucket} score=${h.score} reasons=${h.reasons.join(',')}]`,
			`title: ${h.title}`,
			`url: ${h.url}`,
			evidence,
			h.outOfStateDeedCandidate ? 'flag: out_of_state_deed_candidate' : '',
		]
			.filter(Boolean)
			.join('\n');
		if (used + block.length > maxChars) break;
		lines.push(block);
		used += block.length + 2;
	}
	return lines.join('\n\n');
}

function anchorCardPrompt(card: IdFirstAnchorCard): string {
	const idLines = Object.entries(card.ids)
		.filter(([k, v]) => k !== 'other' && v)
		.map(([k, v]) => `${k}=${v}`);
	for (const o of card.ids.other.slice(0, 8)) idLines.push(`${o.scheme}=${o.value}`);
	const idMap = buildIdentifiersMap(card);
	const categoryHeader = formatCategoryIdHeader({
		category: resolveProfileCategory(card.entityType),
		slug: card.slug,
		profile_id: card.profileId,
		source_ids: [
			card.ids.secBd ? (String(card.ids.secBd).startsWith('8-') ? `sec-bd:${card.ids.secBd}` : `sec-bd:${card.ids.secBd}`) : '',
			card.ids.lei ? `lei:${card.ids.lei}` : '',
			...card.ids.other
				.filter((o) => String(o.scheme || '').toLowerCase() === 'source_id')
				.map((o) => String(o.value || '').trim())
				.filter(Boolean),
		].filter(Boolean),
		ids: {
			wikidata_qid: card.ids.wikidataQid || undefined,
			finra_crd: card.ids.finraCrd || undefined,
			lei: card.ids.lei || undefined,
			sec_bd: card.ids.secBd || undefined,
			tx_sos_file: card.ids.txSos || undefined,
			tx_taxpayer: card.ids.txTaxpayer || undefined,
			sam_uei: card.ids.other.find((o) => /^us-sam-uei:/i.test(o.value))?.value?.replace(/^us-sam-uei:/i, ''),
			cage: card.ids.other.find((o) => /^cage:/i.test(o.value))?.value?.replace(/^cage:/i, ''),
			ticker: undefined,
			parcel_or_facility_id:
				card.ids.nrhpRefs?.[0]
					? `nrhp:${card.ids.nrhpRefs[0]}`
					: card.ids.npsUnitCode
						? `nps-unit:${card.ids.npsUnitCode}`
						: undefined,
			agency_code: undefined,
			institution_code: undefined,
			registry_or_agency_code: undefined,
		},
	});
	return [
		`Category IDs: ${categoryHeader}`,
		`entity_id: ${card.profileId}`,
		`entity_slug: ${card.slug}`,
		`canonical_name: ${card.canonicalName}`,
		`entity_type: ${card.entityType}`,
		`aliases: ${card.aliases.slice(0, 8).join(' | ') || '(none)'}`,
		`former_names: ${card.formerNames.join(' | ') || '(none)'}`,
		`geo: ${[card.city, card.state, card.zip].filter(Boolean).join(', ') || '(unknown)'}`,
		`streets: ${card.streetAddresses.slice(0, 3).join(' | ') || '(none)'}`,
		`officers: ${card.officerNames.slice(0, 5).join(' | ') || '(none)'}`,
		`hard_ids: ${idLines.join('; ') || '(none)'}`,
		`identifiers_json: ${JSON.stringify(idMap)}`,
		`home_states: ${card.homeStates.join(',') || '(none)'}`,
	].join('\n');
}

/** Phase 4 — Ollama extract for one bucket. */
export async function extractFindingsForBucket(args: {
	card: IdFirstAnchorCard;
	bucket: IdFirstBucketId;
	hits: IdFirstScoredHit[];
	model?: string;
}): Promise<IdFirstExtractResult> {
	const { card, bucket, hits } = args;
	const model = args.model || DEFAULT_RESEARCH_MODEL;
	if (!hits.length) {
		return { entity_id: card.profileId, bucket, findings: [], model };
	}

	const idMap = buildIdentifiersMap(card);
	const system = `You extract ONLY facts that belong to the Anchor Card entity.
Return strict JSON matching the schema.
ALWAYS-INCLUDE-IDS: Echo the Category IDs header (slug · profile_id · source_id · category registry keys). Top-level and every finding MUST include entity_slug and a full identifiers object with keys entity_slug, us_finra_crd, us_sec_bd, us_sec_ia, us_sec_cik, us_nmls, us_ein, lei, tx_sos, tx_taxpayer, ok_ml, wikidata_qid, us_nrhp, nps_unit_code. Copy known Anchor Card IDs; set unknown keys to null. NEVER invent or guess CRD, CIK, NMLS, EIN, LEI, Wikidata Q-IDs, NRHP refs, or NPS unit codes. Reject the extract if entity_slug or entity_id is missing.
Every finding MUST include evidence_quote (copied from a snippet) and source_record_id (instrument/docket/SEC release/file number/NRHP ref when present in the snippet, else null).
For category "identifier", ALWAYS set payload.scheme and payload.value (scheme one of: finra_crd, sec_bd, sec_ia, sec_cik, nmls, irs_ein, tx_sos, tx_taxpayer, wikidata, nrhp, nps_unit, source_id). Only copy values visible in snippets.
For category "location", set payload.rawAddress. For category "officer", set payload.peerName (and peerSlug when known).
Self-validation: if you cannot cite a shared hard ID OR at least two corroborating attributes (exact address, officer name, city+state with distinctive firm name), set match_confidence to "ambiguous".
Never merge on bare acronyms (BFC, PEAK). Prefer match_confidence "probable" for single-attribute out-of-state deeds/courts.
Do not emit identifier findings for formation dates, home states, or officer lists — use location/officer/news categories instead.`;

	const user = `ANCHOR CARD\n${anchorCardPrompt(card)}\n\nCANONICAL_IDENTIFIERS_JSON\n${JSON.stringify(idMap)}\n\nSEARCH BUCKET: ${bucket}\n\nSNIPPETS\n${packSnippetsForOllama(hits)}\n\nExtract findings for this entity only. Echo identifiers on every finding.`;

	try {
		const res = await ollamaChat({
			model,
			think: false,
			optionMode: 'extract',
			format: FINDINGS_SCHEMA,
			activityLabel: `id-first extract (${bucket})`,
			messages: [
				{ role: 'system', content: system },
				{ role: 'user', content: user },
			],
			ollamaOptions: { temperature: 0, num_predict: 2048 },
		});
		const text = assistantMessageText(res.message) || '';
		const parsed = JSON.parse(text) as { entity_id?: string; findings?: IdFirstFinding[] };
		const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
		return {
			entity_id: String(parsed.entity_id || card.profileId),
			bucket,
			findings: findings.map((f) => normalizeFinding(f, card)),
			model,
		};
	} catch (e) {
		return {
			entity_id: card.profileId,
			bucket,
			findings: [],
			model,
			rawError: e instanceof Error ? e.message : String(e),
		};
	}
}

function mergeIdentifiersMap(
	card: IdFirstAnchorCard,
	partial?: Partial<IdFirstIdentifiersMap> | null,
): IdFirstIdentifiersMap {
	const base = buildIdentifiersMap(card);
	if (!partial || typeof partial !== 'object') return base;
	const out: IdFirstIdentifiersMap = { ...base };
	for (const key of Object.keys(base) as Array<keyof IdFirstIdentifiersMap>) {
		if (key === 'entity_slug') {
			out.entity_slug = String(partial.entity_slug || base.entity_slug || card.slug);
			continue;
		}
		const v = partial[key];
		if (v === undefined) continue;
		if (v === null || v === '') {
			// Keep anchor value when model nulls a known ID; only leave null if anchor also null
			continue;
		}
		const s = String(v).trim();
		if (!s) continue;
		// Never invent: only accept values already on the anchor OR clearly present as same shape
		const known = base[key];
		if (known && s.toLowerCase() !== String(known).toLowerCase()) {
			// Conflicting invented ID → keep anchor
			continue;
		}
		out[key] = s;
	}
	return out;
}

function normalizeFinding(f: Partial<IdFirstFinding>, card: IdFirstAnchorCard): IdFirstFinding {
	const conf = String(f.match_confidence || 'ambiguous');
	const match_confidence =
		conf === 'confirmed' || conf === 'probable' || conf === 'ambiguous' ? conf : 'ambiguous';
	const source_record_id =
		f.source_record_id === undefined || f.source_record_id === null || f.source_record_id === ''
			? null
			: String(f.source_record_id).slice(0, 200);
	return {
		category: (f.category as IdFirstFinding['category']) || 'news',
		match_confidence,
		entity_slug: String(f.entity_slug || card.slug),
		identifiers: mergeIdentifiersMap(card, f.identifiers),
		state_or_jurisdiction: f.state_or_jurisdiction ?? null,
		date: f.date ?? null,
		title: String(f.title || '').slice(0, 300),
		summary: String(f.summary || '').slice(0, 1200),
		source_url: String(f.source_url || ''),
		source_type: (f.source_type as IdFirstFinding['source_type']) || 'other',
		source_record_id,
		evidence_quote: String(f.evidence_quote || '').slice(0, 500),
		payload: f.payload,
	};
}

function findingHasEvidence(f: IdFirstFinding): boolean {
	return Boolean(f.evidence_quote && f.evidence_quote.trim().length >= 8 && f.source_url);
}

/** Downgrade LLM "confirmed" without evidence; upgrade when payload/quote cites a known hard ID. */
export function gateFindingConfidence(f: IdFirstFinding, card?: IdFirstAnchorCard): IdFirstFinding {
	if (!findingHasEvidence(f)) {
		return { ...f, match_confidence: 'ambiguous' };
	}
	let conf = f.match_confidence;
	if (conf === 'confirmed' && f.evidence_quote.trim().length < 12) {
		conf = 'probable';
	}
	if (card && (conf === 'probable' || conf === 'ambiguous')) {
		const blob = `${f.evidence_quote}\n${f.summary}\n${f.payload?.value || ''}`.toLowerCase();
		const ids = card.ids;
		const hard = [
			ids.finraCrd,
			ids.secBd,
			ids.secIa,
			ids.secCik,
			ids.nmls,
			ids.ein,
			ids.txSos,
			ids.txTaxpayer,
		].filter(Boolean) as string[];
		if (hard.some((id) => id.length >= 4 && blob.includes(id.toLowerCase()))) {
			conf = 'confirmed';
		}
	}
	return { ...f, match_confidence: conf };
}

/** Pull scheme/value from finding payload or evidence text when Ollama omits payload. */
function inferIdentifierFromFinding(f: IdFirstFinding): { scheme: string; value: string } | null {
	const mapped = mapIdentifierScheme(f.payload?.scheme, f.payload?.value || '');
	if (mapped) return mapped;
	const blob = `${f.title}\n${f.summary}\n${f.evidence_quote}\n${f.payload?.value || ''}`;
	const crd = blob.match(/\bCRD\s*#?\s*(\d{4,8})\b/i);
	if (crd) return { scheme: 'finra_crd', value: crd[1] };
	const bd = blob.match(/\b(8-\d{4,7})\b/);
	if (bd) return { scheme: 'source_id', value: `sec-bd:${bd[1]}` };
	const ia = blob.match(/\b(80[12]-\d{4,7})\b/);
	if (ia) return { scheme: 'source_id', value: `sec-ia:${ia[1]}` };
	const cik = blob.match(/\bCIK\s*#?\s*(\d{1,10})\b/i);
	if (cik) return { scheme: 'sec_cik', value: digitsOnly(cik[1]).padStart(10, '0') };
	const nmls = blob.match(/\bNMLS\s*#?\s*(\d{4,10})\b/i);
	if (nmls) return { scheme: 'source_id', value: `nmls:${nmls[1]}` };
	const ein = blob.match(/\bEIN\s*#?\s*(\d{2}-?\d{7})\b/i);
	if (ein) {
		const d = digitsOnly(ein[1]);
		if (d.length === 9) return { scheme: 'irs_ein', value: `${d.slice(0, 2)}-${d.slice(2)}` };
	}
	const nrhp = blob.match(/\b(?:NRHP|National\s+Register)\s*#?\s*(\d{7,10})\b/i) || blob.match(/\bnrhp:(\d{7,10})\b/i);
	if (nrhp) return { scheme: 'source_id', value: `nrhp:${nrhp[1]}` };
	const nps = blob.match(/\b(?:NPS\s+unit|park\s+code)\s*[:#]?\s*([A-Z]{4,6})\b/i) || blob.match(/\bnps[_-]?unit:([A-Za-z]{4,6})\b/i);
	if (nps) return { scheme: 'source_id', value: `nps-unit:${nps[1]!.toUpperCase()}` };
	return null;
}

function mapIdentifierScheme(rawScheme: string | undefined, value: string): { scheme: string; value: string } | null {
	const s = String(rawScheme || '').toLowerCase();
	const v = String(value || '').trim();
	if (!v) return null;
	if (s === 'finra_crd' || s === 'crd') return { scheme: 'finra_crd', value: digitsOnly(v) };
	if (s === 'sec_cik' || s === 'cik') return { scheme: 'sec_cik', value: digitsOnly(v).padStart(10, '0') };
	if (s === 'irs_ein' || s === 'ein') {
		const d = digitsOnly(v);
		if (d.length !== 9) return null;
		return { scheme: 'irs_ein', value: `${d.slice(0, 2)}-${d.slice(2)}` };
	}
	if (s === 'tx_sos' || s === 'tx_sos_file') return { scheme: 'tx_sos_file', value: v };
	if (s === 'tx_taxpayer') return { scheme: 'tx_taxpayer', value: v };
	if (s === 'nmls') return { scheme: 'source_id', value: `nmls:${digitsOnly(v)}` };
	if (s === 'sec_bd' || s === 'bd') {
		const m = v.match(/8-\d+/i) || [`8-${digitsOnly(v)}`];
		return { scheme: 'source_id', value: `sec-bd:${m[0]}` };
	}
	if (s === 'sec_ia' || s === 'ia') {
		const m = v.match(/80[12]-\d+/i);
		if (!m) return null;
		return { scheme: 'source_id', value: `sec-ia:${m[0]}` };
	}
	if (s === 'nrhp' || s === 'national_register') {
		const d = digitsOnly(v);
		if (d.length < 7 || d.length > 10) return null;
		return { scheme: 'source_id', value: `nrhp:${d}` };
	}
	if (s === 'nps_unit' || s === 'nps-unit' || s === 'park_code') {
		const code = v.replace(/^nps[_-]?unit:/i, '').trim().toUpperCase();
		if (!/^[A-Z]{4,6}$/.test(code)) return null;
		return { scheme: 'source_id', value: `nps-unit:${code}` };
	}
	if (s === 'source_id') return { scheme: 'source_id', value: v };
	return null;
}

/** Phase 5 — plan write actions (commit happens in applyWriteActions). */
export function planWriteActions(
	card: IdFirstAnchorCard,
	findings: IdFirstFinding[],
): IdFirstWriteAction[] {
	const actions: IdFirstWriteAction[] = [];
	const seen = new Set<string>();
	for (const raw of findings) {
		const f = gateFindingConfidence(raw, card);
		const dedupe = sha256Key([
			f.category,
			f.title.toLowerCase(),
			f.source_url,
			f.payload?.scheme || '',
			f.payload?.value || '',
		]);
		if (seen.has(dedupe)) continue;
		seen.add(dedupe);
		if (f.match_confidence === 'ambiguous') {
			actions.push({ kind: 'quarantine', finding: f, reason: 'ambiguous_or_weak_evidence' });
			continue;
		}
		if (f.match_confidence === 'probable') {
			actions.push({
				kind: 'alignment_probable',
				finding: f,
				score: f.category === 'deed' || f.category === 'court' ? 0.45 : 0.38,
			});
			continue;
		}
		// confirmed
		if (f.category === 'identifier') {
			const mapped = inferIdentifierFromFinding(f);
			if (!mapped) {
				actions.push({ kind: 'quarantine', finding: f, reason: 'confirmed_id_unmapped' });
				continue;
			}
			// Never invent conflicting CRD when one already exists
			if (mapped.scheme === 'finra_crd' && card.ids.finraCrd && mapped.value !== card.ids.finraCrd) {
				actions.push({ kind: 'quarantine', finding: f, reason: 'crd_conflict' });
				continue;
			}
			actions.push({ kind: 'identifier', scheme: mapped.scheme, value: mapped.value, finding: f });
			continue;
		}
		if (f.category === 'location' && f.payload?.rawAddress) {
			actions.push({ kind: 'location', raw: f.payload.rawAddress, finding: f });
			continue;
		}
		if (f.category === 'deed' || f.category === 'court' || f.category === 'news' || f.category === 'ownership') {
			const summary = `[${f.category}] ${f.title} — ${f.summary}`.slice(0, 900);
			actions.push({
				kind: 'timeline',
				title: String(f.title || f.category).slice(0, 400),
				eventDate: f.date,
				summary: `${summary}\nSource: ${f.source_url}\nEvidence: ${f.evidence_quote}`.slice(0, 1200),
				finding: f,
			});
			continue;
		}
		if (f.category === 'officer') {
			actions.push({
				kind: 'alignment_probable',
				finding: f,
				score: 0.42,
			});
			continue;
		}
		actions.push({ kind: 'quarantine', finding: f, reason: 'confirmed_unhandled_category' });
	}
	return actions;
}

export async function applyWriteActions(args: {
	card: IdFirstAnchorCard;
	actions: IdFirstWriteAction[];
	dryRun: boolean;
	commitConfirmed: boolean;
	stageProbable: boolean;
	quarantineDir: string;
}): Promise<{ committed: string[]; quarantined: string[] }> {
	const committed: string[] = [];
	const quarantined: string[] = [];
	fs.mkdirSync(args.quarantineDir, { recursive: true });

	for (const action of args.actions) {
		if (action.kind === 'quarantine') {
			const file = path.join(
				args.quarantineDir,
				`${args.card.profileId.slice(0, 8)}-${sha256Key([action.finding.title, action.finding.source_url])}.json`,
			);
			if (!args.dryRun) {
				fs.writeFileSync(
					file,
					JSON.stringify({ card: args.card.slug, action, at: new Date().toISOString() }, null, 2),
				);
			}
			quarantined.push(`${action.reason}:${action.finding.title.slice(0, 60)}`);
			continue;
		}

		if (action.kind === 'alignment_probable') {
			if (!args.stageProbable) {
				quarantined.push(`probable_skipped:${action.finding.title.slice(0, 60)}`);
				continue;
			}
			const rationale = `ID-first probable (${action.finding.category}): ${action.finding.summary}`.slice(
				0,
				1000,
			);
			const dedupeKey = sha256Key([
				CORPUS,
				'probable',
				args.card.profileId,
				action.finding.source_url,
				action.finding.title,
			]);
			if (!args.dryRun) {
				upsertAlignmentCandidate({
					dedupeKey,
					leftProfileId: args.card.profileId,
					rightProfileId: null,
					alignmentKind:
						action.finding.category === 'deed' || action.finding.category === 'court'
							? 'county_filing_match'
							: 'cross_source_mention',
					score: action.score,
					cautionTier: 'closer_look',
					status: 'proposed',
					rationale,
					evidence: [
						{
							corpus: CORPUS,
							label: action.finding.title.slice(0, 120),
							url: action.finding.source_url || null,
							sourceRef: action.finding.source_record_id || null,
							snippet: action.finding.evidence_quote.slice(0, 400),
							date: action.finding.date,
						},
					],
				});
			}
			committed.push(`probable→alignments:${action.finding.title.slice(0, 60)}`);
			continue;
		}

		if (!args.commitConfirmed) {
			committed.push(`dry_confirmed:${action.kind}:${action.finding.title.slice(0, 40)}`);
			continue;
		}
		if (args.dryRun) {
			committed.push(`would_commit:${action.kind}:${action.finding.title.slice(0, 40)}`);
			continue;
		}

		if (action.kind === 'identifier') {
			addIdentifier({
				profileId: args.card.profileId,
				scheme: action.scheme as 'source_id',
				value: action.value,
				sourceCorpus: CORPUS,
			});
			committed.push(`identifier:${action.scheme}=${action.value}`);
		} else if (action.kind === 'location') {
			addLocation({
				profileId: args.card.profileId,
				raw: action.raw,
				role: 'associated',
				confirmed: false,
				sourceCorpus: CORPUS,
			});
			committed.push(`location:${action.raw.slice(0, 60)}`);
		} else if (action.kind === 'timeline') {
			const angle =
				action.finding.category === 'deed'
					? 'land_records'
					: action.finding.category === 'court'
						? 'regulatory_finra'
						: 'corporate';
			const recordId =
				action.finding.source_record_id ||
				(action.finding.source_url
					? `url:${sha256Key([CORPUS, action.finding.source_url]).slice(0, 20)}`
					: null);
			upsertTimelineEntry({
				profileId: args.card.profileId,
				title: action.title || action.finding.title || action.finding.category,
				eventDate: action.eventDate,
				summary: action.summary,
				angle,
				entryKind: 'observation',
				sourceCorpus: CORPUS,
				sourceRecordId: recordId,
				dedupeHint: sha256Key([
					CORPUS,
					action.finding.source_url,
					action.finding.source_record_id || '',
					action.finding.title,
				]),
				metadata: {
					sourceUrl: action.finding.source_url,
					sourceRecordId: action.finding.source_record_id,
					evidenceQuote: action.finding.evidence_quote,
					matchConfidence: action.finding.match_confidence,
					category: action.finding.category,
					entitySlug: action.finding.entity_slug || args.card.slug,
					identifiers: action.finding.identifiers || buildIdentifiersMap(args.card),
				},
			});
			committed.push(`timeline:${action.finding.title.slice(0, 60)}`);
		}
	}

	return { committed, quarantined };
}

function resolveQuarantineDir(): string {
	const root = process.env.RESEARCH_APP || process.cwd();
	return path.join(root, '.data', 'id-first-hydrate', 'quarantine');
}

/** Full 5-phase pipeline for one profile. */
export async function runIdFirstHydrate(
	profileIdOrSlug: string,
	options: IdFirstHydrateOptions = {},
): Promise<IdFirstHydrateReport> {
	const t0 = Date.now();
	const dryRun = options.dryRun !== false; // default true
	const commitConfirmed = options.commitConfirmed === true;
	const stageProbable = options.stageProbable !== false;
	const seedOnly = options.seedOnly === true;
	const deepFetchPages = options.deepFetchPages === true && !seedOnly;
	const deepFetchLimit = Math.max(1, Math.min(12, options.deepFetchLimit ?? 6));
	const minScore = options.minScore ?? 25;
	const maxHitsPerBucket = options.maxHitsPerBucket ?? 8;
	const searxLimit = options.searxLimit ?? 8;

	const detail = getProfileDetail(profileIdOrSlug);
	if (!detail) {
		return {
			ok: false,
			profileId: '',
			slug: profileIdOrSlug,
			anchor: null as unknown as IdFirstAnchorCard,
			queries: [],
			rawHitCount: 0,
			scored: [],
			passedToOllama: 0,
			extracts: [],
			actions: [],
			committed: [],
			quarantined: [],
			dryRun,
			durationMs: Date.now() - t0,
			error: `profile not found: ${profileIdOrSlug}`,
		};
	}

	// Also surface strong anchors into deepen context (reuse existing collector)
	collectStrongAnchors(detail);

	const anchor = buildAnchorCard(detail);
	let queries = buildSearchBuckets(anchor);
	if (options.onlyBuckets?.length) {
		const allow = new Set(options.onlyBuckets);
		queries = queries.filter((q) => allow.has(q.bucket));
	}
	if (options.skipBuckets?.length) {
		const skip = new Set(options.skipBuckets);
		queries = queries.filter((q) => !skip.has(q.bucket));
	}

	const rawHits = await runSearxQueries(queries, searxLimit);
	const scored = rawHits.map((h) => scoreHit(h, anchor));
	let passed = filterScoredHits(scored, { minScore, maxPerBucket: maxHitsPerBucket });

	// Persist Stage-1 seeds into staging (loose coupling queue) even on seedOnly.
	let stagingJobId: string | null = null;
	try {
		stagingJobId = startStagingJob({
			kind: seedOnly ? 'two_speed_seed' : 'id_first_hydrate',
			profileId: anchor.profileId,
			entitySlug: anchor.slug,
			step: seedOnly ? 'fast_discovery' : 'deep_extract',
			metrics: {
				seedOnly,
				rawHits: rawHits.length,
				passed: passed.length,
				minScore,
			},
		});
		putStagingBlob({
			jobId: stagingJobId,
			profileId: anchor.profileId,
			kind: 'id_first_seeds',
			contentType: 'application/json',
			body: JSON.stringify({
				schema: 'two-speed-entity-seeds-v1',
				slug: anchor.slug,
				anchor: {
					name: anchor.canonicalName,
					entityType: anchor.entityType,
					city: anchor.city,
					state: anchor.state,
					zip: anchor.zip,
					streets: anchor.streetAddresses,
					ids: anchor.ids,
				},
				queries,
				seeds: passed.map((h) => ({
					entity_name: anchor.canonicalName,
					bucket: h.bucket,
					title: h.title,
					source_url: h.url,
					snippet: h.snippet,
					score: h.score,
					reasons: h.reasons,
				})),
			}),
			meta: { seedOnly, count: passed.length },
		});
		enqueuePromote({
			jobId: stagingJobId,
			profileId: anchor.profileId,
			entitySlug: anchor.slug,
			payloadKind: 'id_first_seed_batch',
			payload: {
				seedOnly,
				seedCount: passed.length,
				topUrls: passed.slice(0, 12).map((h) => h.url),
			},
		});
	} catch {
		stagingJobId = null;
	}

	if (seedOnly) {
		if (stagingJobId) {
			finishStagingJob(stagingJobId, {
				status: 'completed',
				step: 'fast_discovery_done',
				metrics: { seedCount: passed.length, durationMs: Date.now() - t0 },
			});
		}
		return {
			ok: true,
			profileId: anchor.profileId,
			slug: anchor.slug,
			anchor,
			queries,
			rawHitCount: rawHits.length,
			scored: scored.filter((s) => !s.rejected).sort((a, b) => b.score - a.score).slice(0, 40),
			passedToOllama: 0,
			extracts: [],
			actions: [],
			committed: [],
			quarantined: [],
			dryRun,
			durationMs: Date.now() - t0,
		};
	}

	if (deepFetchPages && passed.length) {
		const targets = passed.slice(0, deepFetchLimit);
		const fetched = await Promise.allSettled(
			targets.map(async (h) => {
				const ran = await runResearchTool('fetch_url', {
					url: h.url,
					maxChars: 8_000,
					maxPdfs: 0,
					downloadPdfs: false,
				});
				const r = (ran.result || {}) as Record<string, unknown>;
				const text = String(r.text || r.body || '')
					.replace(/\s+/g, ' ')
					.trim();
				return { url: h.url, text };
			}),
		);
		const byUrl = new Map<string, string>();
		for (const s of fetched) {
			if (s.status !== 'fulfilled' || !s.value.text || s.value.text.length < 80) continue;
			byUrl.set(s.value.url, s.value.text);
		}
		passed = passed.map((h) => {
			const pageText = byUrl.get(h.url);
			return pageText ? { ...h, pageText } : h;
		});
	}

	const extracts: IdFirstExtractResult[] = [];
	const byBucket = new Map<IdFirstBucketId, IdFirstScoredHit[]>();
	for (const h of passed) {
		const arr = byBucket.get(h.bucket) || [];
		arr.push(h);
		byBucket.set(h.bucket, arr);
	}
	for (const bucket of ['id_exact', 'gov_registry', 'deeds_and_public', 'court_and_news'] as IdFirstBucketId[]) {
		const hits = byBucket.get(bucket) || [];
		if (!hits.length) continue;
		extracts.push(
			await extractFindingsForBucket({
				card: anchor,
				bucket,
				hits,
				model: options.model,
			}),
		);
	}

	const findings = extracts.flatMap((e) => e.findings);
	const actions = planWriteActions(anchor, findings);
	const { committed, quarantined } = await applyWriteActions({
		card: anchor,
		actions,
		dryRun,
		commitConfirmed: commitConfirmed && !dryRun,
		stageProbable,
		quarantineDir: resolveQuarantineDir(),
	});

	if (stagingJobId) {
		finishStagingJob(stagingJobId, {
			status: 'completed',
			step: 'deep_extract_done',
			metrics: {
				passed: passed.length,
				extracts: extracts.length,
				committed: committed.length,
				durationMs: Date.now() - t0,
			},
		});
	}

	return {
		ok: true,
		profileId: anchor.profileId,
		slug: anchor.slug,
		anchor,
		queries,
		rawHitCount: rawHits.length,
		scored: scored.filter((s) => !s.rejected).sort((a, b) => b.score - a.score).slice(0, 40),
		passedToOllama: passed.length,
		extracts,
		actions,
		committed,
		quarantined,
		dryRun,
		durationMs: Date.now() - t0,
	};
}
