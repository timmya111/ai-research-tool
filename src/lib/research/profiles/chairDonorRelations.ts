/**
 * Persist chair and donor/investor edges from auto-research synthesis.
 * Does not invent names: callers must already have a named entity from evidence.
 *
 * Chairs: person → org `employed_by` with BOARD_CHAIR_AT / EXECUTIVE_CHAIR /
 * NON_EXECUTIVE_CHAIR / SUPERVISORY_BOARD_CHAIR.
 * Donors: recipient → donor `funded_by` (role DONOR / GRANTOR).
 * Major holders: holder → issuer `business_tie` (INSTITUTIONAL_SHAREHOLDER and kin).
 */

import type { ProfileRelationType, ProfileType } from '@/lib/research/profiles/types';

export const SYNTHESIS_RELATION_TYPES = [
	'participated_in',
	'affiliated_with',
	'business_tie',
	'employed_by',
	'mentioned_in',
	'owned_by',
	'funded_by',
] as const;

export type SynthesisRelationType = (typeof SYNTHESIS_RELATION_TYPES)[number];

export const CHAIR_ROLE_TOKENS = [
	'BOARD_CHAIR_AT',
	'EXECUTIVE_CHAIR',
	'NON_EXECUTIVE_CHAIR',
	'SUPERVISORY_BOARD_CHAIR',
] as const;

const CHAIR_ROLE_RE =
	/\b(?:BOARD_CHAIR_AT|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|SUPERVISORY_BOARD_CHAIR)\b/i;

const BOARD_LEADERSHIP_ROLE_RE =
	/\b(?:BOARD_CHAIR_AT|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|SUPERVISORY_BOARD_CHAIR|LEAD_INDEPENDENT_DIRECTOR|COMMITTEE_CHAIR_[A-Z]+)\b/i;

const DONOR_ROLE_RE =
	/\b(?:DONOR_OF|GRANTOR_OF|DONOR|GRANTOR|funded_by|funded by|major donor)\b/i;

const INVESTOR_ROLE_RE =
	/\b(?:INSTITUTIONAL_SHAREHOLDER|PASSIVE_13G|PASSIVE_13F|BENEFICIAL_OWNER|SCHEDULE_13D|STRATEGIC_MINORITY_INVESTOR)\b/i;

const UNUSABLE_NAME_RE =
	/^(?:restricted|redacted|anonymous|undisclosed|withheld|various|multiple|n\/?a|none|unknown|donor|donors|contributor|contributors|see schedule(?:\s+b)?)$/i;

export function isChairRoleLabel(role: string | null | undefined): boolean {
	return CHAIR_ROLE_RE.test(String(role || ''));
}

export function isBoardLeadershipRoleLabel(role: string | null | undefined): boolean {
	return BOARD_LEADERSHIP_ROLE_RE.test(String(role || ''));
}

/** Public filings and model output sometimes emit placeholder donor/officer names. */
export function isUnusableDisclosedName(name: string | null | undefined): boolean {
	const raw = String(name || '').replace(/\s+/g, ' ').trim();
	if (!raw) return true;
	if (UNUSABLE_NAME_RE.test(raw)) return true;
	if (/\b(?:restricted|redacted|undisclosed|anonymous)\b/i.test(raw) && raw.split(/\s+/).length <= 4) {
		return true;
	}
	return false;
}

