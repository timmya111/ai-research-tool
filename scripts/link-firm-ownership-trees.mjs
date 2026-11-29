#!/usr/bin/env node
/**
 * Full-catalog firm Ownership / Group linker.
 *
 * Builds `owned_by` links (subsidiary → parent) so Overview shows the same
 * ASCII relation tree as Bain Capital / Wells Fargo.
 *
 * Passes:
 *  1) FINRA visualizer firm→firm business_tie direct-owner rows (strong roles)
 *  2) parent_sec_cik → matching sec_cik parent
 *  3) Name-prefix families (e.g. "Morgan Stanley Asia" → "Morgan Stanley")
 *
 * Usage:
 *   node scripts/link-firm-ownership-trees.mjs              # dry-run
 *   node scripts/link-firm-ownership-trees.mjs --apply
 *   node scripts/link-firm-ownership-trees.mjs --apply --limit=500
 *   node scripts/link-firm-ownership-trees.mjs --pass=finra,prefix
 */
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const ROOT = process.cwd();
const DB_PATH = path.join(ROOT, '.data/profiles/profiles.sqlite');
const apply = process.argv.includes('--apply');
const dryRun = !apply;
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Math.max(1, Number(limitArg.split('=')[1]) || 0) : 0;
const passArg = process.argv.find((a) => a.startsWith('--pass='));
const passes = new Set(
	(passArg ? passArg.split('=')[1] : 'finra,cik,prefix')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean),
);

const CORPUS = 'firm-ownership-trees';
const pdb = new DatabaseSync(DB_PATH);

function sha256Key(parts) {
	return createHash('sha256').update(parts.map(String).join('|')).digest('hex');
}

