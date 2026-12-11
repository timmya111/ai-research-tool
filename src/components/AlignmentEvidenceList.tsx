'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { irsEinSetsConflict } from '@/lib/research/profiles/normalize';
import type { AlignmentEvidenceItem, AlignmentKind } from '@/lib/research/profiles/types';

const FINRA_VISUALIZER_DASHBOARD =
	'https://finra-sec-data-visualizer-canvas.vercel.app/dashboard';

function formatSourceCorpusLabel(corpus: string | null | undefined): string {
	const c = String(corpus || '').trim();
	if (!c) return 'source';
	// Local ingest tag — show as FINRA Redis (not a visual/canvas source).
	// Identity comes from local Redis at /home/lenny/Dev/db (finra:* / sec:* / firm-connections:*).
	// Live BrokerCheck/AdviserInfo are for validation only (finra-sec-api-patterns docs).
	// Dashboard: https://finra-sec-data-visualizer-canvas.vercel.app/dashboard?disable_analytics=1
	if (
		c === 'finra-visualizer' ||
		c === 'finra-api' ||
		c === 'finra-redis' ||
		c === 'finra-brokercheck' ||
		c === 'finra-rosters'
	) {
		return 'FINRA Redis';
	}
	if (c.startsWith('knowledge:')) return c.slice('knowledge:'.length) || c;
	return c;
}

/** True for local FINRA ingest tags — display label only, never a peer match chip. */
function isFinraIngestCorpus(corpus: string | null | undefined): boolean {
	const c = String(corpus || '').trim().toLowerCase();
	return (
		c === 'finra-visualizer' ||
		c === 'finra-api' ||
		c === 'finra-redis' ||
		c === 'finra-brokercheck' ||
		c === 'finra-rosters' ||
		c === 'finra api' ||
		c === 'finra redis'
	);
}

/**
 * Normalize corpus labels for provenance display (peek chips, evidence ★).
 * Corpus tags are never an identity / match-weight signal — shared research
 * batches (china-organ-transplant-…, china-party-state-capital-…, FINRA
 * ingest tags, etc.) do not raise merge weight. Empty → "".
 */
function corpusMatchKey(corpus: string | null | undefined): string {
	const raw = String(corpus || '').trim();
	if (!raw) return '';
	if (isFinraIngestCorpus(raw)) return '';
	const label = formatSourceCorpusLabel(raw);
	if (isFinraIngestCorpus(label)) return '';
	return normKey(label);
}

function finraDashboardUrl(crd: string, kind: 'firm' | 'individual' = 'firm'): string {
	const id = String(crd || '').replace(/\D/g, '');
	if (!id) return `${FINRA_VISUALIZER_DASHBOARD}?disable_analytics=1`;
	return `${FINRA_VISUALIZER_DASHBOARD}/${kind}/${id}?disable_analytics=1`;
}

function scrubLabels(text: string | null | undefined): string {
	return String(text || '')
		.replace(/\bepstein\b/gi, 'source')
		.trim();
}

function knowledgeDocId(sourceRef: string | null | undefined): string | null {
	const m = String(sourceRef || '').match(/^knowledge:doc:([0-9a-f-]{36})$/i);
	return m ? m[1] : null;
}

function extractResearchDrivePath(text: string | null | undefined): string | null {
	const s = String(text || '');
	const m =
		s.match(/\*\*Source path:\*\*\s*`([^`]+)`/i) ||
		s.match(/Source path:\s*`([^`]+)`/i) ||
		s.match(/Source path:\s*([^\n]+)/i);
	if (!m) return null;
	const p = m[1].trim().replace(/^`|`$/g, '');
	if (!p || p.includes('..') || pathLooksAbsolute(p)) return null;
	return p;
}

function pathLooksAbsolute(p: string): boolean {
	return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p);
}

function evidenceKey(ev: AlignmentEvidenceItem, idx: number): string {
	return ev.sourceRef || ev.url || `${ev.corpus}:${ev.label}:${idx}`;
}

