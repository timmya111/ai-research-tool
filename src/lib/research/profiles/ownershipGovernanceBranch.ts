/**
 * Ownership / Group — Governance & Board (non-ownership) branch.
 *
 * Injects virtual hubs + person leaves under the ownership tree so Chair / LID /
 * Board Roster indent like Major Acquired Corporate Shells / Other units.
 * Tagged with groupBucket, treeDepth, edgeKind=governance, isOwnership=false
 * so equity roll-ups can exclude them without guessing from relation types.
 */
import type { FirmOwnershipGroup, FirmOwnershipGroupNode, ProfileLink } from '@/lib/research/profiles/types';

export const GOVERNANCE_BOARD_BUCKET = 'Governance & Board (non-ownership)' as const;

const CHAIR_ROLE_RE =
	/^(?:BOARD_CHAIR_AT|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|SUPERVISORY_BOARD_CHAIR)\b/i;
const LID_ROLE_RE = /^(?:LEAD_INDEPENDENT_DIRECTOR)\b|\blead independent director\b/i;
const ROSTER_ROLE_RE =
	/^(?:DIRECTOR|DIRECTOR_AT|DIRECTOR_LEGACY|BOARD_MEMBER|OFFICER_DIRECTOR_OF|CHAPTER_PRESIDENT|REGIONAL_LEAD)\b/i;
const TECH_ROLE_RE = /^(?:TECH_COMMITTEE|TECHNICAL_COMMITTEE)\b/i;

function isChairRole(role: string): boolean {
	if (CHAIR_ROLE_RE.test(role)) return true;
	return /\b(?:chairman of the board|chair(?:person)? of the board|non-?executive chair|executive chair(?:man)?|board chair(?:man|person)?)\b/i.test(
		role,
	);
}

function isLidRole(role: string): boolean {
	return LID_ROLE_RE.test(role);
}

function isTechCommitteeRole(role: string): boolean {
	return TECH_ROLE_RE.test(role);
}

function isRosterRole(role: string): boolean {
	if (isChairRole(role) || isLidRole(role) || isTechCommitteeRole(role)) return false;
	// Exclude employee job titles that contain "Director"
	if (/\bMANAGING_DIRECTOR\b|Managing Director/i.test(role)) return false;
	if (/^Director\s*[,:]/i.test(role)) return false;
	if (/^Director and\b/i.test(role) && !/\bDIRECTOR\b/.test(role)) return false;
	if (ROSTER_ROLE_RE.test(role)) return true;
	// Taxonomy token mid-label, e.g. "Former Vice Chairman, DIRECTOR"
	if (/(?:^|[,/]|\s)DIRECTOR(?:_AT|_LEGACY)?(?:\b|$)/.test(role)) return true;
	if (/\bBOARD_MEMBER\b/i.test(role)) return true;
	if (/\bOFFICER_DIRECTOR_OF\b/i.test(role)) return true;
	if (/\b(?:CHAPTER_PRESIDENT|REGIONAL_LEAD)\b/i.test(role)) return true;
	return false;
}

function peerOfLink(link: ProfileLink, focusId: string): {
	id: string;
	name: string;
	role: string;
	startDate: string | null;
	endDate: string | null;
} | null {
	const rel = String(link.relationType || '');
	if (rel !== 'employed_by' && rel !== 'affiliated_with') return null;
	const isOut = link.fromProfileId === focusId;
	const peerId = isOut ? link.toProfileId : link.fromProfileId;
	const peerName = isOut ? link.toName : link.fromName;
	const peerType = isOut ? link.toType : link.fromType;
	if (!peerId || peerType !== 'person') return null;
	// Do not invent DIRECTOR for blank role_label (auto-pipeline inverted edges
	// otherwise land OFFICE MANAGER / staff under Board Roster as DIRECTOR).
	const role = String(link.roleLabel || '').trim();
	if (!role) return null;
	return {
		id: peerId,
		name: String(peerName || 'Unknown').trim() || 'Unknown',
		role,
		startDate: link.startDate ?? null,
		endDate: link.endDate ?? null,
	};
}

function governanceLeaf(
	person: { id: string; name: string; role: string; startDate: string | null; endDate: string | null },
	treeDepth: number,
	interlockNote?: string | null,
): FirmOwnershipGroupNode {
	const roleBits = [person.role];
	if (interlockNote) roleBits.push(interlockNote);
	if (person.endDate && String(person.endDate).trim()) roleBits.push('[HISTORICAL]');
	return {
		id: person.id,
		name: person.name,
		role: roleBits.join(' · '),
		startDate: person.startDate,
		endDate: person.endDate,
		groupBucket: GOVERNANCE_BOARD_BUCKET,
		treeDepth,
		edgeKind: 'governance',
		isOwnership: false,
	};
}

