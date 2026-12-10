/**
 * Export every current (open-ended) owned_by ownership forest as Markdown.
 */
import { getProfilesDb } from '@/lib/research/profiles/db';

/** Alphabetical root-name slices for Gemini-sized downloads. */
export type HierarchyNameSlice = 'A-F' | 'G-M' | 'N-Z' | 'ALL';

export type HierarchyExportOptions = {
	/** Only include a root if it has at least this many direct current children. Default 1. */
	minDirectChildren?: number;
	/** Max depth from each root (default 8). */
	maxDepth?: number;
	/** Limit number of roots (for paging). */
	limit?: number | null;
	/** Skip this many roots (alphabetical by root name). */
	offset?: number;
	/** Optional public/base URL stamped into the header. */
	baseUrl?: string | null;
	/**
	 * Filter roots by first letter of display name.
	 * Digits/symbols ride with A–F. Default ALL.
	 */
	nameSlice?: HierarchyNameSlice | string | null;
};

export function normalizeHierarchyNameSlice(
	raw: string | null | undefined,
): HierarchyNameSlice {
	const s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '');
	if (!s || s === 'ALL' || s === '*' || s === 'FULL') return 'ALL';
	if (s === 'A-F' || s === 'AF' || s === 'A_F') return 'A-F';
	if (s === 'G-M' || s === 'GM' || s === 'G_M') return 'G-M';
	if (s === 'N-Z' || s === 'NZ' || s === 'N_Z') return 'N-Z';
	return 'ALL';
}

function rootMatchesNameSlice(name: string, slice: HierarchyNameSlice): boolean {
	if (slice === 'ALL') return true;
	const ch = String(name || '')
		.trim()
		.charAt(0)
		.toUpperCase();
	if (!ch) return slice === 'A-F';
	if (!/[A-Z]/.test(ch)) return slice === 'A-F'; // digits/symbols with A–F
	if (slice === 'A-F') return ch >= 'A' && ch <= 'F';
	if (slice === 'G-M') return ch >= 'G' && ch <= 'M';
	return ch >= 'N' && ch <= 'Z';
}

type EdgeRow = {
	childId: string;
	parentId: string;
	startDate: string | null;
	roleLabel: string | null;
	childName: string;
	childSlug: string;
	childType: string;
	parentName: string;
	parentSlug: string;
	parentType: string;
};

type NodeInfo = {
	id: string;
	name: string;
	slug: string;
	profileType: string;
};

function yearSpan(start: string | null | undefined, end?: string | null): string {
	const s = start ? String(start).slice(0, 4) : '';
	const e = end ? String(end).slice(0, 4) : '';
	if (s && e) return s === e ? ` ${s}` : ` ${s}–${e}`;
	if (s) return ` ${s}–`;
	if (e) return ` ${e}`;
	return '';
}

