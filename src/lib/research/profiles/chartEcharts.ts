/**
 * Build Apache ECharts option objects from ChartSpec + SQLite series rows.
 * Hover-only interactivity; dataZoom for long ranges; no physics/force layout.
 */
import type { ChartSpec } from '@/lib/research/profiles/chartSpec';

export type EChartsOption = Record<string, unknown>;

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

export function formatResearchTooltipHtml(
	row: Record<string, unknown> | null | undefined,
	fields: ChartSpec['tooltip_fields'],
): string {
	if (!row || typeof row !== 'object') return '';
	const lines = fields
		.map(({ key, label }) => {
			const v = row[key];
			if (v == null || v === '') return null;
			return `<div style="display:flex;justify-content:space-between;gap:12px;padding:2px 0">
        <span style="color:#a3a3a3">${escapeHtml(label)}</span>
        <span style="font-family:ui-monospace,monospace;color:#f5f5f5">${escapeHtml(String(v))}</span>
      </div>`;
		})
		.filter(Boolean);
	return `<div style="border:1px solid #404040;background:rgba(23,23,23,0.96);padding:8px 10px;border-radius:6px;font-size:12px">${lines.join('')}</div>`;
}

function tipFormatter(fields: ChartSpec['tooltip_fields']) {
	return (params: unknown) => {
		const p = Array.isArray(params) ? params[0] : params;
		const full =
			p && typeof p === 'object' && 'data' in (p as object)
				? ((p as { data: Record<string, unknown> }).data)
				: null;
		return formatResearchTooltipHtml(full, fields);
	};
}

function markLines(spec: ChartSpec) {
	if (!spec.annotations?.length) return undefined;
	return {
		symbol: 'none',
		label: { color: '#d4d4d4', fontSize: 10 },
		lineStyle: { color: '#737373', type: 'dashed' },
		data: spec.annotations.map((a) => ({
			xAxis: a.x,
			name: a.label,
			label: { formatter: a.label },
		})),
	};
}

function sliderZoom() {
	return [
		{ type: 'inside', xAxisIndex: 0, filterMode: 'weakFilter' },
		{
			type: 'slider',
			xAxisIndex: 0,
			height: 18,
			bottom: 8,
			borderColor: '#404040',
			fillerColor: 'rgba(115,115,115,0.25)',
			handleStyle: { color: '#a3a3a3' },
			textStyle: { color: '#a3a3a3', fontSize: 10 },
		},
	];
}

/** Tenure as horizontal range bars via custom series (must be set via echarts.setOption, not JSX). */
export function buildTenureGanttOption(
	spec: ChartSpec,
	rows: Record<string, unknown>[],
): EChartsOption {
	const categories = rows.map((r, i) => {
		const name = String(r.person_name || r.role_label || `row-${i}`);
		const role = String(r.role_label || '');
		return role ? `${name} · ${role}` : name;
	});
	const data = rows.map((r, i) => ({
		name: categories[i],
		value: [
			i,
			String(r.start_date || '2000-01-01'),
			String(r.end_date || new Date().toISOString().slice(0, 10)),
		],
		person_name: r.person_name,
		role_label: r.role_label,
		start_date: r.start_date,
		end_date: r.end_date,
		start_precision: r.start_precision,
		tenure_status: r.tenure_status,
		tenure_verification: r.tenure_verification,
		as_of_date: r.as_of_date,
	}));

	return {
		backgroundColor: 'transparent',
		title: { text: spec.title, left: 8, top: 4, textStyle: { color: '#e5e5e5', fontSize: 14 } },
		tooltip: {
			trigger: 'item',
			confine: true,
			backgroundColor: 'transparent',
			borderWidth: 0,
			extraCssText: 'box-shadow:none;padding:0',
			formatter: (params: unknown) => {
				const p = Array.isArray(params) ? params[0] : params;
				const row =
					p && typeof p === 'object' && 'data' in (p as object)
						? ((p as { data: Record<string, unknown> }).data)
						: null;
				return formatResearchTooltipHtml(row, spec.tooltip_fields);
			},
		},
		grid: { left: 220, right: 24, top: 48, bottom: 48 },
		xAxis: {
			type: 'time',
			axisLabel: { color: '#a3a3a3' },
			splitLine: { lineStyle: { color: '#262626' } },
		},
		yAxis: {
			type: 'category',
			data: categories,
			axisLabel: { color: '#d4d4d4', width: 200, overflow: 'truncate' },
		},
		dataZoom: sliderZoom(),
		series: [
			{
				type: 'custom',
				renderItem: (
					_params: unknown,
					api: {
						value: (dim: number) => unknown;
						coord: (val: unknown[]) => number[];
						size: (val: unknown[]) => number[];
					},
				) => {
					const categoryIndex = Number(api.value(0));
					const start = api.coord([api.value(1), categoryIndex]);
					const end = api.coord([api.value(2), categoryIndex]);
					const height = Number(api.size([0, 1])[1]) * 0.55;
					return {
						type: 'rect',
						shape: {
							x: start[0],
							y: start[1] - height / 2,
							width: Math.max(end[0] - start[0], 2),
							height,
							r: 3,
						},
						style: { fill: '#38bdf8', opacity: 0.85 },
					};
				},
				encode: { x: [1, 2], y: 0 },
				data,
			},
		],
	};
}

