/**
 * Shared accept / dismiss / merge helpers for Alignment Triage + Gemini API.
 * (Server-only — imports SQLite. Client UI uses alignmentMergeTarget.ts.)
 */
import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	formatAlignmentForGeminiReview,
	type AlignmentReviewRow,
} from '@/lib/research/profiles/alignmentGeminiExport';
import {
	pickCanonicalMergeTarget,
	type MergeTargetPick,
} from '@/lib/research/profiles/alignmentMergeTarget';
import {
	getProfile,
	mergeProfiles,
	updateAlignmentStatus,
} from '@/lib/research/profiles/store';
import type { AlignmentCandidate, AlignmentKind, AlignmentStatus } from '@/lib/research/profiles/types';

export type { MergeTargetPick };
export { pickCanonicalMergeTarget };

function loadAlignmentCandidate(id: string): AlignmentCandidate | null {
	const db = getProfilesDb();
	const row = db
		.prepare(
			`SELECT ac.*,
              lp.name AS left_name, lp.slug AS left_slug, lp.profile_type AS left_type,
              rp.name AS right_name, rp.slug AS right_slug, rp.profile_type AS right_type
       FROM alignment_candidates ac
       JOIN profiles lp ON lp.id = ac.left_profile_id
       LEFT JOIN profiles rp ON rp.id = ac.right_profile_id
       WHERE ac.id = ?`,
		)
		.get(id) as Record<string, unknown> | undefined;
	if (!row) return null;
	// Lazy import shape via updateAlignmentStatus path — reuse store mapper by confirming via update no-op
	// Prefer reconstructing through a status-preserving read: call update with same status after fetch is heavy.
	// Inline minimal mapper matching store.rowToAlignment fields used here:
	return {
		id: String(row.id),
		dedupeKey: String(row.dedupe_key || ''),
		alignmentKind: String(row.alignment_kind) as AlignmentKind,
		leftProfileId: String(row.left_profile_id),
		rightProfileId: row.right_profile_id != null ? String(row.right_profile_id) : null,
		score: Number(row.score) || 0,
		cautionTier: String(row.caution_tier || 'observation') as AlignmentCandidate['cautionTier'],
		status: String(row.status || 'proposed') as AlignmentStatus,
		rationale: String(row.rationale || ''),
		evidence: (() => {
			try {
				const raw = row.evidence_json;
				if (typeof raw === 'string' && raw.trim()) return JSON.parse(raw);
			} catch {
				/* ignore */
			}
			return [];
		})(),
		createdAt: String(row.created_at || ''),
		updatedAt: String(row.updated_at || ''),
		leftName: row.left_name != null ? String(row.left_name) : undefined,
		leftSlug: row.left_slug != null ? String(row.left_slug) : undefined,
		leftType: row.left_type != null ? String(row.left_type) : undefined,
		rightName: row.right_name != null ? String(row.right_name) : undefined,
		rightSlug: row.right_slug != null ? String(row.right_slug) : undefined,
		rightType: row.right_type != null ? String(row.right_type) : undefined,
	};
}

export type TriageActionName = 'accept' | 'confirm' | 'dismiss' | 'merge' | 'propose';

export type TriageActionInput = {
	action: TriageActionName;
	/** Alignment candidate id (required for accept/dismiss/confirm/propose; optional for merge). */
	id?: string;
	keepId?: string;
	mergeId?: string;
	preferKeep?: boolean;
	force?: boolean;
	/**
	 * On accept/confirm of shared_identifier, also merge profiles (UI default).
	 * Default true. Set false to only mark confirmed.
	 */
	autoMerge?: boolean;
	dryRun?: boolean;
	/** Optional free-text note from Gemini (stored only in response echo for now). */
	note?: string;
};

export type TriageActionResult = {
	ok: boolean;
	action: TriageActionName;
	dryRun?: boolean;
	error?: string;
	alignment?: AlignmentReviewRow | null;
	merged?: boolean;
	kept?: { id: string; slug?: string | null; name?: string | null; type?: string | null } | null;
	absorbed?: { id: string; slug?: string | null; name?: string | null } | null;
	mergeTarget?: MergeTargetPick | null;
	note?: string;
};

function resolveProfileKey(key: string): string | null {
	const p = getProfile(key);
	return p ? p.id : key || null;
}