export function exportAllCurrentHierarchiesMarkdown(opts: HierarchyExportOptions = {}): {
	markdown: string;
	stats: {
		currentEdges: number;
		roots: number;
		rootsExported: number;
		nodesInExport: number;
		maxDepth: number;
		minDirectChildren: number;
		offset: number;
		limit: number | null;
		nameSlice: HierarchyNameSlice;
	};
} {
	const db = getProfilesDb();
	const minDirect = Math.max(1, Number(opts.minDirectChildren ?? 1) || 1);
	const maxDepth = Math.max(1, Math.min(20, Number(opts.maxDepth ?? 8) || 8));
	const offset = Math.max(0, Number(opts.offset ?? 0) || 0);
	const nameSlice = normalizeHierarchyNameSlice(opts.nameSlice);
	const limit =
		opts.limit == null || opts.limit === undefined
			? null
			: Math.max(1, Math.min(20000, Number(opts.limit) || 0));

	const rows = db
		.prepare(
			`SELECT
         pl.from_profile_id AS child_id,
         pl.to_profile_id AS parent_id,
         pl.start_date AS start_date,
         pl.role_label AS role_label,
         fc.name AS child_name,
         fc.slug AS child_slug,
         fc.profile_type AS child_type,
         fp.name AS parent_name,
         fp.slug AS parent_slug,
         fp.profile_type AS parent_type
       FROM profile_links pl
       JOIN profiles fc ON fc.id = pl.from_profile_id
       JOIN profiles fp ON fp.id = pl.to_profile_id
       WHERE pl.relation_type = 'owned_by'
         AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
       ORDER BY fp.name COLLATE NOCASE ASC, fc.name COLLATE NOCASE ASC`,
		)
		.all() as Array<Record<string, unknown>>;

	const edges: EdgeRow[] = rows.map((r) => ({
		childId: String(r.child_id),
		parentId: String(r.parent_id),
		startDate: r.start_date != null ? String(r.start_date) : null,
		roleLabel: r.role_label != null ? String(r.role_label) : null,
		childName: String(r.child_name),
		childSlug: String(r.child_slug),
		childType: String(r.child_type),
		parentName: String(r.parent_name),
		parentSlug: String(r.parent_slug),
		parentType: String(r.parent_type),
	}));

	const nodes = new Map<string, NodeInfo>();
	const childrenOf = new Map<string, EdgeRow[]>();
	const childIds = new Set<string>();

	// Dedupe parent→child (multiple corpora can insert parallel owned_by rows).
	const seenPair = new Set<string>();
	for (const e of edges) {
		nodes.set(e.childId, {
			id: e.childId,
			name: e.childName,
			slug: e.childSlug,
			profileType: e.childType,
		});
		nodes.set(e.parentId, {
			id: e.parentId,
			name: e.parentName,
			slug: e.parentSlug,
			profileType: e.parentType,
		});
		childIds.add(e.childId);
		const pair = `${e.parentId}::${e.childId}`;
		if (seenPair.has(pair)) continue;
		seenPair.add(pair);
		const list = childrenOf.get(e.parentId) || [];
		list.push(e);
		childrenOf.set(e.parentId, list);
	}

	// Roots: current parents that are not current children of anyone.
	let roots = [...nodes.values()]
		.filter((n) => !childIds.has(n.id) && (childrenOf.get(n.id) || []).length >= minDirect)
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

	if (nameSlice !== 'ALL') {
		roots = roots.filter((n) => rootMatchesNameSlice(n.name, nameSlice));
	}

	const rootsTotal = roots.length;
	if (offset) roots = roots.slice(offset);
	if (limit != null) roots = roots.slice(0, limit);

	const lines: string[] = [];
	lines.push(
		nameSlice === 'ALL'
			? '# All current ownership hierarchies'
			: `# All current ownership hierarchies (${nameSlice})`,
	);
	lines.push('');
	lines.push(`- **generated:** ${new Date().toISOString()}`);
	if (opts.baseUrl) lines.push(`- **base:** ${opts.baseUrl}`);
	lines.push(`- **scope:** \`owned_by\` edges with **no end date** (current only)`);
	if (nameSlice !== 'ALL') {
		lines.push(
			`- **slice:** Alphabetical root titles ${nameSlice}${nameSlice === 'A-F' ? ' (digits/symbols included)' : ''}`,
		);
	}
	lines.push(`- **current edges:** ${edges.length}`);
	lines.push(`- **roots matching filter:** ${rootsTotal}`);
	lines.push(
		`- **roots in this export:** ${roots.length} (offset=${offset}, limit=${limit ?? 'none'}${nameSlice !== 'ALL' ? `, slice=${nameSlice}` : ''})`,
	);
	lines.push(`- **minDirectChildren:** ${minDirect}`);
	lines.push(`- **maxDepth:** ${maxDepth}`);
	lines.push('');
	lines.push(
		'Each tree is rooted at an entity that currently owns others and is not itself a current subsidiary in this graph.',
	);
	lines.push('');

	let nodesInExport = 0;

	const render = (
		parentId: string,
		edge: EdgeRow | null,
		prefix: string,
		isLast: boolean,
		depth: number,
		seen: Set<string>,
	) => {
		const node = nodes.get(edge ? edge.childId : parentId);
		if (!node) return;
		if (seen.has(node.id)) {
			const branch = isLast ? '└── ' : '├── ';
			lines.push(`${prefix}${branch}**${node.name}** _(cycle)_ \`${node.slug}\``);
			return;
		}
		seen.add(node.id);
		nodesInExport += 1;

		const branch = depth === 0 ? '' : isLast ? '└── ' : '├── ';
		const span = edge ? yearSpan(edge.startDate) : '';
		const role = edge?.roleLabel ? ` — ${edge.roleLabel.slice(0, 100)}` : '';
		const typeBit = node.profileType !== 'firm' ? ` _{${node.profileType}}_` : '';
		if (depth === 0) {
			lines.push(`**${node.name}**${typeBit} \`${node.slug}\``);
		} else {
			lines.push(`${prefix}${branch}**${node.name}**${span}${typeBit}${role} \`${node.slug}\``);
		}

		if (depth >= maxDepth) return;
		const kids = childrenOf.get(node.id) || [];
		const nextPrefix = depth === 0 ? '' : prefix + (isLast ? '    ' : '│   ');
		kids.forEach((k, i) => {
			render(node.id, k, nextPrefix, i === kids.length - 1, depth + 1, seen);
		});
	};

	for (const root of roots) {
		lines.push('---');
		lines.push('');
		lines.push(`## ${root.name}`);
		lines.push('');
		lines.push('```');
		render(root.id, null, '', true, 0, new Set());
		lines.push('```');
		lines.push('');
	}

	if (!roots.length) {
		lines.push('_No roots matched the filter._');
		lines.push('');
	}

	lines.push('---');
	lines.push('');
	lines.push('_End of current-hierarchy export._');
	lines.push('');

	return {
		markdown: lines.join('\n'),
		stats: {
			currentEdges: edges.length,
			roots: rootsTotal,
			rootsExported: roots.length,
			nodesInExport,
			maxDepth,
			minDirectChildren: minDirect,
			offset,
			limit,
			nameSlice,
		},
	};
}