export function canonicalChairRole(role: string | null | undefined, milestone?: string | null): string | null {
	const roleText = String(role || '');
	const hay = `${roleText} ${milestone || ''}`;
	if (/\bvice[\s-]?chair/i.test(hay) && !CHAIR_ROLE_RE.test(hay)) return null;
	if (/\b(?:honorary|emerit(?:us|a)?)\b/i.test(hay) && !CHAIR_ROLE_RE.test(roleText)) return null;
	if (/\bSUPERVISORY_BOARD_CHAIR\b/i.test(hay) || /\bsupervisory board chair/i.test(hay)) {
		return 'SUPERVISORY_BOARD_CHAIR';
	}
	if (
		/\bEXECUTIVE_CHAIR\b/i.test(hay) ||
		/\bexecutive chair(?:man|woman|person)?\b/i.test(hay) ||
		/\bchair(?:man|woman|person)?\s+(?:and|&)\s+ceo\b/i.test(hay)
	) {
		return 'EXECUTIVE_CHAIR';
	}
	if (/\bNON_EXECUTIVE_CHAIR\b/i.test(hay) || /\bnon[- ]executive chair/i.test(hay)) {
		return 'NON_EXECUTIVE_CHAIR';
	}
	if (
		/\bBOARD_CHAIR_AT\b/i.test(hay) ||
		/\bboard chair\b/i.test(hay) ||
		/\bchair(?:man|woman|person)? of the board\b/i.test(hay) ||
		/\bco[- ]?chair(?:man|woman|person)?\b/i.test(roleText) ||
		/\bchair(?:man|woman|person)?\b/i.test(roleText) ||
		/^chair\b/i.test(roleText.trim())
	) {
		return 'BOARD_CHAIR_AT';
	}
	return null;
}

/**
 * Form 990 Part VII titles. Vice, honorary, emeritus, and committee chairs are not board chairs.
 */
export function classify990OfficerChairTitle(title: string | null | undefined): string | null {
	const t = String(title || '')
		.replace(/&amp;/gi, '&')
		.replace(/\s+/g, ' ')
		.trim();
	if (!t) return null;
	if (/\bvice[\s-]?chair/i.test(t)) return null;
	if (/\b(?:honorary|emerit(?:us|a)?)\b/i.test(t)) return null;
	if (/\b(?:committee|comm)\b/i.test(t) && !/\bboard chair\b/i.test(t) && !/^chair\b/i.test(t)) {
		return null;
	}
	return canonicalChairRole(t, null);
}

export function normalizeSynthesisRelation(
	rawRelation: string | null | undefined,
	role: string | null | undefined,
	milestone: string | null | undefined,
): { relationType: ProfileRelationType; role: string | null } {
	const relRaw = String(rawRelation || 'mentioned_in')
		.trim()
		.toLowerCase();
	const roleText = role ? String(role).trim() : '';
	const mileText = milestone ? String(milestone).trim() : '';
	const hay = `${roleText} ${mileText}`;

	if (/\bLEAD_INDEPENDENT_DIRECTOR\b/i.test(hay) || /\blead independent director\b/i.test(hay)) {
		const roleOut = roleText || 'LEAD_INDEPENDENT_DIRECTOR';
		return {
			relationType: 'employed_by',
			role: /\bLEAD_INDEPENDENT_DIRECTOR\b/i.test(roleOut)
				? roleOut
				: `LEAD_INDEPENDENT_DIRECTOR — ${roleOut}`,
		};
	}

	if (/\bCOMMITTEE_CHAIR_/i.test(roleText)) {
		return { relationType: 'employed_by', role: roleText };
	}

	const chair = canonicalChairRole(roleText, mileText);
	if (chair && !/\bcommittee\b/i.test(hay)) {
		const roleOut = CHAIR_ROLE_RE.test(roleText) ? roleText : roleText ? `${chair} — ${roleText}` : chair;
		return { relationType: 'employed_by', role: roleOut };
	}

	if (INVESTOR_ROLE_RE.test(hay) && relRaw !== 'owned_by') {
		const token = (hay.match(INVESTOR_ROLE_RE)?.[0] || 'INSTITUTIONAL_SHAREHOLDER').toUpperCase();
		const roleOut = INVESTOR_ROLE_RE.test(roleText) ? roleText : roleText ? `${token} — ${roleText}` : token;
		return { relationType: 'business_tie', role: roleOut };
	}

	const donorish =
		relRaw === 'funded_by' ||
		relRaw === 'donor_of' ||
		relRaw === 'grantor_of' ||
		DONOR_ROLE_RE.test(roleText) ||
		(/\b(?:funded by|grant from|major donor)\b/i.test(mileText) &&
			(relRaw === 'mentioned_in' || relRaw === 'funded_by' || relRaw === 'business_tie') &&
			!INVESTOR_ROLE_RE.test(hay));
	if (donorish) {
		const grantor = /\bGRANTOR/i.test(hay);
		const token = grantor ? 'GRANTOR' : 'DONOR';
		const roleOut = DONOR_ROLE_RE.test(roleText) ? roleText : roleText ? `${token} — ${roleText}` : token;
		return { relationType: 'funded_by', role: roleOut };
	}

	const relationType = (
		(SYNTHESIS_RELATION_TYPES as readonly string[]).includes(relRaw) ? relRaw : 'mentioned_in'
	) as ProfileRelationType;
	return { relationType, role: roleText || null };
}

