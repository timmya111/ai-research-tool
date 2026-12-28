/**
 * After Apply / enrich: extract named profiles from summary content,
 * match or create thin stubs, then queue Hydrate for each peer.
 */
import { runAutoProfileResearchPipeline } from '@/lib/research/profiles/autoResearchPipeline';
import { enrichProfile } from '@/lib/research/profiles/enrich';
import {
	looksLikeBareFunctionWordName,
	looksLikePhoneNumberName,
	looksLikeCalendarDateName,
	looksLikeMoneyOrMetricAmountName,
	looksLikePrepositionStateFragmentName,
	looksLikeRegistryIdOnlyName,
	looksLikeTooShortOrNonEntityMentionName,
	makeProfileSlug,
	normalizeText,
} from '@/lib/research/profiles/normalize';
import {
	findExistingOrgByNameOrAlias,
	findExistingProfileDuplicate,
	getProfile,
	getProfileDetail,
	upsertProfile,
	upsertProfileLink,
} from '@/lib/research/profiles/store';
import type { ProfileType } from '@/lib/research/profiles/types';

export type MentionCandidate = {
	name: string;
	profileType: ProfileType;
	slugHint?: string | null;
	source: 'slug' | 'bold' | 'legal_entity' | 'title_case';
};

export type MentionResolveResult = {
	name: string;
	profileType: ProfileType;
	action:
		| 'matched'
		| 'created'
		| 'skipped_self'
		| 'skipped_ambiguous'
		| 'skipped_invalid'
		| 'skipped_definition';
	profileId: string | null;
	slug: string | null;
};

export type FanOutMentionResearchResult = {
	subjectId: string;
	subjectSlug: string | null;
	candidates: number;
	resolved: MentionResolveResult[];
	peerIdsQueued: string[];
	errors: string[];
};

const STOP_BOLD = new Set(
	[
		'timeline',
		'education',
		'career',
		'overview',
		'sources',
		'research notes',
		'career highlights',
		'additional background',
		'touchpoints',
		'legal',
		'note',
		'notes',
		'phone',
		'web',
		'email',
		'address',
		'registered address',
		'corporate timeline',
		'company identifiers',
		'official company identifiers',
		'graph modeling note',
		'present',
		'formerly',
		'aka',
		'née',
		'nee',
		// Function-word / negation stubs (e.g. firm:not from bold "not" in prose)
		'not',
		'nor',
		'but',
		'if',
		'as',
		'at',
		'in',
		'on',
		'up',
		'no',
		'yes',
		'all',
		'any',
		'own',
		'per',
		'via',
		'etc',
		'inc',
		'llc',
		'ltd',
		'corp',
		'co',
		// Employment / board titles — never mint as standalone profiles
		'board chair',
		'board chairman',
		'board chairwoman',
		'board chairperson',
		'chairman',
		'chairwoman',
		'chairperson',
		'ceo',
		'chief executive officer',
		'president',
		'vice president',
		'director',
	].map((s) => s.toLowerCase()),
);

const SLUG_RE = /\b((?:firm|person|government|structure|nonprofit|education|region|historic_event|medical_hospital):[a-z0-9][a-z0-9-]{1,120})\b/gi;

const LEGAL_ENTITY_RE =
	/\b([A-Z][A-Za-z0-9&.'''\-]+(?:\s+[A-Z][A-Za-z0-9&.'''\-]+){0,7}\s+(?:Inc\.?|LLC|L\.?L\.?C\.?|Corp\.?|Corporation|Company|Co\.|Ltd\.?|L\.?P\.?|LLP|Holdings|Technologies|Group|Partners|Management|S\.?A\.?|S\.?L\.?|GmbH|AG|N\.?V\.?|PLC|P\.?C\.?))\b/g;

