/**
 * Tree Studio — canvas subgraph models, kinship classification, ECharts options,
 * Mermaid/ASCII export for Descendant & Collateral trees.
 */

export const TREE_STUDIO_RELATIONS = [
	'family_or_associate',
	'business_tie',
	'employed_by',
	'affiliated_with',
] as const;

export type TreeStudioRelation = (typeof TREE_STUDIO_RELATIONS)[number];

export type TreeStudioLayer = 'family' | 'business' | 'employment' | 'affiliated';

export type TreeStudioNode = {
	id: string;
	slug: string;
	name: string;
	profileType: string;
};

export type TreeStudioEdge = {
	id: string;
	fromId: string;
	toId: string;
	relationType: string;
	roleLabel: string | null;
	startDate: string | null;
	endDate: string | null;
	status: string | null;
	confidence: number | null;
};

export type TreeStudioLayers = {
	family: boolean;
	business: boolean;
	employment: boolean;
	affiliated: boolean;
};

export type KinshipBucket =
	| 'spouse'
	| 'parent'
	| 'grandparent'
	| 'great_grandparent'
	| 'child'
	| 'grandchild'
	| 'sibling'
	| 'uncle_aunt'
	| 'great_uncle_aunt'
	| 'nephew_niece'
	| 'cousin'
	| 'in_law'
	| 'generation'
	| 'other';

export const FAMILY_ROLE_GEN_RE =
	/^(\d+)(?:st|nd|rd|th)\s+Generation\s*[·•\-–—]\s*(.+)$/i;

export type DescendantTreeNode = {
	id: string;
	name: string;
	slug: string;
	profileType: string;
	generation?: number | null;
	branch?: string | null;
	children?: DescendantTreeNode[];
	/** Spouse paired at this level (not a bloodline child). */
	spouse?: { id: string; name: string; slug: string } | null;
};

export type DescendantTreeModel = {
	root: DescendantTreeNode;
	spouseEdges: Array<{ a: string; b: string; roleLabel: string | null }>;
	orphanIds: string[];
	legend: string[];
};

function roleMentionsPeer(role: string, peerName: string | null | undefined): boolean {
	const peer = String(peerName || '').trim();
	if (!peer) return false;
	const r = role.toLowerCase();
	const full = peer.toLowerCase();
	if (r.includes(full)) return true;
	const parts = full.split(/\s+/).filter((p) => p.length > 1 && !/^[a-z]\.?$/i.test(p));
	if (parts.length >= 2) {
		const first = parts[0];
		const last = parts[parts.length - 1];
		if (r.includes(first) && r.includes(last)) return true;
	}
	return false;
}