/**
 * funded_by is recipient → donor.
 * business_tie investor roles are holder → issuer.
 * employed_by chairs are person → org.
 * Other non-ownership relations stay peer → subject (existing pipeline default).
 */
export function chairDonorLinkEndpoints(args: {
	subjectId: string;
	subjectType: ProfileType;
	peerId: string;
	peerType: ProfileType;
	relationType: ProfileRelationType;
	role: string | null;
}): { fromProfileId: string; toProfileId: string; relationType: ProfileRelationType } | null {
	const { subjectId, subjectType, peerId, peerType, relationType, role } = args;
	if (relationType === 'funded_by') {
		const subjectIsRecipient = subjectType !== 'person';
		const peerIsRecipient = peerType !== 'person';
		if (subjectIsRecipient && !peerIsRecipient) {
			return { fromProfileId: subjectId, toProfileId: peerId, relationType: 'funded_by' };
		}
		if (!subjectIsRecipient && peerIsRecipient) {
			return { fromProfileId: peerId, toProfileId: subjectId, relationType: 'funded_by' };
		}
		if (subjectIsRecipient && peerIsRecipient) {
			const donorOf = /\b(?:DONOR_OF|GRANTOR_OF)\b/i.test(String(role || ''));
			if (donorOf) {
				return { fromProfileId: peerId, toProfileId: subjectId, relationType: 'funded_by' };
			}
			return { fromProfileId: subjectId, toProfileId: peerId, relationType: 'funded_by' };
		}
		return { fromProfileId: subjectId, toProfileId: peerId, relationType: 'funded_by' };
	}

	if (relationType === 'business_tie' && INVESTOR_ROLE_RE.test(String(role || ''))) {
		const subjectIsIssuer = subjectType !== 'person';
		if (subjectIsIssuer) {
			return { fromProfileId: peerId, toProfileId: subjectId, relationType: 'business_tie' };
		}
		return { fromProfileId: subjectId, toProfileId: peerId, relationType: 'business_tie' };
	}

	if (relationType === 'employed_by' && isBoardLeadershipRoleLabel(role)) {
		if (subjectType === 'person' && peerType !== 'person') {
			return { fromProfileId: subjectId, toProfileId: peerId, relationType: 'employed_by' };
		}
		if (subjectType !== 'person' && peerType === 'person') {
			return { fromProfileId: peerId, toProfileId: subjectId, relationType: 'employed_by' };
		}
	}

	return null;
}

export type Form990ChairFact = { name: string; title: string; role: string };
export type Form990DonorFact = { name: string; profileType: 'person' | 'nonprofit' | 'firm' };
export type Form990CoverageFacts = {
	ein: string | null;
	orgName: string | null;
	chairs: Form990ChairFact[];
	donors: Form990DonorFact[];
	redactedDonorRows: number;
	donorSkipReason: string | null;
};

function decodeXml(text: string): string {
	return String(text || '')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/g, "'")
		.replace(/\s+/g, ' ')
		.trim();
}

function firstTag(block: string, tags: string[]): string | null {
	for (const tag of tags) {
		const m = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i'));
		if (m?.[1]) return decodeXml(m[1]);
	}
	return null;
}