function mergeInsightForKind(
	kind: AlignmentKind | string | null | undefined,
	ev: AlignmentEvidenceItem,
	ctx: {
		leftName?: string | null;
		rightName?: string | null;
		hasRight: boolean;
	},
): { title: string; bullets: string[] } {
	const corpus = formatSourceCorpusLabel(ev.corpus);
	const left = scrubLabels(ctx.leftName) || 'left profile';
	const right = scrubLabels(ctx.rightName) || 'right profile';
	const k = String(kind || '');

	if (k === 'cross_source_mention') {
		return {
			title: 'Merge insight — cross-source presence',
			bullets: [
				`This card is one profile (${left}) seen in corpus “${corpus}”.`,
				'Cross-source mention is not a two-profile merge. Accept means the corpora describe the same entity on this card; Dismiss means a common-name collision across unrelated sources.',
				'Open the profile and check Sources & Identifiers, aliases, CRD/CIK, and employment before Accept.',
				`Chip label: ${scrubLabels(ev.label) || 'corpus presence'}.`,
			],
		};
	}
	if (k === 'same_entity_alias' || k === 'shared_identifier') {
		const label = scrubLabels(ev.label) || 'overlap signal';
		const isFinraCrd =
			k === 'shared_identifier' && /finra_crd/i.test(`${label} ${ev.corpus || ''}`);
		return {
			title:
				k === 'shared_identifier'
					? 'Merge insight — shared identifier'
					: 'Merge insight — alias / name overlap',
			bullets: [
				ctx.hasRight
					? `Candidate merge: ${left} ↔ ${right}.`
					: `Alias/id signal on ${left}.`,
				`Evidence corpus “${corpus}”: ${label}.`,
				isFinraCrd
					? 'Matching finra_crd is mergeable only when both sides are the same CRD kind: Firm CRD↔Firm CRD (keep firm: profile) or Individual CRD↔Individual CRD (people). Firm and individual CRDs share a numeric namespace — never merge person↔org on the same number. Confirm via visualizer dashboard/merged/firm vs merged/individual.'
					: 'Before Merge: compare CRD/CIK/tickers, birth/start dates, locations, and employment. Name-only alias hits are often false positives.',
				isFinraCrd
					? 'Same-kind matching Firm CRD → Merge into firm:. Same Individual CRD → Merge people. Otherwise Dismiss.'
					: 'Use Merge only when you are sure they are the same entity; otherwise Dismiss.',
			],
		};
	}
	if (k === 'shared_affiliation') {
		return {
			title: 'Merge insight — shared affiliation',
			bullets: [
				ctx.hasRight
					? `${left} and ${right} share an organization hub (corpus “${corpus}”).`
					: `Shared-affiliation signal in “${corpus}”.`,
				'Usually not a person↔person merge. Accept if the co-affiliation is real and useful; Dismiss alumni/faculty noise or unrelated coworkers.',
				`Chip: ${scrubLabels(ev.label) || 'shared hub'}.`,
			],
		};
	}
	if (k === 'building_colocation' || k === 'block_colocation' || k === 'city_colocation') {
		return {
			title: 'Merge insight — co-location',
			bullets: [
				ctx.hasRight
					? `${left} and ${right} share a ${k.replace(/_/g, ' ')} signal in “${corpus}”.`
					: `Co-location signal in “${corpus}”.`,
				'closer_look requires matching same-kind firmCRD or personCRD. FINRA Redis is an ingest tag only — not a match chip. Exact same building address + matching strong CRD can auto-accept; otherwise observation.',
				'Large buildings and city blocks create many false positives (multi-tenant HQ ≠ same registrant).',
				ev.geoKey ? `Geo key: ${ev.geoKey}.` : `Chip: ${scrubLabels(ev.label) || 'location overlap'}.`,
			],
		};
	}
	if (k === 'possible_match_name_only') {
		return {
			title: 'Merge insight — name-only match (needs validation)',
			bullets: [
				ctx.hasRight
					? `Name-only candidate: ${left} ↔ ${right}. Not auto-merged.`
					: `Name-only signal on ${left}.`,
				`Corpus “${corpus}”: ${scrubLabels(ev.label) || 'name match'}.`,
				'Require a second identifier (CRD, employer, DOB, middle name) before Accept/Merge. Prefer Dismiss when names are common.',
			],
		};
	}
	if (k === 'knowledge_store_match' || k === 'county_filing_match') {
		return {
			title: 'Merge insight — document / filing match',
			bullets: [
				`Source corpus “${corpus}”: ${scrubLabels(ev.label) || 'document match'}.`,
				'Expand for OCR/snippet when available. Confirm the document refers to this profile before Accept.',
			],
		};
	}
	return {
		title: 'Merge insight',
		bullets: [
			`Corpus “${corpus}”: ${scrubLabels(ev.label) || 'evidence chip'}.`,
			ctx.hasRight
				? `Related profiles: ${left} ↔ ${right}. Use Accept/Dismiss (and Merge when shown) after checking identifiers and dates.`
				: `Profile: ${left}. Use Accept if this source corroborates the card; Dismiss false positives.`,
		],
	};
}

type LoadedDoc = {
	id: string;
	title: string;
	rawText: string;
	url: string | null;
	sourcePath: string | null;
};

type LandDeedsPeek = {
	/** County heading lines like "Hughes County (6)" */
	counties: string[];
	/** First dated bullets for compare (Cargill-style content, no URLs) */
	bullets: string[];
	total: number;
};

type ProfilePeek = {
	id: string;
	name: string;
	slug: string;
	aliases: string[];
	identifiers: Array<{ scheme: string; value: string }>;
	locations: string[];
	corpora: string[];
	landDeeds: LandDeedsPeek | null;
};

