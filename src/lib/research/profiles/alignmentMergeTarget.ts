/**
 * Pure merge-target picker (safe for client + server).
 * Prefer firm:/person: canonical cards; block person↔org finra_crd.
 */
import type { AlignmentKind } from '@/lib/research/profiles/types';

export type MergeTargetPick = {
	keepId: string;
	mergeId: string;
	keepLabel: string;
	mergeLabel: string;
};

export type AlignmentLikeForMerge = {
	alignmentKind: AlignmentKind | string;
	rationale?: string | null;
	leftProfileId: string;
	rightProfileId?: string | null;
	leftType?: string | null;
	rightType?: string | null;
	leftSlug?: string | null;
	rightSlug?: string | null;
	leftName?: string | null;
	rightName?: string | null;
};

export function pickCanonicalMergeTarget(
	al: AlignmentLikeForMerge,
): { ok: true; target: MergeTargetPick } | { ok: false; error: string } {
	if (!al.rightProfileId) {
		return { ok: false, error: 'Alignment has no right profile to merge' };
	}
	const left = {
		id: al.leftProfileId,
		type: String(al.leftType || ''),
		slug: String(al.leftSlug || ''),
		name: String(al.leftName || al.leftSlug || al.leftProfileId),
	};
	const right = {
		id: al.rightProfileId,
		type: String(al.rightType || ''),
		slug: String(al.rightSlug || ''),
		name: String(al.rightName || al.rightSlug || al.rightProfileId),
	};
	const isFinraCrd =
		al.alignmentKind === 'shared_identifier' && /finra_crd/i.test(String(al.rationale || ''));
	if (isFinraCrd) {
		const leftPerson = left.type === 'person';
		const rightPerson = right.type === 'person';
		if (leftPerson !== rightPerson) {
			return {
				ok: false,
				error:
					'Cannot merge: finra_crd is a shared numeric namespace for Firm CRDs and Individual CRDs. Merge only firm↔firm or person↔person.',
			};
		}
	}
	const score = (p: { type: string; slug: string; name: string }) => {
		let s = 0;
		if (p.type === 'firm') s += 20;
		if (p.type === 'person') s += 15;
		if (p.slug.startsWith('firm:')) s += 10;
		if (p.slug.startsWith('person:')) s += 8;
		if (
			p.type === 'education' ||
			p.type === 'government' ||
			p.type === 'nonprofit' ||
			p.type === 'medical_hospital'
		) {
			s += 2;
		}
		s += Math.min(12, Math.floor(String(p.name || '').trim().length / 8));
		const slugBody = p.slug.includes(':') ? p.slug.slice(p.slug.indexOf(':') + 1) : p.slug;
		s += Math.min(6, Math.floor(slugBody.length / 14));
		return s;
	};
	if (score(left) >= score(right)) {
		return {
			ok: true,
			target: {
				keepId: left.id,
				mergeId: right.id,
				keepLabel: left.name,
				mergeLabel: right.name,
			},
		};
	}
	return {
		ok: true,
		target: {
			keepId: right.id,
			mergeId: left.id,
			keepLabel: right.name,
			mergeLabel: left.name,
		},
	};
}