/** Classify kinship roleLabel into a bucket (shared with ProfilesClient family ASCII). */
export function classifyFamilyKinship(
	role: string | null | undefined,
	peerName?: string | null,
): KinshipBucket {
	const raw = String(role || '')
		.trim()
		.replace(/\s*\(user-confirmed\)\s*$/i, '')
		.trim();
	if (!raw) return 'other';
	const genOnly = FAMILY_ROLE_GEN_RE.test(raw);
	const r = raw.toLowerCase();
	const aboutPeer = roleMentionsPeer(raw, peerName);
	if (
		genOnly &&
		!/\b(?:grand(?:father|mother|parent|son|daughter|child)|father|mother|parent|son|daughter|child|spouse|wife|husband|uncle|aunt|nephew|niece|cousin|sibling|brother|sister)\b/i.test(
			raw,
		)
	) {
		return 'generation';
	}

	if (/\bspouses?\b|\bwife\b|\bhusband\b|\bmarried\b|\bspouse_of\b|\b(?:husband|wife)_of\b/i.test(r)) return 'spouse';

	if (/^(?:adoptive\s+|step\s+)?great[- ]?grand(?:father|mother|parent)s?\s+of\b/i.test(raw)) {
		return 'great_grandparent';
	}
	if (/^(?:adoptive\s+|step\s+)?(?:maternal\s+|paternal\s+)?grand(?:father|mother|parent)s?\s+of\b/i.test(raw)) {
		return 'grandparent';
	}
	if (/^(?:adoptive\s+|step\s+)?(?:birth\s+)?(?:father|mother|parent)s?\s+of\b/i.test(raw)) {
		return 'parent';
	}
	if (/^(?:great[- ]?)?(?:uncle|aunt)s?\s+of\b/i.test(raw)) {
		return /great/i.test(raw) ? 'great_uncle_aunt' : 'uncle_aunt';
	}

	if (
		aboutPeer ||
		/^(?:great[- ]?)?(?:son|daughter|child|nephew|niece|grandson|granddaughter|grandchild)\s+of\b/i.test(raw)
	) {
		if (/^(?:great[- ]?)?grand(?:son|daughter|child)\s+of\b/i.test(raw)) {
			return /great/i.test(raw) ? 'great_grandparent' : 'grandparent';
		}
		if (/^(?:son|daughter|child)\s+of\b/i.test(raw)) return 'parent';
		if (/^(?:great[- ]?)?(?:nephew|niece)\s+of\b/i.test(raw)) {
			return /great/i.test(raw) ? 'great_uncle_aunt' : 'uncle_aunt';
		}
		if (/^cousins?\s+of\b/i.test(raw)) return 'cousin';
	}

	if (/\bFATHER_OF\b|\bMOTHER_OF\b|\bPARENT_OF\b/i.test(raw)) return 'child';
	if (/\bSON_OF\b|\bDAUGHTER_OF\b|\bCHILD_OF\b/i.test(raw)) return 'parent';
	if (/\bGRANDFATHER_OF\b|\bGRANDMOTHER_OF\b/i.test(raw)) return 'grandchild';
	if (/\bGRANDSON_OF\b|\bGRANDDAUGHTER_OF\b/i.test(raw)) return 'grandparent';
	if (/\bBROTHER_OF\b|\bSISTER_OF\b|\bSIBLING\b/i.test(raw)) return 'sibling';
	if (/\bSPOUSE\b/i.test(raw)) return 'spouse';

	if (/great[- ]?grand(?:father|mother|parent)/i.test(r)) return 'great_grandparent';
	if (/\bgrandparents?\b|\bgrandfather\b|\bgrandmother\b|\bgrandpa\b|\bgrandma\b/.test(r)) return 'grandparent';
	if (/\bparents?\b|\bfather\b|\bmother\b|\bdad\b|\bmom\b|\badoptive\s+(?:father|mother|parent)\b/.test(r)) {
		return 'parent';
	}
	if (/\bgrandchildren\b|\bgrandson\b|\bgranddaughter\b/.test(r)) return 'grandchild';
	if (/\b(sons?|daughters?|children|child)\b/.test(r)) return 'child';
	if (/\bsiblings?\b|\bbrothers?\b|\bsisters?\b/.test(r)) return 'sibling';
	if (/\bgreat[- ]?uncles?\b|\bgreat[- ]?aunts?\b/.test(r)) return 'great_uncle_aunt';
	if (/\buncles?\b|\baunts?\b/.test(r)) return 'uncle_aunt';
	if (/\bnephews?\b|\bnieces?\b/.test(r)) return 'nephew_niece';
	if (/\bcousins?\b/.test(r)) return 'cousin';
	if (
		/\bin[- ]laws?\b|\bfather[- ]in[- ]law\b|\bmother[- ]in[- ]law\b|\bson[- ]in[- ]law\b|\bdaughter[- ]in[- ]law\b/.test(
			r,
		)
	) {
		return 'in_law';
	}
	return 'other';
}

export function parseFamilyGeneration(role: string | null | undefined): {
	generation: number | null;
	branch: string | null;
} {
	const m = String(role || '').match(FAMILY_ROLE_GEN_RE);
	if (!m) return { generation: null, branch: null };
	return { generation: Number(m[1]), branch: String(m[2] || '').trim() || null };
}

export function edgeLayer(relationType: string): TreeStudioLayer | null {
	const r = String(relationType || '').toLowerCase();
	if (r === 'family_or_associate') return 'family';
	if (r === 'business_tie') return 'business';
	if (r === 'employed_by') return 'employment';
	if (r === 'affiliated_with') return 'affiliated';
	return null;
}

export function filterEdgesByLayers(edges: TreeStudioEdge[], layers: TreeStudioLayers): TreeStudioEdge[] {
	return edges.filter((e) => {
		const layer = edgeLayer(e.relationType);
		if (!layer) return false;
		if (layer === 'family') return layers.family;
		if (layer === 'business') return layers.business;
		if (layer === 'employment') return layers.employment;
		if (layer === 'affiliated') return layers.affiliated;
		return false;
	});
}

