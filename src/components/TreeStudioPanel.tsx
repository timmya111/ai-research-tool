'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	LINK_ROLE_PRESETS,
	buildDescendantTreeModel,
	buildNetworkOption,
	countEdgesByLayer,
	descendantModelToEchartsTree,
	toAsciiTree,
	toEdgeJson,
	toMermaid,
	type TreeStudioEdge,
	type TreeStudioLayers,
	type TreeStudioNode,
} from '@/lib/research/profiles/treeStudio';

export type TreeStudioSeedProfile = {
	id: string;
	slug: string;
	name: string;
	profileType: string;
};

type Props = {
	/** Focal profile from left-list selection / dossier */
	root: TreeStudioSeedProfile | null;
	/** Optional: currently highlighted left-list row to Add */
	listSelection: TreeStudioSeedProfile | null;
	onOpenProfile?: (slug: string) => void;
	onExit?: () => void;
};

type LayoutMode = 'network' | 'descendant';
type CodeTab = 'ascii' | 'mermaid' | 'json';

type EChartsInstance = {
	setOption: (opt: Record<string, unknown>, notMerge?: boolean) => void;
	resize: () => void;
	dispose: () => void;
	getDataURL: (opts?: { type?: string; backgroundColor?: string }) => string;
};

export default function TreeStudioPanel({ root, listSelection, onOpenProfile, onExit }: Props) {
	const chartRef = useRef<HTMLDivElement | null>(null);
	const chartInstance = useRef<EChartsInstance | null>(null);

	const [canvasIds, setCanvasIds] = useState<string[]>([]);
	const [rootId, setRootId] = useState<string | null>(null);
	const [nodes, setNodes] = useState<TreeStudioNode[]>([]);
	const [edges, setEdges] = useState<TreeStudioEdge[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [layoutMode, setLayoutMode] = useState<LayoutMode>('descendant');
	const [layers, setLayers] = useState<TreeStudioLayers>({
		family: true,
		business: true,
		employment: false,
		affiliated: false,
	});
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
	const [showCode, setShowCode] = useState(false);
	const [codeTab, setCodeTab] = useState<CodeTab>('ascii');
	const [linkOpen, setLinkOpen] = useState(false);
	const [linkFrom, setLinkFrom] = useState('');
	const [linkTo, setLinkTo] = useState('');
	const [linkPreset, setLinkPreset] = useState(0);
	const [linkBusy, setLinkBusy] = useState(false);
	const [linkMsg, setLinkMsg] = useState<string | null>(null);
	const seededRootRef = useRef<string | null>(null);

	const fetchSubgraph = useCallback(async (ids: string[], focusRoot?: string | null, seed?: string) => {
		if (ids.length === 0 && !focusRoot) {
			setNodes([]);
			setEdges([]);
			return;
		}
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams();
			if (ids.length) params.set('ids', ids.join(','));
			if (focusRoot) params.set('root', focusRoot);
			if (seed) params.set('seed', seed);
			const res = await fetch(`/api/profiles/tree-subgraph?${params.toString()}`, {
				cache: 'no-store',
			});
			const data = (await res.json()) as {
				ok?: boolean;
				error?: string;
				nodes?: TreeStudioNode[];
				edges?: TreeStudioEdge[];
				rootId?: string | null;
			};
			if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
			const nextNodes = data.nodes || [];
			setNodes(nextNodes);
			setEdges(data.edges || []);
			setCanvasIds(nextNodes.map((n) => n.id));
			if (data.rootId) setRootId(data.rootId);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	}, []);

	// Seed when root changes: root + 1-hop family
	useEffect(() => {
		if (!root?.id) return;
		if (seededRootRef.current === root.id) return;
		seededRootRef.current = root.id;
		setRootId(root.id);
		void fetchSubgraph([root.id], root.id, 'family');
	}, [root?.id, fetchSubgraph]);

	const refresh = useCallback(() => {
		const ids = canvasIds.length ? canvasIds : rootId ? [rootId] : [];
		void fetchSubgraph(ids, rootId, undefined);
	}, [canvasIds, rootId, fetchSubgraph]);

	const addProfile = useCallback(
		(p: TreeStudioSeedProfile) => {
			if (!p?.id) return;
			const next = canvasIds.includes(p.id) ? canvasIds : [...canvasIds, p.id];
			setCanvasIds(next);
			if (!rootId) setRootId(p.id);
			void fetchSubgraph(next, rootId || p.id);
		},
		[canvasIds, rootId, fetchSubgraph],
	);

	const removeSelected = useCallback(() => {
		if (!selectedNodeId) return;
		const next = canvasIds.filter((id) => id !== selectedNodeId);
		setCanvasIds(next);
		setSelectedNodeId(null);
		if (rootId === selectedNodeId) {
			setRootId(next[0] || null);
		}
		void fetchSubgraph(next, rootId === selectedNodeId ? next[0] || null : rootId);
	}, [selectedNodeId, canvasIds, rootId, fetchSubgraph]);

	const setAsRoot = useCallback(() => {
		if (!selectedNodeId) return;
		setRootId(selectedNodeId);
	}, [selectedNodeId]);

	const layerCounts = useMemo(() => countEdgesByLayer(edges), [edges]);

	const descendantModel = useMemo(() => {
		if (!rootId || nodes.length === 0) return null;
		return buildDescendantTreeModel(rootId, nodes, edges);
	}, [rootId, nodes, edges]);

	const codeText = useMemo(() => {
		if (codeTab === 'json') return toEdgeJson(nodes, edges, rootId);
		if (!descendantModel) return '// Add a root profile to generate tree code';
		if (codeTab === 'mermaid') return toMermaid(descendantModel);
		return toAsciiTree(descendantModel);
	}, [codeTab, nodes, edges, rootId, descendantModel]);

	// Mount / update ECharts
	useEffect(() => {
		let cancelled = false;
		let onResize: (() => void) | null = null;

		async function mount() {
			if (!chartRef.current || nodes.length === 0) return;
			const echarts = await import('echarts');
			if (cancelled || !chartRef.current) return;
			if (!chartInstance.current) {
				chartInstance.current = echarts.init(chartRef.current, undefined, {
					renderer: 'svg',
				}) as unknown as EChartsInstance;
				onResize = () => chartInstance.current?.resize();
				window.addEventListener('resize', onResize);
				chartInstance.current.setOption({}, true);
				// Click → select node
				(chartInstance.current as unknown as { on: (ev: string, fn: (p: { data?: { profileId?: string; value?: string; id?: string } }) => void) => void }).on(
					'click',
					(params) => {
						const d = params?.data;
						const id =
							(d && typeof d === 'object' && 'profileId' in d && d.profileId) ||
							(d && typeof d === 'object' && 'value' in d && d.value) ||
							(d && typeof d === 'object' && 'id' in d && d.id) ||
							null;
						if (id && typeof id === 'string' && !id.startsWith('gen:') && !id.startsWith('spouse:')) {
							setSelectedNodeId(id);
						}
					},
				);
			}
			const option =
				layoutMode === 'descendant' && descendantModel ?
					descendantModelToEchartsTree(descendantModel)
				:	buildNetworkOption(nodes, edges, layers, rootId);
			chartInstance.current.setOption(option, true);
		}

		void mount();
		return () => {
			cancelled = true;
			if (onResize) window.removeEventListener('resize', onResize);
		};
	}, [nodes, edges, layers, layoutMode, descendantModel, rootId]);

	useEffect(() => {
		return () => {
			chartInstance.current?.dispose();
			chartInstance.current = null;
		};
	}, []);

	const downloadSvg = () => {
		const inst = chartInstance.current;
		if (!inst) return;
		const url = inst.getDataURL({ type: 'svg', backgroundColor: '#0a0a0a' });
		const a = document.createElement('a');
		a.href = url;
		a.download = `tree-studio-${(root?.slug || 'canvas').replace(/[^a-z0-9-_]+/gi, '_')}.svg`;
		a.click();
	};

	const submitLink = async () => {
		if (!linkFrom || !linkTo || linkFrom === linkTo) {
			setLinkMsg('Pick two different canvas profiles');
			return;
		}
		const preset = LINK_ROLE_PRESETS[linkPreset] || LINK_ROLE_PRESETS[0]!;
		setLinkBusy(true);
		setLinkMsg(null);
		try {
			const res = await fetch('/api/profiles/links', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					fromProfileId: linkFrom,
					toProfileId: linkTo,
					relationType: preset.relationType,
					roleLabel: preset.roleLabel,
					status: 'observed',
					confidence: 0.9,
					sourceCorpus: 'tree-studio-manual',
					evidenceNote: 'Created from Tree Studio Link…',
					userTouch: true,
				}),
			});
			const data = (await res.json()) as { ok?: boolean; error?: string };
			if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setLinkMsg('Linked');
			setLinkOpen(false);
			refresh();
		} catch (e: unknown) {
			setLinkMsg(e instanceof Error ? e.message : String(e));
		} finally {
			setLinkBusy(false);
		}
	};

	const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;
	const rootNode = nodes.find((n) => n.id === rootId) || null;

	return (
		<section className='tree-studio'>
			<header className='tree-studio__head'>
				<div className='tree-studio__head-info'>
					<h2 className='tree-studio__title'>Tree Studio</h2>
					<p className='tree-studio__sub'>
						Build a canvas of profiles. Edges auto-wire from existing family / business links — nothing is
						written until you confirm <strong>Link…</strong>.
					</p>
				</div>
				{onExit ?
					<button type='button' className='p-btn p-btn--xs' onClick={onExit}>
						Back to Profile
					</button>
				:	null}
			</header>

			<div className='tree-studio__toolbar' role='toolbar' aria-label='Tree Studio tools'>
				<div className='tree-studio__chip' title='Root focus'>
					Root:{' '}
					<strong>{rootNode?.name || root?.name || '— select a profile'}</strong>
				</div>
				<button
					type='button'
					className='p-btn p-btn--xs'
					disabled={!listSelection?.id}
					title={
						listSelection ?
							`Add ${listSelection.name} to canvas`
						:	'Select a profile in the left list first'
					}
					onClick={() => listSelection && addProfile(listSelection)}>
					+ Add selection
				</button>
				<button
					type='button'
					className='p-btn p-btn--xs'
					disabled={!root?.id}
					title='Re-seed canvas from root + 1-hop family'
					onClick={() => {
						if (!root?.id) return;
						seededRootRef.current = null;
						seededRootRef.current = root.id;
						void fetchSubgraph([root.id], root.id, 'family');
					}}>
					Seed family
				</button>
				<button
					type='button'
					className='p-btn p-btn--xs'
					disabled={!selectedNodeId}
					onClick={removeSelected}>
					Remove node
				</button>
				<button type='button' className='p-btn p-btn--xs' disabled={!selectedNodeId} onClick={setAsRoot}>
					Set as root
				</button>
				<button
					type='button'
					className='p-btn p-btn--xs'
					disabled={nodes.length < 2}
					onClick={() => {
						setLinkFrom(selectedNodeId || rootId || nodes[0]?.id || '');
						setLinkTo(
							nodes.find((n) => n.id !== (selectedNodeId || rootId || nodes[0]?.id))?.id || '',
						);
						setLinkOpen(true);
						setLinkMsg(null);
					}}>
					Link…
				</button>
				<span className='tree-studio__sep' />
				<label className='tree-studio__toggle'>
					<input
						type='checkbox'
						checked={layers.family}
						onChange={(e) => setLayers((L) => ({ ...L, family: e.target.checked }))}
					/>
					Family ({layerCounts.family})
				</label>
				<label className='tree-studio__toggle'>
					<input
						type='checkbox'
						checked={layers.business}
						onChange={(e) => setLayers((L) => ({ ...L, business: e.target.checked }))}
					/>
					Business ({layerCounts.business})
				</label>
				<label className='tree-studio__toggle'>
					<input
						type='checkbox'
						checked={layers.employment}
						onChange={(e) => setLayers((L) => ({ ...L, employment: e.target.checked }))}
					/>
					Employment ({layerCounts.employment})
				</label>
				<label className='tree-studio__toggle'>
					<input
						type='checkbox'
						checked={layers.affiliated}
						onChange={(e) => setLayers((L) => ({ ...L, affiliated: e.target.checked }))}
					/>
					Affiliated ({layerCounts.affiliated})
				</label>
				<span className='tree-studio__sep' />
				<button
					type='button'
					className={`p-btn p-btn--xs ${layoutMode === 'descendant' ? 'p-btn--amber' : ''}`}
					onClick={() => setLayoutMode('descendant')}>
					Descendant tree
				</button>
				<button
					type='button'
					className={`p-btn p-btn--xs ${layoutMode === 'network' ? 'p-btn--amber' : ''}`}
					onClick={() => setLayoutMode('network')}>
					Network
				</button>
				<button type='button' className='p-btn p-btn--xs' onClick={() => setShowCode((v) => !v)}>
					{showCode ? 'Hide code' : 'Show code'}
				</button>
				<button type='button' className='p-btn p-btn--xs' disabled={!nodes.length} onClick={downloadSvg}>
					Download SVG
				</button>
				<button type='button' className='p-btn p-btn--xs' disabled={loading} onClick={refresh}>
					Refresh
				</button>
			</div>

			{error ?
				<p className='tree-studio__error'>{error}</p>
			:	null}
			{loading ?
				<p className='tree-studio__hint'>Loading subgraph…</p>
			:	null}

			<div className='tree-studio__body'>
				<div className='tree-studio__canvas-wrap'>
					{nodes.length === 0 ?
						<div className='tree-studio__empty'>
							<p>Select a dynasty hub or person in the left list, then open Tree Studio (or click Seed family).</p>
							<p className='tree-studio__hint'>
								Adding profiles only shows edges that already exist in the database. Use Link… to create new
								family or business ties.
							</p>
						</div>
					:	<div ref={chartRef} className='tree-studio__canvas' />}
					<aside className='tree-studio__legend' aria-label='Tree legend'>
						<div className='tree-studio__legend-title'>Legend</div>
						<div>• ══ : Marriage / Partnership</div>
						<div>• │ / ▼ : Direct bloodline descent</div>
						<div>• ┌─┴─┐ : Sibling branch</div>
						{selectedNode ?
							<div className='tree-studio__selected'>
								Selected: <strong>{selectedNode.name}</strong>
								{onOpenProfile ?
									<button
										type='button'
										className='p-btn p-btn--xs'
										onClick={() => onOpenProfile(selectedNode.slug)}>
										Open dossier
									</button>
								:	null}
							</div>
						:	null}
						<div className='tree-studio__stats'>
							{nodes.length} nodes · {edges.length} edges on canvas
						</div>
					</aside>
				</div>

				{showCode ?
					<div className='tree-studio__code'>
						<div className='tree-studio__code-tabs'>
							{(['ascii', 'mermaid', 'json'] as CodeTab[]).map((t) => (
								<button
									key={t}
									type='button'
									className={`p-btn p-btn--xs ${codeTab === t ? 'p-btn--amber' : ''}`}
									onClick={() => setCodeTab(t)}>
									{t === 'ascii' ? 'ASCII' : t === 'mermaid' ? 'Mermaid' : 'JSON'}
								</button>
							))}
							<button
								type='button'
								className='p-btn p-btn--xs'
								onClick={() => {
									void navigator.clipboard?.writeText(codeText);
								}}>
								Copy
							</button>
						</div>
						<pre className='tree-studio__code-pre'>{codeText}</pre>
					</div>
				:	null}
			</div>

			{linkOpen ?
				<div className='tree-studio__modal' role='dialog' aria-label='Create profile link'>
					<div className='tree-studio__modal-card'>
						<h3>Link profiles</h3>
						<p className='tree-studio__hint'>Writes a profile_links row only when you confirm.</p>
						<label>
							From
							<select value={linkFrom} onChange={(e) => setLinkFrom(e.target.value)}>
								{nodes.map((n) => (
									<option key={n.id} value={n.id}>
										{n.name}
									</option>
								))}
							</select>
						</label>
						<label>
							To
							<select value={linkTo} onChange={(e) => setLinkTo(e.target.value)}>
								{nodes.map((n) => (
									<option key={n.id} value={n.id}>
										{n.name}
									</option>
								))}
							</select>
						</label>
						<label>
							Role
							<select
								value={linkPreset}
								onChange={(e) => setLinkPreset(Number(e.target.value))}>
								{LINK_ROLE_PRESETS.map((p, i) => (
									<option key={`${p.relationType}:${p.roleLabel}`} value={i}>
										{p.relationType} · {p.roleLabel}
									</option>
								))}
							</select>
						</label>
						{linkMsg ?
							<p className='tree-studio__error'>{linkMsg}</p>
						:	null}
						<div className='tree-studio__modal-actions'>
							<button type='button' className='p-btn' disabled={linkBusy} onClick={() => setLinkOpen(false)}>
								Cancel
							</button>
							<button type='button' className='p-btn p-btn--amber' disabled={linkBusy} onClick={() => void submitLink()}>
								{linkBusy ? 'Saving…' : 'Confirm link'}
							</button>
						</div>
					</div>
				</div>
			:	null}

			<style jsx>{`
				.tree-studio {
					display: flex;
					flex-direction: column;
					flex: 1;
					min-height: 0;
					padding: 0.75rem 1rem 1.25rem;
					color: #e5e5e5;
				}
				.tree-studio__head {
					display: flex;
					justify-content: space-between;
					align-items: flex-start;
					gap: 1rem;
					margin-bottom: 0.5rem;
				}
				.tree-studio__title {
					margin: 0;
					font-size: 1.15rem;
				}
				.tree-studio__sub {
					margin: 0.25rem 0 0;
					color: #a3a3a3;
					font-size: 0.85rem;
					max-width: 42rem;
				}
				.tree-studio__toolbar {
					display: flex;
					flex-wrap: wrap;
					gap: 0.4rem;
					align-items: center;
					margin-bottom: 0.65rem;
				}
				.tree-studio__chip {
					font-size: 0.8rem;
					color: #a3a3a3;
					padding: 0.2rem 0.5rem;
					border: 1px solid #404040;
					border-radius: 999px;
				}
				.tree-studio__sep {
					width: 1px;
					height: 1.2rem;
					background: #404040;
					margin: 0 0.25rem;
				}
				.tree-studio__toggle {
					display: inline-flex;
					align-items: center;
					gap: 0.25rem;
					font-size: 0.75rem;
					color: #d4d4d4;
				}
				.tree-studio__body {
					display: flex;
					flex-direction: column;
					flex: 1;
					min-height: 0;
					gap: 0.75rem;
				}
				.tree-studio__canvas-wrap {
					position: relative;
					flex: 1;
					min-height: 420px;
					border: 1px solid #404040;
					border-radius: 12px;
					background: #0a0a0a;
					overflow: hidden;
				}
				.tree-studio__canvas {
					width: 100%;
					height: 100%;
					min-height: 420px;
				}
				.tree-studio__empty {
					padding: 2rem;
					color: #a3a3a3;
					font-size: 0.9rem;
				}
				.tree-studio__legend {
					position: absolute;
					right: 0.75rem;
					bottom: 0.75rem;
					background: rgba(23, 23, 23, 0.92);
					border: 1px solid #404040;
					border-radius: 8px;
					padding: 0.5rem 0.65rem;
					font-size: 0.72rem;
					color: #a3a3a3;
					max-width: 16rem;
				}
				.tree-studio__legend-title {
					color: #e5e5e5;
					font-weight: 600;
					margin-bottom: 0.25rem;
				}
				.tree-studio__selected {
					margin-top: 0.4rem;
					display: flex;
					flex-direction: column;
					gap: 0.3rem;
					color: #e5e5e5;
				}
				.tree-studio__stats {
					margin-top: 0.35rem;
					opacity: 0.8;
				}
				.tree-studio__code {
					border: 1px solid #404040;
					border-radius: 10px;
					background: #171717;
					padding: 0.5rem;
					max-height: 280px;
					display: flex;
					flex-direction: column;
					min-height: 0;
				}
				.tree-studio__code-tabs {
					display: flex;
					gap: 0.35rem;
					margin-bottom: 0.4rem;
				}
				.tree-studio__code-pre {
					margin: 0;
					overflow: auto;
					font-size: 0.72rem;
					line-height: 1.35;
					color: #d4d4d4;
					white-space: pre-wrap;
				}
				.tree-studio__hint {
					color: #a3a3a3;
					font-size: 0.8rem;
				}
				.tree-studio__error {
					color: #f87171;
					font-size: 0.85rem;
				}
				.tree-studio__modal {
					position: fixed;
					inset: 0;
					background: rgba(0, 0, 0, 0.55);
					display: flex;
					align-items: center;
					justify-content: center;
					z-index: 80;
				}
				.tree-studio__modal-card {
					background: #171717;
					border: 1px solid #525252;
					border-radius: 12px;
					padding: 1rem 1.15rem;
					width: min(420px, 92vw);
					display: flex;
					flex-direction: column;
					gap: 0.65rem;
				}
				.tree-studio__modal-card h3 {
					margin: 0;
				}
				.tree-studio__modal-card label {
					display: flex;
					flex-direction: column;
					gap: 0.25rem;
					font-size: 0.8rem;
					color: #a3a3a3;
				}
				.tree-studio__modal-card select {
					background: #0a0a0a;
					color: #e5e5e5;
					border: 1px solid #404040;
					border-radius: 6px;
					padding: 0.35rem 0.5rem;
				}
				.tree-studio__modal-actions {
					display: flex;
					justify-content: flex-end;
					gap: 0.5rem;
				}
			`}</style>
		</section>
	);
}