function normalizeText(input) {
	return String(input || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[''`]/g, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

const LEGAL_SUFFIX_RE =
	/^(?:inc|incorporated|llc|l l c|lp|l p|llp|corp|corporation|co|company|ltd|limited|plc|ag|sa|nv|bv|gmbh|kk|pty|plc|ab|oy|as|spa|srl)$/i;

const PLATFORM_RE =
	/\b(?:ventures|venture|credit|private equity|public equity|real estate|life sciences?|tech opportunities|double impact|capital markets|securities|asset management|investment management|advisors?|advisory|partners|holdings|bank|bancorp|asia|china|europe|japan|india|americas|international|global|group|north|south|east|west|pacific|emea|latam|uk|canada|australia|hong kong|singapore|korea|taiwan|brazil|mexico|middle east)\b/i;

const WEAK_OWNER_RE =
	/\b(?:limited partner|investor|class [a-z0-9]+|non[- ]?managing|non[- ]?voting|trust(?:ee)?)\b/i;

function isStrongOwnershipRole(role) {
	const r = String(role || '')
		.trim()
		.toLowerCase();
	if (!r) return false;
	if (WEAK_OWNER_RE.test(r)) return false;
	if (
		/\b(?:parent(?:\s+compan(?:y|ies)|\s+corporation|\s+co\.?)?|holding compan(?:y|ies)|holding co\.?|direct parent|wholly owned)\b/.test(
			r,
		)
	) {
		return true;
	}
	if (/\b(?:100%\s*(?:owner|shareholder|member)|sole\s+(?:owner|shareholder|member))\b/.test(r)) {
		return true;
	}
	if (/^(?:owner|direct owner|sole member|sole shareholder|managing member|member\/owner|owner\/member)$/.test(r)) {
		return true;
	}
	return false;
}

function roleLabelForOwnedBy(role) {
	const r = String(role || '').trim();
	if (/\b100%\b/i.test(r) || /\bwholly\b/i.test(r) || /\bsole\b/i.test(r)) {
		return 'Wholly owned subsidiary';
	}
	if (/\bparent\b/i.test(r) || /\bholding\b/i.test(r)) {
		return 'Subsidiary of parent company';
	}
	return 'Subsidiary (ownership reported in FINRA filing)';
}

function ownedByExists(childId, parentId) {
	return Boolean(
		pdb
			.prepare(
				`SELECT 1 AS ok FROM profile_links
         WHERE from_profile_id = ? AND to_profile_id = ? AND relation_type = 'owned_by'`,
			)
			.get(childId, parentId),
	);
}

function upsertOwnedBy(childId, parentId, roleLabel, evidenceNote, sourceCorpus = CORPUS) {
	if (childId === parentId) return { action: 'skip_self' };
	if (ownedByExists(childId, parentId)) return { action: 'exists' };
	// Avoid creating an immediate reverse ownership cycle.
	if (ownedByExists(parentId, childId)) return { action: 'skip_cycle' };

	if (dryRun) return { action: 'would_insert' };

	const now = new Date().toISOString();
	const dedupe = sha256Key(['owned_by', childId, parentId, sourceCorpus]);
	const id = randomUUID();
	pdb.prepare(
		`INSERT INTO profile_links(
       id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label,
       start_date, end_date, status, confidence, angle, source_corpus,
       source_record_id, evidence_note, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'owned_by', ?, NULL, NULL, 'verified', 0.93, 'corporate', ?, NULL, ?, ?, ?)`,
	).run(id, dedupe, childId, parentId, roleLabel, sourceCorpus, evidenceNote, now, now);
	return { action: 'inserted', id };
}

function stripTrailingLegal(tokens) {
	const out = [...tokens];
	while (out.length > 1 && LEGAL_SUFFIX_RE.test(out[out.length - 1])) out.pop();
	return out;
}

function isJunkParentName(norm) {
	if (!norm || norm.length < 10) return true;
	const parts = norm.split(/\s+/).filter(Boolean);
	if (parts.length < 2) return true;
	const last = parts[parts.length - 1];
	if (['of', 'the', 'and', 'for', 'to', 'in', 'on', 'at', 'by'].includes(last)) return true;
	if (/^(?:inc|llc|corp|co|ltd|company|group|holdings|partners)$/.test(last) && parts.length < 3) return true;
	return false;
}

/** True when child is only a legal-suffix / acronym styling twin of parent (alias, not ownership). */
function isStylingTwin(childNorm, parentNorm) {
	const childCore = stripTrailingLegal(childNorm.split(/\s+/)).join(' ');
	const parentCore = stripTrailingLegal(parentNorm.split(/\s+/)).join(' ');
	if (childCore === parentCore) return true;
	// "Foo (BAR)" vs "Foo"
	const noParen = childNorm.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
	if (stripTrailingLegal(noParen.split(/\s+/)).join(' ') === parentCore) return true;
	return false;
}

function remainderLooksLikeUnit(remainder) {
	const r = String(remainder || '').trim();
	if (!r) return false;
	const tokens = stripTrailingLegal(r.split(/\s+/).filter(Boolean));
	if (!tokens.length) return false;
	const text = tokens.join(' ');
	if (PLATFORM_RE.test(text)) return true;
	// Multi-word remainder that isn't just legal fluff
	if (tokens.length >= 2 && text.length >= 8) return true;
	// Single distinctive token (Credit, Ventures, Securities) — not a bare roman numeral
	if (tokens.length === 1 && tokens[0].length >= 4 && !/^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)$/i.test(tokens[0])) {
		return true;
	}
	return false;
}

const stats = {
	finraScanned: 0,
	finraInserted: 0,
	finraExists: 0,
	finraSkipped: 0,
	cikScanned: 0,
	cikInserted: 0,
	cikExists: 0,
	prefixScanned: 0,
	prefixInserted: 0,
	prefixExists: 0,
	prefixSkippedTwin: 0,
	prefixSkippedJunk: 0,
	samples: [],
};

function pushSample(kind, child, parent, role) {
	if (stats.samples.length >= 40) return;
	stats.samples.push({ kind, child, parent, role });
}

function passFinra() {
	const rows = pdb
		.prepare(
			`SELECT pl.id AS link_id, pl.role_label, pl.evidence_note,
              a.id AS owner_id, a.name AS owner_name,
              b.id AS firm_id, b.name AS firm_name
       FROM profile_links pl
       JOIN profiles a ON a.id = pl.from_profile_id
       JOIN profiles b ON b.id = pl.to_profile_id
       WHERE pl.relation_type = 'business_tie'
         AND pl.source_corpus = 'finra-visualizer'
         AND a.profile_type = 'firm' AND b.profile_type = 'firm'
         AND lower(coalesce(pl.evidence_note, '')) LIKE '%direct_owner%'`,
		)
		.all();

	let wrote = 0;
	for (const row of rows) {
		stats.finraScanned += 1;
		if (!isStrongOwnershipRole(row.role_label)) {
			stats.finraSkipped += 1;
			continue;
		}
		const role = roleLabelForOwnedBy(row.role_label);
		const note = `Converted from verified FINRA firm-owner relationship(s): ${row.role_label || 'OWNER'} (${row.link_id}). Parent profile: ${row.owner_name}.`;
		const res = upsertOwnedBy(row.firm_id, row.owner_id, role, note, 'finra-visualizer');
		if (res.action === 'inserted' || res.action === 'would_insert') {
			stats.finraInserted += 1;
			pushSample('finra', row.firm_name, row.owner_name, role);
			wrote += 1;
		} else if (res.action === 'exists') {
			stats.finraExists += 1;
		} else {
			stats.finraSkipped += 1;
		}
		if (limit && wrote >= limit) break;
	}
}

function passParentCik() {
	const rows = pdb
		.prepare(
			`SELECT child.id AS child_id, child.name AS child_name,
              parent.id AS parent_id, parent.name AS parent_name,
              pi.value AS parent_cik
       FROM profile_identifiers pi
       JOIN profiles child ON child.id = pi.profile_id AND child.profile_type = 'firm'
       JOIN profile_identifiers pj ON lower(pj.scheme) = 'sec_cik'
         AND pj.normalized_value = pi.normalized_value
       JOIN profiles parent ON parent.id = pj.profile_id AND parent.profile_type = 'firm'
       WHERE lower(pi.scheme) = 'parent_sec_cik'
         AND child.id != parent.id`,
		)
		.all();

	let wrote = 0;
	for (const row of rows) {
		stats.cikScanned += 1;
		const res = upsertOwnedBy(
			row.child_id,
			row.parent_id,
			'Subsidiary (parent SEC CIK)',
			`Linked via parent_sec_cik ${row.parent_cik} → parent sec_cik on ${row.parent_name}.`,
			CORPUS,
		);
		if (res.action === 'inserted' || res.action === 'would_insert') {
			stats.cikInserted += 1;
			pushSample('cik', row.child_name, row.parent_name, 'parent_sec_cik');
			wrote += 1;
		} else if (res.action === 'exists') {
			stats.cikExists += 1;
		}
		if (limit && wrote >= limit) break;
	}
}

function passNamePrefix() {
	const firms = pdb
		.prepare(
			`SELECT id, name, normalized_name, slug
       FROM profiles WHERE profile_type = 'firm'`,
		)
		.all();

	const exact = new Map();
	for (const f of firms) {
		const n = String(f.normalized_name || '').trim();
		if (!n) continue;
		// Prefer shorter slug / existing canonical when duplicates share normalized_name
		const prev = exact.get(n);
		if (!prev || String(f.slug).length < String(prev.slug).length) exact.set(n, f);
	}

	let wrote = 0;
	for (const child of firms) {
		const n = String(child.normalized_name || '').trim();
		if (!n || n.length < 14) continue;
		const parts = n.split(/\s+/).filter(Boolean);
		if (parts.length < 3) continue;

		let best = null;
		for (let take = parts.length - 1; take >= 2; take--) {
			const pref = parts.slice(0, take).join(' ');
			if (pref.length < 10) break;
			const hit = exact.get(pref);
			if (hit && hit.id !== child.id) {
				best = { parent: hit, pref, remainder: parts.slice(take).join(' ') };
				break;
			}
		}
		if (!best) continue;
		stats.prefixScanned += 1;

		if (isJunkParentName(best.pref)) {
			stats.prefixSkippedJunk += 1;
			continue;
		}
		if (isStylingTwin(n, best.pref)) {
			stats.prefixSkippedTwin += 1;
			continue;
		}
		if (!remainderLooksLikeUnit(best.remainder)) {
			stats.prefixSkippedJunk += 1;
			continue;
		}

		const role = PLATFORM_RE.test(best.remainder)
			? `Operating / platform unit (${best.remainder})`
			: `Name-family subsidiary (${best.remainder})`;
		const res = upsertOwnedBy(
			child.id,
			best.parent.id,
			role,
			`Name-prefix ownership family: "${child.name}" under "${best.parent.name}" (remainder: ${best.remainder}).`,
			CORPUS,
		);
		if (res.action === 'inserted' || res.action === 'would_insert') {
			stats.prefixInserted += 1;
			pushSample('prefix', child.name, best.parent.name, role);
			wrote += 1;
		} else if (res.action === 'exists') {
			stats.prefixExists += 1;
		}
		if (limit && wrote >= limit) break;
	}
}

console.log(
	JSON.stringify(
		{
			mode: dryRun ? 'dry-run' : 'apply',
			db: DB_PATH,
			passes: [...passes],
			limit: limit || null,
		},
		null,
		2,
	),
);

if (passes.has('finra')) passFinra();
if (passes.has('cik')) passParentCik();
if (passes.has('prefix')) passNamePrefix();

const after = pdb
	.prepare(`SELECT COUNT(*) AS c FROM profile_links WHERE relation_type = 'owned_by'`)
	.get();

console.log(
	JSON.stringify(
		{
			stats,
			owned_by_total: after.c,
			sampleLinks: stats.samples,
		},
		null,
		2,
	),
);

if (dryRun) {
	console.log('\nDry-run only. Re-run with --apply to write owned_by links.');
}