export function countEdgesByLayer(edges: TreeStudioEdge[]): {
	family: number;
	business: number;
	employment: number;
	affiliated: number;
} {
	const out = { family: 0, business: 0, employment: 0, affiliated: 0 };
	for (const e of edges) {
		const layer = edgeLayer(e.relationType);
		if (layer) out[layer] += 1;
	}
	return out;
}

function isSpouseEdge(e: TreeStudioEdge, nodesById: Map<string, TreeStudioNode>): boolean {
	if (String(e.relationType) !== 'family_or_associate') return false;
	const toName = nodesById.get(e.toId)?.name;
	const fromName = nodesById.get(e.fromId)?.name;
	const k1 = classifyFamilyKinship(e.roleLabel, toName);
	const k2 = classifyFamilyKinship(e.roleLabel, fromName);
	return k1 === 'spouse' || k2 === 'spouse' || /\bSPOUSE\b/i.test(String(e.roleLabel || ''));
}

/** True when from→to means from is parent of to (bloodline descent). Prefer explicit role tokens only. */
function isParentToChildEdge(
	e: TreeStudioEdge,
	_nodesById: Map<string, TreeStudioNode>,
): { parentId: string; childId: string } | null {
	if (String(e.relationType) !== 'family_or_associate') return null;
	const role = String(e.roleLabel || '');

	// Explicit enum-style roleLabels (canonical import pattern).
	if (/\b(?:FATHER_OF|MOTHER_OF|PARENT_OF|STEPFATHER_OF|STEPMOTHER_OF|GRANDFATHER_OF|GRANDMOTHER_OF)\b/i.test(role)) {
		return { parentId: e.fromId, childId: e.toId };
	}
	if (/\b(?:SON_OF|DAUGHTER_OF|CHILD_OF|STEPSON_OF|STEPDAUGHTER_OF|GRANDSON_OF|GRANDDAUGHTER_OF)\b/i.test(role)) {
		return { parentId: e.toId, childId: e.fromId };
	}

	// Prose "Father of X" / "Mother of X" on from→to (peer is child).
	if (/^(?:adoptive\s+|step\s+)?(?:birth\s+)?(?:father|mother|parent)s?\s+of\b/i.test(role)) {
		return { parentId: e.fromId, childId: e.toId };
	}
	if (/^(?:adoptive\s+|step\s+)?(?:maternal\s+|paternal\s+)?grand(?:father|mother|parent)s?\s+of\b/i.test(role)) {
		return { parentId: e.fromId, childId: e.toId };
	}
	// Prose "Son of X" on from→to (peer is parent).
	if (/^(?:adoptive\s+|step\s+)?(?:son|daughter|child)\s+of\b/i.test(role)) {
		return { parentId: e.toId, childId: e.fromId };
	}
	if (/^(?:great[- ]?)?grand(?:son|daughter|child)\s+of\b/i.test(role)) {
		return { parentId: e.toId, childId: e.fromId };
	}

	// Bare "Son" / "Daughter" / "Child" (outbound from parent in some imports).
	if (/^(?:son|daughter|child|sons|daughters|children)$/i.test(role.trim())) {
		return { parentId: e.fromId, childId: e.toId };
	}
	if (/^(?:father|mother|parent)$/i.test(role.trim())) {
		return { parentId: e.toId, childId: e.fromId };
	}

	return null;
}