/** Pull ## Land Deeds county heads + dated bullets from overview summary (Cargill style). */
function extractLandDeedsFromSummary(summary: string | null | undefined): LandDeedsPeek | null {
	const text = String(summary || '');
	const m = text.match(/##\s+Land Deeds\b([\s\S]*?)(?=\n##\s+|$)/i);
	if (!m) return null;
	const body = m[1] || '';
	const counties: string[] = [];
	for (const line of body.split('\n')) {
		const h = line.match(/^###\s+(.+?)\s*$/);
		if (h) counties.push(h[1].trim());
	}
	const bullets: string[] = [];
	for (const line of body.split('\n')) {
		const b = line.match(/^-\s+\*\*(\d{4}-\d{2}-\d{2}|undated|[^*]+)\*\*\s+[—\-]\s+(.+)$/);
		if (b) bullets.push(`${b[1]} — ${b[2].trim()}`);
	}
	if (counties.length === 0 && bullets.length === 0) return null;
	return { counties, bullets: bullets.slice(0, 8), total: bullets.length };
}

type MatchSets = {
	idKeys: Set<string>;
	aliasKeys: Set<string>;
	locationKeys: Set<string>;
	corpusKeys: Set<string>;
	nameMatch: boolean;
	/** Both sides have an IRS EIN and the values differ. Shared IDs are not a stronger indicator. */
	einConflict: boolean;
	/** Weighted score for quick triage (identifiers count most). */
	score: number;
	breakdown: Array<{ label: string; count: number; weight: number; className: string }>;
};

function normKey(s: string): string {
	return String(s || '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.replace(/\s+/g, ' ');
}

function idKey(scheme: string, value: string): string {
	return `${normKey(scheme)}=${normKey(value)}`;
}

function locationOverlapKeys(a: string, b: string): boolean {
	const na = normKey(a);
	const nb = normKey(b);
	if (!na || !nb) return false;
	if (na === nb) return true;
	if (na.length >= 6 && nb.includes(na)) return true;
	if (nb.length >= 6 && na.includes(nb)) return true;
	const ta = new Set(na.split(' ').filter((t) => t.length > 2));
	const tb = nb.split(' ').filter((t) => t.length > 2);
	let shared = 0;
	for (const t of tb) if (ta.has(t)) shared += 1;
	return shared >= 2;
}

function computeMatchSets(left?: ProfilePeek | null, right?: ProfilePeek | null): MatchSets | null {
	if (!left || !right) return null;
	const einConflict = irsEinSetsConflict(
		left.identifiers.filter((i) => i.scheme === 'irs_ein').map((i) => i.value),
		right.identifiers.filter((i) => i.scheme === 'irs_ein').map((i) => i.value),
	);
	const idKeys = new Set<string>();
	const leftIds = new Map(left.identifiers.map((i) => [idKey(i.scheme, i.value), i]));
	for (const i of right.identifiers) {
		const k = idKey(i.scheme, i.value);
		// A shared Wikidata (or other) id does not count when the IRS EINs differ.
		if (einConflict) continue;
		if (leftIds.has(k)) idKeys.add(k);
	}

	const aliasKeys = new Set<string>();
	const leftAliases = new Set(left.aliases.map(normKey).filter(Boolean));
	const leftName = normKey(left.name);
	if (leftName) leftAliases.add(leftName);
	for (const a of right.aliases) {
		const k = normKey(a);
		if (k && leftAliases.has(k)) aliasKeys.add(k);
	}
	const rightName = normKey(right.name);
	if (rightName && leftAliases.has(rightName)) aliasKeys.add(rightName);
	const nameMatch = Boolean(leftName && rightName && leftName === rightName);

	const locationKeys = new Set<string>();
	for (const la of left.locations) {
		for (const lb of right.locations) {
			if (locationOverlapKeys(la, lb)) {
				locationKeys.add(normKey(la));
				locationKeys.add(normKey(lb));
			}
		}
	}

	// Shared corpus tags are provenance only — never an identity match key.
	const corpusKeys = new Set<string>();
	const leftCorp = new Set(left.corpora.map(corpusMatchKey).filter(Boolean));
	for (const c of right.corpora) {
		const k = corpusMatchKey(c);
		if (k && leftCorp.has(k)) corpusKeys.add(k);
	}

	const breakdown = [
		{
			label: 'IDs',
			count: idKeys.size,
			weight: idKeys.size * 3,
			className: 'align-weight__badge align-weight__badge--emerald',
		},
		{
			label: 'Name',
			count: nameMatch ? 1 : 0,
			weight: nameMatch ? 3 : 0,
			className: 'align-weight__badge align-weight__badge--sky',
		},
		{
			label: 'Aliases',
			count: aliasKeys.size,
			weight: aliasKeys.size * 2,
			className: 'align-weight__badge align-weight__badge--violet',
		},
		{
			label: 'Locations',
			count: Math.ceil(locationKeys.size / 2) || (locationKeys.size ? 1 : 0),
			weight: (Math.ceil(locationKeys.size / 2) || (locationKeys.size ? 1 : 0)) * 1,
			className: 'align-weight__badge align-weight__badge--amber',
		},
		{
			label: 'Corpora',
			count: corpusKeys.size,
			// Provenance overlap only — does not raise match weight.
			weight: 0,
			className: 'align-weight__badge align-weight__badge--teal',
		},
	];
	const score = breakdown.reduce((s, b) => s + b.weight, 0);
	return { idKeys, aliasKeys, locationKeys, corpusKeys, nameMatch, einConflict, score, breakdown };
}

const CHIP_MATCH = 'align-chip align-chip--match';
const CHIP_CONFLICT = 'align-chip align-chip--conflict';
const CHIP_DIM = 'align-chip align-chip--dim';
const CHIP_EVIDENCE_HIT = 'align-chip align-chip--hit';

type Props = {
	evidence: AlignmentEvidenceItem[];
	/** Max chips to show before "show all" */
	initialLimit?: number;
	compact?: boolean;
	/** Alignment context for merge-decision copy when chips lack OCR/snippets */
	alignmentKind?: AlignmentKind | string | null;
	rationale?: string | null;
	leftProfileId?: string | null;
	rightProfileId?: string | null;
	leftName?: string | null;
	rightName?: string | null;
	onOpenProfile?: (idOrSlug: string) => void;
	/** When true, reveal every source chip and open all toggles (page-level Open all). */
	expandAll?: boolean;
};

export default function AlignmentEvidenceList({
	evidence,
	initialLimit = 8,
	compact = false,
	alignmentKind = null,
	rationale = null,
	leftProfileId = null,
	rightProfileId = null,
	leftName = null,
	rightName = null,
	onOpenProfile,
	expandAll = false,
}: Props) {
	const items = useMemo(() => {
		const seen = new Set<string>();
		const out: AlignmentEvidenceItem[] = [];
		for (const ev of evidence || []) {
			const k = ev.sourceRef || `${ev.corpus}|${ev.label}|${ev.snippet || ''}`;
			if (seen.has(k)) continue;
			seen.add(k);
			out.push(ev);
		}
		return out;
	}, [evidence]);

	const [showAll, setShowAll] = useState(false);
	/** Multiple chips stay open together so left/right (or multi-corpus) evidence can be compared. */
	const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set());
	const [loadingKey, setLoadingKey] = useState<string | null>(null);
	const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});
	const [docsByKey, setDocsByKey] = useState<Record<string, LoadedDoc>>({});
	const [peekById, setPeekById] = useState<Record<string, ProfilePeek>>({});
	const [peekLoading, setPeekLoading] = useState(false);

	const visible = showAll || expandAll ? items : items.slice(0, initialLimit);
	const allVisibleKeys = useMemo(
		() => visible.map((ev, idx) => evidenceKey(ev, idx)),
		[visible],
	);
	const allItemKeys = useMemo(
		() => items.map((ev, idx) => evidenceKey(ev, idx)),
		[items],
	);
	const prevExpandAllRef = useRef(expandAll);

	const loadDoc = useCallback(async (key: string, docId: string) => {
		if (docsByKey[key]) return;
		setLoadingKey(key);
		setErrorByKey((prev) => {
			const next = { ...prev };
			delete next[key];
			return next;
		});
		try {
			const res = await fetch(`/api/knowledge/${encodeURIComponent(docId)}`, { cache: 'no-store' });
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `load failed (${res.status})`);
			const rawText = String(data.document?.rawText || '');
			const sourcePath =
				extractResearchDrivePath(rawText) ||
				(typeof data.document?.metadata?.sourcePath === 'string'
					? String(data.document.metadata.sourcePath)
					: null);
			setDocsByKey((prev) => ({
				...prev,
				[key]: {
					id: docId,
					title: String(data.document?.title || docId),
					rawText,
					url: data.document?.url != null ? String(data.document.url) : null,
					sourcePath,
				},
			}));
		} catch (e: unknown) {
			setErrorByKey((prev) => ({
				...prev,
				[key]: e instanceof Error ? e.message : String(e),
			}));
		} finally {
			setLoadingKey(null);
		}
	}, [docsByKey]);

	const loadProfilePeek = useCallback(
		async (id: string) => {
			if (!id || peekById[id]) return;
			setPeekLoading(true);
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(id)}`, { cache: 'no-store' });
				const data = await res.json();
				if (!res.ok || !data?.ok || !data.profile) return;
				const meta = (data.profile.metadata || {}) as Record<string, unknown>;
				const corpora = Array.isArray(meta.corpora) ? meta.corpora.map(String) : [];
				const aliases = Array.isArray(data.aliases)
					? data.aliases
							.map((a: { alias?: string }) => String(a.alias || '').trim())
							.filter(Boolean)
							.slice(0, 8)
					: [];
				const identifiers = Array.isArray(data.identifiers)
					? data.identifiers
							.map((i: { scheme?: string; value?: string }) => ({
								scheme: String(i.scheme || ''),
								value: String(i.value || ''),
							}))
							.filter(
								(i: { scheme: string; value: string }) =>
									i.scheme &&
									i.value &&
									// Property filings → Land Deeds section (Cargill style), never ID chips/URLs.
									i.scheme.toLowerCase() !== 'okcr_instrument',
							)
							.slice(0, 8)
					: [];
				const locations = Array.isArray(data.locations)
					? data.locations
							.map((l: { raw?: string }) => String(l.raw || '').trim())
							.filter(Boolean)
							.slice(0, 4)
					: [];
				const landDeeds = extractLandDeedsFromSummary(
					typeof data.profile.summary === 'string' ? data.profile.summary : '',
				);
				setPeekById((prev) => ({
					...prev,
					[id]: {
						id: String(data.profile.id),
						name: String(data.profile.name || ''),
						slug: String(data.profile.slug || ''),
						aliases,
						identifiers,
						locations,
						corpora,
						landDeeds,
					},
				}));
			} catch {
				/* non-fatal */
			} finally {
				setPeekLoading(false);
			}
		},
		[peekById],
	);

	const ensurePeeksAndDocs = useCallback(
		(keys: string[]) => {
			if (leftProfileId) void loadProfilePeek(leftProfileId);
			if (rightProfileId) void loadProfilePeek(rightProfileId);
			for (const key of keys) {
				const idx = allVisibleKeys.indexOf(key);
				const ev = idx >= 0 ? visible[idx] : null;
				if (!ev) continue;
				const docId = knowledgeDocId(ev.sourceRef);
				if (docId) void loadDoc(key, docId);
			}
		},
		[
			allVisibleKeys,
			leftProfileId,
			loadDoc,
			loadProfilePeek,
			rightProfileId,
			visible,
		],
	);

	// Page-level Open all / Close all: expand every chip (and reveal beyond initialLimit).
	useEffect(() => {
		const wasExpanded = prevExpandAllRef.current;
		prevExpandAllRef.current = expandAll;
		if (expandAll) {
			setShowAll(true);
			setOpenKeys(new Set(allItemKeys));
			if (allItemKeys.length > 0) ensurePeeksAndDocs(allItemKeys);
			return;
		}
		if (wasExpanded && !expandAll) {
			setOpenKeys(new Set());
		}
	}, [expandAll, allItemKeys, ensurePeeksAndDocs]);

	/** One click opens every visible chip for side-by-side compare; click again closes all. */
	const toggle = useCallback(
		(_ev: AlignmentEvidenceItem, _idx: number) => {
			const anyOpen = allVisibleKeys.some((k) => openKeys.has(k));
			if (anyOpen) {
				setOpenKeys(new Set());
				return;
			}
			const next = new Set(allVisibleKeys);
			setOpenKeys(next);
			ensurePeeksAndDocs([...next]);
		},
		[allVisibleKeys, ensurePeeksAndDocs, openKeys],
	);

	if (!items.length) return null;

	const leftPeek = leftProfileId ? peekById[leftProfileId] : undefined;
	const rightPeek = rightProfileId ? peekById[rightProfileId] : undefined;
	const matches = computeMatchSets(leftPeek, rightPeek);
	const evidenceCorpusKeys = new Set(
		items.map((ev) => corpusMatchKey(ev.corpus)).filter(Boolean),
	);
	const anyOpen = allVisibleKeys.some((k) => openKeys.has(k));

	const renderPeek = (
		peek: ProfilePeek | undefined,
		label: string,
		opts?: { evidenceCorpus?: string | null },
	) => {
		if (!peek) return null;
		const evidenceCorpusNorm = corpusMatchKey(opts?.evidenceCorpus || '');
		const nameIsMatch = Boolean(matches?.nameMatch && normKey(peek.name));
		return (
			<div
				className={matches && matches.score > 0 ? 'align-peek align-peek--matched' : 'align-peek'}
			>
				<div className="align-peek__head">
					<span className="align-peek__side">{label}</span>
					{onOpenProfile ? (
						<button
							type="button"
							onClick={() => onOpenProfile(peek.slug || peek.id)}
							className={
								nameIsMatch
									? 'align-peek__name-btn align-peek__name-btn--match'
									: 'align-peek__name-btn'
							}
							title={nameIsMatch ? 'Exact name match with peer' : undefined}
						>
							{peek.name || peek.slug}
						</button>
					) : (
						<strong
							className={
								nameIsMatch
									? 'align-peek__name-text align-peek__name-text--match'
									: 'align-peek__name-text'
							}
						>
							{peek.name || peek.slug}
						</strong>
					)}
					{nameIsMatch ? (
						<span className="align-peek__name-badge">
							name match
						</span>
					) : null}
				</div>
				{peek.identifiers.length > 0 ? (
					<div className="align-peek__row">
						<span className="align-peek__row-label">IDs:</span>
						{(() => {
							const seen = new Set<string>();
							const unique: typeof peek.identifiers = [];
							for (const i of peek.identifiers) {
								const k = idKey(i.scheme, i.value);
								if (!k || seen.has(k)) continue;
								seen.add(k);
								unique.push(i);
							}
							const einConflict = Boolean(matches?.einConflict);
							return unique.map((i, idx) => {
								const k = idKey(i.scheme, i.value);
								const einClash = einConflict && i.scheme === 'irs_ein';
								const hit = !einClash && Boolean(matches?.idKeys.has(k));
								const isFinraCrd = i.scheme === 'finra_crd';
								const kind =
									peek.slug?.startsWith('person:') || peek.slug?.startsWith('individual:')
										? 'individual'
										: 'firm';
								const chipClass = einClash ? CHIP_CONFLICT : hit ? CHIP_MATCH : CHIP_DIM;
								if (isFinraCrd) {
									return (
										<a
											key={`id-${k}-${idx}`}
											href={finraDashboardUrl(i.value, kind)}
											target="_blank"
											rel="noreferrer"
											className={`${chipClass} align-chip--link`}
											title={
												hit
													? 'Matching FINRA CRD — open visualizer dashboard'
													: 'Open FINRA visualizer dashboard (Redis-backed)'
											}
										>
											{i.scheme}={i.value}
											{hit ? ' ✓' : ''} ↗
										</a>
									);
								}
								return (
									<span
										key={`id-${k}-${idx}`}
										className={chipClass}
										title={
											einClash
												? 'IRS EINs do not match — not a stronger indicator'
												: hit
													? 'Matching identifier on both profiles (high weight)'
													: undefined
										}
									>
										{i.scheme}={i.value}
										{einClash ? ' ≠' : hit ? ' ✓' : ''}
									</span>
								);
							});
						})()}
					</div>
				) : (
					<div className="align-peek__empty">No public identifiers on file</div>
				)}
				{peek.aliases.length > 0 ? (
					<div className="align-peek__row">
						<span className="align-peek__row-label">Aliases:</span>
						{(() => {
							const seen = new Set<string>();
							const unique: Array<{ display: string; k: string }> = [];
							for (const a of peek.aliases) {
								const k = normKey(a);
								if (!k || seen.has(k)) continue;
								seen.add(k);
								unique.push({ display: a, k });
							}
							return unique.map(({ display, k }, idx) => {
								const hit = matches?.aliasKeys.has(k);
								return (
									<span
										key={`alias-${k}-${idx}`}
										className={hit ? CHIP_MATCH : CHIP_DIM}
										title={hit ? 'Matching alias on both profiles' : undefined}
									>
										{display}
										{hit ? ' ✓' : ''}
									</span>
								);
							});
						})()}
					</div>
				) : null}
				{peek.locations.length > 0 ? (
					<div className="align-peek__row">
						<span className="align-peek__row-label">Locations:</span>
						{(() => {
							const seen = new Set<string>();
							const unique: Array<{ display: string; k: string }> = [];
							for (const loc of peek.locations) {
								const k = normKey(loc);
								if (!k || seen.has(k)) continue;
								seen.add(k);
								unique.push({ display: loc, k });
							}
							return unique.map(({ display, k }, idx) => {
								const hit = matches?.locationKeys.has(k);
								return (
									<span
										key={`loc-${k}-${idx}`}
										className={hit ? CHIP_MATCH : CHIP_DIM}
										title={hit ? 'Overlapping location with peer' : undefined}
									>
										{display}
										{hit ? ' ✓' : ''}
									</span>
								);
							});
						})()}
					</div>
				) : null}
				{peek.landDeeds && peek.landDeeds.total > 0 ? (
					<div className="align-peek__deeds">
						<div className="align-peek__deeds-title">
							Land Deeds ({peek.landDeeds.total}
							{peek.landDeeds.counties.length
								? ` · ${peek.landDeeds.counties.length} count${peek.landDeeds.counties.length === 1 ? 'y' : 'ies'}`
								: ''}
							)
						</div>
						{peek.landDeeds.counties.length > 0 ? (
							<div className="align-peek__deeds-counties">
								{peek.landDeeds.counties.slice(0, 8).map((c) => (
									<span
										key={c}
										className="align-peek__deeds-county"
									>
										{c}
									</span>
								))}
							</div>
						) : null}
						<ul className="align-peek__deeds-list">
							{peek.landDeeds.bullets.slice(0, 5).map((b, i) => (
								<li key={`ld-${i}`} className="align-peek__deeds-item">
									{b}
								</li>
							))}
						</ul>
						{peek.landDeeds.total > 5 ? (
							<div className="align-peek__deeds-more">
								…and {peek.landDeeds.total - 5} more on profile overview
							</div>
						) : null}
					</div>
				) : null}
				{peek.corpora.length > 0 ? (
					<div className="align-peek__row">
						<span className="align-peek__row-label">Corpora:</span>
						{(() => {
							const seen = new Set<string>();
							const unique: string[] = [];
							for (const c of peek.corpora.slice(0, 12)) {
								// Dedupe FINRA ingest variants under one display label; never a match key.
								const k = isFinraIngestCorpus(c)
									? 'finra-api'
									: corpusMatchKey(c) || normKey(c);
								if (!k || seen.has(k)) continue;
								seen.add(k);
								unique.push(c);
							}
							return unique.map((c, idx) => {
								const label = formatSourceCorpusLabel(c);
								const finraTag = isFinraIngestCorpus(c) || label === 'FINRA Redis' || label === 'FINRA API';
								const k = corpusMatchKey(c) || (finraTag ? normKey(label) : '');
								// Shared research-batch tags are provenance only — never a ✓ match chip.
								const evidenceHit = Boolean(
									!finraTag &&
										k &&
										(evidenceCorpusNorm
											? k === evidenceCorpusNorm
											: evidenceCorpusKeys.has(k)),
								);
								const className = evidenceHit ? CHIP_EVIDENCE_HIT : CHIP_DIM;
								return (
									<span
										key={`corpus-${k || label}-${idx}`}
										className={className}
										title={
											finraTag
												? 'FINRA ingest tag only — match on firmCRD/personCRD, not this label'
												: evidenceHit
													? 'Evidence corpus on this profile (provenance, not an identity match)'
													: 'Research corpus tag — provenance only, not a matching ID'
										}
									>
										{label}
										{evidenceHit ? ' ★' : ''}
									</span>
								);
							});
						})()}
						{peek.corpora.length > 12 ? <span className="align-peek__more">…</span> : null}
					</div>
				) : null}
			</div>
		);
	};

	const renderWeightBar = () => {
		if (!matches) {
			// Single-profile: show how many evidence corpora hit the profile peek
			const peek = leftPeek || rightPeek;
			if (!peek || !anyOpen) return null;
			const hitCorpora = peek.corpora.filter((c) =>
				evidenceCorpusKeys.has(corpusMatchKey(c)),
			);
			const idCount = peek.identifiers.length;
			return (
				<div className="align-weight">
					<div className="align-weight__title align-weight__title--solo">
						Weighting assist (this profile)
					</div>
					<div className="align-weight__chips">
						<span className="align-weight__badge align-weight__badge--teal">
							Evidence corpora on profile {hitCorpora.length}/{items.length}
						</span>
						<span className="align-weight__badge align-weight__badge--emerald">
							IDs on file {idCount}
						</span>
						<span className="align-weight__sub">
							★ = chip corpus present on profile · higher ID count strengthens Accept
						</span>
					</div>
				</div>
			);
		}
		if (!anyOpen) return null;
		const tone = matches.einConflict
			? 'align-weight--weak'
			: matches.score >= 6
				? 'align-weight--strong'
				: matches.score >= 3
					? 'align-weight--medium'
					: 'align-weight--weak';
		return (
			<div className={`align-weight ${tone}`}>
				<div className="align-weight__head">
					<span className="align-weight__title">
						Match weight {matches.score}
					</span>
					<span className="align-weight__sub">
						{matches.einConflict
							? 'IRS EINs do not match — shared IDs are not a stronger indicator · IDs×3 · name×3 · aliases×2 · locations×1 · corpora do not score'
							: 'Highlighted ✓ chips = shared IDs/name/aliases/locations · IDs×3 · name×3 · aliases×2 · locations×1 · corpora are provenance only'}
					</span>
				</div>
				<div className="align-weight__chips">
					{matches.breakdown.map((b) => (
						<span
							key={b.label}
							className={b.count > 0 ? b.className : 'align-weight__badge align-weight__badge--idle'}
							title={
								b.label === 'Corpora'
									? 'Shared research-batch tags are provenance only — they do not raise match weight'
									: undefined
							}
						>
							{b.label} {b.count}
							{b.count > 0 && b.weight > 0
								? ` (+${b.weight})`
								: b.label === 'Corpora' && b.count > 0
									? ' (provenance)'
									: ''}
						</span>
					))}
				</div>
			</div>
		);
	};

	return (
		<div className={compact ? 'align-ev align-ev--compact' : 'align-ev'}>
			<div className="align-ev__header">
				<div className="align-ev__heading">
					Source evidence — one click opens all for compare
				</div>
				{visible.length > 1 ? (
					<button
						type="button"
						onClick={() => {
							const anyOpen = allVisibleKeys.some((k) => openKeys.has(k));
							if (anyOpen) {
								setOpenKeys(new Set());
								return;
							}
							const next = new Set(allVisibleKeys);
							setOpenKeys(next);
							ensurePeeksAndDocs([...next]);
						}}
						className="align-ev__link-btn"
					>
						{allVisibleKeys.some((k) => openKeys.has(k))
							? 'Close all'
							: `Open all ${visible.length}`}
					</button>
				) : null}
			</div>
			{anyOpen ? renderWeightBar() : null}
			{anyOpen ? (
				<div className="align-ev__peeks-wrap">
					{peekLoading && !leftPeek ? (
						<p className="align-ev__loading">Loading profile identifiers…</p>
					) : null}
					<div
						className={
							rightProfileId
								? 'align-ev__peeks-grid align-ev__peeks-grid--two'
								: 'align-ev__peeks-grid'
						}
					>
						{renderPeek(leftPeek, rightProfileId ? 'Left' : 'Profile')}
						{rightProfileId ? renderPeek(rightPeek, 'Right') : null}
					</div>
					<p className="align-ev__caption">
						✓ green = shared ID / name / alias / location (raises weight) · ★ orange =
						evidence corpus on the profile (provenance only) · corpus tags never count as
						matching IDs
					</p>
				</div>
			) : null}
			<div className="align-ev__list">
				{visible.map((ev, idx) => {
					const key = evidenceKey(ev, idx);
					const open = openKeys.has(key);
					const doc = docsByKey[key];
					const docId = knowledgeDocId(ev.sourceRef);
					const snippet = scrubLabels(ev.snippet);
					const err = errorByKey[key];
					const imagePath = doc?.sourcePath || extractResearchDrivePath(snippet);
					const imageUrl = imagePath
						? `/api/research-drive/file?path=${encodeURIComponent(imagePath)}`
						: null;
					const hasRich = Boolean(snippet || docId || ev.url);
					const insight = mergeInsightForKind(alignmentKind, ev, {
						leftName,
						rightName,
						hasRight: Boolean(rightProfileId),
					});
					const corpusLabel = formatSourceCorpusLabel(ev.corpus);
					const corpusNorm = corpusMatchKey(ev.corpus);
					const corpusOnLeft = leftPeek?.corpora.some(
						(c) => corpusMatchKey(c) === corpusNorm,
					);
					const corpusOnRight = rightPeek?.corpora.some(
						(c) => corpusMatchKey(c) === corpusNorm,
					);
					// Evidence corpus present on a profile peek = provenance ★, not a peer ID match.
					const corpusHighlighted = Boolean(corpusOnLeft || corpusOnRight);

					return (
						<div
							key={key}
							className={
								open && corpusHighlighted
									? 'align-ev__card align-ev__card--highlight'
									: 'align-ev__card'
							}
						>
							<button
								type="button"
								onClick={() => toggle(ev, idx)}
								aria-expanded={open}
								className="align-ev__card-btn"
							>
								<span className="align-ev__caret">
									{open ? '▼' : '▶'}
								</span>
								<span className="align-ev__card-summary">
									<strong
										className={
											corpusHighlighted
												? 'align-ev__corpus align-ev__corpus--hit'
												: 'align-ev__corpus'
										}
									>
										{corpusLabel}
									</strong>
									<span className="align-ev__label">
										:{' '}
										{scrubLabels(ev.label)}
										{ev.date ? ` (${ev.date})` : ''}
										{corpusOnLeft || corpusOnRight ? ' ' : ''}
									</span>
									{corpusOnLeft || corpusOnRight ? (
										<span className="align-ev__pill align-ev__pill--profile">
											on profile ★
										</span>
									) : null}
									{docId ? (
										<span className="align-ev__pill align-ev__pill--doc">
											knowledge doc
										</span>
									) : null}
									{ev.url ? (
										<span className="align-ev__pill align-ev__pill--url">
											has URL
										</span>
									) : null}
									{!hasRich ? (
										<span className="align-ev__pill align-ev__pill--insight">
											merge insight
										</span>
									) : null}
									{!open && snippet ? (
										<span className="align-ev__snippet-preview">{snippet}</span>
									) : null}
								</span>
							</button>

							{open ? (
								<div className="align-ev__card-body">
									<div>
										<div className="align-ev__insight-title">
											{insight.title}
										</div>
										<ul className="align-ev__insight-list">
											{insight.bullets.map((b) => (
												<li key={b}>{b}</li>
											))}
										</ul>
										{rationale ? (
											<p className="align-ev__rationale">
												Alignment rationale: {scrubLabels(rationale)}
											</p>
										) : null}
									</div>

									{ev.url ? (
										<p className="align-ev__url-p">
											<a
												href={ev.url}
												target="_blank"
												rel="noreferrer"
												className="align-ev__link"
											>
												Open linked URL
											</a>
										</p>
									) : null}

									{snippet && !doc ? (
										<div>
											<div className="align-ev__sublabel">
												Match snippet
											</div>
											<pre className="align-ev__pre">
												{snippet}
											</pre>
										</div>
									) : null}

									{loadingKey === key ? (
										<p className="align-ev__loading">Loading full document…</p>
									) : null}
									{err ? (
										<p className="align-ev__error">{err}</p>
									) : null}

									{doc ? (
										<div className="align-ev__doc-wrap">
											<div className="align-ev__doc-meta">
												<span>Full OCR / text: {doc.title}</span>
												{doc.sourcePath ? <span>· file `{doc.sourcePath}`</span> : null}
												{doc.url ? (
													<a
														href={doc.url}
														target="_blank"
														rel="noreferrer"
														className="align-ev__link"
													>
														source URL
													</a>
												) : null}
												{imageUrl ? (
													<a
														href={imageUrl}
														target="_blank"
														rel="noreferrer"
														className="align-ev__link"
													>
														open source file
													</a>
												) : null}
											</div>
											{imageUrl ? (
												<div>
													<div className="align-ev__sublabel">
														Original file preview
													</div>
													{/* eslint-disable-next-line @next/next/no-img-element */}
													<img
														src={imageUrl}
														alt={doc.sourcePath || doc.title}
														className="align-ev__preview-img"
													/>
												</div>
											) : null}
											<pre className="align-ev__pre align-ev__pre--tall">
												{doc.rawText || '(empty document)'}
											</pre>
										</div>
									) : null}

									{ev.sourceRef && !docId ? (
										<p className="align-ev__caption">Ref: {ev.sourceRef}</p>
									) : null}
								</div>
							) : null}
						</div>
					);
				})}
			</div>
			{items.length > initialLimit ? (
				<button
					type="button"
					onClick={() => {
						setShowAll((v) => {
							const next = !v;
							// If panels are already open, keep compare mode across the full set.
							if (next && openKeys.size > 0) {
								const fullKeys = items.map((ev, idx) => evidenceKey(ev, idx));
								setOpenKeys(new Set(fullKeys));
								// Defer peeks/docs until visible updates; toggle path also loads them.
								queueMicrotask(() => ensurePeeksAndDocs(fullKeys));
							}
							return next;
						});
					}}
					className="align-ev__link-btn align-ev__link-btn--plain"
				>
					{showAll ? 'Show fewer sources' : `Show all ${items.length} sources`}
				</button>
			) : null}
		</div>
	);
}