function digitsEin(raw: string | null | undefined): string | null {
	const d = String(raw || '').replace(/\D/g, '');
	if (!d) return null;
	return d.padStart(9, '0').slice(-9);
}

/** Parse a public Form 990 XML. Uses the Filer header, never the preparer name. */
export function extractForm990CoverageFacts(xml: string): Form990CoverageFacts {
	const header = xml.match(/<ReturnHeader[\s\S]*?<\/ReturnHeader>/i)?.[0] || '';
	const filer = header.match(/<Filer>[\s\S]*?<\/Filer>/i)?.[0] || header;
	const ein = digitsEin(firstTag(filer, ['EIN']));
	const orgName = firstTag(filer, ['BusinessNameLine1Txt', 'BusinessNameLine1']);

	const chairs: Form990ChairFact[] = [];
	const officerBlocks = [
		...xml.matchAll(
			/<(?:Form990PartVIISectionAGrp|OfficerDirTrstKeyEmplGrp|OfficerDirTrstEmplGrp)>([\s\S]*?)<\/(?:Form990PartVIISectionAGrp|OfficerDirTrstKeyEmplGrp|OfficerDirTrstEmplGrp)>/gi,
		),
	];
	for (const block of officerBlocks) {
		const body = block[1] || '';
		const name = firstTag(body, ['PersonNm', 'PersonFullName']);
		const title = firstTag(body, ['TitleTxt']) || '';
		if (!name || isUnusableDisclosedName(name)) continue;
		if (name.split(/\s+/).filter(Boolean).length < 2) continue;
		const role = classify990OfficerChairTitle(title);
		if (!role) continue;
		chairs.push({ name, title, role });
	}

	const donors: Form990DonorFact[] = [];
	let redactedDonorRows = 0;
	const contribBlocks = [...xml.matchAll(/<ContributorInformationGrp>([\s\S]*?)<\/ContributorInformationGrp>/gi)];
	for (const block of contribBlocks) {
		const body = block[1] || '';
		const person = firstTag(body, ['PersonNm']);
		const biz = firstTag(body, ['BusinessNameLine1Txt', 'BusinessNameLine1']);
		const contributorNum = firstTag(body, ['ContributorNum']);
		const candidate = person || biz;
		if (!candidate || isUnusableDisclosedName(candidate) || isUnusableDisclosedName(contributorNum)) {
			redactedDonorRows += 1;
			continue;
		}
		if (person) {
			if (person.split(/\s+/).filter(Boolean).length < 2) {
				redactedDonorRows += 1;
				continue;
			}
			donors.push({ name: person, profileType: 'person' });
		} else if (biz) {
			const orgLike =
				/\b(inc|llc|l\.l\.c|ltd|foundation|fund|trust|university|corp|corporation|company|bank|association|partners|holdings)\b/i.test(
					biz,
				);
			const tokens = biz.split(/\s+/).filter(Boolean);
			if (!orgLike && tokens.length >= 2 && tokens.length <= 5) {
				donors.push({ name: biz, profileType: 'person' });
			} else {
				donors.push({ name: biz, profileType: 'nonprofit' });
			}
		}
	}

	let donorSkipReason: string | null = null;
	if (!donors.length) {
		if (redactedDonorRows > 0) {
			donorSkipReason = 'Form 990 Schedule B donor names are restricted or redacted';
		} else if (/ScheduleBRequiredInd>\s*(?:true|1|X)/i.test(xml) || /IRS990ScheduleB/i.test(xml)) {
			donorSkipReason = 'Form 990 XML has no disclosed Schedule B donor names';
		} else {
			donorSkipReason = 'Form 990 XML has no named donor schedule';
		}
	}

	return { ein, orgName, chairs, donors, redactedDonorRows, donorSkipReason };
}

export function normalizeEinDigits(raw: string | null | undefined): string | null {
	return digitsEin(raw);
}
