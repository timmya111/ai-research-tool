/**
 * Compact Chart Spec for Chart & Flow Studio.
 * Ollama chooses type/axes/annotations; SQLite supplies all numbers via dataset_id.
 */

export const CHART_TYPES = [
	'line',
	'area',
	'bar',
	'stacked_bar',
	'timeline_gantt',
	'sankey',
	'geo_scatter',
	'heatmap',
] as const;

export type ChartType = (typeof CHART_TYPES)[number];

export type ChartTooltipField = { key: string; label: string };

export type ChartAnnotation = { x: string; label: string };

export type ChartSpec = {
	chart_type: ChartType;
	title: string;
	dataset_id: string;
	x_key: string;
	y_keys: string[];
	tooltip_fields: ChartTooltipField[];
	annotations?: ChartAnnotation[];
	narrative?: string;
	dataZoom?: boolean;
};

export const CHART_SPEC_JSON_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		chart_type: { type: 'string', enum: [...CHART_TYPES] },
		title: { type: 'string' },
		dataset_id: { type: 'string' },
		x_key: { type: 'string' },
		y_keys: { type: 'array', items: { type: 'string' } },
		tooltip_fields: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					key: { type: 'string' },
					label: { type: 'string' },
				},
				required: ['key', 'label'],
			},
		},
		annotations: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					x: { type: 'string' },
					label: { type: 'string' },
				},
				required: ['x', 'label'],
			},
		},
		narrative: { type: 'string' },
		dataZoom: { type: 'boolean' },
	},
	required: ['chart_type', 'title', 'dataset_id', 'x_key', 'y_keys', 'tooltip_fields'],
};

export const CHART_PRESETS = [
	'valuation',
	'tenure',
	'ownership',
	'milestones',
	'locations',
	'deeds_by_year',
] as const;

export type ChartPreset = (typeof CHART_PRESETS)[number];

export function isChartType(v: unknown): v is ChartType {
	return typeof v === 'string' && (CHART_TYPES as readonly string[]).includes(v);
}

export function parseChartSpec(raw: unknown): ChartSpec | null {
	if (!raw || typeof raw !== 'object') return null;
	const o = raw as Record<string, unknown>;
	if (!isChartType(o.chart_type)) return null;
	const title = String(o.title || '').trim();
	const dataset_id = String(o.dataset_id || '').trim();
	const x_key = String(o.x_key || '').trim();
	if (!title || !dataset_id || !x_key) return null;
	const y_keys = Array.isArray(o.y_keys)
		? o.y_keys.map((k) => String(k || '').trim()).filter(Boolean)
		: [];
	if (!y_keys.length && o.chart_type !== 'timeline_gantt' && o.chart_type !== 'sankey' && o.chart_type !== 'geo_scatter') {
		return null;
	}
	const tooltip_fields: ChartTooltipField[] = Array.isArray(o.tooltip_fields)
		? o.tooltip_fields
				.map((f) => {
					if (!f || typeof f !== 'object') return null;
					const fr = f as Record<string, unknown>;
					const key = String(fr.key || '').trim();
					const label = String(fr.label || '').trim();
					if (!key || !label) return null;
					return { key, label };
				})
				.filter((x): x is ChartTooltipField => !!x)
		: [];
	const annotations: ChartAnnotation[] | undefined = Array.isArray(o.annotations)
		? o.annotations
				.map((a) => {
					if (!a || typeof a !== 'object') return null;
					const ar = a as Record<string, unknown>;
					const x = String(ar.x || '').trim();
					const label = String(ar.label || '').trim();
					if (!x || !label) return null;
					return { x, label };
				})
				.filter((x): x is ChartAnnotation => !!x)
		: undefined;
	return {
		chart_type: o.chart_type,
		title: title.slice(0, 200),
		dataset_id,
		x_key,
		y_keys: y_keys.length ? y_keys : ['_span'],
		tooltip_fields:
			tooltip_fields.length > 0
				? tooltip_fields
				: [
						{ key: x_key, label: 'Date / Time' },
						{ key: y_keys[0] || 'value', label: 'Value' },
					],
		annotations: annotations?.length ? annotations.slice(0, 40) : undefined,
		narrative: o.narrative != null ? String(o.narrative).trim().slice(0, 500) || undefined : undefined,
		dataZoom: o.dataZoom === false ? false : true,
	};
}