function guessTypeFromName(name: string, slugHint?: string | null): ProfileType {
	const slugType = slugHint?.split(':')[0];
	if (
		slugType === 'firm' ||
		slugType === 'person' ||
		slugType === 'government' ||
		slugType === 'structure' ||
		slugType === 'nonprofit' ||
		slugType === 'education' ||
		slugType === 'region' ||
		slugType === 'historic_event' ||
		slugType === 'medical_hospital'
	) {
		return slugType;
	}
	if (/\b(?:Ministry|Ministerio|Department|Council of Ministers|Republic of|United States|Agency|Bureau|Commission|Authority|Embassy)\b/i.test(name)) {
		return 'government';
	}
	if (/\b(?:University|College|Institute|School of)\b/i.test(name)) return 'education';
	if (
		/\b(?:Hospital|Medical Center|Clinic|Psychiatric|Correctional Facility|State Prison|County Jail|Detention Center|Boys Town|Orphanage)\b/i.test(
			name,
		)
	) {
		return 'medical_hospital';
	}
	if (
		/\b(?:Inc\.?|LLC|L\.?L\.?C\.?|Corp\.?|Corporation|Company|Co\.|Ltd\.?|Holdings|Technologies|Group|Partners|S\.?A\.?|S\.?L\.?|GmbH|PLC)\b/i.test(
			name,
		)
	) {
		return 'firm';
	}
	// Two–four Capitalized tokens, no digits → person (Unicode letters OK)
	const tokens = name.trim().split(/\s+/);
	if (
		tokens.length >= 2 &&
		tokens.length <= 5 &&
		tokens.every(
			(t) =>
				/^[\p{Lu}][\p{L}'''\-]+$/u.test(t) ||
				/^(?:[\p{Lu}]\.)$/u.test(t) ||
				/^(?:de|del|da|di|van|von|la|le|y)$/i.test(t),
		) &&
		!/\d/.test(name) &&
		!/\b(?:Inc|LLC|Corp|Ltd|Company|Group|Holdings|S\.?A\.?|S\.?L\.?)\b/i.test(name)
	) {
		return 'person';
	}
	return 'firm';
}

function cleanMentionName(raw: string): string {
	let s = String(raw || '')
		.replace(/[*_`#]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	// Trim trailing punctuation except legal-suffix dots (Inc. / S.A. / S.L. / Ltd.)
	s = s.replace(/^[,;:\-–—\s]+/, '');
	if (!/\b(?:Inc|Ltd|Corp|Co|S\.?\s*A|S\.?\s*L|L\.?\s*L\.?\s*C|GmbH|PLC)\.?$/i.test(s)) {
		s = s.replace(/[,;:\-–—.\s]+$/u, '');
	} else {
		s = s.replace(/[,;:\-–—\s]+$/u, '');
	}
	return s.trim();
}

/**
 * True for dictionary / category / case-type phrases that should never become
 * firm (or other) profiles — e.g. "non-Indians against Indian victims".
 * Real orgs with Inc/LLC/Agency/etc. are allowed through.
 */

/** OKCR / clerk deed heading chips — never mint as firm stubs from bold Timeline text. */
export function looksLikeLandRecordInstrumentLabel(name: string): boolean {
	const n = String(name || '').replace(/\s+/g, ' ').trim();
	if (!n) return false;
	// OKCR instrument I-YYYY-N (and common TX-style long numeric ids next to doc types)
	if (/\bI-\d{4}-\d+\b/i.test(n)) return true;
	// State · County: DOC TYPE … / County: …
	if (
		/\bCounty\s*:/i.test(n) &&
		/\b(?:REL(?:\s+MTG)?|ASSN\s+MTG|MEC\s+LIEN|PAR\s+REL|WARRANTY\s+DEED|QUIT\s*CLAIM|MTG|WD|EASE|RELEASE|LIEN|DEED|FILING|TAX\s+WAR|IRS\s+LIEN|RENTS|UNEMP)\b/i.test(
			n,
		)
	) {
		return true;
	}
	if (/[·•].*\bCounty\b/i.test(n)) return true;
	// Doc-type + year/instrumentish tail without a legal-entity suffix
	if (
		/^(?:REL(?:\s+MTG)?|ASSN\s+MTG|MEC\s+LIEN|PAR\s+REL|MTG|WD|EASE|RELEASE|TAX\s+WAR|IRS\s+LIEN)\b/i.test(
			n,
		) &&
		/\d{4}/.test(n) &&
		!/\b(?:Inc\.?|LLC|Ltd\.?|Corp\.?|Company|Holdings|Bank|Trust)\b/i.test(n)
	) {
		return true;
	}
	return false;
}

export function looksLikeDefinitionOrCategoryPhrase(name: string): boolean {
	const n = String(name || '').replace(/\s+/g, ' ').trim();
	if (!n) return false;
	if (
		/\b(?:Inc\.?|LLC|L\.?L\.?C\.?|Corp\.?|Corporation|Company|Co\.|Ltd\.?|L\.?P\.?|LLP|Holdings|Technologies|Group|Partners|Management|University|College|Hospital|Clinic|Foundation|Association|Society|Agency|Bureau|Commission|Authority|Department|Ministry|Embassy|Bank|Trust|PLC|GmbH|S\.?A\.?|S\.?L\.?|N\.?V\.?)\b/i.test(
			n,
		)
	) {
		return false;
	}
	// Relational / adversarial category phrasing ("X against Y", "X versus Y")
	if (/\b(?:against|versus|vs\.?)\b/i.test(n)) return true;
	// Demographic / victimology style "non-X …" without an org suffix
	if (
		/^non[- ]/i.test(n) &&
		/\b(?:indian|native|victim|victims|citizen|citizens|resident|residents|member|members|person|people|individual|individuals)\b/i.test(
			n,
		)
	) {
		return true;
	}
	// Short phrases dense with function words → definitional language, not a proper name
	const functionHits =
		n
			.toLowerCase()
			.match(
				/\b(?:against|versus|vs|between|among|within|without|during|before|after|under|over|from|with|for|and|or|the|a|an|of|to|by|as|into|onto|upon|toward|towards)\b/g,
			) || [];
	const tokens = n.split(/\s+/).filter(Boolean);
	if (tokens.length >= 3 && functionHits.length >= 2) return true;
	return false;
}

function looksLikeDomainOrUrlName(name: string): boolean {
	const n = String(name || '').replace(/\s+/g, '').trim();
	if (!n) return false;
	if (/^https?:\/\//i.test(n)) return true;
	if (/^(?:www\.)?[a-z0-9-]+\.(?:com|org|net|gov|edu|io|co|uk|info)(?:\/.*)?$/i.test(n)) return true;
	return false;
}

function isValidMentionName(name: string): boolean {
	if (!name || name.length < 3 || name.length > 90) return false;
	const lower = name.toLowerCase().trim();
	if (STOP_BOLD.has(lower)) return false;
	// Single-token stopwords / legal suffixes ("not", "inc", …) — never mint firm:not
	if (looksLikeBareFunctionWordName(name)) return false;
	// "(817) 460-8175" / tel:+1… are contact IDs, not entities
	if (looksLikePhoneNumberName(name)) return false;
	// "NMLS ID 3274" / "CRD #7350" are identifiers, not entities
	if (looksLikeRegistryIdOnlyName(name)) return false;
	// "$1.4B" / "1.4 billion" valuation chips — never mint firm:1-4b
	if (looksLikeMoneyOrMetricAmountName(name)) return false;
	if (looksLikeDefinitionOrCategoryPhrase(name)) return false;
	if (looksLikeLandRecordInstrumentLabel(name)) return false;
	if (looksLikeSectionOrPlaceLabel(name)) return false;
	// Reject "Sep 1976" / "Jul 2002" / bare years / "Pre-2016" / "Mid-2016" — timeline labels, not firms
	if (looksLikeCalendarDateName(name)) return false;
	if (looksLikeTooShortOrNonEntityMentionName(name)) return false;
	// Reject "OF, OKLAHOMA INC" / "of oklahoma" deed truncations
	if (looksLikePrepositionStateFragmentName(name)) return false;
	if (
		/^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/i.test(
			name,
		)
	) {
		return false;
	}
	if (/^(?:a|an|the|and|of|or|to|for|from|with|by|not|nor|but|if|as|at|in|on)\b/i.test(name)) return false;
	if (/^https?:\/\//i.test(name)) return false;
	if (looksLikeDomainOrUrlName(name)) return false;
	// Avoid pure labels like "CIF / NIF"
	if (/^[A-Z]{2,6}(?:\s*\/\s*[A-Z]{2,6})+$/.test(name)) return false;
	// National IDs / tax codes / bare CRDs (e.g. B50595743, 7824576)
	if (/^[A-Z]?\d{5,12}[A-Z]?$/i.test(name.replace(/\s+/g, ''))) return false;
	if (/^(?:CIF|NIF|CRD|CIK|EIN|CNAE|ISO)\b/i.test(name)) return false;
	// Street addresses / plants / bare parcels — not profile names (keep as locations)
	if (
		/\b(?:Calle|Street|Avenue|Avda\.?|Road|Rd\.?|Boulevard|Blvd\.?|Drive|Dr\.?|Lane|Ln\.?|Court|Ct\.?|Circle|Cir\.?|Way|Place|Pl\.?|Parkway|Pkwy\.?|Polígono|Poligono|Nave|Suite|Floor|Zip|Postal)\b/i.test(
			name,
		) ||
		/^\d{1,6}[A-Za-z]?\s+\S+/.test(name) ||
		/\b\d{5}\b/.test(name) ||
		(/\b(?:Spain|Zaragoza|Madrid|Havana|La Muela)\b/i.test(name) && /,/.test(name))
	) {
		return false;
	}
	// Too many commas / address-like
	if ((name.match(/,/g) || []).length >= 2) return false;
	const words = name.split(/\s+/).filter(Boolean);
	if (words.length > 10) return false;
	return true;
}

/**
 * Strip markdown structure that must never feed mention fan-out:
 * headings (`#### Entity type…`) and bold lead-in labels (`**Satellite & cable channels.**`).
 */
export function stripMentionFanOutNoise(content: string): string {
	// Timeline / Land Deeds rails bold instrument headings — never fan those out as firms.
	let text = String(content || '').replace(/^##\s+(?:Timeline|Land Deeds?)\b[\s\S]*$/im, ' ');
	// Drop markdown links / bare URLs before bold scrapers (keeps label text only).
	text = text
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/https?:\/\/[^\s)\]"']+/gi, ' ');
	return text
		.replace(/^#{1,6}\s+.*$/gm, ' ')
		.replace(/^\*\*[^*]{1,120}\*\*\.?\s*$/gm, ' ')
		// Instrument / filing codes are not entities (I-2026-…, Book/Page chips).
		.replace(/\bI-\d{4}-\d+\b/gi, ' ')
		.replace(/\n{3,}/g, '\n\n');
}

/** Section / taxonomy / place phrases that look like bold headings, not entities. */
function looksLikeSectionOrPlaceLabel(name: string): boolean {
	const n = String(name || '').replace(/\s+/g, ' ').trim();
	if (!n) return true;
	// Markdown-ish taxonomy / dossier section titles
	if (
		/\b(?:entity type|governance|classification|core operations|overview|timeline|aliases?|identifiers?|locations?|stakeholders?|shareholders?|leadership|satellite\s*&\s*cable|cable channels|channels?)\b/i.test(
			n,
		) &&
		!/\b(?:Inc\.?|LLC|Ltd\.?|Holdings|Corporation|Company|Group|Bank|Limited)\b/i.test(n)
	) {
		return true;
	}
	if (/^(?:state[- ]controlled|publicly traded|privately held|joint venture)$/i.test(n)) return true;
	// City, Region / City, Province place labels (Tai Po, Hong Kong · Shenzhen, Guangdong)
	if (
		/^[A-Z][\p{L}.'\-]+(?:\s+[A-Z][\p{L}.'\-]+){0,3},\s+[A-Z][\p{L}.'\-]+(?:\s+[A-Z][\p{L}.'\-]+){0,3}$/u.test(
			n,
		) &&
		!/\b(?:Inc|LLC|Ltd|Holdings|Corporation|Company|Group|Bank|Limited|PLC)\b/i.test(n)
	) {
		return true;
	}
	return false;
}

/** Extract profile-worthy names from applied summary / edit content. */
export function extractMentionCandidatesFromContent(
	content: string,
	opts?: { max?: number },
): MentionCandidate[] {
	const raw = String(content || '');
	const timelineIdx = raw.search(/^##\s+(?:Timeline|Land Deeds?)\b/im);
	const leadBody = timelineIdx >= 0 ? raw.slice(0, timelineIdx) : raw;
	const text = stripMentionFanOutNoise(raw);
	const prose = stripMentionFanOutNoise(leadBody);
	if (!text.trim() && !prose.trim()) return [];
	const max = Math.max(1, Math.min(40, opts?.max ?? 15));
	const out: MentionCandidate[] = [];
	const seen = new Set<string>();

	const push = (raw: string, source: MentionCandidate['source'], slugHint?: string | null) => {
		const name = cleanMentionName(raw);
		if (!isValidMentionName(name)) return;
		if (looksLikeSectionOrPlaceLabel(name)) return;
		const key = normalizeText(name);
		if (!key || seen.has(key)) return;
		seen.add(key);
		out.push({
			name,
			profileType: guessTypeFromName(name, slugHint),
			slugHint: slugHint || null,
			source,
		});
	};

	for (const m of text.matchAll(SLUG_RE)) {
		const slug = m[1]!.toLowerCase();
		const bare = slug.split(':').slice(1).join(':').replace(/-/g, ' ');
		// Prefer resolving by slug later; keep a readable name from slug tail
		const pretty = bare.replace(/\b\w/g, (c) => c.toUpperCase());
		push(pretty, 'slug', slug);
	}

	// Bold chips only from lead/body above ## Timeline (deed headers live in the rail).
	for (const m of prose.matchAll(/\*\*([^*]{2,100}?)\*\*/g)) {
		const inner = m[1]!.trim();
		if (looksLikeLandRecordInstrumentLabel(inner)) continue;
		// Skip dated bullets / label: value / section lead-ins
		if (/^\d{4}/.test(inner)) continue;
		// Skip temporal period chips used as timeline headings (Pre-2016, Mid-2016, H1 2017…)
		if (looksLikeCalendarDateName(inner) || looksLikeTooShortOrNonEntityMentionName(inner)) continue;
		if (/:\s*$/.test(inner)) continue;
		if (/\.\s*$/.test(inner) && inner.split(/\s+/).length <= 6) continue;
		if (/^[A-Z0-9 _\-\/]{2,40}$/.test(inner) && !/[a-z]/.test(inner) && inner.includes(' ')) {
			// ALL CAPS multi-word might be org acronym expansion — allow if 2+ tokens
		}
		push(inner, 'bold');
	}

	for (const m of prose.matchAll(LEGAL_ENTITY_RE)) {
		push(m[1]!, 'legal_entity');
	}

	return out.slice(0, max);
}

/**
 * Subject name, its aliases and quarantined `lowConfidenceAliasCandidates`. A mention matching any of these
 * must not go through create-dedupe, which would merge it back onto the subject as a confident `name` alias.
 */
function subjectSelfNames(subjectId: string): Set<string> {
	const detail = getProfileDetail(subjectId);
	const names = new Set<string>();
	if (!detail) return names;
	names.add(normalizeText(detail.profile.name));
	for (const a of detail.aliases || []) {
		if (a.aliasKind !== 'slug') names.add(normalizeText(a.alias));
	}
	const quarantined = (detail.profile.metadata as { lowConfidenceAliasCandidates?: unknown } | null)
		?.lowConfidenceAliasCandidates;
	if (Array.isArray(quarantined)) {
		for (const q of quarantined) {
			const alias = typeof q === 'string' ? q : (q as { alias?: unknown })?.alias;
			if (typeof alias === 'string' && alias.trim()) names.add(normalizeText(alias));
		}
	}
	names.delete('');
	return names;
}

async function resolveOrCreateMention(
	candidate: MentionCandidate,
	subjectId: string,
	opts: { createMissing: boolean },
): Promise<MentionResolveResult> {
	const base: MentionResolveResult = {
		name: candidate.name,
		profileType: candidate.profileType,
		action: 'skipped_invalid',
		profileId: null,
		slug: null,
	};
	if (looksLikeDefinitionOrCategoryPhrase(candidate.name)) {
		return { ...base, action: 'skipped_definition' };
	}
	if (!isValidMentionName(candidate.name)) return base;
	if (subjectSelfNames(subjectId).has(normalizeText(candidate.name))) {
		return { ...base, action: 'skipped_self' };
	}

	try {
		if (candidate.slugHint) {
			const bySlug = getProfile(candidate.slugHint);
			if (bySlug && bySlug.id !== subjectId) {
				return {
					...base,
					action: 'matched',
					profileId: bySlug.id,
					slug: bySlug.slug,
				};
			}
		}

		const expectedSlug = makeProfileSlug(candidate.profileType, candidate.name);
		const byExpected = getProfile(expectedSlug);
		if (byExpected && byExpected.id !== subjectId) {
			return {
				...base,
				action: 'matched',
				profileId: byExpected.id,
				slug: byExpected.slug,
			};
		}

		const dup = findExistingProfileDuplicate({
			name: candidate.name,
			profileType: candidate.profileType,
			excludeProfileId: subjectId,
		});
		if (dup?.profile && dup.profile.id !== subjectId) {
			return {
				...base,
				action: 'matched',
				profileId: dup.profile.id,
				slug: dup.profile.slug,
			};
		}

		if (candidate.profileType !== 'person' && candidate.profileType !== 'historic_event') {
			const org = findExistingOrgByNameOrAlias(candidate.name, candidate.profileType);
			if (org && org.id !== subjectId) {
				return {
					...base,
					action: 'matched',
					profileId: org.id,
					slug: org.slug,
				};
			}
		}

		if (!opts.createMissing) {
			return { ...base, action: 'skipped_ambiguous' };
		}

		// Chart Studio create-gate: typed CREATE vs LEXICAL_COLLISION_SKIP before minting mention stubs
		try {
			const { applyCreateGateToMintAction, runChartStudioCreateGate } = await import(
				'@/lib/research/profiles/chartStudioCreateGate'
			);
			const gate = await runChartStudioCreateGate({
				keyword: candidate.name,
				surroundingSnippet: String(candidate.source || '').slice(0, 800),
				profileTypeHint: candidate.profileType,
				existingAnchors: byExpected
					? [{ slug: byExpected.slug, name: byExpected.name, profileType: byExpected.profileType }]
					: dup?.profile
						? [
								{
									slug: dup.profile.slug,
									name: dup.profile.name,
									profileType: dup.profile.profileType,
								},
							]
						: [],
			});
			if (gate) {
				const mint = applyCreateGateToMintAction(gate);
				if (mint !== 'create') {
					return {
						...base,
						action: 'skipped_ambiguous',
						profileId: gate.linkSlug ? getProfile(gate.linkSlug)?.id : undefined,
						slug: gate.linkSlug || undefined,
					};
				}
			}
		} catch {
			/* non-fatal */
		}

		const created = upsertProfile({
			name: candidate.name,
			profileType: candidate.profileType,
			// No Overview/Timeline placeholder prose — thinStub lives in metadata until Hydrate.
			summary: '',
			sourceCorpus: 'apply-mention-fanout',
			metadata: {
				createdFromMention: true,
				mentionSource: candidate.source,
				thinStub: true,
			},
			skipDuplicateCheck: false,
		});
		if (created.id === subjectId) {
			return { ...base, action: 'skipped_self', profileId: created.id, slug: created.slug };
		}
		return {
			...base,
			action: 'created',
			profileId: created.id,
			slug: created.slug,
		};
	} catch (e) {
		console.warn('[apply-mention] resolve failed', candidate.name, e);
		return { ...base, action: 'skipped_ambiguous' };
	}
}

async function researchFillOne(profileId: string): Promise<void> {
	const { isResearchStopLatched } = await import('@/lib/research/ollamaActivity');
	if (isResearchStopLatched()) {
		console.info('[apply-mention] skip peer research — Stop latched', profileId);
		return;
	}
	try {
		await enrichProfile(profileId, {
			includeWikipedia: true,
			includeBrokercheck: true,
			includeKnowledge: true,
			includeBryanUcc: false,
			includeFreeOrgEnrich: true,
		});
	} catch (e) {
		console.warn('[apply-mention] enrich failed', profileId, e);
	}
	if (isResearchStopLatched()) {
		console.info('[apply-mention] stop latched after enrich — skip autoResearch', profileId);
		return;
	}
	try {
		await runAutoProfileResearchPipeline(profileId, {
			trigger: 'manual',
			force: true,
			skipLocalEnrich: true,
		});
	} catch (e) {
		console.warn('[apply-mention] autoResearch failed', profileId, e);
	}
}

/**
 * Match/create mention stubs from content and run Hydrate serially for each peer.
 * Caller should already have scheduled (or completed) subject Hydrate.
 */
export async function fanOutMentionResearchFill(
	subjectId: string,
	opts?: {
		content?: string | null;
		createMissing?: boolean;
		maxMentions?: number;
		linkMentions?: boolean;
		runPeerResearch?: boolean;
	},
): Promise<FanOutMentionResearchResult> {
	const subject = getProfileDetail(subjectId);
	const errors: string[] = [];
	if (!subject) {
		return {
			subjectId,
			subjectSlug: null,
			candidates: 0,
			resolved: [],
			peerIdsQueued: [],
			errors: ['Subject profile not found'],
		};
	}
	const content = opts?.content ?? subject.profile.summary ?? '';
	const createMissing = opts?.createMissing !== false;
	const candidates = extractMentionCandidatesFromContent(content, {
		max: opts?.maxMentions ?? 15,
	});
	const resolved: MentionResolveResult[] = [];
	const peerIds: string[] = [];
	const seenPeer = new Set<string>([subjectId]);

	for (const c of candidates) {
		const res = await resolveOrCreateMention(c, subjectId, { createMissing });
		resolved.push(res);
		if ((res.action === 'matched' || res.action === 'created') && res.profileId) {
			if (seenPeer.has(res.profileId)) continue;
			seenPeer.add(res.profileId);
			peerIds.push(res.profileId);
			if (opts?.linkMentions !== false) {
				try {
					upsertProfileLink({
						fromProfileId: res.profileId,
						toProfileId: subjectId,
						relationType: 'mentioned_in',
						roleLabel: 'MENTIONED_IN_SUMMARY',
						evidenceNote: `Named in summary of ${subject.profile.name}`,
						sourceCorpus: 'apply-mention-fanout',
					});
				} catch (e) {
					errors.push(
						`link ${res.slug || res.name}: ${e instanceof Error ? e.message : String(e)}`,
					);
				}
			}
		}
	}

	if (opts?.runPeerResearch !== false) {
		const { isResearchStopLatched } = await import('@/lib/research/ollamaActivity');
		for (const peerId of peerIds) {
			if (isResearchStopLatched()) {
				errors.push('Stopped by user — remaining mention peers not researched');
				break;
			}
			try {
				await researchFillOne(peerId);
			} catch (e) {
				errors.push(`research ${peerId}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
	}

	return {
		subjectId,
		subjectSlug: subject.profile.slug,
		candidates: candidates.length,
		resolved,
		peerIdsQueued: peerIds,
		errors,
	};
}

/** Resolve mentions only (no peer R&F) — for enrich response preview. */
export async function resolveMentionsFromContent(
	subjectId: string,
	content: string,
	opts?: { createMissing?: boolean; maxMentions?: number; linkMentions?: boolean },
): Promise<FanOutMentionResearchResult> {
	const subject = getProfileDetail(subjectId);
	if (!subject) {
		return {
			subjectId,
			subjectSlug: null,
			candidates: 0,
			resolved: [],
			peerIdsQueued: [],
			errors: ['Subject profile not found'],
		};
	}
	const createMissing = opts?.createMissing !== false;
	const candidates = extractMentionCandidatesFromContent(content, {
		max: opts?.maxMentions ?? 15,
	});
	const resolved: MentionResolveResult[] = [];
	const peerIds: string[] = [];
	const seenPeer = new Set<string>([subjectId]);
	const errors: string[] = [];

	for (const c of candidates) {
		const res = await resolveOrCreateMention(c, subjectId, { createMissing });
		resolved.push(res);
		if ((res.action === 'matched' || res.action === 'created') && res.profileId) {
			if (seenPeer.has(res.profileId)) continue;
			seenPeer.add(res.profileId);
			peerIds.push(res.profileId);
			if (opts?.linkMentions !== false) {
				try {
					upsertProfileLink({
						fromProfileId: res.profileId,
						toProfileId: subjectId,
						relationType: 'mentioned_in',
						roleLabel: 'MENTIONED_IN_SUMMARY',
						evidenceNote: `Named in summary of ${subject.profile.name}`,
						sourceCorpus: 'apply-mention-fanout',
					});
				} catch (e) {
					errors.push(
						`link ${res.slug || res.name}: ${e instanceof Error ? e.message : String(e)}`,
					);
				}
			}
		}
	}

	return {
		subjectId,
		subjectSlug: subject.profile.slug,
		candidates: candidates.length,
		resolved,
		peerIdsQueued: peerIds,
		errors,
	};
}