export function applyAlignmentTriageAction(input: TriageActionInput): TriageActionResult {
	const action = String(input.action || '')
		.trim()
		.toLowerCase() as TriageActionName;
	const dryRun = Boolean(input.dryRun);
	const note = input.note != null ? String(input.note).slice(0, 2000) : undefined;

	if (!['accept', 'confirm', 'dismiss', 'merge', 'propose'].includes(action)) {
		return {
			ok: false,
			action,
			error: 'action must be accept|confirm|dismiss|merge|propose',
		};
	}

	if (action === 'merge') {
		let keepId = String(input.keepId || '').trim();
		let mergeId = String(input.mergeId || '').trim();
		let mergeTarget: MergeTargetPick | null = null;
		let al: AlignmentCandidate | null = null;

		if ((!keepId || !mergeId) && input.id) {
			al = loadAlignmentCandidate(String(input.id).trim());
			if (!al) return { ok: false, action, error: 'Alignment candidate not found', note };
			const picked = pickCanonicalMergeTarget(al);
			if (!picked.ok) return { ok: false, action, error: picked.error, note };
			mergeTarget = picked.target;
			keepId = keepId || picked.target.keepId;
			mergeId = mergeId || picked.target.mergeId;
		}

		if (!keepId || !mergeId) {
			return {
				ok: false,
				action,
				error: 'merge requires keepId+mergeId, or alignment id to infer them',
				note,
			};
		}
		const keepResolved = resolveProfileKey(keepId);
		const mergeResolved = resolveProfileKey(mergeId);
		if (!keepResolved || !mergeResolved) {
			return { ok: false, action, error: 'keepId or mergeId profile not found', note };
		}
		if (keepResolved === mergeResolved) {
			return { ok: false, action, error: 'keepId and mergeId must differ', note };
		}

		if (dryRun) {
			return {
				ok: true,
				action,
				dryRun: true,
				merged: true,
				mergeTarget: mergeTarget || {
					keepId: keepResolved,
					mergeId: mergeResolved,
					keepLabel: keepResolved,
					mergeLabel: mergeResolved,
				},
				kept: { id: keepResolved },
				absorbed: { id: mergeResolved },
				alignment: al ? formatAlignmentForGeminiReview(al) : null,
				note,
			};
		}

		const merged = mergeProfiles(keepResolved, mergeResolved, undefined, {
			preferKeep: Boolean(input.preferKeep),
			force: Boolean(input.force),
		});
		if (!merged) {
			return {
				ok: false,
				action,
				error:
					'Merge blocked: profiles not found, or conflicting major IDs (CRD/CIK/ticker/EIN/CUSIP).',
				note,
			};
		}
		if (input.id) {
			updateAlignmentStatus(String(input.id).trim(), 'confirmed');
		}
		const alAfter = input.id ? loadAlignmentCandidate(String(input.id).trim()) : null;
		return {
			ok: true,
			action,
			merged: true,
			mergeTarget: mergeTarget,
			kept: {
				id: merged.kept.id,
				slug: merged.kept.slug,
				name: merged.kept.name,
				type: merged.kept.profileType,
			},
			absorbed: {
				id: merged.mergedId,
				name: merged.mergedName,
			},
			alignment: alAfter ? formatAlignmentForGeminiReview(alAfter) : null,
			note,
		};
	}

	// accept / confirm / dismiss / propose
	const id = String(input.id || '').trim();
	if (!id) return { ok: false, action, error: 'id is required', note };

	const status: AlignmentStatus =
		action === 'dismiss' ? 'dismissed'
		: action === 'propose' ? 'proposed'
		: 'confirmed';

	const al = loadAlignmentCandidate(id);
	if (!al) return { ok: false, action, error: 'Alignment candidate not found', note };

	const autoMerge =
		input.autoMerge !== false &&
		(action === 'accept' || action === 'confirm') &&
		al.alignmentKind === 'shared_identifier' &&
		Boolean(al.rightProfileId);

	if (dryRun) {
		let mergeTarget: MergeTargetPick | null = null;
		if (autoMerge) {
			const picked = pickCanonicalMergeTarget(al);
			if (picked.ok) mergeTarget = picked.target;
		}
		return {
			ok: true,
			action,
			dryRun: true,
			alignment: formatAlignmentForGeminiReview({ ...al, status }),
			merged: Boolean(autoMerge && mergeTarget),
			mergeTarget,
			note,
		};
	}

	const updated = updateAlignmentStatus(id, status);
	if (!updated) return { ok: false, action, error: 'Failed to update alignment status', note };

	let merged = false;
	let mergeTarget: MergeTargetPick | null = null;
	let kept: TriageActionResult['kept'] = null;
	let absorbed: TriageActionResult['absorbed'] = null;

	if (autoMerge) {
		const picked = pickCanonicalMergeTarget(updated);
		if (!picked.ok) {
			return {
				ok: true,
				action,
				alignment: formatAlignmentForGeminiReview(updated),
				merged: false,
				error: `Accepted, but auto-merge skipped: ${picked.error}`,
				note,
			};
		}
		mergeTarget = picked.target;
		const mergeRes = mergeProfiles(picked.target.keepId, picked.target.mergeId);
		if (!mergeRes) {
			return {
				ok: true,
				action,
				alignment: formatAlignmentForGeminiReview(updated),
				merged: false,
				mergeTarget,
				error: 'Accepted, but auto-merge failed (conflicting major IDs or missing profiles)',
				note,
			};
		}
		merged = true;
		kept = {
			id: mergeRes.kept.id,
			slug: mergeRes.kept.slug,
			name: mergeRes.kept.name,
			type: mergeRes.kept.profileType,
		};
		absorbed = {
			id: mergeRes.mergedId,
			name: mergeRes.mergedName,
		};
	}

	const finalAl = loadAlignmentCandidate(id) || updated;
	return {
		ok: true,
		action,
		alignment: formatAlignmentForGeminiReview(finalAl),
		merged,
		mergeTarget,
		kept,
		absorbed,
		note,
	};
}

