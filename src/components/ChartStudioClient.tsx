'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { buildEchartsOption } from '@/lib/research/profiles/chartEcharts';
import {
	CHART_PRESETS,
	type ChartPreset,
	type ChartSpec,
} from '@/lib/research/profiles/chartSpec';

const PRESET_LABELS: Record<ChartPreset, string> = {
	valuation: 'Valuation & Market Cap',
	tenure: 'Tenure Overlap',
	ownership: 'Ownership Flow',
	milestones: 'Milestones by Year',
	locations: 'Locations Map',
	deeds_by_year: 'Deeds by Year',
};

type Props = {
	profileType: string;
	slugPart: string;
};

export default function ChartStudioClient({ profileType, slugPart }: Props) {
	const base = `/api/chart-studio/${encodeURIComponent(profileType)}/${encodeURIComponent(slugPart)}`;
	const profileHref = `/profiles/${encodeURIComponent(profileType)}/${encodeURIComponent(slugPart)}`;

	const chartRef = useRef<HTMLDivElement | null>(null);
	const chartInstance = useRef<{
		setOption: (opt: Record<string, unknown>, notMerge?: boolean) => void;
		resize: () => void;
		dispose: () => void;
	} | null>(null);

	const [spec, setSpec] = useState<ChartSpec | null>(null);
	const [rows, setRows] = useState<Record<string, unknown>[]>([]);
	const [profileName, setProfileName] = useState(`${profileType}:${slugPart}`);
	const [prompt, setPrompt] = useState('');
	const [activePreset, setActivePreset] = useState<ChartPreset | null>('tenure');
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [narrative, setNarrative] = useState<string | null>(null);

	const runChart = useCallback(
		async (body: { preset?: ChartPreset; prompt?: string }) => {
			setLoading(true);
			setError(null);
			try {
				const res = await fetch(`${base}/chart-spec`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(body),
				});
				const data = (await res.json()) as {
					ok?: boolean;
					error?: string;
					spec?: ChartSpec;
					datasets?: Record<string, { rows?: Record<string, unknown>[] }>;
					profile?: { name?: string; slug?: string };
				};
				if (!res.ok || !data.ok || !data.spec) {
					throw new Error(data.error || `HTTP ${res.status}`);
				}
				setSpec(data.spec);
				setNarrative(data.spec.narrative || null);
				const ds = data.datasets?.[data.spec.dataset_id];
				setRows(Array.isArray(ds?.rows) ? ds!.rows! : []);
				if (data.profile?.name) setProfileName(data.profile.name);
			} catch (e: unknown) {
				setError(e instanceof Error ? e.message : String(e));
			} finally {
				setLoading(false);
			}
		},
		[base],
	);

	useEffect(() => {
		void runChart({ preset: 'tenure' });
	}, [runChart]);

	useEffect(() => {
		let cancelled = false;
		let onResize: (() => void) | null = null;

		async function mount() {
			if (!chartRef.current || !spec) return;
			const echarts = await import('echarts');
			if (cancelled || !chartRef.current) return;
			if (!chartInstance.current) {
				chartInstance.current = echarts.init(chartRef.current, undefined, { renderer: 'canvas' });
				onResize = () => chartInstance.current?.resize();
				window.addEventListener('resize', onResize);
			}
			const option = buildEchartsOption(spec, rows);
			chartInstance.current.setOption(option, true);
		}

		void mount();
		return () => {
			cancelled = true;
			if (onResize) window.removeEventListener('resize', onResize);
		};
	}, [spec, rows]);

	useEffect(() => {
		return () => {
			chartInstance.current?.dispose();
			chartInstance.current = null;
		};
	}, []);

	return (
		<main className="chart-studio">
			<header className="chart-studio__head">
				<div className="chart-studio__crumbs">
					<Link href="/profiles">Profiles</Link>
					<span aria-hidden>/</span>
					<Link href={profileHref}>{profileName}</Link>
					<span aria-hidden>/</span>
					<strong>Chart Studio</strong>
				</div>
				<p className="chart-studio__sub">
					Declarative Apache ECharts · SQLite-backed series · Ollama picks the spec · hover for exact
					date / source / tier · no Sigma / no force physics
				</p>
				<div className="chart-studio__links">
					<Link href={profileHref}>← Profile</Link>
					<Link href={`/profiles/${encodeURIComponent(profileType)}/${encodeURIComponent(slugPart)}/logistics`}>
						Logistics
					</Link>
				</div>
			</header>

			<section className="chart-studio__presets" aria-label="Chart presets">
				{CHART_PRESETS.map((p) => (
					<button
						key={p}
						type="button"
						className={
							activePreset === p ? 'chart-studio__preset chart-studio__preset--on' : 'chart-studio__preset'
						}
						disabled={loading}
						onClick={() => {
							setActivePreset(p);
							void runChart({ preset: p });
						}}
					>
						{PRESET_LABELS[p]}
					</button>
				))}
			</section>

			<form
				className="chart-studio__prompt"
				onSubmit={(e) => {
					e.preventDefault();
					if (!prompt.trim()) return;
					setActivePreset(null);
					void runChart({ prompt: prompt.trim() });
				}}
			>
				<input
					type="text"
					value={prompt}
					onChange={(e) => setPrompt(e.target.value)}
					placeholder="Ask ornith for a chart against this profile’s SQLite datasets…"
					aria-label="Chart prompt"
				/>
				<button type="submit" disabled={loading || !prompt.trim()}>
					{loading ? 'Building…' : 'Generate'}
				</button>
			</form>

			{error ? <p className="chart-studio__error">{error}</p> : null}
			{narrative ? <p className="chart-studio__narrative">{narrative}</p> : null}

			<section className="chart-studio__viewport" aria-live="polite">
				{!spec && !loading ? (
					<p className="chart-studio__empty">Pick a preset to begin.</p>
				) : null}
				{loading && !spec ? <p className="chart-studio__empty">Loading chart…</p> : null}
				<div
					ref={chartRef}
					className="chart-studio__canvas"
					style={{ height: 'min(70vh, 640px)', width: '100%', display: spec ? 'block' : 'none' }}
				/>
				{spec ? (
					<p className="chart-studio__meta">
						<code>{spec.dataset_id}</code> · {rows.length} points · {spec.chart_type}
						{spec.dataZoom !== false ? ' · dataZoom' : ''}
					</p>
				) : null}
			</section>

			<style jsx>{`
				.chart-studio {
					max-width: 1200px;
					margin: 0 auto;
					padding: 1.25rem 1.5rem 3rem;
					color: #e5e5e5;
				}
				.chart-studio__head {
					margin-bottom: 1rem;
				}
				.chart-studio__crumbs {
					display: flex;
					flex-wrap: wrap;
					gap: 0.4rem;
					align-items: center;
					font-size: 0.95rem;
				}
				.chart-studio__crumbs a {
					color: #7dd3fc;
					text-decoration: none;
				}
				.chart-studio__sub {
					margin: 0.4rem 0 0.6rem;
					color: #a3a3a3;
					font-size: 0.85rem;
					max-width: 52rem;
				}
				.chart-studio__links {
					display: flex;
					gap: 1rem;
					font-size: 0.85rem;
				}
				.chart-studio__links a {
					color: #a3a3a3;
				}
				.chart-studio__presets {
					display: flex;
					flex-wrap: wrap;
					gap: 0.5rem;
					margin: 1rem 0;
				}
				.chart-studio__preset {
					background: #171717;
					border: 1px solid #404040;
					color: #e5e5e5;
					border-radius: 999px;
					padding: 0.35rem 0.75rem;
					font-size: 0.8rem;
					cursor: pointer;
				}
				.chart-studio__preset--on,
				.chart-studio__preset:hover {
					border-color: #38bdf8;
					color: #e0f2fe;
				}
				.chart-studio__prompt {
					display: flex;
					gap: 0.5rem;
					margin-bottom: 0.75rem;
				}
				.chart-studio__prompt input {
					flex: 1;
					background: #0a0a0a;
					border: 1px solid #404040;
					border-radius: 8px;
					color: #f5f5f5;
					padding: 0.55rem 0.75rem;
				}
				.chart-studio__prompt button {
					background: #0284c7;
					border: none;
					border-radius: 8px;
					color: white;
					padding: 0.55rem 1rem;
					cursor: pointer;
				}
				.chart-studio__prompt button:disabled {
					opacity: 0.5;
					cursor: not-allowed;
				}
				.chart-studio__error {
					color: #fca5a5;
					font-size: 0.85rem;
				}
				.chart-studio__narrative {
					color: #a3a3a3;
					font-size: 0.85rem;
				}
				.chart-studio__viewport {
					border: 1px solid #303030;
					border-radius: 12px;
					background: #0a0a0a;
					padding: 0.5rem 0.25rem 0.75rem;
					min-height: 320px;
				}
				.chart-studio__empty {
					padding: 3rem 1rem;
					text-align: center;
					color: #737373;
				}
				.chart-studio__meta {
					margin: 0.25rem 0.75rem 0;
					font-size: 0.75rem;
					color: #737373;
				}
				.chart-studio__meta code {
					color: #a3a3a3;
				}
			`}</style>
		</main>
	);
}