export function buildEchartsOption(
	spec: ChartSpec,
	rows: Record<string, unknown>[],
): EChartsOption {
	if (spec.chart_type === 'timeline_gantt') {
		return buildTenureGanttOption(spec, rows);
	}

	const tooltip = {
		trigger: spec.chart_type === 'sankey' || spec.chart_type === 'geo_scatter' ? 'item' : 'axis',
		confine: true,
		backgroundColor: 'transparent',
		borderWidth: 0,
		extraCssText: 'box-shadow:none;padding:0',
		formatter: tipFormatter(spec.tooltip_fields),
	};

	const dataZoom = spec.dataZoom === false ? undefined : sliderZoom();

	if (spec.chart_type === 'sankey') {
		const nodeSet = new Map<string, string>();
		for (const r of rows) {
			const s = String(r.source || '');
			const t = String(r.target || '');
			if (s) nodeSet.set(s, String(r.source_name || s));
			if (t) nodeSet.set(t, String(r.target_name || t));
		}
		const nodes = [...nodeSet.entries()].map(([name, label]) => ({
			name,
			label: { formatter: label },
		}));
		const links = rows.map((r) => ({
			source: String(r.source || ''),
			target: String(r.target || ''),
			value: Number(r.value) || 1,
			role_label: r.role_label,
			start_date: r.start_date,
			end_date: r.end_date,
		}));
		return {
			backgroundColor: 'transparent',
			title: { text: spec.title, left: 8, top: 4, textStyle: { color: '#e5e5e5', fontSize: 14 } },
			tooltip,
			series: [
				{
					type: 'sankey',
					emphasis: { focus: 'adjacency' },
					lineStyle: { color: 'gradient', curveness: 0.4 },
					data: nodes,
					links,
					label: { color: '#d4d4d4', fontSize: 11 },
				},
			],
		};
	}

	if (spec.chart_type === 'geo_scatter') {
		const data = rows
			.map((r) => {
				const lon = Number(r.lon);
				const lat = Number(r.lat);
				if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
				return {
					value: [lon, lat],
					raw: r.raw,
					city: r.city,
					state: r.state,
					role: r.role,
					lat,
					lon,
				};
			})
			.filter(Boolean);
		return {
			backgroundColor: 'transparent',
			title: { text: spec.title, left: 8, top: 4, textStyle: { color: '#e5e5e5', fontSize: 14 } },
			tooltip,
			xAxis: {
				type: 'value',
				name: 'lon',
				axisLabel: { color: '#a3a3a3' },
				splitLine: { lineStyle: { color: '#262626' } },
			},
			yAxis: {
				type: 'value',
				name: 'lat',
				axisLabel: { color: '#a3a3a3' },
				splitLine: { lineStyle: { color: '#262626' } },
			},
			series: [
				{
					type: 'scatter',
					symbolSize: 12,
					itemStyle: { color: '#38bdf8' },
					data,
				},
			],
		};
	}

	const xKey = spec.x_key;
	const yKey = spec.y_keys[0] || 'count';
	const categories = rows.map((r) => String(r[xKey] ?? ''));
	const values = rows.map((r) => {
		const n = Number(r[yKey]);
		return Number.isFinite(n) ? n : 0;
	});
	const seriesType =
		spec.chart_type === 'area'
			? 'line'
			: spec.chart_type === 'stacked_bar'
				? 'bar'
				: spec.chart_type === 'heatmap'
					? 'bar'
					: spec.chart_type;

	return {
		backgroundColor: 'transparent',
		title: { text: spec.title, left: 8, top: 4, textStyle: { color: '#e5e5e5', fontSize: 14 } },
		tooltip,
		grid: { left: 56, right: 24, top: 48, bottom: spec.dataZoom === false ? 32 : 56 },
		xAxis: {
			type: 'category',
			data: categories,
			axisLabel: { color: '#a3a3a3', hideOverlap: true },
			axisLine: { lineStyle: { color: '#404040' } },
		},
		yAxis: {
			type: 'value',
			axisLabel: { color: '#a3a3a3' },
			splitLine: { lineStyle: { color: '#262626' } },
		},
		dataZoom,
		series: [
			{
				type: seriesType,
				name: yKey,
				data: rows.map((r, i) => ({
					value: values[i],
					...Object.fromEntries(
						Object.entries(r).filter(([, v]) => v == null || ['string', 'number', 'boolean'].includes(typeof v)),
					),
				})),
				areaStyle: spec.chart_type === 'area' ? { opacity: 0.25 } : undefined,
				stack: spec.chart_type === 'stacked_bar' ? 'total' : undefined,
				itemStyle: { color: '#38bdf8' },
				lineStyle: { width: 2 },
				showSymbol: rows.length <= 40,
				markLine: markLines(spec),
			},
		],
	};
}