export type AlignmentSummaryBucket = {
	status: string;
	kind: string;
	n: number;
	minPct: number;
	maxPct: number;
};

/** Lightweight inventory so Gemini can plan chunk walks without loading every row. */
export function summarizeAlignments(filter?: {
	status?: AlignmentStatus | 'all';
}): {
	total: number;
	byStatus: Record<string, number>;
	byKind: Record<string, number>;
	scoreBands: Record<string, number>;
	recommendedLimit: number;
	chunksNeededAt100: number;
} {
	const db = getProfilesDb();
	const status = filter?.status;
	const where =
		!status || status === 'all' ? ''
		: ' WHERE status = ?';
	const params = !status || status === 'all' ? [] : [status];

	const totalRow = db
		.prepare(`SELECT COUNT(*) AS n FROM alignment_candidates${where}`)
		.get(...params) as { n: number };
	const total = Number(totalRow?.n || 0);

	const byStatusRows = db
		.prepare(
			`SELECT status, COUNT(*) AS n FROM alignment_candidates GROUP BY status ORDER BY n DESC`,
		)
		.all() as Array<{ status: string; n: number }>;
	const byStatus: Record<string, number> = {};
	for (const r of byStatusRows) byStatus[r.status] = Number(r.n || 0);

	const byKindRows = db
		.prepare(
			`SELECT alignment_kind AS kind, COUNT(*) AS n FROM alignment_candidates${where} GROUP BY alignment_kind ORDER BY n DESC`,
		)
		.all(...params) as Array<{ kind: string; n: number }>;
	const byKind: Record<string, number> = {};
	for (const r of byKindRows) byKind[r.kind] = Number(r.n || 0);

	const bandRows = db
		.prepare(
			`SELECT
         CASE
           WHEN score < 0.10 THEN '0-9%'
           WHEN score < 0.20 THEN '10-19%'
           WHEN score < 0.40 THEN '20-39%'
           WHEN score < 0.60 THEN '40-59%'
           WHEN score < 0.80 THEN '60-79%'
           ELSE '80-100%'
         END AS band,
         COUNT(*) AS n
       FROM alignment_candidates${where}
       GROUP BY band
       ORDER BY MIN(score)`,
		)
		.all(...params) as Array<{ band: string; n: number }>;
	const scoreBands: Record<string, number> = {
		'0-9%': 0,
		'10-19%': 0,
		'20-39%': 0,
		'40-59%': 0,
		'60-79%': 0,
		'80-100%': 0,
	};
	for (const r of bandRows) scoreBands[r.band] = Number(r.n || 0);

	const recommendedLimit = 100;
	return {
		total,
		byStatus,
		byKind,
		scoreBands,
		recommendedLimit,
		chunksNeededAt100: Math.max(1, Math.ceil(total / recommendedLimit)),
	};
}