export function buildDescendantTreeModel(
	rootId: string,
	nodes: TreeStudioNode[],
	edges: TreeStudioEdge[],
): DescendantTreeModel {
	const nodesById = new Map(nodes.map((n) => [n.id, n]));
	const rootNode = nodesById.get(rootId);
	if (!rootNode) {
		return {
			root: { id: rootId, name: rootId, slug: '', profileType: 'person', children: [] },
			spouseEdges: [],
			orphanIds: nodes.map((n) => n.id),
			legend: defaultLegend(),
		};
	}

	const familyEdges = edges.filter((e) => e.relationType === 'family_or_associate');
	const spouseEdges: DescendantTreeModel['spouseEdges'] = [];
	const childrenOf = new Map<string, Set<string>>();
	const placed = new Set<string>([rootId]);

	for (const e of familyEdges) {
		if (isSpouseEdge(e, nodesById)) {
			spouseEdges.push({ a: e.fromId, b: e.toId, roleLabel: e.roleLabel });
			continue;
		}
		const pc = isParentToChildEdge(e, nodesById);
		if (!pc) continue;
		if (!childrenOf.has(pc.parentId)) childrenOf.set(pc.parentId, new Set());
		childrenOf.get(pc.parentId)!.add(pc.childId);
	}

	// Dynasty hub: members with Gen·Branch labels hang under root as generation groups.
	const genMembers: Array<{ id: string; generation: number; branch: string | null; name: string }> = [];
	for (const e of familyEdges) {
		if (e.fromId !== rootId && e.toId !== rootId) continue;
		const peerId = e.fromId === rootId ? e.toId : e.fromId;
		const { generation, branch } = parseFamilyGeneration(e.roleLabel);
		if (generation != null) {
			genMembers.push({
				id: peerId,
				generation,
				branch,
				name: nodesById.get(peerId)?.name || peerId,
			});
		}
	}

	const visiting = new Set<string>();
	const buildNode = (id: string, depth: number): DescendantTreeNode => {
		const n = nodesById.get(id);
		if (!n) {
			return { id, name: id, slug: '', profileType: 'person', children: [] };
		}
		placed.add(id);
		visiting.add(id);
		const childIds = [...(childrenOf.get(id) || [])].filter(
			(c) => c !== id && nodesById.has(c) && !visiting.has(c),
		);
		const spouseEdge = spouseEdges.find((s) => s.a === id || s.b === id);
		let spouse: DescendantTreeNode['spouse'] = null;
		if (spouseEdge && depth <= 6) {
			const sid = spouseEdge.a === id ? spouseEdge.b : spouseEdge.a;
			const sn = nodesById.get(sid);
			if (sn) {
				spouse = { id: sn.id, name: sn.name, slug: sn.slug };
				placed.add(sid);
			}
		}
		const children = childIds.map((c) => buildNode(c, depth + 1));
		visiting.delete(id);
		return {
			id: n.id,
			name: n.name,
			slug: n.slug,
			profileType: n.profileType,
			spouse,
			children,
		};
	};

	// Prefer bloodline tree from root; if none, use dynasty generation buckets.
	const hasBlood = (childrenOf.get(rootId)?.size || 0) > 0;
	let root: DescendantTreeNode;

	if (hasBlood) {
		root = buildNode(rootId, 0);
	} else if (genMembers.length > 0) {
		const byGen = new Map<number, typeof genMembers>();
		for (const m of genMembers) {
			if (!byGen.has(m.generation)) byGen.set(m.generation, []);
			byGen.get(m.generation)!.push(m);
			placed.add(m.id);
		}
		const gens = [...byGen.keys()].sort((a, b) => a - b);
		root = {
			id: rootNode.id,
			name: rootNode.name,
			slug: rootNode.slug,
			profileType: rootNode.profileType,
			children: gens.map((g) => {
				const members = byGen.get(g)!;
				return {
					id: `gen:${g}`,
					name: `${g}${ordinal(g)} Generation`,
					slug: '',
					profileType: 'structure',
					generation: g,
					children: members.map((m) => {
						const n = nodesById.get(m.id)!;
						const spouseEdge = spouseEdges.find((s) => s.a === m.id || s.b === m.id);
						let spouse: DescendantTreeNode['spouse'] = null;
						if (spouseEdge) {
							const sid = spouseEdge.a === m.id ? spouseEdge.b : spouseEdge.a;
							const sn = nodesById.get(sid);
							if (sn) {
								spouse = { id: sn.id, name: sn.name, slug: sn.slug };
								placed.add(sid);
							}
						}
						// Dynasty hub layout: keep generations flat (no nested bloodline under hub members).
						return {
							id: n.id,
							name: n.name,
							slug: n.slug,
							profileType: n.profileType,
							generation: m.generation,
							branch: m.branch,
							spouse,
							children: [],
						};
					}),
				};
			}),
		};
	} else {
		root = {
			id: rootNode.id,
			name: rootNode.name,
			slug: rootNode.slug,
			profileType: rootNode.profileType,
			children: nodes
				.filter((n) => n.id !== rootId)
				.slice(0, 40)
				.map((n) => {
					placed.add(n.id);
					return {
						id: n.id,
						name: n.name,
						slug: n.slug,
						profileType: n.profileType,
						children: [],
					};
				}),
		};
	}

	const orphanIds = nodes.map((n) => n.id).filter((id) => !placed.has(id));
	return { root, spouseEdges, orphanIds, legend: defaultLegend() };
}