export function presetToChartSpec(preset: ChartPreset, profileName: string): ChartSpec {
	switch (preset) {
		case 'valuation':
			return {
				chart_type: 'line',
				title: `${profileName} — Valuation & Market Cap`,
				dataset_id: 'valuations_history',
				x_key: 'as_of_date',
				y_keys: ['amount_usd'],
				tooltip_fields: [
					{ key: 'as_of_date', label: 'Date / Time' },
					{ key: 'amount_display', label: 'Valuation' },
					{ key: 'metric_type', label: 'Metric' },
					{ key: 'confidence_tier', label: 'Tier' },
					{ key: 'source_record_id', label: 'Source' },
					{ key: 'name_at_date', label: 'Name at date' },
				],
				dataZoom: true,
				narrative: 'Filing-first market values; hover for tier and source.',
			};
		case 'tenure':
			return {
				chart_type: 'timeline_gantt',
				title: `${profileName} — Tenure Overlap`,
				dataset_id: 'tenure_spans',
				x_key: 'start_date',
				y_keys: ['_span'],
				tooltip_fields: [
					{ key: 'person_name', label: 'Person' },
					{ key: 'role_label', label: 'Role' },
					{ key: 'start_date', label: 'Start' },
					{ key: 'end_date', label: 'End' },
					{ key: 'start_precision', label: 'Start precision' },
					{ key: 'tenure_status', label: 'Status' },
					{ key: 'tenure_verification', label: 'Verification' },
					{ key: 'as_of_date', label: 'As of' },
				],
				dataZoom: true,
			};
		case 'ownership':
			return {
				chart_type: 'sankey',
				title: `${profileName} — Ownership & Divestiture Flow`,
				dataset_id: 'ownership_flow',
				x_key: 'source',
				y_keys: ['value'],
				tooltip_fields: [
					{ key: 'source', label: 'From' },
					{ key: 'target', label: 'To' },
					{ key: 'role_label', label: 'Role' },
					{ key: 'start_date', label: 'Start' },
					{ key: 'end_date', label: 'End' },
					{ key: 'value', label: 'Weight' },
				],
				dataZoom: false,
			};
		case 'milestones':
			return {
				chart_type: 'bar',
				title: `${profileName} — Timeline Milestones by Year`,
				dataset_id: 'timeline_milestones',
				x_key: 'year',
				y_keys: ['count'],
				tooltip_fields: [
					{ key: 'year', label: 'Year' },
					{ key: 'count', label: 'Milestones' },
					{ key: 'sample_title', label: 'Sample' },
				],
				dataZoom: true,
			};
		case 'locations':
			return {
				chart_type: 'geo_scatter',
				title: `${profileName} — Locations`,
				dataset_id: 'locations_geo',
				x_key: 'lon',
				y_keys: ['lat'],
				tooltip_fields: [
					{ key: 'raw', label: 'Address' },
					{ key: 'city', label: 'City' },
					{ key: 'state', label: 'State' },
					{ key: 'role', label: 'Role' },
					{ key: 'lat', label: 'Lat' },
					{ key: 'lon', label: 'Lon' },
				],
				dataZoom: false,
			};
		case 'deeds_by_year':
			return {
				chart_type: 'bar',
				title: `${profileName} — Land Records by Year`,
				dataset_id: 'deeds_by_year',
				x_key: 'year',
				y_keys: ['count'],
				tooltip_fields: [
					{ key: 'year', label: 'Year' },
					{ key: 'count', label: 'Deeds' },
				],
				dataZoom: true,
			};
		default:
			return presetToChartSpec('milestones', profileName);
	}
}