function governanceHub(
	idSuffix: string,
	name: string,
	treeDepth: number,
	sortOrder: number,
	children: FirmOwnershipGroupNode[],
): FirmOwnershipGroupNode {
	return {
		id: `virtual:governance-${idSuffix}`,
		name,
		role: 'GOVERNANCE_HUB · non-ownership',
		startDate: null,
		endDate: null,
		virtual: true,
		groupBucket: GOVERNANCE_BOARD_BUCKET,
		treeDepth,
		sortOrder,
		edgeKind: 'governance',
		isOwnership: false,
		...(children.length ? { children } : {}),
	};
}

/**
 * Append Chair / LID / Board Roster hubs under Ownership / Group subsidiaries.
 * Idempotent: strips any prior virtual:governance-* nodes first.
 */
export function attachGovernanceBoardBranch(
	group: FirmOwnershipGroup,
	links: ProfileLink[],
	opts?: {
		/** personId → short interlock note (e.g. "⇄ Verizon Communications") */
		interlockByPersonId?: Map<string, string> | Record<string, string>;
	},
): FirmOwnershipGroup {
	const focusId = group.currentProfileId;
	const interlockMap =
		opts?.interlockByPersonId instanceof Map ?
			opts.interlockByPersonId
		:	new Map(Object.entries(opts?.interlockByPersonId || {}));

	const chairs: ReturnType<typeof peerOfLink>[] = [];
	const lids: ReturnType<typeof peerOfLink>[] = [];
	const roster: ReturnType<typeof peerOfLink>[] = [];
	const tech: ReturnType<typeof peerOfLink>[] = [];
	const seen = new Set<string>();

	for (const link of links) {
		const peer = peerOfLink(link, focusId);
		if (!peer) continue;
		const key = `${peer.id}|${peer.role}`;
		if (seen.has(key)) continue;
		seen.add(key);
		if (isChairRole(peer.role)) chairs.push(peer);
		else if (isLidRole(peer.role)) lids.push(peer);
		else if (isTechCommitteeRole(peer.role)) tech.push(peer);
		else if (isRosterRole(peer.role)) roster.push(peer);
	}

	const dedupePeople = <T extends { id: string; endDate: string | null }>(rows: T[]): T[] => {
		const best = new Map<string, T>();
		for (const row of rows) {
			const prev = best.get(row.id);
			if (!prev) {
				best.set(row.id, row);
				continue;
			}
			const prevOpen = !prev.endDate || !String(prev.endDate).trim();
			const rowOpen = !row.endDate || !String(row.endDate).trim();
			if (rowOpen && !prevOpen) best.set(row.id, row);
		}
		return [...best.values()].sort((a, b) => a.id.localeCompare(b.id));
	};

	const chairPeople = dedupePeople(chairs.filter(Boolean) as NonNullable<(typeof chairs)[number]>[]);
	const lidPeople = dedupePeople(lids.filter(Boolean) as NonNullable<(typeof lids)[number]>[]);
	const techPeople = dedupePeople(tech.filter(Boolean) as NonNullable<(typeof tech)[number]>[]);
	const rosterPeople = dedupePeople(roster.filter(Boolean) as NonNullable<(typeof roster)[number]>[]).filter(
		(p) =>
			!chairPeople.some((c) => c.id === p.id) &&
			!lidPeople.some((c) => c.id === p.id) &&
			!techPeople.some((c) => c.id === p.id),
	);

	if (!chairPeople.length && !lidPeople.length && !rosterPeople.length && !techPeople.length) {
		return {
			...group,
			subsidiaries: (group.subsidiaries || []).filter((n) => !String(n.id).startsWith('virtual:governance-')),
		};
	}

	const hubs: FirmOwnershipGroupNode[] = [];
	if (chairPeople.length) {
		hubs.push(
			governanceHub(
				'chair',
				'Chair',
				1,
				0,
				chairPeople.map((p) => governanceLeaf(p, 2, interlockMap.get(p.id) || null)),
			),
		);
	}
	if (lidPeople.length) {
		hubs.push(
			governanceHub(
				'lid',
				'Lead Independent Director',
				1,
				1,
				lidPeople.map((p) => governanceLeaf(p, 2, interlockMap.get(p.id) || null)),
			),
		);
	}
	if (rosterPeople.length) {
		hubs.push(
			governanceHub(
				'roster',
				'Board Roster & Interlocks',
				1,
				2,
				rosterPeople.map((p) => governanceLeaf(p, 2, interlockMap.get(p.id) || null)),
			),
		);
	}
	if (techPeople.length) {
		hubs.push(
			governanceHub(
				'tech',
				'Technical Committee',
				1,
				3,
				techPeople.map((p) => governanceLeaf(p, 2, interlockMap.get(p.id) || null)),
			),
		);
	}

	const cleaned = (group.subsidiaries || []).filter((n) => !String(n.id).startsWith('virtual:governance-'));
	return {
		...group,
		subsidiaries: [...cleaned, ...hubs],
	};
}