function ordinal(n: number): string {
	const v = n % 100;
	if (v >= 11 && v <= 13) return 'th';
	switch (n % 10) {
		case 1:
			return 'st';
		case 2:
			return 'nd';
		case 3:
			return 'rd';
		default:
			return 'th';
	}
}

function defaultLegend(): string[] {
	return [
		'══ : Marriage / Partnership',
		'│ / ▼ : Direct bloodline descent',
		'┌─┴─┐ : Sibling branch',
	];
}

/** Flatten descendant model into ECharts tree series data. */
export function descendantModelToEchartsTree(model: DescendantTreeModel): Record<string, unknown> {
	const mapNode = (n: DescendantTreeNode): Record<string, unknown> => {
		const kids = [...(n.children || [])];
		if (n.spouse) {
			kids.unshift({
				id: `spouse:${n.spouse.id}`,
				name: `══ ${n.spouse.name}`,
				slug: n.spouse.slug,
				profileType: 'person',
				children: [],
			});
		}
		return {
			name: n.branch ? `${n.name} (${n.branch})` : n.name,
			value: n.id,
			profileId: n.id.startsWith('gen:') || n.id.startsWith('spouse:') ? null : n.id,
			children: kids.map(mapNode),
		};
	};
	return {
		tooltip: { trigger: 'item', triggerOn: 'mousemove' },
		series: [
			{
				type: 'tree',
				orient: 'TB',
				expandAndCollapse: true,
				initialTreeDepth: 3,
				symbol: 'emptyCircle',
				symbolSize: 10,
				edgeShape: 'polyline',
				edgeForkPosition: '63%',
				roam: true,
				label: {
					position: 'top',
					rotate: 0,
					verticalAlign: 'middle',
					align: 'center',
					fontSize: 11,
					color: '#e5e5e5',
				},
				leaves: {
					label: { position: 'bottom', align: 'center' },
				},
				lineStyle: { color: '#a3a3a3', width: 1.5, curveness: 0 },
				data: [mapNode(model.root)],
			},
		],
	};
}

export function buildNetworkOption(
	nodes: TreeStudioNode[],
	edges: TreeStudioEdge[],
	layers: TreeStudioLayers,
	rootId?: string | null,
): Record<string, unknown> {
	const filtered = filterEdgesByLayers(edges, layers);
	const cats = ['person', 'firm', 'nonprofit', 'structure', 'other'];
	const categoryIndex = (t: string) => {
		const i = cats.indexOf(t);
		return i >= 0 ? i : cats.length - 1;
	};
	const graphNodes = nodes.map((n) => ({
		id: n.id,
		name: n.name,
		category: categoryIndex(n.profileType),
		symbolSize: n.id === rootId ? 28 : 16,
		label: { show: true, color: '#e5e5e5', fontSize: 11 },
		itemStyle: {
			color:
				n.id === rootId ? '#38bdf8'
				: n.profileType === 'person' ? '#a78bfa'
				: n.profileType === 'firm' ? '#34d399'
				: n.profileType === 'nonprofit' ? '#fbbf24'
				: '#94a3b8',
		},
	}));
	const graphLinks = filtered.map((e) => {
		const layer = edgeLayer(e.relationType);
		const isSpouse =
			layer === 'family' && /\bspouse\b|\bwife\b|\bhusband\b/i.test(String(e.roleLabel || ''));
		return {
			source: e.fromId,
			target: e.toId,
			label: {
				show: Boolean(e.roleLabel),
				formatter: String(e.roleLabel || e.relationType).slice(0, 28),
				fontSize: 9,
				color: '#a3a3a3',
			},
			lineStyle: {
				color:
					layer === 'family' ? (isSpouse ? '#f472b6' : '#fb923c')
					: layer === 'business' ? '#38bdf8'
					: layer === 'employment' ? '#4ade80'
					: '#737373',
				width: isSpouse ? 3 : 1.5,
				type: isSpouse ? 'solid' : layer === 'family' ? 'solid' : 'dashed',
				curveness: 0.08,
			},
		};
	});
	return {
		tooltip: {},
		legend: [{ data: cats, textStyle: { color: '#a3a3a3' } }],
		series: [
			{
				type: 'graph',
				layout: 'force',
				roam: true,
				draggable: true,
				categories: cats.map((c) => ({ name: c })),
				force: { repulsion: 180, edgeLength: [60, 140] },
				data: graphNodes,
				links: graphLinks,
				emphasis: { focus: 'adjacency' },
			},
		],
	};
}

