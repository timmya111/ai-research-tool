/**
 * Deterministic surname family/firm tree overlap analysis for AI Chat.
 * Returns ASCII markdown from profiles.sqlite — not model invention.
 */
import { getProfilesDb } from '@/lib/research/profiles/db';

export type SurnameTreeOverlapArgs = {
	surname?: string;
	limitPeople?: number;
};

type Row = {
	id: string;
	slug: string;
	name: string;
	profile_type: string;
	status: string;
};

type LinkRow = {
	from_profile_id: string;
	to_profile_id: string;
	relation_type: string;
	role_label: string | null;
	status: string;
	from_slug: string;
	from_name: string;
	from_type: string;
	to_slug: string;
	to_name: string;
	to_type: string;
};

function esc(s: string): string {
	return String(s || '').replace(/\|/g, '/');
}

function looksLikeSurnameNoise(slug: string, name: string, token: string): boolean {
	const t = token.toLowerCase();
	if (t === 'sveda' || t === 'sweda') {
		if (/baswedan/i.test(slug) || /baswedan/i.test(name)) return true;
	}
	return false;
}

export function analyzeSurnameTreeOverlapTool(args: SurnameTreeOverlapArgs): {
	ok: boolean;
	surname: string;
	markdown: string;
	peopleCount: number;
	familyOverlaps: number;
	firmOverlaps: number;
	error?: string;
} {
	const surname = String(args.surname || '')
		.trim()
		.replace(/^surname\s*[:=]\s*/i, '');
	if (!surname || surname.length < 2) {
		return {
			ok: false,
			surname: '',
			markdown: '',
			peopleCount: 0,
			familyOverlaps: 0,
			firmOverlaps: 0,
			error: 'surname required',
		};
	}

	const token = surname.replace(/[^a-zA-ZÀ-ž]/g, '');
	if (token.length < 3 || /^(the|all|and|for|from|with|this|that|family|firm|tree|profile|profiles)$/i.test(token)) {
		return {
			ok: false,
			surname,
			markdown: '',
			peopleCount: 0,
			familyOverlaps: 0,
			firmOverlaps: 0,
			error: 'surname token too generic',
		};
	}
	const like = `%${token}%`;
	const db = getProfilesDb();

	const people = (
		db
			.prepare(
				`SELECT id, slug, name, profile_type, status
         FROM profiles
         WHERE profile_type = 'person'
           AND (slug LIKE ? COLLATE NOCASE OR name LIKE ? COLLATE NOCASE
                OR slug LIKE ? COLLATE NOCASE OR name LIKE ? COLLATE NOCASE)
         ORDER BY slug
         LIMIT ?`,
			)
			.all(like, like, `%${token.toLowerCase()}%`, `%${token}%`, Math.min(80, Math.max(5, args.limitPeople || 40))) as Row[]
	).filter((p) => !looksLikeSurnameNoise(p.slug, p.name, token));

	const firms = db
		.prepare(
			`SELECT id, slug, name, profile_type, status
       FROM profiles
       WHERE profile_type IN ('firm','nonprofit','structure','government','education')
         AND (slug LIKE ? COLLATE NOCASE OR name LIKE ? COLLATE NOCASE)
       ORDER BY slug
       LIMIT 40`,
		)
		.all(like, like) as Row[];

	const personIds = people.map((p) => p.id);
	const seedIds = [...personIds, ...firms.map((f) => f.id)];
	if (seedIds.length === 0) {
		const md = `**No profiles found** for surname token \`${esc(token)}\`.`;
		return { ok: true, surname: token, markdown: md, peopleCount: 0, familyOverlaps: 0, firmOverlaps: 0 };
	}

	const ph = seedIds.map(() => '?').join(',');
	const links = db
		.prepare(
			`SELECT pl.from_profile_id, pl.to_profile_id, pl.relation_type, pl.role_label, pl.status,
              pf.slug AS from_slug, pf.name AS from_name, pf.profile_type AS from_type,
              pt.slug AS to_slug, pt.name AS to_name, pt.profile_type AS to_type
       FROM profile_links pl
       JOIN profiles pf ON pf.id = pl.from_profile_id
       JOIN profiles pt ON pt.id = pl.to_profile_id
       WHERE pl.status != 'rejected'
         AND (pl.from_profile_id IN (${ph}) OR pl.to_profile_id IN (${ph}))`,
		)
		.all(...seedIds, ...seedIds) as LinkRow[];

	const byId = new Map<string, Row>();
	for (const p of people) byId.set(p.id, p);
	for (const f of firms) byId.set(f.id, f);

	const familyPairs: Array<{ a: string; b: string; role: string }> = [];
	const personFamily = new Map<string, Array<{ peer: string; role: string }>>();
	const personFirm = new Map<string, Array<{ peer: string; rel: string; role: string }>>();

	for (const l of links) {
		const role = String(l.role_label || '');
		if (l.relation_type === 'family_or_associate') {
			if (personIds.includes(l.from_profile_id) && personIds.includes(l.to_profile_id)) {
				familyPairs.push({ a: l.from_slug, b: l.to_slug, role: role || 'family' });
			}
			for (const [pid, peerSlug, peerName] of [
				[l.from_profile_id, l.to_slug, l.to_name] as const,
				[l.to_profile_id, l.from_slug, l.from_name] as const,
			]) {
				if (!personIds.includes(pid)) continue;
				const arr = personFamily.get(pid) || [];
				arr.push({ peer: `${peerName} (\`${peerSlug}\`)`, role: role || 'family' });
				personFamily.set(pid, arr);
			}
		}
		if (
			l.relation_type === 'employed_by' ||
			l.relation_type === 'owned_by' ||
			l.relation_type === 'registered_at'
		) {
			if (personIds.includes(l.from_profile_id)) {
				const arr = personFirm.get(l.from_profile_id) || [];
				arr.push({
					peer: `${l.to_name} (\`${l.to_slug}\`)`,
					rel: l.relation_type,
					role: role.slice(0, 60),
				});
				personFirm.set(l.from_profile_id, arr);
			}
			if (personIds.includes(l.to_profile_id) && l.relation_type === 'owned_by') {
				const arr = personFirm.get(l.to_profile_id) || [];
				arr.push({
					peer: `${l.from_name} (\`${l.from_slug}\`)`,
					rel: 'owned_by←',
					role: role.slice(0, 60),
				});
				personFirm.set(l.to_profile_id, arr);
			}
		}
	}

	// Firm overlaps: shared employer org between two surname people
	const employerSets = new Map<string, Set<string>>();
	for (const p of people) {
		const orgs = new Set<string>();
		for (const e of personFirm.get(p.id) || []) {
			const m = e.peer.match(/\(([^)]+)\)$/);
			if (m) orgs.add(m[1].replace(/`/g, ''));
		}
		employerSets.set(p.slug, orgs);
	}
	const firmOverlapLines: string[] = [];
	for (let i = 0; i < people.length; i++) {
		for (let j = i + 1; j < people.length; j++) {
			const a = people[i].slug;
			const b = people[j].slug;
			const shared = [...(employerSets.get(a) || [])].filter((x) => (employerSets.get(b) || new Set()).has(x));
			if (shared.length) {
				firmOverlapLines.push(`- \`${a}\` ∩ \`${b}\`: ${shared.map((s) => `\`${s}\``).join(', ')}`);
			}
		}
	}

	const fenceLinks = links.filter((l) => {
		if (!personIds.includes(l.from_profile_id) || !personIds.includes(l.to_profile_id)) return false;
		const rl = (l.role_label || '').toUpperCase();
		return (
			/HOMONYM|DISTINCT_FROM|LEXICAL_COLLISION|DISAMBIG/i.test(rl) ||
			(l.relation_type === 'business_tie' && /HOMONYM|LEXICAL|DISTINCT/i.test(rl)) ||
			(l.relation_type === 'affiliated_with' && /DISTINCT_FROM|HOMONYM/i.test(rl))
		);
	});

	const lines: string[] = [];
	lines.push(`# Surname tree overlap — ${esc(token)}`);
	lines.push('');
	lines.push('Deterministic in-app graph read (not model invention).');
	lines.push('');
	lines.push('## Verdict');
	const famCount = familyPairs.length;
	const firmCount = firmOverlapLines.length;
	if (famCount === 0 && firmCount === 0) {
		lines.push(
			'**No real family↔firm tree overlap** across distinct people with this surname token. Closest joins are hygiene fences (`HOMONYM_DISAMBIGUATION` / `DISTINCT_FROM` / `LEXICAL_COLLISION_ONLY`) or single-household spouse links only.',
		);
	} else {
		lines.push(
			`- Family overlaps (person↔person \`family_or_associate\`): **${famCount}**`,
		);
		lines.push(`- Shared employer/ownership orgs across people: **${firmCount}**`);
	}
	lines.push('');

	lines.push('## Family overlaps');
	if (!familyPairs.length) {
		lines.push('_None_ — no two surname people share a `family_or_associate` edge except listed pairs below (if any).');
	} else {
		const seen = new Set<string>();
		for (const p of familyPairs) {
			const key = [p.a, p.b].sort().join('|');
			if (seen.has(key)) continue;
			seen.add(key);
			lines.push(`- \`${p.a}\` ↔ \`${p.b}\` — ${esc(p.role)}`);
		}
	}
	lines.push('');

	lines.push('## Firm-tree overlaps (shared employer/ownership org)');
	if (!firmOverlapLines.length) {
		lines.push('_None_ — no two surname people share an `employed_by` / `owned_by` / `registered_at` org.');
	} else {
		lines.push(...firmOverlapLines);
	}
	lines.push('');

	lines.push('## ASCII — per-person mini trees');
	lines.push('```');
	for (const p of people) {
		lines.push(`${p.name} (${p.slug})`);
		const fam = personFamily.get(p.id) || [];
		const firm = personFirm.get(p.id) || [];
		if (!fam.length) lines.push('├── Family: (none)');
		else {
			lines.push('├── Family:');
			fam.forEach((f, i) => {
				const pipe = i === fam.length - 1 && !firm.length ? '└' : '│';
				lines.push(`${pipe}   ├─ [${esc(f.role)}] ${f.peer}`);
			});
		}
		if (!firm.length) lines.push('└── Firm/org: (none)');
		else {
			lines.push('└── Firm/org:');
			firm.forEach((f, i) => {
				const leaf = i === firm.length - 1 ? '└' : '├';
				lines.push(`    ${leaf}─ -[${f.rel}/${esc(f.role)}]-> ${f.peer}`);
			});
		}
		lines.push('');
	}
	lines.push('```');
	lines.push('');

	if (firms.length) {
		lines.push('## Surname-named orgs');
		lines.push('```');
		for (const f of firms) {
			lines.push(`${f.name} (${f.slug}) [${f.status}]`);
			const kids = links.filter(
				(l) =>
					l.to_profile_id === f.id &&
					['owned_by', 'employed_by', 'affiliated_with', 'business_tie'].includes(l.relation_type),
			);
			const parents = links.filter(
				(l) =>
					l.from_profile_id === f.id &&
					['owned_by', 'affiliated_with', 'business_tie'].includes(l.relation_type),
			);
			for (const l of parents.slice(0, 8)) {
				lines.push(`  ├─ -[${l.relation_type}/${esc((l.role_label || '').slice(0, 40))}]-> ${l.to_slug}`);
			}
			for (const l of kids.slice(0, 12)) {
				lines.push(`  ├─ <-[${l.relation_type}/${esc((l.role_label || '').slice(0, 40))}]- ${l.from_slug}`);
			}
			if (!kids.length && !parents.length) lines.push('  └─ (no edges in seed set)');
			lines.push('');
		}
		lines.push('```');
		lines.push('');
	}

	lines.push('## Closest approaches (hygiene / fences — not kinship)');
	if (!fenceLinks.length) {
		lines.push('_No HOMONYM / DISTINCT_FROM / LEXICAL fences between surname people._');
	} else {
		lines.push('```');
		const seen = new Set<string>();
		for (const l of fenceLinks) {
			const key = [l.from_slug, l.to_slug, l.relation_type, l.role_label || ''].join('|');
			if (seen.has(key)) continue;
			seen.add(key);
			lines.push(
				`${l.from_slug} —${l.relation_type}:${esc((l.role_label || '').slice(0, 48))}— ${l.to_slug}`,
			);
		}
		lines.push('```');
	}
	lines.push('');
	lines.push(
		'_Do not invent kinship from shared surname alone. Fence edges are disambiguation, not family or ownership._',
	);

	return {
		ok: true,
		surname: token,
		markdown: lines.join('\n'),
		peopleCount: people.length,
		familyOverlaps: famCount,
		firmOverlaps: firmCount,
	};
}

export function looksLikeSurnameTreeOverlapQuestion(question: string): string | null {
	const q = String(question || '');
	if (!/\b(overlap|ascii|hierarch|family\s+and\s+(or\s+)?firm|firm\s+trees?|come together|closest)\b/i.test(q)) {
		return null;
	}
	const STOP = new Set([
		'the',
		'all',
		'any',
		'and',
		'for',
		'from',
		'with',
		'this',
		'that',
		'these',
		'those',
		'family',
		'firm',
		'firms',
		'tree',
		'trees',
		'profile',
		'profiles',
		'ascii',
		'hierarchy',
		'overlap',
		'closest',
		'ones',
		'show',
		'view',
		'focus',
		'surname',
		'disambiguation',
	]);
	const clean = (raw: string | undefined): string | null => {
		const s = String(raw || '').trim();
		if (s.length < 3) return null;
		if (STOP.has(s.toLowerCase())) return null;
		return s;
	};
	// Known corpus surnames first (avoid /i capturing "the" after "focus on")
	const known = q.match(/\b([Ss]veda|[Ss]weda|[Šš]v[eé]da|[Ss]vedova|[Mm]acek|[Bb]urns|[Bb]eck)\b/);
	if (known) return known[1];
	// "Focus on the X profiles" / "surname X" — case-sensitive capital for the name token
	const mFocus = q.match(
		/\b(?:focus(?:\s+on)?(?:\s+the)?|surname|profiles?(?:\s+for)?)\s+["']?([A-ZÁÉÍÓÚŠŽČŘĎŤŇ][A-Za-zÀ-ž\-]{2,})\b/,
	);
	const c1 = clean(mFocus?.[1]);
	if (c1) return c1;
	const m2 = q.match(/\bthe\s+([A-ZÁÉÍÓÚŠŽČŘĎŤŇ][A-Za-zÀ-ž\-]{2,})\s+profiles?\b/);
	return clean(m2?.[1]);
}