export function toMermaid(model: DescendantTreeModel): string {
	const lines = ['flowchart TB', '%% Descendant & Collateral Tree', '%% Legend: ══ marriage · │ bloodline · sibling fork'];
	const walk = (n: DescendantTreeNode, parentKey: string | null) => {
		const key = safeId(n.id);
		lines.push(`  ${key}["${escapeLabel(n.name)}"]`);
		if (n.spouse) {
			const sk = safeId(`sp_${n.spouse.id}`);
			lines.push(`  ${sk}["${escapeLabel(n.spouse.name)}"]`);
			lines.push(`  ${key} === ${sk}`);
		}
		if (parentKey) {
			lines.push(`  ${parentKey} --> ${key}`);
		}
		for (const c of n.children || []) walk(c, key);
	};
	walk(model.root, null);
	return lines.join('\n');
}

export function toAsciiTree(model: DescendantTreeModel): string {
	const lines: string[] = [
		'Descendant & Collateral Tree (Top-Down)',
		'',
		'Legend:',
		...model.legend.map((l) => `• ${l}`),
		'',
	];
	const walk = (n: DescendantTreeNode, prefix: string, isLast: boolean) => {
		const branch = prefix + (isLast ? '└── ' : '├── ');
		const spouseBit = n.spouse ? ` ══ ${n.spouse.name}` : '';
		lines.push(`${branch}${n.name}${spouseBit}`);
		const nextPrefix = prefix + (isLast ? '    ' : '│   ');
		const kids = n.children || [];
		kids.forEach((c, i) => walk(c, nextPrefix, i === kids.length - 1));
	};
	lines.push(model.root.name + (model.root.spouse ? ` ══ ${model.root.spouse.name}` : ''));
	const kids = model.root.children || [];
	if (kids.length) {
		lines.push('│');
		kids.forEach((c, i) => walk(c, '', i === kids.length - 1));
	}
	if (model.orphanIds.length) {
		lines.push('', `Orphans on canvas (no bloodline edge): ${model.orphanIds.length}`);
	}
	return lines.join('\n');
}

export function toEdgeJson(
	nodes: TreeStudioNode[],
	edges: TreeStudioEdge[],
	rootId: string | null,
): string {
	return JSON.stringify(
		{
			rootId,
			nodeCount: nodes.length,
			edgeCount: edges.length,
			nodes,
			edges,
		},
		null,
		2,
	);
}

function safeId(id: string): string {
	return 'n_' + String(id).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 48);
}

function escapeLabel(s: string): string {
	return String(s || '')
		.replace(/"/g, "'")
		.slice(0, 80);
}

export const LINK_ROLE_PRESETS: Array<{ relationType: TreeStudioRelation; roleLabel: string }> = [
	{ relationType: 'family_or_associate', roleLabel: 'SPOUSE' },
	{ relationType: 'family_or_associate', roleLabel: 'FATHER_OF' },
	{ relationType: 'family_or_associate', roleLabel: 'MOTHER_OF' },
	{ relationType: 'family_or_associate', roleLabel: 'SON_OF' },
	{ relationType: 'family_or_associate', roleLabel: 'DAUGHTER_OF' },
	{ relationType: 'family_or_associate', roleLabel: 'BROTHER_OF' },
	{ relationType: 'family_or_associate', roleLabel: 'SISTER_OF' },
	{ relationType: 'family_or_associate', roleLabel: '1st Generation · Main' },
	{ relationType: 'business_tie', roleLabel: 'FOUNDING_MEMBER' },
	{ relationType: 'business_tie', roleLabel: 'BUSINESS_TIE' },
	{ relationType: 'affiliated_with', roleLabel: 'AFFILIATED_WITH' },
	{ relationType: 'employed_by', roleLabel: 'EMPLOYED_BY' },
];
